#![cfg(feature = "native-test-fixtures")]
use orsus_message_store::{
    capture::{CaptureManager, SourceSpec},
    wechat::ScanConfig,
    Message, Store,
};
use serde_json::json;
use sha2::{Digest, Sha256};
use std::{
    collections::HashSet,
    path::Path,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

fn spec(root: &Path) -> SourceSpec {
    let reader = std::path::PathBuf::from(env!("CARGO_BIN_EXE_capture-fixture"));
    SourceSpec {
        id: "test-source".into(),
        scan: ScanConfig {
            progress: Default::default(),
            contacts_version: None,
            unchanged: vec![],
            media: None,
            root: root.to_owned(),
            account: "a".into(),
            conversations: vec![],
            max_text_bytes: 4096,
            batch_rows: 10,
            batch_bytes: 16384,
        },
        reader_sha256: format!("{:x}", Sha256::digest(std::fs::read(&reader).unwrap())),
        reader,
        interval_ms: 30,
        watch_interval_ms: None,
        timeout_ms: 1000,
        check_interval_ms: 10,
    }
}
fn records(root: &Path, count: u32) {
    let messages: Vec<_> = (0..count)
        .map(|id| Message {
            platform: "wechat".into(),
            account: "a".into(),
            conversation: "visible".into(),
            native_id: id.to_string(),
            sender: "s".into(),
            text: format!("synthetic {id}"),
            occurred_at: "2026-11-03T00:00:00Z".into(),
        })
        .collect();
    let staged = root.join("staged.json");
    std::fs::write(&staged, serde_json::to_vec(&messages).unwrap()).unwrap();
    std::fs::rename(staged, root.join("messages.json")).unwrap();
}
fn wait_for(mut condition: impl FnMut() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(10);
    while !condition() {
        assert!(Instant::now() < deadline, "capture condition not reached");
        std::thread::sleep(Duration::from_millis(10));
    }
}
fn manager(store: &Arc<Mutex<Store>>) -> CaptureManager {
    CaptureManager::new(store.clone(), HashSet::from(["a".into()]), vec![]).unwrap()
}

fn fixture_shard(path: &Path, key: u8, salt: u8) -> rusqlite::Connection {
    let db = rusqlite::Connection::open(path).unwrap();
    let raw = format!(
        "x'{}{}'",
        format!("{key:02x}").repeat(32),
        format!("{salt:02x}").repeat(16)
    );
    db.pragma_update(None, "key", raw).unwrap();
    db.pragma_update(None, "cipher_compatibility", 4).unwrap();
    db
}

fn fixture_article(db: &rusqlite::Connection, table: &str, id: i64, received_at: i64) {
    let xml = format!("<msg><appmsg><mmreader><category><item><title>Article {id}</title><digest>Fixture excerpt</digest><url><![CDATA[http://mp.weixin.qq.com/s/fixture_{id}?scene=1]]></url></item></category></mmreader></appmsg></msg>");
    let compressed = zstd::encode_all(xml.as_bytes(), 1).unwrap();
    db.execute(
        &format!("INSERT INTO {table} VALUES (?1,?2,?3,?4)"),
        rusqlite::params![id, (123_i64 << 32) | 49, received_at, compressed],
    )
    .unwrap();
}

fn framed_request(
    method: &str,
    params: serde_json::Value,
    serve: impl FnOnce(&mut &[u8], &mut Vec<u8>),
) -> serde_json::Value {
    let request = json!({"jsonrpc":"2.0","id":1,"method":method,"params":params});
    let mut input = Vec::new();
    let mut output = Vec::new();
    orsus_message_store::write_frame(&mut input, &serde_json::to_vec(&request).unwrap(), 1048576)
        .unwrap();
    serve(&mut input.as_slice(), &mut output);
    let reply = orsus_message_store::read_frame(&mut output.as_slice(), 1048576)
        .unwrap()
        .unwrap();
    serde_json::from_slice(&reply).unwrap()
}

#[test]
fn encrypted_wechat_shards_reach_native_rpc_and_resume_without_replaying_articles() {
    use orsus_message_store::{
        management::Management,
        qq::Manager,
        rpc::{self, NativeOwners},
        SCHEMA_VERSION,
    };
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().join("a/db_storage");
    let message = root.join("message");
    std::fs::create_dir_all(&message).unwrap();
    std::fs::write(root.join("behavior"), "encrypted-wechat").unwrap();
    let chat_path = message.join("message_0.db");
    let chat = fixture_shard(&chat_path, 31, 1);
    chat.execute_batch("CREATE TABLE Msg_fixture(local_id INTEGER PRIMARY KEY,server_id INTEGER,real_sender_id INTEGER,message_content TEXT,create_time INTEGER,local_type INTEGER); INSERT INTO Msg_fixture VALUES(1,21,2,'Encrypted chat fixture',1700000000,1)").unwrap();
    drop(chat);
    let biz_path = message.join("biz_message_0.db");
    let target = format!("Msg_{:x}", md5::compute("gh_target"));
    let other = format!("Msg_{:x}", md5::compute("gh_other"));
    let biz = fixture_shard(&biz_path, 32, 2);
    biz.execute_batch(&format!("CREATE TABLE Name2Id(user_name TEXT); INSERT INTO Name2Id VALUES ('gh_target'),('gh_other');
        CREATE TABLE {target}(local_id INTEGER PRIMARY KEY,local_type INTEGER,create_time INTEGER,message_content BLOB);
        CREATE TABLE {other}(local_id INTEGER PRIMARY KEY,local_type INTEGER,create_time INTEGER,message_content BLOB)")).unwrap();
    fixture_article(&biz, &target, 1, 1_700_000_100);
    fixture_article(&biz, &target, 2, 1_700_000_100);
    for id in 3..=305 {
        fixture_article(&biz, &other, id, 1_700_000_200);
    }
    drop(biz);
    let inaccessible = message.join("biz_message_1.db");
    let missing_key = fixture_shard(&inaccessible, 33, 3);
    missing_key
        .execute_batch("CREATE TABLE Name2Id(user_name TEXT)")
        .unwrap();
    drop(missing_key);

    let home = temp.path().join("journal");
    std::fs::create_dir(&home).unwrap();
    let destination = home.join("messages.sqlcipher");
    let open = || {
        Arc::new(Mutex::new(
            Store::open_encrypted(&destination, &[42; 32], Store::lease(&home).unwrap()).unwrap(),
        ))
    };
    let mut source = spec(&root);
    source.scan.batch_rows = 305;
    source.interval_ms = 60_000;
    source.timeout_ms = 5_000;
    let scoped = |store: &Arc<Mutex<Store>>| {
        let accounts = HashSet::from(["a".into()]);
        let provider = Manager::new(home.clone(), accounts.clone(), store.clone(), vec![]);
        let management = Management::new(store.clone(), accounts.clone(), vec![]).unwrap();
        (provider, management, accounts)
    };
    let query = |store: &Arc<Mutex<Store>>,
                 capture: &CaptureManager,
                 provider: &Manager,
                 management: &Management,
                 accounts: &HashSet<String>,
                 method: &str,
                 params: serde_json::Value| {
        framed_request(method, params, |input, output| {
            rpc::serve_shared(
                NativeOwners {
                    store: store.clone(),
                    capture,
                    provider,
                    management,
                    accounts: accounts.clone(),
                    grants: vec![],
                },
                input,
                output,
                1048576,
            )
            .unwrap()
        })
    };
    let scope = json!({"method":"get_wechat_article_scope","account":"a","sourceId":source.id});
    let selected = json!({"method":"get_wechat_articles","account":"a","sourceId":source.id,"limit":1,"publisher":"gh_target"});
    let start = |capture: &CaptureManager| {
        capture
            .control("capture_start", &json!({"source_id":source.id}))
            .unwrap()
    };
    let wait_for_chat = |capture: &CaptureManager| {
        wait_for(|| {
            capture.control("capture_list", &json!({})).unwrap()["sources"][0]["status"]["state"]
                == "waiting"
        })
    };

    {
        let store = open();
        let capture = manager(&store);
        let (provider, management, accounts) = scoped(&store);
        let rpc = |method, params| {
            query(
                &store,
                &capture,
                &provider,
                &management,
                &accounts,
                method,
                params,
            )
        };
        capture
            .control("capture_configure", &json!({"source":source}))
            .unwrap();
        let handshake = rpc("handshake", json!({"protocol_version":1}));
        assert_eq!(handshake["result"]["wechat_articles"], 1);
        assert_eq!(handshake["result"]["wechat_article_publisher"], 1);
        start(&capture);
        wait_for_chat(&capture);
        assert_eq!(rpc("query", scope.clone())["result"]["available"], false);
        assert_eq!(store.lock().unwrap().account_totals("a").unwrap(), (1, 1));
        std::fs::remove_file(&inaccessible).unwrap();
        capture
            .control("capture_sync", &json!({"source_id":source.id}))
            .unwrap();
        wait_for(|| rpc("query", scope.clone())["result"]["available"] == true);
        let received = rpc(
            "query",
            json!({"method":"get_wechat_articles","account":"a","sourceId":source.id,"limit":100}),
        );
        assert_eq!(received["result"]["items"].as_array().unwrap().len(), 100);
        assert!(received["result"]["items"]
            .as_array()
            .unwrap()
            .iter()
            .all(|row| row["article"]["publisher"] == "gh_other"));
        let first = rpc("query", selected.clone());
        let cursor = first["result"]["nextCursor"].as_str().unwrap();
        let mut continued = selected.clone();
        continued["cursor"] = json!(cursor);
        let second = rpc("query", continued.clone());
        assert_ne!(
            first["result"]["items"][0]["id"],
            second["result"]["items"][0]["id"]
        );
        assert_eq!(
            second["result"]["items"][0]["article"]["publisher"],
            "gh_target"
        );
        assert!(second["result"]["nextCursor"].is_null());
        let url = second["result"]["items"][0]["article"]["url"]
            .as_str()
            .unwrap();
        assert!(url.starts_with("https://mp.weixin.qq.com/s/fixture_"));
        assert!(!url.contains('?'));
        continued["publisher"] = json!("gh_other");
        assert_eq!(
            rpc("query", continued.clone())["error"]["message"],
            "scope_denied"
        );
        continued["publisher"] = json!("https://example.test");
        assert_eq!(
            rpc("query", continued)["error"]["message"],
            "invalid_record"
        );
        let denied = framed_request("query", selected.clone(), |input, output| {
            rpc::serve(
                &mut store.lock().unwrap(),
                accounts.clone(),
                vec![other.clone()],
                input,
                output,
                1048576,
            )
            .unwrap()
        });
        assert_eq!(denied["error"]["message"], "scope_denied");
    }

    let biz = fixture_shard(&biz_path, 32, 2);
    biz.execute(&format!("DELETE FROM {target} WHERE local_id=1"), [])
        .unwrap();
    biz.execute(&format!("UPDATE {target} SET message_content=?1 WHERE local_id=2"),
        ["<msg><mmreader><category><item><title>Unexpected replay</title><url>https://mp.weixin.qq.com/s/fixture_2</url></item></category></mmreader></msg>"]).unwrap();
    fixture_article(&biz, &target, 306, 1_700_000_300);
    drop(biz);
    let source_bytes = std::fs::read(&biz_path).unwrap();
    let store = open();
    let capture = manager(&store);
    let (provider, management, accounts) = scoped(&store);
    let rpc = |method, params| {
        query(
            &store,
            &capture,
            &provider,
            &management,
            &accounts,
            method,
            params,
        )
    };
    wait_for(|| rpc("query", scope.clone())["result"]["available"] == true);
    let mut selected = selected;
    selected["limit"] = json!(10);
    let page = rpc("query", selected);
    let titles: Vec<_> = page["result"]["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|row| row["article"]["title"].as_str().unwrap())
        .collect();
    assert_eq!(titles[0], "Article 306");
    assert_eq!(titles.len(), 3);
    assert!(titles.contains(&"Article 1"));
    assert!(titles.contains(&"Article 2"));
    assert_eq!(std::fs::read(&biz_path).unwrap(), source_bytes);
    assert_eq!(store.lock().unwrap().account_totals("a").unwrap(), (1, 1));
    let main = rusqlite::Connection::open(&destination).unwrap();
    main.pragma_update(None, "key", format!("x'{}'", "2a".repeat(32)))
        .unwrap();
    assert_eq!(
        main.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        SCHEMA_VERSION
    );
}

#[test]
fn article_timeout_preserves_chat_completion_and_old_readers_leave_articles_unavailable() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().join("a/db_storage");
    std::fs::create_dir_all(&root).unwrap();
    records(&root, 1);
    let store = Arc::new(Mutex::new(
        Store::open_synthetic(&temp.path().join("destination.db")).unwrap(),
    ));
    let mut source = spec(&root);
    source.interval_ms = 60_000;
    let capture = manager(&store);
    capture
        .control("capture_configure", &json!({"source":source}))
        .unwrap();
    let query = |method: &str, account: &str| {
        let request = json!({"jsonrpc":"2.0","id":1,"method":"query","params":{"method":method,"account":account,"sourceId":source.id,"limit":10}});
        let mut bytes = Vec::new();
        let mut reply = Vec::new();
        orsus_message_store::write_frame(
            &mut bytes,
            &serde_json::to_vec(&request).unwrap(),
            1048576,
        )
        .unwrap();
        orsus_message_store::rpc::serve(
            &mut store.lock().unwrap(),
            HashSet::from(["a".into()]),
            vec![],
            &mut bytes.as_slice(),
            &mut reply,
            1048576,
        )
        .unwrap();
        let body = orsus_message_store::read_frame(&mut reply.as_slice(), 1048576)
            .unwrap()
            .unwrap();
        serde_json::from_slice::<serde_json::Value>(&body).unwrap()
    };
    let start_and_wait = || {
        capture
            .control("capture_start", &json!({"source_id":source.id}))
            .unwrap();
        wait_for(|| {
            capture.control("capture_list", &json!({})).unwrap()["sources"][0]["status"]["state"]
                == "waiting"
        });
    };
    let pause = || {
        capture
            .control("capture_pause", &json!({"source_id":source.id}))
            .unwrap();
    };
    start_and_wait();
    assert_eq!(
        query("get_wechat_article_scope", "a")["result"]["available"],
        false
    );
    pause();
    std::fs::write(root.join("behavior"), "articles-timeout").unwrap();
    start_and_wait();
    assert_eq!(store.lock().unwrap().account_totals("a").unwrap(), (1, 1));
    assert_eq!(
        capture.control("capture_list", &json!({})).unwrap()["sources"][0]["status"]
            ["observations"],
        1
    );
    assert_eq!(
        query("get_wechat_article_scope", "a")["result"]["available"],
        false
    );
    pause();
    std::fs::write(root.join("behavior"), "articles").unwrap();
    std::fs::write(root.join("articles.json"), serde_json::to_vec(&json!({
        "kind":"articles","articles":[{"publisher":"gh_fixture","publisherName":"Publisher","title":"Update",
          "url":"https://mp.weixin.qq.com/s/article_1","digest":null,"receivedAt":1700000000,"publishedAt":null}]
    })).unwrap()).unwrap();
    start_and_wait();
    let scope = query("get_wechat_article_scope", "a");
    assert_eq!(scope["result"]["available"], true);
    assert_eq!(scope["result"]["sourceKey"].as_str().unwrap().len(), 64);
    assert_eq!(
        query("get_wechat_articles", "a")["result"]["items"][0]["article"]["title"],
        "Update"
    );
    assert!(query("get_wechat_articles", "different")["error"].is_object());
    assert_eq!(store.lock().unwrap().account_totals("a").unwrap(), (1, 1));
    pause();
    assert_eq!(
        query("get_wechat_article_scope", "a")["result"]["available"],
        false
    );
}

#[test]
fn continuously_ingests_new_records_restores_enabled_intent_and_never_duplicates_replays() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().join("a/db_storage");
    std::fs::create_dir_all(&root).unwrap();
    let path = temp.path().join("destination.db");
    let store = Arc::new(Mutex::new(Store::open_synthetic(&path).unwrap()));
    records(&root, 2);
    let source = spec(&root);
    let capture = manager(&store);
    capture
        .control("capture_configure", &json!({"source":source}))
        .unwrap();
    capture
        .control("capture_start", &json!({"source_id":source.id}))
        .unwrap();
    wait_for(|| store.lock().unwrap().account_totals("a").unwrap() == (2, 2));
    records(&root, 3);
    wait_for(|| store.lock().unwrap().account_totals("a").unwrap() == (3, 3));
    drop(capture);
    drop(store);
    let store = Arc::new(Mutex::new(Store::open_synthetic(&path).unwrap()));
    let capture = manager(&store);
    wait_for(|| {
        capture.control("capture_list", &json!({})).unwrap()["sources"][0]["status"]["state"]
            == "waiting"
    });
    assert_eq!(store.lock().unwrap().account_totals("a").unwrap(), (3, 3));
    capture
        .control("capture_pause", &json!({"source_id":source.id}))
        .unwrap();
    records(&root, 4);
    assert_eq!(store.lock().unwrap().account_totals("a").unwrap(), (3, 3));
    capture
        .control("capture_sync", &json!({"source_id":source.id}))
        .unwrap();
    wait_for(|| store.lock().unwrap().account_totals("a").unwrap() == (4, 4));
    wait_for(|| {
        capture.control("capture_list", &json!({})).unwrap()["sources"][0]["status"]["state"]
            == "paused"
    });
    drop(capture);
}

#[test]
fn publishes_a_late_file_from_an_authorized_external_root_without_revising_the_message() {
    let temp = tempfile::tempdir().unwrap();
    let account = temp.path().join("a");
    let root = account.join("db_storage");
    let download = temp.path().join("downloads");
    std::fs::create_dir(&download).unwrap();
    std::fs::create_dir_all(&root).unwrap();
    std::fs::write(root.join("behavior"), "media").unwrap();
    records(&root, 0);
    let mut source = spec(&root);
    source.scan.media = Some(orsus_message_store::wechat_attachments::MediaLimits {
        max_bytes: 1024,
        max_pixels: 1024,
        file_roots: vec![download.clone()],
    });
    let message = Message {
        platform: "wechat".into(),
        account: "a".into(),
        conversation: "visible".into(),
        native_id: "late-image".into(),
        sender: "s".into(),
        text: String::new(),
        occurred_at: "2026-11-03T00:00:00Z".into(),
    };
    let bytes = [255, 216, 255, 1];
    let path = download.join("original.jpg");
    let descriptor = orsus_message_store::media::MediaDescriptor {
        source: None,
        message_id: format!(
            "{:x}",
            Sha256::digest(br#"["wechat","a","visible","late-image"]"#)
        ),
        element: "file".into(),
        kind: "file".into(),
        name: "original.jpg".into(),
        size: 0,
        source_hash: Some(format!("{:x}", md5::compute(bytes))),
        sha256: None,
        mime: None,
    };
    let publish = |descriptor, state| {
        let staged = root.join("media.staged");
        let frame = orsus_message_store::wechat::ScanFrame::Media {
            message: Box::new(message.clone()),
            descriptor: Box::new(descriptor),
            state,
            audio: None,
        };
        std::fs::write(&staged, serde_json::to_vec(&frame).unwrap()).unwrap();
        std::fs::rename(staged, root.join("media.json")).unwrap();
    };
    publish(descriptor.clone(), "not_downloaded".into());
    let database = temp.path().join("destination.db");
    let store = Arc::new(Mutex::new(Store::open_synthetic(&database).unwrap()));
    let capture = manager(&store);
    capture
        .control("capture_configure", &json!({"source":source}))
        .unwrap();
    capture
        .control("capture_start", &json!({"source_id":source.id}))
        .unwrap();
    let page = || {
        store
            .lock()
            .unwrap()
            .query_page("a", &[], &json!({"method":"get_messages"}), 1)
            .unwrap()
    };
    wait_for(|| page()["items"][0]["attachments"][0]["state"] == "not_downloaded");
    let id = page()["items"][0]["attachments"][0]["mediaId"]
        .as_str()
        .unwrap()
        .to_owned();
    std::fs::write(&path, bytes).unwrap();
    publish(
        orsus_message_store::media::MediaDescriptor {
            source: Some(orsus_message_store::media::MediaSource {
                path,
                root: download,
                encoding: "plain".into(),
                max_bytes: 1024,
                max_pixels: None,
            }),
            size: bytes.len() as u64,
            sha256: Some(format!("{:x}", Sha256::digest(bytes))),
            mime: Some("image/jpeg".into()),
            ..descriptor
        },
        "pending".into(),
    );
    wait_for(|| page()["items"][0]["attachments"][0]["state"] == "available");
    assert_eq!(page()["items"][0]["attachments"][0]["mediaId"], id);
    drop(capture);
    drop(store);
    let store = Store::open_synthetic(&database).unwrap();
    assert_eq!(store.account_totals("a").unwrap(), (1, 1));
    let read = store.media_read("a", &[], &id, 0).unwrap();
    assert_eq!(read["state"], "available");
    assert_eq!(read["data"], "/9j/AQ==");
}

#[test]
fn seals_voice_bytes_from_the_reader_and_keeps_them_after_restart() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().join("a/db_storage");
    std::fs::create_dir_all(&root).unwrap();
    std::fs::write(root.join("behavior"), "media").unwrap();
    records(&root, 0);
    let mut source = spec(&root);
    source.scan.media = Some(orsus_message_store::wechat_attachments::MediaLimits {
        max_bytes: 1024,
        max_pixels: 1024,
        file_roots: Vec::new(),
    });
    let message = Message {
        platform: "wechat".into(),
        account: "a".into(),
        conversation: "visible".into(),
        native_id: "voice".into(),
        sender: "s".into(),
        text: String::new(),
        occurred_at: "2026-11-03T00:00:00Z".into(),
    };
    let bytes = b"\x02#!SILK_V3";
    let descriptor = orsus_message_store::media::MediaDescriptor {
        source: None,
        message_id: format!(
            "{:x}",
            Sha256::digest(br#"["wechat","a","visible","voice"]"#)
        ),
        element: "voice".into(),
        kind: "audio".into(),
        name: "voice.silk".into(),
        size: bytes.len() as u64,
        source_hash: None,
        sha256: Some(format!("{:x}", Sha256::digest(bytes))),
        mime: Some("audio/silk".into()),
    };
    let frame = orsus_message_store::wechat::ScanFrame::Media {
        message: Box::new(message),
        descriptor: Box::new(descriptor),
        state: "pending".into(),
        audio: Some("AiMhU0lMS19WMw==".into()),
    };
    std::fs::write(root.join("media.json"), serde_json::to_vec(&frame).unwrap()).unwrap();
    let database = temp.path().join("destination.db");
    let store = Arc::new(Mutex::new(Store::open_synthetic(&database).unwrap()));
    let capture = manager(&store);
    capture
        .control("capture_configure", &json!({"source":source}))
        .unwrap();
    let status = capture.account_status("a").unwrap();
    assert_eq!(
        status["sources"][0]["coverage"],
        "text-and-cached-media-incremental"
    );
    assert_eq!(
        status["sources"][0]["attachmentCoverage"]["kinds"],
        json!(["image", "file", "video", "audio"])
    );
    assert_eq!(
        status["sources"][0]["attachmentCoverage"]["absenceMeans"],
        "not_observed"
    );
    capture
        .control("capture_start", &json!({"source_id":source.id}))
        .unwrap();
    let page = || {
        store
            .lock()
            .unwrap()
            .query_page("a", &[], &json!({"method":"get_messages"}), 1)
            .unwrap()
    };
    wait_for(|| page()["items"][0]["attachments"][0]["state"] == "available");
    let id = page()["items"][0]["attachments"][0]["mediaId"]
        .as_str()
        .unwrap()
        .to_owned();
    drop(capture);
    drop(store);
    let store = Store::open_synthetic(&database).unwrap();
    let read = store.media_read("a", &[], &id, 0).unwrap();
    assert_eq!(read["data"], "AiMhU0lMS19WMw==");
    assert_eq!(read["mime"], "audio/silk");
    assert_eq!(store.account_totals("a").unwrap(), (1, 1));
}

#[test]
fn contains_hash_protocol_scope_and_hanging_worker_failures_and_awaits_pause() {
    for mode in ["hash", "malformed", "hang", "scope"] {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("a/db_storage");
        std::fs::create_dir_all(&root).unwrap();
        records(&root, 1);
        if mode == "scope" {
            let p = root.join("messages.json");
            let mut values: Vec<Message> =
                serde_json::from_slice(&std::fs::read(&p).unwrap()).unwrap();
            values[0].account = "other".into();
            std::fs::write(p, serde_json::to_vec(&values).unwrap()).unwrap();
        }
        std::fs::write(root.join("behavior"), mode).unwrap();
        let store = Arc::new(Mutex::new(
            Store::open_synthetic(Path::new(":memory:")).unwrap(),
        ));
        let capture = manager(&store);
        let mut source = spec(&root);
        if mode == "hash" {
            source.reader_sha256 = "0".repeat(64);
        }
        capture
            .control("capture_configure", &json!({"source":source}))
            .unwrap();
        capture
            .control("capture_sync", &json!({"source_id":source.id}))
            .unwrap();
        wait_for(|| {
            capture.control("capture_list", &json!({})).unwrap()["sources"][0]["status"]["state"]
                == "error"
        });
        capture
            .control("capture_pause", &json!({"source_id":source.id}))
            .unwrap();
        assert_eq!(store.lock().unwrap().account_totals("a").unwrap(), (0, 0));
    }
}

#[test]
fn restores_an_interrupted_one_shot_job_only_after_host_configuration_and_persists_cancellation() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().join("a/db_storage");
    std::fs::create_dir_all(&root).unwrap();
    records(&root, 3);
    std::fs::write(root.join("behavior"), "hang").unwrap();
    let store = Arc::new(Mutex::new(
        Store::open_synthetic(&temp.path().join("target.db")).unwrap(),
    ));
    let source = spec(&root);
    let capture = manager(&store);
    capture
        .control("capture_configure", &json!({"source":source}))
        .unwrap();
    capture
        .control("capture_sync", &json!({"source_id":source.id}))
        .unwrap();
    wait_for(|| {
        capture.control("capture_list", &json!({})).unwrap()["sources"][0]["status"]["state"]
            == "scanning"
    });
    assert!(!capture.account_paused("a").unwrap());
    drop(capture);
    std::fs::remove_file(root.join("behavior")).unwrap();
    let capture =
        CaptureManager::new_suspended(store.clone(), HashSet::from(["a".into()]), vec![]).unwrap();
    assert_eq!(store.lock().unwrap().account_totals("a").unwrap(), (0, 0));
    assert!(!capture.account_paused("a").unwrap());
    capture
        .control(
            "capture_apply",
            &json!({"sources":[{"source":source,"enabled":false}]}),
        )
        .unwrap();
    wait_for(|| store.lock().unwrap().account_totals("a").unwrap() == (3, 3));
    wait_for(|| {
        capture.control("capture_list", &json!({})).unwrap()["sources"][0]["status"]["sync_pending"]
            == false
    });
    wait_for(|| capture.account_paused("a").unwrap());
    std::fs::write(root.join("behavior"), "hang").unwrap();
    capture
        .control("capture_sync", &json!({"source_id":source.id}))
        .unwrap();
    capture
        .control("capture_cancel_sync", &json!({"source_id":source.id}))
        .unwrap();
    assert!(capture.account_paused("a").unwrap());
    drop(capture);
    let capture = manager(&store);
    assert_eq!(
        capture.control("capture_list", &json!({})).unwrap()["sources"][0]["status"]
            ["sync_pending"],
        false
    );
    assert!(capture.account_paused("a").unwrap());
}

#[test]
fn refuses_duplicate_source_roots_and_source_counts_over_the_session_safety_limit() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().join("a/db_storage");
    std::fs::create_dir_all(&root).unwrap();
    let store = Arc::new(Mutex::new(
        Store::open_synthetic(Path::new(":memory:")).unwrap(),
    ));
    let capture = manager(&store);
    let first = spec(&root);
    let mut second = first.clone();
    second.id = "second".into();
    assert!(capture
        .control(
            "capture_apply",
            &json!({"sources":[{"source":first,"enabled":false},{"source":second,"enabled":false}]})
        )
        .is_err());
    let sources: Vec<_> = (0..17)
        .map(|index| {
            let mut source = first.clone();
            source.id = format!("source-{index}");
            json!({"source":source,"enabled":false})
        })
        .collect();
    assert!(capture
        .control("capture_apply", &json!({"sources":sources}))
        .is_err());
    assert_eq!(
        capture.control("capture_list", &json!({})).unwrap()["sources"]
            .as_array()
            .unwrap()
            .len(),
        0
    );
}
