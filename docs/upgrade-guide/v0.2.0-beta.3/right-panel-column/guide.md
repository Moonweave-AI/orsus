---
kind: upgrade-guide
description: "The right panel is a 408px column inside the Conversation card, expanding it keeps the Conversation visible, every tab closes, and three Client plugin interfaces change."
---

# The right panel is a column beside the Conversation and no longer covers the window

English | [中文](guide.zh.md)

## Change

These changes affect everyone who uses the right panel, Client plugins that open or fill it, and automation that finds its controls.

- The panel opens at 408px and resizes between 320px and 720px. Before, its width followed the window and could reach 70% of it.
- Expanding the panel keeps a 368px Conversation beside it instead of covering the window. Escape restores the panel first and closes it on the next press.
- Every tab has a close control. Closing the last tab closes the panel.
- A double-click on a tab expands or restores the panel; in a split panel it maximizes that pane.
- Under the organization profile, the Conversation header has no background-jobs button. The panel's Summary lists the jobs with their output and stop command.
- Detail panels of Inbox, Projects, Goals, Memory and Organization dock beside their list, or below it while the page is narrower than 820px. A Float or Pin choice is remembered per page.
- `ctx.layout.openRightbar(track, fullscreen)` is now `openRightbar(wide)`. The `rightbar` slot receives `width` and `below` only.
- `useTabInfo().sidebar` has no `fullscreen` field.
- The frame no longer sets `data-rightbar-fullscreen`, `data-rightbar-instant`, `--dsw-windows-content-radius` or `--dsw-windows-sidebar-width`.

## Migration

1. In a Client plugin that fills the `rightbar` slot, call `ctx.layout.openRightbar(false)` for the normal width or `openRightbar(true)` for the expanded one, and draw at the `width` the slot supplies. `below` tells whether the panel has the row under the Conversation.
2. In a tab body, remove reads of `sidebar.fullscreen`. Measure the body's own element where its layout depends on the width.
3. In automation, find the panel by `[data-sidebar-right-panel]`, whose value is `push` or `bottom`, and its toggle by `[data-sidebar-right-toggle]`, whose `aria-expanded` tells whether the panel shows.
4. To confirm, open the panel, expand it, press Escape twice, and check that the plugin's tab keeps its content until the panel closes.
