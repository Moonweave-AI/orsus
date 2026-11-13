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
| `callForProposals(actor, request)` | 保存开放招标，并向圈子发送 `cfp` 信封。`actor` 必须是 `org.coordinatorOf(circleId)`。每个任务同时只能有一个开放招标。 |
| `award(actor, id)` | 选取中标投标，发送 `award` 与 `handoff`，再按发布时保存的任务协议修订比较并交换写入 `ownerPrincipalId`。协调者还会得到 `award` 工具。 |
| `sweep()` | 到期开放招标。有投标的按所存协调者中标；没有投标的变为 `expired` 并带 `capabilityGap: true`。 |
| `call` / `calls` / `capabilityGaps` | 读取已存招标。缺口记录供 P4 劳动力包使用。 |

投标信封必须是 JSON `{ estimateMicros, load, acceptanceRate, skills?, history? }`，其中 `load` 与 `acceptanceRate` 位于 `[0, 1]`，并引用该任务。同一常驻成员的后一次投标替换前一次。截止后的投标，或对非空技能列表技能匹配为 0 的投标，会被忽略。`cfp` 信封发给圈子；匹配的技能标签决定谁可以投标。

`ctx.projectGraph.setTaskOwner` 是比较并交换写入。`ctx.projectGraph.independentAcceptance` / `assertIndependentReviewer` 拒绝撰写过候选、当前拥有任务、或担任执行人的验收者。

<a id="understand-the-implementation"></a>
## 理解实现

招标存放在域 `task_call` 的 `records` 表。一次事务不离开该域。中标先发送 `award` 与 `handoff`，再通过项目图写入 Space 任务协议；该写入不在同一存储事务中。总线发送失败时不会中标。比较并交换在信封之后失败时招标保持开放。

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

绑定到 Session 的常驻成员可以调用 `call_for_proposals` 和 `award`。投标使用 [tool-agent-bus](../tool-agent-bus/README.zh.md) 的 `bus_send` 且 `act=bid`。

#### Token 影响

每个工具结果都是小型 JSON。`call_for_proposals` 返回 `id`、`taskRef`、`threadId`、`state`、`deadline`。`award` 返回 `id`、`taskRef`、`state`、`awardee` 和可选的 `score`。`cfp`、`award` 和 `handoff` 信封是另外的总线投递。

#### KV Cache 影响

成功调用追加一条工具结果。它不改写更早的 Session 历史。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- 截止时不会自动中标；宿主必须调用 `sweep`。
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
