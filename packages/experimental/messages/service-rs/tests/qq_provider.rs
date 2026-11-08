//! Managed-provider validation and an opt-in real engine launch that never logs into QQ.
use cantilune_message_store::qq::{Config, Manager};
use serde_json::json;
use std::{
    collections::HashSet,
    net::TcpListener,
    time::{Duration, Instant},
};
fn config() -> Config {
    Config {
        account: "10001".into(),
        web_port: 3080,
        api_port: 3000,
        request_timeout_ms: 1000,
        download_timeout_ms: 120000,
        operation_timeout_ms: 180000,
        expanded_bytes: 268435456,
        archive_entries: 2000,
        response_bytes: 1048576,
        retry_interval_ms: 100,
        history_interval_ms: 1000,
        history_pages: 2,
        history_rows: 20,
    }
}
#[test]
fn rejects_ungranted_accounts_colliding_ports_unbounded_replies_and_arbitrary_actions() {
    let accounts = HashSet::from(["10001".into()]);
    assert!(config().validate(&accounts).is_ok());
    let mut other = config();
    other.account = "10002".into();
    assert!(other.validate(&accounts).is_err());
    let mut other = config();
    other.web_port = other.api_port;
    assert!(other.validate(&accounts).is_err());
    let mut other = config();
    other.response_bytes = 1048577;
    assert!(other.validate(&accounts).is_err());
    let root = tempfile::tempdir().unwrap();
    let manager = Manager::new(
        root.path().to_owned(),
        accounts,
        std::sync::Arc::new(std::sync::Mutex::new(
            cantilune_message_store::Store::open_synthetic(std::path::Path::new(":memory:"))
                .unwrap(),
        )),
        vec![],
    );
    assert_eq!(
        manager.control("provider_status", &json!({})).unwrap()["state"],
        "stopped"
    );
    assert!(manager.control("send_private_msg", &json!({})).is_err());
    assert!(manager
        .control("provider_start", &json!({"executable":"/arbitrary"}))
        .is_err());
    assert!(manager
        .control(
            "provider_authorize",
            &json!({"account":"10002","token":"synthetic"})
        )
        .is_err());
    assert!(!root.path().join("qq-provider").exists());
}
#[test]
fn pinned_engine_is_owned_reachable_before_authorization_and_reaped_on_stop() {
    if std::env::var("CANTILUNE_TEST_PROVIDER_RUN").as_deref() != Ok("1") {
        return;
    }
    let root = tempfile::tempdir().unwrap();
    let web = TcpListener::bind("127.0.0.1:0").unwrap();
    let api = TcpListener::bind("127.0.0.1:0").unwrap();
    let mut settings = config();
    settings.web_port = web.local_addr().unwrap().port();
    settings.api_port = api.local_addr().unwrap().port();
    let manager = Manager::new(
        root.path().canonicalize().unwrap(),
        HashSet::from([settings.account.clone()]),
        std::sync::Arc::new(std::sync::Mutex::new(
            cantilune_message_store::Store::open_synthetic(std::path::Path::new(":memory:"))
                .unwrap(),
        )),
        vec![],
    );
    let value = serde_json::to_value(&settings).unwrap();
    manager.control("provider_prepare", &value).unwrap();
    drop(web);
    drop(api);
    manager.control("provider_start", &value).unwrap();
    let deadline = Instant::now() + Duration::from_secs(30);
    loop {
        let status = manager.control("provider_status", &json!({})).unwrap();
        assert_ne!(
            status["state"], "exited",
            "managed engine exited before login UI was ready"
        );
        if status["authorization"] == "idle" {
            assert_eq!(status["online"], false);
            break;
        }
        assert!(
            Instant::now() < deadline,
            "managed engine login service did not become ready"
        );
        std::thread::sleep(Duration::from_millis(100));
    }
    #[cfg(feature = "native-test-fixtures")]
    {
        let original = manager.child_id_for_test().unwrap();
        manager.crash_for_test().unwrap();
        let deadline = Instant::now() + Duration::from_secs(30);
        loop {
            let replaced = manager.child_id_for_test().unwrap() != original;
            let status = manager.control("provider_status", &json!({})).unwrap();
            if replaced && status["authorization"] == "idle" {
                break;
            }
            assert!(
                Instant::now() < deadline,
                "owned provider did not recover after a crash"
            );
            std::thread::sleep(Duration::from_millis(100));
        }
    }
    assert!(!root
        .path()
        .join("qq-provider/10001/data/auth_token.txt")
        .exists());
    manager.control("provider_stop", &json!({})).unwrap();
    assert_eq!(
        manager.control("provider_status", &json!({})).unwrap()["state"],
        "stopped"
    );
    TcpListener::bind(("127.0.0.1", settings.web_port)).unwrap();
}
