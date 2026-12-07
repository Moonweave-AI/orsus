---
description: "Open a global command palette to jump between pages, create a Session, run commands, and search Sessions; other plugins add items, search sources, and prefix modes."
kind: "package-reference"
---

# @moonweaveai/cantilune-experimental-client-ui-command-palette

English | [中文](README.zh.md)

## Summary

Open the command palette from the sidebar, the keyboard, or the composer. Jump to a page, start a session, run an action available to the current session, or search authorized pages, session titles, and messages. With the Space task service installed, you can also start a task draft in the current Space.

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

The flat **Search or jump to…** row occupies `sidebar.command`. Its trailing hint uses the effective **Search sessions** shortcut, and collapsed navigation keeps the icon and tooltip. **Go to** jumps to the Conversation or a sidebar page. **Create** opens the installed task, project, automation, Session, and agent hiring flows. Each opens its owning form or draft. The same menu also toggles the sidebar and light or dark appearance. When Home capture is available, typing a title offers to capture it in the Inbox project. **Commands** runs actions for the current Session. **Search** finds authorized Space pages and Session titles and messages.

Enable the package as a Web Client plugin. It has no configuration fields. Open or close the palette with the existing Search sessions binding. Its defaults are Mod+K on Desktop and Mod+Alt+K on macOS and Windows Web. Linux Web leaves it unbound until configured. The keyboard reference lets you change the binding. You can also type `/palette` in the composer. The workspace Search button opens the sidebar search.

The search field takes focus on open and focus returns to the previous control on close. Arrow Up and Arrow Down move the highlight, Enter runs the highlighted row, Tab and Shift+Tab switch the section pill, Cmd or Ctrl plus 1 to 5 select All, Go to, Create, Commands or Search, and Escape closes the palette. An unfiltered, empty query lists the last five items run first under Recent, kept in this browser. In Ask, Escape clears the question first. Enter during IME composition does nothing. A leading `#`, `+`, `>`, or `?` limits the query to Navigate, Create, Commands, or Search. Typing ranks rows by title, description, and keywords. A row shows the effective keys of its shortcut command, so a rebound or removed key appears correctly. The dialog is 600px wide with 36px rows; narrow layouts hide the key hints.

If a row fails and the palette has not been reopened, it restores the previous query and shows "That item could not run. Try again." If some search sources reject, the palette shows the results it has and a notice that results may be incomplete. While a new search runs, the palette keeps current title matches available.

### Add rows, search sources, and prefix modes

```ts ignore-check
ctx.inject(['commandPalette'], scope => {
  scope.effect(() => scope.commandPalette.registerItem({
    id: 'my.item', title: t('title'), section: 'create', onSelect: () => open(),
  }), 'my-plugin: palette item')
  scope.effect(() => scope.commandPalette.registerSearchSource({
    search: (query, signal) => find(query, signal),
  }), 'my-plugin: palette search')
})
```

`registerItem` adds a row, `registerProvider` supplies rows that are read on every update, and `registerSearchSource` adds an asynchronous source. `registerMode` adds a one-character prefix other than `#`, `+`, `>`, or `?`. While that prefix is active, the palette renders the mode below the search field and does not run search or row keys. The same id replaces its registration; a different id cannot take a prefix already in use. Each call returns a disposer. A row with the id of a built-in row replaces it. The owner localizes titles and descriptions; `shortcutId` names the shortcut command whose keys the row shows. A source receives an `AbortSignal` that fires when the query changes or the palette closes. Its results appear in the Search section. A result can provide an `available` check to withdraw it when access changes.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The built-in rows come from `PaletteHost`, built in `apply` from live services: `sidebar.panellist` entries and `ctx.layout` for navigation and the sidebar toggle, `ctx.uiWorkspace` for new and opened Sessions, `ctx.sessions` for Session search, and the `ctx.shortcuts` catalog for keys. A row exists only when its host operation does. Title matches come from the current Session list. Content matches use the Host Session search and include the matching excerpt. Both exclude blank and subagent Sessions and use the workspace hierarchy’s authorized view. The Space plugin contributes titles from its authorized navigation view and uses an active member connection for body matches. The palette displays page titles and withdraws results when access changes. A registered prefix mode replaces that list until the query no longer starts with its prefix.

| File | Role |
|---|---|
| [`src/client/index.ts`](src/client/index.ts) | Dictionaries, host wiring, shortcut, `shell.overlay` occupant, `/palette` action |
| [`src/client/service.ts`](src/client/service.ts) | State, row and mode registries, search sequencing, execution and failure handling |
| [`src/client/builtins.ts`](src/client/builtins.ts) | Built-in rows and local Session search |
| [`src/client/filter.ts`](src/client/filter.ts) | Prefix parsing, ranking, and section grouping |
| [`src/client/CommandPalette.tsx`](src/client/CommandPalette.tsx) | Combobox dialog |
| [`src/client/types.ts`](src/client/types.ts) | Row, source, mode, state, and host types |
| [`src/client/locales.ts`](src/client/locales.ts) | English and Chinese copy |

A query change withdraws the previous results and cancels the request. Closing or reconnecting cancels the active search. The shortcut command allows only the `command-palette` modal, so it does not open over Settings. Shortcut ids owned by other plugins are copied as constants because client packages do not import another plugin's runtime values.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [ui-shortcuts](../../client/ui-shortcuts/README.md) — the reference where the palette shortcut is listed and rebound.
- [ui-commands](../../client/ui-commands/README.md) — the composer `/` commands, including `/palette`.
- [Experimental packages](../README.md) — incubation status and publication policy.

-----

<a id="model-experience"></a>
## Model Experience

None, as this browser plugin registers no model-facing input.

#### KV Cache effect

None.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Space search** — Without a bound Space member, only titles from the active authorized Space are searchable.
- **Accessibility** — The palette keeps focus in the search field, so the filter pills are mouse targets and Tab cycles them. Result rows are options of one listbox without separate focus stops. Screen-reader announcements of result counts and search progress are limited to the status text the palette already shows.
- **Commands** — The palette lists eligible client contributions. The composer handles Host commands and their argument inputs.
- **Prefix modes** — A mode owns the area below the search field. When a plugin registers the `@` mode, the palette exposes it as an Ask tab. The mode owns Enter and arrow keys, and Tab can switch to another section.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
