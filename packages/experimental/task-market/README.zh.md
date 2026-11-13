---
description: "任务市场：协调者发布招标，常驻成员在总线上投标，中标以比较并交换写入唯一任务负责人。"
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-task-market

[English](README.md) | 中文

## 概述

`ctx.taskMarket` 为项目图上的任务保存招标。圈子协调者发送 `cfp` 信封；常驻成员用 `bus_send act=bid` 投标；`award` 选取最高分 `skillMatch * acceptanceRate / max(estimate, floor) * (1 - load)`，同分取更低负载，再以比较并交换写入任务负责人。验收仍要求证据来自未撰写该任务任何候选的成员。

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

当协调者应通过智能体总线为 Space 任务配备负责人、而不是手工指定时，选用本包。其他包调用 `ctx.taskMarket`。协调者还会得到 `call_for_proposals` 和 `award` 工具。常驻成员用 `bus_send` `act=bid` 投标。

### 最小配置

```yaml
- name: '@moonweaveai/dsh-experimental-task-market'
```

插件需要 `storageDomain`、`org`、`agentBus`、`projectGraph`、`tools`、`residents` 和 `residentBindings`。没有配置字段。中标分母使用的估算下限是协议常量 `1` 微单位，不是部署可调项。

### 使用服务

| 成员 | 作用 |
|---|---|
| `callForProposals(actor, request)` | 保存开放招标，并发送带投标说明的 `cfp` 信封。`actor` 必须是 `org.coordinatorOf(circleId)`。每个任务最多有一个未到期的开放招标；新请求会先处理已到期的前序招标。CFP 投递失败将招标标记为 `failed`。 |
| `award(actor, id)` | 选取中标投标，按最新任务协议修订比较并交换写入 `ownerPrincipalId`，修订冲突重试一次。保存中标记录后发送 `award` 与 `handoff`。调用者必须同时是所存协调者和圈子当前协调者。 |
| `sweep()` | 按招标 ID 顺序，为每个到期招标返回带类型的 `awarded`、`expired` 或 `failed` 结果。有投标的进行中标；没有投标的到期并带 `capabilityGap: true`。一个招标失败不会跳过后续招标。 |
| `call` / `calls` / `capabilityGaps` | 读取已存招标。缺口记录供 P4 劳动力包使用。 |

投标必须来自圈子当前成员，位于 CFP 线程中，带 `act: "bid"`、`refs: [{"kind":"task","id":"<taskRef>"}]`，JSON 内容示例为 `{"estimateMicros":100,"load":0.25,"acceptanceRate":0.9,"skills":["typescript"],"history":"Previous accepted work"}`。`estimateMicros` 必须是严格正整数；`load` 和 `acceptanceRate` 必须位于 `[0, 1]`。`skills`（非空字符串标签）和 `history`（字符串）可省略。同一常驻成员的后一次投标替换前一次。对于无效 JSON、无效字段、缺少任务引用、错误线程、非成员、迟到投标，以及与非空招标技能零匹配的投标，`observeEnvelope` 返回可操作的拒绝原因；插件会记录被拒投标。工具截止时间使用 ISO 8601 UTC，例如 `2026-12-01T00:00:00.000Z`。

`ctx.projectGraph.setTaskOwner` 是比较并交换写入。`ctx.projectGraph.independentAcceptance` / `assertIndependentReviewer` 拒绝撰写过候选、当前拥有任务、或担任执行人的验收者。

<a id="understand-the-implementation"></a>
## 理解实现

招标存放在域 `task_call` 的 `records` 表。图谱负责人写入和市场存储使用不同事务。两次修订冲突、失去协调者权限或其他负责人写入失败会将招标标记为 `failed`，记录带类型的原因，并抛出 `TaskMarketCallFailed`；负责人写入前不会发送中标通知。保存中标后通知失败会保留 `awarded` 状态并返回 `notificationFailure`：检查线程并联系中标者，不要再次中标。负责人写入后若中标记录保存失败，失败详情会指出负责人已提交。若失败记录也无法保存，sweep 返回不带已确认存储招标的失败结果；重试前检查任务负责人并修复存储。

技能匹配是招标技能标签出现在投标或该常驻章程 `accountabilities` 中的比例。空技能列表视为完全匹配。

<a id="further-exploration"></a>
## 延伸阅读

- [智能体总线](../agent-bus/README.zh.md) 投递 `cfp`、`bid`、`award` 和 `handoff`。
- [组织](../org/README.zh.md) 指出可发布与中标的协调者。
- [项目图](../../workspace/project-graph/README.zh.md) 比较并交换负责人写入与独立验收。

<a id="model-experience"></a>
## 模型体验

### 招标

#### 模型看到的内容

绑定到 Session 的常驻成员可以调用 `call_for_proposals` 和 `award`。CFP 和工具描述包含完整投标格式。中标说明解释失败及后续操作。投标使用 [tool-agent-bus](../tool-agent-bus/README.zh.md) 的 `bus_send` 且 `act=bid`。

#### Token 影响

每个工具结果都是小型 JSON。`call_for_proposals` 返回 `id`、`taskRef`、`threadId`、`state`、`deadline`。`award` 返回 `id`、`taskRef`、`state`、`awardee` 和可选的 `score`、`notificationFailure`。`cfp`、`award` 和 `handoff` 信封是另外的总线投递。

#### KV Cache 影响

成功调用追加一条工具结果。它不改写更早的 Session 历史。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- 宿主调度器必须调用 `sweep()`；市场没有定时器。重试前检查失败结果和通知警告。
- 技能标签是字符串。没有向量匹配。
- 未实现 bandit 选择器。
- 能力缺口行只保存。劳动力包（P4）稍后消费。
- 比较并交换使用 Space 任务协议修订，而不是图谱投影摘要。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文 — 点击展开</summary>

无。

</details>
