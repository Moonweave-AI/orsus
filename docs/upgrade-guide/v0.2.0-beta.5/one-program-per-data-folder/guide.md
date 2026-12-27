---
kind: upgrade-guide
description: "A second Orsus program on the same data folder, such as `orsus web` beside the desktop app, now fails to start instead of sharing the database."
---

# Run one Orsus program per data folder

English | [中文](guide.zh.md)

## Change

Before, the desktop app and `orsus web` could run at once on one data folder. Each kept its own view of `storages/orsus.sqlite`, so they could overwrite each other's records. Now the first program takes the database, and a second one waits `ownerWaitMs` (8 seconds) and fails to start, naming the holder and its process id. `storages/` also gains `orsus.sqlite.owner-lock`, `orsus.sqlite.owner.json` and saved copies in `orsus.sqlite.backups/`.

## Migration

1. Close one of the two programs, or keep using the one that holds the folder.
2. To run two at once on purpose, give the second its own data folder with `ORSUS_HOME`.
3. To change how many copies are saved or how often, set `backupKeep` or `backupIntervalMs` (`0` saves none) in the `config` of `@moonweaveai/orsus-storage-sqlite`.
4. Verify by starting the second program: it says which program holds the folder.
