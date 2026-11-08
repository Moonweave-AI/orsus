use cantilune_message_store::credentials::{load_key, native_entry};

#[test]
fn native_persistent_credential_roundtrip() {
    if std::env::var("CANTILUNE_TEST_NATIVE_CREDENTIALS").as_deref() != Ok("1") {
        eprintln!("native credential test requires CANTILUNE_TEST_NATIVE_CREDENTIALS=1 and an unlocked desktop credential store");
        return;
    }
    let identity = format!("integration-test-{}", uuid::Uuid::new_v4());
    struct Cleanup(keyring_core::Entry);
    impl Drop for Cleanup {
        fn drop(&mut self) {
            if self.0.delete_credential().is_err() {
                eprintln!("test credential cleanup failed");
            }
        }
    }
    let entry =
        Cleanup(native_entry(&identity).expect("native credential store must be available"));
    let key = load_key(&entry.0, false).expect("create native test credential");
    let reopened = native_entry(&identity).expect("reopen native test credential");
    assert!(*load_key(&reopened, true).expect("read native test credential") == *key);
}
