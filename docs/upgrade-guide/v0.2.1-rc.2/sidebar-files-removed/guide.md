---
kind: upgrade-guide
description: "Removed @moonweaveai/cantilune-client-ui-sidebar-files and its sidebar.right.tab.files.actions slot in favor of the Files page."
---

# Right-sidebar workspace file tree package removed

English | [中文](guide.zh.md)

## Change

- Removed `@moonweaveai/cantilune-client-ui-sidebar-files`, its `files` right-sidebar tab type, and the `sidebar.right.tab.files.actions` slot.
- `@moonweaveai/cantilune-client-ui-open-in-app` no longer registers into `sidebar.right.tab.files.actions`; it retains its Session-header and document-preview actions.

## Migration

1. Remove `@moonweaveai/cantilune-client-ui-sidebar-files` from custom profiles and drop any slot registrations targeting `sidebar.right.tab.files.actions`.
2. Use the workspace Files page (`@moonweaveai/cantilune-experimental-client-ui-files`) and document preview tabs to browse and inspect files.
3. Confirm that opening a Session shows no broken right-sidebar file-tree tab and that Open In remains available in the Session header.
