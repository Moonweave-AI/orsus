---
kind: upgrade-guide
description: "Renaming and uploading in a workspace no longer overwrite an existing file unless the caller asks for it."
---

# Renaming and uploading keep an existing file

English | [中文](guide.zh.md)

## Change

- `workspaceFiles.renameEntry` refuses a destination that exists with `workspace-file/already-exists`. Changing only the letter case of a name still works.
- `workspaceFiles.uploadBytes` refuses an existing file with the same code. Its payload accepts `replace: true` to overwrite the file.
- The Files tab beside a chat asks what to do with files whose names are taken: replace them, keep both under a numbered name, or cancel.

## Migration

1. A client that uploads over an existing file on purpose sends `replace: true`. Any other client reports `workspace-file/already-exists` or chooses another name.
2. A client that renames onto an existing path deletes the old file first.
