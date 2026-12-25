---
description: "Docking layout kit for the orsus web client: a split tree of tabbed panes with invertible operations, planners, a linear history, and the components that render and drive it."
kind: "package-reference"
---

# @moonweaveai/orsus-client-ui-dockkit

English | [中文](README.zh.md)

## Summary

A docking layout kit: a split tree of tabbed panes with invertible operations, and the components that render and drive it. The Harness Web client is its first embedder; nothing in here knows that.

> **Internal engine.** This package is published because the Sidebar links it statically, not as a stable API: its exports — `LayoutState`, `LayoutOp`, the planners, `DockIntents`, `DockLabels`, `DockMode` — may change in any release, and none of them appears in a service interface (`ctx.sidebarRight` exposes operations, never layout snapshots or operation logs).

## Table of Contents

- [The two layers](#the-two-layers)
- [Embedding it](#embedding-it)
- [Interaction rules worth keeping](#interaction-rules-worth-keeping)
- [Build shape](#build-shape)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="the-two-layers"></a>
## The two layers

**The engine** is pure logic — no UI framework, no DOM, no host concepts.

- A normalized recursive split tree: `nodes` keyed by id, `rootId` for the docked root, `floats` bottom-to-top. `PaneId`, `SplitId`, and `TabId` are branded strings: only a `Mint` (or the kit's own DOM round trip) produces one, so a pane, a split, and a tab never stand in for one another or for a bare string. A floating panel is not a second concept — it is a pane whose `host` is `'float'`, capacity one tab, drawn with its own header instead of a chip in the strip.
- `applyOp(state, op)` returns the next state **and the operations that undo it**. Inverses are captured when an operation runs, because by undo time the pre-operation state is gone.
- Every operation carries the ids it creates, so `replay(initial, ops)` reproduces the same tree. The engine reads no clock and no random source.
- `Sequencer` keeps a linear history with one entry per intent: the operations one gesture or command produced step back and forward together, a run of consecutive focus-only entries steps as one, and a new entry after stepping back drops the forward branch.
- `planSettle` is the opt-in rule that keeps every docked pane populated after an intent: panes an intent emptied are merged away, and an emptied root pane is reseeded through the embedder's factory — withholding the factory keeps the merge and leaves the root pane empty. An embedder that wants empty panes simply does not call it, or calls it without a factory. `planDropTab` takes the same factory: with one, a sole tab released on its own pane's edge splits and the factory's tab backfills the pane it vacates (the dragged tab stays focused); without one that release changes nothing.
- `DockController` is the intent layer and an observable source (`subscribe` + `getSnapshot`, whose reference only changes when the layout does).

**The components** render a layout snapshot and report settled intents — one per gesture, never a drag frame. A drag previews in local state while the gesture's own facts stay in its closure; on release the net result leaves through one `DockIntents` call — a strip release reports the caret slot as drawn, the dragged chip counted, and `planPlaceTab` turns that into the reorder or the move. That is what lets an embedder record exactly one history entry per gesture. The docked surface draws one tab strip over all docked panes, for row and column splits and nested ones alike: one tablist listing each pane's tabs in pane order, so panes keep owning their tabs and only the drawing is shared. The focused docked pane's active tab is the selected chip; while more than one pane is shown, every pane's active chip is ringed and the focused pane carries a 2px accent line on its leading edge. The strip follows the WAI-ARIA tabs pattern with manual activation: the selected chip is in the tab order; Left and Right (wrapping), Home, and End move focus over all docked chips without selecting; Enter or Space selects the focused chip through the same intent as a click, which also focuses its pane. A chip points at its panel with `aria-controls` (in `DockSurface` only a visible chip does, one panel per pane), and the panel is labelled by the chip. Delete on a chip, and a middle click, close it; a double-click reports `onTabDoubleClick(paneId)`. Alt+Shift+Left and Right move the chip, across panes at the ends of its pane's run. A drag onto the strip lands in the pane whose run it is over; the slot between two runs ends the earlier one unless the pointer is over the later run's first chip. With `renderAddMenu` the add control opens the embedder's menu and the split control is not drawn. The add and split controls act on the focused docked pane. A set `maximizedPane` makes `DockLayout` show one docked pane alone — the focused one, so selecting a covered pane's tab brings it forward. A chip carries an icon, a title, and its close control (18px, out of the tab order); every tab is closable, the last one included. The context menu (a secondary press on the chip) carries the same close plus the embedder's items and renders in a portal positioned against the chip because the chip box clips its overflow; an add menu that would hold no item never shows. After the chips sits the add control, which asks the embedder (`DockIntents.addTab`) to seat its seeded tab; the embedder's `canAddTab(paneId)` decides whether it is drawn while that pane is focused. Copying a tab has no kit control — it is the embedder's API — and floating is the drag released clear of the surface.

Tab context menus show the close action name without a shortcut hint: they act on the clicked tab, while shortcuts can target another focused pane. An unmodified Escape dismisses the foreground tab menu without closing the tab and returns focus from a menu item to its tab without drawing a focus outline. Tab and arrow navigation retain the tab’s visible focus indicator. Composition and held-key repeats do not dismiss it.

<a id="embedding-it"></a>
## Embedding it

Everything host-specific arrives through props:

| Contract | Carries |
|---|---|
| `DockLabels` | every rendered string, already localized, accessible names included |
| `TabRenderer` | one tab's body (`renderTab`), drawn flush to the pane's edges and the unbordered strip's bottom edge with the insets it chooses, and optionally what its chip or panel header shows as a title (`renderTabTitle`, falling back to the record's `title`); the embedder dispatches on `tab.kind` |
| `DockIntents` | the settled results of every gesture |

`DockController` satisfies `DockIntents` as written, so an embedding can pass it to `DockLayout` for retained Sidebar layouts or `DockSurface` for recursive split trees. An embedder that routes through its own store implements the same method names instead. Two props carry control policy rather than gestures: `canSplit` (surface-wide, the pane budget; disables the split control with `splitPaneDisabled`) and `canAddTab(paneId)` (omits the add control while that pane is focused; leave it out to always draw it, and a `renderAddMenu` embedder gets it regardless). Hiding the add control moves nothing else in the strip. The kit adds one policy of its own, the room rule below, which disables the split control with `splitPaneNarrow`; `onRoom(fits)` reports its per-pane readings so an embedder splitting programmatically can honour the same rule.

`dropZones="horizontal"` offers two half-pane hints; once budget or width forbids another split, the whole body accepts a move. A hint is a dashed card inset 8px inside its region, showing the zone's glyph and `labels.dropZone[zone]`; the preview layer covers all tab-body content, while the card under the pointer takes the accent and its neighbour stays a quiet outline. `minPaneFraction` sets the preview minimum, and `planResizeSplit` accepts the same minimum for the committed operation. The Sidebar uses 0.2 and enforces two panes in its own store. The generic engine retains its tree and other split directions. `hideSplitWhenBlocked` hides a blocked split control — pane budget spent or pane too narrow — instead of rendering it disabled; its default is false.

A tab's `kind` is an opaque string. Seeded tabs are factories (`DockControllerOptions`), so what a fresh pane contains is the embedder's decision, not this package's. Content identity is the pair (`kind`, `contentId`): `findContentTab(state, contentId, kind?)` finds the tab showing it anywhere and `findPaneContentTab(state, paneId, contentId, kind?)` within one pane, and `planOpenContent` focuses that tab instead of opening another unless told `revealIfOpened: false`; an explicit `index` seats a new tab at a strip slot rather than at the end.

`DockLayout`, used by the Sidebar, keeps each tab in a stable DOM cell across selection, pane moves and floating. It accepts one docked pane or two horizontal panes; CSS Grid resolves their widths. `keepMounted(tab)` retains visited bodies and `active` controls Session visibility without reparenting content. With `stackBelow`, a surface narrower than that many pixels draws the two panes one above the other, each at least 155px tall with the surface scrolling when both do not fit: the persisted model stays a horizontal split with the same ratio, and the divider, drag direction, keyboard resizing and drop halves turn with it.

`DockSurface` is the docked area for the separate recursive renderer. Chrome around it — a rail, a collapsed presentation, any history controls — belongs to the embedder, which reads `state.expanded` and decides; the kit ships no undo/redo control of its own. Surface-wide controls the embedder does want on the surface go through the `chrome` prop, which the kit places at the far end of the one tab strip, so a surface needs no header row of its own. While `DockLayout`'s state is collapsed, or `active` is false, the strip is inert and invisible. `FloatLayer` owns its own gestures and positions panels in viewport coordinates, so it may be mounted anywhere, including a portal. Both float renderers keep the header at least 20px below the Windows caption (20px below the viewport top in native fullscreen), including newly opened and restored panels. Dragging and resizing start at the displayed position.

<a id="interaction-rules-worth-keeping"></a>
## Interaction rules worth keeping

The split control accepts localized tooltip text, separate effective keys through `splitPaneKeys`, and an ARIA combination from its embedder. Close controls receive their keys through `closeTabKeys`. A disabled control has a keyboard-focusable wrapper that explains the pane-budget or width restriction. Docked and floating pane containers can receive programmatic focus without entering the normal tab sequence or drawing a focus outline; their controls retain their own keyboard focus indicators. Tab navigation and selection use unmodified keys and leave composition input to its owner.

These are not stylistic; each one fixes a defect found in a real browser.

- **Capture the pointer** when a gesture starts. Without it any scroll container the pointer crosses can claim the gesture, which the browser reports as a cancelled pointer and an abandoned drag. Capture is hardening — the window listeners carry the gesture either way, so an environment without the API still works.
- **The chips give way; the strip's end controls never do.** The chip box takes the strip's remaining width (`flex: 1 1 0; min-width: 0`): chips share it, ending a long title in an ellipsis, down to a 98px basis (two chips may shrink to 78px, and a narrow box draws unselected chips as icons), and what still does not fit scrolls sideways on the wheel with no scrollbar drawn. A title that carries `data-dockkit-tab-narrow`, such as a device name, takes a 142px lone chip and a larger share of a pair. Whenever the selected tab, the row of chips, or the box's width changes, the box scrolls so the selected chip is in view with a 2px margin; a chip already in view moves nothing. The close control shows while the chip is selected, hovered, or holds focus and keeps its place otherwise. Chips are separated by a 3px slot, which draws the caret during a drag. The add, split, and chrome controls are `flex: none`, so they keep their width and place. The surface's `min-width: 0` and the pane's `overflow: hidden` stop a body's longest unwrapped line from widening a pane past its box.
- **The chip box scrolls, but never claims a gesture.** A horizontal scroller would take press-and-move for itself and cancel the pointer; the box, the chips, and the strip set `touch-action: none` and the gesture captures the pointer, so a press-and-move on a chip is a drag and only the wheel scrolls the box.
- **A split needs room for two working halves.** A pane splits into equal halves. Horizontally each half must be as wide as the strip's fixed part — its width minus the chip box, which is the padding, the gaps, and every control — plus one chip at its 98px minimum; neither divider takes layout room (its line paints over the seam), so `SPLIT_MINIMUMS.divider` is 0. A column split, which only an edge drop makes, needs each half to hold a 48px body: one 13px secondary line at 1.6 line-height inside 12px of the body's own insets; the strip is above both halves. `halvesFit` in `geometry.ts` is the arithmetic; `measure.ts` reads the rectangles after every commit and whenever the surface resizes, because the layout state carries fractions, never pixels, and the engine's planners stay that way. While the focused pane has no room the split control stays, disabled with `splitPaneNarrow` (hidden instead under `hideSplitWhenBlocked`), and a pane without room offers no edge drop zone for that axis (the release is then not a move). Under `hideSplitWhenBlocked` the split control's own footprint — its box plus the strip's gap — is left out of the fixed part: hiding the control sheds exactly that footprint, so a reading that counted it would flip with the control's visibility and re-render forever. A pane the user narrows afterwards keeps its size: the rule only decides its next split.
- **Focus lands on click, not on press.** A state change between `pointerdown` and the first `pointermove` rebuilds the pressed subtree, and a replaced element cancels the pointer. It also keeps a drag from recording a redundant focus operation first. The strip is outside every pane, so a click on a chip or a control reports only that control's own intent. A floating panel's grip and corner report through their gesture the same way — a press released in place is a click that raises the panel, and a drag records only the move or resize, whose operation raises it — while a press on the panel's body raises it directly. A click on the pane that is active already, a click or key on that pane's selected chip, or a press on the panel that is active and on top already, changes nothing and records nothing.
- **A control nested inside a draggable chip stops its own press.** Otherwise the press starts a drag, captures the pointer, and the nested control's click never lands.
- **Emphasis takes the platform's accent, never `--dsw-alias-brand-primary`.** This platform binds `brand-primary` to its near-black (light) or near-white (dark) foreground, so the drop caret and the drop-zone hint use `--dsw-alias-brand-accent`, as the trajectory views do; a hovered divider takes the caption label ink instead, reading as a handle rather than a highlight. A floating panel draws no border — the menu's shadow (`--dsw-elevation-prominent`) outlines it — and the active panel gets no heavier frame: it is already on top and casts the same shadow; a darker frame around it read as a defect.

<a id="build-shape"></a>
## Build shape

The package is statically linked: tsdown's `staticLinked` preset emits one browser ESM bundle at `lib/index.js` (every bare specifier stays an import, sourcemaps chain to the sources) and ships the stylesheet under `lib/` at its `src`-relative path, and the Web shell resolves the package name and bundles that artifact itself, so vite stays the only owner of class hashing. One consequence is load-bearing — the kit keeps **one** stylesheet, `dockkit.module.css`, because a consumer de-duplicates injected sheets by file name and a collision would drop one silently.

<a id="model-experience"></a>
## Model Experience

None, as the package is a browser-side docking layout engine and component set that registers nothing model-facing.

#### KV Cache effect

None; this package neither assembles nor sends a provider request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Size semantics are deliberately small**: fractional weights with one minimum-size clamp. No snap, priority, or preferred size, so the cascading-squeeze behaviour of a full splitview is absent.
- **Touch is untuned.** Gestures are pointer-based and `touch-action` is set where a scroller would otherwise interfere, but no touch-specific tuning has been done.
- **Accessibility is incomplete**: only the `DockLayout` divider has the `separator` role and keyboard resizing (arrow keys, Enter or double-click for equal halves), and there is no keyboard route to split or float.
- **No published stylesheet contract.** Consumers get hashed module class names; the kit exposes no theming API beyond the `--dsw-*` custom properties it reads.

<a id="dev-note"></a>
### Dev Note

Menus use the shared `MenuSurface` material, including the macOS backing for background blur; custom content follows the [menu rules](../../../docs/web-styling.md#component-rules).

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

The embedder supplies effective close keycaps and ARIA combinations for tab and floating close controls. Close controls expose the same tooltip on hover and keyboard focus, and an embedder's `closeTabNamed` label adds the tab title to a close control's accessible name. Tab close tooltips stay hidden while their pane's context menu is open.

</details>
