---
description: "The right Sidebar of the orsus web client: one docking surface per session, two presentations, the navigation controller ctx.sidebarRight, the tab-type registry ctx.sidebarRightTabs, and the Tab domain."
kind: "package-reference"
---

# @moonweaveai/orsus-client-ui-sidebar-right

English | [中文](README.zh.md)

## Summary

The right Sidebar: where the docking kit meets this product. It holds one docking surface per session, draws it as one edge-anchored panel in the frame's right column in either of two presentations, puts the expand button in the conversation header, and owns the navigation controller (`ctx.sidebarRight`), the tab-type registry (`ctx.sidebarRightTabs`), and the Tab domain that tells each open tab how it was navigated to and how long it lives.

## Table of Contents

- [What lives here, and what does not](#what-lives-here-and-what-does-not)
- [Presentations](#presentations)
- [The expand button](#the-expand-button)
- [State](#state)
- [Extension seats](#extension-seats)
- [`ctx.sidebarRight`](#ctxsidebarright)
- [The Tab domain](#the-tab-domain)
- [The guide](#the-guide)
- [Copy](#copy)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="what-lives-here-and-what-does-not"></a>
## What lives here, and what does not

The layout itself — the split tree, its operations, the drag gestures, the floating panels — belongs to `@moonweaveai/orsus-client-ui-dockkit` and stays host-agnostic. This package supplies everything that kit refuses to know: the product's copy, what a tab's `kind` means, which tab a fresh pane is seeded with, where the surface is mounted, and how other plugins reach it.

A tab plugin's shortcut command resolves through `resolveTabShortcut(sidebar, kind, element, blockedReason)`; request `@moonweaveai/orsus-client-ui-sidebar-right/client` in `orsus.client.external` to call it.

<a id="presentations"></a>
## Presentations

The panel is a column inside the Conversation card, separated from the Conversation by one line. It opens at 408px, fades in without moving the columns, and keeps one content tree in every mode, so switching does not remount tabs. When the frame reports `below` (the frame cannot fit 388px of Conversation beside a 320px panel), the panel takes a row under the Conversation instead: 40% of the area under the header, or up to 58% after Expand, with a 44px tab strip and no width handle; widening puts it back beside the Conversation without recording a mode.

| Mode | Beside the Conversation | Under the Conversation |
|---|---|---|
| `push` (default) | Its own width, with a drag handle | 40% of the height |
| `fullscreen` | The entire frame below native controls | The same full frame, with a restore button in the tab strip |

The expand control in the tab strip and a double-click on a tab switch the mode; when the panel is split, a double-click maximizes that tab's pane instead. Escape restores an expanded panel and closes one at its own width, unless a field, menu or dialog inside it takes the key; focus then moves to the toggle in the header.

The seat reports presentation through `ctx.layout.openRightbar(wide)` / `closeRightbar()`, and the frame returns the panel's width; the frame does not inject this package. Independent floating panels and `float`/`dock` operations remain available in every mode.

A tab type that declares `separateWindow` offers "Open in separate window" in the add menu. The window is an empty `about:blank` page named with the `orsus-tool-` prefix; the body is portaled into it from the application's React tree, so menus and dialogs open there. The body lives in one element that moves between the panel and the window, so it stays mounted in both directions and keeps its state. A file dropped on the window outside a drop target does nothing. Application shortcuts work in the window; the close-page command closes that window, which returns the tab to the panel. Style sheets and root theme attributes are copied and follow later changes. The panel shows a notice with a return button while the tab is away, and reports a window the browser blocked. The window closes with its tab, its Session surface and the application page. A detached body reads `tab.detached` and stays `tab.visible` whatever the panel shows.

The panel has no header row: the kit's tab strip is its whole top edge. The strip reads, left to right: the tabs with their close controls, the add control (its menu opens a tool here or in a split, and maximizes a pane), and the expand control on the kit's chrome seat. The strip's end stays clear of the window-corner controls. Only the tabs give way in a narrow panel; the controls after them never shrink or clip. In a panel narrower than 640px, two panes stand one above the other.

<a id="the-expand-button"></a>
## The window-corner controls

The docked macOS sidebar extends to the native window edges. Its tab strip aligns with the main column header and the window controls.

The shortcut reference includes right-sidebar toggle, split and panel expand commands. The same effective binding appears on the corresponding controls. Split and expand require focus within a visible dock pane; conversation focus leaves them unavailable. Split remains visible when unavailable; its focusable tooltip shows the current binding and explains the pane limit or width requirement. Files, browser, and terminal providers contribute their own commands. Guide buttons display effective shortcuts as unboxed text inline without duplicate tooltips.

One toggle in the window's top-right corner (`SidebarRightChrome`) opens and closes the panel and reports its state through `aria-expanded`; it stays in place while the panel shows. A closed panel costs the Conversation no width, and the transcript's scrollbar stays at the column's edge. On every page, the assistant button at the start of the right sidebar's chrome (`sidebar.right.chrome.leading`) opens a retained ordinary Session in this same sidebar. Its tab uses the standard streaming transcript and composer; opening it keeps the current main page selected. The assistant reuses the current Session on first use when one is selected, and creates a conversation only when no selected or retained choice exists. Its header searches existing authorized conversations; selecting one preserves each conversation’s draft and attachments. An explicit assistant choice survives panel changes until the main conversation is explicitly changed. Choosing another Workspace changes only the assistant. Blank conversations center the composer; after a message is sent, the transcript fills the panel and the composer stays at its bottom.

Other client features call `ctx.sidebarRight.openAssistant(sessionId?, onSelected?)` to reveal this same assistant. An explicit Session ID selects that existing conversation; omission reuses the retained assistant or creates its first conversation. The optional observer receives the Session actually revealed and is not called for a cancelled selection. Explicit opening, the Session picker, and Workspace-created conversations await the effect-owned `sidebar-right/assistant-selecting` serial event before revealing their composer. The event carries only the selected Session ID; rejection preserves the previous selection and reaches the invoking error display. The assistant owner requires both Conversation services for its mounted lifetime, withdraws its seats when either provider is removed, and registers them again when the providers return. It registers the opening operation for that lifetime, and calls reject after the owner is disposed. Selecting a conversation changes only the displayed Session, without sending input or changing its permissions. Only an explicit opening request reveals the assistant tab; later store adoption does not override a selected tab.

The panel takes the conversation's ground colour and content font sizes rather than a raised layer of its own: it is a column of the page, not a card over it.

The root-scoped `rightbar` entry renders the selected Session and background Sessions with initialized `keepMounted` bodies through separate `rightbar.session` subtrees. Each View owns its Session reference. Only the foreground subtree reports a frame track; other subtrees stay hidden without deleting tab state.

<a id="state"></a>
## State

One `SurfaceState` per session id — the layout, its recorded sequence, and how many ids it has minted — held in a store declared at the registration. Every action follows the same shape: mint the ids the intent needs, ask a kit planner which operations carry it out, record them, then assign the session's whole surface back. No action edits a layout in place, which is what keeps the kit's pure functions the only thing that computes one.

Carrying the mint counter in the surface is what makes a recorded sequence replayable: operations embed the ids they create, so replaying from the same initial state reproduces the same tree. Every action records one history entry, however many operations it needed. Expanding, collapsing, and switching presentation are recorded too.

After every action the kit's settle planner keeps the expanded surface populated: a docked pane whose last tab was moved out or floated is merged away, and an emptied root pane receives the default page. A collapsed surface holds no such backfill — a session starts collapsed and empty, and a close that collapses the column leaves it empty — the expansion that would first show an empty layout is what seeds the default page. Explicit closing follows [the default-page and close rules](#the-guide). While expanded there is always at least one tab, and never an empty pane — so there is no separate "close pane" gesture.

Every tab closes, including a lone guide. Closing the docked surface's last tab also closes the column, in one entry: the layout stays empty until the next expansion seeds its current default page. Floating panels take no part in the rule: the foreground Session's floats render whether or not the column is expanded, and their tabs close freely.

The store saves each Session's layout, tab identities, selection, split ratios, floating rectangles, presentation and identity counter as JSON under `orsus.sidebar-right.v1.<sessionId>` in localStorage. Reload restores that layout before tab bodies render; switching Sessions keeps their layouts independent. Providers restore their own content from the retained tab identity and resource address, including [terminal reconnection](../ui-sidebar-terminal/README.md#use-this-package). Navigation parameters, resource contents and live connections are not layout state. Undo history stays in memory and resets on reload. Saved field types, node membership, selection, identity counters and the one-pane or two-horizontal-pane dock layout are validated before adoption or startup discovery; invalid data clears only its Session key. Storage failures leave the current layout usable in memory. Windows at the same origin share the last saved layout per Session; each active window keeps its own current layout until reload.

`sidebarRight.openTabs` publishes stable metadata for every open tab across saved and adopted Sessions. Startup discovery reads the layout keys without mounting dormant content, pinning files or activating Agents. Adopted stores replace their own metadata on membership commits, and permanently cleared scopes remove it. Other windows' storage writes do not overwrite this window's live membership. Providers use this inventory to restore their own resource lifetimes.

<a id="extension-seats"></a>
## Extension seats

A tab type registers in two stages, and the shipped guide type goes through exactly the same public path a type from another package does (`ui-sidebar-documentpreview` is the live proof). Both stages sit inside the type's own `ctx.effect`, so the registration lives exactly as long as the plugin that made it.

1. **The type** — `ctx.sidebarRightTabs.register({ id, kind, patterns?, priority?, canOpen?, title, guide?, keepMounted? })`, a static declaration with no runtime hook, returning a disposer. `id` is this implementation's identity in the tab system, unique across every registration (a package name is the natural value; the shipped guide is `@moonweaveai/orsus-client-ui-sidebar-right/guide`): a kind is not unique once an extension may take a builtin's over, so the implementation names itself, and a second registration of an `id` throws. A resource type names `patterns`, globs over `orsus-resource://` addresses: one containing `:` matches the whole address (`orsus-resource://file/**`); one without matches the URI's path at any depth, ignoring case (`*.md`), and an address that is not a URI matches no such pattern. A page type — the guide, a file tree — names none and is opened by kind. `canOpen(address)` vetoes a match. `title(address)` is the tab chip's text, captured when the tab opens. `guide` lists entry boxes for the guide page; picking one opens the contributing type as a page. A `kind` carries at most one `builtin` and one `extension` registration (the extension is in force; the builtin resumes when it leaves); any other collision on a kind throws. The `id` is also the key the type's body and title register under, so an extension and the builtin it takes over hold distinct cells and the seat renders the one in force. An optional `blankPageKind` names a built-in page to open when the caller passes no navigation parameters. Explicit navigation and missing providers retain the requested type. An optional `onRequest(sessionId, requestedKind)` tells the type which kind a member asked for, from the add menu, a tool key, or an empty request it answers for another kind, before it opens.
2. **The body** — `ctx.slots.register({ name: 'sidebar.right.pane.tab', key: definition.id }, Body)` reads `{ sidebar, panel, tab }` through the framework-injected `useTabInfo()`. `sidebar.expanded` tells whether the panel shows; `panel.id` identifies its pane; `tab` contains the record fields, `visible`, `navigation`, `signal`, and `actions`. These are not parallel owner props; the type's own store still uses `useStore`/`actions`. Optional title registrations and guide replacements share this hook; an absent title registration uses the text captured at open time. The title wrapper retains tab and occurrence DOM markers without adding a layout box, so dockkit controls icon spacing and vertical alignment in docked tabs and floating headers.

Which type opens a resource follows the editor-resolver convention: the types whose `patterns` match are ranked by `priority` band — `extension` (a type from outside the product, the highest, and the default when none is named), `builtin`, `fallback` (plain viewers anything more specific should beat) — then by the length of the matched pattern, then by registration order; `canOpen` removes a candidate. The bands are string literals so a type in another package needs no runtime import from here. `candidates(address)` returns the ranking, `claim(address, kind?)` the decision; naming a `kind` skips its globs but keeps its `canOpen`.

Three more seats extend what is already there: `sidebar.right.tab.guide` (chain) replaces the guide tab's body without replacing the tab, `sidebar.right.tab.menu.item` (list) appends content-level actions to a tab's menu after the kit's own layout actions, and `sidebar.right.pane.tab.context` (keyed by tab `kind`, not type `id`) draws an optional line above every body of that kind, such as the environment a Terminal tab runs in; a kind without a registration draws nothing. Controls that stay on screen while the panel is closed register into `sidebar.right.chrome.leading`. No seat exists for pane-level actions yet, because nothing needs one.

<a id="ctxsidebarright"></a>
## `ctx.sidebarRight`

`openResource(address, options?)` and `openTab(kind, options?)` are the navigation controller, and every way into the column calls one of them: the conversation's file links and a tool row's line reference (`openResource(fileAddress, { params: { line } })`), the strip's add control and a guide entry box (`openTab`), a file tree's rows (`tab.actions.openResource`). A resource address is an `orsus-resource://<type>/…` URI; without `options.kind` the registry claims it (globs and `canOpen`, best band wins), with it that kind's type in force opens it. A page is named by kind; the tab is recorded under an address this package composes and nobody else spells (`contract/seed.ts`). Both run the same steps as one history entry: a resource tab already showing the same (kind, contentId) is focused wherever it sits unless `revealIfOpened: false`; ordinary page tabs always deduplicate within the target pane, regardless of that option; otherwise a new tab lands in `options.replaceTab`'s pane and slot (closing that tab), else `options.paneId`, else the active docked pane; the panel expands, because content the user cannot see is not opened. Then the Tab domain records the navigation — `params` reach the body as `navigation.params`, with `revision` stepped — outside the layout history. `params` is typed by what is opened: a viewer for a resource type merges its entry into `SidebarRightResourceParamsMap` (the text preview declares `{ line?: number }`); a page type that takes parameters merges into `SidebarRightTabParamsMap` under its kind; values are JSON-shaped by convention, unchecked at run time. An address outside `orsus-resource://`, one no type claims, or a kind nothing registered throws: that is a wiring mistake, not a user error.

`openSessionTab(sessionId, kind, options?)` selects an admitted Session in the sidebar without changing the main page. It retains the latest opening request while Session, Workspace, or Space ownership updates are pending, and opens only after the current Space admits the Session and its seat commits. Main-conversation navigation, assistant selection, another tool request, a Space switch, and plugin disposal cancel the superseded request. Presentation reports from departing Sessions cannot close the selected Session's panel.

`preferNewPane: true` first asks the target docked pane to split under the normal two-pane and room rules, then falls back to that pane when no split is available. `replaceTab` takes precedence and disables this preference.

`close(tabId)` closes a tab; `active()` reads the active tab. `isExpanded()` and `toggleExpanded()` read and drive the column's expansion; `toggleFullscreen(target)` applies the panel control’s display-mode action to a captured dock pane. Layout operations, for callers that arrange the column programmatically, each recorded like the gesture it stands in for: `focus(tabId)` focuses a tab and its pane; `split(paneId?)` splits a docked pane (the active one by default) under the same pane budget and room rule as the strip's control and returns the new pane's id, or `undefined` — recording nothing — when it cannot; `float(tabId, rect?)` takes a docked tab out into a panel; `dock(paneId)` returns a floating panel to the active docked pane. A tab or pane that does not exist, or already is where the call would put it, is left alone. The face exposes operations only: no layout snapshot, no operation log, no lookup by address. `_undo()` / `_redo()` step the on-screen surface's history; they are `@internal` — the sequence has no user-facing control, and these exist for tests. Commands act on the on-screen Session through its adopted store; with no Session on screen, or before the runtime mints its store, they throw rather than write into a surface nobody draws. `mounted` is the observable of the Session on screen: the selected Session while the Conversation fills the main column, `undefined` while a global panel replaces it or no Session is selected. The plugin derives it from the Session selection and `ctx.layout.panelInfo`, and it changes before React renders the change that causes it, so a component rendered in that commit reads the arriving Session and may act on it from its effects: the frame renders that Session's seat in the same pass, which mints its store. Seats never publish it; each reports only what it renders with: the room its docking kit measured, which `split` and `preferNewPane` apply to that Session's panes (unmeasured panes have room). The plan review's automatic open reads `mounted` through a bound hook.

`focusedTarget(element?)` resolves the current DOM pane and tab, including an embedding iframe; outside focus returns no page. `commandTarget(element?)` additionally allows an outside open to use the on-screen Session's active dock pane. Captures include the occurrence and navigation revision; `isTargetCurrent(target)` rejects changed Sessions, moved or reopened tabs, and intervening navigation. Focus and pointer activation remain separate from persisted layout selection.

While the column is drawn it holds the frame's single right side as the `dock` kind of [`ctx.rightPanel`](../ui-layout/README.md). It claims in a microtask after the column reports itself shown and releases when the column is hidden. When a side peek or sheet takes the right side, the on-screen Session's column collapses and stays collapsed until reopened; when the current holder refuses to close, the column collapses instead of opening over it. Tabs are not recorded in the app navigation trail.

<a id="the-tab-domain"></a>
## The Tab domain

The Tab domain retains a branded occurrence id, navigation, an abort signal, and bound actions per (Session, tab id). A private assembly callback adopts each Session's store, reconciles restored records immediately, and follows its commits. Reconstructing a Session store replaces its adoption, releasing the old subscription and cleanup reference. Only record removal or plugin unload aborts the signal; closing the sidebar and switching Sessions retain records, while undo restores a new occurrence. `useTabInfo()` composes framework-bound store and navigation hooks without manual component subscriptions or render-time record creation. `tab.actions` always target their own Session; `tab.visible` distinguishes bodies from titles and excludes background Sessions; foreground floating tabs remain visible when the sidebar closes. `adopt` is absent from the public controller.

A type's `keepMounted: true` retains visited bodies across tab and Session changes, collapse, and docking. Each View supplies its stable hold callback through owner props, so rebuilding Session injection bindings does not release a body. Unvisited bodies are not mounted eagerly.

Tab owners register `registerCloseHandler(kind, handler)` through an effect. A handler synchronously retains any background cleanup before allowing explicit close or replacement. The resource owner tracks completion and retry; the sidebar does not wait. A thrown handler preserves the tab. Collapse, presentation changes and plugin disposal do not invoke close handlers; the tab abort signal identifies occurrence disposal, not an explicit close.

Close and refresh commands resolve the focused pane and tab occurrence. Page bodies bind their refresh operation through `tab.actions.bindCommands()` and release it on unmount; ended occurrences cannot regain capabilities. Refresh never reloads the application. Shortcut page opens, sidebar expansion, and all splits focus the selected dock or floating pane after its DOM commits, including singleton reveals and guide replacements. Sidebar expansion focuses the active dock pane; collapse preserves focus inside floating panes. Pane focus preserves existing text selections. If a focused page input or iframe is replaced, focus returns to its visible pane only while no other element owns focus; an outside pointer gesture or explicit blur cancels this restoration. Close checks the captured identity again and uses resource cleanup. After a keyboard or native-menu close, focus moves to a surviving visible pane in the same Session so consecutive close commands continue there. Stale targets and cleanup failures never fall back to closing a window. Modal restrictions follow the [shortcut service](../shortcuts/README.md). The close command first requests the foreground modal’s close action; a modal that declines dismissal, a menu, or an unregistered dialog blocks closing the sidebar or window behind it. Closing the sole docked guide with a shortcut or native menu collapses the sidebar and retains the guide. Desktop requests window closure through the shortcut service only when no modal is open and no sidebar page owns focus; Web leaves the browser open.

<a id="the-guide"></a>
## The guide

Each `guide` entry has an `id` unique within its provider. The guide renders `sidebar.right.tab.guide.entry` by the active definition id, forwarding the entry id, resolved title and optional description, plus the framework `useTabInfo` hook. A provider can register a custom card under its definition id; otherwise the standard icon/title button renders. The sidebar owns width and placement, while custom components own their markup and interaction. Guide cards use the shared R20 radius, including hover fills and provider-owned split buttons. Entry identity remains stable across sorting and unrelated registrations. Unboxed shortcut text aligns at the right. The terminal shell menu sits beside its entry title.

A tab type can declare `multiple: true` for independent instances such as terminals. Each open receives a distinct content address, so placement and docking preserve those instances; ordinary pages retain per-pane uniqueness.

Default pages depend on the number of registered guide entries, not the number of tab types or open tabs. Exactly one entry opens its page directly; zero or multiple entries open the guide. Explicitly adding a guide still opens the guide, even with one entry. The sole docked guide is the only tab that cannot close; closing any other sole tab also collapses the column. The chip, context menu, and `close` API apply the same rule.

The guide tab is a muted compass over one entry capsule per `guide` entry the registered types contributed, in `order`, centred in the body; the guide has no words of its own. Its chip is titled New tab behind a plus glyph. Tabs in the strip are filled tabs on a 54px header row. The strip's add control opens a menu of New tab and the registered tools (Primary+Alt+2 to 6, with Shift to split), Open in split, and, with two panes, Maximize current pane; it stands in for the kit's split control. A capsule shows the entry's glyph — or the guide's quieter cube placeholder when the entry registered none — and its title; while at most four entries are listed, an entry that registered a `description` shows it under the title, and a longer list drops every description. Picking a default capsule calls `tab.actions.openTab(entry.kind, { replaceTab: true })`, so the guide gives way to the page it opened. A pane holds at most one guide tab. Choosing New tab from the add menu opens or focuses it in the menu's pane; opening the guide into a pane that already has one focuses it instead; a guide dragged, dropped, or docked into such a pane merges into it — the arriving guide closes and the pane's own is focused; `duplicateTab` on the guide records nothing. A split, an expanded empty root pane, and the pane a sole tab vacates by dropping on its own edge use the same default-page rule, one tab per new pane; the self-edge drop leaves the dragged tab focused. A plain `openTab('guide')` opens or focuses the guide only within the active or named pane. Splitting an empty pane does nothing and returns no new pane. The product allows two horizontal panes, initially equal, with divider ratios limited to 20%–80%. Insufficient width blocks a new split; with two panes already present, a body drop moves the tab between panes instead of creating a third. At the two-pane limit the split command is unavailable, and the menu's Open in split opens the tool in the other pane.

<a id="copy"></a>
## Copy

Every string in the column comes from the `sidebarRight` locale namespace, including the kit's accessible names. A tab's title is fixed when the tab is minted; a type's display name follows the current language.

<a id="model-experience"></a>
## Model Experience

None, as the package is a browser-side UI plugin layer that registers nothing model-facing.

#### KV Cache effect

None; this package neither assembles nor sends a provider request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Browser-local layout.** Layout does not synchronize between devices; provider-specific state requires its provider's recovery support.
- **No surface without a session.** State is keyed by session id, so the hero screen shows nothing on the right.
- **Hard-coded stacking.** The content tree uses a fixed stacking layer; floats reorder within it without raising that layer above menus.
- **Retained Session deletion.** Catalog absence alone does not retire an initialized retained View; its tab lifetimes and plugin teardown own release.
- **Undo is not exposed.** The recorded sequence is stepped only through the `@internal` service methods; product controls are deliberately absent.
- **Titles are fixed at open time.** A type's `title(address)` is captured into the record; a live title comes only from the optional title seat.
- **No content navigation stack.** Stepping back replays layout operations; an editor-style back/forward over visited content is not built.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
