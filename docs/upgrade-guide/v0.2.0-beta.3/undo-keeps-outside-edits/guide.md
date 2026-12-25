---
kind: upgrade-guide
description: "Undo, file saves and forwarding refuse instead of overwriting outside edits or leaving partial copies."
---

# Undo no longer overwrites later edits

English | [中文](guide.zh.md)

## Change

Undo of a file write or file creation is refused with `file.changed-outside` when the file or folder on disk no longer holds what that action left. An Undo that would remove a new folder which now holds anything, added inside or outside Orsus, is refused with `file.folder-not-empty`. `writeFile` accepts an optional `expectedBody` and refuses the same way. `createFile` with `upsert` over a file the list does not yet track keeps its text for Undo, and refuses with `file.exists` when that text cannot be kept (not a text file, or larger than `maxInlineBytes`). Overwriting a file whose bytes are not UTF-8 is refused (`file.not-utf8`). A stored Undo of a write without `expectedBody` is refused (`file.undo-unverifiable`). `workspace/undo` returns the status and reason of a refused inverse action instead of `undo.blocked`. Restoring a `before-restore` point is refused with the new reason `changed` when files were edited after that restore. `forwardMessage` refuses a conversation the sender can read but no longer belongs to, and leaves no copy when any copy fails. A Session without a title is named with an empty title in edit requests.

## Migration

No step is needed for saved data; a write saved by an earlier build can no longer be undone and must be reverted by hand. A client that matches `undo.blocked` must also handle the inverse action's reason keys. A client that switches on the restore refusal reason must handle `changed`. A client that shows the title of an access request must word an empty Session title itself.
