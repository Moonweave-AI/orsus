---
kind: upgrade-guide
description: "goalsPage Remote 命名空间和 GoalsController 被移除，目标改为工作区域的 goal 实体类。"
---

# 目标迁移到 `goal` 工作区实体类

[English](guide.md) | 中文

## 变更

`goalsPage` Remote 命名空间（`getTree`、`createObjective`、`updateObjective`、`removeObjective`、`setArchived`、`addKeyResult`、`removeKeyResult`、`moveKeyResult`、`checkIn`、`postCheckIn`）、`GoalsController` 导出、`ctx.goalsPage` 服务以及 `@moonweaveai/cantilune-experimental-client-ui-goals-dashboards` 的目标视图类型均已移除。该包改为导出 `GoalsDomain`、`ctx.goalsDomain` 以及 `goal` 实体和操作输入类型。`workspace` Remote 提供该实体类，并运行 `createGoal`、`updateGoal`、`archiveGoal`、`deleteGoal`、`restoreGoal`、`purgeGoal`、`linkProject`、`createKeyResult`、`updateKeyResult`、`deleteKeyResult`、`moveKeyResult`、`checkIn`、`publishCheckIn`、`discardCheckIn` 和 `deleteCheckIn`。目标插件旁现在必须挂载 `workspace-domain` 插件。

删除目标会把它移入回收站（`trashedAt`），不再直接移除。目标记录新增可选字段 `createdBy` 和 `trashedAt`，已保存的数据无需转换。

## 迁移

1. 在目标插件之前挂载 `@moonweaveai/cantilune-experimental-workspace-domain`。
2. 把 `remote.goalsPage.*` 调用替换为 `remote.workspace.act({ name, input })` 和 `remote.workspace.query({ kind: 'goal' })`。
3. 把 `GoalsController` 和 `ctx.goalsPage` 替换为 `GoalsDomain` 和 `ctx.goalsDomain`。
4. 确认目标页列出目标，且 `purgeGoal` 能移除回收站中的目标。
