//! Exact resource-to-message matching and read-only attachment cache references.
use crate::{
    media::{MediaDescriptor, MediaSource},
    Message,
};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::path::{Component, Path, PathBuf};

/// Bound retained resource metadata even for a conversation with a very large history.
const MAX_CHAT_IMAGE_REFS: i64 = 65_536;
pub(crate) type ImageRefs = HashMap<(i64, i64), Option<String>>;

/// Explicit limits for cache decoding; absent source configuration leaves text-only collection.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct MediaLimits {
    pub max_bytes: usize,
    pub max_pixels: usize,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub file_roots: Vec<PathBuf>,
}
/// Owns the isolated resource database for one complete read sweep.
pub struct SourceMedia {
    _snapshot: crate::source_snapshot::SourceSnapshot,
    db: Connection,
    root: PathBuf,
    voices: Vec<(crate::source_snapshot::SourceSnapshot, Connection)>,
}
impl SourceMedia {
    pub(crate) fn new(
        snapshot: crate::source_snapshot::SourceSnapshot,
        db: Connection,
        root: PathBuf,
    ) -> Self {
        Self {
            _snapshot: snapshot,
            db,
            root,
            voices: Vec::new(),
        }
    }
    pub(crate) fn add_voice_database(
        &mut self,
        snapshot: crate::source_snapshot::SourceSnapshot,
        db: Connection,
    ) {
        self.voices.push((snapshot, db));
    }

    pub(crate) fn voice(
        &self,
        message: &Message,
        username: Option<&String>,
        local_id: i64,
        created: i64,
        limits: &MediaLimits,
    ) -> Result<(MediaDescriptor, String, Option<String>), String> {
        use base64::{engine::general_purpose::STANDARD, Engine};
        let mut descriptor = MediaDescriptor {
            source: None,
            message_id: message.journal_id().map_err(|_| "source_content_failed")?,
            element: "voice".into(),
            kind: "audio".into(),
            name: "voice.silk".into(),
            size: 0,
            source_hash: None,
            sha256: None,
            mime: None,
        };
        let Some(username) = username else {
            return Ok((descriptor, "unsupported".into(), None));
        };
        let limit = limits.max_bytes.min(crate::wechat::MAX_INLINE_VOICE_BYTES);
        let mut payload = None;
        let mut state = if self.voices.is_empty() {
            "unsupported"
        } else {
            "not_downloaded"
        };
        for (_, db) in &self.voices {
            let mut statement = db.prepare("SELECT CASE WHEN length(v.voice_data) <= ?5 THEN v.voice_data END FROM VoiceInfo v JOIN Name2Id n ON n.rowid=v.chat_name_id WHERE n.user_name=?1 AND v.local_id=?2 AND v.create_time=?3 AND v.svr_id=CAST(?4 AS INTEGER) AND length(v.voice_data)>0 LIMIT 2")
                .map_err(|_| "unsupported_source_schema")?;
            let mut rows = statement
                .query(params![
                    username,
                    local_id,
                    created,
                    message.native_id,
                    limit as i64
                ])
                .map_err(|_| "source_content_failed")?;
            while let Some(row) = rows.next().map_err(|_| "source_content_failed")? {
                if payload.is_some() || state == "size_limit" {
                    return Ok((descriptor, "unsupported".into(), None));
                }
                let bytes: Option<Vec<u8>> = row.get(0).map_err(|_| "source_content_failed")?;
                if let Some(bytes) = bytes {
                    payload = Some(bytes);
                } else {
                    state = "size_limit";
                }
            }
        }
        let Some(bytes) = payload else {
            return Ok((descriptor, state.into(), None));
        };
        if !(bytes.starts_with(b"#!SILK_V3") || bytes.starts_with(b"\x02#!SILK_V3")) {
            return Ok((descriptor, "unsupported".into(), None));
        }
        descriptor.size = bytes.len() as u64;
        descriptor.sha256 = Some(format!("{:x}", Sha256::digest(&bytes)));
        descriptor.mime = Some("audio/silk".into());
        Ok((descriptor, "pending".into(), Some(STANDARD.encode(bytes))))
    }

    pub(crate) fn image_refs(&self, username: &str) -> Result<Option<ImageRefs>, String> {
        let mut statement = self
            .db
            .prepare_cached(
                "SELECT r.message_local_id,r.message_create_time,r.packed_info
             FROM MessageResourceInfo r JOIN ChatName2Id c ON c.rowid=r.chat_id
             WHERE c.user_name=?1 AND (r.message_local_type & 4294967295)=3 LIMIT ?2",
            )
            .map_err(|_| "unsupported_source_schema")?;
        let mut rows = statement
            .query(params![username, MAX_CHAT_IMAGE_REFS + 1])
            .map_err(|_| "unsupported_source_schema")?;
        let mut refs = HashMap::new();
        let mut count = 0;
        while let Some(row) = rows.next().map_err(|_| "unsupported_source_schema")? {
            count += 1;
            if count > MAX_CHAT_IMAGE_REFS {
                return Ok(None);
            }
            let key = (
                row.get(0).map_err(|_| "unsupported_source_schema")?,
                row.get(1).map_err(|_| "unsupported_source_schema")?,
            );
            let blob: Option<Vec<u8>> = row.get(2).map_err(|_| "unsupported_source_schema")?;
            let hash = blob.as_deref().and_then(resource_md5);
            refs.entry(key)
                .and_modify(|previous| {
                    if *previous != hash {
                        *previous = None;
                    }
                })
                .or_insert(hash);
        }
        Ok(Some(refs))
    }

    pub(crate) fn image(
        &self,
        message: &Message,
        username: Option<&String>,
        key: (i64, i64),
        limits: &MediaLimits,
        refs: Option<&ImageRefs>,
    ) -> Result<(MediaDescriptor, String), String> {
        let mut d = MediaDescriptor {
            source: None,
            message_id: message.journal_id().map_err(|_| "source_content_failed")?,
            element: "image".into(),
            kind: "image".into(),
            name: "image".into(),
            size: 0,
            source_hash: None,
            sha256: None,
            mime: None,
        };
        let Some(username) = username else {
            return Ok((d, "unsupported".into()));
        };
        let hash = if let Some(refs) = refs {
            refs.get(&key).cloned().flatten()
        } else {
            let packed:Option<Vec<u8>>=self.db.query_row("SELECT r.packed_info FROM MessageResourceInfo r JOIN ChatName2Id c ON c.rowid=r.chat_id WHERE c.user_name=?1 AND r.message_local_id=?2 AND (r.message_local_type & 4294967295)=3 AND r.message_create_time=?3 LIMIT 1",params![username,key.0,key.1],|r|r.get(0)).optional().map_err(|_|"unsupported_source_schema")?;
            packed.as_deref().and_then(resource_md5)
        };
        let Some(md5) = hash else {
            return Ok((d, "unsupported".into()));
        };
        d.source_hash = Some(md5);
        self.cached_image(d, username, limits)
    }

    pub(crate) fn image_preview(
        &self,
        original: &MediaDescriptor,
        username: Option<&String>,
        limits: &MediaLimits,
    ) -> Result<Option<MediaDescriptor>, String> {
        let Some(username) = username.filter(|_| original.source_hash.is_some()) else {
            return Ok(None);
        };
        let mut preview = original.clone();
        preview.element = "image-preview".into();
        let (preview, state) = self.cached_image(preview, username, limits)?;
        Ok((state == "pending").then_some(preview))
    }

    fn cached_image(
        &self,
        mut d: MediaDescriptor,
        username: &str,
        limits: &MediaLimits,
    ) -> Result<(MediaDescriptor, String), String> {
        let md5 = d.source_hash.as_deref().ok_or("source_content_failed")?;
        let suffix = if d.element == "image-preview" {
            "_t"
        } else {
            ""
        };
        let directory = self
            .root
            .join("msg/attach")
            .join(format!("{:x}", md5::compute(username.as_bytes())));
        let months = match std::fs::read_dir(directory) {
            Ok(e) => e,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                return Ok((d, "not_downloaded".into()))
            }
            Err(_) => return Err("source_unavailable".into()),
        };
        let mut candidates = Vec::new();
        for month in months {
            let month = month.map_err(|_| "source_unavailable")?;
            if !month
                .file_type()
                .map_err(|_| "source_unavailable")?
                .is_dir()
            {
                continue;
            }
            let path = month.path().join("Img").join(format!("{md5}{suffix}.dat"));
            if path.try_exists().map_err(|_| "source_unavailable")? {
                candidates.push(path);
            }
        }
        candidates.sort();
        let mut state = "not_downloaded";
        for path in candidates {
            let metadata = match std::fs::metadata(&path) {
                Ok(metadata) => metadata,
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
                Err(_) => return Err("source_unavailable".into()),
            };
            if metadata.len() > limits.max_bytes as u64 {
                if state == "not_downloaded" {
                    state = "size_limit";
                }
                continue;
            }
            let source = MediaSource {
                path,
                root: self.root.clone(),
                encoding: "wechat_dat".into(),
                max_bytes: limits.max_bytes,
                max_pixels: Some(limits.max_pixels),
            };
            let bytes = match source.read() {
                Ok(b) => b,
                Err(crate::Error::Io(error)) if error.kind() == std::io::ErrorKind::NotFound => {
                    continue
                }
                Err(_) => {
                    state = "unsupported";
                    continue;
                }
            };
            let (mime, extension) = if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
                ("image/png", "png")
            } else if bytes.starts_with(&[255, 216, 255]) {
                ("image/jpeg", "jpg")
            } else if bytes.starts_with(b"GIF8") {
                ("image/gif", "gif")
            } else if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") {
                ("image/webp", "webp")
            } else {
                state = "unsupported";
                continue;
            };
            d.source = Some(source);
            d.size = bytes.len() as u64;
            d.sha256 = Some(format!("{:x}", Sha256::digest(&bytes)));
            d.mime = Some(mime.into());
            d.name = format!("{md5}{suffix}.{extension}");
            return Ok((d, "pending".into()));
        }
        Ok((d, state.into()))
    }

    pub(crate) fn cached_attachment(
        &self,
        message: &Message,
        local_type: i64,
        content: &str,
        limits: &MediaLimits,
    ) -> Option<(MediaDescriptor, String)> {
        let info = AttachmentInfo::parse(local_type, content)?;
        let mut descriptor = MediaDescriptor {
            source: None,
            message_id: message.journal_id().ok()?,
            element: info.kind.into(),
            kind: info.kind.into(),
            name: info.name.clone(),
            size: info.size,
            source_hash: Some(info.md5.clone()),
            sha256: None,
            mime: None,
        };
        if info.size > limits.max_bytes as u64 {
            return Some((descriptor, "size_limit".into()));
        }
        let months = std::fs::read_dir(self.root.join("msg").join(info.kind));
        let native_candidates = months
            .into_iter()
            .flatten()
            .filter_map(Result::ok)
            .filter(|month| month.file_type().is_ok_and(|kind| kind.is_dir()))
            .flat_map(|month| {
                if info.kind == "file" {
                    return vec![month.path().join(&info.name)];
                }
                std::fs::read_dir(month.path())
                    .into_iter()
                    .flatten()
                    .filter_map(Result::ok)
                    .map(|entry| entry.path())
                    .filter(|path| path.extension().is_some_and(|ext| ext == "mp4"))
                    .collect()
            })
            .map(|path| (path, &self.root));
        let external_candidates = limits
            .file_roots
            .iter()
            .filter(|_| info.kind == "file")
            .map(|root| (root.join(&info.name), root));
        let candidates = native_candidates.chain(external_candidates);
        for (path, root) in candidates {
            if !std::fs::symlink_metadata(&path)
                .is_ok_and(|meta| meta.is_file() && meta.len() == info.size)
            {
                continue;
            }
            let source = MediaSource {
                path,
                root: root.clone(),
                encoding: "plain".into(),
                max_bytes: limits.max_bytes,
                max_pixels: None,
            };
            let Ok(bytes) = source.read() else { continue };
            if bytes.len() as u64 != info.size || format!("{:x}", md5::compute(&bytes)) != info.md5
            {
                continue;
            }
            let mime = match mp4_mime(&bytes) {
                Some(mime) => mime,
                None if info.kind == "video" => continue,
                None => "application/octet-stream",
            };
            if mime.starts_with("video/") {
                descriptor.kind = "video".into();
            }
            descriptor.mime = Some(mime.into());
            descriptor.sha256 = Some(format!("{:x}", Sha256::digest(&bytes)));
            descriptor.source = Some(source);
            return Some((descriptor, "pending".into()));
        }
        Some((descriptor, "not_downloaded".into()))
    }
}

struct AttachmentInfo {
    kind: &'static str,
    name: String,
    size: u64,
    md5: String,
}

fn child_text<'a>(node: roxmltree::Node<'a, '_>, name: &str) -> Option<&'a str> {
    node.children()
        .find(|child| child.has_tag_name(name))?
        .text()
}

impl AttachmentInfo {
    fn parse(local_type: i64, content: &str) -> Option<Self> {
        let content = content.trim();
        let xml = if content.starts_with('<') {
            content
        } else {
            content.split_once(":\n")?.1.trim()
        };
        let doc = roxmltree::Document::parse(xml).ok()?;
        let root = doc.root_element();
        if !root.has_tag_name("msg") {
            return None;
        }
        let (kind, name, size, hash) = match local_type {
            49 => {
                let app = root.children().find(|node| node.has_tag_name("appmsg"))?;
                if child_text(app, "type")?.trim() != "6" {
                    return None;
                }
                let attach = app.children().find(|node| node.has_tag_name("appattach"))?;
                let title = child_text(app, "title")?;
                let mut components = Path::new(title).components();
                if !matches!(components.next(), Some(Component::Normal(name)) if name == title)
                    || components.next().is_some()
                    || title.contains(['\\', '\0'])
                    || title.len() > 4096
                {
                    return None;
                }
                (
                    "file",
                    title.to_owned(),
                    child_text(attach, "totallen")?,
                    child_text(app, "md5").or_else(|| child_text(attach, "filemd5"))?,
                )
            }
            43 => {
                let video = root.children().find(|node| node.has_tag_name("videomsg"))?;
                (
                    "video",
                    "video.mp4".into(),
                    video.attribute("length")?,
                    video.attribute("md5")?,
                )
            }
            _ => return None,
        };
        let hash = hash.trim();
        if hash.len() != 32 || !hash.bytes().all(|byte| byte.is_ascii_hexdigit()) {
            return None;
        }
        Some(Self {
            kind,
            name,
            size: size.trim().parse().ok()?,
            md5: hash.to_ascii_lowercase(),
        })
    }
}

fn mp4_mime(bytes: &[u8]) -> Option<&'static str> {
    if bytes.get(4..8)? != b"ftyp" {
        return None;
    }
    match bytes.get(8..12)? {
        b"qt  " => Some("video/quicktime"),
        b"isom" | b"iso2" | b"mp41" | b"mp42" | b"avc1" => Some("video/mp4"),
        _ => None,
    }
}
fn resource_md5(blob: &[u8]) -> Option<String> {
    let mut hashes = blob
        .windows(36)
        .filter(|w| w[..4] == [0x12, 0x22, 0x0a, 0x20] && w[4..].iter().all(u8::is_ascii_hexdigit))
        .map(|w| String::from_utf8_lossy(&w[4..]).to_ascii_lowercase());
    let first = hashes.next()?;
    if hashes.any(|h| h != first) {
        None
    } else {
        Some(first)
    }
}
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bulk_image_refs_reject_conflicts_and_keep_chat_and_time_scope() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("resource.db");
        let db = Connection::open(&path).unwrap();
        db.execute_batch(
            "CREATE TABLE ChatName2Id(user_name TEXT);
             CREATE TABLE MessageResourceInfo(chat_id INTEGER,message_local_id INTEGER,
               message_create_time INTEGER,message_local_type INTEGER,packed_info BLOB);
             INSERT INTO ChatName2Id VALUES ('selected'),('other');",
        )
        .unwrap();
        let packed = |hash: &str| [b"\x12\x22\x0a\x20".as_slice(), hash.as_bytes()].concat();
        let first = "0123456789abcdef0123456789abcdef";
        let second = "abcdef0123456789abcdef0123456789";
        for (chat, local, time, kind, hash) in [
            (1, 7, 100, 3, first),
            (1, 7, 100, 3, second),
            (1, 7, 101, 3, first),
            (2, 7, 101, 3, second),
            (1, 9, 101, 43, second),
        ] {
            db.execute(
                "INSERT INTO MessageResourceInfo VALUES (?1,?2,?3,?4,?5)",
                params![chat, local, time, kind, packed(hash)],
            )
            .unwrap();
        }
        let source = SourceMedia::new(
            crate::source_snapshot::SourceSnapshot::capture(&path).unwrap(),
            db,
            root.path().to_owned(),
        );
        let refs = source.image_refs("selected").unwrap().unwrap();
        assert_eq!(refs.len(), 2);
        assert_eq!(refs[&(7, 100)], None);
        assert_eq!(refs[&(7, 101)].as_deref(), Some(first));
    }

    #[test]
    fn file_cache_requires_message_size_digest_and_plain_filename() {
        let root = tempfile::tempdir().unwrap();
        let cache = root.path().join("msg/file/2026-11");
        std::fs::create_dir_all(&cache).unwrap();
        let path = cache.join("sample & notes.txt");
        std::fs::write(&path, b"other").unwrap();
        let db = root.path().join("resource.db");
        std::fs::write(&db, []).unwrap();
        let source = SourceMedia::new(
            crate::source_snapshot::SourceSnapshot::capture(&db).unwrap(),
            Connection::open_in_memory().unwrap(),
            root.path().to_owned(),
        );
        let message = Message {
            platform: "wechat".into(),
            account: "test".into(),
            conversation: "conv".into(),
            native_id: "1".into(),
            sender: "sender".into(),
            text: String::new(),
            occurred_at: "2026-11-04T12:00:00Z".into(),
        };
        let limits = MediaLimits {
            max_bytes: 1024,
            max_pixels: 1024,
            file_roots: Vec::new(),
        };
        let xml = format!(
            "<msg><appmsg><title>sample &amp; notes.txt</title><type>6</type><md5>{:x}</md5><appattach><totallen>5</totallen></appattach></appmsg></msg>",
            md5::compute(b"notes")
        );
        let (_, state) = source
            .cached_attachment(&message, 49, &xml, &limits)
            .unwrap();
        assert_eq!(state, "not_downloaded");
        std::fs::write(&path, b"notes").unwrap();
        let (descriptor, state) = source
            .cached_attachment(&message, 49, &xml, &limits)
            .unwrap();
        assert_eq!(state, "pending");
        assert_eq!(descriptor.source.unwrap().path, path);
        assert_eq!(descriptor.message_id, message.journal_id().unwrap());
        let download = tempfile::tempdir().unwrap();
        let external = download.path().join("sample & notes.txt");
        std::fs::rename(&path, &external).unwrap();
        let limits = MediaLimits {
            file_roots: vec![download.path().to_owned()],
            ..limits
        };
        let (descriptor, state) = source
            .cached_attachment(&message, 49, &xml, &limits)
            .unwrap();
        assert_eq!(state, "pending");
        assert_eq!(descriptor.source.unwrap().path, external);
        std::fs::write(&external, b"other").unwrap();
        assert_eq!(
            source
                .cached_attachment(&message, 49, &xml, &limits)
                .unwrap()
                .1,
            "not_downloaded"
        );
        assert!(source
            .cached_attachment(&message, 49, &xml.replace("<title>", "<title>../"), &limits)
            .is_none());
    }

    #[test]
    fn tries_other_months_when_one_indexed_image_copy_exceeds_the_limit() {
        use aes::{
            cipher::{BlockEncrypt, KeyInit},
            Aes128,
        };

        let root = tempfile::tempdir().unwrap();
        let db = root.path().join("resource.db");
        std::fs::write(&db, []).unwrap();
        let source = SourceMedia::new(
            crate::source_snapshot::SourceSnapshot::capture(&db).unwrap(),
            Connection::open_in_memory().unwrap(),
            root.path().to_owned(),
        );
        let hash = "0123456789abcdef0123456789abcdef";
        let chat = root
            .path()
            .join(format!("msg/attach/{:x}", md5::compute("contact")));
        let first = chat.join("2026-10/Img");
        let second = chat.join("2026-11/Img");
        std::fs::create_dir_all(&first).unwrap();
        std::fs::create_dir_all(&second).unwrap();
        let filename = format!("{hash}.dat");
        std::fs::write(first.join(&filename), [0; 65]).unwrap();
        let mut header = [0; 15];
        header[..6].copy_from_slice(b"\x07\x08V1\x08\x07");
        header[6] = 4;
        let mut block = [12; 16];
        block[..4].copy_from_slice(&[255, 216, 255, 1]);
        let cipher = Aes128::new_from_slice(b"cfcd208495d565ef").unwrap();
        cipher.encrypt_block((&mut block).into());
        let valid = second.join(&filename);
        std::fs::write(&valid, [header.as_slice(), block.as_slice()].concat()).unwrap();
        let message = Message {
            platform: "wechat".into(),
            account: "a".into(),
            conversation: "chat".into(),
            native_id: "1".into(),
            sender: "s".into(),
            text: String::new(),
            occurred_at: "2026-11-04T00:00:00Z".into(),
        };
        let refs = ImageRefs::from([((1, 2), Some(hash.into()))]);
        let limits = MediaLimits {
            max_bytes: 64,
            max_pixels: 1024,
            file_roots: Vec::new(),
        };
        let (descriptor, state) = source
            .image(
                &message,
                Some(&"contact".into()),
                (1, 2),
                &limits,
                Some(&refs),
            )
            .unwrap();
        assert_eq!(state, "pending");
        assert_eq!(descriptor.source.as_ref().unwrap().path, valid);
        let thumbnail = second.join(format!("{hash}_t.dat"));
        std::fs::rename(&valid, &thumbnail).unwrap();
        let (missing, _) = source
            .image(
                &message,
                Some(&"contact".into()),
                (1, 2),
                &limits,
                Some(&refs),
            )
            .unwrap();
        assert!(missing.source.is_none());
        let preview = source
            .image_preview(&missing, Some(&"contact".into()), &limits)
            .unwrap()
            .unwrap();
        assert_eq!(preview.element, "image-preview");
        assert_eq!(preview.source.unwrap().path, thumbnail);
    }

    #[test]
    fn voice_requires_a_unique_match_for_chat_time_and_message_ids() {
        let root = tempfile::tempdir().unwrap();
        let db = root.path().join("media_0.db");
        std::fs::write(&db, []).unwrap();
        let snapshot = || crate::source_snapshot::SourceSnapshot::capture(&db).unwrap();
        let mut source = SourceMedia::new(
            snapshot(),
            Connection::open_in_memory().unwrap(),
            root.path().to_owned(),
        );
        let voice = Connection::open_in_memory().unwrap();
        voice.execute_batch("CREATE TABLE Name2Id(user_name TEXT); INSERT INTO Name2Id VALUES ('selected'),('other'); CREATE TABLE VoiceInfo(chat_name_id, local_id, create_time, svr_id INTEGER, voice_data BLOB);").unwrap();
        let bytes = b"\x02#!SILK_V3";
        for (chat, time) in [(1, 2), (1, 3), (2, 2)] {
            voice
                .execute(
                    "INSERT INTO VoiceInfo VALUES (?1, 1, ?2, 7, ?3)",
                    params![chat, time, bytes],
                )
                .unwrap();
        }
        source.add_voice_database(snapshot(), voice);
        let message = Message {
            platform: "wechat".into(),
            account: "a".into(),
            conversation: "chat".into(),
            native_id: "7".into(),
            sender: "s".into(),
            text: String::new(),
            occurred_at: "2026-11-04T00:00:00Z".into(),
        };
        let limits = MediaLimits {
            max_bytes: 1024,
            max_pixels: 1024,
            file_roots: Vec::new(),
        };
        let username = "selected".to_owned();
        let (descriptor, state, payload) = source
            .voice(&message, Some(&username), 1, 2, &limits)
            .unwrap();
        assert_eq!(state, "pending");
        assert_eq!(descriptor.mime.as_deref(), Some("audio/silk"));
        assert_eq!(payload.as_deref(), Some("AiMhU0lMS19WMw=="));
        assert_eq!(
            source
                .voice(&message, Some(&username), 1, 4, &limits)
                .unwrap()
                .1,
            "not_downloaded"
        );
        source.voices[0]
            .1
            .execute("INSERT INTO VoiceInfo VALUES (1, 1, 2, 7, ?1)", [bytes])
            .unwrap();
        assert_eq!(
            source
                .voice(&message, Some(&username), 1, 2, &limits)
                .unwrap()
                .1,
            "unsupported"
        );
    }

    #[test]
    fn resource_hash_requires_the_exact_field_and_rejects_ambiguity() {
        let mut data = vec![0x12, 0x22, 0x0a, 0x20];
        data.extend(b"0123456789abcdef0123456789abcdef");
        assert_eq!(
            resource_md5(&data).as_deref(),
            Some("0123456789abcdef0123456789abcdef")
        );
        assert!(resource_md5(&data[4..]).is_none());
        data.extend([0x12, 0x22, 0x0a, 0x20]);
        data.extend(b"abcdef0123456789abcdef0123456789");
        assert!(resource_md5(&data).is_none());
    }
}
