---
description: "常驻智能体 duty 准入管线、触发源注册表、静默时段门禁与准入账本：过滤、分流、合并并激活持久化 duties。"
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-duty

[English](README.md) | 中文

## 概述

`ctx.duties` 协调自主常驻智能体的准入管线。它注册触发源（如 Webhook 端点、定时 cron 作业、feed 监控器和电子邮件收件箱），将触发事件路由到常驻智能体的 duty 订阅，强制执行冷却时间、静默时段和每日上限，通过低成本模型评估对候选触发进行分流，将并发激活合并到现有线程中，并记录仅追加的准入账本。当常驻智能体需要基于策略的确定性外部与定时触发激活时，请选择此包。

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

当 `ctx.residents` 中定义的常驻智能体必须在无需人工干预的情况下自主响应传入事件或定时职责时，请选择此包。它提供了结构化的 6 阶段准入管线（`route` -> `rule-filter` -> `quiet-hours` -> `triage` -> `admission-check` -> `execute`），可防止失控的 token 消耗，遵循静默时段，合并重复事件，并在可查询账本中保持完全审计追踪。

### 最小配置

```yaml
- name: '@moonweaveai/dsh-experimental-duty'
  config:
    triageModel: 'anthropic/claude-3-5-haiku-20241022'
    globalDailyActivationCap: 500
    maxConcurrentThreads: 3
    ledgerRetentionDays: 30
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `triageModel` | *必填* | 用于第 4 阶段分流评估的低成本模型标识符。 |
| `heartbeatMinutes` | `60` | 常驻智能体心跳评估之间的默认间隔分钟数。 |
| `heartbeatJitterMinutes` | `5` | 应用于心跳的随机抖动，避免惊群效应峰值。 |
| `globalDailyActivationCap` | `500` | 所有常驻智能体在一天内允许准入的 duty 激活总量硬顶。 |
| `digestOnlyDays` | `7` | 常驻智能体创建后的天数，在此期间外部通信被摘要投递取代。 |
| `maxConcurrentThreads` | `3` | 每个常驻智能体在丢弃触发前允许的最大同时打开工作线程数。 |
| `ledgerRetentionDays` | `30` | 准入账本条目在清理前保留的天数。 |
| `memoryRecallLimit` | `5` | 激活时检索并注入到线程上下文中的最大相关记忆事实数。 |

### 使用服务

`ctx.duties` 是 Cordis 上下文上提供的 `DutyService` 实例：

| 方法 | 用途 |
|---|---|
| `registerSource(source)` | 注册外部或基于定时器的 `TriggerSource`，返回用于停止它的清理函数。 |
| `deliver(event)` | 将 `TriggerEvent` 摄入 6 阶段准入管线并返回 `AdmissionDecision`。 |
| `pause(target, reason, until?)` | 全局、针对某个常驻智能体或针对特定 duty 暂停 duty 处理。 |
| `resume(target)` | 清除激活的暂停状态。 |
| `isPaused(target)` | 返回暂停目标当前是否处于暂停挂起状态。 |
| `ledger(residentId, filter?)` | 查询按 `dutyId`、`decision`、`since`、`until` 或 `limit` 过滤的已记录准入账本条目。 |
| `setTriageHandler(handler)` | 配置自定义分流处理函数（或替换默认模型分流）。 |

<a id="understand-the-implementation"></a>
## 理解实现

### 准入管线阶段

1. **路由 (Routing):** 将传入的 `TriggerEvent` 与显式目标或 `duty.sourceKind === event.kind` 的常驻智能体章程进行匹配。排除已归档的常驻智能体。
2. **规则过滤 (Rule Filter):** 校验冷却时间（每 duty 去重间隔和 duty 冷却时间），并检查 duty 及全局每日激活上限。
3. **静默时段 (Quiet Hours):** 评估配置时区中常驻智能体的静默时段 cron 窗口。如果在静默时段内，事件将被推迟至窗口结束。
4. **分流 (Triage):** 若配置了分流处理器或分流模型，则评估候选触发以决定是否采取行动并派生自定义主题键。
5. **准入检查 (Admission Check):** 校验暂停状态、常驻智能体每日 token 限制以及 `maxConcurrentThreads`。
6. **执行 (Execution):** 通过 `ctx.residents.openThread` 解析或打开常驻工作线程，在冷启动时通过 `ctx.memory.recall` 检索相关记忆，并通过 `agent.followup` 传递消息。

<a id="further-exploration"></a>
## 延伸阅读

- 与 `@moonweaveai/dsh-experimental-resident` 配合使用，定义章程、职责和静默时段。
- 与 `@moonweaveai/dsh-experimental-memory` 配合使用，在 duty 线程激活时启用自动上下文检索。

<a id="model-experience"></a>
## 模型体验

间接通过投递到常驻线程的触发消息以及激活时召回的记忆发挥作用。

#### KV Cache 影响

本包不贡献其专有的提示文本。使用方拥有准入的消息和召回的记忆上下文。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

这些是当前包的约束，不是任务积压列表：

- **独立分流会话运行器延期** —— 分流评估当前为内联执行；批处理分流会话运行器已排期至 `P2-B2`。
- **外向摘要聚合** —— 处于 `digestOnlyDays` 内的常驻智能体将通过已排期至 `P2-B4` 的摘要聚合器路由外向通知。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文 —— 点击展开</summary>

无。

</details>
