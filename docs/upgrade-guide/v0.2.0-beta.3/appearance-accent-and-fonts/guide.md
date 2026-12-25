---
kind: upgrade-guide
description: "The stored accent, text font list and terminal font now apply beside a member's appearance, and Appearance can edit them."
---

# Appearance edits the accent and fonts stored on the Host

English | [中文](guide.zh.md)

## Change

- The `ui-theme` settings `accent`, `textFontFamily`, `codeFontSize`, `terminalFontSize` and `terminalFontFamily` can be edited on the Appearance page. They apply to the whole Host.
- `accent` and `textFontFamily` now apply while a member's appearance is in use. A stored text font list takes precedence over the member's interface font.
- `accent: indigo` means the theme default and no longer has a swatch. The teal preset is `#166d73`.
- In `@moonweaveai/orsus-client-ui-theme`, `setAccent`, `setFontSize` and `setFontFamily` return `Promise<boolean>`, and `appearance.writable` is true for a writable Host also while a member's appearance applies.

## Migration

1. Open Settings, then Appearance.
2. If the accent or text font differs from what you expect, choose "Reset" beside the accent or empty the text font list.
3. Code that calls the three setters may ignore the returned promise.
4. To confirm, pick an accent, reload, and check that it stays.
