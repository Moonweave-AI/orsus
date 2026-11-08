use cantilune_message_store::{Error, Message, Store};

#[test]
fn queries_and_context_keep_account_and_conversation_grants() {
    let mut store = Store::open_synthetic(std::path::Path::new(":memory:")).unwrap();
    let make = |account: &str, conversation: &str, id: &str| Message {
        platform: "import".into(),
        account: account.into(),
        conversation: conversation.into(),
        native_id: id.into(),
        sender: "sender".into(),
        text: "中文🙂text".into(),
        occurred_at: format!("2026-11-03T00:00:{id}Z"),
    };
    store
        .ingest(
            "a",
            "a",
            "1",
            &[
                make("a", "visible", "01"),
                make("a", "visible", "02"),
                make("a", "hidden", "03"),
            ],
        )
        .unwrap();
    store
        .ingest("b", "b", "1", &[make("b", "visible", "01")])
        .unwrap();
    let grants = vec!["visible".to_owned()];
    let records = store
        .query_records("a", &grants, None, Some("中文"), 10)
        .unwrap();
    assert_eq!(records["items"].as_array().unwrap().len(), 2);
    let id = records["items"][0]["messageId"].as_str().unwrap();
    let context = store.context("a", &grants, id, 10).unwrap();
    assert_eq!(context["items"].as_array().unwrap().len(), 2);
    assert!(matches!(
        store.context("b", &grants, id, 10),
        Err(Error::Scope)
    ));
    assert!(matches!(
        store.context("a", &["hidden".into()], id, 10),
        Err(Error::Scope)
    ));
    let conversations = store.conversations("a", &grants, 10).unwrap();
    assert_eq!(conversations["items"][0]["conversationId"], "visible");
    assert_eq!(conversations["items"][0]["messageCount"], 2);
    assert_eq!(
        store.source_status("a").unwrap()["sources"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    assert!(store.query_records("a", &grants, None, None, 0).is_err());
    assert!(store.conversations("a", &grants, 1001).is_err());
    assert!(store.context("a", &grants, id, 0).is_err());
}
