//! Owned live SSE capture and resumable retained-history sweeps over the managed loopback provider.
use crate::{qq::Config, qq_inbox, Error, Store};
use rusqlite::{params, OptionalExtension};
use serde_json::{json, Value};
use std::{
    io::{BufRead, BufReader, Read},
    sync::{Arc, Condvar, Mutex},
    thread::{self, JoinHandle},
    time::Duration,
};
use zeroize::Zeroizing;
struct Control {
    stopped: Mutex<bool>,
    wake: Condvar,
    health: Mutex<Value>,
}
/// All capture threads finish before their provider owner releases the native store.
pub struct Capture {
    control: Arc<Control>,
    threads: Vec<JoinHandle<()>>,
}
impl Capture {
    /// Starts no executable and accepts only the verified provider's fixed loopback API port.
    pub fn start(
        config: Config,
        token: &str,
        store: Arc<Mutex<Store>>,
        grants: Vec<String>,
    ) -> Self {
        let control = Arc::new(Control {
            stopped: Mutex::new(false),
            wake: Condvar::new(),
            health: Mutex::new(
                json!({"live":"connecting","history":"waiting","coverage":"partial-text"}),
            ),
        });
        let mut threads = Vec::new();
        for history in [false, true] {
            let (config, token, store, grants, control) = (
                config.clone(),
                Zeroizing::new(token.to_owned()),
                store.clone(),
                grants.clone(),
                control.clone(),
            );
            threads.push(thread::spawn(move || {
                while !stopped(&control) {
                    let result = if history {
                        sweep(&config, &token, &store, &grants, &control)
                    } else {
                        live(&config, &token, &store, &grants, &control)
                    };
                    let key = if history { "history" } else { "live" };
                    if let Ok(mut health) = control.health.lock() {
                        health[key] = json!(if result.is_ok() {
                            if history {
                                "sweeping"
                            } else {
                                "reconnecting"
                            }
                        } else {
                            "unavailable"
                        });
                    }
                    let wait = if history {
                        config.history_interval_ms
                    } else {
                        config.retry_interval_ms
                    };
                    if let Ok(signal) = control.stopped.lock() {
                        if *signal {
                            break;
                        }
                        let _wait = control
                            .wake
                            .wait_timeout(signal, Duration::from_millis(wait));
                    } else {
                        break;
                    }
                }
            }));
        }
        Self { control, threads }
    }
    /// Returns only source lifecycle facts; message bodies remain in SQLCipher.
    pub fn health(&self) -> Result<Value, Error> {
        self.control
            .health
            .lock()
            .map(|v| v.clone())
            .map_err(|_| Error::Provider)
    }
    /// Signals cancellation; the provider owner closes its sockets before joining blocked reads.
    pub fn cancel(&self) {
        if let Ok(mut signal) = self.control.stopped.lock() {
            *signal = true;
            self.control.wake.notify_all();
        }
    }
    /// Joins every capture thread. The owner must first stop the provider to interrupt local reads.
    pub fn join(mut self) {
        self.cancel();
        for thread in self.threads.drain(..) {
            let _joined = thread.join();
        }
    }
}
fn stopped(control: &Control) -> bool {
    control.stopped.lock().map(|v| *v).unwrap_or(true)
}
fn agent(config: &Config) -> ureq::Agent {
    ureq::AgentBuilder::new()
        .timeout(Duration::from_millis(config.request_timeout_ms))
        .redirects(0)
        .build()
}
fn api(config: &Config, token: &str, action: &str, params: Value) -> Result<Value, Error> {
    // Call sites own a closed action list. No model or Remote caller supplies an action here.
    let response = agent(config)
        .post(&format!("http://127.0.0.1:{}/{action}", config.api_port))
        .set("Authorization", &format!("Bearer {token}"))
        .send_json(params)
        .map_err(|_| Error::Provider)?;
    let mut bytes = Vec::new();
    response
        .into_reader()
        .take(config.response_bytes + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() as u64 > config.response_bytes {
        return Err(Error::Provider);
    }
    let value: Value = serde_json::from_slice(&bytes).map_err(|_| Error::Provider)?;
    if value["retcode"] != 0 || value["status"] != "ok" {
        return Err(Error::Provider);
    }
    Ok(value["data"].clone())
}
fn authorize(config: &Config, token: &str) -> Result<(), Error> {
    let info = api(config, token, "get_login_info", json!({}))?;
    let account = match &info["user_id"] {
        Value::String(s) => s.clone(),
        Value::Number(n) => n.to_string(),
        _ => return Err(Error::Scope),
    };
    if account != config.account {
        return Err(Error::Scope);
    }
    Ok(())
}
fn observe(
    config: &Config,
    store: &Arc<Mutex<Store>>,
    grants: &[String],
    value: &Value,
) -> Result<(), Error> {
    let identity = match &value["self_id"] {
        Value::String(s) => s.clone(),
        Value::Number(n) => n.to_string(),
        _ => return Err(Error::Scope),
    };
    if identity != config.account {
        return Err(Error::Scope);
    }
    let mut store = store.lock().map_err(|_| Error::Provider)?;
    match qq_inbox::stage(
        &mut store,
        &config.account,
        grants,
        value,
        config.response_bytes as usize,
    ) {
        Ok(_) => qq_inbox::replay(&mut store, &config.account, grants),
        Err(Error::Scope) => Ok(()), // Account is checked by authorize; conversation grants intentionally filter observations.
        Err(error) => Err(error),
    }
}

fn observe_history(
    config: &Config,
    store: &Arc<Mutex<Store>>,
    grants: &[String],
    value: &Value,
    peer: &str,
) -> Result<(), Error> {
    let mut scoped = value.clone();
    if value["message_type"] == "private" && value["target_id"].is_null() {
        let sender = match &value["user_id"] {
            Value::String(s) => s.clone(),
            Value::Number(n) => n.to_string(),
            _ => return Err(Error::Record),
        };
        if sender == config.account {
            scoped["target_id"] = json!(peer);
        }
    }
    observe(config, store, grants, &scoped)
}
fn live(
    config: &Config,
    token: &str,
    store: &Arc<Mutex<Store>>,
    grants: &[String],
    control: &Control,
) -> Result<(), Error> {
    authorize(config, token)?;
    qq_inbox::replay(
        &mut *store.lock().map_err(|_| Error::Provider)?,
        &config.account,
        grants,
    )?;
    let response = agent(config)
        .get(&format!("http://127.0.0.1:{}/_events", config.api_port))
        .set("Authorization", &format!("Bearer {token}"))
        .call()
        .map_err(|_| Error::Provider)?;
    let mut input = BufReader::new(response.into_reader());
    control.health.lock().map_err(|_| Error::Provider)?["live"] = json!("connected");
    let mut event = Vec::new();
    while !stopped(control) {
        let mut line = Vec::new();
        let read = input
            .by_ref()
            .take(config.response_bytes + 1)
            .read_until(b'\n', &mut line)?;
        if read == 0 {
            return Err(Error::Provider);
        }
        if read as u64 > config.response_bytes {
            return Err(Error::Record);
        }
        if line == b"\n" || line == b"\r\n" {
            if !event.is_empty() {
                let value: Value = serde_json::from_slice(&event).map_err(|_| Error::Record)?;
                if matches!(
                    value["post_type"].as_str(),
                    Some("message" | "message_sent")
                ) {
                    observe(config, store, grants, &value)?;
                }
                event.clear();
            }
        } else if let Some(data) = line.strip_prefix(b"data:") {
            if event.len() + data.len() > config.response_bytes as usize {
                return Err(Error::Record);
            }
            event.extend_from_slice(data);
            event.push(b'\n');
        }
    }
    Ok(())
}
fn sweep(
    config: &Config,
    token: &str,
    store: &Arc<Mutex<Store>>,
    grants: &[String],
    control: &Control,
) -> Result<(), Error> {
    authorize(config, token)?;
    for (list_action, id_field, prefix, history_action) in [
        (
            "get_friend_list",
            "user_id",
            "qq:private:",
            "get_friend_msg_history",
        ),
        (
            "get_group_list",
            "group_id",
            "qq:group:",
            "get_group_msg_history",
        ),
    ] {
        let list = api(config, token, list_action, json!({}))?;
        let peers = list.as_array().ok_or(Error::Record)?;
        for peer in peers {
            if stopped(control) {
                return Ok(());
            }
            let id = match &peer[id_field] {
                Value::String(s) => s.clone(),
                Value::Number(n) => n.to_string(),
                _ => return Err(Error::Record),
            };
            let conversation = format!("{prefix}{id}");
            if !grants.is_empty() && !grants.contains(&conversation) {
                continue;
            }
            let mut cursor: i64 = {
                let store = store.lock().map_err(|_| Error::Provider)?;
                store
                    .db
                    .query_row(
                        "SELECT cursor FROM qq_history WHERE account=?1 AND conversation=?2",
                        params![config.account, conversation],
                        |r| r.get(0),
                    )
                    .optional()?
                    .unwrap_or(0)
            };
            // Always observe the latest page while a durable older sweep is in progress.
            let head = api(
                config,
                token,
                history_action,
                json!({(id_field):id,"count":config.history_rows,"reverseOrder":true}),
            )?;
            for message in head["messages"].as_array().ok_or(Error::Record)? {
                observe_history(config, store, grants, message, &id)?;
            }
            for _ in 0..config.history_pages {
                if stopped(control) {
                    return Ok(());
                }
                let page = api(
                    config,
                    token,
                    history_action,
                    json!({(id_field):id,"message_seq":cursor,"count":config.history_rows,"reverseOrder":true}),
                )?;
                let messages = page["messages"].as_array().ok_or(Error::Record)?;
                let mut oldest = i64::MAX;
                for message in messages {
                    let seq = match &message["message_seq"] {
                        Value::Number(n) => n.as_i64(),
                        Value::String(s) => s.parse().ok(),
                        _ => None,
                    }
                    .filter(|n| *n > 0)
                    .ok_or(Error::Record)?;
                    oldest = oldest.min(seq);
                    observe_history(config, store, grants, message, &id)?;
                }
                let complete = messages.is_empty() || oldest <= 1;
                let next = if complete { 0 } else { oldest - 1 };
                if cursor != 0 && next >= cursor {
                    return Err(Error::Record);
                }
                store.lock().map_err(|_| Error::Provider)?.db.execute("INSERT INTO qq_history(account,conversation,cursor,complete) VALUES (?1,?2,?3,?4) ON CONFLICT(account,conversation) DO UPDATE SET cursor=excluded.cursor,complete=excluded.complete",params![config.account,conversation,next,complete])?;
                cursor = next;
                if complete {
                    break;
                }
            }
        }
    }
    Ok(())
}
