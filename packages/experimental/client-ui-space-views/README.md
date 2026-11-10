---
description: "Show Space saved views through per-kind renderers registered in a slot, with an install notice for kinds no plugin renders."
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-client-ui-space-views

English | [中文](README.zh.md)

## Summary

This package occupies the Space database page's `space.database.view` slot and declares the keyed slot `space.view`. A renderer for a kind registers there with the kind as its key. The database page routes a selected view to the slot whenever a renderer is registered for its kind, including `list`, `board`, `calendar`, and `form`; a kind in `LEGACY_VIEW_KINDS` without a renderer keeps the page's own drawing from the flat view fields. Any other kind without a renderer shows a notice that the view is unavailable, points to the Plugins page, and says the saved view is unchanged. The package renders no kind itself yet: list, board, Gantt, calendar, workload, form, and activity renderers come later.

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

A plugin renders one kind with `ctx.slots.register({ name: 'space.view', key: '<kind>', locale }, Component)`. The component receives the selected view (`kind` and its typed `config`), the database's property definitions, its active rows with their active descendants in tree order, the stored cell values of those rows only, and an `onOpen` callback. It filters and groups rows itself from `config` and ignores a configured property reference that matches no definition, because removing a property leaves the stored `config` unchanged. The page draws only the view tabs above the renderer, so the renderer draws its own toolbar. The key is the stored kind, so a kind registered by a Host plugin through the Space view-kind registry is rendered the same way.

### Member picker

`MemberPicker` and `MemberAvatar` are exported from the Client entry. The picker takes the selectable humans and resident agents as `{ ref: SpaceMemberRef, name }` options, the current `SpaceMemberRef[]`, `multiple`, and `onChange`, and lists both kinds in one searchable `listbox`. Humans draw a circular avatar and agents a rounded-square avatar; selection and the emitted value follow one path for both kinds. The picker does not write the property: the caller serializes the value with `formatMemberValue` from `@moonweaveai/dsh-space/types`.

### Install notice

A saved view routed to the slot whose kind has no registered renderer shows a notice in place of the view. The notice says that the view is unavailable and asks the user to install or enable a plugin that shows it from the Plugins page. The notice never edits the saved view, and the Space ledger refuses writes to a view whose kind has no registered validator.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The Client export registers its locale dictionary and one occupant of `space.database.view` through Cordis effects. The occupant declares the child slot `space.view` and renders it with the view's kind as the entry key and the install notice as the fallback. Disposing the plugin fiber removes both registrations.

| File | Role |
|---|---|
| [`src/client/mount.ts`](src/client/mount.ts) | Locale and slot registrations |
| [`src/client/slots.ts`](src/client/slots.ts) | `space.view` slot declaration; owner props come from the database page |
| [`src/client/SpaceViewHost.tsx`](src/client/SpaceViewHost.tsx) | Dispatch by view kind |
| [`src/client/ViewInstallNotice.tsx`](src/client/ViewInstallNotice.tsx) | Notice for views without a renderer |
| [`src/client/locales.ts`](src/client/locales.ts) | English and Chinese notice and picker copy |
| [`src/member/MemberPicker.tsx`](src/member/MemberPicker.tsx) | Searchable picker of humans and resident agents |
| [`src/member/MemberAvatar.tsx`](src/member/MemberAvatar.tsx) | Circle (human) or rounded-square (agent) avatar |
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

- **No renderer yet** — no view kind has a renderer in this package, so a `gantt`, `workload`, `activity`, or plugin-registered view shows the install notice until a renderer is installed.
- **Without this package** — the database page shows a generic notice for a view of a kind it cannot draw, and the saved view stays unchanged.
- **No provider names** — the notice does not name the plugin that renders a view; the user finds it on the Plugins page.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
