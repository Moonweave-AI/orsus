//! Scoped media references reuse downloaded files; chunk staging also supports source-free imports.
use crate::{Error, Store};
use base64::{engine::general_purpose::STANDARD, Engine};
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{io::Read, path::PathBuf};
/// Binary chunk size leaves room for base64 and metadata in the native IPC frame.
pub const CHUNK_BYTES: usize = 131072;

pub(crate) struct VerifiedRead {
    id: String,
    sha256: Option<String>,
    next_offset: u64,
    bytes: Vec<u8>,
}

/// Host-authorized existing cache file; these paths are never accepted from model arguments.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MediaSource {
    pub path: PathBuf,
    pub root: PathBuf,
    pub encoding: String,
    pub max_bytes: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_pixels: Option<usize>,
}
impl MediaSource {
    fn checked_path(&self) -> Result<(PathBuf, PathBuf), Error> {
        if !self.path.is_absolute()
            || !self.root.is_absolute()
            || self.max_bytes == 0
            || self.max_bytes > 268435456
        {
            return Err(Error::Record);
        }
        let root = self.root.canonicalize()?;
        let path = self.path.canonicalize()?;
        if !path.starts_with(&root) || !path.is_file() {
            return Err(Error::Scope);
        }
        Ok((path, root))
    }

    /// Reads an existing authorized file without modifying or copying it on disk.
    pub fn read(&self) -> Result<Vec<u8>, Error> {
        let (path, root) = self.checked_path()?;
        if self.encoding == "wechat_dat" {
            let data = crate::wechat_media::read_dat(&path, &root, self.max_bytes)?;
            return if data.starts_with(b"wxgf") {
                crate::wxgf::decode(&data, self.max_pixels.ok_or(Error::Record)?, self.max_bytes)
            } else {
                Ok(data)
            };
        }
        if self.encoding != "plain" {
            return Err(Error::Record);
        }
        let mut bytes = Vec::new();
        std::fs::File::open(path)?
            .take(self.max_bytes as u64 + 1)
            .read_to_end(&mut bytes)?;
        if bytes.len() > self.max_bytes {
            return Err(Error::Record);
        }
        Ok(bytes)
    }
}
/// Host-observed attachment descriptor; source references remain internal to native storage.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MediaDescriptor {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<MediaSource>,
    pub message_id: String,
    pub element: String,
    pub kind: String,
    pub name: String,
    pub size: u64,
    pub source_hash: Option<String>,
    pub sha256: Option<String>,
    pub mime: Option<String>,
}
impl Store {
    fn media_scope(
        &self,
        account: &str,
        grants: &[String],
        id: &str,
    ) -> Result<(String, MediaDescriptor, String), Error> {
        let grant = serde_json::to_string(grants).map_err(|_| Error::Record)?;
        let row:Option<(String,String,String)>=self.db.query_row("SELECT conversation,descriptor,state FROM media WHERE id=?1 AND account=?2 AND (?3='[]' OR conversation IN (SELECT value FROM json_each(?3)))",params![id,account,grant],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).optional()?;
        let (conversation, payload, state) = row.ok_or(Error::Scope)?;
        Ok((
            conversation,
            serde_json::from_str(&payload).map_err(|_| Error::Record)?,
            state,
        ))
    }
    /// Creates an unavailable descriptor or resumes a verified file upload inside the current grants.
    pub fn media_observe(
        &mut self,
        account: &str,
        grants: &[String],
        descriptor: MediaDescriptor,
        reason: &str,
    ) -> Result<Value, Error> {
        self.media_observe_with_policy(account, grants, descriptor, reason, false)
    }

    /// Accepts digests from the pinned source worker. The query verifies current bytes again.
    pub(crate) fn observe_scanned_media(
        &mut self,
        account: &str,
        grants: &[String],
        descriptor: MediaDescriptor,
        reason: &str,
    ) -> Result<Value, Error> {
        self.media_observe_with_policy(account, grants, descriptor, reason, true)
    }

    fn media_observe_with_policy(
        &mut self,
        account: &str,
        grants: &[String],
        mut descriptor: MediaDescriptor,
        mut reason: &str,
        scanned: bool,
    ) -> Result<Value, Error> {
        if descriptor.mime.as_ref().is_some_and(|s| s.len() > 256)
            || descriptor
                .source_hash
                .as_ref()
                .is_some_and(|s| s.len() > 128)
            || descriptor.size > i64::MAX as u64
            || descriptor.element.is_empty()
            || descriptor.element.len() > 4096
            || descriptor.name.len() > 4096
            || !["image", "audio", "video", "file"].contains(&descriptor.kind.as_str())
            || !["not_downloaded", "unsupported", "size_limit", "pending"].contains(&reason)
            || descriptor
                .sha256
                .as_ref()
                .is_some_and(|h| h.len() != 64 || !h.bytes().all(|b| b.is_ascii_hexdigit()))
            || (reason == "pending" && descriptor.sha256.is_none())
        {
            return Err(Error::Record);
        }
        let grant = serde_json::to_string(grants).map_err(|_| Error::Record)?;
        let conversation:String=self.db.query_row("SELECT json_extract(payload,'$.conversation') FROM messages WHERE id=?1 AND json_extract(payload,'$.account')=?2 AND (?3='[]' OR json_extract(payload,'$.conversation') IN (SELECT value FROM json_each(?3)))",params![descriptor.message_id,account,grant],|r|r.get(0)).optional()?.ok_or(Error::Scope)?;
        let id = format!(
            "{:x}",
            Sha256::digest(
                serde_json::to_vec(&(&descriptor.message_id, &descriptor.element))
                    .map_err(|_| Error::Record)?
            )
        );
        if scanned {
            if let Some(source) = &descriptor.source {
                match source.checked_path() {
                    Ok(_) => {}
                    Err(Error::Io(error)) if error.kind() == std::io::ErrorKind::NotFound => {
                        descriptor.source = None;
                        descriptor.sha256 = None;
                        reason = "not_downloaded";
                    }
                    Err(error) => return Err(error),
                }
            }
        }
        let available = if let Some(source) = &descriptor.source {
            if descriptor.sha256.is_some() {
                if !scanned {
                    let bytes = source.read()?;
                    if bytes.len() as u64 != descriptor.size
                        || descriptor.sha256.as_deref()
                            != Some(format!("{:x}", Sha256::digest(&bytes)).as_str())
                    {
                        return Err(Error::Record);
                    }
                }
                true
            } else {
                false
            }
        } else {
            false
        };
        let reason = if available { "available" } else { reason };
        let encoded = serde_json::to_string(&descriptor).map_err(|_| Error::Record)?;
        let tx = self.db.transaction()?;
        let previous: Option<(String, String)> = tx
            .query_row(
                "SELECT descriptor,state FROM media WHERE id=?",
                [&id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        if let Some((payload, state)) = &previous {
            let old: MediaDescriptor = serde_json::from_str(payload).map_err(|_| Error::Record)?;
            if scanned
                && state == "available"
                && old.kind == "audio"
                && old.source.is_none()
                && descriptor.kind == "audio"
                && descriptor.sha256.is_none()
            {
                return Ok(json!({"mediaId":id,"available":true}));
            }
            if old.sha256.is_some()
                && (old.sha256 == descriptor.sha256
                    || (descriptor.sha256.is_none()
                        && old.source_hash.is_some()
                        && old.source_hash == descriptor.source_hash))
                && old.size == descriptor.size
                && state == "available"
            {
                if available {
                    tx.execute(
                        "UPDATE media SET descriptor=?1 WHERE id=?2",
                        params![encoded, id],
                    )?;
                    tx.execute("DELETE FROM media_chunks WHERE media_id=?", [&id])?;
                    tx.commit()?;
                }
                return Ok(json!({"mediaId":id,"available":true}));
            }
            if old.sha256 != descriptor.sha256 || old.size != descriptor.size {
                tx.execute("DELETE FROM media_chunks WHERE media_id=?", [&id])?;
            }
        }
        tx.execute("INSERT INTO media(id,message_id,account,conversation,descriptor,state) VALUES(?1,?2,?3,?4,?5,?6) ON CONFLICT(id) DO UPDATE SET descriptor=excluded.descriptor,state=excluded.state",params![id,descriptor.message_id,account,conversation,encoded,reason])?;
        tx.commit()?;
        Ok(json!({"mediaId":id,"available":available}))
    }
    /// Persists one aligned chunk; retries replace that same chunk without publishing partial data.
    pub fn media_append(
        &mut self,
        account: &str,
        grants: &[String],
        id: &str,
        offset: u64,
        data: &str,
    ) -> Result<(), Error> {
        let (_, descriptor, state) = self.media_scope(account, grants, id)?;
        if state != "pending"
            || offset >= descriptor.size
            || !offset.is_multiple_of(CHUNK_BYTES as u64)
            || data.len() > CHUNK_BYTES * 2
        {
            return Err(Error::Record);
        }
        let bytes = STANDARD.decode(data).map_err(|_| Error::Record)?;
        if bytes.len() as u64 != (descriptor.size - offset).min(CHUNK_BYTES as u64) {
            return Err(Error::Record);
        }
        self.db.execute("INSERT INTO media_chunks(media_id,offset,data) VALUES(?1,?2,?3) ON CONFLICT(media_id,offset) DO UPDATE SET data=excluded.data",params![id,i64::try_from(offset).map_err(|_|Error::Record)?,bytes])?;
        Ok(())
    }
    /// Makes a complete attachment readable only after hashing its contiguous stored chunks.
    pub fn media_finish(
        &mut self,
        account: &str,
        grants: &[String],
        id: &str,
    ) -> Result<(), Error> {
        let (_, descriptor, state) = self.media_scope(account, grants, id)?;
        if state != "pending" {
            return Err(Error::Record);
        }
        let mut hash = Sha256::new();
        let mut offset = 0u64;
        let mut statement = self
            .db
            .prepare("SELECT offset,data FROM media_chunks WHERE media_id=? ORDER BY offset")?;
        for row in
            statement.query_map([id], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, Vec<u8>>(1)?)))?
        {
            let (at, bytes) = row?;
            if u64::try_from(at).map_err(|_| Error::Record)? != offset {
                return Err(Error::Record);
            }
            offset += bytes.len() as u64;
            hash.update(bytes);
        }
        if offset != descriptor.size
            || descriptor.sha256.as_deref() != Some(format!("{:x}", hash.finalize()).as_str())
        {
            return Err(Error::Record);
        }
        self.db
            .execute("UPDATE media SET state='available' WHERE id=?", [id])?;
        Ok(())
    }
    /// Reads one sealed chunk after checking account and conversation authorization.
    /// A contiguous source read uses the same verified bytes through its final chunk.
    pub fn media_read(
        &self,
        account: &str,
        grants: &[String],
        id: &str,
        offset: u64,
    ) -> Result<Value, Error> {
        let (_, descriptor, state) = self.media_scope(account, grants, id)?;
        if state != "available" {
            return Ok(
                json!({"mediaId":id,"state":state,"name":descriptor.name,"kind":descriptor.kind}),
            );
        }
        if !offset.is_multiple_of(CHUNK_BYTES as u64) || offset > descriptor.size {
            return Err(Error::Record);
        }
        let source_path = descriptor
            .source
            .as_ref()
            .map(|s| s.path.to_string_lossy().into_owned());
        let data: Vec<u8> = if let Some(source) = &descriptor.source {
            let mut cache = self.media_read.borrow_mut();
            let bytes = match cache.take() {
                Some(read)
                    if offset > 0
                        && read.id == id
                        && read.sha256 == descriptor.sha256
                        && read.bytes.len() as u64 == descriptor.size
                        && read.next_offset == offset =>
                {
                    read.bytes
                }
                _ => {
                    let bytes = match source.read() {
                        Ok(bytes) => bytes,
                        Err(Error::Io(error)) if error.kind() == std::io::ErrorKind::NotFound => {
                            return Ok(json!({"mediaId":id,"state":"not_downloaded"}));
                        }
                        Err(error) => return Err(error),
                    };
                    if bytes.len() as u64 != descriptor.size
                        || descriptor.sha256.as_deref()
                            != Some(format!("{:x}", Sha256::digest(&bytes)).as_str())
                    {
                        return Ok(json!({"mediaId":id,"state":"source_changed"}));
                    }
                    bytes
                }
            };
            let end = bytes.len().min(offset as usize + CHUNK_BYTES);
            let data = bytes[offset as usize..end].to_vec();
            if end < bytes.len() {
                *cache = Some(VerifiedRead {
                    id: id.to_owned(),
                    sha256: descriptor.sha256.clone(),
                    next_offset: end as u64,
                    bytes,
                });
            }
            data
        } else if offset == descriptor.size {
            Vec::new()
        } else {
            self.db.query_row(
                "SELECT data FROM media_chunks WHERE media_id=?1 AND offset=?2",
                params![id, i64::try_from(offset).map_err(|_| Error::Record)?],
                |r| r.get(0),
            )?
        };
        let next = offset + data.len() as u64;
        let mut result = json!({"mediaId":id,"state":"available","name":descriptor.name,"kind":descriptor.kind,"mime":descriptor.mime,"size":descriptor.size,"sha256":descriptor.sha256,"offset":offset,"nextOffset":if next<descriptor.size{Some(next)}else{None},"data":STANDARD.encode(data),"sourcePath":source_path});
        if descriptor.element == "image-preview" {
            result["representation"] = json!("preview");
        }
        Ok(result)
    }
    pub(crate) fn enrich_media(&self, item: &mut Value) -> Result<(), Error> {
        let Some(message_id) = item.get("messageId").and_then(Value::as_str) else {
            return Ok(());
        };
        let mut statement = self
            .db
            .prepare("SELECT id,descriptor,state FROM media WHERE message_id=? ORDER BY id")?;
        let mut attachments = Vec::new();
        for row in statement.query_map([message_id], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
            ))
        })? {
            let (id, descriptor, state) = row?;
            let d: MediaDescriptor =
                serde_json::from_str(&descriptor).map_err(|_| Error::Record)?;
            let state = match (state.as_str(), &d.source) {
                ("available", Some(source)) => match std::fs::symlink_metadata(&source.path) {
                    Ok(metadata) if metadata.is_file() => "available",
                    Ok(_) => "source_changed",
                    Err(error) if error.kind() == std::io::ErrorKind::NotFound => "not_downloaded",
                    Err(_) => "source_unavailable",
                },
                (state, _) => state,
            };
            let mut attachment = json!({"mediaId":id,"kind":d.kind,"name":d.name,"size":d.size,"mime":d.mime,"state":state});
            if d.element == "image-preview" {
                attachment["representation"] = json!("preview");
            }
            attachments.push(attachment);
        }
        if !attachments.is_empty() {
            item["contentType"] = json!(if item["content"].as_str() == Some("") {
                "media"
            } else {
                "mixed"
            });
        }
        item["attachments"] = json!(attachments);
        Ok(())
    }
}

#[cfg(test)]
mod scan_observation_tests {
    use super::*;
    use crate::Message;

    #[test]
    fn a_cache_file_evicted_after_scan_keeps_the_message_and_unavailable_attachment() {
        let home = tempfile::tempdir().unwrap();
        let mut store = Store::open_synthetic(&home.path().join("journal.db")).unwrap();
        let message = Message {
            platform: "wechat".into(),
            account: "a".into(),
            conversation: "c".into(),
            native_id: "1".into(),
            sender: "s".into(),
            text: String::new(),
            occurred_at: "2026-11-04T00:00:00Z".into(),
        };
        store
            .ingest("source", "a", "1", std::slice::from_ref(&message))
            .unwrap();
        let descriptor = MediaDescriptor {
            source: Some(MediaSource {
                root: home.path().to_owned(),
                path: home.path().join("evicted.jpg"),
                encoding: "plain".into(),
                max_bytes: 1024,
                max_pixels: None,
            }),
            message_id: message.journal_id().unwrap(),
            element: "image".into(),
            kind: "image".into(),
            name: "evicted.jpg".into(),
            size: 10,
            source_hash: None,
            sha256: Some("a".repeat(64)),
            mime: Some("image/jpeg".into()),
        };
        let saved = store
            .observe_scanned_media("a", &[], descriptor, "pending")
            .unwrap();
        assert_eq!(saved["available"], false);
        let id = saved["mediaId"].as_str().unwrap();
        assert_eq!(
            store.media_read("a", &[], id, 0).unwrap()["state"],
            "not_downloaded"
        );
        assert_eq!(store.account_totals("a").unwrap().0, 1);
    }
}
