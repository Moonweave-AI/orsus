---
kind: upgrade-guide
description: "Residents without an open budget account are refused, and credential grants apply to resident and descendant Sessions."
---

# 常驻智能体访问检查改为默认拒绝

[English](guide.md) | 中文

## 变更

- 挂载预算后，没有开放账户的常驻智能体不能打开或使用线程、接收职责工作、运行步骤、发送模型请求。此前版本在账户缺失时跳过检查。常驻线程的子智能体与分叉 Session 同样接受检查。
- 当账户花费超过日限额或月限额、或速率熔断已触发时，新的常驻工作同样被拒绝（`BUDGET_LIMIT_EXCEEDED`）；重新开放账户不会清除二者。它们不是硬上限：花费在轮次结束时入账，且只计提供方报告的 `costUsd`（LLM 提供方中只有 `llm-cantilune` 设置它）。子智能体与分叉轮次现在记入常驻账户。
- 常驻账户现在跟随章程，因此升级后生效限额可能提高；见[花费限额](../resident-spend-limits/guide.zh.md)。
- 预算配置拒绝未知键和 `null` 键。
- `budget` 与 `workforce` 条目在启动时是必需的。组织系统 profile 设置新的常驻键 `requireBudgetAdmission` 和 `requireWorkforceAdmission`（默认 `false`），在对应所有者缺席时拒绝常驻智能体。
- 撤销对账失败时，Workforce 保持挂载、记录错误，并继续拒绝所有常驻智能体。
- 预算配置接受 `residentBackfill`（`dailyCostLimitUsd`、`monthlyDays`、`breakerDailyFraction`）。启动时它为未归档且缺少账户的常驻智能体创建账户。组织系统 profile 设为每天 5 美元、30 天和 0.5；章程的日花费上限优先。
- Workforce 执行凭证授权并提供 `ctx.workforceCredentialGrants`。对某受管凭证名称没有有效授权的常驻智能体，其后代 Session 会被拒绝。
- 新增 `ctx.residentRevocation`。启动时会重新封锁已存的未完成离职；若失败，该服务保持不发布。
- `BudgetService` 新增 `admissionRefusal` 和 `ensureResidentAccount`。`BudgetServiceImpl.admitSession` 接收 `Session`，而不是 Session id 与常驻 id。`BudgetErrorCode` 新增 `BUDGET_ACCOUNT_REQUIRED`。

## 迁移

1. 在包含预算和现有常驻智能体的自定义 profile 中，为预算行添加 `residentBackfill.dailyCostLimitUsd`，或用 `ctx.budget.createAccount` 创建各账户。
2. 被拒绝使用受管凭证的常驻智能体保持被拒绝；没有随附命令签发新授权。
3. 如果你实现了 `BudgetService`，请添加这两个方法。
4. 在挂载预算或 Workforce 的自定义 profile 中设置两个 `require*Admission` 键。要准入被拒绝的常驻智能体，经编辑者批准提高其章程日限额。否则拒绝在其 UTC 日或月结束、或熔断窗口过去时解除（`ctx.budget.reset` 只解除熔断）。
5. 启动新版本，确认日志中没有 `residents without an account are refused` 行，且每个常驻智能体都能打开线程。
