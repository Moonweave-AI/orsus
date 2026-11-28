---
kind: upgrade-guide
description: "“插件”面板改为“自定义”面板（id 为 customize），“自动化”面板移除并成为自定义的一个页签，设置中的“插件”改为指向自定义。"
---

# 插件、应用和自动化合并到“自定义”

[English](guide.md) | 中文

## 变更

- 主面板 id `plugins` 改为 `customize`，名称为**自定义**。侧栏入口、面包屑根和 `g l` 跳转随之变化。
- 主面板 `schedules` 及其侧栏入口已移除。自动化是自定义的 `automations` 页签。应用中心是 `connectors` 页签，不再是 `plugins.item` 卡片；发现页签仍为 `discover`。
- `ctx.pluginNavigation` 新增 `openTab(tabId)`，可在 `installed`、`discover`、`connectors` 或 `automations` 页签打开自定义。
- 设置中的插件分区显示说明和**打开自定义**按钮，不再在此管理插件。
- 没有元数据标题的包现在显示易读标题（`Tool Bash`），而不是包名；其他范围下的包保留完整名称。

## 迁移

1. 把 `selectPanel('plugins')` 和 `selectPanel('schedules')` 替换为 `ctx.pluginNavigation.openTab('installed')` 或 `openTab('automations')`。
2. 把页签注册到 `plugins.tab`，不要再用 `plugins.item`，也不要用键为 `schedules` 的 `main`。
3. 删除已保存布局中对 `plugins` 与 `schedules` 面板 id 的引用；布局会回到默认面板。
4. 确认：侧栏显示**自定义**及四个页签，且不再有**自动化**入口。
