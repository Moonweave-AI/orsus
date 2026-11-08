use cantilune_message_store::source_snapshot::SourceSnapshot;
use rusqlite::{Connection, OpenFlags};
use std::fs;

#[test]
fn reads_new_wal_rows_without_restarting_writer_or_changing_source_files() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("messages.db");
    let writer = Connection::open(&path).unwrap();
    writer.execute_batch("PRAGMA key='fixture-only'; PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE messages(id INTEGER PRIMARY KEY); INSERT INTO messages VALUES(1);").unwrap();
    for expected in 1..=2 {
        if expected == 2 {
            writer
                .execute("INSERT INTO messages VALUES(2)", [])
                .unwrap();
        }
        let paths = [
            path.clone(),
            root.path().join("messages.db-wal"),
            root.path().join("messages.db-shm"),
        ];
        let before: Vec<_> = paths.iter().map(|p| fs::read(p).unwrap()).collect();
        let snapshot = SourceSnapshot::capture(&path).unwrap();
        let private_path = snapshot.path().to_path_buf();
        assert!(!private_path.with_file_name("source.db-shm").exists());
        let reader =
            Connection::open_with_flags(&private_path, OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
        reader
            .execute_batch("PRAGMA key='fixture-only'; PRAGMA query_only=ON;")
            .unwrap();
        let count: i64 = reader
            .query_row("SELECT count(*) FROM messages", [], |row| row.get(0))
            .unwrap();
        assert_eq!(count, expected);
        drop(reader);
        drop(snapshot);
        assert!(!private_path.exists());
        let after: Vec<_> = paths.iter().map(|p| fs::read(p).unwrap()).collect();
        assert_eq!(before, after);
    }
}

#[test]
fn refuses_missing_sources_and_directories() {
    let root = tempfile::tempdir().unwrap();
    assert!(SourceSnapshot::capture(&root.path().join("missing.db")).is_err());
    assert!(SourceSnapshot::capture(root.path()).is_err());
}

#[cfg(unix)]
#[test]
fn refuses_database_and_wal_symlinks() {
    let root = tempfile::tempdir().unwrap();
    let source = root.path().join("source.db");
    fs::write(&source, b"fixture").unwrap();
    let link = root.path().join("link.db");
    std::os::unix::fs::symlink(&source, &link).unwrap();
    assert!(SourceSnapshot::capture(&link).is_err());
    std::os::unix::fs::symlink(&source, root.path().join("source.db-wal")).unwrap();
    assert!(SourceSnapshot::capture(&source).is_err());
}

#[test]
fn scans_numbered_message_shards_without_requesting_search_or_resource_keys() {
    use cantilune_message_store::wechat::is_message_shard;
    for name in ["message_0.db", "message_12.db"] {
        assert!(is_message_shard(name));
    }
    for name in [
        "message_fts.db",
        "message_resource.db",
        "message_.db",
        "message_0.db-wal",
        "other_0.db",
    ] {
        assert!(!is_message_shard(name));
    }
}
