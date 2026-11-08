use cantilune_message_store::{read_frame, write_frame, Error, Message, Store};
use std::io::{Cursor, ErrorKind};

fn message(account: &str, id: &str) -> Message {
    Message {
        platform: "synthetic".into(),
        account: account.into(),
        conversation: "group".into(),
        native_id: id.into(),
        sender: "sender".into(),
        text: "中文测试".into(),
        occurred_at: "2026-11-03T00:00:00Z".into(),
    }
}

#[test]
fn restart_redelivery_dedup_and_lost_ack_response() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("test.sqlite");
    let mut store = Store::open_synthetic(&path).unwrap();
    let a = message("a", "9007199254740993");
    store
        .ingest(
            "source",
            "a",
            "first",
            &[a.clone(), a.clone(), message("a", "other")],
        )
        .unwrap();
    let consumer = store.open_consumer("a").unwrap();
    let first = store.read_events(&consumer, 100).unwrap();
    assert_eq!(first.events.len(), 2);
    assert_ne!(first.events[0].message_id, first.events[1].message_id);
    drop(store);
    let mut store = Store::open_synthetic(&path).unwrap();
    store.ingest("source", "a", "second", &[a]).unwrap();
    let replay = store.read_events(&consumer, 100).unwrap();
    assert_eq!(replay.events[0].event_id, first.events[0].event_id);
    store.ack(&consumer, &first.next_cursor).unwrap();
    drop(store);
    let mut store = Store::open_synthetic(&path).unwrap();
    store.ack(&consumer, &first.next_cursor).unwrap();
    assert!(store.read_events(&consumer, 100).unwrap().events.is_empty());
    assert_eq!(
        store.checkpoint("source").unwrap().as_deref(),
        Some("second")
    );
}

#[test]
fn failed_batch_rolls_back_messages_journal_and_checkpoint() {
    let mut store = Store::open_synthetic(std::path::Path::new(":memory:")).unwrap();
    store.ingest("source", "a", "old", &[]).unwrap();
    assert!(matches!(
        store.ingest(
            "source",
            "a",
            "new",
            &[message("a", "1"), message("b", "2")]
        ),
        Err(Error::Scope)
    ));
    assert_eq!(store.checkpoint("source").unwrap().as_deref(), Some("old"));
    let c = store.open_consumer("a").unwrap();
    assert!(store.read_events(&c, 100).unwrap().events.is_empty());
}

#[test]
fn scope_filter_empty_scans_and_revocation() {
    let mut store = Store::open_synthetic(std::path::Path::new(":memory:")).unwrap();
    store.ingest("b", "b", "1", &[message("b", "1")]).unwrap();
    store.ingest("a", "a", "1", &[message("a", "1")]).unwrap();
    let a = store.open_consumer("a").unwrap();
    let b = store.open_consumer("b").unwrap();
    let empty = store.read_events(&a, 1).unwrap();
    assert!(empty.events.is_empty());
    assert!(matches!(
        store.ack(&b, &empty.next_cursor),
        Err(Error::Receipt)
    ));
    assert!(matches!(store.ack(&a, "fabricated"), Err(Error::Receipt)));
    store.ack(&a, &empty.next_cursor).unwrap();
    let delivery = store.read_events(&a, 1).unwrap();
    assert_eq!(delivery.events.len(), 1);
    assert_eq!(delivery.events[0].message.account, "a");
    let other = store.read_events(&b, 100).unwrap();
    assert_ne!(delivery.events[0].message_id, other.events[0].message_id);
    store.revoke(&a).unwrap();
    assert!(matches!(
        store.ack(&a, &delivery.next_cursor),
        Err(Error::Scope)
    ));
    assert!(matches!(store.read_events(&a, 1), Err(Error::Scope)));
}

#[test]
fn revisions_preserve_old_payload_and_identity() {
    let mut store = Store::open_synthetic(std::path::Path::new(":memory:")).unwrap();
    let mut m = message("a", "1");
    store.ingest("source", "a", "1", &[m.clone()]).unwrap();
    m.text = "updated".into();
    store.ingest("source", "a", "2", &[m]).unwrap();
    let c = store.open_consumer("a").unwrap();
    let result = store.read_events(&c, 100).unwrap();
    assert_eq!(result.events.len(), 2);
    assert_eq!(result.events[0].message_id, result.events[1].message_id);
    assert_eq!(result.events[0].revision, 1);
    assert_eq!(result.events[1].revision, 2);
    assert_eq!(result.events[0].message.text, "中文测试");
}

#[test]
fn future_schema_is_refused() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("future.sqlite");
    let db = rusqlite::Connection::open(&path).unwrap();
    db.pragma_update(
        None,
        "user_version",
        cantilune_message_store::SCHEMA_VERSION + 1,
    )
    .unwrap();
    drop(db);
    assert!(matches!(Store::open_synthetic(&path), Err(Error::Schema)));
}

#[test]
fn journal_write_failure_rolls_back_current_view_and_source_cursor() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("fault.sqlite");
    let mut store = Store::open_synthetic(&path).unwrap();
    store.ingest("source", "a", "old", &[]).unwrap();
    let db = rusqlite::Connection::open(&path).unwrap();
    db.execute_batch("CREATE TRIGGER reject_journal BEFORE INSERT ON journal BEGIN SELECT RAISE(ABORT,'injected'); END;").unwrap();
    assert!(store
        .ingest("source", "a", "new", &[message("a", "1")])
        .is_err());
    assert_eq!(store.checkpoint("source").unwrap().as_deref(), Some("old"));
    let count: i64 = db
        .query_row("SELECT COUNT(*) FROM messages", [], |r| r.get(0))
        .unwrap();
    assert_eq!(count, 0);
    db.execute_batch("DROP TRIGGER reject_journal").unwrap();
    store
        .ingest("source", "a", "new", &[message("a", "1")])
        .unwrap();
    let c = store.open_consumer("a").unwrap();
    assert_eq!(store.read_events(&c, 100).unwrap().events.len(), 1);
}

#[test]
fn source_identity_cannot_switch_accounts() {
    let mut store = Store::open_synthetic(std::path::Path::new(":memory:")).unwrap();
    store.ingest("source", "a", "1", &[]).unwrap();
    assert!(matches!(
        store.ingest("source", "b", "2", &[]),
        Err(Error::Scope)
    ));
    assert_eq!(store.checkpoint("source").unwrap().as_deref(), Some("1"));
}

#[test]
fn framing_rejects_truncation_oversize_and_empty_frames() {
    let mut bytes = Vec::new();
    write_frame(&mut bytes, b"{}", 100).unwrap();
    let mut reader = Cursor::new(&bytes);
    assert_eq!(read_frame(&mut reader, 100).unwrap().unwrap(), b"{}");
    assert!(read_frame(&mut reader, 100).unwrap().is_none());
    for end in 1..bytes.len() {
        assert_eq!(
            read_frame(&mut Cursor::new(&bytes[..end]), 100)
                .unwrap_err()
                .kind(),
            ErrorKind::UnexpectedEof
        );
    }
    assert_eq!(
        read_frame(&mut Cursor::new(u32::MAX.to_be_bytes()), 100)
            .unwrap_err()
            .kind(),
        ErrorKind::InvalidData
    );
    assert!(read_frame(&mut Cursor::new([0; 4]), 100).is_err());
    assert!(write_frame(&mut Vec::new(), b"", 100).is_err());
    assert!(write_frame(&mut Vec::new(), b"abc", 2).is_err());
}
