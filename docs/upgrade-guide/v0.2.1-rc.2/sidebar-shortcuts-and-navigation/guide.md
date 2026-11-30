---
kind: upgrade-guide
description: "`sidebar.left.toggle` moves from Mod+B to Mod+Backslash, `pane.split` from Mod+Backslash to Mod+Shift+Backslash, and the sidebar drops its Dashboards, Planner and automation rows."
---

# Sidebar shortcuts and flat navigation replace Mod+B and grouped rows

English | [中文](guide.zh.md)

## Change

The left sidebar toggle default is now Mod+Backslash (Web: Mod+Alt+Backslash), replacing Mod+B (Web: Mod+Alt+B). Splitting a right-sidebar pane moves from Mod+Backslash to Mod+Shift+Backslash to free the key. Saved custom bindings are unaffected; only defaults change.

The sidebar lists Home, Inbox, Messages, Projects & tasks, Calendar, Goals and Org & agents in one flat list. Customize has no row: open it from the account menu or with `g l`. The `planner` panel has no row and the `g p`, `g d` and `g a` sequences are gone. Messages moves from `g c` to `g m`, and `g c` opens Calendar. The Recent section moves from `sidebar.navigation` to the new `sidebar.recent` slot, `sidebar.onboarding` seats the Getting started pill, and `shell.topbar.root` seats the Space crumb. Mod+J (Web: Mod+Alt+J) opens the assistant. The `group.personal` and `group.work` dictionary keys and the persisted `dsh.sidebar.folded-groups` value no longer exist. The floating assistant launcher is gone: the assistant opens from an icon button at the right end of the top bar, which every non-Conversation page now has, and from the command palette. Breadcrumb paths no longer start with a navigation group; the layout drops crumbs whose id is `group` or ends in `:group`, so a path starts at the page itself.

Affected: users of the default shortcuts, scripts that press them or target the removed rows, and plugins that read `SidebarRootInjected.setGroupFolded` or register Recent into `sidebar.navigation`.

## Migration

1. Use Mod+Backslash for the sidebar and Mod+Shift+Backslash for split, or rebind them in the shortcut reference.
2. Replace `g p`, `g d` and `g c` with the palette, nothing, and `g m`.
3. Remove `setGroupFolded` and `foldedGroups` uses.
4. Confirm in the shortcut reference that both commands show the new keys.
