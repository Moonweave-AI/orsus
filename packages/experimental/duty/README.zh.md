---
description: "常驻智能体 duty 准入管线、触发源注册表、静默时段门禁与准入账本：过滤、分流、合并并激活持久化 duties。"
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-duty

[English](README.md) | 中文

## 概述

常驻 agent（智能体）可以响应已注册触发源发出的事件。Duty 准入将每个事件路由到第一个匹配的 duty，应用冷却时间、静默时段和激活上限，并打开或复用工作线程。账本记录服务返回的决定。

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

使用本包可以控制常驻 agent 何时响应传入事件。静默时段会推迟投递。服务会丢弃 duty 冷却时间内的重复事件，并将已准入的触发消息排入正在运行的线程。

Duty 在接受模型的分流结论前，会从 Session 存储核对回复和轮次完成记录。 分流只接受未经改写的候选输入以及循环清除保留的运行时上下文快照时生成的规范标记。Host 的准入否决仍然生效。打开工作线程前，服务会拒绝基于旧版章程的结论，按最新规则重新检查，并预留一次激活名额。并发投递共享每日上限和冷却时间。正在打开或已经打开的工作主题只占一个并发名额，即使有多条触发消息指向它。Agent 接收触发消息时计入激活次数，复用运行中的线程也计入。在此之前投递失败会释放名额，已打开的线程可能继续保留。

### 最小配置

```yaml
- name: '@moonweaveai/orsus-experimental-duty'
  config:
    triageModel: 'anthropic/claude-3-5-haiku-20241022'
    globalDailyActivationCap: 400
    maxConcurrentThreads: 2
    ledgerRetentionDays: 90
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `triageModel` | *必填* | 加载时解析的模型路由。只提供模型名时使用启动时的默认提供方。 |
| `triageBatchSize` | `5` | 单个常驻 agent 每轮分流的候选数上限。 |
| `triagePendingLimit` | `100` | 所有常驻 agent 排队和处理中的候选总数上限。 |
| `heartbeatMinutes` | `30` | 心跳间隔；由 Host 传给 `createDutyHeartbeatSource`。[heartbeat](../heartbeat/README.zh.md) 插件有自己的 `Config`。 |
| `heartbeatJitterMinutes` | `5` | 心跳抖动；由 Host 传给 `createDutyHeartbeatSource`。 |
| `directMessagesPerDay` | `200` | 一个常驻智能体每个 UTC 日最多接收的[私信](#direct-message-route)数。 |
| `automationRunsPerDay` | `1440` | 自动化指定某个常驻智能体、但不匹配其章程职责时，该智能体每个 UTC 日最多接收的运行次数。 |
| `globalDailyActivationCap` | `2000` | 所有常驻智能体每个 UTC 日的配置准入上限，职责和私信都计入。并发准入可能在各自记录激活前读到相同的进程内计数。 |
| `digestOnlyDays` | `14` | 创建后除审批外不立即发送任何条目的天数。经 `interruptionConfigForDuty` 传入；没有准入阶段读取它。 |
| `maxConcurrentThreads` | `2` | 每个常驻智能体同时处理的最大工作线程数，超过后针对其他线程的触发会被丢弃。智能体空闲的已打开线程不占名额。 |
| `ledgerRetentionDays` | `90` | 准入账本条目在清理前保留的天数。 |
| `memoryRecallLimit` | `10` | 空闲线程收到触发消息时召回的事实数上限。 |
| `memoryRecallBudgetMs` | `15000` | 召回可使回合延迟的时长。超过后中止召回，回合在没有召回记忆的情况下开始。 |

### 使用服务

`ctx.duties` 是 Cordis 上下文上提供的 `DutyService` 实例：

| 方法 | 用途 |
|---|---|
| `registerSource(source)` | 注册外部或基于定时器的 `TriggerSource`，返回用于停止它的清理函数。 |
| `deliver(event, options?)` | 运行准入。省略选项时由 Duty 管理静默时段定时器；`{ deferredRedelivery: 'caller' }` 返回延期而不设定时器，由调用方负责重试与恢复。此处或私信上的 `signal` 已中止时不排入任何内容，事件以 `lifecycle` 丢弃。 |
| `deliverDirectMessage(message)` | 通过[私信路由](#direct-message-route)准入并排入人发的消息。 |
| `pause(target, reason, actor)` | 代表 `actor` 为 `'all'`、某个常驻智能体或某个 circle 存储暂停记录。覆盖某个常驻智能体的暂停还会让 `ctx.residents.openThread` 与每日分流以 `ResidentAdmissionDenied` 拒绝它，直到恢复；已打开的轮次继续运行。从 Duty 开始加载到读出已存暂停记录之前，这些调用拒绝所有常驻智能体。Duty 插件开始加载之前没有注册任何暂停检查。 |
| `resume(target, actor)` | 删除该目标已存储的暂停记录。 |
| `isPaused(resident)` | 返回 `'all'` 或该常驻智能体是否处于暂停状态。 |
| `ledger(resident, range?)` | 按从新到旧返回该常驻智能体的职责账本记录，范围由 `since`、`until` 或 `limit` 限定。`directMessages: true` 时同时返回私信记录。 |
| `usageSince(resident, since)` | 返回该常驻智能体工作线程中最新样本不早于 `since` 的已记录轮次用量。提供方未报告费用时没有 `costUsd`。 |
| `setTriageHandler(handler)` | 为 Host 集成覆盖生产分流处理器。省略处理器时恢复配置的分流任务。 |
| `registerLifecycleAdmission(check)` | 注册一个检查，可在路由前拒绝所有投递（`denyAll`），并在规则过滤前拒绝已选中的单个常驻智能体（`deny`）。拒绝时返回原因为 `lifecycle` 的 `dropped`，并写入账本。第一个拒绝生效，空原因同样是拒绝。返回移除该检查的函数；服务销毁后调用会抛出 `DUTY_CLOSED` 的 `DutyError`。它不是逐次投递的钩子。 |
| `beforeDelivery(hook)` | 注册一个钩子，在准入检查通过之后、触发投递之前运行，并返回清理函数。同一常驻成员和职责要等一次投递结束后，下一个钩子才开始。钩子返回后会再次检查暂停、token 预算、并发、安静时段、去重、冷却、激活上限，以及常驻成员和职责是否仍在。仅章程修订号变化不会丢弃该触发。钩子可以设置 `trigger.experiment`，入队消息的来源会保留这份身份。钩子拒绝时以 `admission-hook` 丢弃该事件，且不打开线程。复查失败时丢弃或推迟该事件，且不打开线程。线程打开并召回记忆之后、触发入队之前，会再运行一次相同检查；未通过的触发会被丢弃或推迟，且不入队。 |

当没有可用的 `scheduleDispatch` 服务时，duty 插件拥有一个 Host `ScheduleDispatchService` 子插件，注册所有未归档常驻智能体的定时触发器，并通过 `residents.onChange` 刷新。定时配置必须在 `cron` 与正整数 `everyMinutes` 中选择一个，并可设置非负整数 `jitterMinutes`（默认 0）。Cron 接受 `timeZone`（默认 UTC）。无效定时配置会拒绝插件启动；无效的章程修订会停止调度并报告错误，直到配置得到修正。卸载 duty 时先取消订阅、停止调度并等待已接受的投递完成，再关闭准入存储。

`registerDutySchedules(duties, host, { owner, entries, onError, flush })` 是底层适配器。`host` 包装 Host 服务的 `register`，并把 `ScheduleId` 与 `ScheduleDispatchOwnerId` 构造器分别作为 `ruleId` 与 `owner`。每次发生都转换为 `internal` 的 `schedule` 事件，`dedupeKey` 按 duty 触发器与名义发生时间保持稳定；规则引用只路由到声明该触发器的 duty。重启后，每个触发器只补发最近一次已具备投递条件的错过发生。投递抛出错误后会等待 `onError`，再抛出 `DutyScheduleDeliveryError`；记录回调失败时会同时保留准入错误。Host 持久保存失败元数据、报告错误，并保留待处理发生，直到刷新或重启。准入完成到计时确认之间的崩溃可能导致重复发生。 静默时段推迟会向 Host 返回持久的 `retryAt`，不创建 Duty 定时器；Host 跨重启保留同一名义发生。只有 activated、coalesced 和终止的 dropped 结果才确认该发生。适配器保留每次已准入的决策，直到 `flush(sessionId, eventId, signal)` 成功，因此刷盘失败后只重试持久化，不重新应用去重、冷却或每日上限。插件在准入后立即调用 `sessions.flush(session)`；false 或拒绝会保留待处理发生。注册卸载时，可以中止派发对准入、刷盘和错误报告的等待。Host 在投递前持久固定名义发生，因此即使已有更新发生到期，重启仍重投原发生。游标持久化前的崩溃可能导致重复触发。确认不等待 agent 循环记录排队消息。

<a id="direct-message-route"></a>
### 私信路由

人直接向常驻智能体发的消息通过 `deliverDirectMessage` 到达该智能体。它不需要任何已存职责。请求类型是 `DirectMessage` 而不是 `TriggerEvent`：触发源和 webhook 无法表达它，`deliver` 从不选中它，且其 `sender` 类型只接受人。调用方负责认证该人，并提供要排入主题 `chat:<conversationId>` 的确切用户消息。

| 检查 | 私信路由 |
|---|---|
| 关停、常驻智能体状态、员工准入（`registerLifecycleAdmission`）、常驻智能体暂停、部署暂停、线程冻结、线程绑定 | 与职责相同。 |
| 打开的工作线程上限与每日 token 检查 | 与职责相同。 |
| 自主级别 | 不安装触发上限。该轮次是未经验证的输入，因此自主服务施加其不可信输入上限和持久上限。 |
| 重复 | 每个进程中，一个消息 id 只到达一个常驻智能体一次。 |
| 速率 | 每个常驻智能体受 `directMessagesPerDay` 限制，每条消息还计入 `globalDailyActivationCap`。 |
| 职责冷却、职责每日上限、分流、`beforeDelivery` 钩子 | 不适用。它们属于职责，而此处是人直接找该智能体。不分配实验版本。 |
| 静默时段 | 决定为 `deferred` 并带结束时间。不排入任何内容，也没有定时器重试；调用方告知发送者稍后重发。 |

重复判定窗口和 `directMessagesPerDay` 计数按进程保存：重启会清空两者，因此同一消息 id 可能再次被接受，当日计数从零开始。

这些检查在打开线程之前运行，并在召回记忆之后、消息入队之前立即再运行一次。每个决定都以 `route: 'direct-message'`、不带职责 id 写入账本。除非范围设置 `directMessages`，`ledger` 不返回这些记录，因此职责报告和试验只统计职责。版本 3 存储可打开版本 1 和版本 2 的存储并保留其行。入队前，该路由根据自己核验的所有者身份重写 `chat` 来源的 `trust`，不依赖调用方的标记。

<a id="automation-route"></a>
### 自动化路由

`automation` 事件只指定一个常驻智能体并给出上限（`limits`）时，不需要章程职责：规则已由人授权。当该智能体没有任何章程职责接受此事件时，准入使用内置职责 `builtin:automation`。同一规则的所有运行共用工作线程 `automation:<规则 id>`。规则的自主权限上限、免打扰时段、暂停、预算、`beforeDelivery` 钩子、线程上限、`automationRunsPerDay` 和 `globalDailyActivationCap` 仍然适用。分诊会被跳过，因为规则已经选定智能体并写好指令。

<a id="interruption-score-and-briefs"></a>
### 打扰分与简报

Duty 还导出一道检查，决定常驻智能体的条目是否立即送达人类。`new InterruptionGate({ clock, domain, config, settings, residentCreatedAt, post })` 包装投递。`domain` 是已打开的 `interruptionDomainSpec` 域（`duty_interruption`）。`interruptionConfigForDuty(dutyConfig)` 提供 `config`，因此插件的 `digestOnlyDays` 就是检查读取的值。`createdAtFromResidents` 读取每个常驻智能体的 `createdAt`。

- **打扰分。** `submit(item, signal)` 对每个收件人计算 `value * urgency * confidence - cost`。常驻智能体在 `[0, 1]` 内声明 `value`、`urgency` 与 `confidence`。已知常驻智能体的非豁免条目缺少这些字段，或有字段超出 `[0, 1]`，会抛出 `INTERRUPTION_SIGNAL_INVALID` 的 `InterruptionError`，仅简报窗口内也不例外。成本为人类工作时间之外的 `offHoursCost`，加上当地当天已发给该人的每条 `sentCost`。分数不低于该人阈值时立即投递，否则进入该人简报的缓冲区。
- **豁免。** 只有来自人类的条目和 `approval` 会立即发送，且不需要信号。常驻智能体的其他条目，包括标成 `brief` 的条目，都需要信号。创建不足 `digestOnlyDays` 天的常驻智能体不立即发送这些条目，因此新身份自己的条目默认在前两周进入简报缓冲。未知常驻智能体在检查信号之前以 `INTERRUPTION_RESIDENT_UNKNOWN` 失败。
- **按人设置。** `settings.overrides(human)` 可覆盖 `timeZone`、`digestTime`、`workHoursStart`、`workHoursEnd`、`offHoursCost` 与 `sentCost`。没有设置源时，每个人都使用默认值。无效覆盖抛出 `INTERRUPTION_CONFIG_INVALID`。
- **学习。** `recordFeedback({ item, human, verdict })` 存储 `useful`、`not-useful` 或 `too-frequent`。`recordRating` 把 message-feedback 的 `positive` 或 `negative` 评分存成某条收件箱条目的 `useful` 或 `not-useful`；消息 id 不是收件箱条目 id，message-feedback 也没有 `too-frequent` 评分。距某人上次学习已满 `feedbackIntervalDays` 后，下一次 `submit`、`learn(human)` 或简报 `runNow` 按反馈比例把该人阈值最多移动 `thresholdStep`，限定在 `thresholdMin` 与 `thresholdMax` 之间，并删除已用反馈。同一个人重叠的学习步骤只生效一次。
- **简报。** `createBriefRoutine({ clock, gate, config, post, humans, author, onError })` 是内置的简报 duty。Host 为每个人启动一份日程。到 `digestTime` 时，它先执行到期的学习步骤，再通过自己的 `post` 投递一条 `brief`，不经过 `evaluate`，按分数最多列出 `briefMaxEntries` 条。它先投递，再清除该人被列出的条目，崩溃只会重复简报，不会丢失条目。当天没有缓冲条目则不投递，但仍记录这一天。错过简报时间的人在 `start` 时补发一次。再次 `start` 会先取消上一轮定时器，再安排新的日程。

| 字段 | 默认值 | 含义 |
|---|---|---|
| `baseThreshold` | `0.25` | 每个人的初始阈值。 |
| `thresholdMin`、`thresholdMax` | `0.05`、`0.8` | 学习所得阈值的上下限。 |
| `thresholdStep` | `0.05` | 单次学习的最大阈值变化。 |
| `feedbackIntervalDays` | `7` | 每人两次学习之间的天数。 |
| `timeZone` | `UTC` | 默认 IANA 时区。 |
| `digestTime` | `09:00` | 默认本地简报时间。 |
| `workHoursStart`、`workHoursEnd` | `9`、`18` | 默认工作时间。 |
| `offHoursCost`、`sentCost` | `0.3`、`0.04` | 默认成本。 |
| `briefMaxEntries`、`briefExcerptChars` | `30`、`160` | 简报大小限制。 |

<a id="understand-the-implementation"></a>
## 理解实现

**CloudEvents。** `createCloudEventParser({ maxDataBytes })` 把 webhook 投递、频道消息、连接器推送、信息源条目和页面变更统一为一个 CloudEvents 1.0 信封，以及承载它的 `untrusted` `TriggerEvent`。其 `webhook`、`channel`、`connector`、`feed`、`page` 方法是来源适配器调用的入口；`parse(raw, binding)` 校验收到的信封。信封含 `source`（`orsus:<kind>/<instance>`）、`type`、`subject`、`time`（UTC RFC 3339）、`data`、`trust` 标签和两个扩展：`dedupkey`（`[type, source, id]` 的 JSON）与 `clusterkey`（规范化 `subject` 的哈希，会去掉 URL 片段、跟踪参数并统一参数顺序，用于跨来源聚合同一对象的事件）。触发事件的 `dedupeKey` 即 `dedupkey`，载荷是序列化后的信封。`trust` 标签由来源种类决定，收到的信封中的声明只能降低它；声明的 `dedupkey` 与 `clusterkey` 会被重新计算。信封格式错误、扩展名不是小写字母数字、含 `data_base64`、`data` 不是 JSON、来源不是绑定的实例，或 `data` 超过 `maxDataBytes`，都会抛出带稳定 `code` 的 `CloudEventError`；其消息只写属性名，不含生产方的值。

**信息源与页面来源。** `createDutyFeedSource` 通过注入的 `FeedReader`（`@moonweaveai/orsus-feed-collector` 中的 `createDutySubscriptionReader` 是其实现）轮询每个常驻 agent 的信息源订阅，用注入的 `embed` 函数向量化新条目，并为每个“讲同一件事的条目聚类”准入一个 `untrusted` 事件，引用在 `settleSeconds` 之前加入的所有来源。之后的条目加入开放聚类而不产生新事件，聚类在 `windowSeconds` 后关闭。`createDutyPageWatchSource` 通过注入的 `fetchPage` 抓取没有信息源的页面，该函数必须在常驻 agent 的生活环境内运行，并在规范化文本发生变化时准入事件。设置经 `resolveFeedSourceConfig` 与 `resolvePageWatchConfig` 填入默认值，不合法的值抛出 `TypeError`。见[触发源适配器](../../../docs/subsystems/duty.zh.md)。

### 准入管线阶段

1. **规范化 (Normalize)：** 字段缺失或无效的事件以 `invalid-event` 丢弃。
2. **路由 (Route)：** 事件按 duty 触发器 kind 匹配显式目标，或所有未归档的常驻智能体。只评估第一个候选。 `targetDutyId` 要求 `targets` 显式指定且仅指定一个常驻成员，并把准入限制在该职责。职责缺失或不匹配时返回 `no-route`，不会回退到其他职责。
3. **规则过滤 (Rule Filter)：** 应用去重、冷却、静默时段（推迟到窗口结束）以及 duty 与全局每日激活上限。
4. **分流。** 常驻 agent 的每日受限 Session 批量接收候选项，并为每个确切的事件和 duty 返回决定。响应无效时重试一次。`heartbeat` 事件跳过该阶段（阶段为 `skip`），因为其生产方已决定议程。没有可用响应、重试耗尽或队列已满时，以 `triage-noop` 丢弃候选项。如果有已记录的 assistant 事件，台账会保存其引用。
5. **准入检查。** 应用暂停规则、章程 `dailyTokenLimit` 和打开的工作线程数上限。见[用量记录](#usage-recording)。
6. **执行。** 通过 `ctx.residents.openThread` 打开或恢复常驻工作线程。线程空闲且记忆服务可用时召回记忆（`heartbeat` 事件从不召回，其 payload 自带上下文），并通过 `agent.followup` 将带有固定格式的触发消息排入队列。已注册的 `beforeDelivery` 钩子在准入检查之后、`openThread` 之前运行。同一常驻成员和职责要等一次投递结束后，下一个钩子才开始。钩子返回后，一次投递检查会按钩子之后的章程核对；常驻成员或职责已不在，或暂停、预算、并发、安静时段、去重、冷却、上限规则失败时，不投递该触发。钩子造成的章程修订号变化不会拦截。钩子可以设置 `trigger.experiment`，入队的 `duty-trigger` 来源会保留这份身份，`resident:identity` 为该消息渲染它。钩子拒绝时以 `admission-hook` 丢弃该事件，写入这次丢弃，且不打开线程。检查失败会写入自己的丢弃或推迟，且不打开线程。`openThread` 和记忆召回之后、召回的记忆或触发消息入队之前会再运行一次相同检查；这次最后检查还会核对章程版本和线程冻结状态并安装触发限制，未通过的触发会写入自己的丢弃或推迟，且不入队任何消息。

<a id="usage-recording"></a>

**用量记录。** 插件记录工作线程及其后代 Session 中 `assistant/message` 与 `assistant/attempt` 事件报告的用量。每个轮次存入已持有它的账本行，否则存入该线程最新的 activated 或 coalesced 行。Token 数为输入、输出、缓存读取与缓存写入 token 之和，计入最新样本所在的 UTC 日。`cost` 只合计提供方报告的费用。每日 token 上限在准入时检查，因此运行中的轮次可能越过它。用量写入失败会记入日志，该上限与花费速率会漏掉这一轮次。

<a id="trigger-framing"></a>

模型以一个写入日志的文本块接收已准入的职责触发消息；私信路由原样排入调用方的消息。前两行是 `[DUTY TRIGGER]` 和 `This message is a trigger delivered to your duty <dutyId> from <origin.source>`，随后是 `trust: <trust>`、`dedupe_key_json` 和 `payload_json`。准入按事件种类和核验身份指定 `<trust>`（webhook、feed、channel、connector、page 内容为 `untrusted`；heartbeat、schedule、space-event 和 automation 最高为 `internal`；`chat` 或 `owner` 条目仅在准入核实品牌化的 `principal` 为有效所有者时为 `verified`，无人类 `principal` 且带已核验未归档同伴 `authorResident` 的 `chat` 条目最高为 `internal`），生产方的声明只能降低它。图像和文件块以 JSON 数据呈现在 payload 中。原生附件需要通过单独的消息投递。

<a id="further-exploration"></a>
## 延伸阅读

- 与 `@moonweaveai/orsus-experimental-resident` 配合使用，定义章程、职责和静默时段。
- 与 `@moonweaveai/orsus-experimental-memory` 配合使用，在 duty 线程激活时启用自动上下文检索。

<a id="model-experience"></a>
## 模型体验

间接通过带有固定格式的触发消息、由调用方组帧的私信，以及为常驻空闲线程召回的相关事实发挥作用。

#### KV Cache 影响

召回得到事实时，本包会另加一条以 `[resident:memory]` 开头并写入日志的消息。触发消息和召回的事实会计入请求 token，并可能影响缓存复用。该消息的来源为 `memory-recall`，信任为 `internal`，若任一召回事实为 `untrusted` 则为 `untrusted`，且从不算作所有者输入。召回超过 `memoryRecallBudgetMs` 时，该消息改为写明 `Memory did not answer within <n> s. This turn starts without recalled memory.`，且决定带有 `withoutMemory`。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

这些限制适用于 Duty 准入插件。

- **日程触发丢失。** Session 刷盘成功后，确认可能在 agent 循环从内存收件箱追加排队触发之前推进。此窗口内崩溃可能丢失触发；这一已接受的至多一次限制与 Session 提醒相同。刷盘确认的是当前 Session 状态，而非触发已持久投递。
- **用量覆盖范围。** 分流 Session 以及没有任何投递到达的线程没有用量记录，被保留期清理的行上的用量会丢失。`limits.budgetCap` 为 0 的触发会被丢弃。正的上限和 `limits.autonomyCap` 在 follow-up 之前通过 `ctx.autonomy` 装上，该服务统计常驻成员助手消息报告的 token，上限用完后不再允许任何动作；没有该服务时，触发以 `autonomy-cap` 丢弃。同一线程上的后续触发保持最严格的上限；在进行中的回合里到达的触发，其上限会保留到它排队的 follow-up 回合。带有 `limits.permission` 时也一并装上，此时职责自身的级别不再压低这次工作。
- **可选集成。** 分流需要注册处理器。`InterruptionGate` 与简报例程是导出的库：由 Host 构造，经 `interruptionConfigForDuty` 传入 `digestOnlyDays`，并把 `post` 绑定到人类收件箱。目前尚无生成消息的工具提供 `value`、`urgency` 与 `confidence`。message-feedback 评分只有在 Host 以收件箱条目 id 调用 `recordRating` 时才会改变阈值。心跳设置只有在 Host 构造心跳源时才会传给它。定时触发器随 duty 插件启动；其余[触发源适配器](../../../docs/subsystems/duty.zh.md)需要 Host 注册。`space/changed` 不带操作者，常驻 agent 自己的写入可能重新触发订阅了该 reason 的 duty，冷却与每日上限是唯一的限制。Host 可以订阅运行工作集第一版创建的 `run-work-set-created`、Space 删除的 `space-deleted` 和保存视图删除的 `view-deleted`。心跳议程文本不可信。
- **信息源与页面状态。** 开放聚类、已见条目和页面基线保存在内存中。重启后会遗忘：早于 `windowSeconds` 的条目不会再次准入，Host 停止期间页面发生的变化不会被报告；目前尚无环境抓取服务，因此由 Host 提供 `fetchPage`。默认实体提取只识别拉丁字母的首字母大写词；其他文字请提供 `entities`。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文 —— 点击展开</summary>

无。

</details>
