//! Host-only bounded snapshots and scoped deletion. Export snapshots live in memory until closed or process exit.
use crate::{Error, Store};
use rusqlite::{params, OptionalExtension};
use serde_json::{json, Value};
use std::{
    collections::HashSet,
    sync::{Arc, Mutex},
};
use uuid::Uuid;
/// Owns in-memory export snapshots under one native session's immutable account and conversation grants.
pub struct Management {
    imports: crate::archive_import::Imports,
    store: Arc<Mutex<Store>>,
    accounts: HashSet<String>,
    grants: Vec<String>,
}
impl Management {
    /// Creates memory-only snapshot tables; no export file path is accepted from a caller.
    pub fn new(
        store: Arc<Mutex<Store>>,
        accounts: HashSet<String>,
        grants: Vec<String>,
    ) -> Result<Self, Error> {
        store.lock().map_err(|_| Error::Provider)?.db.execute_batch("PRAGMA temp_store=MEMORY; CREATE TEMP TABLE export_jobs(id TEXT PRIMARY KEY,account TEXT NOT NULL); CREATE TEMP TABLE export_items(job TEXT NOT NULL,id TEXT NOT NULL,payload TEXT NOT NULL,PRIMARY KEY(job,id));")?;
        Ok(Self {
            imports: crate::archive_import::Imports::new(
                store.clone(),
                accounts.clone(),
                grants.clone(),
            ),
            store,
            accounts,
            grants,
        })
    }
    /// Processes fixed export and import methods. The host checks capture is paused before import commit or deletion.
    pub fn control(&self, method: &str, p: &Value) -> Result<Value, Error> {
        if method.starts_with("data_import_") {
            return self.imports.control(method, p);
        }
        match method {
            "data_export_begin" => {
                let account = p["account"]
                    .as_str()
                    .filter(|a| self.accounts.contains(*a))
                    .ok_or(Error::Scope)?;
                let max_bytes = p["max_bytes"]
                    .as_u64()
                    .filter(|n| *n > 0 && *n <= i64::MAX as u64)
                    .ok_or(Error::Record)?;
                let max_jobs = p["max_jobs"]
                    .as_u64()
                    .filter(|n| *n > 0)
                    .ok_or(Error::Record)?;
                let mut store = self.store.lock().map_err(|_| Error::Provider)?;
                let grants = serde_json::to_string(&self.grants).map_err(|_| Error::Record)?;
                let tx = store.db.transaction()?;
                let jobs: i64 =
                    tx.query_row("SELECT count(*) FROM export_jobs", [], |r| r.get(0))?;
                if u64::try_from(jobs).map_err(|_| Error::Record)? >= max_jobs {
                    return Err(Error::Busy);
                }
                let bytes: i64 = tx.query_row("SELECT coalesce(sum(length(CAST(payload AS BLOB))+1),0) FROM messages WHERE json_extract(payload,'$.account')=?1 AND (?2='[]' OR json_extract(payload,'$.conversation') IN (SELECT value FROM json_each(?2)))",params![account,grants],|r|r.get(0))?;
                if u64::try_from(bytes).map_err(|_| Error::Record)? > max_bytes {
                    return Err(Error::Record);
                }
                let job = Uuid::new_v4().to_string();
                tx.execute(
                    "INSERT INTO export_jobs VALUES (?1,?2)",
                    params![job, account],
                )?;
                let count = tx.execute("INSERT INTO export_items SELECT ?1,id,payload FROM messages WHERE json_extract(payload,'$.account')=?2 AND (?3='[]' OR json_extract(payload,'$.conversation') IN (SELECT value FROM json_each(?3)))",params![job,account,grants])?;
                tx.commit()?;
                Ok(json!({"job":job,"records":count,"bytes":bytes}))
            }
            "data_export_page" | "data_export_close" => {
                let job = p["job"]
                    .as_str()
                    .filter(|s| Uuid::parse_str(s).is_ok())
                    .ok_or(Error::Record)?;
                let store = self.store.lock().map_err(|_| Error::Provider)?;
                let account: String = store
                    .db
                    .query_row("SELECT account FROM export_jobs WHERE id=?", [job], |r| {
                        r.get(0)
                    })
                    .optional()?
                    .ok_or(Error::Record)?;
                if !self.accounts.contains(&account) {
                    return Err(Error::Scope);
                }
                if method == "data_export_close" {
                    store
                        .db
                        .execute("DELETE FROM export_items WHERE job=?", [job])?;
                    store
                        .db
                        .execute("DELETE FROM export_jobs WHERE id=?", [job])?;
                    return Ok(json!({"closed":true}));
                }
                let after = p["after"].as_str().ok_or(Error::Record)?;
                let max_bytes = p["max_bytes"]
                    .as_u64()
                    .filter(|n| *n > 0 && *n <= 262144)
                    .ok_or(Error::Record)?;
                let mut statement = store.db.prepare(
                    "SELECT id,payload FROM export_items WHERE job=?1 AND id>?2 ORDER BY id",
                )?;
                let mut rows = statement.query(params![job, after])?;
                let mut result = Vec::new();
                let mut bytes = 0;
                let mut next = after.to_owned();
                let mut done = true;
                while let Some(row) = rows.next()? {
                    let payload: String = row.get(1)?;
                    if bytes + payload.len() as u64 + 1 > max_bytes {
                        if result.is_empty() {
                            return Err(Error::Record);
                        }
                        done = false;
                        break;
                    }
                    bytes += payload.len() as u64 + 1;
                    next = row.get(0)?;
                    result.push(payload);
                }
                Ok(json!({"rows":result,"after":next,"done":done}))
            }
            _ => Err(Error::Record),
        }
    }
    /// Removes only currently authorized conversations and revokes affected consumer receipts.
    /// Callers must stop all capture for this account before admission; original client databases are never opened.
    pub fn delete(&self, account: &str) -> Result<Value, Error> {
        if !self.accounts.contains(account) {
            return Err(Error::Scope);
        }
        self.imports.cancel_account(account)?;
        let mut store = self.store.lock().map_err(|_| Error::Provider)?;
        let grants = serde_json::to_string(&self.grants).map_err(|_| Error::Record)?;
        let deletion_epoch = Uuid::new_v4().to_string();
        if let Some(articles) = store.articles.as_ref() {
            if articles.has_fence(account)? {
                store.reconcile_wechat_article_fence(account)?;
            }
        }
        if let Some(articles) = store.articles.as_mut() {
            articles.delete(account, &grants, &deletion_epoch)?;
        }
        let tx = store.db.transaction()?;
        tx.execute(
            "DELETE FROM export_items WHERE job IN (SELECT id FROM export_jobs WHERE account=?)",
            [account],
        )?;
        tx.execute("DELETE FROM export_jobs WHERE account=?", [account])?;
        tx.execute(
            "DELETE FROM receipts WHERE consumer IN (SELECT id FROM consumers WHERE account=?)",
            [account],
        )?;
        tx.execute(
            "UPDATE consumers SET enabled=0,epoch=?1 WHERE account=?2",
            params![deletion_epoch, account],
        )?;
        tx.execute(
            "DELETE FROM wechat_contacts WHERE account=?1 AND (?2='[]' OR conversation IN (SELECT value FROM json_each(?2)))",
            params![account, grants],
        )?;
        tx.execute(
            "DELETE FROM wechat_group_members WHERE account=?1 AND (?2='[]' OR conversation IN (SELECT value FROM json_each(?2)))",
            params![account, grants],
        )?;
        tx.execute(
            "DELETE FROM wechat_contact_versions WHERE account=?1",
            [account],
        )?;
        tx.execute("DELETE FROM directory WHERE account=?1 AND (?2='[]' OR conversation IN (SELECT value FROM json_each(?2)))",params![account,grants])?;
        tx.execute("INSERT OR IGNORE INTO deleted_message_ids SELECT id FROM messages WHERE json_extract(payload,'$.account')=?1 AND (?2='[]' OR json_extract(payload,'$.conversation') IN (SELECT value FROM json_each(?2)))",params![account,grants])?;
        let removed = tx.execute("DELETE FROM messages WHERE json_extract(payload,'$.account')=?1 AND (?2='[]' OR json_extract(payload,'$.conversation') IN (SELECT value FROM json_each(?2)))",params![account,grants])?;
        tx.execute("DELETE FROM journal WHERE account=?1 AND (?2='[]' OR json_extract(payload,'$.conversation') IN (SELECT value FROM json_each(?2)))",params![account,grants])?;
        tx.execute("DELETE FROM qq_inbox WHERE account=?1 AND (?2='[]' OR conversation IN (SELECT value FROM json_each(?2)))",params![account,grants])?;
        tx.execute("DELETE FROM qq_history WHERE account=?1 AND (?2='[]' OR conversation IN (SELECT value FROM json_each(?2)))",params![account,grants])?;
        tx.commit()?;
        store.media_read.get_mut().take();
        Ok(json!({"deleted":removed}))
    }
}
