---
description: "The Files page of the Web client: editor groups, tabs, folder views, quick open, search, drafts, trash, and a sidebar file tree over the workspace file entities."
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-client-ui-files

English | [中文](README.zh.md)

## Summary

This package renders the Files page and the Files section of the sidebar for the Space directory. Files, open tabs, and closed-tab notices are entities of the workspace domain, served by [`workspace-knowledge`](../workspace-knowledge/README.md); each workspace edit uses a workspace action, so a member and an agent edit the same files under the same approvals.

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

Link local folder keeps files in place. Click a file in the list, grid or linked tree to open it in Orsus. Use the checkbox to select multiple items. Opening a system app requires an explicit action. Writes change the originals. Clients with file handles can also link one file without granting access to its directory. Saving UTF-8 text requests write access and checks for external changes. Conflicts preserve the draft. Unlinking leaves the file intact.

The sidebar and the Files page follow the active conversation's working folder (`uiWorkspace.currentFolder`) in the same frame it changes, displaying a single-line `<folder> · <device>` header with hover path disclosure, kept directory rows (with quiet `Refreshing` or `Offline, last read <time>` status) or a skeleton while connecting, current-device folders first, and other devices in closed per-device groups. Linking a folder or choosing **Use as working folder** calls `uiWorkspace.selectLocation` (opening and announcing a new conversation when the current conversation has already started) without mutating the Space primary mount or reconciling remote devices on the Host disk. Right-click a root or press Shift+F10 to start a session there; the File actions menu includes file linking, creation, copy import and trash.

Click a file once for a replaceable preview tab. Double-click or edit to keep it open. The main folder, linked folders and individual files share the same editor groups. Split views of a linked file share a draft. Closing its last tab prompts to save or discard changes. Linked originals and their drafts stay on this device. Save before quitting.

File actions → Import copies keeps the selected folder and its contents together. The read-only directory picker includes empty folders, even when the selected folder itself is empty. If a scan fails, nothing from that selection is queued. Older file-only pickers omit empty folders and show this limitation. Changes to a copy stay separate. Existing names are kept by default. Only text conflicts offer replacement. Binary uploads require owner or administrator access. The dialog closes after all items are confirmed. Retries skip confirmed items. Cancelling stops the remaining queue. Refresh to check whether the current item was written.

Enable the package as a Web Client plugin on a Host that mounts `workspace-domain` and `workspace-knowledge`, next to [`client-workspace-store`](../client-workspace-store/README.md). The Client entry waits for the `workspaceStore` service and the `workspace` Remote, then registers the `space-files` main panel, the Files section in the sidebar navigation, and a toast stack in the shell overlay. The package has no configuration fields, and the Host entry is inert. Use the shared `FILES_PANEL_ID` export to address the panel from another browser plugin.

| Surface | Behavior |
|---|---|
| Sidebar tree | Folders first, then files by name. A click opens a preview tab, a double click or Enter pins it, F2 renames, Delete asks before moving to the trash, and a row can be dragged onto a folder to move it. New file and New folder name the entry in a row of the tree. The row menu adds New file, New folder, Duplicate, Move to, Copy path, and the folder view; the menu of the empty area adds New file, New folder, Choose folder, Refresh, and Collapse All. |
| Editor groups | Up to three groups, each with its own tab strip and status bar, and a breadcrumb for anything below the root. The folder view lists the root or a folder with filter, sort, list or grid, upload, a New row, and bulk download as one ZIP and trash; `#/files/folder` opens it at the root. Markdown and HTML files open a live preview to the side. Below 1024 px the groups merge into one. A file created in the folder view stays in the view with its row focused; discarding the name returns focus to New. |
| Drafts | Edits stay in the browser until saved. When another writer changes the file meanwhile, the editor shows the disk version and offers Compare, Keep mine, and Reload. A refused save keeps the draft. |
| Tabs | The open tabs of a member are `tab` entities, so a second device shows the same tabs. A delete or rename elsewhere reaches the tab strip through the file list, and a closed tab leaves a notice with a Restore action. |
| Agent writing | While an agent's turn writes a file, the editor names the agent and offers Stop to a member whom the Host would let stop that Session. |
| Trash | A deleted folder or file moves to the Host trash with its subtree and can be restored or deleted for good. A delete refused with bindings lists them and offers Stop and delete. A delete of something open in the member's tabs, or of a file or folder whose files pages reference, says Stop and delete from the start and lists those pages. Moving onto a taken name offers Keep both or Replace, and either one is undone in one step. |

Saving a file whose lines all end in CRLF writes CRLF. One save per file runs at a time: a save asked for meanwhile then writes what was typed since, and is not attempted when the running one is refused. A refusal, an Inbox hand-off, and an unavailable Host each show a toast. The reason texts come from the `file.*` and `undo.*` keys of the dictionary. Without a Space member identity the page says that the Space is not open and offers a retry, and the sidebar section holds only its header; a signed-in guest reads files and changes none. A lost connection keeps the loaded page and its drafts on screen for the local owner. A name the Host reports as taken stays in its field with the error. In a narrow window, opening a file or folder from the sidebar tree closes the drawer. A save or an Undo never overwrites an edit made outside the app: it is refused and the file is read again. Starting another file action takes the earlier Undo notice away, and a dialog opened from the sidebar tree closes the narrow-window drawer.

A viewer sees a view-only bar. With a file open it offers **Request edit access** for that file; a waiting request cannot be sent again, and once approved the file's editor accepts changes and saving. Creating, renaming, moving and deleting stay unavailable.

A folder that cannot be read states why (refused, held by another program, gone, path too long) with a Retry button, and the last listing stays on screen. A sync that leaves entries unread names up to three of them with their reason; their stored records are kept. Dependency and build folders are marked On demand: opening one reads that level only.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

`mount.tsx` registers the dictionaries, the panel, the breadcrumb, the sidebar section, and the toast stack, and binds the runtime that the components read. The sidebar section and the page each request the `file` kind from the store when they mount. File text is read with `workspace.get` and cached per revision. Open folders and the workbench layout are remembered in the browser.

| File | Role |
|---|---|
| [`src/client/mount.tsx`](src/client/mount.tsx) | Registration and runtime binding |
| [`src/client/runtime.tsx`](src/client/runtime.tsx) | Bound services, translator, and toasts |
| [`src/client/store.ts`](src/client/store.ts) | File actions, drafts, and workbench reducers |
| [`src/client/data.ts`](src/client/data.ts) | Pure helpers over the file list |
| [`src/client/kinds.ts`](src/client/kinds.ts) | Entity types of `file`, `tab`, and `notice` |
| [`src/client/Files.tsx`](src/client/Files.tsx), [`Group.tsx`](src/client/Group.tsx), [`Editor.tsx`](src/client/Editor.tsx), [`FolderView.tsx`](src/client/FolderView.tsx) | The workbench |
| [`src/client/Explorer.tsx`](src/client/Explorer.tsx), [`FilesSidebar.tsx`](src/client/FilesSidebar.tsx) | The sidebar tree |
| [`src/client/working-folder.tsx`](src/client/working-folder.tsx) | Conversation working-folder synchronization, kept listings, and device grouping helpers |
| [`src/client/Extra.tsx`](src/client/Extra.tsx), [`dialogs.tsx`](src/client/dialogs.tsx) | Search, upload, review, trash, and dialogs |
| [`src/client/locales.ts`](src/client/locales.ts) | English and Chinese copy |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Workspace knowledge](../workspace-knowledge/README.md) — the `file`, `tab`, and `notice` kinds and their actions.
- [Workspace store](../client-workspace-store/README.md) — the entity cache and `act`.
- [Experimental packages](../README.md) — incubation status and publication policy.

-----

<a id="model-experience"></a>
## Model Experience

None, as this browser plugin registers no model-facing input. Agents change the same files through the workspace actions of the Host.

#### KV Cache effect

None.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **File limits** — the editor accepts up to 1.5 MB of text. Images, PDF, Office documents, audio and video use read-only viewers when the reader provides the required data.
- **Page reload** — unsaved drafts are held in memory and are lost on reload.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
