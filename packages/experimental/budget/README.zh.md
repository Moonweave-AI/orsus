---
description: "常驻智能体、圈子与项目的模型花费账本，以及按账户生效的花费速率熔断。"
kind: "package-reference"
---

# @moonweaveai/cantilune-experimental-budget

[English](README.md) | 中文

## 概述

`ctx.budget` 记录常驻 Session 的提供方 token 与费用，并拒绝没有开放账户的常驻智能体。一轮同时记入该常驻账户；若已注册归属，也记入其圈子账户和该轮的项目账户。花费超过自身日限额或月限额、或近期花费超过自身速率阈值的账户，不再准入新的常驻工作。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

### 何时使用

用它保存常驻模型花费的微美元账本，并在已入账花费超过常驻账户的日限额、月限额或花费速率熔断后拒绝新工作。它们不是花费硬上限，见[已知限制](#known-limitations-and-deferred-work)。

### 最小配置

```yaml
- name: '@moonweaveai/cantilune-experimental-budget'
  config:
    breakerWindowMinutes: 15
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `breakerWindowMinutes` | `15` | 与每个账户的 `breakerRate` 比较的模型花费分钟数。小于 1、非整数，或换算成毫秒后不是安全整数时，加载器读取插件即失败。 |
| `residentBackfill` | 无 | 为没有账户的常驻智能体创建账户的条款：`dailyCostLimitUsd`（必填，0.01 到 1000000）、`monthlyDays`（默认 30，1 到 366）和 `breakerDailyFraction`（默认 0.5，0.01 到 1）。章程的日花费上限优先于 `dailyCostLimitUsd`。月限额为日限额 × `monthlyDays`；熔断速率为日限额 × `breakerDailyFraction`。条款不完整或超出范围时加载失败。 |

插件需要 `storageDomain`、`residentBindings`、`tokenMeter` 和 `sessionProjections`。先加载常驻插件和 token meter。

### 使用服务

账户和分录上的金额是一美元的百万分之一整数。`tokensIn` 包含未缓存输入、缓存读取和缓存写入。`tokensOut` 是输出 token。

| 方法 | 作用 |
|---|---|
| `createAccount({ id, owner, daily, monthly, breakerRate })` | 保存一个账户。`owner.kind` 为 `resident`、`circle`、`project` 或 `global`。每个付款方一个账户。 |
| `closeAccount(id)` / `reopenAccount(id)` | 幂等关闭或重新开放准入，保留账户 id、限额、分录及熔断历史。关闭期间仍接受延迟的 `recordUsage` 入账。 |
| `assertAdmissible(id)` | 对关闭账户以 `BUDGET_ACCOUNT_CLOSED` 拒绝；对超过日限额、月限额或熔断速率的花费以 `BUDGET_LIMIT_EXCEEDED` 拒绝。常驻成员的步骤准入钩子和 `llm/stream` 门控执行这些检查。重新开放所需审批由调用者负责；重新开放不会清除限额状态。 |
| `admissionRefusal(residentId)` | 拒绝该常驻智能体的原因：没有账户、账户已关闭、超过限额或熔断已触发，或服务已停止。准入时为 `undefined`。 |
| `ensureResidentAccount(resident)` | 返回常驻账户；缺失时按 `residentBackfill` 创建 `budget-<id>`。已有账户按其当前[章程限额](#understand-the-implementation)返回。没有条款时为 `undefined`。 |
| `getAccount(id)` / `accountFor(owner)` | 按 id 或付款方读取账户。 |
| `isTripped(id, at?)` | 熔断窗口内、最近一次人工重置之后的模型花费高于 `breakerRate` 时为 true。 |
| `state(id, at?)` | 返回该时刻的熔断、日与月花费。 |
| `reset(id, actor, sessionId, at?)` | 写入 `human-reset` 标记，使更早的花费不再触发熔断。日与月合计仍包含这些花费。`actor` 必须是非空的人类主体，且不会被保存。 |
| `registerAttribution({ circleOf, projectOf })` | 指出一轮还要由哪个圈子和项目付费。第一个返回非空 ref 的来源生效。 |
| `recordUsage(usage)` | 记入常驻账户以及已归属的圈子和项目。同一轮会覆盖该轮的行。 |
| `recordEnvironmentUsage(usage)` | 将一个环境的 CPU 秒数、GPU 秒数与磁盘用量，作为 `environment-usage` 行记入所有者的账户。同一时刻的采样会合并。所有者没有账户时记录日志并返回 `undefined`。 |
| `entries(id)` | 返回该账户的行，从旧到新。 |
| `drain()` | 等待由 Session 事件开始的花费写入结束。 |

`isTripped` 在 id 不存在时抛出 `BudgetError`，代码为 `BUDGET_ACCOUNT_NOT_FOUND`。没有账户的付款方使 `accountFor` 返回 `undefined`。`recordUsage` 发现某个付款方没有账户时记一条日志，其余付款方仍会入账。

<a id="understand-the-implementation"></a>
## 理解实现

账户在域 `budget_account`。分录在域 `budget_entry`。一次存储事务不能跨域，所以扣费只写分录。花费超过 `breakerRate` 时不更新账户行。`isTripped` 只累加该账户在窗口内、且严格晚于查询时刻之前最近一条 `human-reset` 的 `model-usage` 行。其他账户的行不进入这个合计。

**准入。** 没有开放账户的常驻智能体在以下位置被拒绝：打开线程与使用 Session（`residents.registerAdmissionPrecondition`）、职责投递（`duties.registerLifecycleAdmission`）、每个智能体步骤，以及经过 `llm/stream` 的每个模型请求（包括压缩、标题和评审）。当发起或标记的 Session 是其线程的后代时，该步骤或请求同样归属该常驻智能体；缺少账户时以 `BUDGET_ACCOUNT_REQUIRED` 失败。这也包括已不在线、从 Session 存储读取祖先关系的已存子 Session。限额根据已入账花费判断，花费在 `turn/end` 入账：等于限额的花费仍被准入，正在运行的轮次以及并发轮次可能在下一次检查拒绝之前越过限额。每种拒绝也会自行解除：日限额或月限额在其 UTC 日或月结束时解除，熔断在花费移出其窗口时解除。`reset` 只能提前解除熔断；当花费落在新限额内时，提高章程限额可解除任一拒绝。未知或为 `null` 的配置键使加载失败。无法创建账户的常驻智能体（例如章程限额不可用）保持被拒绝并被报告，其他常驻智能体照常补建。每次启动时，`residentBackfill` 为未归档且缺少账户的常驻智能体创建账户，并保留已有账户（包括已关闭的）。没有条款时插件保持挂载、记录被拒绝的常驻智能体且不创建任何账户。其他 Session 不受影响。

**环境用量。** `environment-usage` 行携带 `environment`（`environmentId`、`cpuSeconds`、`gpuSeconds`、可选的 `diskMiB`），不带 Session。它的成本为零微美元，不计入任何每日限额、每月限额或熔断，因此计量不会拒绝准入。其键由账户、环境与时刻派生。

**章程限额。** 在常驻服务挂载期间，常驻账户执行该常驻智能体当前章程的 `dailyCostLimitUsd`；它只有经人类编辑者批准才能修改，提案在应用之前不改变任何内容。修订一经完成，新值即对每次读取和准入生效，随后插件将其存储，并在下次启动时依据章程重试，因此本插件停机期间的修改在加载时生效。日限额改变时，由旧日限额推导出的月限额或熔断速率（日限额 × `monthlyDays` 与日限额 × `breakerDailyFraction`，没有 `residentBackfill` 时为 30 和 0.5）跟随新日限额。其他取值（例如用 `createAccount` 设置或按其他比例推导的值）存入 `ceilings`，之后的日限额修改绝不让该限额超过它；没有任何操作能提高该上限。日限额一致时，已存限额保持不变。章程会替换用 `createAccount` 设置的不同日限额，即使后者更严格，因此生效限额可能提高。当前章程未指定限额时，每项限额取已存值与最近一个指定了限额的章程修订所推出的值中较低者，因此写入失败的已批准限额在该限额被移除后仍然生效。没有这样的修订时，账户保留现有限额。超出账户可表示范围的值以 `BUDGET_INPUT_INVALID` 拒绝该常驻智能体。分录和重置标记保留，已触发的熔断不会被重置：已入账花费按新限额判断，因此提高限额可立即准入，降低限额可立即拒绝。

对于常驻 Session 及其子智能体或分叉后代，插件监听 `session/event`；后代轮次以子 Session id 记入该常驻账户。它在 `turn/start` 开始一轮，保留 `assistant/message` 和 `assistant/attempt` 上的提供方 `costUsd`，并在 `turn/end` 读取 token meter 的 `tokenUsage` 投影。入账 token 是自 `turn/start` 以来投影的增量。提示 token 是未缓存输入加上缓存读取和缓存写入。缺少 `costUsd` 时费用按 0 微美元计。同一轮为每个付款账户写一行，键使重复报告覆盖原行。

已注册的 `budget` 前置条件也会让 duty 生命周期准入拒绝被拒的常驻智能体。圈子与项目账户不参与准入门控；因它们而丢弃激活的调用方需用 `accountFor` 找出账户并调用 `isTripped(account.id)`。

<a id="further-exploration"></a>
## 延伸阅读

- [常驻身份](../resident/README.zh.md) 把 Session 绑定到被扣费的常驻智能体。
- [Token meter](../../llm/token-meter/README.zh.md) 发布本账本读取的 `tokenUsage` 投影。
- [Duty 准入](../duty/README.zh.md) 会查询已注册的准入前置条件。

<a id="model-experience"></a>
## 模型体验

### 记账

#### 模型看到什么

没有提示文本。一轮写入日志之后，本包读取 `assistant/message` 和 `assistant/attempt` 上的提供方 `usage`。

#### Token 影响

Token 数量来自 token meter 的 `tokenUsage` 投影。记账不增加请求 token。

#### KV Cache 影响

本包不追加模型可见消息，因此已有的提示前缀仍可复用。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **限额不是硬上限。** 花费在 `turn/end` 入账：长轮次不会被自身花费中止，并发轮次在结束前不计入。
- **只计提供方报告的费用。** 本仓库的 LLM 提供方中只有 `llm-cantilune` 设置 `costUsd`，经其他提供方的花费记为零。只记录轮次中 `assistant/message` 与 `assistant/attempt` 的费用，因此压缩、标题和评审调用虽受准入门控，但看来并未入账。
- **准入要求插件已加载。** `budget` 条目在启动时是必需的。卸载或重载之后，只有设置了 `requireBudgetAdmission: true` 的常驻行会在本插件缺席时拒绝常驻智能体。
- **圈子和项目账户**不参与准入门控。没有界面调用 `ctx.budget.reset`。
- **圈子和项目付款方**只有在 `registerAttribution` 之后才会入账。这个分支没有组织服务，也没有轮次任务上下文可供注册归属。
- **没有 `costUsd` 的提供方报告**按 0 微美元入账，因此不能触发熔断。熔断比较的是费用微美元，不是 token。
- **可以保存全局账户。** 模型记账不会记入 `kind: 'global'`。
- **只有本进程看到过 `turn/start` 的轮次才会入账。** 插件启动时日志里已有的花费不会再追加。
- **`reset` 不保存人类主体。** 分录没有行动者字段。标记的 reason 是 `human-reset`。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文 — 点击展开</summary>

无。

</details>
