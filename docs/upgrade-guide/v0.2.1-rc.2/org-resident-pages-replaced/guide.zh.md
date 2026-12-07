---
kind: upgrade-guide
description: "移除旧版实验性组织、常驻智能体、规划日历、自动化与 App Center 页面，由工作区领域页面替代。"
---

# 移除旧版组织、常驻智能体、规划日历与自动化页面

[English](guide.md) | 中文

## 变更

- 移除了 `@moonweaveai/cantilune-experimental-client-ui-org` 与 `@moonweaveai/cantilune-experimental-client-ui-resident`，以及对应的 `orgChart`、`orgGovernance` 和旧版常驻智能体档案页面。
- 从 `@moonweaveai/cantilune-experimental-client-ui-home-inbox` 中移除了旧版规划日历 Remote 与界面（`uiPlannerCalendar`、`planner/*`、`plannerBlockDomain`）；首页改为直接通过 `workspaceDomain` 读取 `inbox` 与 `block` 类型。
- 从 `@moonweaveai/cantilune-experimental-client-ui-goals-dashboards` 中移除了旧版自动化与 App Center Remote 及页面（`automationsPage/*`、`appCenterPage/*`）；该包现在仅负责目标页与 `workMetrics`。

## 迁移

1. 从自定义 profile 中移除 `@moonweaveai/cantilune-experimental-client-ui-org` 与 `@moonweaveai/cantilune-experimental-client-ui-resident`，改为挂载 `@moonweaveai/cantilune-experimental-client-ui-people`、`@moonweaveai/cantilune-experimental-client-ui-customize`、`@moonweaveai/cantilune-experimental-client-ui-work` 及对应的 `workspace-*` 包。
2. 将对 `planner/*`、`orgChart/*`、`orgGovernance/*`、`automationsPage/*` 和 `appCenterPage/*` Remote 的调用替换为 `workspace` Remote 查询与动作。
3. 在 Web 或桌面客户端中打开人员、项目、日历、自定义、首页与目标页面确认迁移完成。
