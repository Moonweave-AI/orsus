---
description: "The Files page of the Web client: editor groups, tabs, folder views, quick open, search, drafts, trash, and a sidebar file tree over the workspace file entities."
kind: "package-reference"
---

# @moonweaveai/cantilune-experimental-client-ui-files

English | [中文](README.zh.md)

## Summary

This package renders the Files page and the Files section of the sidebar for the Space directory. Files, open tabs, and closed-tab notices are entities of the workspace domain, served by [`workspace-knowledge`](../workspace-knowledge/README.md); every change is one workspace action, so a member and an agent edit the same files under the same approvals.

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

Enable the package as a Web Client plugin on a Host that mounts `workspace-domain` and `workspace-knowledge`, next to [`client-workspace-store`](../client-workspace-store/README.md). The Client entry waits for the `workspaceStore` service and the `workspace` Remote, then registers the `space-files` main panel, the Files section in the sidebar navigation, and a toast stack in the shell overlay. The package has no configuration fields, and the Host entry is inert.

| Surface | Behavior |
|---|---|
| Sidebar tree | Folders first, then files by name. A click opens a preview tab, a double click or Enter pins it, F2 renames, Delete asks before moving to the trash, and a row can be dragged onto a folder to move it. The context menu adds New file, New folder, Duplicate, Move to, Copy path, and the folder view. |
| Editor groups | Up to three groups, each with its own tab strip, breadcrumb, and status bar. Markdown and HTML files open a live preview to the side. Below 1024 px the groups merge into one. |
| Drafts | Edits stay in the browser until saved. When another writer changes the file meanwhile, the editor shows the disk version and offers Compare, Keep mine, and Reload. A refused save keeps the draft. |
| Tabs | The open tabs of a member are `tab` entities, so a second device shows the same tabs. A delete or rename elsewhere reaches the tab strip through the file list, and a closed tab leaves a notice with a Restore action. |
| Trash | A deleted folder or file moves to the Host trash with its subtree and can be restored or deleted for good. A delete refused with bindings lists them and offers Stop and delete. |

A refusal, an Inbox hand-off, and an unavailable Host each show a toast. The reason texts come from the `file.*` and `undo.*` keys of the dictionary.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

`mount.tsx` registers the dictionaries, the panel, the breadcrumb, the sidebar section, and the toast stack, and binds the runtime that the components read. The sidebar section and the page each request the `file` kind from the store when they mount. File text is read with `workspace.get` and cached per revision. Open folders, the workbench layout, and the sidebar state are remembered in the browser.

| File | Role |
|---|---|
| [`src/client/mount.tsx`](src/client/mount.tsx) | Registration and runtime binding |
| [`src/client/runtime.tsx`](src/client/runtime.tsx) | Bound services, translator, and toasts |
| [`src/client/store.ts`](src/client/store.ts) | File actions, drafts, and workbench reducers |
| [`src/client/data.ts`](src/client/data.ts) | Pure helpers over the file list |
| [`src/client/kinds.ts`](src/client/kinds.ts) | Entity types of `file`, `tab`, and `notice` |
| [`src/client/Files.tsx`](src/client/Files.tsx), [`Group.tsx`](src/client/Group.tsx), [`Editor.tsx`](src/client/Editor.tsx), [`FolderView.tsx`](src/client/FolderView.tsx) | The workbench |
| [`src/client/Explorer.tsx`](src/client/Explorer.tsx), [`FilesSidebar.tsx`](src/client/FilesSidebar.tsx) | The sidebar tree |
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

- **Binary files** — images open as previews only; the editor does not open files above 5 MB.
- **Page reload** — unsaved drafts are held in memory and are lost on reload.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
