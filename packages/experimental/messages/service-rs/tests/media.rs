use base64::{engine::general_purpose::STANDARD, Engine};
use cantilune_message_store::{
    media::{MediaDescriptor, CHUNK_BYTES},
    Message, Store,
};
use serde_json::json;
use sha2::{Digest, Sha256};
#[test]
fn media_is_scoped_resumable_verified_and_retained_after_restart() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("media.db");
    let mut store = Store::open_synthetic(&path).unwrap();
    store
        .ingest(
            "s",
            "a",
            "1",
            &[Message {
                platform: "qq".into(),
                account: "a".into(),
                conversation: "c".into(),
                native_id: "1".into(),
                sender: "s".into(),
                text: String::new(),
                occurred_at: "2026-11-03T00:00:00Z".into(),
            }],
        )
        .unwrap();
    let page = store
        .query_page("a", &[], &json!({"method":"get_messages"}), 1)
        .unwrap();
    let message_id = page["items"][0]["messageId"].as_str().unwrap().to_owned();
    let bytes = vec![42; CHUNK_BYTES + 7];
    let descriptor = MediaDescriptor {
        source: None,
        message_id,
        element: "pic".into(),
        kind: "file".into(),
        name: "sample.bin".into(),
        size: bytes.len() as u64,
        source_hash: Some("fixture".into()),
        sha256: Some(format!("{:x}", Sha256::digest(&bytes))),
        mime: Some("application/octet-stream".into()),
    };
    assert!(store
        .media_observe("b", &[], descriptor.clone(), "pending")
        .is_err());
    let response = store
        .media_observe("a", &[], descriptor.clone(), "pending")
        .unwrap();
    let id = response["mediaId"].as_str().unwrap();
    assert!(store.media_read("b", &[], id, 0).is_err());
    assert!(store.media_read("a", &["hidden".into()], id, 0).is_err());
    assert_eq!(
        store.media_read("a", &[], id, 0).unwrap()["state"],
        "pending"
    );
    assert!(store.media_finish("a", &[], id).is_err());
    store
        .media_append("a", &[], id, 0, &STANDARD.encode(&bytes[..CHUNK_BYTES]))
        .unwrap();
    drop(store);
    let mut store = Store::open_synthetic(&path).unwrap();
    assert!(store
        .media_append("a", &[], id, 1, &STANDARD.encode(&bytes[..CHUNK_BYTES]))
        .is_err());
    store
        .media_append(
            "a",
            &[],
            id,
            CHUNK_BYTES as u64,
            &STANDARD.encode(&bytes[CHUNK_BYTES..]),
        )
        .unwrap();
    store.media_finish("a", &[], id).unwrap();
    assert_eq!(
        store
            .media_observe("a", &[], descriptor.clone(), "pending")
            .unwrap()["available"],
        true
    );
    let mut missing = descriptor;
    missing.sha256 = None;
    missing.mime = None;
    assert_eq!(
        store
            .media_observe("a", &[], missing, "not_downloaded")
            .unwrap()["available"],
        true
    );
    let first = store.media_read("a", &[], id, 0).unwrap();
    assert_eq!(
        STANDARD.decode(first["data"].as_str().unwrap()).unwrap(),
        bytes[..CHUNK_BYTES]
    );
    assert_eq!(first["nextOffset"], CHUNK_BYTES);
    assert!(store.media_read("a", &[], id, CHUNK_BYTES as u64).unwrap()["nextOffset"].is_null());
    let page = store
        .query_page("a", &[], &json!({"method":"get_messages"}), 1)
        .unwrap();
    assert_eq!(page["items"][0]["contentType"], "media");
    assert_eq!(page["items"][0]["attachments"][0]["state"], "available");
    assert_eq!(store.account_totals("a").unwrap(), (1, 1));
}

#[test]
fn source_reference_tracks_moves_and_rejects_missing_changed_or_escaped_files() {
    use cantilune_message_store::media::MediaSource;
    let dir = tempfile::tempdir().unwrap();
    let database = dir.path().join("store.db");
    let root = dir.path().join("downloads");
    std::fs::create_dir(&root).unwrap();
    let path = root.join("original.bin");
    let bytes = vec![42; CHUNK_BYTES + 7];
    std::fs::write(&path, &bytes).unwrap();
    let mut store = Store::open_synthetic(&database).unwrap();
    store
        .ingest(
            "s",
            "a",
            "1",
            &[Message {
                platform: "qq".into(),
                account: "a".into(),
                conversation: "c".into(),
                native_id: "1".into(),
                sender: "s".into(),
                text: String::new(),
                occurred_at: "2026-11-03T00:00:00Z".into(),
            }],
        )
        .unwrap();
    let page = store
        .query_page("a", &[], &json!({"method":"get_messages"}), 1)
        .unwrap();
    let mut descriptor = MediaDescriptor {
        source: Some(MediaSource {
            path: path.clone(),
            root: root.clone(),
            encoding: "plain".into(),
            max_bytes: CHUNK_BYTES + 7,
            max_pixels: None,
        }),
        message_id: page["items"][0]["messageId"].as_str().unwrap().into(),
        element: "image-preview".into(),
        kind: "file".into(),
        name: "original.bin".into(),
        size: bytes.len() as u64,
        source_hash: None,
        sha256: Some(format!("{:x}", Sha256::digest(&bytes))),
        mime: None,
    };
    let result = store
        .media_observe("a", &[], descriptor.clone(), "pending")
        .unwrap();
    assert_eq!(result["available"], true);
    let id = result["mediaId"].as_str().unwrap();
    let moved = root.join("moved.bin");
    std::fs::rename(&path, &moved).unwrap();
    let page = store
        .query_page("a", &[], &json!({"method":"get_messages"}), 1)
        .unwrap();
    assert_eq!(
        page["items"][0]["attachments"][0]["state"],
        "not_downloaded"
    );
    assert_eq!(
        store.media_read("a", &[], id, 0).unwrap()["state"],
        "not_downloaded"
    );
    descriptor.source.as_mut().unwrap().path = moved.clone();
    store
        .media_observe("a", &[], descriptor.clone(), "pending")
        .unwrap();
    drop(store);
    let store = Store::open_synthetic(&database).unwrap();
    let read = store.media_read("a", &[], id, 0).unwrap();
    assert_eq!(read["sourcePath"], moved.to_str().unwrap());
    assert_eq!(read["representation"], "preview");
    assert_eq!(
        STANDARD.decode(read["data"].as_str().unwrap()).unwrap(),
        bytes[..CHUNK_BYTES]
    );
    let connection = rusqlite::Connection::open(&database).unwrap();
    assert_eq!(
        connection
            .query_row("SELECT count(*) FROM media_chunks", [], |r| r
                .get::<_, i64>(0))
            .unwrap(),
        0
    );
    std::fs::write(&moved, b"changed").unwrap();
    assert!(store.media_read("b", &[], id, CHUNK_BYTES as u64).is_err());
    let last = store.media_read("a", &[], id, CHUNK_BYTES as u64).unwrap();
    assert_eq!(
        STANDARD.decode(last["data"].as_str().unwrap()).unwrap(),
        bytes[CHUNK_BYTES..]
    );
    assert_eq!(
        store.media_read("a", &[], id, 0).unwrap()["state"],
        "source_changed"
    );
    let outside = dir.path().join("outside.bin");
    std::fs::write(&outside, &bytes).unwrap();
    let mut source = descriptor.source.unwrap();
    source.path = outside;
    assert!(source.read().is_err());
    source.path = moved;
    source.max_bytes = 1;
    assert!(source.read().is_err());
    assert_eq!(std::fs::read_dir(root).unwrap().count(), 1);
}
