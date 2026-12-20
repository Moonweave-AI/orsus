---
description: "Shell layout for the Web GUI: the three-column AppFrame whose right column is a track for an edge-anchored panel, the panel-geometry service, and theme presentation; for users and maintainers of the window chrome."
kind: "package-reference"
---

# @moonweaveai/orsus-client-ui-layout

English | [中文](README.zh.md)

## Summary

This package provides the Web GUI's three-column AppFrame, edge-column widths, and `ctx.layout` presentation control. The right column concedes space before the center; its occupant renders fullscreen while the frame retains the wide-screen track underneath. The theme presenter owns color scheme, alias tokens, font sizes, font lists, and document metadata. Layout state resets on reload.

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

Mod+Backslash (Web: Mod+Alt+Backslash) toggles the left sidebar through the same layout action used by its controls. The shortcut command is unavailable behind modal dialogs and yields to terminal input. The right sidebar splits panes with Mod+Shift+Backslash.

The root registration follows the Session controller and UI scope adapter lifetimes, withdrawing before either provider becomes unavailable and registering again after replacement. The root slot composes the sidebar, a flat center panel separated from it by a hairline, and the right column. The sidebar spans 248–420px, defaults to 256px, and retains a 56px rail when collapsed in wide Web windows. Below 1024px, the sidebar opens as a drawer over the inset content panel. At 760px or narrower, bottom tabs replace the header and the content panel fills the width. Opening the right panel dismisses an open drawer. The right dock defaults to 36% of the width beside the sidebar, between 360px and 520px. Dragging sets a pixel preference that survives closing and resizing, with the displayed width capped at 70% of the frame. To protect 400px for the center, the frame first reduces the right panel to 300px, then reports insufficient room so its occupant closes it, and only then compresses the center further. Dragging has no transition delay; the right handle is absent while closed or fullscreen.

Global panels occupy the root-scoped `main` keyed slot; `conversation` is the reserved key for the Conversation. `ctx.layout.selectPanel(id)` selects a registered panel, and `null` selects the Conversation without changing the current Session. The Plugins page contributes one of the shipped global panels. The root-scoped `shell.notice` list places optional notices above the current center panel. The single root-scoped `shell.topbar.root` seat renders the Space crumb before the breadcrumb path. The root-scoped `shell.topbar` list places quiet icon buttons at the right end of the top bar while a main panel other than the Conversation is selected; a page without a breadcrumb path still gets an empty top bar so the buttons never overlay its header. Breadcrumb sources drop crumbs whose id is `group` or ends in `:group`, so every path starts at the page.

<a id="breadcrumbs"></a>
### Hierarchical breadcrumbs

A panel owner registers the path for its main panel with `ctx.breadcrumbs.register(panelId, source)`; `null` names the Conversation. Wrap the call in `ctx.effect()`. The source is an observable list of `{ id, label, select? }`, derived from the owner's current selection, from the navigation group down to the shown entity. A crumb with `select` renders as a button; a crumb without it, such as a group, is plain text, and the last crumb is always inert. A rejected `select` keeps the current page and shows a failure beside the path. A second source for one panel throws. The hierarchy replaces the contextual trail while the selected panel's path is not empty; otherwise the frame shows the trail.

<a id="side-peek"></a>
### Side peek

`ctx.sidePeek` previews an entity over the current panel without mounting a second main panel. An owner declares a branded `PeekKind` with `register(kind, { crumbs, expand })` and contributes the body to the `shell.peek` keyed slot under the same key; the body receives the branded `id`. `open({ kind, id })` throws unless both exist, and pushes the target unless it is already on top. `back()` pops one entry, and `expand()` runs the owner's full-page command before closing; a rejection keeps the peek open and reports it, also when the command had already navigated. The header shows the owner's crumbs as plain text, with Back above one entry. The close button, Escape, the scrim, `selectPanel`, and `beginNavigation` close the whole stack.

A `Sheet` rendered inside a peek body covers that body instead of opening a second dialog, and takes Escape first. Before the peek replaces or removes the body, it asks each outermost dialog opened from that body to close, newest first, and each asks the dialogs nested in it before itself; when one stays open, `open`, `back`, and `close` return false and nothing changes. A connection reset leaves the stack: it also follows a reconnect as the same identity, and this package receives no identity-change signal, so each body owns refreshing or withdrawing its data. Removing a kind's definition or body drops its entries.

<a id="right-panel"></a>
### One right-side panel

`ctx.rightPanel.claim(kind, requestClose)` admits at most one peek, sheet, or dock. The holder is asked to close first; if it refuses or throws, the claim returns undefined and the new opener must not open. A successful claim returns the release disposer. The side peek claims through this coordinator, as does every top-level `Sheet` rendered in the frame; nested sheets belong to their parent. A sheet closes by flushing React synchronously, so call `claim` and `sidePeek.open` from event handlers or microtasks, not from rendering or effects.

The contextual trail records committed destinations from panel owners. An owner can withdraw its current destination after closing it. Back and ancestor buttons reopen the exact destination through its owner. When restoration fails, the current panel and trail stay visible. The trail is held in the current Client connection and clears when the connection resets. Modal and Sheet breadcrumbs show the source page and open dialogs. The default header uses the foreground heading as the final crumb. Returning closes the intervening dialogs from top to bottom and stops when a dialog declines to close. Returning to the current source leaves its selection in place.

A panel owner can replace the current crumb when the owner knows that two destinations represent the same setup. It supplies the expected current identity so an intervening navigation keeps its own crumb.

The single root-scoped `shell.bottom` slot spans the full width below the three columns. Its occupant controls its own height and visibility; the columns shrink by that height, and empty content reserves no space. Main-panel navigation preserves the bottom component. Column resize handles stop above it, while `shell.overlay` covers the whole frame. The default composition leaves this slot empty.

<a id="window-chrome-seat"></a>
### Window-chrome seat

On macOS desktop (`html[data-platform='darwin']`, set only by the desktop preload) a collapsed sidebar hides its column entirely instead of keeping the rail, and the frame mounts the single root-scoped `shell.leading` seat at its top-left — beside the hiddenInset traffic lights, over every main panel; ui-sidebar occupies it with the reopen and New Session controls. While the seat is mounted the frame publishes `--dsw-frame-leading-clearance`, the inline band the window chrome occupies measured from the frame's left edge; a main panel whose content reaches the top-left corner pads by it so nothing lands under the lights or the controls. The frame also always publishes `--dsw-frame-top-clearance` (48px) on the root element, the constant step below the window's top strip; entry pages in the main panel (plugin manager and similar, not the conversation) pad their top by it. The frame declares no darwin drag of its own: every chrome row marks itself `data-window-drag`, ui-web base.css turns that mark into the one darwin drag rule, and the row's own box is therefore the window's draggable geometry — a row's blank runs drag while its controls stay clickable. The frame's remaining drag rule is the Windows caption row, which belongs to that platform.

Windows Electron's `data-windows-titlebar` marker reserves the caption height above all columns and removes the collapsed sidebar rail. The flat content panel begins below the caption. The frame publishes `--dsw-windows-content-radius` and `--dsw-windows-sidebar-width` for ui-sidebar-right's fullscreen corner and sidebar clearance. Ordinary Web documents do not receive the marker; macOS retains its separate layout.

The root publishes `--dsw-frame-top-clearance` for the reserved strip (48px on macOS, the caption height on Windows), and `--dsw-frame-overlay-top` adds 20px for dialogs and menus. Native fullscreen reduces the overlay inset to 20px; dialogs retain their own 24px minimum. `--dsw-frame-chrome-top` excludes the Windows caption from modal mask painting and becomes zero in fullscreen. The full-viewport modal layer still blocks background clicks. Plain browser documents publish none of these native values. At phone widths the frame publishes `--dsw-frame-navigation-inset` to keep in-frame overlays above the bottom tabs.

The center panel shows a connection banner while the Host transport is disconnected or reconnecting. Its action requests an immediate reconnect through the existing transport. The current panel stays mounted, and the banner disappears when the connection recovers.

Frame and right-chrome resize notifications coalesce into one measurement per animation frame. Page content updates do not remeasure the chrome; inserting or removing its element schedules a new measurement. Unmount cancels the pending frame and disconnects both observers.

### Theme presentation

The presenter consumes resolved theme snapshots and projects them onto the document: `html { color-scheme }` for native UA chrome, `body[data-ds-dark-theme]` from the active color scheme, the theme's alias tokens, `--dsw-content-font-size`, `--dsw-code-font-size`, `--dsw-terminal-font-size`, and each non-empty font-list variable (`--dsw-font-family-text`, `--dsw-font-family-code-user`, `--dsw-font-family-terminal`) as inline variables on body, and one owned `<meta name="theme-color">` whose content follows the computed body background. Disposing the presenter removes its metadata node with its other global writes.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

`selectPanel(id)` checks the live `main` registry before changing selection; an absent key throws and leaves the current panel intact. `beginNavigation()` returns an abort signal for an asynchronous UI navigation. A later call, a valid panel selection (including repeated selection), or layout disposal aborts that signal without cancelling underlying Session creation. Consumers check the signal before committing navigation or moving drafts.

One registration declares the frame slots and binds `ctx.layout` methods `selectPanel`, `toggleSidebar`, `openRightbar(track, fullscreen)`, and `closeRightbar`. One root store separates `panelInfo` selection from `layoutInfo` measurements, width preferences, and presentation reports. `ctx.layout.panelInfo` and the standard `usePanelInfo` hook share the same selection source; AppFrame subscribes to the stable layout object. The `rightbar` owner supplies actual `width`, `viewportWidth`, and normal-presentation eligibility `canShow`; insufficient room causes a deterministic close, never automatic reopening on widening. Fullscreen hides the width handle without releasing a track the occupant retains. AppFrame keeps the column containers mounted. The right column's root controller renders `rightbar.session` through `SessionProvider` only while the Conversation is selected; its unmount report releases the track. The independent title component uses the selected Session title only while the Conversation is visible, with the build-configured product title or localized `common.brand.localBuild` as its fallback; locale revisions update that fallback. The theme presenter is a second effect: pure DOM writes from resolved snapshots — initial state through the getter once, then event-driven only, with no React path. It applies palette, font-size, font-list, and token variables before measuring the rendered background as the single color authority. Fullscreen presentation suppresses grid and handle transitions; its occupant reports the new columns only after covering the frame. Fullscreen exit keeps transitions suppressed while the frame installs its destination geometry: close removes the right track, and restore retains it. Subsequent normal geometry actions restore ordinary transitions.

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
- **Extremely narrow windows** — after the right panel closes, the center may still fall below 400px.
- **The history trail remains** — panels without a breadcrumb source, and every dialog header, still use `ctx.navigationTrail`.
- **Track and panel travel on one shared curve only while animating** — during a discrete open/close the frame sets `data-animating` and its track transition and the occupant's slide read the same duration and easing variables; an occupant that used its own would detach the panel's edge from the conversation's while squeezing. Drags and instant presentation switches run transition-free, so the curve does not cover them.
- **No scroll anchoring during squeeze reflow** — layout changes may move the reader's viewport.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
