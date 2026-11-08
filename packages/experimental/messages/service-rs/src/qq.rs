//! Managed LLBot child. Only fixed login and read APIs are proxied; upstream secrets stay in native credentials.
use crate::{credentials, provider, qq_capture, qq_inbox, Error, Store};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::HashSet,
    fs,
    io::Read,
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{Arc, Condvar, Mutex},
    thread::{self, JoinHandle},
    time::Duration,
};
use zeroize::Zeroizing;

/// Explicit provider network and installation budgets selected by the Host profile.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Config {
    pub account: String,
    pub web_port: u16,
    pub api_port: u16,
    pub request_timeout_ms: u64,
    pub download_timeout_ms: u64,
    pub operation_timeout_ms: u64,
    pub expanded_bytes: u64,
    pub archive_entries: usize,
    pub response_bytes: u64,
    pub retry_interval_ms: u64,
    pub history_interval_ms: u64,
    pub history_pages: usize,
    pub history_rows: usize,
}
impl Config {
    /// Rejects unavailable accounts, public-service ports, collisions, and unbounded work.
    pub fn validate(&self, accounts: &HashSet<String>) -> Result<(), Error> {
        if !accounts.contains(&self.account)
            || self.account.is_empty()
            || !self.account.bytes().all(|b| b.is_ascii_digit())
        {
            return Err(Error::Scope);
        }
        if self.web_port < 1024
            || self.api_port < 1024
            || self.web_port == self.api_port
            || self.request_timeout_ms == 0
            || self.request_timeout_ms > u32::MAX as u64
            || self.download_timeout_ms == 0
            || self.download_timeout_ms > u32::MAX as u64
            || self.operation_timeout_ms == 0
            || self.operation_timeout_ms > i32::MAX as u64
            || self.operation_timeout_ms < self.download_timeout_ms
            || self.expanded_bytes == 0
            || self.archive_entries == 0
            || !(1024..=1_048_576).contains(&self.response_bytes)
            || !(1..=u32::MAX as u64).contains(&self.retry_interval_ms)
            || !(1..=u32::MAX as u64).contains(&self.history_interval_ms)
            || !(1..=1000).contains(&self.history_pages)
            || !(1..=100).contains(&self.history_rows)
        {
            return Err(Error::Record);
        }
        Ok(())
    }
}
struct Running {
    child: Child,
    config: Config,
    token: Zeroizing<String>,
    capture: Option<qq_capture::Capture>,
}
struct State {
    home: PathBuf,
    accounts: HashSet<String>,
    running: Mutex<Option<Running>>,
    store: Arc<Mutex<Store>>,
    grants: Vec<String>,
    intent: Mutex<Option<Config>>,
    last_error: Mutex<bool>,
    transition: Mutex<()>,
}
struct Supervisor {
    stopped: Mutex<bool>,
    wake: Condvar,
}
/// Owns the provider and capture workers; unexpected exits are retried independently of browser observations.
pub struct Manager {
    state: Arc<State>,
    supervisor: Arc<Supervisor>,
    thread: Option<JoinHandle<()>>,
}
impl Manager {
    /// Starts an idle supervisor. No executable or credential is used before a Host start request.
    pub fn new(
        home: PathBuf,
        accounts: HashSet<String>,
        store: Arc<Mutex<Store>>,
        grants: Vec<String>,
    ) -> Self {
        let state = Arc::new(State {
            home,
            accounts,
            running: Mutex::new(None),
            store,
            grants,
            intent: Mutex::new(None),
            last_error: Mutex::new(false),
            transition: Mutex::new(()),
        });
        let supervisor = Arc::new(Supervisor {
            stopped: Mutex::new(false),
            wake: Condvar::new(),
        });
        let (owned, signal) = (state.clone(), supervisor.clone());
        let thread = thread::spawn(move || loop {
            let stopped = match signal.stopped.lock() {
                Ok(s) => s,
                Err(_) => break,
            };
            if *stopped {
                break;
            }
            let config = match owned.intent.lock() {
                Ok(c) => c.clone(),
                Err(_) => break,
            };
            let Some(config) = config else {
                let _wait = signal.wake.wait(stopped);
                continue;
            };
            drop(stopped);
            {
                let _transition = match owned.transition.lock() {
                    Ok(t) => t,
                    Err(_) => break,
                };
                if signal.stopped.lock().map(|s| *s).unwrap_or(true) {
                    break;
                }
                let accepted = match owned.intent.lock() {
                    Ok(c) => c.clone(),
                    Err(_) => break,
                };
                if let Some(accepted) = accepted {
                    let exited = owned
                        .running
                        .lock()
                        .map(|mut running| {
                            running
                                .as_mut()
                                .is_none_or(|r| r.child.try_wait().ok().flatten().is_some())
                        })
                        .unwrap_or(false);
                    if exited {
                        if let Ok(mut error) = owned.last_error.lock() {
                            *error = false;
                        }
                        if owned.start(accepted).is_err() {
                            if let Ok(mut error) = owned.last_error.lock() {
                                *error = true;
                            }
                            eprintln!("qq_provider_restart_failed");
                        }
                    }
                }
            }
            let stopped = match signal.stopped.lock() {
                Ok(s) => s,
                Err(_) => break,
            };
            if *stopped {
                break;
            }
            let _wait = signal
                .wake
                .wait_timeout(stopped, Duration::from_millis(config.retry_interval_ms));
        });
        Self {
            state,
            supervisor,
            thread: Some(thread),
        }
    }
    /// Fixed Host operations; start, stop, and credential replacement serialize with automatic restart.
    pub fn control(&self, method: &str, params: &Value) -> Result<Value, Error> {
        if method == "provider_stop" {
            *self.state.intent.lock().map_err(|_| Error::Provider)? = None;
        }
        if matches!(
            method,
            "provider_start" | "provider_stop" | "provider_authorize"
        ) {
            let _transition = self.state.transition.lock().map_err(|_| Error::Provider)?;
            let result = self.state.control(method, params);
            if let Ok(_signal) = self.supervisor.stopped.lock() {
                self.supervisor.wake.notify_all();
            }
            result
        } else {
            self.state.control(method, params)
        }
    }
    /// Checks automatic restart intent as well as owned readers before destructive data management.
    pub fn account_paused(&self, account: &str) -> Result<bool, Error> {
        self.state.account_paused(account)
    }
    /// Returns authorized capture counters without login material.
    pub fn account_status(&self, account: &str) -> Result<Value, Error> {
        self.state.account_status(account)
    }
    #[cfg(feature = "native-test-fixtures")]
    /// Returns the owned child identity for process-lifetime acceptance tests.
    pub fn child_id_for_test(&self) -> Result<Option<u32>, Error> {
        Ok(self
            .state
            .running
            .lock()
            .map_err(|_| Error::Provider)?
            .as_ref()
            .map(|r| r.child.id()))
    }
    #[cfg(feature = "native-test-fixtures")]
    /// Crashes only the test manager's owned child to exercise automatic recovery.
    pub fn crash_for_test(&self) -> Result<(), Error> {
        self.state
            .running
            .lock()
            .map_err(|_| Error::Provider)?
            .as_mut()
            .ok_or(Error::Provider)?
            .child
            .kill()?;
        Ok(())
    }
}
impl State {
    fn artifact(&self) -> Result<provider::Artifact, Error> {
        provider::llbot_artifact(std::env::consts::OS, std::env::consts::ARCH)
    }
    fn cache(&self) -> PathBuf {
        self.home.join("provider-cache")
    }
    fn credential(&self, account: &str) -> Result<keyring_core::Entry, Error> {
        if !self.accounts.contains(account) {
            return Err(Error::Scope);
        }
        let identity = format!(
            "{:x}:{account}",
            Sha256::digest(self.home.to_string_lossy().as_bytes())
        );
        credentials::named_entry("Cantilune.Messages.QQ.Provider", &identity)
    }
    /// Returns account-scoped capture counters without login images, credentials, or upstream errors.
    pub fn account_paused(&self, account: &str) -> Result<bool, Error> {
        if !self.accounts.contains(account) {
            return Err(Error::Scope);
        }
        if self
            .intent
            .lock()
            .map_err(|_| Error::Provider)?
            .as_ref()
            .is_some_and(|c| c.account == account)
        {
            return Ok(false);
        }
        Ok(self
            .running
            .lock()
            .map_err(|_| Error::Provider)?
            .as_ref()
            .is_none_or(|r| r.config.account != account))
    }
    /// Returns account-scoped capture counters without login images, credentials, or upstream errors.
    pub fn account_status(&self, account: &str) -> Result<Value, Error> {
        if !self.accounts.contains(account) {
            return Err(Error::Scope);
        }
        let slot = self.running.lock().map_err(|_| Error::Provider)?;
        let Some(run) = slot.as_ref().filter(|r| r.config.account == account) else {
            return Ok(json!({"state":"stopped","coverage":"partial-text"}));
        };
        let store = self.store.lock().map_err(|_| Error::Provider)?;
        Ok(
            json!({"coverage":"partial-text","capture":run.capture.as_ref().map(|c| c.health()).transpose()?,"deliveries":qq_inbox::status(&store,account,&self.grants)?,"messages":store.account_totals_scoped(account,&self.grants)?.0}),
        )
    }
    /// Executes Host management operations; arbitrary URLs, executable paths, and QQ actions are rejected.
    pub fn control(&self, method: &str, p: &Value) -> Result<Value, Error> {
        match method {
            "provider_status" => {
                let mut slot = self.running.lock().map_err(|_| Error::Provider)?;
                let state = match slot.as_mut() {
                    None => {
                        if self.intent.lock().map_err(|_| Error::Provider)?.is_none() {
                            "stopped"
                        } else if *self.last_error.lock().map_err(|_| Error::Provider)? {
                            "unavailable"
                        } else {
                            "starting"
                        }
                    }
                    Some(run) => {
                        if run.child.try_wait()?.is_some() {
                            "exited"
                        } else {
                            "running"
                        }
                    }
                };
                let mut result = json!({"state":state,"provider":"llbot","version":"8.3.2","platform_supported":self.artifact().is_ok()});
                if let Some(run) = slot.as_ref() {
                    if let Some(capture) = run.capture.as_ref() {
                        result["capture"] = capture.health()?;
                    }
                    result["deliveries"] = qq_inbox::status(
                        &*self.store.lock().map_err(|_| Error::Provider)?,
                        &run.config.account,
                        &self.grants,
                    )?;
                }
                drop(slot);
                if state == "running" {
                    if let Ok(Value::Object(login)) = self.login() {
                        result.as_object_mut().ok_or(Error::Provider)?.extend(login);
                    }
                }
                Ok(result)
            }
            "provider_prepare" => {
                let config: Config =
                    serde_json::from_value(p.clone()).map_err(|_| Error::Record)?;
                config.validate(&self.accounts)?;
                let artifact = self.artifact()?;
                provider::install(
                    &self.cache(),
                    &artifact,
                    &provider::InstallLimits {
                        timeout_ms: config.download_timeout_ms,
                        expanded_bytes: config.expanded_bytes,
                        entries: config.archive_entries,
                    },
                )?;
                Ok(json!({"installed":true,"provider":"llbot","version":"8.3.2"}))
            }
            "provider_authorize" => {
                let account = p["account"].as_str().ok_or(Error::Scope)?;
                let token =
                    Zeroizing::new(p["token"].as_str().ok_or(Error::Record)?.trim().to_owned());
                if token.is_empty() || token.len() > 8192 || token.chars().any(char::is_control) {
                    return Err(Error::Record);
                }
                let entry = self.credential(account)?;
                *self.intent.lock().map_err(|_| Error::Provider)? = None;
                self.stop()?;
                entry
                    .set_secret(token.as_bytes())
                    .map_err(|_| Error::Credential)?;
                Ok(json!({"saved":true}))
            }
            "provider_start" => {
                let config: Config =
                    serde_json::from_value(p.clone()).map_err(|_| Error::Record)?;
                config.validate(&self.accounts)?;
                *self.intent.lock().map_err(|_| Error::Provider)? = Some(config.clone());
                *self.last_error.lock().map_err(|_| Error::Provider)? = false;
                Ok(json!({"accepted":true}))
            }
            "provider_stop" => {
                *self.intent.lock().map_err(|_| Error::Provider)? = None;
                self.stop()?;
                Ok(json!({"stopped":true}))
            }
            "provider_login" => self.login(),
            _ => Err(Error::Record),
        }
    }
    fn start(&self, config: Config) -> Result<(), Error> {
        self.stop()?;
        let artifact = self.artifact()?;
        let installed = self.cache().join(&artifact.id);
        provider::install(
            &self.cache(),
            &artifact,
            &provider::InstallLimits {
                timeout_ms: config.download_timeout_ms,
                expanded_bytes: config.expanded_bytes,
                entries: config.archive_entries,
            },
        )?;
        let manifest = provider::verify(&installed, &artifact)?;
        if self.intent.lock().map_err(|_| Error::Provider)?.as_ref() != Some(&config) {
            return Err(Error::Provider);
        }
        let secret = Zeroizing::new(match self.credential(&config.account)?.get_secret() {
            Ok(secret) => secret,
            Err(keyring_core::Error::NoEntry) => Vec::new(),
            Err(_) => return Err(Error::Credential),
        });
        let auth =
            Zeroizing::new(String::from_utf8(secret.to_vec()).map_err(|_| Error::Credential)?);
        let work = self.home.join("qq-provider").join(&config.account);
        let _lease = crate::Store::lease(&work)?;
        // Installation remains immutable. The engine reads default_config.json beside its module.
        for (relative, expected) in manifest
            .files
            .iter()
            .filter(|(p, _)| p.starts_with("bin/llbot/"))
        {
            let target = work.join(relative.trim_start_matches("bin/llbot/"));
            if let Some(parent) = target.parent() {
                fs::create_dir_all(parent)?;
            }
            if fs::symlink_metadata(&target).is_ok_and(|m| m.file_type().is_symlink()) {
                return Err(Error::Provider);
            }
            fs::copy(installed.join(relative), &target)?;
            if format!("{:x}", Sha256::digest(fs::read(&target)?)) != *expected {
                return Err(Error::Provider);
            }
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(work.join("node"), fs::Permissions::from_mode(0o700))?;
        }
        let data = work.join("data");
        fs::create_dir_all(&data)?;
        if data.join("auth_token.txt").exists() {
            return Err(Error::Credential);
        }
        let mut random = Zeroizing::new([0u8; 32]);
        getrandom::fill(&mut *random).map_err(|_| Error::Credential)?;
        let token = Zeroizing::new(
            random
                .iter()
                .map(|b| format!("{b:02x}"))
                .collect::<String>(),
        );
        private_write(&data.join("webui_token.txt"), token.as_bytes())?;
        let defaults = json!({
            "webui":{"enable":true,"host":"127.0.0.1","port":config.web_port},
            "ob11":{"enable":true,"connect":[{"type":"http","enable":true,"host":"127.0.0.1","port":config.api_port,"token":*token}]},
            "milky":{"enable":false},"satori":{"enable":false},"enableLocalFile2Url":false,"log":false,"logLevel":"error","msgCacheExpire":120,
        });
        let bytes = serde_json::to_vec(&defaults).map_err(|_| Error::Record)?;
        private_write(&work.join("default_config.json"), &bytes)?;
        private_write(
            &data.join(format!("config_{}.json", config.account)),
            &bytes,
        )?;
        // No inherited NODE_OPTIONS, debugging hooks, argv token, shell, or stdout/stderr forwarding.
        let mut command = Command::new(work.join("node"));
        command
            .arg(work.join("llbot.js"))
            .args(["-q", &config.account])
            .args(["--protocol", std::env::consts::OS])
            .current_dir(&work)
            .env_clear()
            .env("PATH", "/usr/bin:/bin")
            .env("AUTH_TOKEN", &*auth)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        for name in ["HOME", "USERPROFILE", "SystemRoot", "TEMP", "TMPDIR"] {
            if let Some(value) = std::env::var_os(name) {
                command.env(name, value);
            }
        }
        if self.intent.lock().map_err(|_| Error::Provider)?.as_ref() != Some(&config) {
            return Err(Error::Provider);
        }
        let child = command.spawn()?;
        let capture = qq_capture::Capture::start(
            config.clone(),
            &token,
            self.store.clone(),
            self.grants.clone(),
        );
        *self.running.lock().map_err(|_| Error::Provider)? = Some(Running {
            child,
            config,
            token,
            capture: Some(capture),
        });
        Ok(())
    }
    /// Terminates and reaps the owned child before releasing account state; never targets QQ.app.
    pub fn stop(&self) -> Result<(), Error> {
        if let Some(mut running) = self.running.lock().map_err(|_| Error::Provider)?.take() {
            if let Some(capture) = running.capture.as_ref() {
                capture.cancel();
            }
            if running.child.try_wait()?.is_none() {
                running.child.kill()?;
            }
            running.child.wait()?;
            if let Some(capture) = running.capture.take() {
                capture.join();
            }
        }
        Ok(())
    }
    fn login(&self) -> Result<Value, Error> {
        let mut slot = self.running.lock().map_err(|_| Error::Provider)?;
        let running = slot.as_mut().ok_or(Error::Provider)?;
        if running.child.try_wait()?.is_some() {
            return Err(Error::Provider);
        }
        let info = request(running, "login-info")?;
        let auth = request(running, "auth-token/status")?;
        let valid = auth["data"]["validation"]
            .as_str()
            .filter(|s| ["idle", "validating", "valid", "invalid", "error"].contains(s))
            .ok_or(Error::Provider)?;
        let online = info["data"]["online"].as_bool().unwrap_or(false);
        if online && info["data"]["uin"].as_str() != Some(&running.config.account) {
            return Err(Error::Scope);
        }
        let mut result = json!({"online":online,"authorization":valid});
        if !online && valid == "valid" {
            let qr = request(running, "login-qrcode")?;
            if let Some(png) = qr["data"]["pngBase64"]
                .as_str()
                .and_then(|s| s.strip_prefix("data:image/png;base64,"))
                .filter(|s| {
                    s.len() <= 262144
                        && s.bytes()
                            .all(|b| b.is_ascii_alphanumeric() || b"+/=".contains(&b))
                })
            {
                result["qr_png_base64"] = json!(png);
            }
        }
        Ok(result)
    }
}
fn request(run: &Running, path: &str) -> Result<Value, Error> {
    let auth = format!("{:x}", Sha256::digest(run.token.as_bytes()));
    let response = ureq::AgentBuilder::new()
        .timeout(Duration::from_millis(run.config.request_timeout_ms))
        .redirects(0)
        .build()
        .get(&format!(
            "http://127.0.0.1:{}/api/{path}",
            run.config.web_port
        ))
        .set("X-Webui-Token", &auth)
        .call()
        .map_err(|_| Error::Provider)?;
    let mut data = Vec::new();
    response
        .into_reader()
        .take(run.config.response_bytes + 1)
        .read_to_end(&mut data)?;
    if data.len() as u64 > run.config.response_bytes {
        return Err(Error::Provider);
    }
    let result: Value = serde_json::from_slice(&data).map_err(|_| Error::Provider)?;
    if result["success"] != true {
        return Err(Error::Provider);
    }
    Ok(result)
}
fn private_write(path: &Path, bytes: &[u8]) -> Result<(), Error> {
    use std::io::Write;
    let mut options = fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    if fs::symlink_metadata(path).is_ok_and(|m| m.file_type().is_symlink()) {
        return Err(Error::Provider);
    }
    let mut file = options.open(path)?;
    file.write_all(bytes)?;
    file.sync_all()?;
    Ok(())
}
impl Drop for Manager {
    fn drop(&mut self) {
        if let Ok(mut signal) = self.supervisor.stopped.lock() {
            *signal = true;
            self.supervisor.wake.notify_all();
        }
        let _stopped = self.control("provider_stop", &json!({}));
        if let Some(thread) = self.thread.take() {
            let _joined = thread.join();
        }
    }
}

impl Drop for Running {
    fn drop(&mut self) {
        if let Some(capture) = self.capture.as_ref() {
            capture.cancel();
        }
        let _killed = self.child.kill();
        let _reaped = self.child.wait();
        if let Some(capture) = self.capture.take() {
            capture.join();
        }
    }
}
