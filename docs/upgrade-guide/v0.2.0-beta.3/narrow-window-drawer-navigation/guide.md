---
kind: upgrade-guide
description: "Narrow windows lose the tablet top bar and phone bottom tabs, and `SidebarOwnerProps.responsiveNavigation` becomes `drawer`."
---

# Narrow windows open the sidebar drawer from the frame's leading seat

English | [中文](guide.zh.md)

## Change

Narrow windows previously showed a tablet top bar with a drawer button, and at 760px or narrower a phone bottom tab bar whose More tab opened the drawer. Both bars are gone. The sidebar still becomes a drawer below 860px on Web and below 1024px on desktop; while it is closed, the frame mounts the root-scoped `shell.leading` seat and the sidebar's reopen button sits in the page header's leading position. Main panels keep their 8px inset and rounded edge at every width, and the assistant button no longer floats above the phone tabs.

The `sidebar` slot's owner props ([ui-layout](../../../../packages/client/ui-layout/README.md)) replace `responsiveNavigation?: HTMLElement | null`, the portal target for the tablet and phone bars, with `drawer?: boolean`, true while the sidebar renders as the drawer. The frame no longer sets `data-mobile`.

This affects plugins that register a `sidebar` owner, scripts and tests that click the phone tabs or tablet drawer button, and CSS that targets `[data-mobile]` or the removed bars.

## Migration

1. In a `sidebar` owner, replace reads of `props.responsiveNavigation` with `props.drawer`, and render no navigation bar of your own; contribute the drawer's opener through `shell.leading` instead.
2. In scripts and tests, open the narrow drawer with the `[data-shell-leading] button` control, or call the frame's `toggleSidebar` action.
3. Remove CSS that targets `[data-mobile]`, the tablet bar, or the phone tab bar.
4. To confirm, narrow a Web window below 860px: the page header shows the sidebar button at its left, no bottom tab bar appears, and the button opens and Escape closes the drawer.
