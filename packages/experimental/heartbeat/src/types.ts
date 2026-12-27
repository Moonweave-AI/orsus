/**
 * Heartbeat vocabulary: agenda classes, tick records, resolved specs, proactive event bus, ephemeral scratchpads,
 * circuit breakers, cold-start dreamer, isolated async tasks, and the `ctx.heartbeat` service interface.
 * @module @moonweaveai/orsus-experimental-heartbeat/types
 */

import type { HeartbeatWindow, ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import type { AgendaItem, AgendaProvider } from '@moonweaveai/orsus-experimental-duty'
import type { SessionId } from '@moonweaveai/orsus-session'
import type {
  AsyncTaskArtifact, AsyncTaskFilter, AsyncTaskRecord, CheckpointTaskInput, StartAsyncTaskRequest, TaskCheckpoint,
  UserActivityInterrupt,
} from './async-tasks.ts'
import type { CircuitBreakerSnapshot } from './circuit-breaker.ts'
import type { LookReason } from './context.ts'
import type {
  DreamContextProvider, DreamCycleOptions, DreamNote, DreamStatus, IcebreakerCard, SynthesizeIcebreakerOptions,
} from './dreamer.ts'
import type { ProactiveEvent, ProactiveEventInput, ProactiveEventQuery, ProactiveEventSource } from './event-bus.ts'
import type { AgendaClass, AsyncTaskId, DefaultAgendaClass, HeartbeatTickId, ProactiveEventId } from './ids.ts'
import type { HeartbeatCycleScratchpadSnapshot } from './scratchpad.ts'

export type { AgendaClass, AsyncTaskId, DefaultAgendaClass, HeartbeatTickId, ProactiveEventId }

export type { HeartbeatWindow }

/** Number of agenda items of each class in one tick (always includes the five defaults plus any active custom classes). */
export type AgendaCounts = Readonly<Record<DefaultAgendaClass, number> & Record<string, number>>

/**
 * How a finished tick ended.
 * - `nothing-to-report`: no message was produced. The agenda was empty, or the model answered with a silent acknowledgement.
 * - `reported`: the model answered with anything else and the answer stays in the heartbeat thread.
 * - `deferred`: the tick did not run; `reason` names the rule.
 * - `dropped`: duty admission or the turn refused the tick; `reason` names why.
 * - `misconfigured`: the charter cannot run a tick, for example it has no duty with a `heartbeat` trigger.
 */
export type TickOutcome = 'nothing-to-report' | 'reported' | 'deferred' | 'dropped' | 'misconfigured'

/** A tick outcome, or `dispatched` while the tick's turn has not ended. */
export type TickState = TickOutcome | 'dispatched'

/** The `heartbeat/tick` Session event payload and the common part of a stored tick. */
export interface HeartbeatTickData {
  /** Tick this record describes. */
  readonly tick: HeartbeatTickId
  /** Beat instant (epoch milliseconds). */
  readonly at: number
  /** How the tick ended. */
  readonly outcome: TickOutcome
  /** Machine-readable cause, such as `empty-agenda`, `quiet-hours`, or `busy:open-work-thread`. */
  readonly reason: string
  /** Agenda items per class that the tick carried; all zero when no agenda was built. */
  readonly agenda: AgendaCounts
}

/** One row of the `heartbeat_state` domain's `ticks` table. */
export interface HeartbeatTickRecord {
  readonly id: HeartbeatTickId
  readonly residentId: ResidentId
  /** Beat instant (epoch milliseconds). */
  readonly at: number
  readonly state: TickState
  readonly reason: string
  readonly agenda: AgendaCounts
  /** Resident thread that runs or ran the tick; absent for a tick that never reached a thread. */
  readonly sessionId?: SessionId | undefined
  /** When the tick reached its outcome (epoch milliseconds); absent while `dispatched`. */
  readonly resolvedAt?: number | undefined
  /** What the resident answered, without the `NEEDS YOU:` prefix; absent for a silent tick. */
  readonly summary?: string | undefined
  /** True when the answer asked a person for something. */
  readonly needsPerson?: boolean | undefined
}

/** Result of {@link HeartbeatService.runNow}. */
export type RunNowResult =
  | { readonly started: true; readonly sessionId: SessionId }
  | { readonly started: false; readonly reason: string }

/** One row of the `residents` table: what the heartbeat remembers between ticks. */
export interface HeartbeatResidentState {
  /** Local calendar day (`YYYY-MM-DD` in the resident's heartbeat time zone) of the last dispatched reflect item. */
  readonly lastReflectDay?: string | undefined
}

/** A heartbeat charter section with every default applied by {@link resolveHeartbeatSpec}. */
export interface HeartbeatSpec {
  readonly intervalMinutes: number
  readonly jitterMinutes: number
  readonly timeZone: string
  /** Absent means all day. */
  readonly activeHours?: HeartbeatWindow | undefined
  readonly quietHours: readonly HeartbeatWindow[]
  readonly checklist: readonly string[]
  readonly idleBudgetShare: number
}

/** Why a resident counts as busy; the check that finds a reason is a {@link BusyProbe}. */
export interface BusyProbe {
  /** Stable name; a deferred tick records `busy:<name>`. */
  readonly name: string
  /**
   * Decide whether the resident is occupied right now.
   * @param resident - resident whose tick is about to run.
   * @returns true when the tick must wait.
   */
  isBusy(resident: ResidentId): boolean | Promise<boolean>
}

/** What idle ticks may still spend today, and what they spent. */
export interface IdleBudgetStatus {
  /** Daily idle allowance in US dollars; absent when no cost limit or cap bounds it. */
  readonly allowanceUsd?: number | undefined
  /** Daily idle allowance in tokens; absent when the charter sets no token limit. */
  readonly allowanceTokens?: number | undefined
  /** Provider-reported fees of today's heartbeat turns. */
  readonly spentUsd: number
  /** Tokens of today's heartbeat turns. */
  readonly spentTokens: number
  /** False when neither an allowance in dollars nor in tokens exists: idle ticks that need a model never run. */
  readonly bounded: boolean
  /** True when a spent amount has reached its allowance or no allowance bounds the spend. */
  readonly exhausted: boolean
  /** Local calendar day the figures cover. */
  readonly day: string
}

/** Bounds for reading stored ticks. */
export interface HeartbeatTickRange {
  /** Only ticks at or after this instant. */
  readonly since?: Date | undefined
  /** Maximum number of ticks; defaults to 100. */
  readonly limit?: number | undefined
}

/** Result of running a zero-config personal proactive cycle without a configured Resident. */
export interface PersonalCycleResult {
  readonly tickId: HeartbeatTickId
  readonly outcome: TickOutcome
  readonly reason: string
  readonly agenda: readonly AgendaItem[]
  readonly scratchpad: HeartbeatCycleScratchpadSnapshot
}

/** Public service interface provided at `ctx.heartbeat`. */
export interface HeartbeatService {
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
  runNow(
    resident: ResidentId, options?: { readonly respectWindows?: boolean | undefined; readonly why?: LookReason | undefined },
  ): Promise<RunNowResult>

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
  runPersonalCycle(
    now?: Date,
    evaluator?: (items: readonly AgendaItem[]) => string | Promise<string>,
  ): Promise<PersonalCycleResult>
}
