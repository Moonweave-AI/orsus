---
kind: upgrade-guide
description: 项目图查询改为共享的类型化投影，边方向与分页字段发生变化。
---

# Project Graph 查询结果

[English](guide.md) | 中文

## 变更

`canti_project_query` 的 `view: graph` 返回共享的 Project Graph 协议。依赖原节点类型、边字段、游标及顶层计划版本字段的脚本需要更新。已有项目、计划和任务验收记录仍是权威数据。

## 迁移

1. 自定义配置需在 `space-controller` 之前加载 `@moonweaveai/cantilune-project-graph`。内置 Desktop 和 Web 配置已包含该服务。
2. 优先使用 `project_graph_overview`、`project_graph_expand`、`project_graph_inspect`、`project_graph_path` 和 `project_graph_changes`，传入实际的 `spaceId` 和 `projectId`；不要复用旧游标。
3. 从 `summary` 读取计划版本，从节点 `reference` 读取精确数据引用，从 `source`、`target`、`kind` 和 `details` 读取关系。`DEPENDS_ON` 从依赖项指向前置项。跨页按 `id` 合并重复节点。
4. 新查询使用 `maxBytes`。旧 `maxChars` 作为保守的 UTF-8 字节限制。检查 `truncated` 和 `nextCursor`；游标过期或出现 `requiresRefresh` 时重新读取。
5. 确认有界查询能显示连通节点，源数据修改会改变 `graphRevision`，权限撤销后对应内容不再显示。图修订号不能作为业务修改的前置条件。
