use cantilune_message_store::{read_frame, rpc, write_frame, Error, Message, Store};
use serde_json::{json, Value};
use std::{collections::HashSet, io::Cursor};

fn request(store: &mut Store, grants: &[&str], method: &str, params: Value) -> Value {
    let mut input = Vec::new();
    write_frame(
        &mut input,
        &serde_json::to_vec(&json!({"jsonrpc":"2.0","id":1,"method":method,"params":params}))
            .unwrap(),
        1048576,
    )
    .unwrap();
    let mut output = Vec::new();
    rpc::serve(
        store,
        HashSet::from(["a".to_owned()]),
        grants.iter().map(|s| (*s).to_owned()).collect(),
        &mut Cursor::new(input),
        &mut output,
        1048576,
    )
    .unwrap();
    serde_json::from_slice(
        &read_frame(&mut Cursor::new(output), 1048576)
            .unwrap()
            .unwrap(),
    )
    .unwrap()
}

#[test]
fn startup_grants_filter_historical_queries_streams_and_forbid_scope_injection() {
    let mut store = Store::open_synthetic(std::path::Path::new(":memory:")).unwrap();
    let messages: Vec<_> = ["hidden", "visible"]
        .iter()
        .map(|c| Message {
            platform: "synthetic".into(),
            account: "a".into(),
            conversation: (*c).into(),
            native_id: (*c).into(),
            sender: "s".into(),
            text: (*c).into(),
            occurred_at: "2026-11-03T00:00:00Z".into(),
        })
        .collect();
    store.ingest("fixture", "a", "1", &messages).unwrap();
    let p =
        json!({"account":"a","method":"get_messages","limit":100,"authorized_conversations":[]});
    let response = request(&mut store, &["visible"], "query", p);
    assert_eq!(response["result"]["items"].as_array().unwrap().len(), 1);
    assert_eq!(response["result"]["items"][0]["conversationId"], "visible");
    let raw = request(
        &mut store,
        &["visible"],
        "get_messages",
        json!({"account":"a","limit":100}),
    );
    assert_eq!(raw["result"]["items"].as_array().unwrap().len(), 1);
    let denied = request(
        &mut store,
        &["visible"],
        "ingest",
        json!({"account":"a","source":"fixture","cursor":"2","messages":[messages[0]]}),
    );
    assert_eq!(denied["error"]["message"], "scope_denied");
    assert_eq!(store.checkpoint("fixture").unwrap().as_deref(), Some("1"));
    let id = store
        .open_scoped_consumer("a", &["visible".into()])
        .unwrap();
    let empty = store.read_events(&id, 1).unwrap();
    assert!(empty.events.is_empty());
    store.ack(&id, &empty.next_cursor).unwrap();
    let delivery = store.read_events(&id, 1).unwrap();
    assert_eq!(delivery.events[0].message.conversation, "visible");
    let params =
        json!({"account":"a","consumer_id":id,"next_cursor":delivery.next_cursor,"limit":100});
    for method in ["read_events", "ack_events"] {
        assert_eq!(
            request(&mut store, &[], method, params.clone())["error"]["message"],
            "scope_denied"
        );
        assert_eq!(
            request(&mut store, &["hidden"], method, params.clone())["error"]["message"],
            "scope_denied"
        );
    }
    assert!(
        request(&mut store, &["visible"], "ack_events", params.clone())
            .get("result")
            .is_some()
    );
    assert!(request(&mut store, &[], "revoke_consumer", params)
        .get("result")
        .is_some());
    assert!(matches!(store.read_events(&id, 1), Err(Error::Scope)));
}

#[test]
fn version_one_consumers_migrate_and_cannot_read_after_scope_reduction() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("synthetic.db");
    let db = rusqlite::Connection::open(&path).unwrap();
    db.execute_batch("CREATE TABLE consumers(id TEXT PRIMARY KEY, account TEXT NOT NULL, epoch TEXT NOT NULL, ack INTEGER NOT NULL DEFAULT 0, enabled INTEGER NOT NULL DEFAULT 1); INSERT INTO consumers(id,account,epoch) VALUES ('old','a','epoch'); PRAGMA user_version=1;").unwrap();
    drop(db);
    let store = Store::open_synthetic(&path).unwrap();
    assert!(store.authorize_consumer("old", "a", &[]).is_ok());
    assert!(matches!(
        store.authorize_consumer("old", "a", &["visible".into()]),
        Err(Error::Scope)
    ));
    let id = store
        .open_scoped_consumer("a", &["z".into(), "a".into(), "z".into()])
        .unwrap();
    assert!(store
        .authorize_consumer(&id, "a", &["a".into(), "z".into()])
        .is_ok());
    drop(store);
    let db = rusqlite::Connection::open(&path).unwrap();
    assert_eq!(
        db.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        cantilune_message_store::SCHEMA_VERSION
    );
}

#[test]
fn committed_source_positions_are_read_only_and_account_scoped() {
    let mut store = Store::open_synthetic(std::path::Path::new(":memory:")).unwrap();
    store.ingest("local-a", "a", "committed-7", &[]).unwrap();
    store.ingest("local-b", "b", "committed-9", &[]).unwrap();
    let allowed = request(
        &mut store,
        &[],
        "source_checkpoints",
        json!({"account":"a"}),
    );
    assert_eq!(allowed["result"]["sources"].as_array().unwrap().len(), 1);
    assert_eq!(allowed["result"]["sources"][0]["checkpoint"], "committed-7");
    let denied = request(
        &mut store,
        &[],
        "source_checkpoints",
        json!({"account":"b"}),
    );
    assert_eq!(denied["error"]["message"], "scope_denied");
}
