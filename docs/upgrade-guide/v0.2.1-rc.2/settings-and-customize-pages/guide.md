---
kind: upgrade-guide
description: "Removed legacy plugin settings and market packages; agent-loop, shell, and web-search now register directly as settings sections."
---

# Legacy plugin settings and market packages removed

English | [中文](guide.zh.md)

## Change

- Removed `@moonweaveai/dsh-client-ui-settings-plugins`, `@moonweaveai/dsh-client-ui-settings-plugin-inventory`, `@moonweaveai/dsh-client-ui-settings-cantilune-tools`, `@moonweaveai/dsh-client-ui-settings-subagent`, and `@moonweaveai/dsh-client-ui-plugin-market`.
- `@moonweaveai/dsh-client-ui-settings-agent-loop`, `@moonweaveai/dsh-client-ui-settings-shell`, and `@moonweaveai/dsh-client-ui-settings-web-search` now register directly into `settings.section` (`agent-loop`, `shell`, `web-search`) instead of `plugins.item` and `settings.plugins.tab`.
- `@moonweaveai/dsh-client-ui-plugin-manager` retains its Host `PluginRegistryProbe` and browser slot-contract types, while its browser entrypoint is now inert and `@moonweaveai/dsh-experimental-client-ui-customize` owns the `customize` panel and `pluginNavigation` service.

## Migration

1. Remove the five deleted packages from custom profiles and overlays.
2. Open **Settings** to configure Agent loop, Shell, and Web search directly, and use **Customize** (`@moonweaveai/dsh-experimental-client-ui-customize`) for plugins, connectors, skills, and automations.
3. Confirm that Settings lists Agent loop, Shell, and Web search and that the sidebar shows a single Customize entry.
