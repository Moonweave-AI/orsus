---
kind: upgrade-guide
description: "移除旧版插件设置与市场包；智能体循环、终端与网页搜索现直接注册为设置分区。"
---

# 移除旧版插件设置与市场包

[English](guide.md) | 中文

## 变更

- 移除了 `@moonweaveai/cantilune-client-ui-settings-plugins`、`@moonweaveai/cantilune-client-ui-settings-plugin-inventory`、`@moonweaveai/cantilune-client-ui-settings-cantilune-tools`、`@moonweaveai/cantilune-client-ui-settings-subagent` 和 `@moonweaveai/cantilune-client-ui-plugin-market`。
- `@moonweaveai/cantilune-client-ui-settings-agent-loop`、`@moonweaveai/cantilune-client-ui-settings-shell` 与 `@moonweaveai/cantilune-client-ui-settings-web-search` 现在直接注册到 `settings.section`（`agent-loop`、`shell`、`web-search`），不再注册到 `plugins.item` 和 `settings.plugins.tab`。
- `@moonweaveai/cantilune-client-ui-plugin-manager` 保留 Host 端 `PluginRegistryProbe` 与浏览器插槽契约类型，浏览器入口不再渲染旧页面；`customize` 面板和 `pluginNavigation` 服务由 `@moonweaveai/cantilune-experimental-client-ui-customize` 提供。

## 迁移

1. 从自定义 profile 与覆盖层中移除上述五个已删除的包。
2. 直接在**设置**中配置智能体循环、终端和网页搜索，在**自定义**（`@moonweaveai/cantilune-experimental-client-ui-customize`）中管理插件、连接器、技能与自动化。
3. 确认设置页显示智能体循环、终端和网页搜索分区，且侧栏仅有一个自定义入口。
