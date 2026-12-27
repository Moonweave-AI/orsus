# Duty 准入

[English](duty.md) | 中文

Duty 子系统决定一个事件是否唤醒常驻 agent。`ctx.duties` 接收来自已注册 `TriggerSource` 或直接调用方的 `TriggerEvent`，让每个事件经过六阶段准入管线，并在返回决定前将其记录到 `duty_ledger`。[常驻 agent Agent Note](../../.agents/notes/proposed/architecture/2026-11-08-resident-agents-and-duty-admission.zh.md)记录设计，[包契约](../../packages/experimental/duty/README.zh.md)记录配置与限制。Duty 来自[常驻 agent](resident.zh.md)的章程，激活会打开一个常驻工作线程。

## 事件与触发源

`TriggerEventId` 是字符串 [brand](core.zh.md#branded-ids)。`TriggerEvent` 带有 `kind`、产生它的 `origin`（`source` 与可选的 `ref`）、`trust` 级别（`verified`、`internal` 或 `untrusted`，由准入按来源种类重新指定）、`dedupeKey`、`occurredAt` 时刻，以及内容块 `payload`。可选的 `targets` 指明要评估的常驻 agent，`topicHint` 用于生成线程主题键。服务在接收事件时校验 `trust`。

`TriggerSource` 有 `kind`、`describe()` 文本与 `start(emit)`，后者返回停止该触发源的函数。`registerSource` 立即启动触发源，把它发出的每个事件转交给 `deliver` 且不等待决定，并返回一个释放函数。该注册同时是一个 Cordis effect，因此释放插件会停止触发源。重复注册同一个触发源对象会抛出 code 为 `DUTY_SOURCE_EXISTS` 的 `DutyError`。

<a id="trigger-source-adapters"></a>

## 触发源适配器

`packages/experimental/duty/src/sources` 中的六个适配器产生事件：心跳、定时、webhook、space-event、feed 与 page。适配器由 Host 组合；它们都不会自行读取 duty 配置。

| 适配器 | 入口 | 信任级别 | 产生的事件 |
|---|---|---|---|
| `webhook` | `createDutyWebhookRule(duties, { id, kind, source, maxEventBytes })` | `untrusted` | 指定适配器实例的每次已认证投递产生一个无目标事件。事件先规范化为 CloudEvents 信封（见下文“CloudEvents 规范化”）；其 `data` 超过 `maxEventBytes` 个 UTF-8 字节时抛出 `DutyWebhookEventTooLargeError`，不会进入准入。可选的 `subject(event)` 指明该投递所涉对象，默认是投递 id。 |
| `space-event` | `createDutySpaceEventSource(host, { clock, reasons, residentFor })` | `internal` | 每个已配置的 `space/changed` reason 产生一个无目标事件（仅限导出的 `SPACE_CHANGE_REASONS` 中的值，其他值在构造时失败）；每个 `space/comment-mentioned` 产生一个以被提及常驻 agent 为目标的事件。 |
| `schedule` | `registerDutySchedules(duties, host, { owner, entries, onError, flush })` | `internal` | duty 的 `schedule` 触发器（`cron` 加 `timeZone`，或 `everyMinutes`，另有 `jitterMinutes`）每次触发产生一个事件，目标为所属常驻 agent，`origin.ref` 为该触发器的规则键，因此路由只激活该 duty。Host 的 `ScheduleDispatchService` 持久保存计时，重启后每个触发器只投递最近一次错过的发生，按触发器与名义发生时间固定抖动，并重投未确认的发生。`dedupeKey` 为 `[resident, duty, index, scheduledAt]`。投递抛出的错误交给 `onError` 并重新抛出，提供方记录日志并保持该发生待处理。无效的触发器配置会使 `refresh()` 抛出 `DutyScheduleTriggerError`。 静默时段推迟会向 Host 返回持久的 `retryAt`，不创建 Duty 定时器；Host 跨重启保留同一名义发生。只有 activated、coalesced 和终止的 dropped 结果才确认该发生。适配器保留每次已准入的决策，直到 `flush(sessionId, eventId, signal)` 成功，因此刷盘失败后只重试持久化，不重新应用去重、冷却或每日上限。插件在准入后立即调用 `sessions.flush(session)`；false 或拒绝会保留待处理发生。注册卸载时，可以中止派发对准入、刷盘和错误报告的等待。Host 在投递前持久固定名义发生，因此即使已有更新发生到期，重启仍重投原发生。游标持久化前的崩溃可能导致重复触发。确认不等待 agent 循环记录排队消息。 |
| `heartbeat` | `createDutyHeartbeatSource({ clock, residents, providers, ledger, minutes, jitterMinutes, random, onError, cadence, gate, compose, topicHint })` | `internal` | 每个常驻 agent 每隔 `minutes` ± `jitterMinutes`（默认 30 与 5）一次；仅当代码侧提供方给出的议程非空时产生事件。可选的 `cadence(resident)` 设置各常驻 agent 自己的间隔（返回 `undefined` 则结束该常驻 agent 的链），`gate(resident, now)` 可在收集议程前跳过一次心跳并给出重试延迟，`compose(resident, agenda, now)` 构建事件 payload，`topicHint` 复制到事件上。这些钩子由 [heartbeat](heartbeat.zh.md) 插件提供。 |
| `feed` | `createDutyFeedSource({ config, clock, reader, embed, residents, onError })`，配合 `resolveFeedSourceConfig` | `untrusted` | 每个“讲同一件事的信息源条目聚类”产生一个以消费它的常驻 agent 为目标的事件。每个订阅在配置中分配给一个常驻 agent；每次轮询前，源检查该常驻 agent 处于活动状态且 `reader.owns` 确认所有者持有该订阅，否则以 `DUTY_FEED_OWNERSHIP` 拒绝。`windowSeconds` 内的新条目由注入的 `embed` 函数向量化。当条目与同一常驻 agent 某开放聚类成员的余弦相似度不低于 `similarity`、发布时间与该成员相差不超过 `windowSeconds`，且二者至少共享 `minSharedSignals` 个实体或链接时，条目加入该聚类；否则开启新聚类。每个聚类在开启 `settleSeconds` 后准入一个 `feed` 事件，并在 `data.sources` 中引用所有已加入的来源；之后加入的条目被保留但不产生新事件，聚类在 `windowSeconds` 后关闭。可调参数由 `resolveFeedSourceConfig` 校验并填入默认值（300、0.8、21600、600、1、100、200、20、262144），设置不合法时抛出 `TypeError`。状态保存在内存中。 |
| `page` | `createDutyPageWatchSource({ config, clock, fetchPage, residents, onError })`，配合 `resolvePageWatchConfig` | `untrusted` | 每次观察到被监控的 `http` 或 `https` 页面发生变化，产生一个以所属常驻 agent 为目标的事件。`fetchPage(resident, url, signal)` 必须在常驻 agent 的生活环境内运行，不得在 Host 上运行；每次抓取都有配置的超时。首次抓取记录基线。之后的抓取比较规范化后的文本行（去除 HTML 标签、脚本和 `ignorePatterns` 匹配项），并准入一个事件，其 `data` 最多携带 `maxChangedLines` 条新增行和删除行。失败或超大的响应交给 `onError`，并保留上次内容。 |

每个 `space/changed` 事件都有各自的 `dedupeKey`，因此准入不会把同一页面的两次变更合并。`space/changed` 不带操作者，常驻 agent 自己的写入可能重新触发订阅了该 reason 的 duty；准入的冷却与每日上限是唯一的限制。Webhook 调用相互独立，等待分流的投递不会阻塞其他投递。心跳提供方的议程文本可能来自用户编写的记录，属于不可信文本。心跳议程为空时调用 `ledger.recordNoop`，写入 `dropped/triage-noop`，不进入准入也不调用模型。提供方或账本失败会交给 `onError`，跳过该次心跳，下一次心跳仍会被安排；`onError` 抛出的错误会被吞掉。停止后重新启动的源，或在心跳进行中调用 `sync()`，每个常驻 agent 仍只运行一条链。`sync()` 为 `start` 之后创建的常驻 agent 增加心跳。添加触发源的方法见[触发源编写手册](../cookbook/writing-a-trigger-source.zh.md)。

### CloudEvents 规范化

**CloudEvents。** `createCloudEventParser({ maxDataBytes })` 把 webhook 投递、频道消息、连接器推送、信息源条目和页面变更统一为一个 CloudEvents 1.0 信封，以及承载它的 `untrusted` `TriggerEvent`。其 `webhook`、`channel`、`connector`、`feed`、`page` 方法是来源适配器调用的入口；`parse(raw, binding)` 校验收到的信封。信封含 `source`（`orsus:<kind>/<instance>`）、`type`、`subject`、`time`（UTC RFC 3339）、`data`、`trust` 标签和两个扩展：`dedupkey`（`[type, source, id]` 的 JSON）与 `clusterkey`（规范化 `subject` 的哈希，会去掉 URL 片段、跟踪参数并统一参数顺序，用于跨来源聚合同一对象的事件）。触发事件的 `dedupeKey` 即 `dedupkey`，载荷是序列化后的信封。`trust` 标签由来源种类决定，收到的信封中的声明只能降低它；声明的 `dedupkey` 与 `clusterkey` 会被重新计算。信封格式错误、扩展名不是小写字母数字、含 `data_base64`、`data` 不是 JSON、来源不是绑定的实例，或 `data` 超过 `maxDataBytes`，都会抛出带稳定 `code` 的 `CloudEventError`；其消息只写属性名，不含生产方的值。

## 准入管线

`DutyDeliveryOptions` 接受 `{ deferredRedelivery: 'caller' }`：延期不登记 Duty 定时器，由调用方负责重试和重启恢复。省略选项时，Duty 在静默时段结束后重投。

`deliver(event)` 按顺序运行各阶段，并在第一次丢弃或推迟时停止。它按阶段名（`normalize`、`route`、`rule-filter`、`triage`、`admission`、`execute`）收集 `StageRecord` 结果（`pass`、`skip`、`drop`、`defer` 或 `coalesce`），并将其与决定一同写入账本。

1. **normalize。** 缺少 id、kind、origin source、有效 trust 级别、字符串 `dedupeKey`、有效 `occurredAt` 日期或数组 payload 的事件，以 `invalid-event` 丢弃。
2. **route。** `targets` 非空时只考虑这些常驻 agent；否则考虑所有未归档的常驻 agent。当 duty 的某个触发规格的 `kind` 等于事件 kind，且规格 `config` 中的每个 `source`、`ref` 与 `topicHint` 键分别等于事件的 origin source、origin ref 与 topic hint 时，该 duty 成为候选。`config` 的其他键被忽略。没有候选则以 `no-route` 丢弃事件。管线只评估第一个候选；其余候选没有阶段记录，也没有账本条目。 `targetDutyId` 要求 `targets` 显式指定且仅指定一个常驻成员，并把准入限制在该职责。职责缺失或不匹配时返回 `no-route`，不会回退到其他职责。
3. **rule-filter。** 对（常驻 agent，duty）这一对依次检查：同一 `dedupeKey` 在 duty 的 `cooldownMs` 内已被准入，以 `duplicate` 丢弃；任何准入发生在 `cooldownMs` 内，以 `cooldown` 丢弃；时刻落在章程静默时段窗口内，则推迟；`maxActivationsPerDay` 与已配置的 `globalDailyActivationCap` 以 `daily-cap` 丢弃。上限为 0 表示关闭该检查。日期按 UTC 日期计算。
4. **triage。** 没有通过 `setTriageHandler` 注册处理器时，该阶段为 `skip`。否则处理器收到一个 `TriageCandidate`，服务读取返回的第一个 `TriageDecision`。`act: false`，或处理器抛出异常，以 `triage-noop` 丢弃。返回的 `topicKey` 取代 duty 模板生成的键。`heartbeat` 事件从不交给处理器：其生产方已在代码中决定议程，因此该阶段为 `skip`，详情为 `The producer built the agenda in code`。
5. **admission。** 依次检查：`'all'` 或该常驻 agent 存在已存储的暂停记录，以 `paused` 丢弃；章程 `budget.dailyTokenLimit` 已用尽，以 `token-cap` 丢弃；打开的工作线程数已达 `maxConcurrentThreads`，以 `concurrency-limit` 丢弃。Token 用量来自[已记录的轮次用量](../../packages/experimental/duty/README.zh.md#usage-recording)。
6. **execute。** 主题键是 triage 返回的键，或把 `{dutyId}`、`{kind}`、`{topicHint}` 与 `{dedupeKey}` 代入后的 duty `topicKey.template`。已注册的 `beforeDelivery` 钩子在准入检查之后、`openThread` 之前运行，同一常驻成员和职责一次只投递一个触发。钩子返回后，服务再次检查暂停、token 预算、并发、安静时段、去重、冷却、激活上限，以及常驻成员和职责是否仍在。仅章程修订号变化不会丢弃该触发。钩子可以设置 `trigger.experiment`，入队消息的来源会保留这份身份。复查失败时丢弃或推迟该事件，写入该决定，且不打开线程。线程打开并召回记忆之后、`followup` 之前，服务会再运行一次相同检查；未通过的触发会被丢弃或推迟，写入账本，且不入队。钩子拒绝时以 `admission-hook` 丢弃该事件，写入这次丢弃，且不打开线程。`openThread` 打开或恢复线程。当该 Agent 空闲且 `ctx.memory` 可用时，服务按 payload 中各文本块拼接后的文本召回最多 `memoryRecallLimit` 条事实，并把它们作为一条以 `[resident:memory]` 开头的用户消息注入。召回失败会被忽略，也不会被记录。服务通过 `followup` 将[带有固定格式的触发消息](../../packages/experimental/duty/README.zh.md#trigger-framing)排入队列。Agent 正在运行时得到 `coalesced`，空闲时得到 `activated`。两者都会记录去重时间与第 3 阶段读取的激活计数。`heartbeat` 事件同样跳过记忆召回，因为它的 payload 自带上下文。

<a id="trigger-message"></a>

Duty 准入从决策输入取得 `eventId` 和已准入的 `dutyId`，从事件 origin 复制生产方 `source` 和可选的 `ref`，并记录准入按来源种类和核验身份指定的 `trust`：`webhook`、`feed`、`channel`、`connector`、`page` 内容以及没有规则的种类为 `untrusted`；由 harness 构建的 `heartbeat`、`schedule`、`space-event` 以及 `automation` 事件最高为 `internal`；`owner` 条目仅在准入核实品牌化的 `principal` 当前具有有效所有者身份时沿用生产方的级别（否则为 `untrusted`）；`chat` 条目对已核验的有效所有者 `principal` 沿用生产方的级别，对无人类 `principal` 且已核验的未归档同伴 `authorResident` 最高为 `internal`，其余情况（包括非所有者人类）均为 `untrusted`。生产方的声明只能降低级别，不能提高。历史消息可以缺少这些字段，仍可显示为用户消息。早期生产方复制整个 origin，其中可以包含任意字段。进行信任判断的消费方必须核实元数据来自当前的 Duty 准入逻辑，并将无法核实的消息视为不可信。

默认情况下，推迟的决定会设置内存定时器，在静默时段结束时再次调用 `deliver`。`deliver(event, { deferredRedelivery: 'caller' })` 将重试交给调用方；定时适配器使用此选项。定时器、去重时间与激活计数只存在于内存中，重启后清空。

## 决定

`AdmissionDecision` 是以 `decision` 为判别字段的联合类型：

| `decision` | `eventId` 之外的字段 | 含义 |
|---|---|---|
| `activated` | `residentId`、`dutyId`、`topicKey`、`sessionId` | 触发消息送入了空闲线程。 |
| `coalesced` | 与 `activated` 相同 | 触发消息送入了已在运行的线程。 |
| `deferred` | `residentId`、`dutyId`、`until`、`reason: 'quiet-hours'` | 在 `until` 重新投递。 |
| `dropped` | `reason: DropReason`，可选 `residentId`、`dutyId`、`message` | 没有触及任何线程。 |

`DropReason` 为 `invalid-event`、`no-route`、`duplicate`、`cooldown`、`daily-cap`、`token-cap`、`concurrency-limit`、`paused`、`triage-noop` 或 `admission-hook`。

人发的私信不进入这些阶段。`deliverDirectMessage` 通过不需要已存职责的[私信路由](../../packages/experimental/duty/README.zh.md#direct-message-route)准入它；其账本决定带 `route: 'direct-message'` 且没有 `dutyId`，只有当范围设置 `directMessages` 时 `ledger` 才返回它们。

## 账本

`duty_ledger` 领域（版本 3）有以记录 id 为键的 `ledger` 表和以目标为键的 `paused_targets` 表。返回准入决定的调用会追加一条 `DutyLedgerRecord`，其中包含事件 id、已路由时的常驻 agent 与 duty、`occurredAt`、各阶段结果、计时信息和决定。如果打开工作线程或将消息排入队列时抛出异常，`deliver` 会在写入记录前拒绝。消息排入队列后，存储故障也可能导致调用拒绝。`triageRef` 在可用时链接已记录的分流响应。可选字段 `usage` 和 `cost` 保存[已记录的轮次用量](../../packages/experimental/duty/README.zh.md#usage-recording)。写入记录时也会按 `createdAt` 清理早于 `ledgerRetentionDays` 的条目。

`ledger(resident, range)` 按从新到旧返回该常驻 agent 的记录，范围由可选的 `since`、`until` 与 `limit`（默认 100）限定。没有常驻 agent 的记录（例如 `invalid-event` 或 `no-route` 丢弃）不会被任何常驻 agent 查询返回。

## 暂停与恢复

`pause(target, reason, actor)` 在目标键下存储一条 `StoredPauseRecord`，`resume(target, actor)` 删除它。`PauseTarget` 为 `'all'`、`ResidentId`、`{ kind: 'resident', id }` 或 `{ kind: 'circle', id }`。当 `'all'` 或该常驻 agent 存在记录时，`isPaused(resident)` 为真。circle 记录会被存储，但从不被查询。`actor` 是 `MemberRef`，由[常驻 agent](resident.zh.md) 类型定义；`pause` 存储它，`resume` 忽略它。

## 失败

`DutyError` 带有 `code`，以及它所涉及的可选 `resident`、`duty` 与 `event`。code 为 `DUTY_INVALID_EVENT`、`DUTY_NOT_FOUND`、`DUTY_RESIDENT_NOT_FOUND`、`DUTY_STORE_INVALID` 与 `DUTY_SOURCE_EXISTS`；目前服务只抛出 `DUTY_SOURCE_EXISTS`。

## 打扰分与简报

打扰检查位于 [duty 包](../../packages/experimental/duty/README.zh.md)的 `interruption-*` 模块中，处在常驻智能体与[人类收件箱](approval.zh.md)之间。它作为库导出，由 Host 构造并把 `post` 回调绑定到收件箱。对每个非豁免条目的每个收件人，它计算 `value * urgency * confidence - cost`：三个因子由常驻智能体在 `[0, 1]` 内声明，成本为人类工作时间之外的 `offHoursCost`，加上当地当天已发给该人的每条 `sentCost`。分数不低于该人阈值时立即投递，否则存入 `duty_interruption` 域的 `digest_buffer` 表。

只有来自人类的条目和 `approval` 是立即例外，且不需要信号。常驻智能体标成 `brief` 的条目不是例外：它必须提供这三个因子，仅简报窗口内也不例外。创建不足 `digestOnlyDays` 天的常驻智能体不立即发送其他条目，因此新身份自己的条目默认在前两周进入简报缓冲。每个人有一个存储的阈值，初始为 `baseThreshold`。`recordFeedback` 存储 `useful`、`not-useful` 或 `too-frequent`。`recordRating` 把 message-feedback 的 `positive` 或 `negative` 评分存成某条收件箱条目的 `useful` 或 `not-useful`；消息 id 不是收件箱条目 id。距该人上次学习满 `feedbackIntervalDays` 后，下一次提交、`learn` 调用或简报运行按反馈比例把阈值最多移动 `thresholdStep`，限定在 `thresholdMin` 与 `thresholdMax` 之间，并删除已用反馈。重叠的学习步骤只生效一次。时区、简报时间、工作时间和成本的按人覆盖来自设置源；没有设置源时使用配置的默认值。

简报例程是内置的简报 duty：Host 为每个人启动一份日程，并在该人的 `digestTime` 通过自己的回调投递一条 `brief`，不经过这道检查，按分数列出缓冲条目。随后它只清除该人被列出的条目并记录日期。它先投递再清除，两者之间失败只会重复简报，不会丢失条目。失败时缓冲区保持原样，次日简报会带上它。当天没有缓冲条目则不投递，但仍记录这一天。再次启动会先取消上一轮定时器，再安排新的日程。配置字段与默认值见[包参考](../../packages/experimental/duty/README.zh.md#interruption-score-and-briefs)。目前没有生成消息的工具提供这三个因子。

## 配置

| 字段 | 默认值 | 含义 |
|---|---|---|
| `triageModel` | 必填 | 低成本模型路由；加载时校验。没有阶段读取它。 |
| `heartbeatMinutes` | `30` | 已校验；没有阶段读取它。 |
| `heartbeatJitterMinutes` | `5` | 已校验；没有阶段读取它。 |
| `globalDailyActivationCap` | `400` | 每个 UTC 日所有 duty 的准入总数。 |
| `digestOnlyDays` | `14` | 创建后除审批外不立即发送任何条目的天数。Host 经 `interruptionConfigForDuty` 传入；没有准入阶段读取它。 |
| `maxConcurrentThreads` | `2` | 每个常驻 agent 打开的工作线程数。 |
| `ledgerRetentionDays` | `90` | 账本保留天数。 |
| `memoryRecallLimit` | `10` | 冷激活时召回的事实数。 |

## 已知限制与延期工作

- **日程触发丢失。** Session 刷盘成功后，确认可能在 agent 循环从内存收件箱追加排队触发之前推进。此窗口内崩溃可能丢失触发；这一已接受的至多一次限制与 Session 提醒相同。刷盘确认的是当前 Session 状态，而非触发已持久投递。

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.zh.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxconnectors--connectorservice"></a>

### `ctx.connectors` — `ConnectorService`

The `ctx.connectors` service.

```ts cordis-catalog
/**
 * Register an account. The service starts it and reports a start failure through the logger.
 * @param account - the account.
 * @returns disposer that unregisters and disposes the account.
 * @throws ConnectorError `CONNECTOR_DUPLICATE_ACCOUNT` when the instance exists, `CONNECTOR_CLOSED` after disposal.
 */
register(account: ConnectorAccount): () => void

/**
 * Look up an account.
 * @param instance - instance name.
 * @returns the account, or `undefined`.
 */
get(instance: string): ConnectorAccount | undefined

/**
 * List registered accounts.
 * @returns their instance names and kinds in registration order.
 */
list(): readonly ConnectorAccountStatus[]

/**
 * Wait for every start attempt of registered accounts to settle. A failed attempt is reported and retried by the account.
 * @returns resolution once no registered account is starting.
 */
settled(): Promise<void>

/**
 * Route one push to its account, as the push listener does.
 * @param instance - route segment of the URL.
 * @param request - the push.
 * @returns the account's answer, 404 for an unknown instance.
 */
handlePush(instance: string, request: PushRequest): Promise<PushResponse>
```

Source: [`packages/experimental/connectors/src/types.ts`](../../packages/experimental/connectors/src/types.ts)

<a id="ctxduties--dutyservice"></a>

### `ctx.duties` — `DutyService`

Public service interface provided at `ctx.duties`.

```ts cordis-catalog
/**
 * Register a trigger source as an effect.
 * @param source - source instance to start and observe.
 * @returns unregister disposer that stops the source.
 */
registerSource(source: TriggerSource): () => void

/**
 * Submit an event to the admission pipeline.
 * @param event - incoming trigger event.
 * @param options - caller-owned deferred retries; omit for Duty-owned timers.
 * @returns final admission decision.
 */
deliver(event: TriggerEvent, options?: DutyDeliveryOptions): Promise<AdmissionDecision>

/**
 * Admit and queue a person's direct message to one resident through the built-in route. It runs the
 * duty pipeline's resident, workforce, pause, freeze, work-thread, concurrency and token checks and
 * writes the ledger. It skips triage, duty cooldowns and `beforeDelivery` hooks, which need a duty.
 * Quiet hours defer without a retry. A per-resident daily limit and the deployment daily activation
 * cap apply. The Session's autonomy limits apply to the turn like any other unverified input.
 * @param message - the message and the exact user message to queue.
 * @returns the decision the sender is told.
 */
deliverDirectMessage(message: DirectMessage): Promise<DirectMessageDecision>

/**
 * Read duty ledger records for a resident within a date range.
 * @param resident - resident whose ledger to query.
 * @param range - optional time bounds and result limit.
 * @returns matching ledger records, ordered newest first.
 */
ledger(resident: ResidentId, range?: DutyLedgerRange): Promise<readonly DutyLedgerRecord[]>

/**
 * Read the turn usage recorded on a resident's ledger rows, direct-message rows included, by the time the
 * usage was reported rather than the time of the triggering event.
 * @param resident - resident whose usage to read.
 * @param since - earliest usage time to return.
 * @returns matching turn usage in no particular order.
 */
usageSince(resident: ResidentId, since: Date): Promise<readonly DutyTurnUsage[]>

/**
 * How many automation runs a resident took today (UTC) and the most it takes in a day. `own` marks the limit of
 * the resident's own automation duty. A provider without a daily limit omits the method or returns nothing.
 * @param resident - resident to read.
 * @returns the count and the limit.
 */
automationUseToday?(resident: ResidentId): { readonly used: number; readonly limit: number; readonly own?: true } | undefined

/**
 * Read the work topics of a resident's admissions that reserved an activation and have not yet queued their trigger.
 * @param resident - resident to read.
 * @returns the topic keys, one per in-flight admission, in no particular order.
 */
pendingTopics(resident: ResidentId): readonly TopicKey[]

/**
 * Pause admissions for a target.
 * @param target - resident, circle, or 'all'.
 * @param reason - human-readable pause reason.
 * @param actor - member who commanded the pause.
 */
pause(target: PauseTarget, reason: string, actor: MemberRef): Promise<void>

/**
 * Resume admissions for a paused target.
 * @param target - resident, circle, or 'all'.
 * @param actor - member who commanded the resume.
 */
resume(target: PauseTarget, actor: MemberRef): Promise<void>

/**
 * Check whether admissions are paused for a resident.
 * @param target - resident to check.
 * @returns true if paused individually or via 'all'.
 */
isPaused(target: ResidentId): boolean

/**
 * Configure an optional triage handler (expanded in P2-B2).
 * @param handler - custom triage evaluation function, or undefined for default pass-through.
 */
setTriageHandler(handler?: TriageHandler): void

/**
 * Register a check that can refuse delivery before routing, and refuse one resident before the rule filter.
 * This is not a per-delivery hook. The first denial wins. No registration leaves delivery unchanged.
 * @param check - the check. An empty denial string is still a denial.
 * @returns a disposer that removes this registration.
 * @throws DutyError with `DUTY_CLOSED` when the service has disposed.
 */
registerLifecycleAdmission(check: DutyLifecycleAdmission): () => void

/**
 * Register a hook that runs after admission checks pass and before the trigger is delivered.
 * Hooks for one resident and duty finish one delivery before the next hook starts.
 * After the hooks return, pause, token budget, concurrency, quiet hours, dedupe, cooldown,
 * activation caps, and the presence of the resident and duty are checked again.
 * A charter revision change by itself does not drop the trigger.
 * The same checks run once more after the thread is open and memory is recalled, immediately before the trigger is queued.
 * A trigger that fails that last check is dropped or deferred and is not queued.
 * A hook may set `trigger.experiment`; the queued message source keeps that identity.
 * A rejection drops the event with `admission-hook` and does not open a thread.
 * A failed recheck drops or defers the event and does not open a thread.
 * @param hook - called with the admitted trigger. Resolve before the trigger may be delivered.
 * @returns a disposer that removes the hook.
 */
beforeDelivery(hook: DutyAdmissionHook): () => void

/**
 * Register the canonical Social Attention Interrupt Gate (`ctx.intervention`) so duty components delegate to one gate.
 * @param gate - canonical gate delegate.
 * @returns idempotent disposer detaching the gate if it is still current.
 */
setInterruptGate(gate: SocialAttentionGateDelegate): () => void

/**
 * Read the currently registered canonical Social Attention Interrupt Gate, if any.
 * @returns canonical gate delegate or `undefined`.
 */
interruptGate(): SocialAttentionGateDelegate | undefined

/**
 * Subscribe to interactive human activity admitted through direct messages or `chat`/`owner` triggers so background
 * proactive tasks can pause cleanly without cross-talk.
 * @param listener - invoked with interactive activity details.
 * @returns idempotent disposer.
 */
onUserActivity(listener: (activity: DutyUserActivity) => void): () => void
```

Types: [MemberRef](resident.zh.md) · [ResidentId](resident.zh.md) · [TopicKey](resident.zh.md)

Source: [`packages/experimental/duty/src/types.ts`](../../packages/experimental/duty/src/types.ts)

<a id="ctximapcaldavtransports--imapcaldavtransports"></a>

### `ctx.imapCaldavTransports` — `ImapCaldavTransports`

The `ctx.imapCaldavTransports` service: opens connections for the account. A provider package implements it.

```ts cordis-catalog
/**
 * Open an IMAP connection.
 * @param endpoint - server and login.
 * @param signal - cancels the connection attempt.
 * @returns the connection.
 */
imap(endpoint: ServerEndpoint, signal: AbortSignal): Promise<ImapTransport>

/**
 * Open an SMTP submission connection.
 * @param endpoint - server and login.
 * @param signal - cancels the connection attempt.
 * @returns the connection.
 */
smtp(endpoint: ServerEndpoint, signal: AbortSignal): Promise<SmtpTransport>

/**
 * Open a CalDAV client for one calendar collection.
 * @param endpoint - collection URL and login.
 * @param signal - cancels the connection attempt.
 * @returns the client.
 */
caldav(endpoint: ServerEndpoint, signal: AbortSignal): Promise<CalDavTransport>
```

Source: [`packages/experimental/connectors/src/imap-caldav.ts`](../../packages/experimental/connectors/src/imap-caldav.ts)
<!-- END GENERATED cordis-surface -->
