---
description: "Show Space saved views through per-kind renderers registered in a slot, with an install notice for kinds no plugin renders."
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-client-ui-space-views

English | [中文](README.zh.md)

## Summary

This package occupies the Space database page's `space.database.view` slot, which shows a saved view of a kind the page cannot draw, and declares the keyed slot `space.view`. A renderer for a kind registers there with the kind as its key. When none is registered, the view area shows a notice that names the providing plugin and says the saved view is unchanged. The package renders no kind itself yet: list, board, Gantt, calendar, workload, form, and activity renderers come later. The database page still draws the kinds in `LEGACY_VIEW_KINDS` itself.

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

Enable the package as a Web Client plugin; the Host export is inert and the package has no configuration fields. The Space ledger decides which kinds can be saved: see [saved view kinds](../../workspace/space/README.md#saved-view-kinds).

### Register a renderer

A plugin renders one kind with `ctx.slots.register({ name: 'space.view', key: '<kind>', locale }, Component)`. The component receives the selected view (`kind` and its typed `config`), the database's property definitions, its active rows, the stored cell values, and an `onOpen` callback. It filters and groups rows itself from `config`. The key is the stored kind, so a kind registered by a Host plugin through the Space view-kind registry is rendered the same way.

### Install notice

A saved view whose kind has no registered renderer shows a notice in place of the view. The notice names the package that provides the kind when this package knows it, and otherwise says that no installed plugin shows the kind. The notice never edits the saved view, and the Space ledger refuses writes to a view whose kind has no registered validator.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The Client export registers its locale dictionary and one occupant of `space.database.view` through Cordis effects. The occupant declares the child slot `space.view` and renders it with the view's kind as the entry key and the install notice as the fallback. Disposing the plugin fiber removes both registrations.

| File | Role |
|---|---|
| [`src/client/mount.ts`](src/client/mount.ts) | Locale and slot registrations |
| [`src/client/slots.ts`](src/client/slots.ts) | `space.view` contract; owner props come from the database page |
| [`src/client/SpaceViewHost.tsx`](src/client/SpaceViewHost.tsx) | Dispatch by view kind |
| [`src/client/ViewInstallNotice.tsx`](src/client/ViewInstallNotice.tsx) | Notice for kinds without a renderer |
| [`src/client/locales.ts`](src/client/locales.ts) | English and Chinese notice copy |
| [`src/index.ts`](src/index.ts) | Inert Host entry |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Space ledger](../../workspace/space/README.md) — saved view kinds, validation, and the view-kind registry.
- [Space client](../../client/ui-space/README.md) — the shipped database page, which owns `space.database.view`.
- [Experimental packages](../README.md) — incubation status and publication policy.

-----

<a id="model-experience"></a>
## Model Experience

None, as this browser plugin registers no model-facing input.

#### KV Cache effect

None.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **No renderer yet** — no view kind has a renderer in this package, so every registered kind shows the install notice.
- **Without this package** — the database page shows a generic notice for a view of a kind it cannot draw, and the saved view stays unchanged.
- **Plugin provider names** — the notice names only the packages in this package's provider table; a kind registered by another plugin shows the generic notice.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
