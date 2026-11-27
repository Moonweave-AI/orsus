---
kind: upgrade-guide
description: "没有开放预算账户的常驻智能体被拒绝，A2A 默认要求 Workforce 准入，凭证授权在没有离职流程时及对后代 Session 同样生效。"
---

# 常驻智能体访问检查改为默认拒绝

[English](guide.md) | 中文

## 变更

- 挂载预算后，没有开放账户的常驻智能体不能打开或使用线程、接收职责工作、运行步骤、发送模型请求，也不能担任离职接任者或 A2A 常驻智能体。此前版本在账户缺失时跳过检查。常驻线程的子智能体与分叉 Session 同样接受检查。
- 当账户花费超过日限额或月限额、或速率熔断已触发时，新的常驻工作同样被拒绝（`BUDGET_LIMIT_EXCEEDED`）；重新开放账户不会清除二者。它们不是硬上限：花费在轮次结束时入账，且只计提供方报告的 `costUsd`（LLM 提供方中只有 `llm-cantilune` 设置它）。子智能体与分叉轮次现在记入常驻账户。
- 常驻账户现在跟随章程，因此升级后生效限额可能提高；见[花费限额](../resident-spend-limits/guide.zh.md)。
- 预算配置拒绝未知键和 `null` 键。
- `budget` 与 `workforce` 条目在启动时是必需的。组织系统 profile 设置新的常驻键 `requireBudgetAdmission` 和 `requireWorkforceAdmission`（默认 `false`），在对应所有者缺席时拒绝常驻智能体。
- 离职对账失败时，Workforce 保持挂载、记录错误，并继续拒绝所有常驻智能体。
- 预算配置接受 `residentBackfill`（`dailyCostLimitUsd`、`monthlyDays`、`breakerDailyFraction`）。启动时它为未归档且缺少账户的常驻智能体创建账户；复聘使用同一条款。组织系统 profile 设为每天 5 美元、30 天和 0.5；章程的日花费上限优先。
- A2A 新增 `requireWorkforceAdmission` 键，默认 `true`。没有 Workforce 时，暴露常驻智能体的配置加载失败。
- 每个挂载 Workforce 的组合现在都执行凭证授权并提供 `ctx.workforceCredentialGrants`，无论是否配置 `offboarding`。对某受管凭证名称没有有效授权的常驻智能体，其后代 Session 会被拒绝。
- 新增 `ctx.residentRevocation`。即使没有 `offboarding` 配置，启动时也会重新封锁未完成的离职；若失败，该服务保持不发布。
- `BudgetService` 新增 `admissionRefusal` 和 `ensureResidentAccount`。`BudgetServiceImpl.admitSession` 接收 `Session`，而不是 Session id 与常驻 id。`BudgetErrorCode` 新增 `BUDGET_ACCOUNT_REQUIRED`。

## 迁移

1. 在包含预算和现有常驻智能体的自定义 profile 中，为预算行添加 `residentBackfill.dailyCostLimitUsd`，或用 `ctx.budget.createAccount` 创建各账户。
2. 在不含 Workforce 的 A2A 组合中设置 `requireWorkforceAdmission: false`。含 Workforce 时，为 A2A 行设置 `inject: [workforceAdmission]`。
3. 对现在被拒绝使用某凭证的常驻智能体，通过获批的需求单或复聘授予该名称。
4. 如果你实现了 `BudgetService`，请添加这两个方法。
5. 在挂载预算或 Workforce 的自定义 profile 中设置两个 `require*Admission` 键。要准入被拒绝的常驻智能体，经编辑者批准提高其章程日限额。否则拒绝在其 UTC 日或月结束、或熔断窗口过去时解除（`ctx.budget.reset` 只解除熔断）。
6. 启动新版本，确认日志中没有 `residents without an account are refused` 行，且每个常驻智能体都能打开线程。
