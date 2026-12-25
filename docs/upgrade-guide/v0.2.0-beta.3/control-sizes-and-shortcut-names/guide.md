---
kind: upgrade-guide
description: "Declared CSS sizes include padding and borders, button names include their keyboard hint, property buttons name their value, and sidebar Sessions are buttons instead of tree items."
---

# Declared sizes include padding, and control names include hints and values

English | [中文](guide.zh.md)

## Change

These changes affect Client plugins with their own CSS, screen-reader users, and automation that finds controls by role or accessible name.

- Every element in the Client uses `box-sizing: border-box`. A declared `width` or `height` includes padding and borders, so a plugin element that sets both a size and padding renders smaller than before.
- A `Button` with a keyboard hint includes the hint in its accessible name: "Save ⌘↵" instead of "Save".
- Shortcut names follow the platform: ⌘↵ on Apple devices, Ctrl+Enter elsewhere.
- On the Web the left sidebar toggles with Mod+Backslash, as on Desktop, instead of Mod+Alt+Backslash. The Computer Dock toggle has no default key. Bindings a user set themselves are kept.
- General settings has no "Edit shortcuts" row. Settings has a Keyboard shortcuts page, and Mod+/ still opens the dialog.
- The larger 44px touch sizes apply only on devices with a coarse pointer, whatever the window width.
- An inline property button names its property and value: "Status · In progress" instead of "Status".
- Workspaces and Sessions in the sidebar are buttons in labelled groups. The `tree` and `treeitem` roles are removed, and the open Session has `aria-current="page"`.
- "Use my screen" in the sidebar is named "Computer use".
- The dividers beside the left and right sidebars take keyboard focus and move with the arrow keys.
- A side panel's header reads title, previous and next, actions, options, then close.

## Migration

1. In a Client plugin, add padding and borders to fixed sizes that must keep their outer dimensions, or set `box-sizing: content-box` on that element. A component that reads `getComputedStyle(element).height` receives the outer height.
2. In automation, match button names by their beginning or include the hint. Query sidebar rows as `button` instead of `treeitem`.
3. To confirm, open the plugin's page and compare its fixed-size controls with the earlier version, then run the automation once.
