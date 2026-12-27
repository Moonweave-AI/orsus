# Resident heartbeat

English | [中文](heartbeat.zh.md)

The heartbeat subsystem (`ctx.heartbeat`, provided by [`@moonweaveai/orsus-experimental-heartbeat`](../../packages/experimental/heartbeat/README.md)) runs a resident's routine ticks. It builds on the [duty](duty.md) heartbeat source and admission. A tick carries a light context, ends silently when nothing needs a person, waits while the resident is busy, and spends only a daily share of the resident's budget. The [positive heartbeat Agent Note](../../.agents/notes/proposed/feature/2026-12-03-positive-heartbeat-and-daily-life.md) records the decision behind it.

<a id="charter-section"></a>

## Charter section

The `heartbeat` section of a [resident charter](resident.md) turns ticks on. Every field is optional, and the plugin `Config` fills omitted fields.

| Field | Meaning |
|---|---|
| `intervalMinutes`, `jitterMinutes` | Minutes between ticks and the largest random delay added to each; the jitter must stay below the interval. |
| `timeZone` | IANA time zone of the windows and the day boundary. |
| `activeHours` | One `{ start, end }` window in `HH:MM`; ticks run only inside it. A start after the end crosses midnight, and equal times are rejected. |
| `quietHours` | Up to eight windows in which ticks wait for the window to end. |
| `checklist` | Up to 24 entries of at most 280 characters that every tick shows the resident. |
| `idleBudgetShare` | Share in `[0, 1]` of the charter's daily cost and token limits that ticks may spend. |

The section is a protected charter field, so an amendment that changes it needs the owner's approval. A resident runs ticks only when its charter also has a duty with a `heartbeat` trigger and a topic key template of `{topicHint}`; without that duty each beat records `misconfigured` and the service logs one warning per charter revision.

<a id="agenda-classes"></a>

## Agenda classes

A tick is built from items that code-side providers collect in five classes, in this order, and the list is cut to `maxAgendaItems`:

| Class | Holds |
|---|---|
| `check` | Commitments that fall due and inbox items. The package exports `commitmentAgenda(ledger)`, which a Host registers for due commitments; Hosts add the rest. |
| `prepare` | Events that start soon and material to ready for them. |
| `maintain` | Housekeeping the resident owns. |
| `learn` | Material the resident should read. |
| `reflect` | The daily retrospective. The service adds it after `reflectAfter` until a tick that carries it is dispatched that local day. |

An empty agenda records a silent `nothing-to-report` tick with reason `empty-agenda`; no thread opens and no model runs.

<a id="skipping-ticks-while-busy"></a>

## Skipping ticks while busy

A beat is deferred, and recorded as `deferred` with reason `busy:<name>`, while the resident has an open work thread for another topic (`open-work-thread`), a queued duty for another topic (`queued-duty`), or a heartbeat turn that has not ended (`previous-tick-running`). A probe added with `registerBusyProbe` adds its own name, for example an active takeover. The next beat tries again at the usual interval.

<a id="idle-budget"></a>

## Idle budget

The daily allowance of idle ticks is the smaller of the charter's `dailyCostLimitUsd` times `idleBudgetShare` and the plugin's `dailyIdleCapUsd`, and the charter's `dailyTokenLimit` times `idleBudgetShare`. Spend is the usage of duty ledger rows whose event id starts with `heartbeat:` since local midnight. When a spent amount reaches its allowance, or when no cost limit, token limit, or cap bounds the resident, beats are deferred (`idle-budget-exhausted` or `no-idle-budget`) until the next local midnight. The check runs before each tick, so one running turn can pass the allowance.

## Tick outcomes

| Outcome | Meaning |
|---|---|
| `nothing-to-report` | The agenda was empty, or the model answered exactly `nothing-to-report`. |
| `reported` | The model answered anything else; the answer stays in the heartbeat thread. A retrospective is also stored as an `untrusted` memory episode. |
| `deferred` | The tick did not run. The reason is `outside-active-hours`, `quiet-hours`, a busy reason, an idle budget reason, or `resident-quiet-hours` when duty admission deferred it. |
| `dropped` | Admission refused the tick, admission failed, or the turn did not complete; the reason names why. |
| `misconfigured` | The charter has no heartbeat duty. |

A tick stays `dispatched` until its turn ends.

<a id="tick-records-and-storage-domain"></a>

## Tick records and storage domain

The `heartbeat_state` storage domain (version 1) holds two tables.

| Table | Key | Record |
|---|---|---|
| `ticks` | `HeartbeatTickId` (`<resident>:<beat time>`) | `HeartbeatTickRecord`: `residentId`, `at`, `state`, `reason`, the per-class `agenda` counts, the optional `sessionId` of the thread, and `resolvedAt`. Rows older than `retentionDays` are pruned. |
| `residents` | `ResidentId` | `HeartbeatResidentState`: `lastReflectDay`, the local day of the last dispatched reflect item. |

A tick that ran in a thread also appends the ignorable Session event `heartbeat/tick` (`tick`, `at`, `outcome`, `reason`, `agenda`) after its turn ends. `foldHeartbeatTicks` turns a list of these events into a conversation view in which consecutive silent ticks collapse into one `silent-run` entry. Ticks that never reached a thread appear only in the `ticks` table.

## Errors

`HeartbeatError` (subclass of `HarnessError`) has the code `HEARTBEAT_INVALID_SPEC`, raised when a charter section cannot run with the plugin defaults or the plugin `Config` is invalid, for example a jitter that is not below the interval or an unknown time zone. At load the plugin fails; for one resident the service logs one warning and that resident's beat chain ends until its charter changes.

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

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

Types: [AgendaClass](heartbeat.md#agenda-classes) · [AgendaProvider](duty.md#trigger-source-adapters) · [BusyProbe](heartbeat.md#skipping-ticks-while-busy) · [HeartbeatSpec](heartbeat.md#charter-section) · [HeartbeatTickRange](heartbeat.md#tick-records-and-storage-domain) · [HeartbeatTickRecord](heartbeat.md#tick-records-and-storage-domain) · [IdleBudgetStatus](heartbeat.md#idle-budget) · [ResidentId](resident.md)

Source: [`packages/experimental/heartbeat/src/types.ts`](../../packages/experimental/heartbeat/src/types.ts)
<!-- END GENERATED cordis-surface -->
