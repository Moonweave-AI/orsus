use cantilune_message_store::{read_frame, rpc, write_frame, Store};
use serde_json::{json, Value};
use std::{collections::HashSet, io::Cursor};

fn request(store: &mut Store, method: &str, params: Value) -> Value {
    let mut input = Vec::new();
    write_frame(
        &mut input,
        &serde_json::to_vec(&json!({"jsonrpc":"2.0","id":1,"method":method,"params":params}))
            .unwrap(),
        1_048_576,
    )
    .unwrap();
    let mut output = Vec::new();
    rpc::serve(
        store,
        HashSet::from(["a".into()]),
        Vec::new(),
        &mut Cursor::new(input),
        &mut output,
        1_048_576,
    )
    .unwrap();
    assert!(output.len() <= 1_048_580);
    serde_json::from_slice(
        &read_frame(&mut Cursor::new(output), 1_048_576)
            .unwrap()
            .unwrap(),
    )
    .unwrap()
}

#[test]
fn resumes_every_checkpoint_across_byte_bounded_rpc_pages_without_crossing_accounts() {
    let mut store = Store::open_synthetic(std::path::Path::new(":memory:")).unwrap();
    let cursor = "中文".repeat(1200);
    for index in 0..420 {
        store
            .ingest(
                &format!("qq-local-media-retry-{index:05}"),
                "a",
                &cursor,
                &[],
            )
            .unwrap();
    }
    store
        .ingest("qq-local-events:a", "a", "event-cursor", &[])
        .unwrap();
    store
        .ingest("qq-local-media-retry-other", "b", "private", &[])
        .unwrap();
    assert_eq!(
        request(&mut store, "source_checkpoints", json!({"account":"a"}))["error"]["message"],
        "result_too_large"
    );
    let mut after = Value::Null;
    let mut identifiers = HashSet::new();
    let mut pages = 0;
    loop {
        let response = request(
            &mut store,
            "source_checkpoint_page",
            json!({"account":"a","prefix":"qq-local-media-retry-","after":after,"limit":1000}),
        );
        assert!(response.get("error").is_none());
        let page = &response["result"];
        for row in page["sources"].as_array().unwrap() {
            assert_eq!(row["accountId"], "a");
            assert_eq!(row["checkpoint"], cursor);
            assert!(identifiers.insert(row["sourceId"].as_str().unwrap().to_owned()));
        }
        pages += 1;
        after = page["nextCursor"].clone();
        if after.is_null() {
            break;
        }
    }
    assert!(pages > 1);
    assert_eq!(identifiers.len(), 420);
    assert!(store
        .source_checkpoint_page("a", "qq-local", Some("other"), 10)
        .is_err());
    assert!(store.source_checkpoint_page("a", "", None, 0).is_err());
}

#[test]
fn source_prefixes_treat_percent_and_underscore_as_literal_characters() {
    let mut store = Store::open_synthetic(std::path::Path::new(":memory:")).unwrap();
    store.ingest("a%_1", "a", "yes", &[]).unwrap();
    store.ingest("abc1", "a", "no", &[]).unwrap();
    let page = store.source_checkpoint_page("a", "a%_", None, 1).unwrap();
    assert_eq!(page["sources"].as_array().unwrap().len(), 1);
    assert_eq!(page["sources"][0]["checkpoint"], "yes");
}
