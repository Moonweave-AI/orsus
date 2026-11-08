use cantilune_message_store::{credentials::load_key, Error, Message, Store};
use keyring_core::api::CredentialStoreApi;

#[test]
fn ciphertext_survives_restart_and_refuses_wrong_or_missing_keys() {
    let home = tempfile::tempdir().unwrap();
    let path = home.path().join("messages.sqlcipher");
    let key = [0x31; 32];
    let mut store = Store::open_encrypted(&path, &key, Store::lease(home.path()).unwrap()).unwrap();
    let m = Message {
        platform: "synthetic".into(),
        account: "a".into(),
        conversation: "c".into(),
        native_id: "1".into(),
        sender: "s".into(),
        text: "private sentinel ciphertext test".into(),
        occurred_at: "2026-11-03T00:00:00Z".into(),
    };
    store.ingest("source", "a", "cursor", &[m]).unwrap();
    assert!(matches!(Store::lease(home.path()), Err(Error::Busy)));
    drop(store);
    let bytes = std::fs::read(&path).unwrap();
    assert_ne!(&bytes[..16], b"SQLite format 3\0");
    assert!(!bytes.windows(16).any(|v| v == b"private sentinel"));
    assert!(Store::open_synthetic(&path).is_err());
    assert!(Store::open_encrypted(&path, &[0x32; 32], Store::lease(home.path()).unwrap()).is_err());
    let store = Store::open_encrypted(&path, &key, Store::lease(home.path()).unwrap()).unwrap();
    assert_eq!(
        store.checkpoint("source").unwrap().as_deref(),
        Some("cursor")
    );
}

#[test]
fn missing_existing_credential_never_creates_replacement() {
    let store = keyring_core::mock::Store::new().unwrap();
    let entry = store.build("test", "account", None).unwrap();
    assert!(matches!(load_key(&entry, true), Err(Error::Credential)));
    assert!(matches!(
        entry.get_secret(),
        Err(keyring_core::Error::NoEntry)
    ));
    let first = load_key(&entry, false).unwrap();
    assert_eq!(first.len(), 32);
    assert_eq!(*load_key(&entry, true).unwrap(), *first);
    let credential = entry
        .as_any()
        .downcast_ref::<keyring_core::mock::Cred>()
        .unwrap();
    credential.set_error(keyring_core::Error::NoEntry);
    assert!(load_key(&entry, true).is_err());
    assert_eq!(*load_key(&entry, true).unwrap(), *first);
    entry.set_secret(&[1; 16]).unwrap();
    assert!(load_key(&entry, false).is_err());
}

#[cfg(unix)]
#[test]
fn private_directory_and_symlink_rejection() {
    use std::os::unix::fs::{symlink, PermissionsExt};
    let root = tempfile::tempdir().unwrap();
    let home = root.path().join("private");
    let lease = Store::lease(&home).unwrap();
    assert_eq!(
        std::fs::metadata(&home).unwrap().permissions().mode() & 0o777,
        0o700
    );
    let path = home.join("messages.sqlcipher");
    symlink(root.path().join("elsewhere"), &path).unwrap();
    assert!(Store::open_encrypted(&path, &[1; 32], lease).is_err());
}
