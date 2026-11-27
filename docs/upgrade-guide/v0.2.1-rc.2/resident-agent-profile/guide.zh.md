---
kind: upgrade-guide
description: "residentProfile 的章程草稿 Remote 已移除，智能体档案只编辑模型、系统提示词和插件权限。"
---

# 智能体档案以直接配置取代章程草稿

[English](guide.md) | 中文

## 变更

- Remote `residentProfile/draftCharter` 与 `residentProfile/applyCharterProposal`、它们的请求和结果类型以及 `PendingCharterDraft` 已移除。`getProfile` 不再返回 `pendingCharter`。
- 控制器不再注入 `residentCharters`，也不解析任何 `resident-charter` 审批分区。收件箱中待处理的章程审批无法应用。`resident_charter_propose` 工具[已移除](../retired-organization-workflows/guide.zh.md)。
- 能力只能通过 `updateAgent` 修改，且要求组织所有者。身份页的非所有者编辑者不能再修改能力或预算。
- 智能体档案有两个标签页：提示词与插件权限，以及角色与工作会话。浏览器中移除了章程编辑器、职责、自主权矩阵、活动摘要和记忆事实列表。`listFacts` 与 `correctFact` 仍作为 Remote 提供。
- `resident.charter.creator` 插槽没有占用者，档案忽略所有者属性 `circleName`、`initialTab`、`openDraft`、`openOffboarding`、`lifecycle` 和 `loadActivation`。Client 导出 `LoadCapabilityOptions` 已移除。

## 迁移

1. 用 `updateAgent` 替换对已移除 Remote 的调用，把 `getProfile` 返回的版本号作为 `expectedRevision` 发送；修改 `pluginPermissions` 时发送完整映射。
2. 以组织所有者身份登录后修改智能体配置。
3. 在智能体档案上重新进行尚未应用的章程修改。
4. 要从其他页面打开智能体档案或新建表单，请注入 `uiResidentAgents` 服务。
