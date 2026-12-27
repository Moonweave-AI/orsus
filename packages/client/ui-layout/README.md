---
description: "Shell layout for the Web GUI: the three-column AppFrame whose right column is a track for an edge-anchored panel, the panel-geometry service, and theme presentation; for users and maintainers of the window chrome."
kind: "package-reference"
---

# @moonweaveai/orsus-client-ui-layout

English | [中文](README.zh.md)

## Summary

This package provides the Web GUI's three-column AppFrame, edge-column widths, and `ctx.layout` presentation control. The right column concedes space before the center. When 388px of Conversation and a 320px panel do not fit beside each other, the right panel takes a row under the Conversation instead. The theme presenter owns color scheme, alias tokens, font sizes, font lists, and document metadata. Layout state resets on reload.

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

Mod+Backslash toggles the left sidebar through the same layout action used by its controls. The shortcut command is unavailable behind modal dialogs and yields to terminal input. The right sidebar splits panes with Mod+Shift+Backslash.

The root registration follows the Session controller and UI scope adapter lifetimes, withdrawing before either provider becomes unavailable and registering again after replacement. The root slot composes the sidebar, a flat center panel separated from it by a hairline, and the right column. The sidebar spans 248–420px and defaults to 284px. At 1024px and wider, closing it hides the column, and the reopen control takes the page header's leading position; focus follows from one toggle to the other. In Web windows 860–1023px wide the sidebar rests in a 56px rail, and expanding it opens a drawer over the content; narrower windows hide the rail and keep the same drawer, at most 320px wide with 40px of the viewport left uncovered. The drawer slides in from the left. Desktop platforms have no rail and use the drawer below 1024px. Opening the right panel dismisses an open drawer. Navigation closes the drawer; the addressed page and the first Session arriving during startup do not. The right panel defaults to 408px. Dragging sets a pixel preference between 320px and 720px that survives closing and resizing. To protect 388px for the center, the frame first reduces the panel to 320px and then docks it under the Conversation. Fullscreen covers the navigation, Conversation and bottom row without remounting them. They cannot take focus while covered. Restore returns to the preferred widths or the bottom row that fits the current window. The panel takes and releases its track without a transition; its handle is absent while it is closed, expanded or docked below.

Global panels occupy the root-scoped `main` keyed slot; `conversation` is the reserved key for the Conversation. `ctx.layout.selectPanel(id)` selects a registered panel, and `null` selects the Conversation without changing the current Session. The `#/files` and `#/customize` routes use the shared panel IDs exported by `ui-slots`. The root-scoped `shell.notice` list places optional notices above the current center panel. The single root-scoped `shell.topbar.root` seat renders the Space name before a registered breadcrumb path only while the sidebar is out of view: collapsed, or a drawer in a narrow window. The page bar marks itself `data-window-drag`, so it drags the window on macOS. The root-scoped `shell.topbar` list places quiet icon buttons at the right end of the top bar while a main panel other than the Conversation is selected; a page without a breadcrumb path still gets an empty top bar so the buttons never overlay its header. A page that draws its own header and opens its own panel marks that toggle with `data-page-panel-toggle`; the frame places it in the page corner, after the shared buttons. Breadcrumb sources drop crumbs whose id is `group` or ends in `:group`, so every path starts at the page.

The browser layout publishes the current URL fragment through `ctx.layout.hash`. Panel owners can subscribe to this source for routes within their panel. The shell publishes changes from browser history and from its own panel selection.

<a id="breadcrumbs"></a>
### Hierarchical breadcrumbs

A panel owner registers the path for its main panel with `ctx.breadcrumbs.register(panelId, source)`; `null` names the Conversation. Wrap the call in `ctx.effect()`. The source is an observable list of `{ id, label, select? }`, derived from the owner's current selection, from the navigation group down to the shown entity. A crumb with `select` renders as a button; a crumb without it, such as a group, is plain text, and the last crumb is always inert. A rejected `select` keeps the current page and shows a failure beside the path. A second source for one panel throws. The hierarchy replaces the contextual trail while the selected panel's path is not empty; otherwise the frame shows the trail.

<a id="side-peek"></a>
### Side peek

`ctx.sidePeek` previews an entity over the current panel without mounting a second main panel. An owner declares a branded `PeekKind` with `register(kind, { crumbs, expand })` and contributes the body to the `shell.peek` keyed slot under the same key; the body receives the branded `id`. `open({ kind, id })` throws unless both exist, and pushes the target unless it is already on top. `back()` pops one entry, and `expand()` runs the owner's full-page command before closing; a rejection keeps the peek open and reports it, also when the command had already navigated. The header shows the owner's crumbs as plain text, with Back above one entry. The close button, Escape, the scrim, `selectPanel`, and `beginNavigation` close the whole stack.

A `Sheet` rendered inside a peek body covers that body instead of opening a second dialog, and takes Escape first. Before the peek replaces or removes the body, it asks each outermost dialog opened from that body to close, newest first, and each asks the dialogs nested in it before itself; when one stays open, `open`, `back`, and `close` return false and nothing changes. A connection reset leaves the stack: it also follows a reconnect as the same identity, and this package receives no identity-change signal, so each body owns refreshing or withdrawing its data. Removing a kind's definition or body drops its entries.

<a id="right-panel"></a>
### One right-side panel

`ctx.rightPanel.claim(kind, requestClose)` admits at most one peek, sheet, or dock. The holder is asked to close first; if it refuses or throws, the claim returns undefined and the new opener must not open. A successful claim returns the release disposer. The side peek claims through this coordinator, as does every top-level `Sheet` rendered in the frame; nested sheets belong to their parent. The center column also holds a seat beside the top bar: a page's `OverlayPanel` with `besideBar` renders there at full height through `PagePanelSeatContext`. A sheet closes by flushing React synchronously, so call `claim` and `sidePeek.open` from event handlers or microtasks, not from rendering or effects.

The contextual trail records committed destinations from panel owners. An owner can withdraw its current destination after closing it. Back and ancestor buttons reopen the exact destination through its owner. When restoration fails, the current panel and trail stay visible. The trail is held in the current Client connection and clears when the connection resets. Modal and Sheet breadcrumbs show the source page and open dialogs. The default header uses the foreground heading as the final crumb. Returning closes the intervening dialogs from top to bottom and stops when a dialog declines to close. Returning to the current source leaves its selection in place.

A panel owner can replace the current crumb when the owner knows that two destinations represent the same setup. It supplies the expected current identity so an intervening navigation keeps its own crumb.

The single root-scoped `shell.bottom` slot spans the full width below the three columns. Its occupant controls its own height and visibility; the columns shrink by that height, and empty content reserves no space. Main-panel navigation preserves the bottom component; a main page that renders `data-shell-hide-bottom`, as Settings does, hides the row without unmounting it. Column resize handles stop above it, while `shell.overlay` covers the whole frame. The default composition leaves this slot empty. Each column resize handle is a focusable separator: the arrow keys move it by 16px (64px with Shift), Home and End select the narrowest and widest column, and Enter or a double click restores the default width.

<a id="window-chrome-seat"></a>
### Window-chrome seat

On macOS the main column and docked tools reach the window edges. A single divider separates adjacent columns. The top row stays aligned with the native controls.

On macOS desktop (`html[data-platform='darwin']`, set only by the desktop preload) a collapsed sidebar hides its column entirely instead of keeping the rail, and the frame mounts the single root-scoped `shell.leading` seat at its top-left — beside the hiddenInset traffic lights, over every main panel; ui-sidebar occupies it with the reopen and New Session controls. The frame also mounts the seat on every platform while a narrow window's drawer is closed; off macOS it then holds only the reopen control, 28px wide at x = 28px, in the page header's leading position. While the seat is mounted the frame publishes `--dsw-frame-leading-clearance`, the inline band the window chrome occupies measured from the frame's left edge; a main panel whose content reaches the top-left corner pads by it so nothing lands under the lights or the controls. The frame also always publishes `--dsw-frame-top-clearance` (48px) on the root element, the constant step below the window's top strip; entry pages in the main panel (plugin manager and similar, not the conversation) pad their top by it. The frame declares no darwin drag of its own: every chrome row marks itself `data-window-drag`, ui-web base.css turns that mark into the one darwin drag rule, and the row's own box is therefore the window's draggable geometry — a row's blank runs drag while its controls stay clickable. The frame's remaining drag rule is the Windows caption row, which belongs to that platform. The hidden sidebar keeps its state and its controls neither draw nor receive pointer events.

Windows Electron's `data-windows-titlebar` marker reserves the caption height above all columns and removes the collapsed sidebar rail. The flat content panel begins below the caption. Ordinary Web documents do not receive the marker; macOS retains its separate layout.

The root publishes `--dsw-frame-top-clearance` for the reserved strip (48px on macOS, the caption height on Windows), and `--dsw-frame-overlay-top` adds 20px for dialogs and menus. Native fullscreen reduces the overlay inset to 20px; dialogs retain their own 24px minimum. `--dsw-frame-chrome-top` excludes the Windows caption from modal mask painting and becomes zero in fullscreen. The full-viewport modal layer still blocks background clicks. Plain browser documents publish none of these native values. At phone widths the frame publishes `--dsw-frame-navigation-inset` to keep in-frame overlays above the bottom tabs.

The center panel shows a connection banner while the Host transport is disconnected or reconnecting. Its action requests an immediate reconnect through the existing transport. The current panel stays mounted, and the banner disappears when the connection recovers. Its close button hides it until the connection drops again.

Frame and right-chrome resize notifications coalesce into one measurement per animation frame. Page content updates do not remeasure the chrome; inserting or removing its element schedules a new measurement. Unmount cancels the pending frame and disconnects both observers.

### Theme presentation

The presenter consumes resolved theme snapshots and projects them onto the document: `html { color-scheme }` for native UA chrome, `body[data-ds-dark-theme]` from the active color scheme, the theme's alias tokens, `--dsw-content-font-size`, `--dsw-code-font-size`, `--dsw-terminal-font-size`, and each non-empty font-list variable (`--dsw-font-family-text`, `--dsw-font-family-code-user`, `--dsw-font-family-terminal`) as inline variables on body, and one owned `<meta name="theme-color">` whose content follows the computed body background. Disposing the presenter removes its metadata node with its other global writes.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

`selectPanel(id)` checks the live `main` registry before changing selection; an absent key throws and leaves the current panel intact. `beginNavigation()` returns an abort signal for an asynchronous UI navigation. A later call, a valid panel selection (including repeated selection), or layout disposal aborts that signal without cancelling underlying Session creation. Consumers check the signal before committing navigation or moving drafts.

One registration declares the frame slots and binds `ctx.layout` methods `selectPanel`, `toggleSidebar`, `openRightbar(wide)`, and `closeRightbar`. One root store separates `panelInfo` selection from `layoutInfo` measurements, width preferences, and presentation reports. `ctx.layout.panelInfo` and the standard `usePanelInfo` hook share the same selection source; AppFrame subscribes to the stable layout object. The `rightbar` owner supplies the panel's `width` and `below`. While `below` holds, the frame gives a shown panel the row under `main`, reserves no right track and draws no right width handle; a `wide` report makes that row taller (`data-rightbar-tall`). AppFrame keeps the column containers mounted. The right column's root controller renders `rightbar.session` through `SessionProvider` only while the Conversation is selected; its unmount report releases the track. The independent title component uses the selected Session title only while the Conversation is visible, with the build-configured product title or localized `common.brand.localBuild` as its fallback; locale revisions update that fallback. The theme presenter is a second effect: pure DOM writes from resolved snapshots — initial state through the getter once, then event-driven only, with no React path. It applies palette, font-size, font-list, and token variables before measuring the rendered background as the single color authority.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

Read these pages when the layout surface is not enough. They move from the frame to the columns it renders and the theme it presents.

- [ui-sidebar](../ui-sidebar/README.md) — occupies the `sidebar` column and its seats.
- [ui-conversation](../ui-conversation/README.md) — occupies the `main` key `conversation`.
- [ui-sidebar-right](../ui-sidebar-right/README.md) — occupies the `rightbar` column with one docking surface per session.
- [ui-theme](../ui-theme/README.md) — the theme seam whose resolved snapshots the presenter consumes.
- [Web client architecture](../../../docs/subsystems/web-client.md) — how browser plugin rows load and register slots.

-----

<a id="model-experience"></a>
## Model Experience

None, as the layout shell manages browser viewing state; nothing here reaches a model request.

#### KV Cache effect

None; this package neither assembles nor sends a provider request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>


These limits define the current layout behavior. They are current package constraints, not a general window-manager comparison or a task backlog.

- **Panel geometry is transient** — reload restores the sidebar default and the right panel hidden; each dragged width is one frame-wide preference, not a per-Session fact.
- **Extremely narrow windows** — with the right panel closed or docked below, the center may still fall below 388px.
- **The history trail remains** — panels without a breadcrumb source, and every dialog header, still use `ctx.navigationTrail`.
- **Track and panel travel on one shared curve only while animating** — during a discrete open/close the frame sets `data-animating` and its track transition and the occupant's slide read the same duration and easing variables; an occupant that used its own would detach the panel's edge from the conversation's while squeezing. Drags and instant presentation switches run transition-free, so the curve does not cover them.
- **No scroll anchoring during squeeze reflow** — layout changes may move the reader's viewport.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
