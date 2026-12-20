# 干预策略

[English](intervention.md) | 中文

干预子系统（`ctx.intervention`，由 [`@moonweaveai/orsus-experimental-intervention`](../../packages/experimental/intervention/README.zh.md) 提供）决定常驻智能体未经请求发出的消息如何处理。常驻智能体通过 `notify` 工具声明消息的价值、紧急度和把握程度，策略据此把消息立即送入该用户的收件箱、留待下一次摘要，或丢弃。每个用户有每日预算，阈值按常驻智能体与[心跳](heartbeat.zh.md)议程类别，从用户的评价中学习。其决策记录在[积极心跳 Agent Note](../../.agents/notes/proposed/feature/2026-12-03-positive-heartbeat-and-daily-life.zh.md)中。

<a id="decision"></a>

## 决策

对一条消息，策略计算 `score = value * urgency * confidence - cost`，其中 `value`、`urgency`、`confidence` 取值于 `[0, 1]`。当 `score` 高于该常驻智能体与议程类别的阈值，且该用户在当前本地日收到的即时消息少于 `dailyInterruptions` 条时，消息立即送达。否则策略依次检查：

| 条件 | 结果 | 原因 |
|---|---|---|
| `value * urgency * confidence` 低于 `digestMinSignal` | 丢弃 | `low-signal` |
| 截止时间不晚于下一次摘要时间 | 丢弃 | `deadline-before-digest` |
| 其他情况 | 留待下一次摘要 | `below-threshold` 或 `budget-exhausted` |

送达的消息原因为 `positive-score`。分数等于阈值时不送达。

<a id="cost"></a>

## 成本

成本是五项之和，每一项都在决策消息时读取：

| 项 | 值 |
|---|---|
| 静默时段 | 本地时间处于静默窗口时为 `quietCost`；窗口来自 `quietHours`，单个用户可由上下文来源替换 |
| 专注时段 | 上下文来源报告覆盖该时刻的专注时段（日历时段）时为 `focusCost` |
| 已用打扰次数 | `sentCost` 乘以该用户今天已收到的即时消息数 |
| 边界 | 上下文来源为该消息报告的边界成本之和，例如来自用户模型 |
| 接受度 | `rejectCost` 乘以 1 减去该常驻智能体与类别的校准接受概率 |

接受概率为 `(accepts + prior * weight) / (accepts + rejections + weight)`。忽略（dismiss）和 `not-useful` 评价计为拒绝，延后（snooze）计为半次拒绝，`acceptancePrior` 与 `acceptancePriorWeight` 设定初始信念。

<a id="context-sources"></a>

## 上下文来源

`registerContext` 添加一个 `HumanContextSource`，它有四个可选方法：`quietHours`、`focusBlock`、`presence` 和 `boundaries`。前三项取最后注册且有答案的来源的答案。各来源的边界相加。来源抛出异常会使调用以 `INTERVENTION_CONTEXT_FAILED` 失败且不保存任何内容，因此损坏的日历不会悄悄降低成本。用户模型服务尚未构建；构建后它的边界将通过此方法进入策略。

<a id="feedback"></a>

## 反馈与阈值

用户对已送达的消息评价为 `accept`、`dismiss`、`snooze` 或 `not-useful`。一次评价把该常驻智能体与类别的阈值移动 `thresholdStep` 乘以一个权重：`accept` 降低一步，`dismiss` 与 `snooze` 升高半步，`not-useful` 升高一步。结果保持在 `[thresholdMin, thresholdMax]` 内。延后还会把消息放回下一次摘要。一条通知只能评价一次；已丢弃或仍在等待摘要的消息用户尚未看到，不能评价。

<a id="routing"></a>

## 路由

即时消息作为常驻智能体发出的 `alert` 条目进入用户收件箱，证据列在正文中，截止时间作为过期时间。收件箱即所有者当前所在的界面。当受众是常驻智能体的所有者、`channelThreads` 不为空、紧急度达到 `channelMinUrgency` 且在线状态不是 `active` 时，消息还会发送到每个已配置的渠道会话。静默时段内紧急度须达到 `quietOverrideUrgency`。渠道失败会记入日志，不会撤销收件箱投递。

<a id="digest"></a>

## 摘要

在 `digestTimes` 的每个本地时间，策略为每个用户与常驻智能体发布一条 `brief` 条目，按分数从高到低列出留存的消息，最多 `digestMaxEntries` 条，其余等待下一次摘要。截止时间已过的留存消息改为丢弃。若收件箱拒绝某条简报，其消息继续留存，下一次摘要重试。已存通知在决策或摘要后 `retentionDays` 天删除，仍在等待的除外。

<a id="storage"></a>

## 存储域

存储域 `intervention_feedback`（版本 1）包含两张表。

| 表 | 键 | 记录 |
|---|---|---|
| `thresholds` | `<resident>:<class>` | `ThresholdRecord`：阈值、各类评价计数与 `updatedAt`。 |
| `notifications` | `NotificationId` | `NotificationRecord`：消息、信号、分数、阈值、结果、原因、路由、即时送达的本地日期与评价。 |

<a id="tool"></a>

## notify 工具

`notify({ title, body, value, urgency, confidence, evidence?, deadline?, audience })` 代表调用的常驻智能体调用该服务。`audience` 为 `owner`（章程 `escalation` 列表中的第一位真人），或另一位成员的主体 id。自主性门控把发给所有者的调用归为 `message-human`，发给其他成员的调用归为 `external-send`。结果列出结果、原因、分数、阈值、路由，以及留存消息的摘要时间。

<a id="errors"></a>

## 错误

`InterventionError`（`HarnessError` 的子类）有这些错误码：`INTERVENTION_INVALID_CONFIG`、`INTERVENTION_INVALID_SIGNAL`、`INTERVENTION_NO_OWNER`、`INTERVENTION_UNKNOWN_NOTIFICATION`、`INTERVENTION_FEEDBACK_RECORDED`、`INTERVENTION_NOT_SHOWN`、`INTERVENTION_CONTEXT_FAILED` 与 `INTERVENTION_DELIVERY_FAILED`。

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.zh.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxintervention--interventionservice"></a>

### `ctx.intervention` — `InterventionService`

Public service interface provided at `ctx.intervention` — the single canonical Social Attention Interrupt Gate.

```ts cordis-catalog
/**
 * Evaluate the canonical Social Attention Interrupt Gate without mutating storage or posting to the inbox.
 * @param request - candidate message signal, human, resident, and optional text/deadline.
 * @returns deliver, digest, or drop decision with score and threshold.
 */
evaluateGate(request: GateEvaluateRequest): GateEvaluateVerdict

/**
 * Decide a message and deliver it now, queue it for the next digest, or drop it. Calls run one after another, so
 * the daily budget cannot be spent twice.
 * @param request - the message and its signal.
 * @returns the decision and where an immediate message went.
 * @throws InterventionError `INTERVENTION_INVALID_SIGNAL` when the text, a signal field, the evidence, or the deadline is out of range.
 * @throws InterventionError `INTERVENTION_CONTEXT_FAILED` when a registered context source throws.
 * @throws InterventionError `INTERVENTION_DELIVERY_FAILED` when the inbox refuses an immediate message; nothing is stored then.
 */
notify(request: NotifyRequest): Promise<NotifyResult>

/**
 * Record a human's rating of a notification and move the threshold of its resident and class by one bounded step.
 * `snooze` also returns an undelivered-again copy to the next digest.
 * @param notification - id from {@link NotifyResult}.
 * @param verdict - the rating.
 * @returns the updated threshold record.
 * @throws InterventionError `INTERVENTION_UNKNOWN_NOTIFICATION` when the id is not stored.
 * @throws InterventionError `INTERVENTION_FEEDBACK_RECORDED` when the notification already has a rating.
 */
feedback(notification: NotificationId, verdict: FeedbackVerdict): Promise<ThresholdRecord>

/**
 * Post the digest of every human with pending messages now, as at a digest time.
 * @returns the number of messages that left in a digest.
 */
runDigest(): Promise<number>

/**
 * Immediately promote a held digest notification into an alert in the human's inbox.
 * @param id - held notification id.
 * @returns the updated delivered notification record.
 * @throws InterventionError `INTERVENTION_UNKNOWN_NOTIFICATION` when absent.
 */
promoteDigest(id: NotificationId): Promise<NotificationRecord>

/**
 * Dismiss a held digest notification so it will not be included in future digests.
 * @param id - held notification id.
 * @returns the updated dismissed notification record.
 * @throws InterventionError `INTERVENTION_UNKNOWN_NOTIFICATION` when absent.
 */
dismissDigest(id: NotificationId): Promise<NotificationRecord>

/**
 * Add a source of quiet hours, focus blocks, presence, or boundaries.
 * @param source - the source.
 * @returns a disposer that removes it.
 */
registerContext(source: HumanContextSource): () => void

/**
 * Add a resolver that names the class of a resident's notifications, for example the agenda class of the running tick.
 * @param resolver - the resolver.
 * @returns a disposer that removes it.
 */
registerClassResolver(resolver: ClassResolver): () => void

/**
 * Name the class of a resident's next notification.
 * @param resident - sending resident.
 * @returns the class from the latest resolver that has one, otherwise `other`.
 */
classOf(resident: ResidentId): InterventionClass

/**
 * Read a delivery threshold.
 * @param resident - resident to read.
 * @param agendaClass - class to read.
 * @returns the stored record, or the initial one a first rating would change.
 */
threshold(resident: ResidentId, agendaClass: InterventionClass): ThresholdRecord

/**
 * Read stored notifications.
 * @param range - optional filters and limit.
 * @returns records newest first.
 */
notifications(range?: NotificationRange): readonly NotificationRecord[]

/**
 * Read one stored notification.
 * @param id - notification id.
 * @returns the record, or `undefined` when none is stored.
 */
notification(id: NotificationId): NotificationRecord | undefined

/**
 * Push a background observation into the bounded Inner Thoughts priority reservoir.
 * @param input - thought metadata, salience, urgency, decay half-life, and suppression reason.
 * @returns stored thought with live decayed score.
 */
pushThought(input: ThoughtInput): ThoughtRecord

/**
 * List thoughts from the Inner Thoughts reservoir ordered by live decayed priority.
 * @param query - optional filter and limit.
 * @returns matching thoughts.
 */
listThoughts(query?: ThoughtQuery): readonly ThoughtRecord[]

/**
 * Consume top eligible thoughts when the human is ready (respecting presence, active hours, and busy probes unless bypassed).
 * @param options - filter, threshold, and batch size.
 * @returns consumed thoughts ready for synthesis or delivery.
 */
consumeEligibleThoughts(options?: ConsumeThoughtsOptions & { readonly ignorePresence?: boolean | undefined }): readonly ThoughtRecord[]

/**
 * Prune expired or decayed thoughts from the reservoir.
 * @param nowMs - optional instant; defaults to current clock time.
 * @returns count of pruned thoughts.
 */
pruneExpiredThoughts(nowMs?: number): number

/**
 * Dismiss a reservoir thought.
 * @param id - thought id.
 * @returns `true` if dismissed.
 */
dismissThought(id: ThoughtId): boolean

/**
 * Promote a reservoir thought into a live notification for `human`.
 * @param id - thought id.
 * @param human - recipient principal id.
 * @returns notification delivery result.
 */
promoteThought(id: ThoughtId, human: PrincipalId): Promise<NotifyResult>

/**
 * Push real OS/browser idle, visibility, focus, or typing telemetry.
 * @param telemetry - presence sample.
 * @returns resolved presence snapshot.
 */
reportPresence(telemetry: PresenceTelemetry): PresenceSnapshot

/**
 * Read the resolved live presence snapshot for `human`.
 * @param human - principal id.
 * @returns presence snapshot.
 */
getPresence(human: PrincipalId): PresenceSnapshot

/**
 * Test whether `human` is currently idle and not typing.
 * @param human - principal id.
 * @param minIdleSeconds - optional override for idle duration threshold.
 * @returns `true` when idle.
 */
isUserIdle(human: PrincipalId, minIdleSeconds?: number): boolean

/**
 * Test whether `at` lies within active hours for `human`.
 * @param human - principal id.
 * @param at - optional epoch milliseconds; defaults to now.
 * @param policy - optional explicit active-hours override.
 * @returns `true` when inside active hours or unrestricted.
 */
isWithinActiveHours(human: PrincipalId, at?: number, policy?: ActiveHoursPolicy): boolean

/**
 * Test whether `human`'s environment is busy (environment takeover, active interactive chat turn, or active typing).
 * @param human - principal id.
 * @param options - optional session id to exclude from the interactive-turn probe.
 * @returns busy state and probe reasons.
 */
isEnvironmentBusy( human: PrincipalId, options?: { readonly excludeSessionId?: SessionId | undefined }, ): { readonly busy: boolean; readonly reasons: readonly string[] }

/**
 * Register a pull-based {@link PresenceProvider}.
 * @param provider - provider implementation.
 * @returns idempotent disposer.
 */
registerPresenceProvider(provider: PresenceProvider): () => void

/**
 * Register an {@link EnvironmentBusyProbe}.
 * @param probe - probe implementation.
 * @returns idempotent disposer.
 */
registerBusyProbe(probe: EnvironmentBusyProbe): () => void

/**
 * Configure or clear a per-human {@link ActiveHoursPolicy}.
 * @param human - principal id.
 * @param policy - validated policy, or `undefined` to revert to defaults.
 */
setActiveHours(human: PrincipalId, policy: ActiveHoursPolicy | undefined): void

/**
 * Read the effective {@link ActiveHoursPolicy} for `human`.
 * @param human - principal id.
 * @returns active-hours policy, or `undefined` when unrestricted.
 */
getActiveHours(human: PrincipalId): ActiveHoursPolicy | undefined

/**
 * Evaluate whether a proactive interruption is permitted right now for `human`.
 * @param human - principal id.
 * @param options - optional urgency, instant, and calling session id excluded from the interactive-turn probe.
 * @returns combined readiness verdict.
 */
canInterruptNow( human: PrincipalId, options?: { readonly urgency?: number | undefined readonly at?: number | undefined readonly excludeSessionId?: SessionId | undefined }, ): InterruptReadiness

/**
 * Subscribe to changes across notifications, digests, thought reservoir, and presence.
 * @param listener - callback invoked on change.
 * @returns idempotent disposer.
 */
onChange(listener: () => void): () => void
```

Types: [ClassResolver](intervention.zh.md#feedback) · [FeedbackVerdict](intervention.zh.md#feedback) · [HumanContextSource](intervention.zh.md#context-sources) · [InterventionClass](intervention.zh.md#feedback) · [NotificationId](intervention.zh.md#storage) · [NotificationRange](intervention.zh.md#storage) · [NotificationRecord](intervention.zh.md#storage) · [NotifyRequest](intervention.zh.md#decision) · [NotifyResult](intervention.zh.md#decision) · [PrincipalId](resident.zh.md) · [ResidentId](resident.zh.md) · [SessionId](core.zh.md) · [ThresholdRecord](intervention.zh.md#storage)

Source: [`packages/experimental/intervention/src/types.ts`](../../packages/experimental/intervention/src/types.ts)
<!-- END GENERATED cordis-surface -->
