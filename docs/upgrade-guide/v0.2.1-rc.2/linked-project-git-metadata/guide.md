---
kind: upgrade-guide
description: "Linked-project saves and data operations refuse to change Git metadata."
---

# Linked projects refuse Git metadata writes

English | [中文](guide.zh.md)

## Change

- The `space` Remote refuses to save a linked-project file, save or restore a mounted page, or delete its original when the requested or resolved path is Git metadata: `.git` and the spellings filesystems treat as it. It fails with `space-project/invalid-path` and `details.reason: 'repository-metadata'`; `readProject` reports such files as not writable.
- `dataApply` and Agent data tools using the linked-files source reject the same edits, creation, moves, renames, and deletion with `forbidden`. Reads are unaffected.

Earlier releases let a mount writer change such files through some of these operations.

## Migration

1. Change repository metadata with Git or another tool outside the product's file operations.
2. If your client handles `space-project/invalid-path`, show the user that nothing was saved when `details.reason` is `repository-metadata`.
3. Confirm that saving an ordinary project file still succeeds.
