---
kind: upgrade-guide
description: "The Plugins panel becomes the Customize panel (id customize), the Automations panel is removed in favor of a Customize tab, and Settings > Plugins now points to Customize."
---

# Plugins, apps, and automations move into Customize

English | [中文](guide.zh.md)

## Change

- The main panel id `plugins` is now `customize`, and its label is **Customize**. The sidebar entry, breadcrumb root, and `g l` jump follow it.
- The main panel `schedules` and its sidebar entry are removed. Automations is the `automations` tab of Customize. The App center is the `connectors` tab, no longer a `plugins.item` card; Discover keeps the `discover` tab.
- `ctx.pluginNavigation` gains `openTab(tabId)`, which opens Customize on `installed`, `discover`, `connectors`, or `automations`.
- The Plugins settings section shows a note and an **Open Customize** button; plugin management is not done there.
- A package without a metadata title now shows a readable title (`Tool Bash`) instead of its package name; packages under another scope keep their full name.

## Migration

1. Replace `selectPanel('plugins')` and `selectPanel('schedules')` with `ctx.pluginNavigation.openTab('installed')` or `openTab('automations')`.
2. Register tabs into `plugins.tab` instead of `plugins.item` or `main` with key `schedules`.
3. Drop saved layout references to the `plugins` and `schedules` panel ids; the layout falls back to its default panel.
4. Confirm: the sidebar shows **Customize** with four tabs, and no **Automations** entry remains.
