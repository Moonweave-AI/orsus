---
kind: upgrade-guide
description: "Workspace project listing and file adoption require an explicit authorized actor."
---

# Linked project access

English | [中文](guide.zh.md)

## Change

The workspace `project` and `adopt` Remote requests now require `actorId`. Direct project access requires a current space owner or administrator and an active mount served by this host. Sharing an adopted page does not grant access to neighboring source files. Merely linking or browsing a project no longer needs file adoption.

`saveProject` now records each save as a Data Tree edit, so the Host must mount `@moonweaveai/cantilune-data-files`; its file and history budgets apply. Paths containing a backslash or the reserved `.cantilune-data-trash-` name are refused. A save that cannot be completed or confirmed can fail with `space-project/save-failed`.

## Migration

1. Pass the actual acting person's `actorId` to existing `project` and `adopt` requests; do not substitute a privileged identity.
2. Use `browseProject({ spaceId, mountId, actorId, relativePath })` for direct directory children. An empty path selects the linked root. Preserve the returned truncation state.
3. Open files with `readProject`; keep its `digest` with the editor draft. Send it as `expectedDigest` to `saveProject`, and retain the draft on `space-project/conflict`. These operations create no workspace page.
4. Keep `adopt` only for an explicit single-file page reference. Check that browsing leaves the page count unchanged, removed members cannot read project files, and a stale save leaves external changes intact. The [controller reference](../../../../packages/api/space-controller/README.md) describes content limits and media support.
5. Handle `space-project/save-failed`: keep the draft. `details.outcome: 'absent'` means the text was not saved; show the error message. For `'unknown'`, report the save as unconfirmed and have the user check the file and its history before saving again.
