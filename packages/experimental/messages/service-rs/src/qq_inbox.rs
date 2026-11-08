//! Durable, scoped OneBot text observations. Unsupported events remain quarantined, never fabricated as text.
use crate::{Error, Message, Store};
use rusqlite::params;
use serde_json::Value;
use sha2::{Digest, Sha256};

fn id(value: &Value) -> Option<String> {
    match value {
        Value::String(s) if !s.is_empty() => Some(s.clone()),
        Value::Number(n) if n.is_i64() || n.is_u64() => Some(n.to_string()),
        _ => None,
    }
}
fn conversation(value: &Value, account: &str) -> Result<String, Error> {
    if id(&value["self_id"]).as_deref() != Some(account) {
        return Err(Error::Scope);
    }
    match value["message_type"].as_str() {
        Some("group") => id(&value["group_id"])
            .map(|s| format!("qq:group:{s}"))
            .ok_or(Error::Record),
        Some("private") => {
            let sender = id(&value["user_id"]).ok_or(Error::Record)?;
            let peer = if sender == account {
                id(&value["target_id"]).ok_or(Error::Record)?
            } else {
                sender
            };
            Ok(format!("qq:private:{peer}"))
        }
        _ => Err(Error::Record),
    }
}
/// Commits a raw scoped message before normalization, so a crash cannot turn receipt into loss.
/// Scope failures and malformed account identities write nothing.
pub fn stage(
    store: &mut Store,
    account: &str,
    grants: &[String],
    raw: &Value,
    max_bytes: usize,
) -> Result<String, Error> {
    let conversation = conversation(raw, account)?;
    if !grants.is_empty() && !grants.contains(&conversation) {
        return Err(Error::Scope);
    }
    let payload = serde_json::to_vec(raw).map_err(|_| Error::Record)?;
    if payload.len() > max_bytes {
        return Err(Error::Record);
    }
    let identity = format!("{:x}", Sha256::digest(&payload));
    if let (Some(sequence), Some(short_id)) = (id(&raw["message_seq"]), id(&raw["message_id"])) {
        let message_id = Message::id_for(
            "qq",
            account,
            &conversation,
            &format!("{sequence}:{short_id}"),
        )?;
        if crate::message_deleted(&store.db, &message_id)? {
            return Ok(identity);
        }
    }
    store.db.execute("INSERT OR IGNORE INTO qq_inbox(id,account,conversation,payload,state) VALUES (?1,?2,?3,?4,'queued')",params![identity,account,conversation,payload])?;
    Ok(identity)
}
fn normalize(store: &Store, raw: &Value, account: &str) -> Result<Message, Error> {
    if !matches!(raw["post_type"].as_str(), Some("message" | "message_sent"))
        || raw["status"] == "deleted"
    {
        return Err(Error::Record);
    }
    let sequence = id(&raw["message_seq"]).ok_or(Error::Record)?;
    let short_id = id(&raw["message_id"]).ok_or(Error::Record)?;
    let sender = id(&raw["user_id"]).ok_or(Error::Record)?;
    let segments = raw["message"].as_array().ok_or(Error::Record)?;
    let mut text = String::new();
    for segment in segments {
        if segment["type"] != "text" {
            return Err(Error::Record);
        }
        text.push_str(segment["data"]["text"].as_str().ok_or(Error::Record)?);
    }
    if text.is_empty() {
        return Err(Error::Record);
    }
    let seconds = raw["time"]
        .as_i64()
        .filter(|s| *s >= 0)
        .ok_or(Error::Record)?;
    let timestamp: Option<String> = store.db.query_row(
        "SELECT strftime('%Y-%m-%dT%H:%M:%SZ',?1,'unixepoch')",
        [seconds],
        |r| r.get(0),
    )?;
    Ok(Message {
        platform: "qq".into(),
        account: account.into(),
        conversation: conversation(raw, account)?,
        native_id: format!("{sequence}:{short_id}"),
        sender,
        text,
        occurred_at: timestamp.ok_or(Error::Record)?,
    })
}
/// Replays admitted queued messages inside current grants. Journal de-duplication makes crash replay safe.
/// Unsupported formats remain quarantined with a content-free code for later explicit recovery.
pub fn replay(store: &mut Store, account: &str, grants: &[String]) -> Result<(), Error> {
    let grants = serde_json::to_string(grants).map_err(|_| Error::Record)?;
    loop {
        let pending = {
            let mut statement = store.db.prepare("SELECT id,payload FROM qq_inbox WHERE account=?1 AND state='queued' AND (?2='[]' OR conversation IN (SELECT value FROM json_each(?2))) ORDER BY rowid LIMIT 1")?;
            let rows = statement
                .query_map(params![account, grants], |r| {
                    Ok((r.get::<_, String>(0)?, r.get::<_, Vec<u8>>(1)?))
                })?
                .collect::<Result<Vec<_>, _>>()?;
            rows
        };
        let Some((identity, payload)) = pending.into_iter().next() else {
            return Ok(());
        };
        let raw: Value = serde_json::from_slice(&payload).map_err(|_| Error::Record)?;
        match normalize(store, &raw, account) {
            Ok(message) => {
                store.ingest(&format!("qq:{account}"), account, &identity, &[message])?;
                store.db.execute(
                    "UPDATE qq_inbox SET state='applied',error=NULL WHERE id=?",
                    [identity],
                )?;
            }
            Err(Error::Record) => {
                store.db.execute("UPDATE qq_inbox SET state='quarantined',error='unsupported_message' WHERE id=?",[identity])?;
            }
            Err(error) => return Err(error),
        }
    }
}
/// Returns content-free durable delivery counters for a source's current conversation grants.
pub fn status(store: &Store, account: &str, grants: &[String]) -> Result<Value, Error> {
    let grants = serde_json::to_string(grants).map_err(|_| Error::Record)?;
    let mut statement = store.db.prepare("SELECT state,count(*) FROM qq_inbox WHERE account=?1 AND (?2='[]' OR conversation IN (SELECT value FROM json_each(?2))) GROUP BY state")?;
    let mut result = serde_json::json!({"queued":0,"applied":0,"quarantined":0});
    for row in statement.query_map(params![account, grants], |r| {
        Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?))
    })? {
        let (state, count) = row?;
        result[state] = serde_json::json!(count);
    }
    Ok(result)
}
