---
description: "Docs, files, editor tabs, notices, and doc comments as entity kinds of the workspace domain, backed by the Space ledger and the Space's mounted directory."
kind: "package-reference"
---

# @moonweaveai/cantilune-experimental-workspace-knowledge

English | [中文](README.zh.md)

## Summary

This package registers the knowledge kinds `doc`, `file`, `tab`, `notice`, and `comment` on the workspace domain, with the design lab's doc, file, tab, notice, and comment actions. A member and an agent run the same actions through `workspace.act`, and each action writes an activity row with its undo. Docs and comments are views of Space ledger pages and comments. Files are the entries of the Space's mounted directory, with ids that survive rename and move and a restorable trash.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Mount the package after `workspace-domain`, with `ctx.storageDomain` and `ctx.spaceRegistry`. The organization profile mounts it. Files need `ctx.workspaceRegistry` and a Space that mounts a directory on this Host.

```yaml
- name: '@moonweaveai/cantilune-experimental-workspace-knowledge'
  config:
    maxInlineBytes: 1500000
    fileScanLimit: 5000
    trashDirectory: .dsh-trash
```

`maxInlineBytes` is the largest text file that `get` serves and `writeFile` and `createFile` accept. `fileScanLimit` is the most entries one `syncFiles` run adopts. `trashDirectory` is the hidden directory inside the mounted directory that holds deleted files; it must be one name that starts with a dot.

### Kinds

| Kind | Entity fields | Source |
|---|---|---|
| `doc` | `title`, `kind` (`page`, `db`, `folder`), `parent`, `order`, `fav`, `icon`, `agent`, `mentions`, `shares`, `trashed*`, `updated`, `by`; `body` in `get` | Space pages that are prose, folders, or databases |
| `file` | `name`, `kind`, `parent`, `size`, `mod`, `by`, `trashed*`; `body` of a text file in `get` | the `file` table and the mounted directory |
| `tab` | `fileId`, `owner`, `title` (the file's current name) | the `tab` table; each member lists only their own |
| `notice` | `kind`, `text`, `target`, `at` | the `notice` table; each member lists only their own |
| `comment` | `on` (`doc`, `task`, or `goal`), `by`, `text`, `at`, `edited`, `resolved`, `anchor`, `detached`, `parent` | Space comments on readable pages; the `goal_comment` table for goals |
| `attachment` | `on` (`doc`, `task`, or `goal`), `name`, `size`, `by`, `at` | the `attachment` table |

A `list` omits `body`; a `get` and the patches of the change stream carry it. Titles are plain strings.

### Actions

| Action | Authority | Notes |
|---|---|---|
| `createDoc`, `renameDoc`, `moveDoc`, `setDocIcon`, `writeDoc`, `unshareDoc` | routine | `writeDoc` takes the head revision it read and refuses a stale one |
| `deleteDoc`, `restoreDoc` | routine | The subtree is trashed and restored together |
| `shareDoc`, `purgeDoc` | sensitive | An agent that is not Full asks the Space owners and admins |
| `createFile`, `renameFile`, `moveFile`, `writeFile`, `restoreFile`, `uncreateFile` | routine | `uncreateFile` is the undo of `createFile` |
| `deleteFile` | routine | Open tabs are bindings; `force` closes them and notifies their owners |
| `purgeFile` | sensitive | Removes a trashed subtree's bytes for good; it has no undo |
| `syncFiles`, `openTab`, `closeTab`, `dismissNotice` | routine, silent | No activity row and no undo; a read-only member may run them |
| `createComment`, `editComment`, `resolveComment`, `deleteComment`, `addAttachment`, `deleteAttachment` | routine | A deleted comment cannot be restored, so `deleteComment` has no undo |
| `reanchorComments` | routine, silent | Moves a doc comment's anchor to where its quote now sits, or marks it `detached`; fails with `comment.no-change` when nothing moved |

<a id="understand-the-implementation"></a>
## Understand the implementation

The ledger owns doc and comment data, so the actions call `createPage`, `updatePage`, `movePage`, `trashPage`, `untrashPage`, `share`, `revoke`, `appendRevision`, and the comment calls. A doc's revision is the page's `updatedAt` in milliseconds, so every ledger change moves it, including changes made outside this package. `deleteDoc` trashes the page and every active doc below it and records the subtree root and the deleting principal in the `doc_trash` table; `restoreDoc` restores the pages that name the root. A page trashed elsewhere restores alone.

Files live in the `workspace_knowledge` storage domain (version 1). A `file` row holds a stable id, the parent id, and the name; the path is derived from the parent chain, so renaming a folder changes one row. `syncFiles` walks the mounted directory, adopts new entries with new ids, updates size and modification time, and drops rows whose entry vanished, together with their tabs. It skips `.git`, `node_modules`, the trash directory, symbolic links, and names with characters the lab rejects. File actions run one at a time per Host. A rename or move refuses a destination that exists on disk but is not tracked, and every write refuses a path that became a symbolic link.

`deleteFile` moves the subtree into `<trashDirectory>/<slot>/<name>` and marks its rows. A descendant trashed earlier keeps its own slot. `restoreFile` moves the root back and refuses when the parent is trashed, the name is taken, or the bytes are gone. Tabs and notices are side effects of a delete, so the action returns them as `effects`: they are published but an undo does not check them, and a later dismissal of a notice never makes the undo stale.

Undo uses the workspace domain's inverse actions. The inverse of `createDoc` is `deleteDoc`, of `createFile` is `uncreateFile`, and of a share that widened a grant is the earlier share. An undo refuses with `undo.changed-since` when a touched entity moved on.

<a id="further-exploration"></a>
## Further Exploration

- [Workspace domain](../workspace-domain/README.md) — the actions, authority, activity, undo, and change stream these kinds register on.
- [Space](../../workspace/space/README.md) — the ledger that owns pages, revisions, grants, and comments.
- [Workspace](../../workspace/workspace/README.md) — the registry that resolves a Space's mounted directory.

<a id="model-experience"></a>
## Model Experience

Indirectly, through the Space ledger and the mounted directory, which log their own model-visible changes; the package adds no model input.

#### KV Cache effect

Independent; the package contributes nothing to a model request, so it cannot change prefix reuse.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Goals.** A goal comment or attachment names its goal by id; this package does not check that the goal exists.
- **Doc references to files.** A doc refers to a file by the text `dsh-file:<file id>`; the editor must write that text for a file mention to count.
- **Share authority.** `shareDoc` is sensitive for every agent, including one that does not widen access.
- **Purge action names.** Docs and files purge through `purgeDoc` and `purgeFile`; other areas register their own purges.
- **Disk changes.** A change made outside the Host appears after the next `syncFiles`; there is no watcher.
- **One directory per Space.** Files use the Space's legacy mounted directory, not each linked mount.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
