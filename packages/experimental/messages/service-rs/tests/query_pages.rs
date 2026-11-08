use cantilune_message_store::{Message, Store};
use serde_json::json;
use std::collections::HashSet;

#[test]
fn newest_large_group_pages_preserve_ties_scope_and_time_bounds() {
    let mut store = Store::open_synthetic(std::path::Path::new(":memory:")).unwrap();
    let messages: Vec<_> = (0..44601)
        .map(|n| Message {
            platform: "qq".into(),
            account: "a".into(),
            conversation: "large".into(),
            native_id: n.to_string(),
            sender: "s".into(),
            text: format!("row {n}"),
            occurred_at: format!(
                "2026-11-03T{:02}:{:02}:{:02}Z",
                n / 3600,
                (n / 60) % 60,
                n % 60
            ),
        })
        .collect();
    store.ingest("s", "a", "1", &messages).unwrap();
    let mut request = json!({"method":"get_messages","order":"desc","conversationId":"large"});
    let first = store.query_page("a", &[], &request, 3).unwrap();
    assert_eq!(first["items"][0]["nativeId"], "44600");
    assert_eq!(first["items"][2]["nativeId"], "44598");
    let cursor = first["nextCursor"].clone();
    request["cursor"] = cursor.clone();
    let second = store.query_page("a", &[], &request, 3).unwrap();
    assert_eq!(second["items"][0]["nativeId"], "44597");
    assert!(store.query_page("b", &[], &request, 3).is_err());
    let mut changed = request.clone();
    changed["order"] = json!("asc");
    assert!(store.query_page("a", &[], &changed, 3).is_err());
    changed = request.clone();
    changed["conversationId"] = json!("other");
    assert!(store.query_page("a", &[], &changed, 3).is_err());
    assert!(store
        .query_page("a", &["other".into()], &request, 3)
        .is_err());
    let bounded=store.query_page("a",&[],&json!({"method":"get_messages","order":"desc","after":"2026-11-03T12:23:18Z","before":"2026-11-03T12:23:20Z"}),10).unwrap();
    assert_eq!(bounded["items"].as_array().unwrap().len(), 3);
    assert_eq!(bounded["hasMore"], false);
    assert!(store
        .query_page("a", &[], &json!({"order":"invalid"}), 10)
        .is_err());
    assert!(store
        .query_page("a", &[], &json!({"after":"invalid"}), 10)
        .is_err());
    let mut ties = messages[..1005].to_vec();
    for m in &mut ties {
        m.conversation = "ties".into();
        m.occurred_at = "2026-11-03T00:00:00Z".into();
    }
    store.ingest("ties", "a", "1", &ties).unwrap();
    let mut ids = HashSet::new();
    let mut page = json!({"method":"get_messages","order":"desc","conversationId":"ties"});
    loop {
        let response = store.query_page("a", &[], &page, 1000).unwrap();
        for m in response["items"].as_array().unwrap() {
            assert!(ids.insert(m["messageId"].as_str().unwrap().to_owned()));
        }
        if response["hasMore"] == false {
            break;
        }
        page["cursor"] = response["nextCursor"].clone();
    }
    assert_eq!(ids.len(), 1005);
}

#[test]
fn byte_limited_pages_return_a_continuation_instead_of_overflowing_ipc() {
    let mut store = Store::open_synthetic(std::path::Path::new(":memory:")).unwrap();
    let messages: Vec<_> = (0..40)
        .map(|n| Message {
            platform: "wechat".into(),
            account: "a".into(),
            conversation: "c".into(),
            native_id: n.to_string(),
            sender: "s".into(),
            text: "x".repeat(65536),
            occurred_at: "2026-11-03T00:00:00Z".into(),
        })
        .collect();
    store.ingest("s", "a", "1", &messages).unwrap();
    let page = store
        .query_page("a", &[], &json!({"order":"desc"}), 1000)
        .unwrap();
    assert_eq!(page["hasMore"], true);
    assert!(page["nextCursor"].is_string());
    assert!(serde_json::to_vec(&page).unwrap().len() < 1048576);
}
