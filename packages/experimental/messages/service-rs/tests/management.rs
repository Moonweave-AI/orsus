//! Immutable scoped export snapshots and consumer-revoking local deletion.
use cantilune_message_store::{management::Management, Message, Store};
use serde_json::{json, Value};
use std::{
    collections::HashSet,
    sync::{Arc, Mutex},
};
fn message(account: &str, conversation: &str, id: &str) -> Message {
    Message {
        platform: "import".into(),
        account: account.into(),
        conversation: conversation.into(),
        native_id: id.into(),
        sender: "sender".into(),
        text: format!("synthetic {id}"),
        occurred_at: "2026-11-03T00:00:00Z".into(),
    }
}
#[test]
fn exports_an_immutable_scoped_snapshot_under_byte_and_job_limits_and_releases_it() {
    let root = tempfile::tempdir().unwrap();
    let store = Arc::new(Mutex::new(
        Store::open_synthetic(&root.path().join("store.db")).unwrap(),
    ));
    store
        .lock()
        .unwrap()
        .ingest(
            "a",
            "a",
            "1",
            &[
                message("a", "visible", "1"),
                message("a", "visible", "2"),
                message("a", "hidden", "3"),
            ],
        )
        .unwrap();
    store
        .lock()
        .unwrap()
        .ingest("b", "b", "1", &[message("b", "visible", "1")])
        .unwrap();
    let management = Management::new(
        store.clone(),
        HashSet::from(["a".into()]),
        vec!["visible".into()],
    )
    .unwrap();
    assert!(management
        .control(
            "data_export_begin",
            &json!({"account":"b","max_bytes":4096,"max_jobs":1})
        )
        .is_err());
    assert!(management
        .control(
            "data_export_begin",
            &json!({"account":"a","max_bytes":1,"max_jobs":1})
        )
        .is_err());
    let job = management
        .control(
            "data_export_begin",
            &json!({"account":"a","max_bytes":4096,"max_jobs":1}),
        )
        .unwrap();
    assert_eq!(job["records"], 2);
    assert!(management
        .control(
            "data_export_begin",
            &json!({"account":"a","max_bytes":4096,"max_jobs":1})
        )
        .is_err());
    store
        .lock()
        .unwrap()
        .ingest("a", "a", "2", &[message("a", "visible", "4")])
        .unwrap();
    let mut cursor = String::new();
    let mut messages = Vec::new();
    loop {
        let page = management
            .control(
                "data_export_page",
                &json!({"job":job["job"],"after":cursor,"max_bytes":200}),
            )
            .unwrap();
        for row in page["rows"].as_array().unwrap() {
            messages.push(serde_json::from_str::<Value>(row.as_str().unwrap()).unwrap());
        }
        cursor = page["after"].as_str().unwrap().to_owned();
        if page["done"] == true {
            break;
        }
    }
    assert_eq!(messages.len(), 2);
    assert!(messages
        .iter()
        .all(|m| m["account"] == "a" && m["conversation"] == "visible" && m["native_id"] != "4"));
    management
        .control("data_export_close", &json!({"job":job["job"]}))
        .unwrap();
    assert!(management
        .control(
            "data_export_page",
            &json!({"job":job["job"],"after":"","max_bytes":200})
        )
        .is_err());
    assert!(management
        .control(
            "data_export_begin",
            &json!({"account":"a","max_bytes":4096,"max_jobs":1})
        )
        .is_ok());
}
#[test]
fn deletion_preserves_other_accounts_and_conversations_and_invalidates_open_exports() {
    let root = tempfile::tempdir().unwrap();
    let database = root.path().join("store.db");
    drop(Store::open_synthetic(&database).unwrap());
    let previous = rusqlite::Connection::open(&database).unwrap();
    previous
        .execute_batch("DROP TABLE deleted_message_ids; PRAGMA user_version=5;")
        .unwrap();
    drop(previous);
    let store = Arc::new(Mutex::new(Store::open_synthetic(&database).unwrap()));
    store
        .lock()
        .unwrap()
        .ingest(
            "a",
            "a",
            "1",
            &[message("a", "visible", "1"), message("a", "hidden", "2")],
        )
        .unwrap();
    store
        .lock()
        .unwrap()
        .ingest("b", "b", "1", &[message("b", "visible", "1")])
        .unwrap();
    let (message_id, media_id) = {
        use sha2::{Digest, Sha256};
        let mut store = store.lock().unwrap();
        let page = store
            .query_page(
                "a",
                &["visible".into()],
                &json!({"method":"get_messages"}),
                1,
            )
            .unwrap();
        let message_id = page["items"][0]["messageId"].as_str().unwrap().to_owned();
        let result = store
            .media_observe(
                "a",
                &["visible".into()],
                cantilune_message_store::media::MediaDescriptor {
                    source: None,
                    message_id: message_id.clone(),
                    element: "voice".into(),
                    kind: "audio".into(),
                    name: "voice.silk".into(),
                    size: 3,
                    source_hash: None,
                    sha256: Some(format!("{:x}", Sha256::digest(b"abc"))),
                    mime: Some("audio/silk".into()),
                },
                "pending",
            )
            .unwrap();
        let media_id = result["mediaId"].as_str().unwrap().to_owned();
        store.media_append("a", &[], &media_id, 0, "YWJj").unwrap();
        store.media_finish("a", &[], &media_id).unwrap();
        (message_id, media_id)
    };
    let consumer = store.lock().unwrap().open_consumer("a").unwrap();
    let delivery = store.lock().unwrap().read_events(&consumer, 10).unwrap();
    let management = Management::new(
        store.clone(),
        HashSet::from(["a".into()]),
        vec!["visible".into()],
    )
    .unwrap();
    let job = management
        .control(
            "data_export_begin",
            &json!({"account":"a","max_bytes":4096,"max_jobs":1}),
        )
        .unwrap();
    assert!(management.delete("b").is_err());
    assert_eq!(management.delete("a").unwrap()["deleted"], 1);
    assert!(store
        .lock()
        .unwrap()
        .ack(&consumer, &delivery.next_cursor)
        .is_err());

    assert_eq!(store.lock().unwrap().account_totals("a").unwrap(), (1, 1));
    assert_eq!(store.lock().unwrap().account_totals("b").unwrap(), (1, 1));
    assert!(management
        .control(
            "data_export_page",
            &json!({"job":job["job"],"after":"","max_bytes":200})
        )
        .is_err());
    assert!(store
        .lock()
        .unwrap()
        .media_read("a", &[], &media_id, 0)
        .is_err());
    drop(management);
    drop(store);
    let mut store = Store::open_synthetic(&database).unwrap();
    assert_eq!(
        store
            .ingest(
                "a",
                "a",
                "2",
                &[message("a", "visible", "1"), message("a", "visible", "new")]
            )
            .unwrap(),
        [message_id]
    );
    assert_eq!(store.account_totals("a").unwrap(), (2, 2));
    assert!(store.media_read("a", &[], &media_id, 0).is_err());
    let sql = rusqlite::Connection::open(database).unwrap();
    assert_eq!(
        sql.query_row("SELECT count(*) FROM media_chunks", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        0
    );
}

#[test]
fn archive_staging_is_scoped_atomic_cancellable_and_repeatable() {
    let store = Arc::new(Mutex::new(
        Store::open_synthetic(std::path::Path::new(":memory:")).unwrap(),
    ));
    let manager = Management::new(
        store.clone(),
        HashSet::from(["a".into()]),
        vec!["visible".into()],
    )
    .unwrap();
    let start = || {
        manager
            .control(
                "data_import_begin",
                &json!({"account":"a","records":2,"max_bytes":4096,"max_jobs":1}),
            )
            .unwrap()["job"]
            .clone()
    };
    let job = start();
    let lines = serde_json::to_string(&message("a", "visible", "1")).unwrap() + "\n";
    manager
        .control("data_import_append", &json!({"job":job,"lines":lines}))
        .unwrap();
    assert_eq!(
        store
            .lock()
            .unwrap()
            .query_records("a", &[], None, None, 10)
            .unwrap()["items"],
        json!([])
    );
    assert!(manager
        .control("data_import_finish", &json!({"job":job,"account":"a"}))
        .is_err());
    let hidden = serde_json::to_string(&message("a", "hidden", "2")).unwrap();
    assert!(manager
        .control("data_import_append", &json!({"job":job,"lines":hidden}))
        .is_err());
    manager
        .control("data_import_cancel", &json!({"job":job}))
        .unwrap();
    for _ in 0..2 {
        let job = start();
        manager
            .control(
                "data_import_append",
                &json!({"job":job,"lines":lines.clone()+&lines}),
            )
            .unwrap();
        assert!(manager
            .control("data_import_finish", &json!({"job":job,"account":"b"}))
            .is_err());
        manager
            .control("data_import_finish", &json!({"job":job,"account":"a"}))
            .unwrap();
    }
    let audit = store.lock().unwrap().capture_audit("a", &[]).unwrap();
    assert_eq!(audit["messages"], 1);
    assert_eq!(audit["revisions"], 1);
    let job = start();
    manager.delete("a").unwrap();
    assert!(manager
        .control("data_import_append", &json!({"job":job,"lines":lines}))
        .is_err());
}
