use cantilune_message_store::{directory::DirectoryEntry, Message, Store};
use serde_json::json;

#[test]
fn names_are_scoped_mutable_and_independent_of_message_revisions() {
    let home = tempfile::tempdir().unwrap();
    let path = home.path().join("directory.db");
    let mut store = Store::open_synthetic(&path).unwrap();
    store
        .ingest(
            "s",
            "a",
            "1",
            &[Message {
                platform: "qq".into(),
                account: "a".into(),
                conversation: "room".into(),
                native_id: "1".into(),
                sender: "123".into(),
                text: "text".into(),
                occurred_at: "2026-11-03T00:00:00Z".into(),
            }],
        )
        .unwrap();
    let request = json!({"method":"get_messages","order":"desc"});
    assert!(store.query_page("a", &[], &request, 10).unwrap()["items"][0]["senderName"].is_null());
    let participant = DirectoryEntry {
        conversation: "room".into(),
        sender: "123".into(),
        identity: Some("uid".into()),
        nickname: Some("昵称".into()),
        remark: Some("备注".into()),
        member_name: Some("名片".into()),
        ..Default::default()
    };
    let room = DirectoryEntry {
        conversation: "room".into(),
        conversation_name: Some("群名称".into()),
        ..Default::default()
    };
    assert!(store
        .upsert_directory("a", &["other".into()], std::slice::from_ref(&participant))
        .is_err());
    store
        .upsert_directory("a", &[], &[participant.clone(), room])
        .unwrap();
    let first = store.query_page("a", &[], &request, 10).unwrap();
    let item = &first["items"][0];
    let id = item["messageId"].as_str().unwrap();
    assert_eq!(item["senderName"], "备注");
    assert_eq!(item["senderNameSource"], "remark");
    assert_eq!(item["conversationName"], "群名称");
    assert_eq!(
        store.context("a", &[], id, 3).unwrap()["items"][0]["senderLabels"]["groupMemberName"],
        "名片"
    );
    assert!(store.context("b", &[], id, 3).is_err());
    assert_eq!(
        store.conversations("a", &[], 10).unwrap()["items"][0]["conversationName"],
        "群名称"
    );
    let renamed = DirectoryEntry {
        remark: None,
        member_name: Some("新名片".into()),
        ..participant
    };
    store.upsert_directory("a", &[], &[renamed]).unwrap();
    assert_eq!(store.account_totals("a").unwrap(), (1, 1));
    drop(store);
    let store = Store::open_synthetic(&path).unwrap();
    assert_eq!(
        store.query_page("a", &[], &request, 10).unwrap()["items"][0]["senderName"],
        "新名片"
    );
    assert!(store.query_page("b", &[], &request, 10).unwrap()["items"]
        .as_array()
        .unwrap()
        .is_empty());
}
