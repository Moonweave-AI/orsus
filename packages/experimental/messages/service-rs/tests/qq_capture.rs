//! Loopback transport acceptance: live arrival, durable history cursor, restart, and replay de-duplication.
use cantilune_message_store::{qq::Config, qq_capture::Capture, Store};
use serde_json::{json, Value};
use std::io::Read;
use std::{
    sync::{
        atomic::{AtomicBool, AtomicI64, Ordering},
        Arc, Mutex,
    },
    thread,
    time::{Duration, Instant},
};
fn event(sequence: i64) -> Value {
    json!({"post_type":"message","message_type":"private","self_id":10001,"user_id":10002,"message_seq":sequence,"message_id":sequence,"time":1793700000 + sequence,"message":[{"type":"text","data":{"text":format!("synthetic {sequence}")}}]})
}
struct Server {
    stop: Arc<AtomicBool>,
    latest: Arc<AtomicI64>,
    cursors: Arc<Mutex<Vec<i64>>>,
    thread: Option<thread::JoinHandle<()>>,
    port: u16,
}
impl Server {
    fn new() -> Self {
        let server = tiny_http::Server::http("127.0.0.1:0").unwrap();
        let port = server.server_addr().to_ip().unwrap().port();
        let stop = Arc::new(AtomicBool::new(false));
        let latest = Arc::new(AtomicI64::new(3));
        let cursors = Arc::new(Mutex::new(Vec::new()));
        let (stopping, newest, observed) = (stop.clone(), latest.clone(), cursors.clone());
        let thread = thread::spawn(move || {
            while !stopping.load(Ordering::Acquire) {
                let Some(mut request) = server.recv_timeout(Duration::from_millis(10)).unwrap()
                else {
                    continue;
                };
                if request.url() == "/_events" {
                    let body = format!("data: {}\n\n", event(newest.load(Ordering::Acquire)));
                    let _response = request.respond(
                        tiny_http::Response::from_string(body).with_header(
                            tiny_http::Header::from_bytes("Content-Type", "text/event-stream")
                                .unwrap(),
                        ),
                    );
                    continue;
                }
                let mut body = String::new();
                request
                    .as_reader()
                    .take(4096)
                    .read_to_string(&mut body)
                    .unwrap();
                let params: Value = serde_json::from_str(&body).unwrap();
                let data = match request.url() {
                    "/get_login_info" => json!({"user_id":10001}),
                    "/get_friend_list" => json!([{"user_id":10002}]),
                    "/get_group_list" => json!([]),
                    "/get_friend_msg_history" => {
                        let cursor = params["message_seq"].as_i64().unwrap_or(0);
                        observed.lock().unwrap().push(cursor);
                        let seq = if cursor == 0 {
                            newest.load(Ordering::Acquire)
                        } else {
                            cursor
                        };
                        json!({"messages":if seq >= 1 { vec![event(seq)] } else { vec![] }})
                    }
                    _ => panic!("capture called a non-read action"),
                };
                let _response = request.respond(tiny_http::Response::from_string(
                    json!({"status":"ok","retcode":0,"data":data}).to_string(),
                ));
            }
        });
        Self {
            stop,
            latest,
            cursors,
            thread: Some(thread),
            port,
        }
    }
}
impl Drop for Server {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Release);
        if let Some(thread) = self.thread.take() {
            thread.join().unwrap();
        }
    }
}
fn wait(mut condition: impl FnMut() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(5);
    while !condition() {
        assert!(Instant::now() < deadline, "capture readiness deadline");
        thread::sleep(Duration::from_millis(10));
    }
}
#[test]
fn collects_live_messages_resumes_history_and_restarts_without_duplicate_versions() {
    let server = Server::new();
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("synthetic.db");
    let store = Arc::new(Mutex::new(Store::open_synthetic(&path).unwrap()));
    let grants = vec!["qq:private:10002".into()];
    let config = Config {
        account: "10001".into(),
        web_port: server.port.saturating_sub(1),
        api_port: server.port,
        request_timeout_ms: 1000,
        download_timeout_ms: 1000,
        operation_timeout_ms: 2000,
        expanded_bytes: 1024,
        archive_entries: 10,
        response_bytes: 65536,
        retry_interval_ms: 10,
        history_interval_ms: 100,
        history_pages: 1,
        history_rows: 1,
    };
    let capture = Capture::start(
        config.clone(),
        "synthetic-transport-token",
        store.clone(),
        grants.clone(),
    );
    wait(|| store.lock().unwrap().account_totals("10001").unwrap().0 >= 1);
    capture.cancel();
    capture.join();
    drop(store);
    let store = Arc::new(Mutex::new(Store::open_synthetic(&path).unwrap()));
    let capture = Capture::start(
        config,
        "synthetic-transport-token",
        store.clone(),
        grants.clone(),
    );
    wait(|| store.lock().unwrap().account_totals("10001").unwrap() == (3, 3));
    server.latest.store(4, Ordering::Release);
    wait(|| store.lock().unwrap().account_totals("10001").unwrap() == (4, 4));
    capture.cancel();
    capture.join();
    let store = store.lock().unwrap();
    assert_eq!(
        store.capture_audit("10001", &grants).unwrap()["duplicate_versions"],
        0
    );
    assert_eq!(
        store.capture_audit("10001", &grants).unwrap()["redundant_revisions"],
        0
    );
    assert!(server.cursors.lock().unwrap().contains(&2));
    assert_eq!(
        store
            .query_records("10001", &grants, None, Some("synthetic 4"), 10)
            .unwrap()["items"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
}
