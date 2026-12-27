---
description: "Sidebar shell plugin for the orsus web client: brand row, New Session action, collapse control, scroll-aware region seat, and bottom-pinned Settings seat."
kind: "package-reference"
---

# @moonweaveai/orsus-client-ui-sidebar

English | [中文](README.zh.md)

Desktop product events use the optional [product analytics service](../product-analytics/README.md); ordinary Web interactions are excluded.

## Summary

Use the sidebar to switch Spaces, search or start a Session, and browse pages, files, and Sessions. Collapse groups individually or collapse the sidebar to free screen space. Open Settings from the account menu at the bottom of the sidebar. On Desktop, the icon beside the account opens full-screen control. A dot indicates an active session. While the agent is on the computer, the expanded sidebar footer shows its phase, latest operation (including distinct capture and inspection labels), and latest thought; select it to bring the full-screen bar back, or stop the session there.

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

The optional `sidebar.space.switcher` slot displays the active Space and its switch menu. The command palette fills `sidebar.command` with **Search or jump to**. The adjacent plus starts a new Session. The `sidebar.actions` slot places global utilities after navigation. While the sidebar is hidden, a search button beside the sidebar toggle opens the same search as `Cmd/Ctrl+K`, with the same label and shortcut hint; `uiWorkspace.searchEntry` supplies them. A search asked for while the sidebar shows pages or files brings the Session list back, which opens it (`uiWorkspace.searchRequested`).

Space, Files, and Sessions follow the panel navigation in that order. In the collapsed rail the section switcher is one button per section, which expands the sidebar on that section. The space and file sections fill `sidebar.navigation`, the session browser fills `sidebar.workspaces`, and the account menu fills `sidebar.settings`. Recent fills the single `sidebar.recent` seat after the session browser, and the Getting started pill fills the single `sidebar.onboarding` seat above the account footer. Favorites also fills `sidebar.navigation`: Favorites pins the current panel and lists pinned panels, and Recent lists the last opened panels with a clear action. Both lists belong to the member and are stored as member preferences, so every device shows the same ones; browser storage keeps a copy for the first paint and for a Host without member preferences, and the first load sends a browser-only list to a Host that holds none. The panel navigation stays pinned to the top while these sections scroll, and the Inbox is the only notification surface.

### Space identity and New Session

When a Space switcher is absent, the expanded sidebar displays the brand mark and name. On Web and Windows desktop the fallback wordmark also starts a new Session. A complete local build identifies itself with `version[-commit][-dirty]`. New Session uses the Workspace provided by a scoped action, the current Session’s Workspace, or the most recently active Workspace in that order. When no Workspace exists, it opens the blank New Session page. Icon-only controls display the effective shortcut in their tooltip and expose it in `aria-keyshortcuts`.

### Global panel entries

Plugins add an icon component to the root-scoped `sidebar.panellist` list with an `id`, optional `order`, and a string or locale-aware `label`. The same id addresses the component registered in the layout's root-scoped `main` keyed slot; selecting a missing main entry throws without changing the current selection. The label supplies plain visible text, the accessible name, and the collapsed tooltip. Each row reads its own selected state through `usePanelInfo`; moving DOM focus to search or a directory picker does not change the displayed panel or its selected row. With no registrations, neither the list nor spacing for it is rendered. The shipped composition registers no example panel. An optional `sidebar.panel.badge` contribution uses the same panel id and renders one count span when attention is required. The count describes that row to assistive technology and appears as a dot on the collapsed rail.

A page that registers a breadcrumb path shows its hierarchy. Opening a different panel from the sidebar clears the history that panels without such a path keep; selecting the active row preserves it. Use the fixed `g` sequences listed in the keyboard shortcut reference to open an installed panel from the page.

### Two-level navigation

Messages and More replace the Space selector, quick actions, primary navigation and section tabs. Back restores the selected section and its scroll position. The account row remains available. New Session shows its name without a Workspace label or path. A page can call `sidebarNavigation.openView` to reopen its list without changing the active conversation. The sidebar expands only when closed.

The sidebar keeps Home, Inbox, Messages, and Projects & tasks visible when their panels are registered. **More** lists Org & agents, Automations, Customize, and other registered panels. Goals and Calendar have tabs in Projects & tasks. Their standalone panels remain available through the command palette, keyboard shortcuts, and URL hashes.

Narrow windows show the sidebar as a navigation drawer: below 860px on Web and below 1024px on desktop. While it is closed, the sidebar button in the frame's `shell.leading` seat opens it. Escape, the scrim, or choosing a panel closes the drawer and restores focus to the opener.

### Collapse behavior

The sidebar and conversation-header toggles show the effective shortcut from the command catalog in their hover and keyboard-focus tooltips and `aria-keyshortcuts`. An unbound command shows only the action label.

The top expand button hosts the optional, non-interactive `sidebar.toggle.badge` slot while collapsed. Its occupant supplies status and tooltip content without adding another action or changing the button's navigation behavior. The frame's `shell.leading` button that reopens a hidden sidebar hosts the `shell.leading.badge` slot on the same terms.

During a live collapse, the expanded content fades out at its current width, the upper controls share one fade and leftward translation into the 56px rail, and the layout's column slide ends the motion. A page that starts collapsed renders the rail statically, and reduced-motion mode disables both transitions. The bottom-pinned `sidebar.settings` control shares the fade timing but has no horizontal translation.

On Windows Electron, `html[data-windows-titlebar]` fixes the sidebar toggle in the caption's top-left corner in both states, aligned with New Session's left edge only when expanded. The expanded brand sits below the caption and above New Session, beside search. Collapsing hides the brand and sidebar content and places New Session between the sidebar toggle and the Desktop-owned menus. The sidebar sets the root `--dsw-windows-menu-start` to 84px when collapsed; the Desktop preload uses it to position its menu after New Session and defaults to 48px when expanded. Caption icon buttons use centered 16px glyphs in 28px controls with the compact control radius and exclude themselves from the window drag region. The sidebar toggle and New Session bubbles open below the caption, where the Desktop-owned menu text cannot cover them; an occupying `sidebar.toggle.badge` chooses its own bubble side. A collapsed sidebar also places a search button at the caption, which moves the menu start to 116px.

### macOS desktop

Under `html[data-platform='darwin']` (set only by the desktop preload) the expanded column opens with a 52px top strip that clears the hiddenInset traffic lights and carries the collapse toggle; the strip and the logo row below each mark themselves `data-window-drag`, so each row's own box is the window's drag region (ui-web base.css declares the one darwin drag rule), and the brand wordmark is not a New Session shortcut there — the quick-action button starts a new Session — and collapsing hides the column entirely instead of leaving the rail. The package registers `HeaderLeadingControls` into the frame's `shell.leading` window-chrome seat (ui-layout), which mounts it — the open-sidebar and New Session controls beside the traffic lights — only while the column is hidden, over every main panel. The [Desktop reference](../../../apps/desktop/README.md) owns window integration.

<a id="scrollbars"></a>
### Scrollbars

Panel navigation, Space, Files, and Sessions share one scrolling region. The top controls and the account menu stay in place. A stable gutter holds the scrollbar, which stays visible for two seconds after the pointer leaves the sidebar.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The shell is pure composition: `SidebarRootComponentProps` composes the layout owner share, the global `useSessions` and `useWorkspaces` hooks, the declared brand, the `sidebar.workspaces`, `sidebar.navigation`, and `sidebar.settings` child slots, and injected navigation callbacks. Panel entries and their optional titles use the same composition path. Panel metadata is derived from list registrations and locale changes; selection belongs to the layout store.

### Slot discipline

Declaration-aware `slots.inject()` lets a replacing package activate before or after the sidebar. The foot is the `sidebar.settings` seat: the sidebar renders only the bottom-pinned layout slot and shares its column state (`wide`). The `/client` exports are the plugin body (`apply`/`inject`) plus the contract types only; SidebarRoot, the row components, and the tree derivation remain package-internal behind the slot registration.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

These pages cover the surfaces that fill the shell's seats and the composition model.

- [ui-workspace](../ui-workspace/README.md) — the Workspace and Session browser rendered into `sidebar.workspaces`.
- [ui-settings](../ui-settings/README.md) — the settings domain base registering the trigger row at `sidebar.settings`.
- [ui-layout](../ui-layout/README.md) — the layout owner whose rail and column state the collapse uses.
- [ui-theme](../ui-theme/README.md) — the scrollbar token indirection the shell rebinds.
- [Slot system standard](../../../.agents/notes/implemented/architecture/2026-07-22-slot-type-chain-implementation.md) — the composition model behind the seats.

-----

<a id="model-experience"></a>
## Model Experience

None, as the package is a browser-side UI plugin layer that registers nothing model-facing.

#### KV Cache effect

None; this package neither assembles nor sends a provider request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>


These limits define what the shell owns versus what its occupants own; they are current package constraints.

- **Session state-dot rendering is owned by ui-workspace** — no done/error notification sources are available to this shell.
- **Workspace browser behavior is composition-owned** — grouping, ordering, search, and row state belong to ui-workspace, not this shell.
- **"New task completed" unread marking is local viewing state** — completion-time > last-seen never reaches the host.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
