//! Bounded in-memory JSONL staging. A complete validated archive commits in one transaction.
use crate::{Error, Message, Store};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    sync::{Arc, Mutex},
};
use uuid::Uuid;

struct Job {
    account: String,
    expected: usize,
    bytes: usize,
    max_bytes: usize,
    rows: Vec<Message>,
}
/// Owns uncommitted imports for one native connection; dropping it discards staging.
pub struct Imports {
    store: Arc<Mutex<Store>>,
    accounts: HashSet<String>,
    grants: Vec<String>,
    jobs: Mutex<HashMap<String, Job>>,
}
impl Imports {
    /// Binds archive writes to the same immutable grants used by message queries.
    pub fn new(store: Arc<Mutex<Store>>, accounts: HashSet<String>, grants: Vec<String>) -> Self {
        Self {
            store,
            accounts,
            grants,
            jobs: Mutex::new(HashMap::new()),
        }
    }
    /// Cancels pending imports before deleting an account's captured data.
    pub fn cancel_account(&self, account: &str) -> Result<(), Error> {
        self.jobs
            .lock()
            .map_err(|_| Error::Busy)?
            .retain(|_, j| j.account != account);
        Ok(())
    }
    /// Handles staging, cancellation, and one atomic finish; accepts no local paths or credentials.
    pub fn control(&self, method: &str, p: &Value) -> Result<Value, Error> {
        let mut jobs = self.jobs.lock().map_err(|_| Error::Busy)?;
        if method == "data_import_begin" {
            let account = p["account"]
                .as_str()
                .filter(|a| self.accounts.contains(*a))
                .ok_or(Error::Scope)?;
            let number = |key: &str| {
                p[key]
                    .as_u64()
                    .and_then(|n| usize::try_from(n).ok())
                    .ok_or(Error::Record)
            };
            let max_bytes = number("max_bytes")?;
            let max_jobs = number("max_jobs")?;
            let expected = number("records")?;
            if max_bytes == 0
                || max_bytes > 1_073_741_824
                || max_jobs == 0
                || max_jobs > 16
                || expected > max_bytes
            {
                return Err(Error::Record);
            }
            if jobs.len() >= max_jobs {
                return Err(Error::Busy);
            }
            let id = Uuid::new_v4().to_string();
            jobs.insert(
                id.clone(),
                Job {
                    account: account.into(),
                    expected,
                    bytes: 0,
                    max_bytes,
                    rows: Vec::new(),
                },
            );
            return Ok(json!({"job":id}));
        }
        let id = p["job"].as_str().ok_or(Error::Record)?;
        if method == "data_import_cancel" {
            jobs.remove(id);
            return Ok(json!({"cancelled":true}));
        }
        let job = jobs.get_mut(id).ok_or(Error::Record)?;
        if method == "data_import_append" {
            let lines = p["lines"].as_str().ok_or(Error::Record)?;
            if lines.len() > 262144
                || job
                    .bytes
                    .checked_add(lines.len())
                    .is_none_or(|n| n > job.max_bytes)
            {
                return Err(Error::Record);
            }
            let rows: Vec<Message> = lines
                .lines()
                .map(serde_json::from_str)
                .collect::<Result<_, _>>()
                .map_err(|_| Error::Record)?;
            if job
                .rows
                .len()
                .checked_add(rows.len())
                .is_none_or(|n| n > job.expected)
            {
                return Err(Error::Record);
            }
            for row in &rows {
                if row.account != job.account
                    || (!self.grants.is_empty() && !self.grants.contains(&row.conversation))
                {
                    return Err(Error::Scope);
                }
                if !["wechat", "qq", "import"].contains(&row.platform.as_str())
                    || [
                        &row.account,
                        &row.conversation,
                        &row.native_id,
                        &row.sender,
                        &row.occurred_at,
                    ]
                    .iter()
                    .any(|s| s.is_empty())
                {
                    return Err(Error::Record);
                }
            }
            job.bytes += lines.len();
            job.rows.extend(rows);
            return Ok(json!({"staged":job.rows.len()}));
        }
        if method != "data_import_finish" || job.rows.len() != job.expected {
            return Err(Error::Record);
        }
        if p["account"].as_str() != Some(job.account.as_str()) {
            return Err(Error::Scope);
        }
        let mut unique = HashMap::new();
        for row in &job.rows {
            unique.insert(
                (&row.platform, &row.conversation, &row.native_id),
                row.clone(),
            );
        }
        let rows: Vec<_> = unique.into_values().collect();
        let mut store = self.store.lock().map_err(|_| Error::Busy)?;
        let source = format!("archive:{}", job.account);
        let suppressed: std::collections::HashSet<_> = store
            .ingest(&source, &job.account, id, &rows)?
            .into_iter()
            .collect();
        let mut count = job.rows.len();
        if !suppressed.is_empty() {
            for row in &job.rows {
                if suppressed.contains(&row.journal_id()?) {
                    count -= 1;
                }
            }
        }
        jobs.remove(id);
        Ok(json!({"committed":count}))
    }
}
