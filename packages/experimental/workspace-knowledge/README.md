---
description: "Docs, files, editor tabs, notices, and doc comments as entity kinds of the workspace domain, backed by the Space ledger and the Space's mounted directory."
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-workspace-knowledge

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
- name: '@moonweaveai/orsus-experimental-workspace-knowledge'
  config:
    maxInlineBytes: 1500000
    fileScanLimit: 5000
    unwalkedFolders: [node_modules, .venv, venv, dist, build, target, out, .next, __pycache__]
    trashDirectory: .orsus-trash
```

`maxInlineBytes` is the largest text file that `get` serves and `writeFile` and `createFile` accept. `fileScanLimit` is the most entries one `syncFiles` run adopts. `trashDirectory` is the hidden directory inside the mounted directory that holds deleted files; it must be one name that starts with a dot. `unwalkedFolders` names dependency and build folders (the default also covers `.nuxt`, `.output`, `.turbo`, `.cache`, `.gradle`, tool caches, `Pods` and `DerivedData`). `syncFiles` lists such a folder and marks it `unwalked` but reads its contents only when called with that folder's id, one level at a time; rows already stored below it are kept.

An entry that cannot be read (refused, held by another program, gone during the walk, a name that is not valid Unicode, a path that is too long) costs only itself: its stored rows are kept, the rest of the folder is reconciled, and the action's value names it under `problems` with a `reason`. Each Space has its own queue, so a slow drive delays only its own Space.

### Kinds

| Kind | Entity fields | Source |
|---|---|---|
| `doc` | `title`, `kind` (`page`, `db`, `folder`), `parent`, `order`, `fav`, `icon`, `agent`, `mentions`, `shares`, `trashed*`, `updated`, `by`; `body` in `get` | Prose pages, folders and databases, excluding internal indexes and resident persona pages |
| `file` | `name`, `kind`, `parent`, `size`, `mod`, `by`, `trashed*`; `body` of a text file in `get` | the `file` table and the mounted directory |
| `tab` | `fileId`, `owner`, `title` (the file's current name) | the `tab` table; each member lists only their own |
| `notice` | `kind`, `text`, `target`, `at` | the `notice` table; each member lists only their own |
| `comment` | `on` (`doc`, `task`, or `goal`), `by`, `text`, `at`, `edited`, `resolved`, `anchor`, `detached`, `parent` | Space comments on readable pages; the `goal_comment` table for goals |
| `attachment` | `on` (`doc`, `task`, or `goal`), `name`, `size`, `by`, `at` | the `attachment` table |

A `list` omits `body`; a `get` and the patches of the change stream carry it. Titles are plain strings. A Space change announces only the docs, comments, and file-access entries whose revision or content differs from the last announcement; a change of members, grants, or page audience announces all of them again.

### Actions

| Action | Authority | Notes |
|---|---|---|
| `createDoc`, `renameDoc`, `moveDoc`, `setDocIcon`, `writeDoc`, `unshareDoc` | routine | `writeDoc` takes the head revision it read and refuses a stale one |
| `appendDocSources` | routine | Append 1–100 `{sourceUrl, text}` entries to page `id`. Only new HTTP(S) links are added. The result reports `added`, `skipped` and `headRevisionId`. A replay with no new sources leaves the revision unchanged. |
| `deleteDoc`, `restoreDoc` | routine | The subtree is trashed and restored together |
| `shareDoc`, `setDocAccess`, `purgeDoc` | sensitive | An agent that is not Full asks the Space owners and admins. `setDocAccess` lets only the listed people open a page, or lets it follow its parent and the Space again; below a restricted page it refuses. Undoing a restriction also sets back the share list entries it added or widened |
| `createFile`, `renameFile`, `moveFile`, `writeFile`, `restoreFile`, `uncreateFile` | routine | `uncreateFile` is the undo of `createFile` |
| `deleteFile` | routine | Open tabs are bindings; `force` closes them and notifies their owners |
| `purgeFile` | sensitive | Removes a trashed subtree's bytes for good; it has no undo |
| `syncFiles`, `openTab`, `closeTab`, `dismissNotice` | routine, silent | No activity row and no undo; a read-only member may run them |
| `createComment`, `editComment`, `resolveComment`, `deleteComment`, `addAttachment`, `deleteAttachment` | routine | A deleted comment cannot be restored, so `deleteComment` has no undo |
| `reanchorComments` | routine, silent | Moves a doc comment's anchor to where its quote now sits, or marks it `detached`; fails with `comment.no-change` when nothing moved |

The browser-safe entry `@moonweaveai/orsus-experimental-workspace-knowledge/db-columns` exports `DEFAULT_DB_SCHEMA`, the columns of a database that stores none of its own. Custom properties include email and phone values stored as text. Public URL previews report explicit framing restrictions with the page metadata.

`reorderDbRows` stores a new row order and can be undone. Link previews refuse local and private addresses. A name that a VPN answers from `198.18.0.0/15` is fetched only for a link a person pastes or reloads, or with the VPN permission of this computer.

<a id="understand-the-implementation"></a>
## Understand the implementation

The ledger owns doc and comment data, so the actions call `createPage`, `updatePage`, `movePage`, `trashPage`, `untrashPage`, `share`, `revoke`, `appendRevision`, and the comment calls. An agent without a directory entry in the Space has its page access checked as the Space owner, while its revisions and comments name the agent; it edits and deletes only its own comments. A doc's revision is the page's `updatedAt` in milliseconds, so every ledger change moves it, including changes made outside this package. `deleteDoc` trashes the page and every active doc below it and records the subtree root and the deleting principal in the `doc_trash` table; `restoreDoc` restores the pages that name the root. A page trashed elsewhere restores alone.

Files live in the `workspace_knowledge` storage domain (version 1). Its `doc_template` table holds the page templates a Space shares and `doc_revision_name` the names members gave page versions; a store written without these tables opens unchanged. A `file` row holds a stable id, the parent id, and the name; the path is derived from the parent chain, so renaming a folder changes one row. `syncFiles` walks the mounted directory, adopts new entries with new ids, updates size and modification time, and drops rows whose entry vanished, together with their tabs. It skips `.git`, `node_modules`, the trash directory, symbolic links, and names with characters the lab rejects. File actions run one at a time per Host. A rename or move refuses a destination that exists on disk but is not tracked, and every write refuses a path that became a symbolic link.

A filesystem write or edit by a Space agent marks the file it names with `writing` until that turn ends, then with `written` and the text the file had before; `writing` lives in Host memory; each landed write is also stored in the `agent_write` table, so `written` returns after a restart, and a finished write names its agent in `by`. The mark is dropped once the file no longer holds what the agent left, or someone else writes, creates, renames, moves or trashes it. `stopFileWriter` cancels the writing turn and applies the rule of the Session's own stop action (`mayStopSession` of `@moonweaveai/orsus-space`, for a subagent also in its parent, and no stop when the Session's owner refuses to open it); an agent is always refused. A file being written carries `stoppable` only for a member who passes that rule. `file_access` reports the calling member as `viewer` when their Space role is guest, and the workspace domain refuses their actions with `act.viewer`. Deleting a Space template keeps it hidden so `restoreDocTemplate` returns it unchanged. Undoing a template change also removes the properties and database views it added and returns the default to the template that had it.

A guest writes a file only after an approved edit request for it. Edit requests for pages, Sessions and files reach the owners and admins as Inbox items when the Inbox is mounted, and the requester gets the outcome there. Public-link visitor comments appear as `comment` entities with `publicVisitor: true` that nobody can edit or resolve; an agent reads their text after a line marking it as untrusted outside content, and cannot delete them.

`deleteFile` moves the subtree into `<trashDirectory>/<slot>/<name>` and marks its rows. A descendant trashed earlier keeps its own slot. `restoreFile` moves the root back and refuses when the parent is trashed, the name is taken, or the bytes are gone. Tabs and notices are side effects of a delete, so the action returns them as `effects`: they are published but an undo does not check them, and a later dismissal of a notice never makes the undo stale.

Undo uses the workspace domain's inverse actions. The inverse of `createDoc` is `deleteDoc`, of `createFile` is `uncreateFile`, and of a share that widened a grant is the earlier share. An undo refuses with `undo.changed-since` when a touched entity moved on. Before an Undo of a write or creation changes anything it compares the file on disk with what that action left, and refuses with `file.changed-outside` when they differ; `writeFile` does the same when given `expectedBody`, which the editor sends. An Undo that would remove a new folder which now holds anything, added inside or outside Orsus, refuses with `file.folder-not-empty`. A file whose bytes are not UTF-8 is never overwritten (`file.not-utf8`), a replaced file keeps its mode, and a stored Undo of a write that does not say which text it may overwrite is refused (`file.undo-unverifiable`).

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
