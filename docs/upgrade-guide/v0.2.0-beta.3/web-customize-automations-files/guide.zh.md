---
kind: upgrade-guide
description: "纯 Web profile 新增自定义与自动化页面以及文件标签页，ui-schedule 不再注册自定义页签。"
---

# 纯 Web profile 中的自定义、自动化与文件

[English](guide.md) | 中文

## 变更

`web-app` 组合包现在提供管理插件、MCP 服务器和订阅源的**自定义**页面，列出会话提醒的**自动化**页面，以及右侧 Sidebar 中由新行 `ui-sidebar-files` 提供的**文件**标签页。`ui-schedule` 注册自己的 `automations` 主面板和侧栏入口，不再注册 `plugins.tab` 条目。组织 profile 关闭 `ui-schedule` 和 `ui-sidebar-files`，并在 `ui-plugin-manager` 上设置 `page: false`，因为它用自己的页面取代它们；此时 `ui-plugin-manager` 只提供设置表单。

## 迁移

1. 如果某个 profile 或 overlay 在 `web-app` 之上组合了 `client-ui-customize` 或 `client-ui-files`，请在 `ui-plugin-manager` 行上设置 `config: { page: false }`，并禁用 `ui-schedule` 和 `ui-sidebar-files` 行，使每个面板 id 只有一个所有者。随发行版交付的组织 profile 已经这样做。
2. 如果纯 Web profile 不需要某个新页面，在你的 profile patch 中禁用对应行。
3. 期望 `ui-schedule` 位于 `plugins.tab` 下的插件，应改为选择 `automations` 主面板。
