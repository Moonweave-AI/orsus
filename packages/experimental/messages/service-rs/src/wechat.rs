//! Read-only WCDB4 text observations. Callers persist batches before accepting scan completion.
use crate::{
    credentials,
    directory::DirectoryEntry,
    wechat_contacts::{self, Contact, ContactBook, GroupMember},
    Message,
};
use rusqlite::{Connection, OpenFlags};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::{io::Read, path::PathBuf};
use zeroize::Zeroizing;

pub(crate) const MAX_INLINE_VOICE_BYTES: usize = 524_288;
pub(crate) const ARTICLE_STREAM_PROTOCOL: &str = "ORSUS_WECHAT_ARTICLE_STREAM";
pub(crate) const MAX_ARTICLE_RESUME_BYTES: usize = 1_048_576;

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct ArticleResume {
    pub root: String,
    pub progress: HashMap<String, ScanProgress>,
}

/// Explicit source and memory limits; authorization is supplied by the Host, never source data.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct ScanConfig {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub media: Option<crate::wechat_attachments::MediaLimits>,
    #[serde(default, skip_serializing_if = "HashMap::is_empty")]
    pub progress: HashMap<String, ScanProgress>,
    /// Digest of the stored contact list; an unchanged source list is not sent again.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub contacts_version: Option<String>,
    /// Message database file names without changes since the last complete sweep.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub unchanged: Vec<String>,
    pub root: PathBuf,
    pub account: String,
    pub conversations: Vec<String>,
    pub max_text_bytes: usize,
    pub batch_rows: usize,
    pub batch_bytes: usize,
}
/// A committed table position plus rows whose source data is still incomplete.
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct ScanProgress {
    pub after: i64,
    pub retry: Vec<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub directory_version: Option<String>,
}
/// Internal worker frames. Completion is emitted only after every database transaction closes.
#[derive(Debug, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum ScanFrame {
    Progress {
        key: String,
        progress: ScanProgress,
    },
    Media {
        message: Box<Message>,
        descriptor: Box<crate::media::MediaDescriptor>,
        state: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        audio: Option<String>,
    },
    Directory {
        entries: Vec<DirectoryEntry>,
    },
    /// Part of the complete contact list, buffered until ContactsComplete.
    Contacts {
        contacts: Vec<Contact>,
        members: Vec<GroupMember>,
    },
    /// Ends the contact list and admits its atomic replacement.
    ContactsComplete {
        version: String,
        contacts: usize,
        members: usize,
    },
    Batch {
        checkpoint: String,
        messages: Vec<Message>,
    },
    Articles {
        articles: Vec<crate::wechat_articles::Article>,
    },
    ArticleProgress {
        key: String,
        progress: ScanProgress,
    },
    ChatComplete {
        databases: usize,
        observations: usize,
    },
    Complete {
        databases: usize,
        observations: usize,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        article_databases: Option<usize>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        article_failures: Option<usize>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        article_observations: Option<usize>,
        /// Databases without saved access in this sweep.
        #[serde(default)]
        locked: usize,
    },
    Failed {
        code: ReaderFailure,
    },
}

/// Closed worker failure codes; neither native diagnostics nor message data cross the worker pipe.
#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ReaderFailure {
    SourceUnavailable,
    AccessDenied,
    SnapshotInconsistent,
    CredentialRequired,
    UnsupportedSchema,
    UnsupportedContent,
    RecordTooLarge,
    InvalidSource,
}
impl ReaderFailure {
    /// Classifies reader-owned codes without exposing arbitrary error text.
    pub fn from_code(code: &str) -> Self {
        match code {
            "source_credential_unavailable" | "invalid_source_key" | "source_cipher_failed" => {
                Self::CredentialRequired
            }
            "source_access_denied" => Self::AccessDenied,
            "source_snapshot_failed" => Self::SnapshotInconsistent,
            "unsupported_source_schema" => Self::UnsupportedSchema,
            "source_encoding_unsupported" | "source_content_failed" => Self::UnsupportedContent,
            "source_record_too_large" => Self::RecordTooLarge,
            "invalid_source_config"
            | "invalid_source_account"
            | "invalid_source_path"
            | "scope_denied"
            | "symlink_source_refused" => Self::InvalidSource,
            _ => Self::SourceUnavailable,
        }
    }
    /// Stable Host failure codes, suitable for a localized settings action.
    pub fn code(&self) -> &'static str {
        match self {
            Self::SnapshotInconsistent => "snapshot_inconsistent",
            Self::SourceUnavailable => "source_unavailable",
            Self::AccessDenied => "source_access_denied",
            Self::CredentialRequired => "source_credential_required",
            Self::UnsupportedSchema => "unsupported_source_schema",
            Self::UnsupportedContent => "source_content_unsupported",
            Self::RecordTooLarge => "source_record_too_large",
            Self::InvalidSource => "invalid_source_config",
        }
    }
}

/// Classifies filesystem denial independently of missing or changing source data.
pub(crate) fn source_io_error(error: std::io::Error) -> &'static str {
    if error.kind() == std::io::ErrorKind::PermissionDenied {
        "source_access_denied"
    } else {
        "source_unavailable"
    }
}

impl ScanConfig {
    /// Rejects invalid scope and memory budgets before reading source credentials.
    pub fn validate(&self) -> Result<(), String> {
        if self.media.as_ref().is_some_and(|m| {
            m.max_bytes == 0
                || m.max_bytes > 268435456
                || m.max_pixels == 0
                || m.max_pixels > 64000000
                || m.file_roots.len() > 16
                || m.file_roots.iter().any(|root| {
                    !root.is_absolute()
                        || root
                            .components()
                            .any(|part| matches!(part, std::path::Component::ParentDir))
                })
        }) {
            return Err("invalid_source_config".into());
        }
        if !self.root.is_absolute()
            || self.account.is_empty()
            || self.conversations.iter().any(String::is_empty)
            || self.max_text_bytes == 0
            || self.batch_rows == 0
            || self.batch_rows > 1000
            || self.batch_bytes < self.max_text_bytes
            || self.batch_bytes > 131072
        {
            return Err("invalid_source_config".into());
        }
        Ok(())
    }
}

/// Matches WCDB numbered message shards, excluding search indexes and resource databases.
pub fn is_message_shard(name: &str) -> bool {
    name.strip_prefix("message_")
        .and_then(|suffix| suffix.strip_suffix(".db"))
        .is_some_and(|index| !index.is_empty() && index.bytes().all(|byte| byte.is_ascii_digit()))
}

/// Matches the databases of the message directory that one sweep reads.
pub(crate) fn is_source_database(name: &str) -> bool {
    is_message_shard(name)
        || is_biz_shard(name)
        || name == "message_resource.db"
        || name
            .strip_prefix("media_")
            .and_then(|suffix| suffix.strip_suffix(".db"))
            .is_some_and(|index| {
                !index.is_empty() && index.bytes().all(|byte| byte.is_ascii_digit())
            })
}

fn is_biz_shard(name: &str) -> bool {
    name.strip_prefix("biz_").is_some_and(is_message_shard)
}

/// Emits the noninteractive worker stream without transferring source credentials.
pub fn stream(config_json: &[u8], output: &mut impl std::io::Write) -> Result<(), crate::Error> {
    let _credential_policy = credentials::background_credentials()?;
    stream_with_source_keys(config_json, output, source_key)
}

type SourceKey = fn(&str, &str) -> Result<Zeroizing<Vec<u8>>, String>;

/// Drives the same encrypted scan and framing with fixture credentials in the test worker.
#[cfg(feature = "native-test-fixtures")]
pub fn stream_fixture(
    config_json: &[u8],
    output: &mut impl std::io::Write,
    keys: SourceKey,
) -> Result<(), crate::Error> {
    stream_with_source_keys(config_json, output, keys)
}

fn stream_with_source_keys(
    config_json: &[u8],
    output: &mut impl std::io::Write,
    keys: SourceKey,
) -> Result<(), crate::Error> {
    let config = serde_json::from_slice(config_json).map_err(|_| crate::Error::Record)?;
    let mut emit = |frame| {
        let bytes = serde_json::to_vec(&frame).map_err(|_| "source_content_failed".to_owned())?;
        crate::write_frame(output, &bytes, 1_048_576).map_err(|_| "source_output_failed".to_owned())
    };
    let article_resume = std::env::var_os(ARTICLE_STREAM_PROTOCOL)
        .and_then(|path| std::fs::File::open(path).ok())
        .and_then(|file| {
            let mut bytes = Vec::new();
            file.take(MAX_ARTICLE_RESUME_BYTES as u64 + 1)
                .read_to_end(&mut bytes)
                .ok()?;
            if bytes.len() > MAX_ARTICLE_RESUME_BYTES {
                return None;
            }
            serde_json::from_slice::<ArticleResume>(&bytes).ok()
        });
    if let Err(error) = scan_with_articles(&config, article_resume.as_ref(), keys, &mut emit) {
        emit(ScanFrame::Failed {
            code: ReaderFailure::from_code(&error),
        })
        .map_err(|_| crate::Error::Record)?;
    }
    Ok(())
}

/// Reads all authorized text rows using one read transaction per shard and bounded batches.
/// Reads new rows and unfinished media from committed per-table positions.
pub fn scan(
    config: &ScanConfig,
    emit: impl FnMut(ScanFrame) -> Result<(), String>,
) -> Result<(), String> {
    scan_with_articles(config, None, source_key, emit)
}

fn scan_with_articles(
    config: &ScanConfig,
    article_resume: Option<&ArticleResume>,
    keys: SourceKey,
    mut emit: impl FnMut(ScanFrame) -> Result<(), String>,
) -> Result<(), String> {
    config.validate()?;
    let root = config.root.canonicalize().map_err(source_io_error)?;
    let account = root
        .parent()
        .and_then(|p| p.file_name())
        .and_then(|s| s.to_str())
        .ok_or("invalid_source_account")?;
    if account != config.account {
        return Err("scope_denied".into());
    }
    let identity = format!("{:x}", Sha256::digest(root.to_string_lossy().as_bytes()));
    let article_resume = article_resume.filter(|resume| resume.root == identity);
    let mut paths: Vec<_> = std::fs::read_dir(root.join("message"))
        .map_err(source_io_error)?
        .map(|e| e.map(|e| e.path()))
        .collect::<Result<_, _>>()
        .map_err(source_io_error)?;
    paths.sort();
    let mut locked = 0;
    let contacts = load_contacts(config, &root, &identity, keys)?;
    let labelled = contacts.is_some();
    if !labelled {
        locked += 1;
    }
    let contacts = contacts.unwrap_or_default();
    let resources = if config.media.is_some() {
        match open_source_database(&root.join("message/message_resource.db"), &identity, keys) {
            Ok(opened) => Some(opened),
            Err(error) if error == LOCKED => {
                locked += 1;
                None
            }
            Err(error) => return Err(error),
        }
    } else {
        None
    };
    let media = if let Some((snapshot, db, _)) = resources {
        let mut media = crate::wechat_attachments::SourceMedia::new(
            snapshot,
            db,
            root.parent().ok_or("invalid_source_path")?.to_owned(),
        );
        for path in &paths {
            let is_voice = path
                .file_name()
                .and_then(|name| name.to_str())
                .and_then(|name| name.strip_prefix("media_"))
                .and_then(|name| name.strip_suffix(".db"))
                .is_some_and(|index| {
                    !index.is_empty() && index.bytes().all(|byte| byte.is_ascii_digit())
                });
            if is_voice {
                match open_source_database(path, &identity, keys) {
                    Ok((snapshot, db, _)) => media.add_voice_database(snapshot, db),
                    Err(error) if error == LOCKED => locked += 1,
                    Err(error) => return Err(error),
                }
            }
        }
        Some(media)
    } else {
        None
    };
    let mut databases = 0;
    let mut observations = 0;
    let mut contacts_sent = false;
    for path in &paths {
        let name = path
            .file_name()
            .and_then(|s| s.to_str())
            .ok_or("invalid_source_path")?;
        if !is_message_shard(name) {
            continue;
        }
        if config.unchanged.iter().any(|unchanged| unchanged == name) {
            databases += 1;
            continue;
        }
        let (_snapshot, db, salt_hex) = match open_source_database(path, &identity, keys) {
            Ok(opened) => opened,
            Err(error) if error == LOCKED => {
                locked += 1;
                continue;
            }
            Err(error) => return Err(error),
        };
        // The list precedes the messages that name its members.
        if !std::mem::replace(&mut contacts_sent, true) {
            emit_contacts(&contacts, config, &mut emit)?;
        }
        scan_database(
            &db,
            config,
            &salt_hex,
            (&contacts, labelled),
            media.as_ref(),
            &mut observations,
            &mut emit,
        )?;
        db.execute_batch("COMMIT")
            .map_err(|_| "source_snapshot_failed")?;
        databases += 1;
    }
    if databases == 0 {
        return Err(if locked > 0 {
            LOCKED
        } else {
            "unsupported_source_schema"
        }
        .into());
    }
    if !contacts_sent {
        emit_contacts(&contacts, config, &mut emit)?;
    }
    let mut article_databases = 0;
    let mut article_failures = 0;
    let mut article_observations = 0;
    if let Some(resume) = article_resume {
        emit(ScanFrame::ChatComplete {
            databases,
            observations,
        })?;
        for path in paths.iter().filter(|path| {
            path.file_name()
                .and_then(|name| name.to_str())
                .is_some_and(is_biz_shard)
        }) {
            if path
                .file_name()
                .and_then(|name| name.to_str())
                .is_some_and(|name| config.unchanged.iter().any(|unchanged| unchanged == name))
            {
                article_databases += 1;
                continue;
            }
            let result =
                open_source_database(path, &identity, keys).and_then(|(_snapshot, db, salt)| {
                    scan_article_database(
                        &db,
                        config,
                        &salt,
                        &contacts.labels,
                        &resume.progress,
                        &mut article_observations,
                        &mut emit,
                    )?;
                    db.execute_batch("COMMIT")
                        .map_err(|_| "source_snapshot_failed".to_owned())
                });
            match result {
                Ok(()) => article_databases += 1,
                Err(error) if error == "source_output_failed" => return Err(error),
                Err(_) => article_failures += 1,
            }
        }
    }
    let articles = article_resume.is_some();
    emit(ScanFrame::Complete {
        databases,
        observations,
        article_databases: articles.then_some(article_databases),
        article_failures: articles.then_some(article_failures),
        article_observations: articles.then_some(article_observations),
        locked,
    })
}

fn open_source_database(
    path: &std::path::Path,
    identity: &str,
    keys: SourceKey,
) -> Result<(crate::source_snapshot::SourceSnapshot, Connection, String), String> {
    if std::fs::symlink_metadata(path)
        .map_err(source_io_error)?
        .file_type()
        .is_symlink()
    {
        return Err("symlink_source_refused".into());
    }
    let snapshot = crate::source_snapshot::SourceSnapshot::capture(path).map_err(|error| {
        if error.kind() == std::io::ErrorKind::PermissionDenied {
            "source_access_denied"
        } else {
            "source_snapshot_failed"
        }
    })?;
    let path = snapshot.path();
    let mut salt = [0; 16];
    std::fs::File::open(path)
        .and_then(|mut f| f.read_exact(&mut salt))
        .map_err(source_io_error)?;
    let salt_hex: String = salt.iter().map(|b| format!("{b:02x}")).collect();
    let key = keys(identity, &salt_hex)?;
    if key.len() != 32 {
        return Err("invalid_source_key".into());
    }
    let mut raw = Zeroizing::new(String::from("x'"));
    for b in key.iter() {
        use std::fmt::Write;
        write!(&mut *raw, "{b:02x}").map_err(|_| "invalid_source_key")?;
    }
    raw.push('\'');
    let db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|_| "source_unavailable")?;
    db.pragma_update(None, "key", raw.as_str())
        .map_err(|_| "source_cipher_failed")?;
    db.execute_batch(
        "PRAGMA cipher_compatibility=4; PRAGMA query_only=ON; PRAGMA temp_store=MEMORY; BEGIN;",
    )
    .map_err(|_| "source_cipher_failed")?;
    Ok((snapshot, db, salt_hex))
}

const LOCKED: &str = "source_credential_unavailable";

fn source_key(identity: &str, salt_hex: &str) -> Result<Zeroizing<Vec<u8>>, String> {
    credentials::saved_secret("Orsus.Messages.WeChat", &format!("{identity}:{salt_hex}"))
        .map_err(|_| LOCKED.into())
}

/// Reads the contact database, or None when no access was saved for it.
fn load_contacts(
    config: &ScanConfig,
    root: &std::path::Path,
    identity: &str,
    keys: SourceKey,
) -> Result<Option<ContactBook>, String> {
    let path = root.join("contact/contact.db");
    if !path.try_exists().map_err(source_io_error)? {
        return Ok(Some(ContactBook::default()));
    }
    match open_source_database(&path, identity, keys) {
        Ok((_snapshot, db, _)) => {
            wechat_contacts::load(&db, &config.conversations, config.max_text_bytes).map(Some)
        }
        Err(error) if error == LOCKED => Ok(None),
        Err(error) => Err(error),
    }
}

/// Sends the contact list in bounded frames when it differs from the stored one.
fn emit_contacts(
    book: &ContactBook,
    config: &ScanConfig,
    emit: &mut impl FnMut(ScanFrame) -> Result<(), String>,
) -> Result<(), String> {
    let version = book.version()?;
    if book.contacts.is_empty() || config.contacts_version.as_ref() == Some(&version) {
        return Ok(());
    }
    // Contacts and members carry at most a few bounded labels, so the row limit also bounds the frame.
    let rows = config.batch_rows.min(20);
    for contacts in book.contacts.chunks(rows) {
        emit(ScanFrame::Contacts {
            contacts: contacts.to_vec(),
            members: Vec::new(),
        })?;
    }
    for members in book.members.chunks(rows) {
        emit(ScanFrame::Contacts {
            contacts: Vec::new(),
            members: members.to_vec(),
        })?;
    }
    emit(ScanFrame::ContactsComplete {
        version,
        contacts: book.contacts.len(),
        members: book.members.len(),
    })
}

fn message_tables(db: &Connection) -> Result<Vec<String>, String> {
    db.prepare(
        "SELECT name FROM sqlite_master WHERE type='table' AND name GLOB 'Msg_*' ORDER BY name",
    )
    .map_err(|_| "unsupported_source_schema")?
    .query_map([], |r| r.get(0))
    .map_err(|_| "unsupported_source_schema")?
    .collect::<Result<_, _>>()
    .map_err(|_| "unsupported_source_schema".into())
}

fn message_identities(db: &Connection) -> Result<HashMap<String, String>, String> {
    let has_names: bool = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='Name2Id')",
            [],
            |r| r.get(0),
        )
        .map_err(|_| "unsupported_source_schema")?;
    let mut identities = HashMap::<String, String>::new();
    if has_names {
        let mut statement = db
            .prepare("SELECT CAST(rowid AS TEXT),user_name FROM Name2Id")
            .map_err(|_| "unsupported_source_schema")?;
        for row in statement
            .query_map([], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?))
            })
            .map_err(|_| "source_content_failed")?
        {
            let (id, name) = row.map_err(|_| "source_content_failed")?;
            if let Some(name) = name.filter(|name| !name.is_empty() && name.len() <= 4096) {
                identities.insert(id, name);
            }
        }
    }
    Ok(identities)
}

fn scan_article_database(
    db: &Connection,
    config: &ScanConfig,
    salt: &str,
    labels: &wechat_contacts::Labels,
    checkpoints: &HashMap<String, ScanProgress>,
    observations: &mut usize,
    emit: &mut impl FnMut(ScanFrame) -> Result<(), String>,
) -> Result<(), String> {
    use crate::wechat_articles::{self, Article};
    use rusqlite::OptionalExtension;
    let identities = message_identities(db)?;
    let names: HashMap<String, &String> = identities
        .values()
        .chain(labels.keys())
        .map(|name| (wechat_articles::conversation(name), name))
        .collect();
    let tables = message_tables(db)?;
    if !tables.is_empty() && labels.is_empty() && identities.is_empty() {
        return Err("unsupported_source_schema".into());
    }
    for table in tables {
        if !config.conversations.is_empty() && !config.conversations.contains(&table) {
            continue;
        }
        let Some(publisher) = names.get(&table) else {
            if table.len() == 36 && table[4..].bytes().all(|byte| byte.is_ascii_hexdigit()) {
                let has_app_messages: bool = db.query_row(&format!("SELECT EXISTS(SELECT 1 FROM \"{table}\" WHERE (local_type & 4294967295)=49)"), [], |row| row.get(0))
                    .map_err(|_| "unsupported_source_schema")?;
                if has_app_messages {
                    return Err("unsupported_source_schema".into());
                }
            }
            continue;
        };
        if !wechat_articles::publisher_id(publisher) {
            continue;
        }
        let display = labels
            .get(*publisher)
            .and_then(|(nickname, remark)| remark.as_deref().or(nickname.as_deref()));
        let key = format!("{salt}/{table}");
        let saved = checkpoints.get(&key);
        let after = match saved {
            Some(saved) => saved.after,
            None => db.query_row(&format!("SELECT local_id FROM \"{table}\" WHERE (local_type & 4294967295)=49 ORDER BY local_id DESC LIMIT 1 OFFSET ?1"),
                [config.batch_rows as i64 - 1], |row| row.get::<_, i64>(0))
                .optional().map_err(|_| "unsupported_source_schema")?.unwrap_or(1).saturating_sub(1),
        };
        let mut statement = db.prepare(&format!("SELECT local_id,create_time,message_content FROM \"{table}\" WHERE (local_type & 4294967295)=49 AND local_id>?1 ORDER BY local_id LIMIT ?2"))
            .map_err(|_| "unsupported_source_schema")?;
        let mut rows = statement
            .query(rusqlite::params![after, config.batch_rows as i64])
            .map_err(|_| "source_snapshot_failed")?;
        let mut progress = ScanProgress {
            after,
            ..Default::default()
        };
        let mut batch = Vec::<Article>::new();
        let mut bytes = 0;
        while let Some(row) = rows.next().map_err(|_| "source_snapshot_failed")? {
            let local_id: i64 = row.get(0).map_err(|_| "source_content_failed")?;
            let received_at: i64 = row.get(1).map_err(|_| "source_content_failed")?;
            let raw = row
                .get_ref(2)
                .map_err(|_| "source_content_failed")?
                .as_bytes()
                .map_err(|_| "source_content_failed")?;
            let xml = decode_text(raw, config.max_text_bytes)?;
            for article in wechat_articles::parse(&xml, publisher, display, received_at) {
                let size = serde_json::to_vec(&article)
                    .map_err(|_| "source_content_failed")?
                    .len()
                    + 1;
                if size > config.batch_bytes {
                    return Err("source_record_too_large".into());
                }
                if !batch.is_empty()
                    && (batch.len() >= config.batch_rows || bytes + size > config.batch_bytes)
                {
                    *observations += batch.len();
                    emit(ScanFrame::Articles {
                        articles: std::mem::take(&mut batch),
                    })?;
                    bytes = 0;
                }
                bytes += size;
                batch.push(article);
            }
            progress.after = local_id;
        }
        if !batch.is_empty() {
            *observations += batch.len();
            emit(ScanFrame::Articles { articles: batch })?;
        }
        if saved.is_none() || progress.after > after {
            emit(ScanFrame::ArticleProgress { key, progress })?;
        }
    }
    Ok(())
}

fn scan_database(
    db: &Connection,
    config: &ScanConfig,
    salt: &str,
    (contacts, labelled): (&ContactBook, bool),
    media: Option<&crate::wechat_attachments::SourceMedia>,
    observations: &mut usize,
    emit: &mut impl FnMut(ScanFrame) -> Result<(), String>,
) -> Result<(), String> {
    let labels = &contacts.labels;
    let tables = message_tables(db)?;
    let identities = message_identities(db)?;
    let names_by_table: HashMap<String, &String> = identities
        .values()
        .map(|name| (format!("Msg_{:x}", md5::compute(name.as_bytes())), name))
        .collect();
    let mut directory_digest = Sha256::new();
    for (sender, identity) in identities
        .iter()
        .collect::<std::collections::BTreeMap<_, _>>()
    {
        directory_digest.update(
            serde_json::to_vec(&(sender, identity, labels.get(identity)))
                .map_err(|_| "source_content_failed")?,
        );
    }
    let shard_version = format!("{:x}", directory_digest.finalize());
    let mut recent = Vec::new();
    let mut history = Vec::new();
    for table in tables {
        if !table.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
            return Err("unsupported_source_schema".into());
        }
        if !config.conversations.is_empty() && !config.conversations.contains(&table) {
            continue;
        }
        let key = format!("{salt}/{table}");
        let boundary = if media.is_some() && !config.progress.contains_key(&key) {
            use rusqlite::OptionalExtension;
            db.query_row(
                &format!(
                    "SELECT local_id FROM \"{table}\" ORDER BY local_id DESC LIMIT 1 OFFSET ?1"
                ),
                [config.batch_rows as i64 - 1],
                |row| row.get::<_, i64>(0),
            )
            .optional()
            .map_err(|_| "unsupported_source_schema")?
        } else {
            None
        };
        if let Some(boundary) = boundary {
            history.push((table.clone(), "<", boundary, true));
        }
        recent.push((
            table,
            ">=",
            boundary.unwrap_or(i64::MIN),
            boundary.is_none(),
        ));
    }
    let mut positions = HashMap::<String, ScanProgress>::new();
    for (table, comparison, boundary, finished) in recent.into_iter().chain(history) {
        let key = format!("{salt}/{table}");
        let saved = config.progress.get(&key).cloned().unwrap_or_default();
        if saved.after < 0 || saved.retry.iter().any(|id| *id < 0) {
            return Err("invalid_source_config".into());
        }
        let retry = serde_json::to_string(&saved.retry).map_err(|_| "invalid_source_config")?;
        let username = names_by_table.get(&table).copied();
        let group_names = username.and_then(|name| contacts.member_names.get(name));
        // Without the contact database, labels read earlier stay as they are.
        let directory_version = match (labelled, &saved.directory_version, group_names) {
            (false, Some(version), _) => version.clone(),
            (_, _, None) => shard_version.clone(),
            (_, _, Some(names)) => format!(
                "{:x}",
                Sha256::digest(
                    serde_json::to_vec(&(&shard_version, names))
                        .map_err(|_| "source_content_failed")?
                )
            ),
        };
        let progress = positions
            .entry(key.clone())
            .or_insert_with(|| ScanProgress {
                after: saved.after,
                retry: Vec::new(),
                directory_version: Some(directory_version.clone()),
            });
        let has_media = i32::from(media.is_some());
        let sql=format!("SELECT CAST(server_id AS TEXT),CAST(real_sender_id AS TEXT),message_content,strftime('%Y-%m-%dT%H:%M:%SZ',create_time,'unixepoch'),local_id,(local_type & 4294967295),create_time FROM \"{table}\" WHERE ((local_type & 4294967295) IN (1,49) OR ((local_type & 4294967295) IN (3,34,43) AND {has_media})) AND (local_id > ?1 OR local_id IN (SELECT value FROM json_each(?2))) AND local_id {comparison} ?3 ORDER BY local_id");
        let mut statement = db.prepare(&sql).map_err(|_| "unsupported_source_schema")?;
        let mut rows = statement
            .query(rusqlite::params![saved.after, retry, boundary])
            .map_err(|_| "source_snapshot_failed")?;
        let mut batch = Vec::new();
        let mut bytes = 0;
        let mut last = 0i64;
        let mut participants = HashSet::new();
        let mut image_refs = None;
        while let Some(row) = rows.next().map_err(|_| "source_snapshot_failed")? {
            let local_id: i64 = row.get(4).map_err(|_| "source_content_failed")?;
            progress.after = progress.after.max(local_id);
            if row
                .get::<_, String>(0)
                .map_err(|_| "source_content_failed")?
                == "0"
            {
                progress.retry.push(local_id);
                continue;
            }
            let local_type: i64 = row.get(5).map_err(|_| "source_content_failed")?;
            let sender: String = row.get(1).map_err(|_| "source_content_failed")?;
            let sender_name = username
                .filter(|name| name.ends_with("@chatroom"))
                .and_then(|_| identities.get(&sender));
            let mut text = String::new();
            let mut attachment = None;
            if local_type == 1 {
                let content = decode_text(
                    row.get_ref(2)
                        .map_err(|_| "source_content_failed")?
                        .as_bytes()
                        .map_err(|_| "source_content_failed")?,
                    config.max_text_bytes,
                )?;
                text = group_body(&content, sender_name).to_owned();
            }
            let mut message = Message {
                platform: "wechat".into(),
                account: config.account.clone(),
                conversation: table.clone(),
                native_id: row.get(0).map_err(|_| "source_content_failed")?,
                sender,
                text,
                occurred_at: row.get(3).map_err(|_| "source_content_failed")?,
            };
            if local_type == 49 {
                let Some(content) = row
                    .get_ref(2)
                    .ok()
                    .and_then(|value| value.as_bytes().ok())
                    .and_then(|value| decode_text(value, config.max_text_bytes).ok())
                else {
                    continue;
                };
                attachment = media
                    .zip(config.media.as_ref())
                    .and_then(|(source, limits)| {
                        source.cached_attachment(&message, local_type, &content, limits)
                    });
                if attachment.is_none() {
                    let Some(text) = app_text(group_body(&content, sender_name)) else {
                        continue;
                    };
                    message.text = text;
                }
            }
            participants.insert(message.sender.clone());
            if local_type != 1 && message.text.is_empty() {
                let source = media.ok_or("invalid_source_config")?;
                let limits = config.media.as_ref().ok_or("invalid_source_config")?;
                let mut audio = None;
                let (descriptor, state) = if local_type == 34 {
                    let (descriptor, state, data) = source.voice(
                        &message,
                        names_by_table.get(&table).copied(),
                        row.get(4).map_err(|_| "source_content_failed")?,
                        row.get(6).map_err(|_| "source_content_failed")?,
                        limits,
                    )?;
                    audio = data;
                    (descriptor, state)
                } else if local_type == 3 {
                    if image_refs.is_none() {
                        image_refs = Some(
                            username
                                .map(|name| source.image_refs(name))
                                .transpose()?
                                .flatten(),
                        );
                    }
                    source.image(
                        &message,
                        username,
                        (
                            row.get(4).map_err(|_| "source_content_failed")?,
                            row.get(6).map_err(|_| "source_content_failed")?,
                        ),
                        limits,
                        image_refs.as_ref().and_then(Option::as_ref),
                    )?
                } else if let Some(attachment) = attachment {
                    attachment
                } else {
                    let Some(attachment) = row
                        .get_ref(2)
                        .ok()
                        .and_then(|value| value.as_bytes().ok())
                        .and_then(|value| decode_text(value, config.max_text_bytes).ok())
                        .and_then(|content| {
                            source.cached_attachment(&message, local_type, &content, limits)
                        })
                    else {
                        continue;
                    };
                    attachment
                };
                if state == "not_downloaded" {
                    progress.retry.push(local_id);
                }
                if local_type == 3 && state != "pending" {
                    if let Some(preview) = source.image_preview(
                        &descriptor,
                        names_by_table.get(&table).copied(),
                        limits,
                    )? {
                        emit(ScanFrame::Media {
                            message: Box::new(message.clone()),
                            descriptor: Box::new(preview),
                            state: "pending".into(),
                            audio: None,
                        })?;
                        *observations += 1;
                    }
                }
                emit(ScanFrame::Media {
                    message: Box::new(message),
                    descriptor: Box::new(descriptor),
                    state,
                    audio,
                })?;
                *observations += 1;
                continue;
            }
            let size = serde_json::to_vec(&message)
                .map_err(|_| "source_content_failed")?
                .len();
            if size > config.batch_bytes {
                return Err("source_record_too_large".into());
            }
            if !batch.is_empty()
                && (batch.len() >= config.batch_rows || bytes + size > config.batch_bytes)
            {
                *observations += batch.len();
                emit(ScanFrame::Batch {
                    checkpoint: format!("{salt}/{table}/{last}"),
                    messages: std::mem::take(&mut batch),
                })?;
                bytes = 0;
            }
            last = row.get(4).map_err(|_| "source_content_failed")?;
            bytes += size;
            batch.push(message);
        }
        let mut directory = Vec::new();
        if let Some(username) = names_by_table.get(&table) {
            let (nickname, remark) = labels.get(*username).cloned().unwrap_or_default();
            directory.push(DirectoryEntry {
                conversation: table.clone(),
                sender: String::new(),
                identity: Some((*username).clone()),
                conversation_name: remark.or(nickname),
                ..Default::default()
            });
        }
        if finished && saved.directory_version.as_deref() != Some(directory_version.as_str()) {
            let mut sender_statement = db
                .prepare(&format!(
                    "SELECT DISTINCT CAST(real_sender_id AS TEXT) FROM \"{table}\""
                ))
                .map_err(|_| "unsupported_source_schema")?;
            for sender in sender_statement
                .query_map([], |row| row.get::<_, String>(0))
                .map_err(|_| "source_content_failed")?
            {
                participants.insert(sender.map_err(|_| "source_content_failed")?);
            }
        }
        for sender in participants {
            if let Some(username) = identities.get(&sender) {
                let (nickname, remark) = labels.get(username).cloned().unwrap_or_default();
                directory.push(DirectoryEntry {
                    conversation: table.clone(),
                    sender,
                    identity: Some(username.clone()),
                    nickname,
                    remark,
                    member_name: group_names.and_then(|names| names.get(username).cloned()),
                    ..Default::default()
                });
            }
        }
        let mut entries = Vec::new();
        let mut size = 0;
        for entry in directory {
            let bytes = serde_json::to_vec(&entry)
                .map_err(|_| "source_content_failed")?
                .len();
            if bytes > config.batch_bytes {
                return Err("source_record_too_large".into());
            }
            if !entries.is_empty()
                && (entries.len() >= config.batch_rows || size + bytes > config.batch_bytes)
            {
                emit(ScanFrame::Directory {
                    entries: std::mem::take(&mut entries),
                })?;
                size = 0;
            }
            size += bytes;
            entries.push(entry);
        }
        if !entries.is_empty() {
            emit(ScanFrame::Directory { entries })?;
        }
        if !batch.is_empty() {
            *observations += batch.len();
            emit(ScanFrame::Batch {
                checkpoint: format!("{salt}/{table}/{last}"),
                messages: batch,
            })?;
        }
        if finished {
            emit(ScanFrame::Progress {
                key,
                progress: progress.clone(),
            })?;
        }
    }
    Ok(())
}

/// Removes the native sender line that WeChat stores before a received group message.
fn group_body<'a>(content: &'a str, sender: Option<&String>) -> &'a str {
    sender
        .and_then(|name| content.strip_prefix(name.as_str()))
        .and_then(|rest| rest.strip_prefix(":\n"))
        .unwrap_or(content)
}

/// Extracts the visible text of an application message: a quoted reply, a link, or another titled card.
fn app_text(xml: &str) -> Option<String> {
    let document = roxmltree::Document::parse(xml.trim()).ok()?;
    let message = document
        .descendants()
        .find(|node| node.has_tag_name("appmsg"))?;
    let child = |node: roxmltree::Node<'_, '_>, name: &str| {
        node.children()
            .find(|child| child.has_tag_name(name))
            .map(|child| {
                child
                    .descendants()
                    .filter_map(|text| text.is_text().then(|| text.text()).flatten())
                    .collect::<String>()
                    .trim()
                    .to_owned()
            })
            .filter(|text| !text.is_empty())
    };
    let title = child(message, "title")?;
    if let Some(quoted) = message
        .children()
        .find(|node| node.has_tag_name("refermsg"))
        .filter(|quoted| child(*quoted, "type").as_deref() == Some("1"))
    {
        if let Some(content) = child(quoted, "content") {
            let name = child(quoted, "displayname").unwrap_or_default();
            return Some(format!("{title}\n「{name}：{content}」"));
        }
    }
    match child(message, "url")
        .filter(|url| url.starts_with("https://") || url.starts_with("http://"))
    {
        Some(url) => Some(format!("{title}\n{url}")),
        None => Some(title),
    }
}

fn decode_text(input: &[u8], limit: usize) -> Result<String, String> {
    let output = if input.starts_with(&[0x28, 0xb5, 0x2f, 0xfd]) {
        let mut out = Vec::new();
        zstd::stream::read::Decoder::new(input)
            .map_err(|_| "source_content_failed")?
            .take(limit as u64 + 1)
            .read_to_end(&mut out)
            .map_err(|_| "source_content_failed")?;
        out
    } else {
        if input.len() > limit {
            return Err("source_record_too_large".into());
        }
        input.to_vec()
    };
    if output.len() > limit {
        return Err("source_record_too_large".into());
    }
    String::from_utf8(output).map_err(|_| "source_encoding_unsupported".into())
}

#[cfg(test)]
mod directory_tests {
    use super::*;

    #[test]
    fn group_messages_lose_the_sender_line_and_cards_keep_their_visible_text() {
        let sender = "wxid_a".to_owned();
        assert_eq!(group_body("wxid_a:\n你好", Some(&sender)), "你好");
        assert_eq!(group_body("wxid_b:\n你好", Some(&sender)), "wxid_b:\n你好");
        assert_eq!(group_body("wxid_a:\n你好", None), "wxid_a:\n你好");
        assert_eq!(
            app_text("<msg><appmsg><title>好的</title><type>57</type><refermsg><type>1</type><displayname>小林</displayname><content>周五？</content></refermsg></appmsg></msg>").unwrap(),
            "好的\n「小林：周五？」"
        );
        assert_eq!(
            app_text("<msg><appmsg><title>文章</title><type>5</type><url>https://example.org/a?b=1&amp;c=2</url></appmsg></msg>").unwrap(),
            "文章\nhttps://example.org/a?b=1&c=2"
        );
        assert_eq!(
            app_text("<msg><appmsg><title> </title></appmsg></msg>"),
            None
        );
        assert_eq!(app_text("<msg><appmsg>"), None);
    }

    #[test]
    fn reports_permission_denial_separately_from_a_missing_source() {
        assert_eq!(
            source_io_error(std::io::Error::from(std::io::ErrorKind::PermissionDenied)),
            "source_access_denied"
        );
        assert_eq!(
            source_io_error(std::io::Error::from(std::io::ErrorKind::NotFound)),
            "source_unavailable"
        );
        let failure = ReaderFailure::from_code("source_access_denied");
        assert_eq!(failure.code(), "source_access_denied");
        assert_eq!(serde_json::to_value(failure).unwrap(), "access_denied");
    }

    #[test]
    fn delivered_articles_scan_latest_then_resume_only_biz_checkpoint() {
        use crate::wechat_articles::conversation;
        let db = Connection::open_in_memory().unwrap();
        let table = conversation("gh_fixture");
        let salt = "a".repeat(32);
        let progress_key = format!("{salt}/{table}");
        db.execute_batch(&format!("CREATE TABLE Name2Id(user_name TEXT); INSERT INTO Name2Id VALUES ('gh_fixture'); CREATE TABLE {table}(local_id INTEGER,local_type INTEGER,create_time INTEGER,message_content BLOB);")).unwrap();
        for local_id in 1..=4 {
            let xml = format!("<msg><mmreader><category><item><title>Update {local_id}</title><url>https://mp.weixin.qq.com/s/article_{local_id}</url></item></category></mmreader></msg>");
            let compressed = zstd::encode_all(xml.as_bytes(), 0).unwrap();
            let kind = if local_id == 4 {
                1
            } else {
                (123_i64 << 32) | 49
            };
            db.execute(
                &format!("INSERT INTO {table} VALUES (?1,?2,?3,?4)"),
                rusqlite::params![local_id, kind, 1_700_000_100 + local_id, compressed],
            )
            .unwrap();
        }
        let mut config = ScanConfig {
            media: None,
            progress: HashMap::new(),
            contacts_version: None,
            unchanged: vec![],
            root: PathBuf::from("/synthetic"),
            account: "account".into(),
            conversations: vec![table.clone()],
            max_text_bytes: 4096,
            batch_rows: 2,
            batch_bytes: 8192,
        };
        config.progress.insert(
            progress_key.clone(),
            ScanProgress {
                after: 999,
                ..Default::default()
            },
        );
        let mut checkpoints = HashMap::new();
        let mut observations = 0;
        let mut frames = Vec::new();
        scan_article_database(
            &db,
            &config,
            &salt,
            &HashMap::new(),
            &checkpoints,
            &mut observations,
            &mut |frame| {
                frames.push(frame);
                Ok(())
            },
        )
        .unwrap();
        assert_eq!(observations, 2);
        let [ScanFrame::Articles { articles }, ScanFrame::ArticleProgress { key, progress }] =
            frames.as_slice()
        else {
            panic!("expected article rows followed by their independent checkpoint");
        };
        assert_eq!(
            articles
                .iter()
                .map(|article| article.title.as_str())
                .collect::<Vec<_>>(),
            ["Update 2", "Update 3"]
        );
        assert_eq!(key, &progress_key);
        assert_eq!(progress.after, 3);
        checkpoints.insert(key.clone(), progress.clone());
        frames.clear();
        observations = 0;
        scan_article_database(
            &db,
            &config,
            &salt,
            &HashMap::new(),
            &checkpoints,
            &mut observations,
            &mut |frame| {
                frames.push(frame);
                Ok(())
            },
        )
        .unwrap();
        assert!(frames.is_empty());
        assert_eq!(observations, 0);

        db.execute_batch("DELETE FROM Name2Id; INSERT INTO Name2Id VALUES ('gh_unrelated');")
            .unwrap();
        assert_eq!(
            scan_article_database(
                &db,
                &config,
                &salt,
                &HashMap::new(),
                &checkpoints,
                &mut observations,
                &mut |_| Ok(())
            ),
            Err("unsupported_source_schema".into())
        );
        config.conversations = vec![conversation("gh_unrelated")];
        scan_article_database(
            &db,
            &config,
            &salt,
            &HashMap::new(),
            &checkpoints,
            &mut observations,
            &mut |_| panic!("out-of-grant article frame"),
        )
        .unwrap();
    }

    #[test]
    fn media_scan_emits_recent_rows_from_each_chat_before_historical_rows() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("resource.db");
        std::fs::write(&path, []).unwrap();
        let media = crate::wechat_attachments::SourceMedia::new(
            crate::source_snapshot::SourceSnapshot::capture(&path).unwrap(),
            Connection::open_in_memory().unwrap(),
            dir.path().to_owned(),
        );
        let db = Connection::open_in_memory().unwrap();
        for (table, base) in [("Msg_a", 10), ("Msg_b", 20)] {
            db.execute_batch(&format!(
                "CREATE TABLE {table}(server_id INTEGER,real_sender_id INTEGER,message_content BLOB,create_time INTEGER,local_id INTEGER,local_type INTEGER);
                 INSERT INTO {table} VALUES({base},7,x'61',1793664000,1,1),({},7,x'62',1793664100,2,1);",
                base + 1
            )).unwrap();
        }
        let config = ScanConfig {
            progress: Default::default(),
            contacts_version: None,
            unchanged: vec![],
            media: Some(crate::wechat_attachments::MediaLimits {
                max_bytes: 1024,
                max_pixels: 1024,
                file_roots: Vec::new(),
            }),
            root: dir.path().to_owned(),
            account: "a".into(),
            conversations: vec![],
            max_text_bytes: 1024,
            batch_rows: 1,
            batch_bytes: 1024,
        };
        let mut ids = Vec::new();
        let mut observations = 0;
        scan_database(
            &db,
            &config,
            "salt",
            (&ContactBook::default(), true),
            Some(&media),
            &mut observations,
            &mut |frame| {
                if let ScanFrame::Batch { messages, .. } = frame {
                    ids.extend(messages.into_iter().map(|message| message.native_id));
                }
                Ok(())
            },
        )
        .unwrap();
        assert_eq!(ids, ["11", "21", "10", "20"]);
        assert_eq!(observations, 4);
    }

    #[test]
    fn resumes_committed_tables_and_retries_rows_whose_server_id_arrives_later() {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch("CREATE TABLE Msg_a(server_id INTEGER,real_sender_id INTEGER,message_content BLOB,create_time INTEGER,local_id INTEGER PRIMARY KEY,local_type INTEGER);
            INSERT INTO Msg_a VALUES(10,7,x'61',1793664000,1,1),(0,7,x'62',1793664100,2,1);").unwrap();
        let mut config = ScanConfig {
            progress: Default::default(),
            contacts_version: None,
            unchanged: vec![],
            media: None,
            root: PathBuf::from("/unused"),
            account: "a".into(),
            conversations: vec![],
            max_text_bytes: 1024,
            batch_rows: 100,
            batch_bytes: 131072,
        };
        let run = |config: &ScanConfig| {
            let mut ids = Vec::new();
            let mut positions = HashMap::new();
            scan_database(
                &db,
                config,
                "salt",
                (&ContactBook::default(), true),
                None,
                &mut 0,
                &mut |frame| {
                    match frame {
                        ScanFrame::Batch { messages, .. } => {
                            ids.extend(messages.into_iter().map(|m| m.native_id))
                        }
                        ScanFrame::Progress { key, progress } => {
                            positions.insert(key, progress);
                        }
                        _ => {}
                    }
                    Ok(())
                },
            )
            .unwrap();
            (ids, positions)
        };
        let (ids, positions) = run(&config);
        assert_eq!(ids, ["10"]);
        assert_eq!(positions["salt/Msg_a"].retry, [2]);
        config.progress =
            serde_json::from_str(&serde_json::to_string(&positions).unwrap()).unwrap();
        assert!(run(&config).0.is_empty());
        db.execute_batch("UPDATE Msg_a SET server_id=11 WHERE local_id=2; INSERT INTO Msg_a VALUES(12,7,x'63',1793664200,3,1);").unwrap();
        let (ids, positions) = run(&config);
        assert_eq!(ids, ["11", "12"]);
        assert!(positions["salt/Msg_a"].retry.is_empty());
        config.progress = positions;
        assert!(run(&config).0.is_empty());
    }

    #[test]
    fn maps_internal_senders_and_hashed_conversations_without_changing_message_ids() {
        let db = Connection::open_in_memory().unwrap();
        let table = format!("Msg_{:x}", md5::compute("room@chatroom"));
        let unnamed = format!("Msg_{:x}", md5::compute(b""));
        db.execute_batch(&format!("CREATE TABLE Name2Id(user_name TEXT); INSERT INTO Name2Id(rowid,user_name) VALUES(7,'wxid_fixture'),(8,'room@chatroom'),(9,'');
            CREATE TABLE {table}(server_id INTEGER,real_sender_id INTEGER,message_content BLOB,create_time INTEGER,local_id INTEGER,local_type INTEGER);
            CREATE TABLE {unnamed} AS SELECT * FROM {table};
            INSERT INTO {table} VALUES(123,7,x'6869',1793664000,1,1);
            INSERT INTO {unnamed} VALUES(456,9,x'6869',1793664000,1,1);")).unwrap();
        let config = ScanConfig {
            progress: Default::default(),
            contacts_version: None,
            unchanged: vec![],
            media: None,
            root: PathBuf::from("/unused"),
            account: "a".into(),
            conversations: vec![],
            max_text_bytes: 1024,
            batch_rows: 100,
            batch_bytes: 131072,
        };
        let book = ContactBook {
            labels: HashMap::from([
                (
                    "wxid_fixture".into(),
                    (Some("昵称".into()), Some("备注".into())),
                ),
                ("room@chatroom".into(), (Some("群名".into()), None)),
            ]),
            ..Default::default()
        };
        let mut directory = Vec::new();
        let mut messages = Vec::new();
        let mut observations = 0;
        scan_database(
            &db,
            &config,
            "salt",
            (&book, true),
            None,
            &mut observations,
            &mut |frame| {
                match frame {
                    ScanFrame::Directory { entries } => directory.extend(entries),
                    ScanFrame::Batch { messages: rows, .. } => messages.extend(rows),
                    _ => {}
                };
                Ok(())
            },
        )
        .unwrap();
        assert!(messages
            .iter()
            .any(|m| m.sender == "7" && m.native_id == "123"));
        assert!(messages
            .iter()
            .any(|m| m.sender == "9" && m.native_id == "456"));
        assert!(directory.iter().all(|entry| entry.conversation != unnamed));
        let sender = directory.iter().find(|d| d.sender == "7").unwrap();
        assert_eq!(sender.identity.as_deref(), Some("wxid_fixture"));
        assert_eq!(sender.remark.as_deref(), Some("备注"));
        assert_eq!(
            directory
                .iter()
                .find(|d| d.sender.is_empty())
                .unwrap()
                .conversation_name
                .as_deref(),
            Some("群名")
        );
    }
}
