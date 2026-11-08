//! Crash replay, stable observation identity, scope refusal, and explicit unsupported-message quarantine.
use cantilune_message_store::{qq_inbox, Store};
use serde_json::{json, Value};
fn event(seq: i64, peer: i64, text: &str) -> Value {
    json!({"post_type":"message","message_type":"group","self_id":10001,"group_id":peer,"user_id":20001,"message_seq":seq,"message_id":seq + 100,"time":1793700000,"message":[{"type":"text","data":{"text":text}}]})
}
#[test]
fn replays_durable_receipts_after_restart_and_never_duplicates_live_history_overlap() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("synthetic.db");
    let grants = vec!["qq:group:30001".into()];
    let first = event(1, 30001, "synthetic 中文");
    let mut store = Store::open_synthetic(&path).unwrap();
    qq_inbox::stage(&mut store, "10001", &grants, &first, 4096).unwrap();
    assert_eq!(store.account_totals("10001").unwrap(), (0, 0));
    drop(store);
    let mut store = Store::open_synthetic(&path).unwrap();
    qq_inbox::replay(&mut store, "10001", &grants).unwrap();
    qq_inbox::stage(&mut store, "10001", &grants, &first, 4096).unwrap();
    qq_inbox::replay(&mut store, "10001", &grants).unwrap();
    let mut history = first.clone();
    history["raw"] = json!({"provider_metadata":"different envelope"});
    qq_inbox::stage(&mut store, "10001", &grants, &history, 4096).unwrap();
    qq_inbox::replay(&mut store, "10001", &grants).unwrap();
    assert_eq!(store.account_totals("10001").unwrap(), (1, 1));
    assert_eq!(
        store
            .query_records("10001", &grants, None, None, 10)
            .unwrap()["items"][0]["content"],
        "synthetic 中文"
    );
    qq_inbox::stage(
        &mut store,
        "10001",
        &grants,
        &event(2, 30001, "new synthetic"),
        4096,
    )
    .unwrap();
    qq_inbox::replay(&mut store, "10001", &grants).unwrap();
    assert_eq!(
        store.capture_audit("10001", &grants).unwrap()["duplicate_versions"],
        0
    );
    assert_eq!(store.account_totals("10001").unwrap(), (2, 2));
}
#[test]
fn refuses_ungranted_data_before_persistence_and_quarantines_media_without_fabricating_text() {
    let root = tempfile::tempdir().unwrap();
    let mut store = Store::open_synthetic(&root.path().join("synthetic.db")).unwrap();
    let grants = vec!["qq:group:30001".into()];
    assert!(qq_inbox::stage(
        &mut store,
        "10001",
        &grants,
        &event(1, 30002, "hidden"),
        4096
    )
    .is_err());
    assert!(qq_inbox::stage(
        &mut store,
        "10002",
        &[],
        &event(1, 30001, "wrong account"),
        4096
    )
    .is_err());
    let mut media = event(1, 30001, "unavailable");
    media["message"] = json!([{"type":"image","data":{"file":"synthetic"}}]);
    qq_inbox::stage(&mut store, "10001", &grants, &media, 4096).unwrap();
    qq_inbox::replay(&mut store, "10001", &grants).unwrap();
    assert_eq!(
        qq_inbox::status(&store, "10001", &grants).unwrap(),
        json!({"queued":0,"applied":0,"quarantined":1})
    );
    assert_eq!(
        qq_inbox::status(&store, "10002", &[]).unwrap(),
        json!({"queued":0,"applied":0,"quarantined":0})
    );
    assert_eq!(store.account_totals("10001").unwrap(), (0, 0));
}
