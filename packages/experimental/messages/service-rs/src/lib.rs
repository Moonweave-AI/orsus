//! Durable message journal with SQLCipher storage and bounded internal IPC framing.
use fs2::FileExt;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::io::{self, Read, Write};
use std::path::Path;
use uuid::Uuid;
use zeroize::Zeroizing;

pub mod archive_import;
pub mod capture;
pub mod credentials;
pub mod directory;
pub mod management;
pub mod media;
pub mod provider;
pub mod qq;
pub mod qq_capture;
pub mod qq_inbox;
pub mod query_page;
pub mod rpc;
pub mod source_checkpoints;
pub mod source_snapshot;
pub mod wechat;
pub mod wechat_articles;
pub mod wechat_contacts;
#[cfg(all(target_os = "macos", feature = "wechat-hosted-reader"))]
mod wechat_hosted;
pub mod wechat_media;

/// Monotonic native storage generation; newer stores are never opened by an older reader.
pub const SCHEMA_VERSION: i64 = 7;

/// Errors contain codes, never message bodies or database diagnostics.
#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("store_failed")]
    Store(#[from] rusqlite::Error),
    #[error("scope_denied")]
    Scope,
    #[error("invalid_receipt")]
    Receipt,
    #[error("invalid_record")]
    Record,
    #[error("unsupported_schema")]
    Schema,
    #[error("credential_unavailable")]
    Credential,
    #[error("source_busy")]
    Busy,
    #[error("storage_io_failed")]
    Io(#[from] io::Error),
    #[error("provider_unavailable")]
    Provider,
    #[error("cipher_unavailable")]
    Cipher,
}

/// Native identity is scoped to platform, account, and conversation; timestamps are data.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Message {
    pub platform: String,
    pub account: String,
    pub conversation: String,
    pub native_id: String,
    pub sender: String,
    pub text: String,
    pub occurred_at: String,
}

impl Message {
    pub(crate) fn journal_id(&self) -> Result<String, Error> {
        Self::id_for(
            &self.platform,
            &self.account,
            &self.conversation,
            &self.native_id,
        )
    }

    pub(crate) fn id_for(
        platform: &str,
        account: &str,
        conversation: &str,
        native_id: &str,
    ) -> Result<String, Error> {
        let identity = serde_json::to_vec(&(platform, account, conversation, native_id))
            .map_err(|_| Error::Record)?;
        Ok(format!("{:x}", Sha256::digest(identity)))
    }
}

/// A committed change; offsets are serialized as strings to avoid JavaScript rounding.
#[derive(Debug, Serialize, Deserialize)]
pub struct Event {
    pub offset: String,
    pub event_id: String,
    pub message_id: String,
    pub revision: i64,
    pub message: Message,
}

/// Opaque, persisted receipt binds one consumer to a scanned journal interval.
#[derive(Debug, Serialize, Deserialize)]
pub struct Delivery {
    pub events: Vec<Event>,
    pub next_cursor: String,
}

/// Owns a database and, for production storage, its exclusive process lease.
pub struct Store {
    db: Connection,
    articles: Option<wechat_articles::ArticleStore>,
    _lease: Option<std::fs::File>,
    media_read: std::cell::RefCell<Option<media::VerifiedRead>>,
}

pub(crate) fn message_deleted(db: &Connection, id: &str) -> Result<bool, Error> {
    Ok(db.query_row(
        "SELECT EXISTS(SELECT 1 FROM deleted_message_ids WHERE id=?1)",
        [id],
        |r| r.get(0),
    )?)
}

impl Store {
    /// Counts committed records and revisions for one authorized account without returning content.
    pub fn account_totals(&self, account: &str) -> Result<(i64, i64), Error> {
        self.account_totals_scoped(account, &[])
    }

    /// Counts only records and revisions admitted by the current conversation grants.
    pub fn account_totals_scoped(
        &self,
        account: &str,
        grants: &[String],
    ) -> Result<(i64, i64), Error> {
        let grant = serde_json::to_string(grants).map_err(|_| Error::Record)?;
        let messages=self.db.query_row("SELECT COUNT(*) FROM messages WHERE json_extract(payload,'$.account')=?1 AND (?2='[]' OR json_extract(payload,'$.conversation') IN (SELECT value FROM json_each(?2)))",params![account,grant],|r|r.get(0))?;
        let journal=self.db.query_row("SELECT COUNT(*) FROM journal WHERE account=?1 AND (?2='[]' OR json_extract(payload,'$.conversation') IN (SELECT value FROM json_each(?2)))",params![account,grant],|r|r.get(0))?;
        Ok((messages, journal))
    }

    /// Returns content-free counters and duplicate-revision checks for acquisition acceptance.
    pub fn capture_audit(
        &self,
        account: &str,
        grants: &[String],
    ) -> Result<serde_json::Value, Error> {
        let (messages, revisions) = self.account_totals_scoped(account, grants)?;
        let grant = serde_json::to_string(grants).map_err(|_| Error::Record)?;
        let latest:i64=self.db.query_row("SELECT COALESCE(MAX(offset),0) FROM journal WHERE account=?1 AND (?2='[]' OR json_extract(payload,'$.conversation') IN (SELECT value FROM json_each(?2)))",params![account,grant],|r|r.get(0))?;
        let duplicate:i64=self.db.query_row("SELECT COUNT(*) FROM (SELECT message_id,revision FROM journal WHERE account=?1 AND (?2='[]' OR json_extract(payload,'$.conversation') IN (SELECT value FROM json_each(?2))) GROUP BY message_id,revision HAVING COUNT(*)>1)",params![account,grant],|r|r.get(0))?;
        let redundant:i64=self.db.query_row("SELECT COUNT(*) FROM journal j JOIN journal p ON p.message_id=j.message_id AND p.revision=j.revision-1 WHERE j.account=?1 AND j.payload=p.payload AND (?2='[]' OR json_extract(j.payload,'$.conversation') IN (SELECT value FROM json_each(?2)))",params![account,grant],|r|r.get(0))?;
        Ok(
            serde_json::json!({"messages":messages,"revisions":revisions,"latest_offset":latest.to_string(),"duplicate_versions":duplicate,"redundant_revisions":redundant}),
        )
    }

    /// Identifies newly created journal records without revealing their message bodies.
    pub fn created_after(
        &self,
        account: &str,
        grants: &[String],
        offset: i64,
        limit: u32,
    ) -> Result<serde_json::Value, Error> {
        if offset < 0 || limit == 0 || limit > 1000 {
            return Err(Error::Record);
        }
        let grant = serde_json::to_string(grants).map_err(|_| Error::Record)?;
        let mut statement=self.db.prepare("SELECT message_id FROM journal WHERE account=?1 AND offset>?2 AND revision=1 AND (?3='[]' OR json_extract(payload,'$.conversation') IN (SELECT value FROM json_each(?3))) ORDER BY offset LIMIT ?4")?;
        let ids = statement
            .query_map(params![account, offset, grant, limit], |r| {
                r.get::<_, String>(0)
            })?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(serde_json::json!({"message_ids":ids}))
    }

    /// Opens an explicitly selected synthetic database; refuses unknown schema generations.
    pub fn open_synthetic(path: &Path) -> Result<Self, Error> {
        let db = Connection::open(path)?;
        let mut store = Self::initialize(db, None)?;
        store.articles = Some(wechat_articles::ArticleStore::synthetic()?);
        Ok(store)
    }

    /// Opens SQLCipher with a 256-bit raw key. Callers keep key material inside Rust.
    /// The directory must be private; a held process lease prevents concurrent key creation.
    pub fn open_encrypted(path: &Path, key: &[u8], lease: std::fs::File) -> Result<Self, Error> {
        let mut store = Self::initialize(Self::encrypted_connection(path, key)?, Some(lease))?;
        store.articles = wechat_articles::ArticleStore::encrypted(path, key).ok();
        Ok(store)
    }

    fn encrypted_connection(path: &Path, key: &[u8]) -> Result<Connection, Error> {
        if key.len() != 32 {
            return Err(Error::Credential);
        }
        if std::fs::symlink_metadata(path).is_ok_and(|m| m.file_type().is_symlink()) {
            return Err(Error::Cipher);
        }
        let db = Connection::open(path)?;
        let mut raw = Zeroizing::new(String::with_capacity(67));
        raw.push_str("x'");
        for byte in key {
            use std::fmt::Write as _;
            write!(&mut *raw, "{byte:02x}").map_err(|_| Error::Credential)?;
        }
        raw.push('\'');
        db.pragma_update(None, "key", raw.as_str())?;
        let version: String = db
            .query_row("PRAGMA cipher_version", [], |r| r.get(0))
            .map_err(|_| Error::Cipher)?;
        if version.is_empty() {
            return Err(Error::Cipher);
        }
        db.query_row("SELECT count(*) FROM sqlite_master", [], |r| {
            r.get::<_, i64>(0)
        })?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))?;
        }
        Ok(db)
    }

    /// Obtains the store lease before any credential access. Existing symlink roots are refused.
    pub fn lease(home: &Path) -> Result<std::fs::File, Error> {
        if std::fs::symlink_metadata(home).is_ok_and(|m| m.file_type().is_symlink()) {
            return Err(Error::Cipher);
        }
        std::fs::create_dir_all(home)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(home, std::fs::Permissions::from_mode(0o700))?;
        }
        let path = home.join("store.lock");
        if std::fs::symlink_metadata(&path).is_ok_and(|m| m.file_type().is_symlink()) {
            return Err(Error::Cipher);
        }
        let file = std::fs::OpenOptions::new()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .open(path)?;
        file.try_lock_exclusive().map_err(|_| Error::Busy)?;
        Ok(file)
    }

    fn initialize(db: Connection, lease: Option<std::fs::File>) -> Result<Self, Error> {
        let version: i64 = db.query_row("PRAGMA user_version", [], |r| r.get(0))?;
        if !(0..=SCHEMA_VERSION).contains(&version) {
            return Err(Error::Schema);
        }
        db.execute_batch("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
          PRAGMA foreign_keys=ON;
          BEGIN IMMEDIATE;
          CREATE TABLE IF NOT EXISTS directory(account TEXT NOT NULL,conversation TEXT NOT NULL,sender TEXT NOT NULL,payload TEXT NOT NULL,PRIMARY KEY(account,conversation,sender));
          CREATE TABLE IF NOT EXISTS messages(id TEXT PRIMARY KEY, payload TEXT NOT NULL, revision INTEGER NOT NULL);
          CREATE TABLE IF NOT EXISTS deleted_message_ids(id TEXT PRIMARY KEY);
          CREATE TABLE IF NOT EXISTS media(id TEXT PRIMARY KEY,message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,account TEXT NOT NULL,conversation TEXT NOT NULL,descriptor TEXT NOT NULL,state TEXT NOT NULL);
          CREATE INDEX IF NOT EXISTS media_message ON media(message_id);
          CREATE TABLE IF NOT EXISTS media_chunks(media_id TEXT NOT NULL REFERENCES media(id) ON DELETE CASCADE,offset INTEGER NOT NULL,data BLOB NOT NULL,PRIMARY KEY(media_id,offset));
          CREATE TABLE IF NOT EXISTS journal(offset INTEGER PRIMARY KEY AUTOINCREMENT, event_id TEXT UNIQUE NOT NULL, message_id TEXT NOT NULL, revision INTEGER NOT NULL, account TEXT NOT NULL, payload TEXT NOT NULL);
          CREATE TABLE IF NOT EXISTS capture_sources(id TEXT PRIMARY KEY, config TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL);
          CREATE TABLE IF NOT EXISTS capture_jobs(id TEXT PRIMARY KEY, requested INTEGER NOT NULL CHECK(typeof(requested)='integer' AND requested>=0), completed INTEGER NOT NULL CHECK(completed>=0 AND completed<=requested));
          CREATE TABLE IF NOT EXISTS qq_inbox(id TEXT PRIMARY KEY, account TEXT NOT NULL, conversation TEXT NOT NULL, payload BLOB NOT NULL, state TEXT NOT NULL, error TEXT);
          CREATE TABLE IF NOT EXISTS qq_history(account TEXT NOT NULL, conversation TEXT NOT NULL, cursor INTEGER NOT NULL, complete INTEGER NOT NULL, PRIMARY KEY(account,conversation));
          CREATE INDEX IF NOT EXISTS journal_message_revision ON journal(message_id,revision);
          CREATE TABLE IF NOT EXISTS checkpoints(source TEXT PRIMARY KEY, cursor TEXT NOT NULL);
          CREATE TABLE IF NOT EXISTS sources(id TEXT PRIMARY KEY, account TEXT NOT NULL);
          CREATE TABLE IF NOT EXISTS consumers(id TEXT PRIMARY KEY, account TEXT NOT NULL, epoch TEXT NOT NULL, ack INTEGER NOT NULL DEFAULT 0, enabled INTEGER NOT NULL DEFAULT 1, conversations TEXT NOT NULL DEFAULT '[]');
          CREATE TABLE IF NOT EXISTS wechat_contacts(account TEXT NOT NULL,id TEXT NOT NULL,conversation TEXT NOT NULL,kind TEXT NOT NULL,sort TEXT NOT NULL,search TEXT NOT NULL,payload TEXT NOT NULL,PRIMARY KEY(account,id));
          CREATE INDEX IF NOT EXISTS wechat_contact_conversation ON wechat_contacts(account,conversation);
          CREATE INDEX IF NOT EXISTS wechat_contact_order ON wechat_contacts(account,kind,sort,id);
          CREATE TABLE IF NOT EXISTS wechat_group_members(account TEXT NOT NULL,conversation TEXT NOT NULL,position INTEGER NOT NULL,member TEXT NOT NULL,payload TEXT NOT NULL,PRIMARY KEY(account,conversation,position));
          CREATE TABLE IF NOT EXISTS wechat_contact_versions(account TEXT PRIMARY KEY,version TEXT NOT NULL);
          CREATE INDEX IF NOT EXISTS message_conversation_time ON messages(json_extract(payload,'$.account'),json_extract(payload,'$.conversation'),julianday(json_extract(payload,'$.occurred_at')),id);
          CREATE INDEX IF NOT EXISTS message_account_time ON messages(json_extract(payload,'$.account'),julianday(json_extract(payload,'$.occurred_at')),id);
          CREATE INDEX IF NOT EXISTS media_account_state ON media(account,state);
          CREATE TABLE IF NOT EXISTS receipts(token TEXT PRIMARY KEY, consumer TEXT NOT NULL REFERENCES consumers(id), epoch TEXT NOT NULL, start INTEGER NOT NULL, end INTEGER NOT NULL);
")?;
        if version == 1 {
            db.execute_batch(
                "ALTER TABLE consumers ADD COLUMN conversations TEXT NOT NULL DEFAULT '[]';",
            )?;
        }
        db.pragma_update(None, "user_version", SCHEMA_VERSION)?;
        db.execute_batch("COMMIT;")?;
        Ok(Self {
            db,
            articles: None,
            _lease: lease,
            media_read: Default::default(),
        })
    }

    /// Commits the batch and checkpoint atomically and returns stable IDs suppressed by local deletion.
    pub fn ingest(
        &mut self,
        source: &str,
        account: &str,
        cursor: &str,
        messages: &[Message],
    ) -> Result<Vec<String>, Error> {
        if source.is_empty() || account.is_empty() {
            return Err(Error::Record);
        }
        let tx = self.db.transaction()?;
        tx.execute(
            "INSERT INTO sources VALUES (?1,?2) ON CONFLICT(id) DO NOTHING",
            params![source, account],
        )?;
        let owner: String =
            tx.query_row("SELECT account FROM sources WHERE id=?", [source], |r| {
                r.get(0)
            })?;
        if owner != account {
            return Err(Error::Scope);
        }
        let mut suppressed = Vec::new();
        for m in messages {
            if m.account != account {
                return Err(Error::Scope);
            }
            if [
                &m.platform,
                &m.account,
                &m.conversation,
                &m.native_id,
                &m.sender,
                &m.occurred_at,
            ]
            .iter()
            .any(|s| s.is_empty())
            {
                return Err(Error::Record);
            }
            let id = m.journal_id()?;
            if message_deleted(&tx, &id)? {
                suppressed.push(id);
                continue;
            }
            let payload = serde_json::to_string(m).map_err(|_| Error::Record)?;
            let old: Option<(String, i64)> = tx
                .query_row(
                    "SELECT payload,revision FROM messages WHERE id=?",
                    [&id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()?;
            if old.as_ref().is_some_and(|(p, _)| p == &payload) {
                continue;
            }
            let revision = old.map_or(1, |(_, rev)| rev + 1);
            tx.execute("INSERT INTO messages VALUES (?1,?2,?3) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload,revision=excluded.revision", params![id, payload, revision])?;
            tx.execute("INSERT INTO journal(event_id,message_id,revision,account,payload) VALUES (?1,?2,?3,?4,?5)", params![Uuid::new_v4().to_string(), id, revision, account, payload])?;
        }
        tx.execute("INSERT INTO checkpoints VALUES (?1,?2) ON CONFLICT(source) DO UPDATE SET cursor=excluded.cursor", params![source, cursor])?;
        tx.commit()?;
        Ok(suppressed)
    }

    /// Registers a host-authorized account scope from the beginning of retained history.
    pub fn open_consumer(&self, account: &str) -> Result<String, Error> {
        self.open_scoped_consumer(account, &[])
    }

    /// Persists immutable conversation authorization; empty grants include the entire account.
    pub fn open_scoped_consumer(&self, account: &str, grants: &[String]) -> Result<String, Error> {
        if account.is_empty() || grants.iter().any(String::is_empty) {
            return Err(Error::Scope);
        }
        let mut grants = grants.to_vec();
        grants.sort();
        grants.dedup();
        let scope = serde_json::to_string(&grants).map_err(|_| Error::Record)?;
        let id = Uuid::new_v4().to_string();
        self.db.execute(
            "INSERT INTO consumers(id,account,epoch,conversations) VALUES (?1,?2,?3,?4)",
            params![id, account, Uuid::new_v4().to_string(), scope],
        )?;
        Ok(id)
    }

    /// Reads a bounded global interval and filters by stored scope; reading never advances ACK.
    pub fn read_events(&mut self, consumer: &str, limit: u32) -> Result<Delivery, Error> {
        if limit == 0 || limit > 1000 {
            return Err(Error::Record);
        }
        let tx = self.db.transaction()?;
        let (account, epoch, start, scope): (String, String, i64, String) = tx
            .query_row(
                "SELECT account,epoch,ack,conversations FROM consumers WHERE id=? AND enabled=1",
                [consumer],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .optional()?
            .ok_or(Error::Scope)?;
        let grants: Vec<String> = serde_json::from_str(&scope).map_err(|_| Error::Record)?;
        let mut end = start;
        let mut events = Vec::new();
        {
            let mut stmt = tx.prepare("SELECT offset,event_id,message_id,revision,account,payload FROM journal WHERE offset>? ORDER BY offset LIMIT ?")?;
            let mut rows = stmt.query(params![start, limit])?;
            while let Some(r) = rows.next()? {
                end = r.get(0)?;
                if r.get::<_, String>(4)? != account {
                    continue;
                }
                let payload: String = r.get(5)?;
                let message: Message = serde_json::from_str(&payload).map_err(|_| Error::Record)?;
                if !grants.is_empty() && !grants.contains(&message.conversation) {
                    continue;
                }
                events.push(Event {
                    offset: end.to_string(),
                    event_id: r.get(1)?,
                    message_id: r.get(2)?,
                    revision: r.get(3)?,
                    message,
                });
            }
        }
        let token = Uuid::new_v4().to_string();
        tx.execute(
            "INSERT INTO receipts VALUES (?1,?2,?3,?4,?5)",
            params![token, consumer, epoch, start, end],
        )?;
        tx.commit()?;
        Ok(Delivery {
            events,
            next_cursor: token,
        })
    }

    /// Acknowledges a delivered contiguous range; duplicate ACKs remain valid after restart.
    pub fn ack(&mut self, consumer: &str, token: &str) -> Result<(), Error> {
        let tx = self.db.transaction()?;
        let ack: i64 = tx
            .query_row(
                "SELECT ack FROM consumers WHERE id=? AND enabled=1",
                [consumer],
                |r| r.get(0),
            )
            .optional()?
            .ok_or(Error::Scope)?;
        let (start,end): (i64,i64) = tx.query_row("SELECT r.start,r.end FROM receipts r JOIN consumers c ON c.id=r.consumer AND c.epoch=r.epoch WHERE r.token=?1 AND c.id=?2", params![token,consumer], |r| Ok((r.get(0)?,r.get(1)?))).optional()?.ok_or(Error::Receipt)?;
        if start > ack {
            return Err(Error::Receipt);
        }
        tx.execute(
            "UPDATE consumers SET ack=MAX(ack,?1) WHERE id=?2",
            params![end, consumer],
        )?;
        tx.commit()?;
        Ok(())
    }

    /// Revokes access and all old receipts atomically without deleting historical messages.
    pub fn revoke(&self, consumer: &str) -> Result<(), Error> {
        self.db.execute(
            "UPDATE consumers SET enabled=0,epoch=?1 WHERE id=?2",
            params![Uuid::new_v4().to_string(), consumer],
        )?;
        Ok(())
    }

    /// Returns only the last transactionally committed source cursor.
    pub fn checkpoint(&self, source: &str) -> Result<Option<String>, Error> {
        Ok(self
            .db
            .query_row(
                "SELECT cursor FROM checkpoints WHERE source=?",
                [source],
                |r| r.get(0),
            )
            .optional()?)
    }

    /// Reads a bounded account/conversation view. An absent conversation includes the account.
    pub fn messages(
        &self,
        account: &str,
        conversation: Option<&str>,
        limit: u32,
    ) -> Result<Vec<Message>, Error> {
        if limit == 0 || limit > 1000 {
            return Err(Error::Record);
        }
        let mut stmt = self.db.prepare("SELECT payload FROM messages WHERE json_extract(payload,'$.account')=?1 AND (?2 IS NULL OR json_extract(payload,'$.conversation')=?2) ORDER BY json_extract(payload,'$.occurred_at'),id LIMIT ?3")?;
        let rows = stmt.query_map(params![account, conversation, limit], |r| {
            r.get::<_, String>(0)
        })?;
        rows.map(|r| serde_json::from_str(&r?).map_err(|_| Error::Record))
            .collect()
    }

    /// Reads the persisted account authorization for one enabled consumer.
    pub fn consumer_account(&self, consumer: &str) -> Result<String, Error> {
        self.db
            .query_row(
                "SELECT account FROM consumers WHERE id=? AND enabled=1",
                [consumer],
                |r| r.get(0),
            )
            .optional()?
            .ok_or(Error::Scope)
    }

    /// Refuses consumers created under a different process authorization, including old ACK receipts.
    pub fn authorize_consumer(
        &self,
        consumer: &str,
        account: &str,
        grants: &[String],
    ) -> Result<(), Error> {
        let (owner, scope): (String, String) = self
            .db
            .query_row(
                "SELECT account,conversations FROM consumers WHERE id=? AND enabled=1",
                [consumer],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?
            .ok_or(Error::Scope)?;
        let stored: Vec<String> = serde_json::from_str(&scope).map_err(|_| Error::Record)?;
        let mut expected = grants.to_vec();
        expected.sort();
        expected.dedup();
        if owner != account || stored != expected {
            return Err(Error::Scope);
        }
        Ok(())
    }

    /// Reads bounded records inside an account and optional conversation grant.
    /// Empty grants mean all conversations in that account; callers supply trusted grants.
    pub fn query_records(
        &self,
        account: &str,
        grants: &[String],
        conversation: Option<&str>,
        query: Option<&str>,
        limit: u32,
    ) -> Result<serde_json::Value, Error> {
        if limit == 0 || limit > 1000 {
            return Err(Error::Record);
        }
        let grants = serde_json::to_string(grants).map_err(|_| Error::Record)?;
        let mut stmt = self.db.prepare("SELECT id,payload,revision FROM messages WHERE json_extract(payload,'$.account')=?1 AND (?2='[]' OR json_extract(payload,'$.conversation') IN (SELECT value FROM json_each(?2))) AND (?3 IS NULL OR json_extract(payload,'$.conversation')=?3) AND (?4 IS NULL OR instr(json_extract(payload,'$.text'),?4)>0) ORDER BY json_extract(payload,'$.occurred_at'),id LIMIT ?5")?;
        let mut rows = stmt.query(params![account, grants, conversation, query, limit])?;
        let mut items = Vec::new();
        while let Some(row) = rows.next()? {
            let payload: String = row.get(1)?;
            let m: Message = serde_json::from_str(&payload).map_err(|_| Error::Record)?;
            items.push(serde_json::json!({"messageId":row.get::<_,String>(0)?,"platform":m.platform,"accountId":m.account,"conversationId":m.conversation,"nativeId":m.native_id,"senderId":m.sender,"content":m.text,"contentType":"text","revision":row.get::<_,i64>(2)?,"status":"active","occurredAt":m.occurred_at}));
        }
        for item in &mut items {
            self.enrich_names(item)?;
            self.enrich_media(item)?;
        }
        Ok(serde_json::json!({"items":items,"limited":items.len()==limit as usize}))
    }

    /// Lists conversation counts and last message times within the stored authorization grant.
    pub fn conversations(
        &self,
        account: &str,
        grants: &[String],
        limit: u32,
    ) -> Result<serde_json::Value, Error> {
        if limit == 0 || limit > 1000 {
            return Err(Error::Record);
        }
        let grant = serde_json::to_string(grants).map_err(|_| Error::Record)?;
        let mut stmt=self.db.prepare("SELECT json_extract(payload,'$.conversation'),count(*),max(json_extract(payload,'$.occurred_at')) FROM messages WHERE json_extract(payload,'$.account')=?1 AND (?2='[]' OR json_extract(payload,'$.conversation') IN (SELECT value FROM json_each(?2))) GROUP BY json_extract(payload,'$.conversation') ORDER BY 3 DESC,1 LIMIT ?3")?;
        let rows=stmt.query_map(params![account,grant,limit],|r|Ok(serde_json::json!({"accountId":account,"conversationId":r.get::<_,String>(0)?,"messageCount":r.get::<_,i64>(1)?,"lastMessageAt":r.get::<_,String>(2)?})))?;
        let mut items = rows.collect::<Result<Vec<_>, _>>()?;
        for item in &mut items {
            self.enrich_names(item)?;
            self.enrich_media(item)?;
        }
        Ok(serde_json::json!({"items":items,"limited":items.len()==limit as usize}))
    }

    /// Returns the selected message's conversation neighbors, refusing unauthorized targets.
    pub fn context(
        &self,
        account: &str,
        grants: &[String],
        id: &str,
        limit: u32,
    ) -> Result<serde_json::Value, Error> {
        if limit == 0 || limit > 1000 {
            return Err(Error::Record);
        }
        let grant = serde_json::to_string(grants).map_err(|_| Error::Record)?;
        let conversation:Option<String>=self.db.query_row("SELECT json_extract(payload,'$.conversation') FROM messages WHERE id=?1 AND json_extract(payload,'$.account')=?2 AND (?3='[]' OR json_extract(payload,'$.conversation') IN (SELECT value FROM json_each(?3)))",params![id,account,grant],|r|r.get(0)).optional()?;
        let conversation = conversation.ok_or(Error::Scope)?;
        let mut stmt=self.db.prepare("WITH ordered AS (SELECT id,payload,revision,row_number() OVER (ORDER BY json_extract(payload,'$.occurred_at'),id) n FROM messages WHERE json_extract(payload,'$.account')=?1 AND json_extract(payload,'$.conversation')=?2),target AS (SELECT n FROM ordered WHERE id=?3) SELECT id,payload,revision FROM ordered,target WHERE ordered.n BETWEEN target.n-?4 AND target.n+?4 ORDER BY ordered.n LIMIT ?5")?;
        let mut rows = stmt.query(params![account, conversation, id, limit / 2, limit])?;
        let mut items = Vec::new();
        while let Some(row) = rows.next()? {
            let payload: String = row.get(1)?;
            let m: Message = serde_json::from_str(&payload).map_err(|_| Error::Record)?;
            items.push(serde_json::json!({"messageId":row.get::<_,String>(0)?,"accountId":m.account,"conversationId":m.conversation,"nativeId":m.native_id,"senderId":m.sender,"content":m.text,"revision":row.get::<_,i64>(2)?,"occurredAt":m.occurred_at}));
        }
        for item in &mut items {
            self.enrich_names(item)?;
            self.enrich_media(item)?;
        }
        Ok(serde_json::json!({"items":items}))
    }

    /// Reports committed source checkpoints without claiming an active collection state.
    pub fn source_status(&self, account: &str) -> Result<serde_json::Value, Error> {
        let mut stmt=self.db.prepare("SELECT s.id,c.cursor FROM sources s LEFT JOIN checkpoints c ON c.source=s.id WHERE s.account=? ORDER BY s.id")?;
        let rows=stmt.query_map([account],|r|Ok(serde_json::json!({"sourceId":r.get::<_,String>(0)?,"accountId":account,"checkpoint":r.get::<_,Option<String>>(1)?})))?;
        Ok(serde_json::json!({"sources":rows.collect::<Result<Vec<_>,_>>()?}))
    }
}

/// Reads length-prefixed internal IPC; clean EOF differs from truncated headers and payloads.
pub fn read_frame(reader: &mut impl Read, max: u32) -> io::Result<Option<Vec<u8>>> {
    let mut header = [0; 4];
    loop {
        match reader.read(&mut header[..1]) {
            Ok(0) => return Ok(None),
            Ok(_) => break,
            Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
            Err(e) => return Err(e),
        }
    }
    reader.read_exact(&mut header[1..])?;
    let length = u32::from_be_bytes(header);
    if length == 0 || length > max {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "invalid_frame_length",
        ));
    }
    let mut payload = vec![0; length as usize];
    reader.read_exact(&mut payload)?;
    Ok(Some(payload))
}

/// Writes one bounded frame and flushes it; this framing is not MCP stdio.
pub fn write_frame(writer: &mut impl Write, payload: &[u8], max: u32) -> io::Result<()> {
    let length = u32::try_from(payload.len())
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "frame_too_large"))?;
    if length == 0 || length > max {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "invalid_frame_length",
        ));
    }
    writer.write_all(&length.to_be_bytes())?;
    writer.write_all(payload)?;
    writer.flush()
}

pub mod wechat_attachments;
pub mod wxgf;
