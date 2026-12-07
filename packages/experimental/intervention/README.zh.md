---
description: "面向常驻智能体的干预策略：notify 工具、由价值、紧急度、置信度与打扰成本得出的送达、摘要或丢弃决策、每位用户的每日预算，以及从反馈中学习的阈值。"
kind: "package-reference"
---

# @moonweaveai/cantilune-experimental-intervention

[English](README.md) | 中文

## 概述

只在重要时才发言的常驻智能体，需要一条判断什么重要的规则。`notify` 工具接收一条消息及其价值、紧急度和置信度。策略减去此刻打扰用户的成本。边际为正且用户每日预算仍有余量的消息进入收件箱，紧急的消息还可能进入聊天渠道。其余消息等待摘要或被丢弃。评价会按有界步长移动该常驻智能体与议程类别的阈值。当常驻智能体会发送主动消息、又不应让用户被淹没时，选用本包。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延后工作](#known-limitations-and-deferred-work)
- [开发笔记](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

### 何时选择

当要给常驻智能体一个发送无人请求之消息的统一工具，而不是把每个发现都投进收件箱时，选择本包。在 `@moonweaveai/cantilune-experimental-resident`、`@moonweaveai/cantilune-experimental-human-inbox` 与 `@moonweaveai/cantilune-storage-domain` 之后加载。`channelThreads` 非空时，须先挂载 `@moonweaveai/cantilune-experimental-channels`；挂载 `@moonweaveai/cantilune-experimental-autonomy` 可对该工具的调用分类。常驻智能体的所有者取自章程 `escalation` 列表中的第一位真人。

### 最小配置

```yaml
- name: '@moonweaveai/cantilune-experimental-intervention'
  config:
    dailyInterruptions: 6
    digestTimes: ['08:00', '18:00']
    timeZone: 'Europe/Berlin'
```

[配置目录](../../../docs/config-catalog.zh.md#moonweaveaidsh-experimental-intervention)列出所有接受的字段，未知键在加载时失败。字段之间的关系也在加载时检查：规范的 IANA `timeZone`、至少一个互不相同的 `digestTimes`、有序的阈值、有序的渠道紧急度，以及设置 `channelThreads` 时已挂载渠道服务。

| 字段 | 默认值 | 含义 |
|---|---|---|
| `dailyInterruptions` | `6` | 每位用户每个本地日最多收到的即时消息数。 |
| `digestTimes` | `['08:00', '18:00']` | 留存消息按常驻智能体合成一条简报发布的本地时间。 |
| `timeZone` | `UTC` | 静默时段、摘要时间与日界所用的 IANA 时区。 |
| `quietHours` | `22:00` 至 `07:00` | 即时消息要付出 `quietCost` 的时间窗口。 |
| `baseThreshold`、`thresholdMin`、`thresholdMax`、`thresholdStep` | `0`、`0`、`0.5`、`0.05` | 初始阈值、其上下界，以及一次评价的最大变化。 |
| `quietCost`、`focusCost`、`sentCost`、`rejectCost` | `0.4`、`0.3`、`0.04`、`0.3` | 成本权重；`sentCost` 按今天已送达的每条消息计。 |
| `acceptancePrior`、`acceptancePriorWeight` | `0.5`、`4` | 无任何评价时的接受度信念，按这么多次评价计。 |
| `digestMinSignal` | `0.05` | 值得进入摘要的最小 `value * urgency * confidence`。 |
| `channelThreads`、`channelMinUrgency`、`quietOverrideUrgency` | 无、`0.8`、`0.95` | 接收紧急消息的渠道会话及达到它们所需的紧急度，静默时段用第二个数值。 |
| `digestMaxEntries`、`retentionDays` | `30`、`30` | 每条简报的条目数，以及已存通知的保留天数。 |
| `titleMaxChars`、`bodyMaxChars`、`evidenceMaxItems`、`evidenceMaxChars` | `120`、`2000`、`8`、`300` | 通知的长度与数量限制。 |

### 上下文来源

Host 与其他插件用 `ctx.intervention.registerContext` 添加关于用户的事实：静默时段、日历专注时段、在线状态，以及来自用户模型的边界。策略先询问最后注册的来源。见[子系统页面](../../../docs/subsystems/intervention.zh.md#context-sources)。

### 记录反馈

`ctx.intervention.feedback(notificationId, verdict)` 记录一次评价并返回变化后的阈值。用户接受、忽略、延后或标记消息无用时，界面调用它。

<a id="understand-the-implementation"></a>
## 理解实现

`notify` 一次处理一个调用，按下列步骤执行，因此每日预算不会被花两次：

1. **校验。** 标题、正文、三个信号、证据与截止时间按配置的限制检查。
2. **情境。** 策略读取本地时间、静默窗口、专注时段、在线状态、边界，以及今天已送达该用户的打扰次数。
3. **打分。** `value * urgency * confidence` 减去各成本项，与该常驻智能体和议程类别的阈值比较。
4. **结果。** 边际为正且预算有余的消息投入收件箱，路由规则允许时再发送到渠道会话。否则消息存入下一次摘要或被丢弃，并记录原因。
5. **摘要。** 每个摘要时间有一个定时器，为每位用户与常驻智能体发布一条 `brief` 条目，然后安排下一次。

纯决策函数还以 `policy` 和 `config` 子路径导出，因此评测（bench 的主动性套件）无需挂载插件即可在带标签的处境上运行该策略。

存储域 `intervention_feedback`（版本 1）包含 `thresholds` 与 `notifications` 表。通知的议程类别来自 `registerClassResolver`，没有时为 `other`。

<a id="further-exploration"></a>
## 延伸阅读

- [干预子系统](../../../docs/subsystems/intervention.zh.md)说明决策、成本项、路由、摘要、记录与错误码。
- [心跳](../heartbeat/README.zh.md)定义阈值按类别学习所用的议程类别。
- [人工收件箱](../human-inbox/README.zh.md)接收即时消息与简报。
- [渠道](../channels/README.zh.md)把紧急消息发送到聊天会话。

<a id="model-experience"></a>
## 模型体验

### notify

#### 模型看到什么

一个工具 `notify`，含 `title`、`body`、`value`、`urgency`、`confidence`，可选的 `evidence` 与 `deadline`，以及 `audience`（`owner` 或某位成员的主体 id）。描述说明策略可能留存或丢弃消息，数值应当如实。结果是一行 JSON，含结果（`delivered`、`digest` 或 `dropped`）、原因、分数、阈值、路由，留存消息还含摘要时间。系统提示词不增加任何内容。

#### Token 影响

工具定义为拥有它的常驻智能体的每个请求增加固定量。一次调用增加其参数与约 60 个 token 的结果。

#### KV 缓存影响

工具列表属于请求前缀。挂载本插件使该前缀变化一次；之后的请求保持稳定。不修改任何更早的消息。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- **边界只来自用户模型。** 本包自身不注册任何边界来源。加载 `@moonweaveai/cantilune-experimental-user-model` 后，所有者声明的边界通过 `registerContext` 以成本 1 进入策略，总会让消息留到摘要；未加载时策略看不到任何边界。
- **没有自带专注或在线来源。** 日历专注时段来自邮件与日历连接器（S5-6），在线状态来自客户端；在它们注册来源之前，策略看不到专注时段，在线状态为 `unknown`，渠道路由按离开处理。
- **尚无界面发送评价。** `feedback` 是服务方法；没有收件箱动作或客户端组件调用它，因此阈值停留在 `baseThreshold`，直到有调用方出现。
- **心跳不命名其议程类别。** 除非 Host 注册类别解析器，通知使用类别 `other`，按类别学习此时才开始。
- **所有用户共用一个时区。** 静默时段、摘要时间与日界使用 `timeZone`；上下文来源可按用户替换静默时段，但不能替换时区。
- **摘要条目不单独评价。** 评价针对通知 id；简报条目以文本列出。
- **渠道投递尽力而为。** 渠道拒绝或失败会记入日志，收件箱投递有效，且不记录该路由。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
