---
kind: upgrade-guide
description: "The hiring, probation, scorecard, trial, template, and offboarding workflows are removed with their tools, services, config keys, and four packages."
---

# 已移除的组织流程

[English](guide.md) | 中文

## 变更

- 移除 `@moonweaveai/cantilune-experimental-` 系列包 `task-market`、`tool-workforce`、`rituals` 和 `a2a`。
- 移除工具 `call_for_proposals`、`award`、`workforce_read`、`workforce_draft_requisition`、`workforce_propose_offboarding` 和 `resident_charter_propose`。保留 `resident_charter_read`。
- 移除服务 `ctx.taskMarket`、`rituals`、`a2aPeers`、`scorecards`、`experiments`、`probation`、`roleTemplates`、`skillPromotions`、`workforceOffboarding` 和 `workforceOffboardingHost`。`ctx.workforce` 只保留 `record`、`records` 和 `assembling`；`createWorkforcePlugin` 及其他流程导出已移除。
- Workforce 没有配置键。旧键只记录一条警告，不产生任何作用。`listRoster` 不再返回 `workforceState`。
- 准入、凭证授权、常驻成员撤销和预算检查仍然保留。已存记录仍会[拒绝常驻成员](../../../../packages/experimental/workforce/README.zh.md#understand-the-implementation)，且没有任何流程推进它们。
- 归档离职到一半的智能体时沿用其已存的人工审批。其已存的交接和知识草稿不会执行。缺少该审批时拒绝归档。
- 触发标识以 `workforce:` 开头的未结收件箱请求在启动时过期。`HumanInboxService` 要求实现 `expireRetiredRequests`。
- 已存的需求单、评分卡、试验、模板、晋升记录以及已移除包的数据保留在磁盘上。进行中的试验使章程停留在最后应用的版本。此前因晋升流程而被扣留的技能不再被扣留。
- 仪表盘读取时丢弃已存的 `workforce` 卡片，并拒绝包含该卡片的写入。
- 除非部署方提供 `ctx.a2aPeers`，`a2a-call` 自动化动作会失败。
- 移除 `G M` 和 `G W` 快捷键。
- `CalendarView` 不再接受 `occurrences`，`client-ui-space-views` 不再导出 `CalendarOccurrence` 和 `CalendarRitualKind`。日历忽略 `includeRituals`。
- 知识问答要求助手处于活动状态且 Workforce 允许向其指派。
- 挂载 `ctx.org` 时，`agent-bus` 自行注册组织目录。

## 迁移

1. 如果可能需要旧版本，请先备份存储后端。
2. 在 `cordis.yml` 和补丁中删除 `task-market`、`rituals`、`a2a` 和 `tool-workforce` 行。删除 `workforce` 行的整个 `config` 块，并在挂载常驻成员的地方保留该行。
3. 从依赖中移除这四个包，并从你写入的仪表盘文档中移除 `workforce` 卡片。
4. 移除调用已移除工具、服务或导出的代码。为自己的 `HumanInboxService` 添加 `expireRetiredRequests`。当 `ctx.agentBus` 与 `ctx.org` 一起挂载时，不要再注册第二个目录。
5. 删除或修改 `a2a-call` 动作。
6. 要结束离职到一半的智能体，请先重新分派其未完成的工作，再在组织页面归档它。
7. 启动 Host，确认日志中没有来自 `workforce` 的 `config keys` 警告，且处于 `offboarding` 的常驻成员仍不能打开线程。
