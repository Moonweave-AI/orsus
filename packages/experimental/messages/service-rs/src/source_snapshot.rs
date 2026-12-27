//! Isolated database and WAL copies. SQLite never opens the live source or its shared-memory index.
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

/// Identity, length and modification time of one regular file.
#[derive(Clone, PartialEq)]
pub(crate) struct Stamp {
    length: u64,
    modified: SystemTime,
    #[cfg(unix)]
    identity: (u64, u64),
}

fn stamp(path: &Path) -> io::Result<Option<Stamp>> {
    let metadata = match fs::symlink_metadata(path) {
        Ok(value) => value,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error),
    };
    if !metadata.is_file() || metadata.file_type().is_symlink() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "source_file_required",
        ));
    }
    Ok(Some(Stamp {
        length: metadata.len(),
        modified: metadata.modified()?,
        #[cfg(unix)]
        identity: {
            use std::os::unix::fs::MetadataExt;
            (metadata.dev(), metadata.ino())
        },
    }))
}

/// Observes a database and its WAL without opening either file.
pub(crate) fn database_stamp(source: &Path) -> io::Result<[Option<Stamp>; 2]> {
    Ok([stamp(source)?, stamp(&wal_path(source))?])
}

fn wal_path(source: &Path) -> PathBuf {
    let mut name = source.as_os_str().to_os_string();
    name.push("-wal");
    PathBuf::from(name)
}

/// Attempts for a source that the running client changes during the copy.
const COPY_ATTEMPTS: usize = 5;
const COPY_RETRY: std::time::Duration = std::time::Duration::from_millis(40);

/// Removes private encrypted copies when the last source query finishes.
pub struct SourceSnapshot {
    directory: tempfile::TempDir,
    database: PathBuf,
}

impl SourceSnapshot {
    /// Copies the database and optional WAL, refusing sources that keep changing during every bounded attempt.
    /// The source shared-memory file is neither copied nor opened.
    pub fn capture(source: &Path) -> io::Result<Self> {
        let mut attempt = 1;
        loop {
            match Self::copy(source) {
                Err(error)
                    if error.kind() == io::ErrorKind::WouldBlock && attempt < COPY_ATTEMPTS =>
                {
                    attempt += 1;
                    std::thread::sleep(COPY_RETRY);
                }
                result => return result,
            }
        }
    }

    fn copy(source: &Path) -> io::Result<Self> {
        let wal = wal_path(source);
        let before = database_stamp(source)?;
        if before[0].is_none() {
            return Err(io::Error::new(io::ErrorKind::NotFound, "source_missing"));
        }
        let directory = tempfile::Builder::new().prefix("orsus-source-").tempdir()?;
        let database = directory.path().join("source.db");
        fs::copy(source, &database)?;
        if before[1].is_some() {
            fs::copy(&wal, directory.path().join("source.db-wal"))?;
        }
        if before != database_stamp(source)? {
            return Err(io::Error::new(io::ErrorKind::WouldBlock, "source_changed"));
        }
        Ok(Self {
            directory,
            database,
        })
    }

    /// Returns the private database path while retaining ownership of its directory.
    pub fn path(&self) -> &Path {
        debug_assert_eq!(self.database.parent(), Some(self.directory.path()));
        &self.database
    }
}
