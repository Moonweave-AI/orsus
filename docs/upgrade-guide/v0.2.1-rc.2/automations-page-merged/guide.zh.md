---
kind: upgrade-guide
description: "“自动化任务”页面更名为“自动化”并同时列出规则；独立的 `automations` 主面板及其侧栏入口已移除。"
---

# 一个“自动化”页面取代“自动化任务”与规则编辑器入口

[English](guide.md) | 中文

## 变更

Web 侧栏原有两个入口：“自动化任务”（主面板 `schedules`）显示定时任务，“自动化”（主面板 `automations`）显示实验插件 `client-ui-goals-dashboards` 的规则自动化。现在由 Schedule UI 插件持有唯一入口，名为“自动化”，页面用类型筛选和一个“新建”菜单同时列出定时任务与规则。实验插件不再注册自己的主面板或侧栏入口，而是把规则作为提供方注册到 Schedule UI 插件的 `scheduleAutomationRules` 注册表。

受影响者：使用 `org-system-profile` 或任何挂载 `client-ui-goals-dashboards` 的组合的用户；以名为“自动化任务”的侧栏按钮或 `automations` 主面板 id 为目标的自动化脚本；挂载了 `client-ui-goals-dashboards` 却没有挂载 `client-ui-schedule` 的组合，这类组合不再显示规则。

## 迁移

1. 在侧栏打开“自动化”。在类型筛选中选择“规则”，或打开“新建”并选择“规则”，即可进入原来的规则编辑器。
2. 更新浏览器测试和脚本：侧栏按钮名为“自动化”，不再存在 `automations` 主面板。
3. 凡启用 `client-ui-goals-dashboards` 的地方都保持启用 `client-ui-schedule`。
4. 加载页面确认：侧栏只有一个“自动化”入口，规则与定时任务并列显示。
