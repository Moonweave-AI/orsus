#[cfg(target_os = "macos")]
#[test]
fn background_executable_disables_credential_dialogs_without_reading_secrets() {
    use security_framework::os::macos::keychain::SecKeychain;
    let policy = cantilune_message_store::credentials::background_credentials().unwrap();
    assert!(!SecKeychain::user_interaction_allowed().unwrap());
    drop(policy);
}
