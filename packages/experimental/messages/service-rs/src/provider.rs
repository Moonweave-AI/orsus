//! Host-owned, pinned provider installation. Installation never launches a provider or logs in.
use crate::Error;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Read, Write},
    path::{Component, Path},
    time::Duration,
};

/// A reviewed release artifact; mirrors and moving release tags are not accepted.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Artifact {
    pub id: String,
    pub url: String,
    pub sha256: String,
    pub bytes: u64,
    pub compression: Compression,
}
/// Supported upstream archive encodings.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Compression {
    Xz,
    Gzip,
}
/// Explicit download and extraction budgets selected by the deployment.
#[derive(Clone, Debug)]
pub struct InstallLimits {
    pub timeout_ms: u64,
    pub expanded_bytes: u64,
    pub entries: usize,
}
/// Persistent inventory permits executable verification before every launch.
#[derive(Debug, Serialize, Deserialize)]
pub struct Installation {
    pub artifact: Artifact,
    pub files: std::collections::BTreeMap<String, String>,
}
/// Selects the pinned LLBot engine bundle for the validated platform.
pub fn llbot_artifact(os: &str, arch: &str) -> Result<Artifact, Error> {
    if os != "macos" || arch != "aarch64" {
        return Err(Error::Schema);
    }
    Ok(Artifact {
        id: "llbot-8-3-2-macos-arm64".into(),
        url: "https://github.com/LLOneBot/LuckyLilliaBot/releases/download/v8.3.2/LuckyLillia-CLI-macos-arm64.tar.xz".into(),
        sha256: "51de5ea81741b49302e0aadf740250edfe88c046bf33714cee3250d74a4bfb7b".into(),
        bytes: 63_920_660,
        compression: Compression::Xz,
    })
}

/// Selects the pinned PMHQ native bridge, independently of the LLBot engine.
pub fn pmhq_artifact(os: &str, arch: &str) -> Result<Artifact, Error> {
    if os != "macos" || arch != "aarch64" {
        return Err(Error::Schema);
    }
    Ok(Artifact {
        id: "pmhq-7-1-1-macos-arm64".into(),
        url: "https://registry.npmjs.org/pmhq-dist-macos-arm64/-/pmhq-dist-macos-arm64-7.1.1.tgz"
            .into(),
        sha256: "9133f694ad29a7d385d3e39e4d54f604e63e5e2c10cf164d9395130cdedaeef9".into(),
        bytes: 2_702_497,
        compression: Compression::Gzip,
    })
}

/// Downloads a fixed artifact into private staging and atomically publishes a verified installation.
/// Interrupted, oversized, corrupt, linked, and escaping archives never replace an installation.
pub fn install(
    root: &Path,
    artifact: &Artifact,
    limits: &InstallLimits,
) -> Result<Installation, Error> {
    validate(artifact, limits)?;
    let _lease = crate::Store::lease(root)?;
    for entry in fs::read_dir(root)? {
        let entry = entry?;
        if entry
            .file_name()
            .to_string_lossy()
            .starts_with("cantilune-provider-stage-")
            && entry.file_type()?.is_dir()
        {
            fs::remove_dir_all(entry.path())?;
        }
    }
    let destination = root.join(&artifact.id);
    if destination.exists() {
        return verify(&destination, artifact);
    }
    let stage = tempfile::Builder::new()
        .prefix("cantilune-provider-stage-")
        .tempdir_in(root)?;
    let download = stage.path().join("archive");
    let response = ureq::AgentBuilder::new()
        .timeout(Duration::from_millis(limits.timeout_ms))
        .build()
        .get(&artifact.url)
        .call()
        .map_err(|_| Error::Provider)?;
    let mut input = response.into_reader().take(artifact.bytes + 1);
    let mut file = fs::OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(&download)?;
    private_file(&download, false)?;
    let mut hasher = Sha256::new();
    let mut count = 0;
    let mut buffer = [0; 65536];
    loop {
        let n = input.read(&mut buffer)?;
        if n == 0 {
            break;
        }
        count += n as u64;
        if count > artifact.bytes {
            return Err(Error::Provider);
        }
        hasher.update(&buffer[..n]);
        file.write_all(&buffer[..n])?;
    }
    file.sync_all()?;
    if count != artifact.bytes || format!("{:x}", hasher.finalize()) != artifact.sha256 {
        return Err(Error::Provider);
    }
    drop(file);
    let unpacked = stage.path().join("unpacked");
    fs::create_dir(&unpacked)?;
    let archive = fs::File::open(&download)?;
    let reader: Box<dyn Read> = match artifact.compression {
        Compression::Xz => Box::new(xz2::read::XzDecoder::new(archive)),
        Compression::Gzip => Box::new(flate2::read::GzDecoder::new(archive)),
    };
    let installation = unpack(&unpacked, reader, artifact, limits)?;
    let metadata = serde_json::to_vec(&installation).map_err(|_| Error::Record)?;
    let manifest_path = unpacked.join("cantilune-provider.json");
    let mut manifest = fs::OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(&manifest_path)?;
    private_file(&manifest_path, false)?;
    manifest.write_all(&metadata)?;
    manifest.sync_all()?;
    fs::rename(&unpacked, &destination)?;
    Ok(installation)
}

fn validate(artifact: &Artifact, limits: &InstallLimits) -> Result<(), Error> {
    if artifact.id.is_empty()
        || !artifact
            .id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-')
        || artifact.bytes == 0
        || artifact.bytes == u64::MAX
        || artifact.sha256.len() != 64
        || !artifact.sha256.bytes().all(|b| b.is_ascii_hexdigit())
        || !artifact.url.starts_with("https://")
        || limits.timeout_ms == 0
        || limits.expanded_bytes == 0
        || limits.entries == 0
    {
        return Err(Error::Record);
    }
    Ok(())
}

fn unpack(
    root: &Path,
    input: impl Read,
    artifact: &Artifact,
    limits: &InstallLimits,
) -> Result<Installation, Error> {
    let mut archive = tar::Archive::new(input);
    let mut files = std::collections::BTreeMap::new();
    let mut expanded = 0u64;
    for (index, entry) in archive.entries()?.enumerate() {
        if index >= limits.entries {
            return Err(Error::Provider);
        }
        let mut entry = entry?;
        let path = entry.path()?.into_owned();
        if path.is_absolute()
            || path
                .components()
                .any(|c| !matches!(c, Component::Normal(_) | Component::CurDir))
        {
            return Err(Error::Provider);
        }
        let kind = entry.header().entry_type();
        if !kind.is_file() && !kind.is_dir() {
            return Err(Error::Provider);
        }
        expanded = expanded.checked_add(entry.size()).ok_or(Error::Provider)?;
        if expanded > limits.expanded_bytes {
            return Err(Error::Provider);
        }
        let relative = path
            .components()
            .filter_map(|c| match c {
                Component::Normal(s) => s.to_str(),
                _ => None,
            })
            .collect::<Vec<_>>()
            .join("/");
        if relative.is_empty() {
            if kind.is_dir() {
                continue;
            }
            return Err(Error::Provider);
        }
        if relative == "cantilune-provider.json" {
            return Err(Error::Provider);
        }
        let target = root.join(&relative);
        if kind.is_dir() {
            fs::create_dir_all(&target)?;
            continue;
        }
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent)?;
        }
        let mut file = fs::OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&target)?;
        private_file(&target, entry.header().mode()? & 0o111 != 0)?;
        let mut hash = Sha256::new();
        let mut buffer = [0; 65536];
        loop {
            let n = entry.read(&mut buffer)?;
            if n == 0 {
                break;
            }
            hash.update(&buffer[..n]);
            file.write_all(&buffer[..n])?;
        }
        file.sync_all()?;
        files.insert(relative, format!("{:x}", hash.finalize()));
    }
    Ok(Installation {
        artifact: artifact.clone(),
        files,
    })
}

/// Rechecks all installed files before starting any upstream executable.
pub fn verify(root: &Path, expected: &Artifact) -> Result<Installation, Error> {
    if fs::symlink_metadata(root)?.file_type().is_symlink() {
        return Err(Error::Provider);
    }
    let manifest: Installation =
        serde_json::from_slice(&fs::read(root.join("cantilune-provider.json"))?)
            .map_err(|_| Error::Provider)?;
    if manifest.artifact.sha256 != expected.sha256
        || manifest.artifact.id != expected.id
        || manifest.files.is_empty()
    {
        return Err(Error::Provider);
    }
    for (path, hash) in &manifest.files {
        if Path::new(path)
            .components()
            .any(|c| !matches!(c, Component::Normal(_)))
        {
            return Err(Error::Provider);
        }
        let target = root.join(path);
        let canonical = target.canonicalize()?;
        if !canonical.starts_with(root.canonicalize()?) || !target.is_file() {
            return Err(Error::Provider);
        }
        let mut file = fs::File::open(target)?;
        let mut digest = Sha256::new();
        let mut buffer = [0; 65536];
        loop {
            let n = file.read(&mut buffer)?;
            if n == 0 {
                break;
            }
            digest.update(&buffer[..n]);
        }
        if format!("{:x}", digest.finalize()) != *hash {
            return Err(Error::Provider);
        }
    }
    Ok(manifest)
}

fn private_file(path: &Path, executable: bool) -> Result<(), Error> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(
            path,
            fs::Permissions::from_mode(if executable { 0o700 } else { 0o600 }),
        )?;
    }
    #[cfg(not(unix))]
    let _ = (path, executable);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn artifact() -> Artifact {
        llbot_artifact("macos", "aarch64").unwrap()
    }
    fn limits() -> InstallLimits {
        InstallLimits {
            timeout_ms: 1000,
            expanded_bytes: 1024,
            entries: 10,
        }
    }
    fn archive(link: bool, duplicate: bool) -> Vec<u8> {
        let mut builder = tar::Builder::new(Vec::new());
        let mut header = tar::Header::new_gnu();
        header.set_mode(0o755);
        if link {
            header.set_entry_type(tar::EntryType::Symlink);
            header.set_size(0);
            header.set_link_name("/outside").unwrap();
            header.set_cksum();
            builder
                .append_data(&mut header, "escape", std::io::empty())
                .unwrap();
        } else {
            header.set_size(4);
            header.set_cksum();
            builder
                .append_data(&mut header, "bin/engine", &b"test"[..])
                .unwrap();
            if duplicate {
                builder
                    .append_data(&mut header, "bin/engine", &b"evil"[..])
                    .unwrap();
            }
        }
        builder.into_inner().unwrap()
    }
    #[test]
    fn extracts_and_checks_file_inventory_before_launch() {
        let root = tempfile::tempdir().unwrap();
        let manifest = unpack(
            root.path(),
            &archive(false, false)[..],
            &artifact(),
            &limits(),
        )
        .unwrap();
        fs::write(
            root.path().join("cantilune-provider.json"),
            serde_json::to_vec(&manifest).unwrap(),
        )
        .unwrap();
        assert!(verify(root.path(), &artifact()).is_ok());
        fs::write(root.path().join("bin/engine"), b"changed").unwrap();
        assert!(verify(root.path(), &artifact()).is_err());
    }
    #[test]
    fn refuses_links_duplicates_and_expansion_over_budget() {
        for (link, duplicate, budget) in
            [(true, false, 1024), (false, true, 1024), (false, false, 3)]
        {
            let root = tempfile::tempdir().unwrap();
            let mut policy = limits();
            policy.expanded_bytes = budget;
            assert!(unpack(
                root.path(),
                &archive(link, duplicate)[..],
                &artifact(),
                &policy
            )
            .is_err());
        }
    }
    #[test]
    fn catalog_and_install_inputs_refuse_unsupported_or_escaping_values() {
        assert!(llbot_artifact("linux", "aarch64").is_err());
        let mut entry = artifact();
        entry.id = "../outside".into();
        assert!(validate(&entry, &limits()).is_err());
        entry = artifact();
        entry.url = "http://example.com/engine".into();
        assert!(validate(&entry, &limits()).is_err());
    }
}
