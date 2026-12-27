# 常驻智能体心跳

[English](heartbeat.md) | 中文

心跳子系统（`ctx.heartbeat`，由 [`@moonweaveai/orsus-experimental-heartbeat`](../../packages/experimental/heartbeat/README.zh.md) 提供）运行常驻智能体的例行 tick。它建立在 [duty](duty.zh.md) 的心跳源与准入之上。tick 带轻量上下文，没有事需要人处理时静默结束，智能体忙碌时等待，并且只花费该智能体预算的每日份额。其决策记录在[积极心跳 Agent Note](../../.agents/notes/proposed/feature/2026-12-03-positive-heartbeat-and-daily-life.zh.md)中。

<a id="charter-section"></a>

## 章程小节

[常驻智能体章程](resident.zh.md)的 `heartbeat` 小节开启 tick。所有字段均可省略，省略的字段由插件 `Config` 补齐。

| 字段 | 含义 |
|---|---|
| `intervalMinutes`、`jitterMinutes` | tick 之间的分钟数，以及附加在每个间隔上的最大随机延迟；抖动必须小于间隔。 |
| `timeZone` | 时段与日界线所用的 IANA 时区。 |
| `activeHours` | 一个 `HH:MM` 的 `{ start, end }` 时段；tick 只在其中运行。起点晚于终点表示跨越午夜，起止相同会被拒绝。 |
| `quietHours` | 最多八个时段，tick 在其中等待时段结束。 |
| `checklist` | 最多 24 项、每项至多 280 个字符，每个 tick 都向常驻智能体展示。 |
| `idleBudgetShare` | 取值 `[0, 1]`，tick 可花费的章程每日成本与 token 上限的份额。 |

该小节是受保护的章程字段，因此修改它的修订需要所有者批准。常驻智能体只有在章程同时含一个带 `heartbeat` 触发器、话题键模板为 `{topicHint}` 的职责时才运行 tick；没有该职责时每次心跳记录 `misconfigured`，服务按每个章程修订记录一次警告。

<a id="agenda-classes"></a>

## 议程类别

tick 由代码侧提供者按五个类别、依下列顺序收集的条目构成，列表截断到 `maxAgendaItems`：

| 类别 | 内容 |
|---|---|
| `check` | 到期的承诺与收件箱条目。本包导出 `commitmentAgenda(ledger)`，由 Host 为到期承诺注册；其余由 Host 添加。 |
| `prepare` | 即将开始的事件及为其准备的材料。 |
| `maintain` | 常驻智能体负责的日常维护。 |
| `learn` | 常驻智能体应阅读的材料。 |
| `reflect` | 每日回顾。服务在 `reflectAfter` 之后添加它，直到当天本地有携带它的 tick 被派发。 |

议程为空时记录一次静默的 `nothing-to-report` tick，原因为 `empty-agenda`；不打开线程，也不运行模型。

<a id="skipping-ticks-while-busy"></a>

## 忙碌时跳过 tick

常驻智能体有其他话题的打开工作线程（`open-work-thread`）、其他话题的排队职责（`queued-duty`），或尚未结束的心跳轮次（`previous-tick-running`）时，心跳被延后并记录为 `deferred`，原因为 `busy:<名称>`。用 `registerBusyProbe` 添加的探针带上自己的名称，例如正在进行的接管。下一次心跳在常规间隔后重试。

<a id="idle-budget"></a>

## 闲置预算

闲置 tick 的每日额度取章程 `dailyCostLimitUsd` 乘以 `idleBudgetShare` 与插件 `dailyIdleCapUsd` 中较小者，以及章程 `dailyTokenLimit` 乘以 `idleBudgetShare`。花费是 duty 账本中事件 id 以 `heartbeat:` 开头的行自本地午夜起的用量。已花金额达到额度，或没有成本上限、token 上限与上限值约束该常驻智能体时，心跳被延后（`idle-budget-exhausted` 或 `no-idle-budget`）到下一个本地午夜。检查在每个 tick 之前运行，因此一个运行中的轮次可能越过额度。

## tick 结果

| 结果 | 含义 |
|---|---|
| `nothing-to-report` | 议程为空，或模型恰好回答 `nothing-to-report`。 |
| `reported` | 模型给出其他回答；回答留在心跳线程中。回顾还会作为 `untrusted` 记忆片段存储。 |
| `deferred` | tick 未运行。原因为 `outside-active-hours`、`quiet-hours`、某个忙碌原因、某个闲置预算原因，或 duty 准入延后时的 `resident-quiet-hours`。 |
| `dropped` | 准入拒绝了 tick、准入失败，或轮次未完成；原因说明具体缘由。 |
| `misconfigured` | 章程没有心跳职责。 |

tick 在其轮次结束前保持 `dispatched`。

<a id="tick-records-and-storage-domain"></a>

## tick 记录与存储域

`heartbeat_state` 存储域（版本 1）含两张表。

| 表 | 键 | 记录 |
|---|---|---|
| `ticks` | `HeartbeatTickId`（`<常驻智能体>:<心跳时间>`） | `HeartbeatTickRecord`：`residentId`、`at`、`state`、`reason`、按类别的 `agenda` 计数、线程的可选 `sessionId` 与 `resolvedAt`。早于 `retentionDays` 的行会被清理。 |
| `residents` | `ResidentId` | `HeartbeatResidentState`：`lastReflectDay`，即最近一次派发回顾条目的本地日期。 |

在线程中运行过的 tick 在其轮次结束后还会追加可忽略的会话事件 `heartbeat/tick`（`tick`、`at`、`outcome`、`reason`、`agenda`）。`foldHeartbeatTicks` 把这些事件列表转为对话视图，其中连续的静默 tick 折叠为一个 `silent-run` 条目。未到达线程的 tick 只出现在 `ticks` 表中。

## 错误

`HeartbeatError`（`HarnessError` 的子类）的错误码为 `HEARTBEAT_INVALID_SPEC`，在章程小节无法以插件默认值运行或插件 `Config` 无效时抛出，例如抖动不小于间隔或时区未知。加载时插件失败；对单个常驻智能体，服务记录一次警告，该智能体的心跳链在章程变更前终止。

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.zh.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxheartbeat--heartbeatservice"></a>

### `ctx.heartbeat` — `HeartbeatService`

Public service interface provided at `ctx.heartbeat`.

```ts cordis-catalog
/**
 * Register a custom lowercase kebab-case agenda class (for example `'audit'` or `'curate'`) after the built-in
 * priority classes.
 * @param agendaClass - validated non-empty lowercase kebab-case class name not already registered.
 * @returns an idempotent disposer that unregisters the class and its attached providers.
 * @throws HeartbeatError `HEARTBEAT_INVALID_SPEC` when the class name is malformed or already registered.
 */
registerAgendaClass(agendaClass: AgendaClass): () => void

/**
 * List all active agenda classes in priority order (the five built-ins followed by any registered custom classes).
 * @returns ordered agenda class identifiers.
 */
agendaClasses(): readonly AgendaClass[]

/**
 * Add a source of agenda items to one class. The service asks every provider of a class at each tick that is not deferred.
 * @param agendaClass - built-in or registered custom class the provider's items belong to.
 * @param provider - code-side collector; a failure is reported for that tick and skips it.
 * @returns a disposer that removes the provider.
 * @throws HeartbeatError `HEARTBEAT_INVALID_SPEC` when `agendaClass` is malformed or not registered.
 */
registerAgenda(agendaClass: AgendaClass, provider: AgendaProvider): () => void

/**
 * Add a check that defers ticks while it reports the resident busy. The service already checks open work threads and
 * queued duties; register the owner of a takeover or any other exclusive use here.
 * @param probe - the check.
 * @returns a disposer that removes the check.
 */
registerBusyProbe(probe: BusyProbe): () => void

/**
 * Read the heartbeat spec a resident's charter resolves to.
 * @param resident - resident to read.
 * @returns the spec, or `undefined` when the resident does not exist, is archived, or has no `heartbeat` section.
 * @throws HeartbeatError `HEARTBEAT_INVALID_SPEC` when the section cannot run with the plugin defaults.
 */
spec(resident: ResidentId): HeartbeatSpec | undefined

/**
 * Look once now, outside the regular interval. Duty admission still applies the daily limit and the pause.
 * @param resident - resident that looks.
 * @param options - `respectWindows` applies the working hours, as event-driven looks do.
 * @returns the thread that looks, or why nothing started.
 */
runNow( resident: ResidentId, options?: { readonly respectWindows?: boolean | undefined; readonly why?: LookReason | undefined }, ): Promise<RunNowResult>

/**
 * Read a resident's stored ticks.
 * @param resident - resident to read.
 * @param range - optional lower bound and limit.
 * @returns ticks newest first.
 */
ticks(resident: ResidentId, range?: HeartbeatTickRange): readonly HeartbeatTickRecord[]

/**
 * Read stored ticks across all residents and personal proactive cycles, newest first.
 * @param range - optional lower bound and limit.
 * @returns ticks newest first.
 */
allTicks(range?: HeartbeatTickRange): readonly HeartbeatTickRecord[]

/**
 * Read how much idle spend a resident has left today.
 * @param resident - resident to read.
 * @returns the status, or `undefined` when the resident has no heartbeat.
 * @throws HeartbeatError `HEARTBEAT_INVALID_SPEC` when the section cannot run with the plugin defaults.
 */
idleBudget(resident: ResidentId): Promise<IdleBudgetStatus | undefined>

/**
 * Enqueue a proactive event from a message, heartbeat, cron, hook, or webhook producer into the unified bus.
 * @param input - event fields.
 * @returns normalized event record.
 */
enqueueEvent(input: ProactiveEventInput): Promise<ProactiveEvent>

/**
 * Register and start a multi-source proactive event producer.
 * @param source - event source adapter.
 * @returns idempotent disposer stopping the producer.
 */
registerEventSource(source: ProactiveEventSource): () => void

/**
 * List recent events received by the unified proactive event bus, newest first.
 * @param query - optional source, resident, status, and limit filters.
 * @returns matching proactive events.
 */
listRecentEvents(query?: ProactiveEventQuery): readonly ProactiveEvent[]

/**
 * Inspect currently active ephemeral cycle scratchpads (never appended to the user's primary thread).
 * @returns active scratchpad snapshots.
 */
activeScratchpads(): readonly HeartbeatCycleScratchpadSnapshot[]

/**
 * Inspect the latest ephemeral scratchpad snapshot, optionally scoped to one resident.
 * @param resident - optional resident filter.
 * @returns latest snapshot, or `undefined` when none ran yet.
 */
lastScratchpad(resident?: ResidentId): HeartbeatCycleScratchpadSnapshot | undefined

/**
 * Read the failure and burst circuit-breaker state for a resident or agenda key.
 * @param key - breaker key.
 * @returns current circuit breaker snapshot.
 */
circuitBreakerState(key: string): CircuitBreakerSnapshot

/**
 * List all tracked circuit breakers, open breakers first.
 * @returns breaker snapshots.
 */
listCircuitBreakers(): readonly CircuitBreakerSnapshot[]

/**
 * Manually reset an open or degraded circuit breaker back to closed.
 * @param key - breaker key to reset.
 * @returns cleared snapshot.
 */
resetCircuitBreaker(key: string): CircuitBreakerSnapshot

/** Pause proactive ticks globally without stopping interactive sessions. */
pauseProactive(): void

/** Resume proactive ticks globally. */
resumeProactive(): void

/**
 * Report whether global proactive mode is paused.
 * @returns `true` when paused.
 */
isProactivePaused(): boolean

/**
 * Subscribe to state changes across ticks, proactive events, circuit breakers, Dreamer notes, and async tasks.
 * @param listener - invoked whenever proactive state changes.
 * @returns idempotent disposer.
 */
onChange(listener: () => void): () => void

/**
 * Run one read-only background Dreamer exploration cycle, persisting structured checkpoint notes without messaging the user.
 * @param options - optional topic, authorized workspace roots, and extra read-only findings.
 * @returns persisted checkpoint note, or `undefined` when nothing new was observed.
 */
runDreamCycle(options?: DreamCycleOptions): Promise<DreamNote | undefined>

/**
 * List persisted Dreamer checkpoint notes newest first.
 * @param options - optional filter and limit.
 * @returns checkpoint notes.
 */
listDreamNotes(options?: { readonly includeConsumed?: boolean | undefined; readonly limit?: number | undefined }): readonly DreamNote[]

/**
 * Read the current read-only Dreamer status.
 * @returns status snapshot.
 */
getDreamStatus(): DreamStatus

/**
 * Mark Dreamer checkpoint notes as consumed by the Parent synthesis hook.
 * @param noteIds - optional note ids; omits to consume all unconsumed notes.
 * @returns consumed notes.
 */
consumeDreamNotes(noteIds?: readonly string[]): Promise<readonly DreamNote[]>

/**
 * Parent synthesis hook turning unconsumed Dreamer notes and top reservoir thoughts into a concise actionable check-in card.
 * @param options - thoughts, opportune-moment gate, and highlight limits.
 * @returns synthesized card, or `undefined` when gated or empty.
 */
synthesizeIcebreaker(options?: SynthesizeIcebreakerOptions): Promise<IcebreakerCard | undefined>

/**
 * Read the latest synthesized check-in card, if any.
 * @returns card or `undefined`.
 */
getLatestIcebreaker(): IcebreakerCard | undefined

/**
 * Register a read-only Dreamer context provider.
 * @param provider - read-only inspector.
 * @returns idempotent disposer.
 */
registerDreamContextProvider(provider: DreamContextProvider): () => void

/**
 * Start an isolated background proactive task with its own sub-session and revision-1 checkpoint.
 * @param request - task parameters.
 * @returns running task snapshot.
 */
startAsyncTask(request: StartAsyncTaskRequest): AsyncTaskRecord

/**
 * Save a revision-guarded checkpoint snapshot on an async background task.
 * @param taskId - task id.
 * @param input - checkpoint content and optional expected revision guard.
 * @returns saved checkpoint.
 */
checkpointTask(taskId: AsyncTaskId, input: CheckpointTaskInput): TaskCheckpoint

/**
 * Pause a running background task cleanly while retaining its latest valid checkpoint.
 * @param taskId - task id.
 * @param reason - optional pause cause.
 * @returns updated paused task snapshot.
 */
pauseTask(taskId: AsyncTaskId, reason?: string): AsyncTaskRecord

/**
 * Resume a paused background task from its latest valid checkpoint.
 * @param taskId - task id.
 * @returns updated running task snapshot.
 */
resumeTask(taskId: AsyncTaskId): AsyncTaskRecord

/**
 * Attach steering guidance to a background task without corrupting its checkpoint state.
 * @param taskId - task id.
 * @param instruction - steering note.
 * @returns updated task snapshot.
 */
steerTask(taskId: AsyncTaskId, instruction: string): AsyncTaskRecord

/**
 * Cancel a background task cleanly.
 * @param taskId - task id.
 * @param reason - optional cancellation note.
 * @returns cancelled task snapshot.
 */
cancelTask(taskId: AsyncTaskId, reason?: string): AsyncTaskRecord

/**
 * Mark a background task completed with an optional summary and output artifacts.
 * @param taskId - task id.
 * @param summary - optional final summary.
 * @param artifacts - optional output artifacts.
 * @returns completed task snapshot.
 */
completeTask(taskId: AsyncTaskId, summary?: string, artifacts?: readonly AsyncTaskArtifact[]): AsyncTaskRecord

/**
 * List isolated background tasks newest-updated first.
 * @param filter - optional state and resident filters.
 * @returns task snapshots.
 */
listAsyncTasks(filter?: AsyncTaskFilter): readonly AsyncTaskRecord[]

/**
 * Pause or steer conflicting running background tasks when high-priority interactive user activity occurs.
 * @param activity - interactive session, scope, or resident signal.
 * @returns affected background tasks.
 */
interruptForUserActivity(activity: UserActivityInterrupt): readonly AsyncTaskRecord[]

/**
 * Report interactive user activity to pause or steer conflicting background tasks immediately.
 * @param activity - interactive session, scope, or resident signal.
 * @returns affected background tasks.
 */
reportUserActivity(activity: UserActivityInterrupt): readonly AsyncTaskRecord[]

/**
 * Resume background tasks automatically paused for interactive user activity once the user becomes idle again.
 * @returns resumed tasks.
 */
resumeIdleTasks(): readonly AsyncTaskRecord[]

/**
 * Collect agenda items for zero-config personal proactive mode when no Resident is configured.
 * @param now - optional instant; defaults to current clock time.
 * @returns collected agenda items.
 */
collectPersonalAgenda(now?: Date): Promise<readonly AgendaItem[]>

/**
 * Run one zero-config personal proactive cycle inside an isolated ephemeral scratchpad, folding empty or
 * suppressed outcomes cleanly without creating a primary conversation thread.
 * @param now - optional instant; defaults to current clock time.
 * @param evaluator - optional evaluator receiving the personal agenda and returning a reply text.
 * @returns cycle outcome and sealed scratchpad snapshot.
 */
runPersonalCycle( now?: Date, evaluator?: (items: readonly AgendaItem[]) => string | Promise<string>, ): Promise<PersonalCycleResult>
```

Types: [AgendaClass](heartbeat.zh.md#agenda-classes) · [AgendaProvider](duty.zh.md#trigger-source-adapters) · [BusyProbe](heartbeat.zh.md#skipping-ticks-while-busy) · [HeartbeatSpec](heartbeat.zh.md#charter-section) · [HeartbeatTickRange](heartbeat.zh.md#tick-records-and-storage-domain) · [HeartbeatTickRecord](heartbeat.zh.md#tick-records-and-storage-domain) · [IdleBudgetStatus](heartbeat.zh.md#idle-budget) · [ResidentId](resident.zh.md)

Source: [`packages/experimental/heartbeat/src/types.ts`](../../packages/experimental/heartbeat/src/types.ts)
<!-- END GENERATED cordis-surface -->
