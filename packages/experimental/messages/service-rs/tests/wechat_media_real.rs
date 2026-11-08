//! Opt-in, read-only comparison against independently decoded local cache evidence.
use cantilune_message_store::wechat_media::read_dat;
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};

fn files(root: &Path, output: &mut Vec<PathBuf>) {
    for entry in std::fs::read_dir(root).unwrap() {
        let entry = entry.unwrap();
        let kind = entry.file_type().unwrap();
        if kind.is_dir() {
            files(&entry.path(), output);
        } else if kind.is_file() && entry.path().extension().is_some_and(|s| s == "dat") {
            output.push(entry.path());
        }
    }
}

#[test]
#[ignore = "requires authorized local account root and content-free independent decode evidence"]
fn native_v2_matches_independently_decoded_real_cache_without_resaving() {
    let root = PathBuf::from(
        std::env::var_os("CANTILUNE_WECHAT_ACCOUNT_ROOT").expect("account root required"),
    );
    let evidence =
        std::env::var_os("CANTILUNE_WECHAT_MEDIA_EVIDENCE").expect("evidence path required");
    let expected: Vec<serde_json::Value> =
        serde_json::from_slice(&std::fs::read(evidence).unwrap()).unwrap();
    assert!(!expected.is_empty());
    let mut paths = Vec::new();
    files(&root.join("msg/attach"), &mut paths);
    let mut found = std::collections::HashSet::new();
    for path in paths {
        let metadata = std::fs::metadata(&path).unwrap();
        if metadata.len() > 16777216 {
            continue;
        }
        let original = std::fs::read(&path).unwrap();
        let digest = format!("{:x}", Sha256::digest(&original));
        let Some(sample) = expected.iter().find(|e| e["sourceDigest"] == digest) else {
            continue;
        };
        let decoded = read_dat(&path, &root, 16777216).unwrap();
        assert_eq!(decoded.len() as u64, sample["bytes"].as_u64().unwrap());
        assert_eq!(
            format!("{:x}", Sha256::digest(&decoded)),
            sample["decodedSha256"].as_str().unwrap()
        );
        assert_eq!(std::fs::read(&path).unwrap(), original);
        found.insert(digest);
    }
    assert_eq!(found.len(), expected.len());
}

#[test]
#[ignore = "requires an authorized local account with static WXGF caches"]
fn native_wxgf_decodes_real_static_cache_in_memory() {
    let root = PathBuf::from(
        std::env::var_os("CANTILUNE_WECHAT_ACCOUNT_ROOT").expect("account root required"),
    );
    let mut paths = Vec::new();
    files(&root.join("msg/attach"), &mut paths);
    paths.sort_by_key(|p| std::cmp::Reverse(std::fs::metadata(p).unwrap().modified().unwrap()));
    let mut count = 0;
    for path in paths.into_iter().take(8) {
        let Ok(data) = read_dat(&path, &root, 16777216) else {
            continue;
        };
        if !data.starts_with(b"wxgf") {
            continue;
        }
        let image = cantilune_message_store::wxgf::decode(&data, 64000000, 16777216).unwrap();
        assert!(image.starts_with(b"\x89PNG\r\n\x1a\n"));
        let width = u32::from_be_bytes(image[16..20].try_into().unwrap());
        let height = u32::from_be_bytes(image[20..24].try_into().unwrap());
        assert!(width > 0 && height > 0);
        println!("decoded WXGF: {width}x{height}, {} PNG bytes", image.len());
        count += 1;
    }
    assert!(count > 0);
}
