---
kind: upgrade-guide
description: "移除仪表盘页面及 dashboardPage Remote 命名空间；目标可关联项目，首页从 ctx.workMetrics 读取统计数。"
---

# 移除仪表盘；目标关联项目并共用一个统计来源

[English](guide.md) | 中文

## 变更

仪表盘页面、其侧边栏入口和 `dashboardPage` Remote 命名空间（`list`、`pulse`、`get`、`create`、`save`、`edit`、`setTrashed`、`rewriteSummary`）已移除。`@moonweaveai/cantilune-experimental-client-ui-goals-dashboards` 的 `DashboardsController` 导出、仪表盘类型，以及 `maxCards`、`maxTitleLength`、`maxSummaryLength`、`maxSources`、`taskSampleLimit` 设置也已移除；仍设置它们的加载配置会校验失败。

`@moonweaveai/cantilune-space` 不再导出 `parseDashboardDocument`、`serializeDashboardDocument`、`DashboardDocumentError`、`DASHBOARD_MEDIA_TYPE`、`DASHBOARD_TASK_STATUSES`、`DEFAULT_DASHBOARD_LIMITS` 和各 `Dashboard*` 类型。Space 对等方凭据的允许列表不再包含 `dashboardPage/*`，已验证成员的凭据不再能访问这些路由。`@moonweaveai/cantilune-client-ui-primitives` 的 `dashboards` 插图变体也已移除。已保存数据库视图类型 `dashboard` 不变。

已有的仪表盘是带仪表盘媒体类型的普通 Space 内容页面。它们不会被删除，并保留全部修订，但不再有页面把它们渲染成仪表盘。可通过 Space 页面树或其修订历史读取。

新增：`ctx.workMetrics.read(member)` 返回单个已验证成员的待决事项、逾期与即将到期的任务、运行中的智能体和目标进度；目标页显示同一组统计数。目标可以列出关联的 Space 项目（`goalsPage` 接受 `projectIds`），数量受 `@moonweaveai/cantilune-experimental-objectives` 新增的 `maxProjectsPerObjective` 设置限制（默认 20）。不含本变更的版本重写目标时，会丢弃其关联项目。

## 迁移

1. 移除对 `dashboardPage/*` 的调用，以及对已移除导出、类型和 `dashboards` 插图变体的引用。
2. 从 `cordis.yml` 的插件 `config` 中删除 `maxCards`、`maxTitleLength`、`maxSummaryLength`、`maxSources`、`taskSampleLimit`。
3. 若要保留某个仪表盘的内容，请在归档前复制该页面文本。已存储数据无需转换。
4. 统计数从 `ctx.workMetrics` 读取，不要自行重算。如需保留目标的项目关联，不要用不含本变更的版本编辑目标。
