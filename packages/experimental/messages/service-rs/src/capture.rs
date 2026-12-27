//! Persistent capture intent and owned, cancellable source workers. Network and source reads hold no store lock.
use crate::{
    read_frame,
    source_snapshot::{database_stamp, Stamp},
    wechat::{ScanConfig, ScanFrame},
    wechat_contacts::{conversation, MAX_CONTACT_ROWS},
    Store,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashSet},
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{Arc, Condvar, Mutex},
    thread::{self, JoinHandle},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

/// User-authorized source and explicit lifecycle budgets; no secret material appears here.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct SourceSpec {
    pub id: String,
    pub scan: ScanConfig,
    pub reader: PathBuf,
    pub reader_sha256: String,
    /// Longest delay between complete sweeps.
    pub interval_ms: u64,
    /// Delay between checks for changed source files; absent sources only sweep at interval_ms.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub watch_interval_ms: Option<u64>,
    pub timeout_ms: u64,
    pub check_interval_ms: u64,
}
#[derive(Default)]
struct Signal {
    stop: bool,
    force: bool,
    finished: bool,
}
struct Control {
    signal: Mutex<Signal>,
    wake: Condvar,
    child: Mutex<Option<Child>>,
}
struct Worker {
    control: Arc<Control>,
    thread: JoinHandle<()>,
}

/// Owns source lifetimes independently of model queries. Dropping it joins every worker and child.
pub struct CaptureManager {
    store: Arc<Mutex<Store>>,
    accounts: HashSet<String>,
    grants: Vec<String>,
    workers: Mutex<BTreeMap<String, Worker>>,
}

impl CaptureManager {
    /// Restores enabled source intent only inside the new process's immutable grants.
    pub fn new(
        store: Arc<Mutex<Store>>,
        accounts: HashSet<String>,
        grants: Vec<String>,
    ) -> Result<Self, String> {
        Self::create(store, accounts, grants, true)
    }

    /// Waits for the Host's accepted source configuration before any restored reader starts.
    pub fn new_suspended(
        store: Arc<Mutex<Store>>,
        accounts: HashSet<String>,
        grants: Vec<String>,
    ) -> Result<Self, String> {
        Self::create(store, accounts, grants, false)
    }
    fn create(
        store: Arc<Mutex<Store>>,
        accounts: HashSet<String>,
        grants: Vec<String>,
        resume: bool,
    ) -> Result<Self, String> {
        let manager = Self {
            store,
            accounts,
            grants,
            workers: Mutex::new(BTreeMap::new()),
        };
        let rows: Vec<(String, bool)> = {
            let store = manager.store.lock().map_err(|_| "store_unavailable")?;
            let mut statement = store
                .db
                .prepare("SELECT config,enabled FROM capture_sources")
                .map_err(|_| "store_unavailable")?;
            let rows = statement
                .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
                .map_err(|_| "store_unavailable")?
                .collect::<Result<_, _>>()
                .map_err(|_| "store_unavailable")?;
            rows
        };
        for (raw, enabled) in rows {
            let spec: SourceSpec =
                serde_json::from_str(&raw).map_err(|_| "invalid_persisted_source")?;
            if resume && (enabled || pending(&manager.store, &spec.id)?) {
                match manager.validate(&spec) {
                    Ok(()) => manager.launch(spec)?,
                    Err(error) => {
                        manager.status(&spec.id, json!({"state":"blocked","error":error}))?
                    }
                }
            }
        }
        Ok(manager)
    }

    fn validate(&self, spec: &SourceSpec) -> Result<(), String> {
        spec.scan.validate()?;
        if spec.id.is_empty()
            || spec.id.len() > 128
            || !spec
                .id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
            || !spec.reader.is_absolute()
            || spec.reader_sha256.len() != 64
            || !spec.reader_sha256.bytes().all(|b| b.is_ascii_hexdigit())
            || spec.interval_ms == 0
            || spec
                .watch_interval_ms
                .is_some_and(|interval| interval == 0 || interval > u32::MAX as u64)
            || spec.check_interval_ms == 0
            || spec.check_interval_ms > spec.timeout_ms
            || spec.timeout_ms > u32::MAX as u64
            || spec.interval_ms > u32::MAX as u64
            || spec.timeout_ms == 0
        {
            return Err("invalid_source_config".into());
        }
        if !self.accounts.contains(&spec.scan.account)
            || (!self.grants.is_empty()
                && (spec.scan.conversations.is_empty()
                    || spec
                        .scan
                        .conversations
                        .iter()
                        .any(|c| !self.grants.contains(c))))
        {
            return Err("scope_denied".into());
        }
        Ok(())
    }

    /// Handles Host-only source operations. Model tools never receive this dispatcher.
    pub fn control(&self, method: &str, p: &Value) -> Result<Value, String> {
        match method {
            "capture_apply" => {
                #[derive(Deserialize)]
                #[serde(deny_unknown_fields)]
                struct Desired {
                    source: SourceSpec,
                    enabled: bool,
                }
                let desired: Vec<Desired> = serde_json::from_value(
                    p.get("sources").cloned().ok_or("invalid_source_config")?,
                )
                .map_err(|_| "invalid_source_config")?;
                if desired.len() > 16 {
                    return Err("source_limit_reached".into());
                }
                let mut ids = HashSet::new();
                let mut roots = HashSet::new();
                for item in &desired {
                    self.validate(&item.source)?;
                    if !ids.insert(item.source.id.clone()) {
                        return Err("invalid_source_config".into());
                    }
                    if !roots.insert(
                        item.source
                            .scan
                            .root
                            .canonicalize()
                            .unwrap_or_else(|_| item.source.scan.root.clone()),
                    ) {
                        return Err("duplicate_source_root".into());
                    }
                }
                let old_ids = {
                    let store = self.store.lock().map_err(|_| "store_unavailable")?;
                    let mut statement = store
                        .db
                        .prepare("SELECT id FROM capture_sources")
                        .map_err(|_| "store_unavailable")?;
                    let values = statement
                        .query_map([], |r| r.get::<_, String>(0))
                        .map_err(|_| "store_unavailable")?
                        .collect::<Result<Vec<_>, _>>()
                        .map_err(|_| "store_unavailable")?;
                    values
                };
                for id in old_ids {
                    if !ids.contains(&id) {
                        self.enabled(&id, false)?;
                        self.stop(&id)?;
                        self.store
                            .lock()
                            .map_err(|_| "store_unavailable")?
                            .db
                            .execute("DELETE FROM capture_sources WHERE id=?", [id])
                            .map_err(|_| "store_unavailable")?;
                    }
                }
                for item in desired {
                    let was_enabled = self.is_enabled(&item.source.id)?;
                    self.control("capture_configure", &json!({"source":item.source}))?;
                    if item.enabled {
                        self.control("capture_start", &json!({"source_id":item.source.id}))?;
                    } else if was_enabled {
                        self.control("capture_pause", &json!({"source_id":item.source.id}))?;
                    } else {
                        self.enabled(&item.source.id, false)?;
                        if pending(&self.store, &item.source.id)? {
                            self.launch(item.source)?;
                        } else {
                            self.stop(&item.source.id)?;
                            self.status(&item.source.id, json!({"state":"paused"}))?;
                        }
                    }
                }
                self.list()
            }
            "capture_audit" | "capture_changes" => {
                let account = p
                    .get("account")
                    .and_then(Value::as_str)
                    .ok_or("scope_denied")?;
                if !self.accounts.contains(account) {
                    return Err("scope_denied".into());
                }
                let store = self.store.lock().map_err(|_| "store_unavailable")?;
                if method == "capture_audit" {
                    return store
                        .capture_audit(account, &self.grants)
                        .map_err(|_| "store_unavailable".into());
                }
                let offset: i64 = p
                    .get("after_offset")
                    .and_then(Value::as_str)
                    .ok_or("invalid_cursor")?
                    .parse()
                    .map_err(|_| "invalid_cursor")?;
                store
                    .created_after(account, &self.grants, offset, 100)
                    .map_err(|_| "invalid_cursor".into())
            }
            "capture_list" => self.list(),
            "capture_configure" => {
                let spec: SourceSpec = serde_json::from_value(
                    p.get("source").cloned().ok_or("invalid_source_config")?,
                )
                .map_err(|_| "invalid_source_config")?;
                self.validate(&spec)?;
                if self.load_optional(&spec.id)?.is_none() {
                    let store = self.store.lock().map_err(|_| "store_unavailable")?;
                    let count: i64 = store
                        .db
                        .query_row("SELECT count(*) FROM capture_sources", [], |r| r.get(0))
                        .map_err(|_| "store_unavailable")?;
                    if count >= 16 {
                        return Err("source_limit_reached".into());
                    }
                }
                if let Some(old) = self.load_optional(&spec.id)? {
                    if old == spec {
                        return Ok(json!({"configured":true}));
                    }
                    if old.scan.account != spec.scan.account {
                        return Err("scope_denied".into());
                    }
                }
                self.stop(&spec.id)?;
                let store = self.store.lock().map_err(|_| "store_unavailable")?;
                store
                    .db
                    .execute("DELETE FROM capture_jobs WHERE id=?", [&spec.id])
                    .map_err(|_| "store_unavailable")?;
                let raw = serde_json::to_string(&spec).map_err(|_| "invalid_source_config")?;
                store.db.execute("INSERT INTO capture_sources(id,config,enabled,status) VALUES (?1,?2,0,'{\"state\":\"paused\"}') ON CONFLICT(id) DO UPDATE SET config=excluded.config,enabled=0,status=excluded.status",params![spec.id,raw]).map_err(|_|"store_unavailable")?;
                Ok(json!({"configured":true}))
            }
            "capture_start" | "capture_pause" | "capture_sync" | "capture_cancel_sync" => {
                let id = p
                    .get("source_id")
                    .and_then(Value::as_str)
                    .ok_or("invalid_source_config")?;
                let spec = self.load_optional(id)?.ok_or("source_not_found")?;
                self.validate(&spec)?;
                if method == "capture_pause" || method == "capture_cancel_sync" {
                    self.store
                        .lock()
                        .map_err(|_| "store_unavailable")?
                        .db
                        .execute(
                            "UPDATE capture_jobs SET completed=requested WHERE id=?",
                            [id],
                        )
                        .map_err(|_| "store_unavailable")?;
                    if method == "capture_cancel_sync" && self.is_enabled(id)? {
                        return Ok(json!({"cancelled":true}));
                    }
                    self.enabled(id, false)?;
                    self.stop(id)?;
                    self.status(id, json!({"state":"paused"}))?;
                } else if method == "capture_start" {
                    self.enabled(id, true)?;
                    self.launch(spec)?;
                } else {
                    self.store.lock().map_err(|_|"store_unavailable")?.db.execute("INSERT INTO capture_jobs VALUES (?1,1,0) ON CONFLICT(id) DO UPDATE SET requested=requested+1",[id]).map_err(|_|"store_unavailable")?;
                    let resumed = {
                        let workers = self.workers.lock().map_err(|_| "capture_unavailable")?;
                        if let Some(worker) = workers.get(id).filter(|w| !w.thread.is_finished()) {
                            let mut state = worker
                                .control
                                .signal
                                .lock()
                                .map_err(|_| "capture_unavailable")?;
                            if state.finished {
                                false
                            } else {
                                state.force = true;
                                worker.control.wake.notify_all();
                                true
                            }
                        } else {
                            false
                        }
                    };
                    if !resumed {
                        self.launch(spec)?;
                    }
                }
                Ok(json!({"accepted":true}))
            }
            _ => Err("unsupported_capture_method".into()),
        }
    }

    /// Checks both accepted automatic intent and unfinished one-shot readers before account deletion.
    pub fn account_paused(&self, account: &str) -> Result<bool, String> {
        if !self.accounts.contains(account) {
            return Err("scope_denied".into());
        }
        let rows: Vec<(String, bool)> = {
            let store = self.store.lock().map_err(|_| "store_unavailable")?;
            let mut statement = store
                .db
                .prepare("SELECT config,enabled FROM capture_sources")
                .map_err(|_| "store_unavailable")?;
            let rows = statement
                .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
                .map_err(|_| "store_unavailable")?
                .collect::<Result<_, _>>()
                .map_err(|_| "store_unavailable")?;
            rows
        };
        let workers = self.workers.lock().map_err(|_| "capture_unavailable")?;
        for (raw, enabled) in rows {
            let source: SourceSpec =
                serde_json::from_str(&raw).map_err(|_| "invalid_persisted_source")?;
            if source.scan.account == account
                && (enabled
                    || pending(&self.store, &source.id)?
                    || workers
                        .get(&source.id)
                        .is_some_and(|w| !w.thread.is_finished()))
            {
                return Ok(false);
            }
        }
        Ok(true)
    }

    /// Returns content-free capture health inside one account's current authorization.
    pub fn account_status(&self, account: &str) -> Result<Value, String> {
        if !self.accounts.contains(account) {
            return Err("scope_denied".into());
        }
        let list = self.list()?;
        let sources = list["sources"]
            .as_array()
            .ok_or("capture_unavailable")?
            .iter()
            .filter(|source| source["source"]["scan"]["account"].as_str() == Some(account))
            .map(|source| {
                let media_enabled = source["source"]["scan"]["media"].is_object();
                json!({
                    "id": source["source"]["id"],
                    "enabled": source["enabled"],
                    "status": source["status"],
                    "coverage": if media_enabled { "text-and-cached-media-incremental" } else { "text-only-incremental" },
                    "attachmentCoverage": if media_enabled {
                        json!({"source":"local-client-cache","kinds":["image","file","video","audio"],"absenceMeans":"not_observed"})
                    } else { Value::Null },
                })
            })
            .collect::<Vec<_>>();
        Ok(json!({"accountId":account,"sources":sources}))
    }

    fn list(&self) -> Result<Value, String> {
        let store = self.store.lock().map_err(|_| "store_unavailable")?;
        let mut statement = store
            .db
            .prepare("SELECT config,enabled,status FROM capture_sources ORDER BY id")
            .map_err(|_| "store_unavailable")?;
        let rows = statement
            .query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, bool>(1)?,
                    r.get::<_, String>(2)?,
                ))
            })
            .map_err(|_| "store_unavailable")?;
        let mut sources = Vec::new();
        for row in rows {
            let (raw, enabled, status) = row.map_err(|_| "store_unavailable")?;
            let source: SourceSpec =
                serde_json::from_str(&raw).map_err(|_| "invalid_persisted_source")?;
            if !self.accounts.contains(&source.scan.account) {
                continue;
            }
            let mut status: Value =
                serde_json::from_str(&status).map_err(|_| "invalid_persisted_source")?;
            let job: Option<(i64, i64)> = store
                .db
                .query_row(
                    "SELECT requested,completed FROM capture_jobs WHERE id=?",
                    [&source.id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()
                .map_err(|_| "store_unavailable")?;
            status["sync_pending"] =
                json!(job.is_some_and(|(requested, completed)| requested > completed));
            sources.push(json!({"source":source,"enabled":enabled,"status":status}));
        }
        Ok(json!({"sources":sources}))
    }
    fn is_enabled(&self, id: &str) -> Result<bool, String> {
        self.store
            .lock()
            .map_err(|_| "store_unavailable")?
            .db
            .query_row(
                "SELECT enabled FROM capture_sources WHERE id=?",
                [id],
                |r| r.get(0),
            )
            .optional()
            .map(|v| v.unwrap_or(false))
            .map_err(|_| "store_unavailable".into())
    }
    fn load_optional(&self, id: &str) -> Result<Option<SourceSpec>, String> {
        let store = self.store.lock().map_err(|_| "store_unavailable")?;
        let raw: Option<String> = store
            .db
            .query_row("SELECT config FROM capture_sources WHERE id=?", [id], |r| {
                r.get(0)
            })
            .optional()
            .map_err(|_| "store_unavailable")?;
        raw.map(|s| serde_json::from_str(&s).map_err(|_| "invalid_persisted_source".into()))
            .transpose()
    }
    fn enabled(&self, id: &str, enabled: bool) -> Result<(), String> {
        self.store
            .lock()
            .map_err(|_| "store_unavailable")?
            .db
            .execute(
                "UPDATE capture_sources SET enabled=?1 WHERE id=?2",
                params![enabled, id],
            )
            .map_err(|_| "store_unavailable")?;
        Ok(())
    }
    fn status(&self, id: &str, status: Value) -> Result<(), String> {
        save_status(&self.store, id, status)
    }
    fn stop(&self, id: &str) -> Result<(), String> {
        let worker = self
            .workers
            .lock()
            .map_err(|_| "capture_unavailable")?
            .remove(id);
        if let Some(worker) = worker {
            {
                let mut state = worker
                    .control
                    .signal
                    .lock()
                    .map_err(|_| "capture_unavailable")?;
                state.stop = true;
                worker.control.wake.notify_all();
            }
            kill_owned(&worker.control);
            worker.thread.join().map_err(|_| "capture_worker_failed")?;
        }
        Ok(())
    }
    fn launch(&self, spec: SourceSpec) -> Result<(), String> {
        {
            let workers = self.workers.lock().map_err(|_| "capture_unavailable")?;
            if workers.get(&spec.id).is_some_and(|w| {
                !w.thread.is_finished() && w.control.signal.lock().is_ok_and(|s| !s.finished)
            }) {
                return Ok(());
            }
        }
        self.stop(&spec.id)?;
        self.status(&spec.id, json!({"state":"starting"}))?;
        let control = Arc::new(Control {
            signal: Mutex::new(Signal::default()),
            wake: Condvar::new(),
            child: Mutex::new(None),
        });
        let thread_control = control.clone();
        let store = self.store.clone();
        let id = spec.id.clone();
        let thread = thread::spawn(move || worker_loop(store, spec, thread_control));
        self.workers
            .lock()
            .map_err(|_| "capture_unavailable")?
            .insert(id, Worker { control, thread });
        Ok(())
    }
}
impl Drop for CaptureManager {
    fn drop(&mut self) {
        let ids = self
            .workers
            .lock()
            .map(|w| w.keys().cloned().collect::<Vec<_>>())
            .unwrap_or_default();
        for id in ids {
            if self.stop(&id).is_err() {
                eprintln!("capture_shutdown_failed");
            }
        }
    }
}

fn save_status(store: &Arc<Mutex<Store>>, id: &str, status: Value) -> Result<(), String> {
    store
        .lock()
        .map_err(|_| "store_unavailable")?
        .db
        .execute(
            "UPDATE capture_sources SET status=json_patch(status,?1) WHERE id=?2",
            params![status.to_string(), id],
        )
        .map_err(|_| "store_unavailable")?;
    Ok(())
}
fn stopped(control: &Control) -> bool {
    control.signal.lock().map(|s| s.stop).unwrap_or(true)
}
fn kill_owned(control: &Control) {
    if let Ok(mut child) = control.child.lock() {
        if let Some(child) = child.as_mut() {
            let _kill_result = child.kill();
        }
    }
}
fn schedule(store: &Arc<Mutex<Store>>, id: &str) -> Result<(bool, i64, i64), String> {
    store.lock().map_err(|_|"store_unavailable")?.db.query_row("SELECT enabled,coalesce(requested,0),coalesce(completed,0) FROM capture_sources LEFT JOIN capture_jobs USING(id) WHERE id=?",[id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).map_err(|_|"store_unavailable".into())
}
fn pending(store: &Arc<Mutex<Store>>, id: &str) -> Result<bool, String> {
    let (_, requested, completed) = schedule(store, id)?;
    Ok(requested > completed)
}
type SourceStamps = BTreeMap<String, [Option<Stamp>; 2]>;
const CONTACT_DATABASE: &str = "contact/contact.db";

/// Observes every database one sweep reads. None means that the source cannot be observed now.
fn source_stamps(root: &Path) -> Option<SourceStamps> {
    let mut stamps = BTreeMap::new();
    for entry in fs::read_dir(root.join("message")).ok()? {
        let name = entry.ok()?.file_name().into_string().ok();
        if let Some(name) = name.filter(|name| crate::wechat::is_source_database(name)) {
            let stamp = database_stamp(&root.join("message").join(&name)).ok()?;
            stamps.insert(name, stamp);
        }
    }
    stamps.insert(
        CONTACT_DATABASE.into(),
        database_stamp(&root.join(CONTACT_DATABASE)).ok()?,
    );
    Some(stamps)
}

/// Names message databases that match the last complete sweep. New labels require every database.
fn unchanged_databases(clean: &SourceStamps, current: &SourceStamps) -> Vec<String> {
    if clean.get(CONTACT_DATABASE) != current.get(CONTACT_DATABASE) {
        return Vec::new();
    }
    current
        .iter()
        .filter(|(name, stamp)| {
            name.as_str() != CONTACT_DATABASE && clean.get(name.as_str()) == Some(stamp)
        })
        .map(|(name, _)| name.clone())
        .collect()
}

fn worker_loop(store: Arc<Mutex<Store>>, spec: SourceSpec, control: Arc<Control>) {
    let watch = spec.watch_interval_ms.map(Duration::from_millis);
    let mut clean = None::<SourceStamps>;
    let mut partial = false;
    while !stopped(&control) {
        let target = match schedule(&store, &spec.id) {
            Ok((_, requested, _)) => requested,
            Err(_) => break,
        };
        if save_status(&store, &spec.id, json!({"state":"scanning","error":null})).is_err() {
            eprintln!("capture_status_failed");
            break;
        }
        // Observed before the sweep, so a write during the sweep still counts as a change.
        let observed = watch.and_then(|_| source_stamps(&spec.scan.root));
        let unchanged = match (&clean, &observed) {
            (Some(clean), Some(observed)) if partial => unchanged_databases(clean, observed),
            _ => Vec::new(),
        };
        let complete = unchanged.is_empty();
        let result = scan_once(&store, &spec, &control, unchanged);
        if stopped(&control) {
            break;
        }
        if result.is_ok() {
            clean.clone_from(&observed);
        }
        if result.is_err() {
            if let (Ok(root), Ok(mut locked)) = (spec.scan.root.canonicalize(), store.lock()) {
                if let Some(articles) = locked.articles.as_mut() {
                    articles.set_ready(&crate::wechat_articles::source_key(&spec.id, &root), false);
                }
            }
        }
        if result.is_ok() {
            let committed = store.lock().map_err(|_| "store_unavailable").and_then(|s| {
                s.db.execute(
                    "UPDATE capture_jobs SET completed=max(completed,?1) WHERE id=?2",
                    params![target, spec.id],
                )
                .map_err(|_| "store_unavailable")
            });
            if committed.is_err() {
                eprintln!("capture_job_commit_failed");
                break;
            }
        }
        let mut state = match control.signal.lock() {
            Ok(s) => s,
            Err(_) => break,
        };
        let (automatic, requested, completed) = match schedule(&store, &spec.id) {
            Ok(s) => s,
            Err(_) => break,
        };
        let again = automatic || requested > completed;
        let status = match result {
            Ok((databases, observations, locked)) => {
                let now = SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .map(|d| d.as_millis().to_string())
                    .unwrap_or_default();
                let mut status = json!({"state":if again {"waiting"} else {"paused"},"error":null,"last_success_ms":now,"databases":databases,"observations":observations});
                // A partial sweep does not visit every database without access.
                if complete {
                    status["locked_databases"] = json!(locked);
                }
                status
            }
            Err(error) => {
                json!({"state":if error == "source_access_denied" || error == "source_credential_required" { "blocked" } else { "error" },"error":error})
            }
        };
        if save_status(&store, &spec.id, status).is_err() {
            eprintln!("capture_status_failed");
            break;
        }
        if !again {
            state.finished = true;
            break;
        }
        let deadline = Instant::now() + Duration::from_millis(spec.interval_ms);
        partial = loop {
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                break false;
            }
            let pause = watch.map_or(left, |watch| watch.min(left));
            let Ok((mut next, _)) = control
                .wake
                .wait_timeout_while(state, pause, |s| !s.stop && !s.force)
            else {
                return;
            };
            if next.stop || next.force {
                next.force = false;
                break false;
            }
            if observed.is_some() {
                // File observation never holds the signal, so stopping stays immediate.
                drop(next);
                if source_stamps(&spec.scan.root).is_some_and(|now| Some(&now) != observed.as_ref())
                {
                    break true;
                }
                let Ok(resumed) = control.signal.lock() else {
                    return;
                };
                next = resumed;
            }
            state = next;
        };
    }
    if let Ok(mut state) = control.signal.lock() {
        state.finished = true;
    }
}

fn scan_once(
    store: &Arc<Mutex<Store>>,
    spec: &SourceSpec,
    control: &Arc<Control>,
    unchanged: Vec<String>,
) -> Result<(usize, usize, usize), String> {
    let mut executable = fs::File::open(&spec.reader).map_err(|_| "reader_unavailable")?;
    let mut digest = Sha256::new();
    let mut buffer = [0; 65536];
    loop {
        let n = executable
            .read(&mut buffer)
            .map_err(|_| "reader_unavailable")?;
        if n == 0 {
            break;
        }
        digest.update(&buffer[..n]);
    }
    if format!("{:x}", digest.finalize()) != spec.reader_sha256 {
        return Err("reader_hash_mismatch".into());
    }
    if stopped(control) {
        return Err("capture_cancelled".into());
    }
    let prefix = format!("capture-progress:{}:{}:", spec.scan.account, spec.id);
    let mut scan = spec.scan.clone();
    scan.progress.clear();
    let mut after = None;
    loop {
        let saved = store
            .lock()
            .map_err(|_| "store_unavailable")?
            .source_checkpoint_page(&spec.scan.account, &prefix, after.as_deref(), 1000)
            .map_err(|_| "store_read_failed")?;
        for row in saved["sources"].as_array().ok_or("store_read_failed")? {
            let key = row["sourceId"]
                .as_str()
                .and_then(|id| id.strip_prefix(&prefix))
                .ok_or("store_read_failed")?;
            let progress =
                serde_json::from_str(row["checkpoint"].as_str().ok_or("store_read_failed")?)
                    .map_err(|_| "store_read_failed")?;
            scan.progress.insert(key.to_owned(), progress);
        }
        after = saved["nextCursor"].as_str().map(str::to_owned);
        if after.is_none() {
            break;
        }
    }
    scan.unchanged = unchanged;
    scan.contacts_version = store
        .lock()
        .map_err(|_| "store_unavailable")?
        .contacts_version(&spec.scan.account)
        .map_err(|_| "store_read_failed")?;
    let article_root = spec.scan.root.canonicalize().ok();
    let article_source = article_root
        .as_ref()
        .map(|root| crate::wechat_articles::source_key(&spec.id, root));
    let article_checkpoints = {
        let locked = store.lock().map_err(|_| "store_unavailable")?;
        locked
            .articles
            .as_ref()
            .zip(article_source.as_ref())
            .and_then(|(articles, source)| articles.progress(&spec.scan.account, source).ok())
    };
    let article_resume = article_root
        .zip(article_checkpoints)
        .and_then(|(root, progress)| {
            let bytes = serde_json::to_vec(&crate::wechat::ArticleResume {
                root: format!("{:x}", Sha256::digest(root.to_string_lossy().as_bytes())),
                progress,
            })
            .ok()
            .filter(|value| value.len() <= crate::wechat::MAX_ARTICLE_RESUME_BYTES)?;
            let mut file = tempfile::NamedTempFile::new().ok()?;
            file.write_all(&bytes).ok()?;
            Some(file)
        });
    let article_stream = article_resume.is_some();
    let args = serde_json::to_string(&scan).map_err(|_| "invalid_source_config")?;
    let mut command = Command::new(&spec.reader);
    command.args(["--stream", &args]).env_clear();
    if let Some(resume) = &article_resume {
        command.env(crate::wechat::ARTICLE_STREAM_PROTOCOL, resume.path());
    }
    let mut child = command
        .envs(
            [
                "HOME",
                "PATH",
                "TMPDIR",
                "SystemRoot",
                "DBUS_SESSION_BUS_ADDRESS",
                "XDG_RUNTIME_DIR",
            ]
            .iter()
            .filter_map(|k| std::env::var_os(k).map(|v| (*k, v))),
        )
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| "reader_unavailable")?;
    let mut output = child.stdout.take().ok_or("reader_unavailable")?;
    *control.child.lock().map_err(|_| "capture_unavailable")? = Some(child);
    if stopped(control) {
        kill_owned(control);
    }
    let watcher_control = control.clone();
    let timeout = spec.timeout_ms;
    let check_interval = spec.check_interval_ms;
    let watchdog = thread::spawn(move || -> Result<std::process::ExitStatus, String> {
        let deadline = Instant::now()
            .checked_add(Duration::from_millis(timeout))
            .ok_or("invalid_source_config")?;
        loop {
            let exit = {
                let mut child = watcher_control
                    .child
                    .lock()
                    .map_err(|_| "capture_unavailable")?;
                child
                    .as_mut()
                    .ok_or("reader_failed")?
                    .try_wait()
                    .map_err(|_| "reader_failed")?
            };
            if let Some(status) = exit {
                return Ok(status);
            }
            if stopped(&watcher_control) || Instant::now() >= deadline {
                let cancelled = stopped(&watcher_control);
                kill_owned(&watcher_control);
                let mut child = watcher_control
                    .child
                    .lock()
                    .map_err(|_| "capture_unavailable")?
                    .take()
                    .ok_or("reader_failed")?;
                child.wait().map_err(|_| "reader_failed")?;
                return Err(if cancelled {
                    "capture_cancelled"
                } else {
                    "reader_timeout"
                }
                .into());
            }
            let signal = watcher_control
                .signal
                .lock()
                .map_err(|_| "capture_unavailable")?;
            let remaining = deadline.saturating_duration_since(Instant::now());
            let _waited = watcher_control
                .wake
                .wait_timeout(signal, Duration::from_millis(check_interval).min(remaining))
                .map_err(|_| "capture_unavailable")?;
        }
    });
    let mut complete = None;
    let mut chat_complete = None;
    let mut observed = 0;
    let mut article_observed = 0;
    let mut article_failed = false;
    let mut locked_databases = 0;
    let mut contact_rows = Vec::new();
    let mut member_rows = Vec::new();
    let result = (|| {
        while let Some(bytes) =
            read_frame(&mut output, 1048576).map_err(|_| "invalid_reader_frame")?
        {
            if complete.is_some() {
                return Err(String::from("invalid_reader_frame"));
            }
            let frame: ScanFrame =
                serde_json::from_slice(&bytes).map_err(|_| "invalid_reader_frame")?;
            if chat_complete.is_some()
                && !matches!(
                    &frame,
                    ScanFrame::Articles { .. }
                        | ScanFrame::ArticleProgress { .. }
                        | ScanFrame::Complete { .. }
                )
            {
                return Err("invalid_reader_frame".into());
            }
            match frame {
                ScanFrame::ChatComplete {
                    databases,
                    observations,
                } => {
                    if !article_stream || databases == 0 || observations != observed {
                        return Err("invalid_reader_frame".into());
                    }
                    chat_complete = Some((databases, observations));
                    article_failed = store
                        .lock()
                        .map_err(|_| "store_unavailable")?
                        .reconcile_wechat_article_fence(&spec.scan.account)
                        .is_err();
                }
                ScanFrame::Progress { key, progress } => {
                    let (salt, table) = key.split_once('/').ok_or("invalid_reader_frame")?;
                    if salt.len() != 32
                        || !salt.bytes().all(|b| b.is_ascii_hexdigit())
                        || !table.starts_with("Msg_")
                        || !table.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
                        || (!spec.scan.conversations.is_empty()
                            && !spec.scan.conversations.iter().any(|c| c == table))
                        || progress.after < 0
                        || progress
                            .retry
                            .iter()
                            .any(|id| *id < 0 || *id > progress.after)
                    {
                        return Err("invalid_reader_frame".into());
                    }
                    let cursor =
                        serde_json::to_string(&progress).map_err(|_| "invalid_reader_frame")?;
                    store
                        .lock()
                        .map_err(|_| "store_unavailable")?
                        .ingest(&format!("{prefix}{key}"), &spec.scan.account, &cursor, &[])
                        .map_err(|_| "store_write_failed")?;
                }
                ScanFrame::Media {
                    message,
                    descriptor,
                    state,
                    audio,
                } => {
                    if spec.scan.media.is_none()
                        || message.account != spec.scan.account
                        || message.platform != "wechat"
                        || message.journal_id().map_err(|_| "invalid_reader_frame")?
                            != descriptor.message_id
                        || (!spec.scan.conversations.is_empty()
                            && !spec.scan.conversations.contains(&message.conversation))
                        || descriptor.source.as_ref().is_some_and(|source| {
                            Some(source.root.as_path()) != spec.scan.root.parent()
                                && !(descriptor.element == "file"
                                    && source.encoding == "plain"
                                    && spec.scan.media.as_ref().is_some_and(|limits| {
                                        limits.file_roots.contains(&source.root)
                                    }))
                        })
                    {
                        return Err("scope_denied".into());
                    }
                    let audio = audio
                        .map(|encoded| {
                            if state != "pending"
                                || descriptor.kind != "audio"
                                || descriptor.source.is_some()
                            {
                                return Err("invalid_reader_frame");
                            }
                            let bytes = STANDARD
                                .decode(encoded)
                                .map_err(|_| "invalid_reader_frame")?;
                            if bytes.len() > crate::wechat::MAX_INLINE_VOICE_BYTES
                                || bytes.len() as u64 != descriptor.size
                                || descriptor.sha256.as_deref()
                                    != Some(format!("{:x}", Sha256::digest(&bytes)).as_str())
                            {
                                return Err("invalid_reader_frame");
                            }
                            Ok(bytes)
                        })
                        .transpose()?;
                    let mut locked = store.lock().map_err(|_| "store_unavailable")?;
                    let suppressed = locked
                        .ingest(
                            &format!("capture-media:{}:{}", spec.scan.account, spec.id),
                            &spec.scan.account,
                            &message.native_id,
                            std::slice::from_ref(message.as_ref()),
                        )
                        .map_err(|_| "store_write_failed")?;
                    if !suppressed.is_empty() {
                        observed += 1;
                        continue;
                    }
                    let result = locked
                        .observe_scanned_media(
                            &spec.scan.account,
                            &spec.scan.conversations,
                            *descriptor,
                            &state,
                        )
                        .map_err(|_| "store_write_failed")?;
                    if let Some(bytes) = audio.filter(|_| result["available"] != true) {
                        let id = result["mediaId"].as_str().ok_or("store_write_failed")?;
                        for (index, chunk) in bytes.chunks(crate::media::CHUNK_BYTES).enumerate() {
                            locked
                                .media_append(
                                    &spec.scan.account,
                                    &spec.scan.conversations,
                                    id,
                                    (index * crate::media::CHUNK_BYTES) as u64,
                                    &STANDARD.encode(chunk),
                                )
                                .map_err(|_| "store_write_failed")?;
                        }
                        locked
                            .media_finish(&spec.scan.account, &spec.scan.conversations, id)
                            .map_err(|_| "store_write_failed")?;
                    }
                    observed += 1;
                }
                ScanFrame::Directory { entries } => {
                    if entries.len() > spec.scan.batch_rows {
                        return Err("invalid_reader_frame".into());
                    }
                    store
                        .lock()
                        .map_err(|_| "store_unavailable")?
                        .upsert_directory(&spec.scan.account, &spec.scan.conversations, &entries)
                        .map_err(|_| "store_write_failed")?;
                }
                ScanFrame::Contacts { contacts, members } => {
                    if contacts.len() + members.len() > spec.scan.batch_rows
                        || contact_rows.len() + member_rows.len() > 2 * MAX_CONTACT_ROWS
                    {
                        return Err("invalid_reader_frame".into());
                    }
                    let granted = |id: &str| {
                        spec.scan.conversations.is_empty()
                            || spec.scan.conversations.contains(&conversation(id))
                    };
                    if contacts.iter().any(|contact| !granted(&contact.id))
                        || members.iter().any(|member| !granted(&member.group))
                    {
                        return Err("scope_denied".into());
                    }
                    contact_rows.extend(contacts);
                    member_rows.extend(members);
                }
                ScanFrame::ContactsComplete {
                    version,
                    contacts,
                    members,
                } => {
                    if contacts != contact_rows.len() || members != member_rows.len() {
                        return Err("invalid_reader_frame".into());
                    }
                    store
                        .lock()
                        .map_err(|_| "store_unavailable")?
                        .replace_contacts(
                            &spec.scan.account,
                            &version,
                            &std::mem::take(&mut contact_rows),
                            &std::mem::take(&mut member_rows),
                        )
                        .map_err(|_| "store_write_failed")?;
                }
                ScanFrame::Failed { code } => return Err(code.code().into()),
                ScanFrame::Batch {
                    checkpoint,
                    messages,
                } => {
                    if messages.is_empty()
                        || messages.len() > spec.scan.batch_rows
                        || messages.iter().any(|m| {
                            m.account != spec.scan.account
                                || m.platform != "wechat"
                                || (!spec.scan.conversations.is_empty()
                                    && !spec.scan.conversations.contains(&m.conversation))
                        })
                    {
                        return Err("scope_denied".into());
                    }
                    observed += messages.len();
                    store
                        .lock()
                        .map_err(|_| "store_unavailable")?
                        .ingest(
                            &format!("capture:{}:{}", spec.scan.account, spec.id),
                            &spec.scan.account,
                            &checkpoint,
                            &messages,
                        )
                        .map_err(|_| "store_write_failed")?;
                }
                ScanFrame::Articles { articles } => {
                    article_observed += articles.len();
                    if chat_complete.is_none()
                        || articles.is_empty()
                        || articles.len() > spec.scan.batch_rows
                    {
                        article_failed = true;
                    }
                    if let Some(source) = article_source.as_ref().filter(|_| !article_failed) {
                        let mut locked = store.lock().map_err(|_| "store_unavailable")?;
                        if let Some(db) = locked.articles.as_mut() {
                            article_failed = db
                                .store_wechat_articles(
                                    &spec.scan.account,
                                    source,
                                    &spec.scan.conversations,
                                    &articles,
                                )
                                .is_err();
                        }
                    }
                }
                ScanFrame::ArticleProgress { key, progress } => {
                    let valid = key.split_once('/').is_some_and(|(salt, table)| {
                        salt.len() == 32
                            && salt.bytes().all(|byte| byte.is_ascii_hexdigit())
                            && table.len() == 36
                            && table
                                .strip_prefix("Msg_")
                                .is_some_and(|id| id.bytes().all(|byte| byte.is_ascii_hexdigit()))
                            && (spec.scan.conversations.is_empty()
                                || spec
                                    .scan
                                    .conversations
                                    .iter()
                                    .any(|conversation| conversation == table))
                    });
                    article_failed |= chat_complete.is_none()
                        || !valid
                        || progress.after < 0
                        || !progress.retry.is_empty()
                        || progress.directory_version.is_some();
                    if let Some(source) = article_source.as_ref().filter(|_| !article_failed) {
                        let locked = store.lock().map_err(|_| "store_unavailable")?;
                        if let Some(db) = locked.articles.as_ref() {
                            article_failed = db
                                .save_progress(&spec.scan.account, source, &key, &progress)
                                .is_err();
                        }
                    }
                }
                ScanFrame::Complete {
                    databases,
                    observations,
                    article_databases,
                    article_failures,
                    article_observations,
                    locked,
                } => {
                    locked_databases = locked;
                    if databases == 0 || observations != observed {
                        return Err("invalid_reader_frame".into());
                    }
                    let article_ready = chat_complete == Some((databases, observations))
                        && !article_failed
                        && article_observations == Some(article_observed)
                        && article_databases.is_some_and(|count| count > 0)
                        && article_failures == Some(0);
                    complete = Some((databases, observations, article_ready));
                }
            }
        }
        complete.ok_or_else(|| String::from("reader_failed"))
    })();
    if result.is_err() {
        kill_owned(control);
    }
    let exit = watchdog.join().map_err(|_| "capture_worker_failed")?;
    let child = control
        .child
        .lock()
        .map_err(|_| "capture_unavailable")?
        .take();
    if let Some(mut child) = child {
        child.wait().map_err(|_| "reader_failed")?;
    }
    let result = match exit {
        Ok(exit) if !exit.success() && result.is_ok() => Err("reader_failed".into()),
        Ok(_) => result,
        Err(error) => Err(error),
    }
    .or_else(|error| {
        chat_complete
            .map(|(databases, observations)| (databases, observations, false))
            .ok_or(error)
    });
    if let Some(source) = article_source {
        let mut locked = store.lock().map_err(|_| "store_unavailable")?;
        if let Some(db) = locked.articles.as_mut() {
            db.set_ready(&source, result.as_ref().is_ok_and(|(_, _, ready)| *ready));
        }
    }
    result.map(|(databases, observations, _)| (databases, observations, locked_databases))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_sweep_skips_only_databases_without_changes_and_none_after_new_labels() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        assert!(source_stamps(root).is_none());
        fs::create_dir_all(root.join("message")).unwrap();
        fs::create_dir_all(root.join("contact")).unwrap();
        for name in [
            "message/message_0.db",
            "message/message_1.db",
            "message/message_fts.db",
            CONTACT_DATABASE,
        ] {
            fs::write(root.join(name), "a").unwrap();
        }
        let clean = source_stamps(root).unwrap();
        assert_eq!(
            unchanged_databases(&clean, &source_stamps(root).unwrap()),
            ["message_0.db", "message_1.db"]
        );
        fs::write(root.join("message/message_fts.db"), "longer").unwrap();
        assert!(source_stamps(root).unwrap() == clean);
        fs::write(root.join("message/message_1.db-wal"), "b").unwrap();
        assert_eq!(
            unchanged_databases(&clean, &source_stamps(root).unwrap()),
            ["message_0.db"]
        );
        fs::write(root.join(CONTACT_DATABASE), "longer").unwrap();
        assert!(unchanged_databases(&clean, &source_stamps(root).unwrap()).is_empty());
    }
}
