---
description: "Open, edit, comment on, share, move, and trash the workspace's documents in a Docs main panel."
kind: "package-reference"
---

# @moonweaveai/cantilune-experimental-client-ui-docs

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

Mount the `/client` entry in a Web composition that has slots, locale, layout, breadcrumbs, the workspace store, and Space members. It registers the `docs` main panel, its top-bar actions, its breadcrumbs, and `uiSpaceDocsOpener`. With that service present, opening a page from the Space tree shows documents in this panel; other pages stay in the Space panel. When the Space panel provides `uiSpaceShowPage`, the tree highlights the open document.

### Pages and saving

The body is stored as Markdown and edited as blocks. Typing is written once after a 700 ms pause with the revision the page last read. If the Host refuses the revision, the page shows a conflict bar; Reload reads the Host's text. While the change stream is down the page shows an offline bar. The top bar shows `Saved` at rest, then the comments button, Share, and the page menu, ahead of the Ask launcher. The breadcrumb path starts with `Space`, followed by the page's ancestors.

A paragraph with `[text](dsh-file:<id>)`, `[name](mention:<principal id>)`, `[title](page:<id>)`, or `[text](https://…)` links is shown read-only with file chips, mention chips, doc links, and external links. `> [!note] text` is a callout and consecutive `|` lines are a read-only table; both are written back unchanged.

### Comments

Selecting text in the editor sets the anchor of the next comment. Comments keep their anchor through edits, and a comment whose text was removed is shown as detached. Threads support replies, resolve and reopen, and delete.

### Share, move, and trash

Share lists people and agents with access and sets view or edit. Move cannot choose the page or its own sub-pages. Delete lists the sub-pages and linking pages first. Trash restores a page, or permanently deletes one or all after a confirmation.

Cover, status, project, owner, templates other than a blank page and a database, history, import and export, public link, general access, inheritance, database views stay visible and disabled with the reason.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

`DocsController` holds the open page, its loaded body, the save state, and the dialogs, and runs every action through `WorkspaceStore.act`. Lists omit a doc's body, so the controller reads it with `WorkspaceStore.read`, which is not cached. `selfRev` records the revision the page's own write produced so the page does not read its own change again.

| File | Role |
|---|---|
| [`src/client/index.ts`](src/client/index.ts) | Registration of the panel, top bar, breadcrumbs, and opener |
| [`src/client/controller.ts`](src/client/controller.ts) | State, saving, and actions |
| [`src/client/Docs.tsx`](src/client/Docs.tsx) | Panel states, banners, and dialogs |
| [`src/client/DocPage.tsx`](src/client/DocPage.tsx) | Icon, title, properties, editor, backlinks |
| [`src/client/Comments.tsx`](src/client/Comments.tsx) | Comments column |
| [`src/client/Dialogs.tsx`](src/client/Dialogs.tsx) | Share, new, move, delete, and trash dialogs |
| [`src/client/markdown.ts`](src/client/markdown.ts) | Markdown and editor blocks |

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

- Databases show an empty state because the Host has no database rows or views.
- Cover and owner editing wait for Host support.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
