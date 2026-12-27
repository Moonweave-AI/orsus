//! Platform credential selection without a process-global default or plaintext fallback.
use crate::Error;
use keyring_core::{api::CredentialStoreApi, Entry};
use sha2::{Digest, Sha256};
use std::path::Path;
use zeroize::Zeroizing;

const STORE_SERVICE: &str = "Orsus.Messages.Database";

/// Builds an entry in the explicitly selected native persistent credential store.
pub fn native_entry(identity: &str) -> Result<Entry, Error> {
    named_entry(STORE_SERVICE, identity)
}

/// Services whose entries keep the product's earlier name. They are read only when the current name has no entry.
const EARLIER_SERVICES: [(&str, &str); 2] = [
    ("Orsus.Messages.Database", "Cantilune.Messages.Database"),
    ("Orsus.Messages.WeChat", "Cantilune.Messages.WeChat"),
];

/// Reads an existing secret under the current or the earlier service name, without creating or copying an entry.
/// A refused or locked current entry is an error; it never falls through to the earlier name.
pub fn saved_secret(service: &str, identity: &str) -> Result<Zeroizing<Vec<u8>>, Error> {
    match named_entry(service, identity)?.get_secret() {
        Ok(secret) => Ok(Zeroizing::new(secret)),
        Err(keyring_core::Error::NoEntry) => {
            let earlier = EARLIER_SERVICES
                .iter()
                .find(|(current, _)| *current == service)
                .ok_or(Error::Credential)?
                .1;
            named_entry(earlier, identity)?
                .get_secret()
                .map(Zeroizing::new)
                .map_err(|_| Error::Credential)
        }
        Err(_) => Err(Error::Credential),
    }
}

/// Opens a named native credential without creating or replacing its secret.
pub fn named_entry(service: &str, identity: &str) -> Result<Entry, Error> {
    #[cfg(target_os = "macos")]
    let store = apple_native_keyring_store::keychain::Store::new();
    #[cfg(target_os = "windows")]
    let store = windows_native_keyring_store::Store::new();
    #[cfg(target_os = "linux")]
    let store = zbus_secret_service_keyring_store::Store::new();
    store
        .map_err(|_| Error::Credential)?
        .build(service, identity, None)
        .map_err(|_| Error::Credential)
}

/// Reads a 256-bit key; creates one only when the database does not already exist.
/// Missing, locked, ambiguous, or corrupt existing credentials never trigger replacement.
pub fn load_key(entry: &Entry, existing_database: bool) -> Result<Zeroizing<Vec<u8>>, Error> {
    match entry.get_secret() {
        Ok(secret) => {
            let key = Zeroizing::new(secret);
            if key.len() != 32 {
                return Err(Error::Credential);
            }
            Ok(key)
        }
        Err(keyring_core::Error::NoEntry) if !existing_database => {
            let mut key = Zeroizing::new(vec![0; 32]);
            getrandom::fill(&mut key).map_err(|_| Error::Credential)?;
            entry.set_secret(&key).map_err(|_| Error::Credential)?;
            let confirmed = Zeroizing::new(entry.get_secret().map_err(|_| Error::Credential)?);
            if *confirmed != *key {
                return Err(Error::Credential);
            }
            Ok(key)
        }
        Err(_) => Err(Error::Credential),
    }
}

/// Opens a private encrypted database. The lease remains held through credential access and use.
pub fn open_store(home: &Path) -> Result<crate::Store, Error> {
    let lease = crate::Store::lease(home)?;
    let canonical = home.canonicalize()?;
    let path = canonical.join("messages.sqlcipher");
    let key = if path.exists() {
        existing_store_key(&canonical)?
    } else {
        load_key(&native_entry(&store_identity(&canonical))?, false)?
    };
    crate::Store::open_encrypted(&path, &key, lease)
}

/// Checks access to an existing store credential without taking the store lease or creating a key.
pub fn check_existing_store_credential(home: &Path) -> Result<(), Error> {
    if std::fs::symlink_metadata(home)?.file_type().is_symlink() {
        return Err(Error::Cipher);
    }
    let canonical = home.canonicalize()?;
    let path = canonical.join("messages.sqlcipher");
    if !std::fs::symlink_metadata(path)?.is_file() {
        return Err(Error::Cipher);
    }
    existing_store_key(&canonical).map(drop)
}

fn existing_store_key(canonical: &Path) -> Result<Zeroizing<Vec<u8>>, Error> {
    let key = saved_secret(STORE_SERVICE, &store_identity(canonical))?;
    if key.len() == 32 {
        Ok(key)
    } else {
        Err(Error::Credential)
    }
}

fn store_identity(canonical: &Path) -> String {
    format!(
        "{:x}",
        Sha256::digest(canonical.to_string_lossy().as_bytes())
    )
}

/// Suppresses macOS credential dialogs for the lifetime of a background executable.
/// Create once before starting workers and retain until all workers have stopped.
pub struct BackgroundCredentials {
    #[cfg(target_os = "macos")]
    _interaction: security_framework::os::macos::keychain::KeychainUserInteractionLock,
}

/// Refuses startup if background credential access cannot be made noninteractive.
/// This changes only the calling process, never keychain item permissions.
pub fn background_credentials() -> Result<BackgroundCredentials, Error> {
    #[cfg(target_os = "macos")]
    let interaction =
        security_framework::os::macos::keychain::SecKeychain::disable_user_interaction()
            .map_err(|_| Error::Credential)?;
    Ok(BackgroundCredentials {
        #[cfg(target_os = "macos")]
        _interaction: interaction,
    })
}
