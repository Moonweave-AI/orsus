//! Fixed-argument host sidecar; credentials and keys never cross its stdio protocol.
use cantilune_message_store::{credentials, rpc};
use std::{collections::HashSet, path::PathBuf};

fn run() -> Result<(), Box<dyn std::error::Error>> {
    let mut args: Vec<String> = std::env::args().skip(1).collect();
    if args == ["--bundle-probe"] {
        println!("cantilune-message-service/1");
        return Ok(());
    }
    if args == ["--bundle-probe", "wechat-articles"] {
        println!("cantilune-message-service/wechat-articles-1");
        return Ok(());
    }
    let interactive = args.last().map(String::as_str) == Some("--authorize-credentials");
    if interactive {
        args.pop();
    }
    let _credential_policy = if interactive {
        None
    } else {
        Some(credentials::background_credentials()?)
    };
    if let [action, flag, home] = args.as_slice() {
        if action == "--check-credentials" && flag == "--home" {
            let home = PathBuf::from(home);
            if !home.is_absolute() {
                return Err("absolute_home_required".into());
            }
            credentials::check_existing_store_credential(&home)?;
            return Ok(());
        }
    }
    #[cfg(feature = "native-test-fixtures")]
    let ephemeral = if args.last().map(String::as_str) == Some("--ephemeral-test-credentials") {
        args.pop();
        true
    } else {
        false
    };
    #[cfg(not(feature = "native-test-fixtures"))]
    let _ = &mut args;
    if args.len() != 8
        || args[0] != "--home"
        || args[2] != "--accounts"
        || args[4] != "--conversations"
        || args[6] != "--max-frame"
    {
        return Err("invalid_arguments".into());
    }
    let home = PathBuf::from(&args[1]);
    if !home.is_absolute() {
        return Err("absolute_home_required".into());
    }
    let accounts: HashSet<String> = serde_json::from_str(&args[3])?;
    if accounts.iter().any(|s| s.is_empty()) {
        return Err("authorized_accounts_required".into());
    }
    let mut conversations: Vec<String> = serde_json::from_str(&args[5])?;
    if conversations.iter().any(String::is_empty) {
        return Err("invalid_conversations".into());
    }
    conversations.sort();
    conversations.dedup();
    let max: u32 = args[7].parse()?;
    if !(1024..=16_777_216).contains(&max) {
        return Err("invalid_frame_limit".into());
    }
    let store = std::sync::Arc::new(std::sync::Mutex::new(credentials::open_store(&home)?));
    let capture = cantilune_message_store::capture::CaptureManager::new_suspended(
        store.clone(),
        accounts.clone(),
        conversations.clone(),
    )
    .map_err(std::io::Error::other)?;
    let provider = cantilune_message_store::qq::Manager::new(
        home.canonicalize()?,
        accounts.clone(),
        store.clone(),
        conversations.clone(),
    );
    let management = cantilune_message_store::management::Management::new(
        store.clone(),
        accounts.clone(),
        conversations.clone(),
    )?;
    rpc::serve_shared(
        rpc::NativeOwners {
            store: store.clone(),
            capture: &capture,
            provider: &provider,
            management: &management,
            accounts,
            grants: conversations,
        },
        &mut std::io::stdin().lock(),
        &mut std::io::stdout().lock(),
        max,
    )?;
    drop(provider);
    drop(capture);
    drop(management);
    drop(store);
    #[cfg(feature = "native-test-fixtures")]
    if ephemeral {
        use sha2::{Digest, Sha256};
        let identity = format!(
            "{:x}",
            Sha256::digest(home.canonicalize()?.to_string_lossy().as_bytes())
        );
        credentials::native_entry(&identity)?.delete_credential()?;
    }
    Ok(())
}

fn main() {
    if let Err(error) = run() {
        if let Some(error) = error.downcast_ref::<cantilune_message_store::Error>() {
            eprintln!("message_service_failed: {error}");
        } else {
            eprintln!(
                "message_service_failed: storage, credentials, arguments, or IPC unavailable"
            );
        }
        std::process::exit(1);
    }
}
