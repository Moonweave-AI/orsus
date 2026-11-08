//! Optional real-release installation test. No upstream program is executed and no account is used.
use cantilune_message_store::provider::{self, InstallLimits};

#[test]
fn installs_pinned_llbot_engine_into_owned_storage_without_running_it() {
    if std::env::var("CANTILUNE_TEST_PROVIDER_INSTALL").as_deref() != Ok("1") {
        eprintln!("real artifact test requires CANTILUNE_TEST_PROVIDER_INSTALL=1");
        return;
    }
    let root = tempfile::tempdir().unwrap();
    let artifact = provider::llbot_artifact(std::env::consts::OS, std::env::consts::ARCH).unwrap();
    let limits = InstallLimits {
        timeout_ms: 120000,
        expanded_bytes: 256 * 1024 * 1024,
        entries: 2000,
    };
    let installed = provider::install(root.path(), &artifact, &limits).unwrap();
    assert!(installed.files.contains_key("bin/llbot/node"));
    assert!(installed.files.contains_key("bin/llbot/llbot.js"));
    let verified = provider::install(root.path(), &artifact, &limits).unwrap();
    assert_eq!(installed.files, verified.files);
    let bridge = provider::pmhq_artifact(std::env::consts::OS, std::env::consts::ARCH).unwrap();
    let pmhq = provider::install(root.path(), &bridge, &limits).unwrap();
    assert!(pmhq.files.contains_key("package/pmhq-macos-arm64"));
    assert!(pmhq.files.contains_key("package/libpmhq.dylib"));
    let entry = root.path().join(&artifact.id).join("bin/llbot/llbot.js");
    std::fs::write(&entry, b"tampered").unwrap();
    assert!(provider::verify(&root.path().join(&artifact.id), &artifact).is_err());
}
