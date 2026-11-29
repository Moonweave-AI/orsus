# Agent Note: Agent 在统一的常驻运行时中创建 Agent

Status: proposed

[English](2026-11-28-agents-create-agents-one-runtime.md) | 中文

## Problem

组织中的 Agent 有两条创建路径。空间 `AgentRecord` 由 `canti_team_apply create` 写入，常驻 Agent 由 `AgentLifecycle` 写入。两条路径对应两套能力，谁可以创建 Agent 也没有唯一答案。

## Proposal

每个 Agent 都是常驻 Agent。`AgentLifecycle` 是唯一的创建、配置和停用路径，空间 `AgentRecord` 成为由 `AgentLifecycle` 写入的投影。`canti_team_apply create` 调用 `AgentLifecycle`，不再直接写记录。已提交的持久化代从不移动或删除；记录投影通过相邻迁移引入。

Agent 按其自主级别创建、配置和停用 Agent：

- 完全自主的 Agent 无需审批，在创建者自身授权范围内行动。
- 询问自主的 Agent 提交请求，由成员审批。
- 创建者授予的权限不超过自己持有的权限，新 Agent 不会超过其创建者。

## Alternatives considered

**保留两类 Agent，并按类别削减能力。** 否决：成员和 Agent 的每项能力都需要独立规则，MCP 访问也会因类别而异。

**仅成员可创建 Agent。** 否决：这会阻止委派，而委派正是完全自主存在的原因。

**允许任何 Agent 随意授权。** 否决：会通过新 Agent 造成权限提升。

## Acceptance criteria

`canti_team_apply create` 通过 `AgentLifecycle` 产生常驻 Agent。完全自主的创建者在授权范围内成功，超出则被拒绝。询问自主的创建者产生审批项。空间记录反映每次生命周期变化。

## Risks

投影可能落后于常驻记录，因此各界面只通过同步接缝读取。仅存在于空间中的现有 Agent 需要一次性迁移为常驻 Agent。
