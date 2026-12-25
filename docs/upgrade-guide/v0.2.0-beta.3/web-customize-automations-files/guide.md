---
kind: upgrade-guide
description: "The plain Web profile gains Customize and Automations pages and a Files tab, and ui-schedule stops registering a Customize tab."
---

# Customize, Automations, and Files in the plain Web profile

English | [中文](guide.zh.md)

## Change

The `web-app` bundle now serves a **Customize** page for plugins, MCP servers, and the Feed, an **Automations** page for Session reminders, and a **Files** tab in the right Sidebar, provided by the new `ui-sidebar-files` row. `ui-schedule` registers its own `automations` main panel and sidebar entry instead of a `plugins.tab` entry. The organization profile switches `ui-schedule` and `ui-sidebar-files` off and sets `page: false` on `ui-plugin-manager`, because its own pages replace them; `ui-plugin-manager` then contributes only its settings forms.

## Migration

1. In a profile or overlay that composes `client-ui-customize` or `client-ui-files` on top of `web-app`, set `config: { page: false }` on the `ui-plugin-manager` row and disable the `ui-schedule` and `ui-sidebar-files` rows so that each panel id has one owner. The shipped organization profile already does.
2. To keep the plain Web profile without one of the new pages, disable its row in your profile patch.
3. A plugin that expected `ui-schedule` under `plugins.tab` should select the `automations` main panel instead.
