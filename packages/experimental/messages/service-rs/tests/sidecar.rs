#![cfg(feature = "native-test-fixtures")]
use cantilune_message_store::{read_frame, write_frame};
use serde_json::{json, Value};
use std::process::{Command, Stdio};

#[test]
fn native_stdio_process_scope_and_restart() {
    if std::env::var("CANTILUNE_TEST_NATIVE_CREDENTIALS").as_deref() != Ok("1") {
        eprintln!("native sidecar test requires CANTILUNE_TEST_NATIVE_CREDENTIALS=1");
        return;
    }
    let home = tempfile::tempdir().unwrap();
    let canonical = home.path().canonicalize().unwrap();
    let run = |ephemeral: bool| {
        let mut command = Command::new(env!("CARGO_BIN_EXE_message-service"));
        command.args([
            "--home",
            canonical.to_str().unwrap(),
            "--accounts",
            "[\"a\"]",
            "--conversations",
            "[]",
            "--max-frame",
            "1048576",
        ]);
        if ephemeral {
            command.arg("--ephemeral-test-credentials");
        }
        let mut child = command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        let mut input = child.stdin.take().unwrap();
        let mut output = child.stdout.take().unwrap();
        for (id, method, params) in [
            (1, "handshake", json!({"protocol_version":1})),
            (2, "get_messages", json!({"account":"b","limit":10})),
            (3, "get_messages", json!({"account":"a","limit":10})),
        ] {
            let frame = serde_json::to_vec(
                &json!({"jsonrpc":"2.0","id":id,"method":method,"params":params}),
            )
            .unwrap();
            write_frame(&mut input, &frame, 1048576).unwrap();
            let response: Value =
                serde_json::from_slice(&read_frame(&mut output, 1048576).unwrap().unwrap())
                    .unwrap();
            assert_eq!(response["id"], id);
            if id == 2 {
                assert_eq!(response["error"]["message"], "scope_denied");
            } else {
                assert!(response.get("result").is_some());
            }
            if id == 3 {
                let rows = response["result"]["items"].as_array().unwrap();
                assert_eq!(rows.len(), usize::from(ephemeral));
                if ephemeral {
                    assert_eq!(rows[0]["text"], "sidecar import");
                }
            }
        }
        let mut call = |method: &str, params: Value| -> Value {
            let frame = serde_json::to_vec(
                &json!({"jsonrpc":"2.0","id":4,"method":method,"params":params}),
            )
            .unwrap();
            write_frame(&mut input, &frame, 1048576).unwrap();
            let response: Value =
                serde_json::from_slice(&read_frame(&mut output, 1048576).unwrap().unwrap())
                    .unwrap();
            assert!(response.get("error").is_none(), "{method}: {response}");
            response["result"].clone()
        };
        let staged = call(
            "data_import_begin",
            json!({"account":"a","records":1,"max_bytes":4096,"max_jobs":1}),
        );
        let job = staged["job"].as_str().unwrap();
        let line = json!({
            "platform":"import","account":"a","conversation":"c","native_id":"1",
            "sender":"s","text":"sidecar import","occurred_at":"2026-11-04T00:00:00Z"
        })
        .to_string();
        assert_eq!(
            call("data_import_append", json!({"job":job,"lines":line}))["staged"],
            1
        );
        assert_eq!(
            call("data_import_finish", json!({"account":"a","job":job}))["committed"],
            1
        );
        let result = call("get_messages", json!({"account":"a","limit":10}));
        assert_eq!(result["items"].as_array().unwrap().len(), 1);
        assert_eq!(result["items"][0]["text"], "sidecar import");
        drop(input);
        assert!(child.wait().unwrap().success());
    };
    run(false);
    run(true);
}
