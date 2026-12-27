---
description: "Open, edit, comment on, share, move, and trash the workspace's documents in a Docs main panel."
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-client-ui-docs

English | [中文](README.zh.md)

## Summary

This browser plugin serves the Docs main panel over the workspace store's `doc` and `comment` kinds. A member opens a page, edits its title, icon, and body in the block editor, anchors comments to selected text, shares it with people and agents, moves it, and restores or permanently deletes it from the trash. The Host entry adds no behavior.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## Use this package

Mount the `/client` entry in a Web composition that has slots, locale, layout, breadcrumbs, the workspace store, and Space members. It registers the sidebar page tree (branches start closed and the open page's branch is revealed), the `docs` main panel, its top-bar actions, its breadcrumbs, and `uiSpaceDocsOpener`. With that service present, opening a page from the Space tree shows documents in this panel; other pages stay in the Space panel. When the Space panel provides `uiSpaceShowPage`, the tree highlights the open document.

### Pages and saving

The body is stored as Markdown and edited as blocks. Typing is written once after a 350 ms pause with the revision it was typed on. If the Host refuses the revision, the page shows a conflict bar that names who saved, taken from the page's activity; Reload gives up the typed text and reads the Host's. Refused or failed text stays with its own page across page changes: opening that page shows it with the conflict bar or Retry, and closing the window while any text is unconfirmed asks first. When a page the member has left could not be saved, a notice on the page shown now names it and offers to open it. Deleting a page for good drops its unconfirmed text. Duplicating a page copies its unconfirmed text when it has some, otherwise its stored text; a duplicated database keeps its description the same way. The page tree shows no create, row-action or trash controls to a guest or before a Space member signs in. While the change stream is down the page shows an offline bar that can be closed; edits are kept and saved after the reconnect. A lost connection keeps the loaded page on screen for the local owner. The top bar shows `Saved` at rest, then the comments button, Share, and the page menu, ahead of the Ask launcher. The page menu adds or removes the page from favorites and lists the favorite pages. The breadcrumb path starts with `Space`, followed by the page's ancestors.

A paragraph with `[text](dsh-file:<id>)`, `[name](mention:<principal id>)`, `[title](page:<id>)`, or `[text](https://…)` links is shown read-only with file chips, mention chips, doc links, and external links. `> [!note] text` is a callout and consecutive `|` lines are a read-only table; both are written back unchanged.

### Comments

Selecting text in the editor sets the anchor of the next comment. Commented text is highlighted, and a count after its paragraph opens the panel. Comments keep their anchor through edits, also when the text moves to another block; a comment whose text was removed is shown as detached. Each comment's menu offers reply, resolve or reopen, edit, and delete. The comments panel opens docked beside the page at full height and can be unpinned to float over it.

### Share, move, and trash

Share lists people and agents with access and sets view or edit. General access decides who else opens the page: only the people listed, every Space member, or anyone with a public link. A public link opens one published version read-only for 7 days, 30 days, or until it is revoked, and only a Space owner publishes one. **Allow comments**, off unless chosen, lets visitors without an account comment on that link; their comments carry a **Public visitor** label and members can only delete them. A member without the right to share sees the list without controls. Move cannot choose the page or its own sub-pages. Delete lists the sub-pages and linking pages first. Trash restores a page, or permanently deletes one or all after a confirmation.

An empty page offers Meeting notes, Task list, and Database starters.

### Version history and import

Each save is a version. The history lists who changed how many blocks, shows the text a version removed and added, and filters by named versions or by agents. A member who may edit names a version, restores one as a new version, or undoes a single agent change; the undo is refused when later edits touched the same blocks.

Import reads one Markdown, TXT or CSV file of up to 2 MB: text becomes a page, and a CSV with a `title` or `name` column and at least one row becomes a database.

Pasted bookmarks request titles, icons and summaries through the Host. Generic web embeds keep the source link visible when the site restricts framing or the preview is unavailable.

Embed blocks do not frame `localhost`, `.local` or `.internal` names, private IP addresses, or the address Orsus is served from.

Export writes HTML with the page's pictures and files embedded, or Markdown, which becomes a ZIP when the page has attachments.

### Databases

The database page shows its icon, title, and a description stored as the doc's Markdown body. "Open in" chooses a side panel, a centered window, or the full page for rows, and the browser remembers the choice per database. `N` adds a row. CSV import needs a `title` or `name` column and reads quoted values that hold commas, quotes or line breaks. With view or comment access the database is read-only; a reader's filters, sorts and column widths are not saved. A database is also read-only until the member's access is known, and an embedded database follows its own access, not the containing page's. The filter menu checks several statuses or owners; the advanced builder adds `in`, `not_in` and the other operators. Embedded databases share the full editor, including table properties, row actions and all matching rows. View settings belong to the block. Schema and row edits update the source database.

On a page the member may only view or comment on, blocks keep their reading actions (links, files, media, copy, local toggles and view switches, table of contents, breadcrumbs) and offer no editing controls or pickers; an empty block shows nothing, and a button block that writes is disabled.

### Templates

"Save as template" keeps the body, the page properties and, for a database, its views and columns; rows, comments and history are not copied. A Space template is stored by the Host and reaches every member; its creator and the Space owner or admins change or delete it. A template of your own stays in this browser's local storage. Templates saved in the browser as Space templates before Host storage existed stay there, labelled "This browser only", until you choose to share one. Manage templates renames, sets the default for new pages, changes scope, and deletes.

A reader without write access sees a view-only bar that files the Space access request for write access; the page's managers decide it in the Inbox or the Spaces panel, and a waiting request stays shown as waiting. After an agent writes a page, a bar offers block-by-block review and undo. An empty page offers a draft by an agent through a hidden session bound to that agent.

`#/docs/<page id>` opens that page and `#/docs/<database id>/row/<row id>` opens that row, and `#/docs/trash` opens the Trash over the page, on load and on Back or Forward; opening or closing the Trash updates the address; the id of an agent's persona record opens that agent's profile; any other id the reader cannot open shows the not-found state. Copying a row link creates no page.

A member who may only view or comment sees **Access** in place of **Share**, with a read-only access list. Text typed in a page name, comment, table cell, or view name is stored if its field closes without losing focus first. An action a person starts takes the earlier Undo notice away, while background saves leave it. CSV export prefixes `'` to formula-like text and import removes it.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

`DocsController` holds the open page, its loaded body, the save state, and the dialogs, and runs every action through `WorkspaceStore.act`. Lists omit a doc's body, so the controller reads it with `WorkspaceStore.read`, which is not cached. `selfRev` records the revision the page's own write produced so the page does not read its own change again. Each queued write carries the revision its text was typed on, which moves only after this client's own writes; a reread never replaces unconfirmed text.

| File | Role |
|---|---|
| [`src/client/index.ts`](src/client/index.ts) | Registration of the panel, top bar, breadcrumbs, and opener |
| [`src/client/controller.ts`](src/client/controller.ts) | State, saving, and actions |
| [`src/client/Docs.tsx`](src/client/Docs.tsx) | Panel states, banners, and dialogs |
| [`src/client/DocPage.tsx`](src/client/DocPage.tsx) | Icon, title, properties, editor, backlinks |
| [`src/client/Comments.tsx`](src/client/Comments.tsx) | Comments panel |
| [`src/client/CommentCounts.tsx`](src/client/CommentCounts.tsx) | Comment counts beside the text |
| [`src/client/HistoryDialog.tsx`](src/client/HistoryDialog.tsx) | Version history |
| [`src/client/database-csv.ts`](src/client/database-csv.ts) | Built-in columns and CSV reader |
| [`src/client/Dialogs.tsx`](src/client/Dialogs.tsx) | Share, new, move, delete, and trash dialogs |
| [`src/client/markdown.ts`](src/client/markdown.ts) | Markdown and editor blocks |
| [`src/client/templates.ts`](src/client/templates.ts) | Saved templates |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Workspace store](../client-workspace-store/README.md) owns the entity cache and actions.
- [Experimental packages](../README.md) explains incubation status.

-----

<a id="model-experience"></a>
## Model Experience

None, as this browser plugin registers no model-facing input.

#### KV Cache effect

None; this package only renders browser UI and does not alter model prompts or tool declarations.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Cover and owner editing wait for Host support.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
