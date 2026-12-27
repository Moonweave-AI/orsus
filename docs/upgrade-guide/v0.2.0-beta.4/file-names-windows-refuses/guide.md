---
kind: upgrade-guide
description: "Files refuses names that Windows cannot store, on every system."
---

# Rename files whose names Windows refuses

English | [中文](guide.zh.md)

## Change

Before, Files on macOS and Linux accepted names that Windows cannot store. Now creating, renaming, moving or importing to such a name is refused on every system. Refused are `CON`, `PRN`, `AUX`, `NUL`, `COM1` to `COM9` and `LPT1` to `LPT9` with or without an extension, and names that end in a dot or a space. Existing files keep their names and still open.

## Migration

1. Change scripts, automations and agent instructions that create such names, for example `aux.md` to `aux-notes.md`.
2. Rename existing files with such names if the folder is also used on Windows.
3. Verify by creating the new name in Files.
