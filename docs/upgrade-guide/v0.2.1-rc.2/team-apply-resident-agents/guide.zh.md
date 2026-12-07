---
kind: upgrade-guide
description: canti_team_apply create 现在通过智能体生命周期创建 resident 智能体而非 Space 智能体记录，新增 canti_activity_undo 工具与 teams undoActivity Remote 用于撤销已记录操作。
---

# 团队创建改为创建 resident 智能体

[English](guide.md) | 中文

## 变更

`canti_team_apply` 的 `action: 'create'` 现在通过智能体生命周期创建 resident 智能体，带有与在组织中创建的智能体相同的 persona 页面、章程审批和预算。Space 将其列为目录智能体，不再写入 Space `AgentRecord`。未加载 profile controller 时，调用在预留 `requestId` 之前以 `forbidden` 失败。结果包含 `id`、`pageId`、`revision`、`modelId`、`status` 与 `mayOwnTasks`，不再是旧的名册字段。配置的 `toolPreset` 选择 `careful`（`read-only`）或 `balanced`（其余）权限预设；`duty` 与 `instructions` 成为系统提示。

已有的 Space 智能体记录仍可读取，并继续重放已存的回执。智能体通过 `canti_*` 工具执行的操作现在各写入一行活动记录。`canti_activity_undo` 与 `teams.undoActivity` Remote 撤销可撤销的行。

## 迁移

1. 在每个允许智能体创建团队成员的 profile 中加载 `@moonweaveai/cantilune-experimental-resident-profile-controller`。已包含组织的随附 profile 已加载它。
2. 从 `id` 读取所创建智能体的身份；通过 `canti_team_query` 读取其模型与权限，而不是旧的创建结果。
3. 把读取新建成员 `AgentRecord` 字段的脚本改为使用 `residentProfile.getProfile`。
4. 运行 `canti_team_apply`，确认 `canti_team_query` 以 `kind: 'ai'` 列出该智能体，且活动日志出现 `canti_team_apply.create` 行。
