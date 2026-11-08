//! Authorized one-shot WCDB4 reader. Source connections are read-only; keys stay native.
use cantilune_message_store::{credentials, Message};
use rusqlite::{Connection, OpenFlags};
use sha2::{Digest, Sha256};
use std::{io::Read, path::PathBuf};
use zeroize::Zeroizing;

fn run() -> Result<(), Box<dyn std::error::Error>> {
    let stream_args: Vec<_> = std::env::args().skip(1).collect();
    if stream_args == ["--bundle-probe"] {
        println!("cantilune-wechat-scan/1");
        return Ok(());
    }
    if stream_args == ["--bundle-probe", "wechat-articles"] {
        println!("cantilune-wechat-scan/wechat-articles-1");
        return Ok(());
    }
    if stream_args.first().map(String::as_str) == Some("--authorize-credentials") {
        if stream_args.len() != 2 {
            return Err("invalid_arguments".into());
        }
        let config: cantilune_message_store::wechat::ScanConfig =
            serde_json::from_str(&stream_args[1])?;
        cantilune_message_store::wechat::scan(&config, |_| Ok(()))
            .map_err(std::io::Error::other)?;
        return Ok(());
    }
    if stream_args.first().map(String::as_str) == Some("--stream") {
        if stream_args.len() != 2 {
            return Err("invalid_arguments".into());
        }
        cantilune_message_store::wechat::stream(
            stream_args[1].as_bytes(),
            &mut std::io::stdout().lock(),
        )?;
        return Ok(());
    }
    let _credential_policy = credentials::background_credentials()?;
    let args: Vec<_> = std::env::args().skip(1).collect();
    if args.len() != 6
        || args[0] != "--root"
        || args[2] != "--home"
        || args[4] != "--max-text-bytes"
    {
        return Err("invalid_arguments".into());
    }
    let max_text_bytes: usize = args[5].parse()?;
    if max_text_bytes == 0 || max_text_bytes == usize::MAX {
        return Err("invalid_arguments".into());
    }
    let root = PathBuf::from(&args[1]).canonicalize()?;
    let home = PathBuf::from(&args[3]);
    if !home.is_absolute() {
        return Err("absolute_home_required".into());
    }
    let identity = format!("{:x}", Sha256::digest(root.to_string_lossy().as_bytes()));
    let account = root
        .parent()
        .and_then(|p| p.file_name())
        .and_then(|s| s.to_str())
        .ok_or("invalid_account")?
        .to_owned();
    let mut destination =
        credentials::open_store(&home).map_err(|_| "destination_store_open_failed")?;
    let mut count = 0;
    let mut databases = 0;
    let mut paths: Vec<_> = std::fs::read_dir(root.join("message"))?
        .map(|e| e.map(|e| e.path()))
        .collect::<Result<_, _>>()?;
    paths.sort();
    for path in paths {
        let name = path
            .file_name()
            .and_then(|s| s.to_str())
            .ok_or("invalid_path")?;
        if !cantilune_message_store::wechat::is_message_shard(name) {
            continue;
        }
        if std::fs::symlink_metadata(&path)?.file_type().is_symlink() {
            return Err("symlink_source_refused".into());
        }
        let snapshot = cantilune_message_store::source_snapshot::SourceSnapshot::capture(&path)?;
        let path = snapshot.path();
        let mut salt = [0; 16];
        std::fs::File::open(path)?.read_exact(&mut salt)?;
        let salt_hex: String = salt.iter().map(|b| format!("{b:02x}")).collect();
        let key = Zeroizing::new(
            credentials::named_entry(
                "Cantilune.Messages.WeChat",
                &format!("{identity}:{salt_hex}"),
            )?
            .get_secret()
            .map_err(|_| "source_credential_read_failed")?,
        );
        if key.len() != 32 {
            return Err("invalid_key".into());
        }
        let mut raw = Zeroizing::new(String::from("x'"));
        for b in key.iter() {
            use std::fmt::Write;
            write!(&mut *raw, "{b:02x}")?;
        }
        raw.push('\'');
        let db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        db.pragma_update(None, "key", raw.as_str())
            .map_err(|_| "source_key_apply_failed")?;
        db.execute_batch(
            "PRAGMA cipher_compatibility=4; PRAGMA query_only=ON; PRAGMA temp_store=MEMORY; BEGIN;",
        )
        .map_err(|_| "source_cipher_init_failed")?;
        let tables: Vec<String>=db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name GLOB 'Msg_*' ORDER BY name").map_err(|_| "source_schema_read_failed")?.query_map([],|r|r.get(0))?.collect::<Result<_,_>>()?;
        for table in tables {
            if !table.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
                return Err("unsupported_table".into());
            }
            let sql=format!("SELECT CAST(server_id AS TEXT),CAST(real_sender_id AS TEXT),message_content,strftime('%Y-%m-%dT%H:%M:%SZ',create_time,'unixepoch') FROM \"{table}\" WHERE (local_type & 4294967295)=1 AND server_id>0 ORDER BY local_id");
            let mut stmt = db.prepare(&sql).map_err(|_| "message_schema_unsupported")?;
            let mut rows = stmt.query([])?;
            let mut batch = Vec::new();
            while let Some(row) = rows.next()? {
                batch.push(Message {
                    platform: "wechat".into(),
                    account: account.clone(),
                    conversation: table.clone(),
                    native_id: row.get(0)?,
                    sender: row.get(1)?,
                    text: decode_text(row.get_ref(2)?.as_bytes()?, max_text_bytes)?,
                    occurred_at: row.get(3)?,
                });
                if batch.len() == 100 {
                    destination.ingest(
                        &format!("wechat:{identity}:{salt_hex}:{table}"),
                        &account,
                        &count.to_string(),
                        &batch,
                    )?;
                    count += batch.len();
                    batch.clear();
                }
            }
            if !batch.is_empty() {
                destination.ingest(
                    &format!("wechat:{identity}:{salt_hex}:{table}"),
                    &account,
                    &count.to_string(),
                    &batch,
                )?;
                count += batch.len();
            }
        }
        db.execute_batch("COMMIT")?;
        databases += 1;
    }
    let (stored_messages, journal_revisions) = destination.account_totals(&account)?;
    if count > 0 && destination.messages(&account, None, 1)?.is_empty() {
        return Err("readback_failed".into());
    }
    drop(destination);
    let reopened = credentials::open_store(&home)?;
    if reopened.account_totals(&account)? != (stored_messages, journal_revisions) {
        return Err("readback_failed".into());
    }
    println!("{{\"stored_messages\":{stored_messages},\"journal_revisions\":{journal_revisions},\"restart_readback\":true}}");
    println!("{{\"source_databases\":{databases},\"text_observations\":{count},\"coverage\":\"text-only-per-database-snapshot\"}}");
    if count == 0 {
        return Err("no_real_messages_acquired".into());
    }
    Ok(())
}
fn decode_text(input: &[u8], limit: usize) -> Result<String, Box<dyn std::error::Error>> {
    let output = if input.starts_with(&[0x28, 0xb5, 0x2f, 0xfd]) {
        let mut output = Vec::new();
        zstd::stream::read::Decoder::new(input)?
            .take(limit as u64 + 1)
            .read_to_end(&mut output)?;
        output
    } else {
        if input.len() > limit {
            return Err("message_text_limit".into());
        }
        input.to_vec()
    };
    if output.len() > limit {
        return Err("message_text_limit".into());
    }
    Ok(String::from_utf8(output)?)
}

fn main() {
    if let Err(error) = run() {
        let text = error.to_string();
        let safe = [
            "source_credential_read_failed",
            "source_schema_read_failed",
            "message_schema_unsupported",
            "no_real_messages_acquired",
            "invalid_key",
            "destination_store_open_failed",
            "source_key_apply_failed",
            "source_cipher_init_failed",
        ];
        let detail = match error.downcast_ref::<rusqlite::Error>() {
            Some(rusqlite::Error::SqliteFailure(e, _)) => {
                format!("sqlite_code_{}", e.extended_code)
            }
            Some(rusqlite::Error::FromSqlConversionFailure(i, t, _)) => {
                format!("column_{i}_{t:?}_decode")
            }
            Some(rusqlite::Error::InvalidColumnType(i, _, t)) => format!("column_{i}_{t:?}_type"),
            Some(rusqlite::Error::Utf8Error(..)) => String::from("text_is_compressed_or_non_utf8"),
            Some(rusqlite::Error::InvalidColumnIndex(i)) => format!("invalid_column_{i}"),
            Some(rusqlite::Error::ExecuteReturnedResults) => {
                String::from("pragma_returned_results")
            }
            _ => String::from("unclassified"),
        };
        eprintln!("wechat_scan_diagnostic:{detail}");
        let code = if safe.contains(&text.as_str()) {
            text.as_str()
        } else if error.downcast_ref::<rusqlite::Error>().is_some() {
            "source_sqlite_or_content_failed"
        } else {
            "source_unavailable"
        };
        eprintln!("wechat_scan_failed:{code}");
        std::process::exit(1);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn decodes_plain_and_zstd_text_and_refuses_invalid_or_oversized_values() {
        let text = "synthetic 中文🙂";
        let compressed = zstd::stream::encode_all(text.as_bytes(), 1).unwrap();
        assert_eq!(decode_text(text.as_bytes(), 100).unwrap(), text);
        assert_eq!(decode_text(&compressed, 100).unwrap(), text);
        assert!(decode_text(&compressed, 3).is_err());
        assert!(decode_text(text.as_bytes(), 3).is_err());
        assert!(decode_text(&[0xff], 100).is_err());
        assert!(decode_text(&[0x28, 0xb5, 0x2f, 0xfd, 0], 100).is_err());
    }
}
