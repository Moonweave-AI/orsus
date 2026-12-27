/**
 * Unified proactive Heartbeat service: gates ticks with circuit breakers and busy probes, processes multi-source
 * proactive events, isolates each cycle in an ephemeral scratchpad with silent suppression, coordinates cold-start
 * read-only Dreamer notes + Parent icebreaker synthesis, and manages interruptible isolated async background tasks.
 * @module @moonweaveai/orsus-experimental-heartbeat/service
 */

import type { ContentBlock } from '@moonweaveai/orsus-llm'
import {
  deriveTopicKey,
  TriggerEventId,
  type AdmissionDecision,
  type AgendaItem,
  type AgendaProvider,
  type DutyService,
  type HeartbeatCadence,
  type HeartbeatGateVerdict,
  type HeartbeatLedger,
  type TriggerEvent,
} from '@moonweaveai/orsus-experimental-duty'
import type { MemoryService } from '@moonweaveai/orsus-experimental-memory'
import type { Charter, DutySpec, ResidentId, TopicKey } from '@moonweaveai/orsus-experimental-resident/types'
import type { ResidentService, ResidentView } from '@moonweaveai/orsus-experimental-resident'
import type { Session, SessionEvent, SessionId } from '@moonweaveai/orsus-session'
import type { Domain } from '@moonweaveai/orsus-storage-domain'
import type { Clock, TimerHandle } from '@moonweaveai/orsus-util-time'
import {
  BackgroundTaskCoordinator,
  type AsyncTaskArtifact,
  type AsyncTaskFilter,
  type AsyncTaskRecord,
  type CheckpointTaskInput,
  type StartAsyncTaskRequest,
  type TaskCheckpoint,
  type UserActivityInterrupt,
} from './async-tasks.ts'
import { HEARTBEAT_EVENT_PREFIX, idleAllowance, idleSpend, isExhausted } from './budget.ts'
import {
  CircuitBreakerRegistry,
  type CircuitBreakerConfig,
  type CircuitBreakerSnapshot,
} from './circuit-breaker.ts'
import { countByClass, lookTitle, renderTickContext, type ClassifiedItem, type LookReason } from './context.ts'
import {
  HeartbeatDreamer,
  type DreamContextProvider,
  type DreamCycleOptions,
  type DreamNote,
  type DreamStatus,
  type IcebreakerCard,
  type IcebreakerSynthesizer,
  type ReservoirThoughtPreview,
  type SynthesizeIcebreakerOptions,
} from './dreamer.ts'
import { HeartbeatError } from './errors.ts'
import {
  ProactiveEventBus,
  type ProactiveEvent,
  type ProactiveEventInput,
  type ProactiveEventQuery,
  type ProactiveEventSource,
} from './event-bus.ts'
import {
  DEFAULT_AGENDA_CLASSES,
  HeartbeatTickId,
  PERSONAL_AGENT_ID,
  isValidAgendaClass,
  type AgendaClass,
  type AsyncTaskId,
  NEEDS_PERSON_PREFIX,
  WORKS_ALONE_DUTY_ID,
} from './ids.ts'
import { resolveHeartbeatSpec, type HeartbeatDefaults } from './resolve.ts'
import { clockMinutes, evaluateWindows, localDayStart, localTime, minutesUntilNextDay } from './schedule.ts'
import type { heartbeatDomainSpec } from './schema.ts'
import { HeartbeatCycleScratchpad, type HeartbeatCycleScratchpadSnapshot } from './scratchpad.ts'
import './session-events.ts'
import { isSilentHeartbeatReply } from './suppression.ts'
import type {
  AgendaCounts,
  BusyProbe,
  HeartbeatService,
  HeartbeatSpec,
  HeartbeatTickRange,
  HeartbeatTickRecord,
  IdleBudgetStatus,
  PersonalCycleResult,
  TickOutcome,
  RunNowResult,
} from './types.ts'

/** Operations of other services that the heartbeat service uses; tests pass narrower fakes. */
export interface HeartbeatPorts {
  readonly clock: Clock
  readonly residents: Pick<ResidentService, 'get' | 'list' | 'threads'>
  readonly duties: Pick<DutyService, 'deliver' | 'ledger' | 'pendingTopics'>
  /** Absent when no memory service is mounted; ticks then carry no notes or memory. */
  readonly memory: Pick<MemoryService, 'compile' | 'latestNotes' | 'recordEpisode'> | undefined
  /** Whether a thread's Agent is in a turn now; omitted, every open thread counts as work. */
  readonly isWorking?: (session: SessionId) => boolean
  /** Texts of the agent's own open Inbox items. A look names them; they never start one. */
  readonly openQuestions?: (resident: ResidentId) => readonly string[]
  readonly domain: Domain<typeof heartbeatDomainSpec>
  readonly logger: { warn(message: string, error?: unknown): void }
}

/** Validated settings of the service; the plugin `Config` supplies them. */
export interface HeartbeatServiceOptions {
  /** Fill-ins for omitted charter fields. */
  readonly defaults: HeartbeatDefaults
  /** Plugin-wide daily idle cap in US dollars, if any. */
  readonly dailyIdleCapUsd?: number | undefined
  /** Largest number of agenda items one tick carries. */
  readonly maxAgendaItems: number
  /** Token budget of the compiled memory bundle. */
  readonly contextTokenBudget: number
  /** Candidate facts and episodes the memory compile considers. */
  readonly memoryLimit: number
  /** Longest working-notes excerpt in characters. */
  readonly notesMaxChars: number
  /** Local `HH:MM` after which the daily `reflect` item is due. */
  readonly reflectAfter: string
  /** Days that stored ticks are kept. */
  readonly retentionDays: number
  /** Longest retrospective stored as an episode summary, in characters. */
  readonly episodeMaxChars: number
  /** Topic hint of heartbeat events; a heartbeat duty's topic key template reads it as `{topicHint}`. */
  readonly topicHint: string
  /** Optional custom lowercase kebab-case agenda classes pre-registered after the five built-in classes. */
  readonly customAgendaClasses?: readonly AgendaClass[] | undefined
  /** Optional circuit breaker bounds; defaults to 3 consecutive failures, 5 bursts per 5m, 60s..1h backoff. */
  readonly circuitBreaker?: Partial<CircuitBreakerConfig> | undefined
  /** Maximum proactive events retained in recent-event history; defaults to 200. */
  readonly maxEventHistory?: number | undefined
  /** Deduplication window in milliseconds for proactive events; defaults to 60_000. */
  readonly eventDedupeWindowMs?: number | undefined
  /** Optional checkpoint directory for the read-only Dreamer; defaults to `$ORSUS_HOME/agent_notes`. */
  readonly dreamerNotesDir?: string | undefined
  /** Optional authorized read-only workspace roots scanned by the Dreamer during cold start. */
  readonly dreamerWorkspaceRoots?: readonly string[] | undefined
  /** Enable automatic cold-start and periodic idle Dreamer scheduling (respects pause, idleOnly, and breaker backoff). */
  readonly dreamerAutoEnabled?: boolean | undefined
  /** Delay in milliseconds before the initial cold-start Dreamer sweep; defaults to 15_000. */
  readonly dreamerInitialDelayMs?: number | undefined
  /** Minutes between automatic idle Dreamer exploration sweeps; defaults to 30. */
  readonly dreamerIntervalMinutes?: number | undefined
  /** Optional LLM synthesis hook used by Parent when synthesizing icebreakers. */
  readonly dreamerLlmSynthesizer?: IcebreakerSynthesizer | undefined
  /** Optional Parent delivery sink invoked after InterruptGate approves an icebreaker. */
  readonly onDeliverIcebreaker?: ((card: IcebreakerCard) => void | Promise<void>) | undefined
  /** Optional gate checking whether Parent may deliver a synthesized icebreaker right now. */
  readonly isOpportuneForDelivery?: (() => boolean) | undefined
  /** Told of each new answer that asks a person for something. */
  readonly onNeedsPerson?: ((resident: ResidentId, text: string, session: SessionId) => Promise<void>) | undefined
  /** Whether a person already closed this request of the agent without answering it. */
  readonly isDeclined?: ((resident: ResidentId, text: string) => boolean) | undefined
  /** Told of the thread that ran a tick, after the event that started it was published. */
  readonly onWorkSession?: ((resident: ResidentId, session: Session) => void | Promise<void>) | undefined
  /** Optional hook reading top eligible reservoir thoughts for automatic Parent icebreaker synthesis. */
  readonly readEligibleThoughts?: (() => readonly ReservoirThoughtPreview[]) | undefined
}

/** Pending knowledge about one dispatched event, kept from the compose step until the turn ends. */
interface TickPlan {
  readonly id: HeartbeatTickId
  readonly resident: ResidentId
  readonly at: number
  readonly counts: AgendaCounts
  readonly reflectDay: string | undefined
  readonly scratchpad: HeartbeatCycleScratchpad
  firstSeq: number | undefined
  sessionId: SessionId | undefined
  resolved: boolean
  /** Why duty admission refused the tick. */
  refused?: string
}

interface SessionWatch {
  plans: TickPlan[]
  lastText: string
}

const PRUNE_INTERVAL_MS = 6 * 3_600_000
const DEFAULT_BREAKER_CONFIG: CircuitBreakerConfig = {
  failureThreshold: 3,
  burstLimit: 5,
  burstWindowMs: 5 * 60_000,
  baseBackoffMs: 60_000,
  maxBackoffMs: 60 * 60_000,
}

/** Longest stored answer of a tick, in characters. */
const SUMMARY_MAX_CHARS = 600

const comparable = (text: string): string => text.toLowerCase().replace(/\s+/gu, ' ').trim()

/** A charter whose standing duty was switched off keeps its settings and takes no beats. */
function switchedOff(charter: Charter): boolean {
  return charter.duties.some(duty => duty.id === WORKS_ALONE_DUTY_ID) && heartbeatDuty(charter) === undefined
}

/** Implementation of `ctx.heartbeat` and the duty-source hooks that drive it. */
export class HeartbeatServiceImpl implements HeartbeatService {
  private readonly agendas = new Map<AgendaClass, Set<AgendaProvider>>(DEFAULT_AGENDA_CLASSES.map(name => [name, new Set()]))
  private readonly probes = new Set<BusyProbe>()
  private readonly plans = new Map<string, TickPlan>()
  private readonly watches = new Map<SessionId, SessionWatch>()
  private readonly classes = new WeakMap<AgendaItem, AgendaClass>()
  private readonly warned = new Set<string>()
  private readonly listeners = new Set<() => void>()
  private readonly openScratchpads = new Map<string, HeartbeatCycleScratchpad>()
  private readonly lastScratchpadByResident = new Map<ResidentId, HeartbeatCycleScratchpadSnapshot>()
  private readonly sessionTasks = new Map<SessionId, AsyncTaskId>()
  private latestScratchpad: HeartbeatCycleScratchpadSnapshot | undefined
  private scratchpadSeq = 0
  private proactivePaused = false
  private queue: Promise<void> = Promise.resolve()
  private lastPruneAt = 0
  private dreamerTimer: TimerHandle | undefined
  private disposed = false

  /** Unified multi-source proactive event queue. */
  readonly eventBus: ProactiveEventBus
  /** Per-resident and per-agenda circuit breaker registry. */
  readonly breakers: CircuitBreakerRegistry
  /** Cold-start read-only Dreamer explorer and Parent icebreaker synthesizer. */
  readonly dreamer: HeartbeatDreamer
  /** Isolated interruptible async background task coordinator. */
  readonly tasks: BackgroundTaskCoordinator

  /**
   * @param ports - services the heartbeat reads and calls.
   * @param options - validated settings.
   */
  constructor(private readonly ports: HeartbeatPorts, private readonly options: HeartbeatServiceOptions) {
    const notify = (): void => { this.emitChange() }
    this.eventBus = new ProactiveEventBus({
      clock: ports.clock,
      maxHistory: options.maxEventHistory ?? 200,
      dedupeWindowMs: options.eventDedupeWindowMs ?? 60_000,
      onChange: notify,
      onSourceError: (sourceName, error) => {
        this.ports.logger.warn(`heartbeat: proactive event source '${sourceName}' failed.`, error)
      },
    })
    this.breakers = new CircuitBreakerRegistry({
      ...DEFAULT_BREAKER_CONFIG,
      ...(options.circuitBreaker ?? {}),
    })
    this.dreamer = new HeartbeatDreamer({
      clock: ports.clock,
      notesDir: options.dreamerNotesDir,
      workspaceRoots: options.dreamerWorkspaceRoots,
      llmSynthesizer: options.dreamerLlmSynthesizer,
      onDeliverIcebreaker: options.onDeliverIcebreaker,
      onChange: notify,
    })
    this.tasks = new BackgroundTaskCoordinator(ports.clock, notify)
    for (const customClass of options.customAgendaClasses ?? []) {
      this.registerAgendaClass(customClass)
    }
    if (options.dreamerAutoEnabled === true) {
      this.armDreamerTimer(options.dreamerInitialDelayMs ?? 15_000, 'workspace-briefing')
    }
  }

  /**
   * Mark ticks left `dispatched` by an earlier Host process as interrupted so they neither appear live nor evade pruning.
   * @returns after interrupted tick records are updated.
   */
  async recover(): Promise<void> {
    const resolvedAt = this.ports.clock.now().getTime()
    const table = this.ports.domain.table('ticks')
    for (const [id, record] of [...table.entries()]) {
      if (record.state !== 'dispatched') continue
      await table.put(id, { ...record, state: 'dropped', reason: 'interrupted', resolvedAt })
    }
  }

  /** @inheritDoc */
  registerAgendaClass(agendaClass: AgendaClass): () => void {
    if (!isValidAgendaClass(agendaClass)) {
      throw new HeartbeatError(
        `heartbeat agenda class '${agendaClass}' must be a non-empty lowercase kebab-case identifier`,
        'HEARTBEAT_INVALID_SPEC',
      )
    }
    if (this.agendas.has(agendaClass)) {
      throw new HeartbeatError(
        `heartbeat agenda class '${agendaClass}' is already registered`,
        'HEARTBEAT_INVALID_SPEC',
      )
    }
    const providers = new Set<AgendaProvider>()
    this.agendas.set(agendaClass, providers)
    let disposed = false
    return () => {
      if (disposed) return
      disposed = true
      if (this.agendas.get(agendaClass) === providers) {
        this.agendas.delete(agendaClass)
      }
    }
  }

  /** @inheritDoc */
  agendaClasses(): readonly AgendaClass[] {
    return [...this.agendas.keys()]
  }

  /** @inheritDoc */
  registerAgenda(agendaClass: AgendaClass, provider: AgendaProvider): () => void {
    if (!isValidAgendaClass(agendaClass)) {
      throw new HeartbeatError(
        `heartbeat agenda class '${agendaClass}' must be a non-empty lowercase kebab-case identifier`,
        'HEARTBEAT_INVALID_SPEC',
      )
    }
    const providers = this.agendas.get(agendaClass)
    if (providers === undefined) {
      throw new HeartbeatError(
        `heartbeat agenda class '${agendaClass}' is not registered; register it with registerAgendaClass() or config.customAgendaClasses first`,
        'HEARTBEAT_INVALID_SPEC',
      )
    }
    providers.add(provider)
    return () => { providers.delete(provider) }
  }

  /** @inheritDoc */
  registerBusyProbe(probe: BusyProbe): () => void {
    this.probes.add(probe)
    return () => { this.probes.delete(probe) }
  }

  /** @inheritDoc */
  spec(resident: ResidentId): HeartbeatSpec | undefined {
    const view = this.ports.residents.get(resident)
    return view === undefined ? undefined : this.specOf(view)
  }

  /** @inheritDoc */
  ticks(resident: ResidentId, range?: HeartbeatTickRange): readonly HeartbeatTickRecord[] {
    const since = range?.since?.getTime()
    return [...this.ports.domain.table('ticks').entries()]
      .map(([, record]) => record)
      .filter(record => record.residentId === resident && (since === undefined || record.at >= since))
      .sort((a, b) => b.at - a.at)
      .slice(0, range?.limit ?? 100)
  }

  /** @inheritDoc */
  allTicks(range?: HeartbeatTickRange): readonly HeartbeatTickRecord[] {
    const since = range?.since?.getTime()
    return [...this.ports.domain.table('ticks').entries()]
      .map(([, record]) => record)
      .filter(record => since === undefined || record.at >= since)
      .sort((a, b) => b.at - a.at)
      .slice(0, range?.limit ?? 100)
  }

  /** @inheritDoc */
  async idleBudget(resident: ResidentId): Promise<IdleBudgetStatus | undefined> {
    const view = this.ports.residents.get(resident)
    const spec = view === undefined ? undefined : this.specOf(view)
    if (view === undefined || spec === undefined) return undefined
    const now = this.ports.clock.now()
    const dayStart = localDayStart(now, spec.timeZone)
    const rows = await this.ports.duties.ledger(resident, { since: new Date(dayStart - 86_400_000), limit: 100_000 })
    const allowance = idleAllowance(view.charter.budget, spec.idleBudgetShare, this.options.dailyIdleCapUsd)
    const spend = idleSpend(rows, dayStart)
    return {
      allowanceUsd: allowance.usd,
      allowanceTokens: allowance.tokens,
      spentUsd: spend.usd,
      spentTokens: spend.tokens,
      bounded: allowance.usd !== undefined || allowance.tokens !== undefined,
      exhausted: isExhausted(allowance, spend),
      day: localTime(now, spec.timeZone).day,
    }
  }

  /** @inheritDoc */
  enqueueEvent(input: ProactiveEventInput): Promise<ProactiveEvent> {
    return this.eventBus.enqueueEvent(input)
  }

  /** @inheritDoc */
  registerEventSource(source: ProactiveEventSource): () => void {
    return this.eventBus.registerEventSource(source)
  }

  /** @inheritDoc */
  listRecentEvents(query: ProactiveEventQuery = {}): readonly ProactiveEvent[] {
    return this.eventBus.listRecentEvents(query)
  }

  /** @inheritDoc */
  activeScratchpads(): readonly HeartbeatCycleScratchpadSnapshot[] {
    return [...this.openScratchpads.values()].map(pad => pad.snapshot())
  }

  /** @inheritDoc */
  lastScratchpad(resident?: ResidentId): HeartbeatCycleScratchpadSnapshot | undefined {
    return resident === undefined ? this.latestScratchpad : this.lastScratchpadByResident.get(resident)
  }

  /** @inheritDoc */
  circuitBreakerState(key: string): CircuitBreakerSnapshot {
    return this.breakers.state(key, this.ports.clock.now().getTime())
  }

  /** @inheritDoc */
  listCircuitBreakers(): readonly CircuitBreakerSnapshot[] {
    return this.breakers.list(this.ports.clock.now().getTime())
  }

  /** @inheritDoc */
  resetCircuitBreaker(key: string): CircuitBreakerSnapshot {
    const cleared = this.breakers.reset(key, this.ports.clock.now().getTime())
    this.emitChange()
    return cleared
  }

  /** @inheritDoc */
  pauseProactive(): void {
    if (this.proactivePaused) return
    this.proactivePaused = true
    this.emitChange()
  }

  /** @inheritDoc */
  resumeProactive(): void {
    if (!this.proactivePaused) return
    this.proactivePaused = false
    this.emitChange()
  }

  /** @inheritDoc */
  isProactivePaused(): boolean {
    return this.proactivePaused
  }

  /** @inheritDoc */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /** @inheritDoc */
  runDreamCycle(options: DreamCycleOptions = {}): Promise<DreamNote | undefined> {
    return this.dreamer.runDreamCycle(options)
  }

  /** @inheritDoc */
  listDreamNotes(
    options: { readonly includeConsumed?: boolean | undefined; readonly limit?: number | undefined } = {},
  ): readonly DreamNote[] {
    return this.dreamer.listDreamNotes(options)
  }

  /** @inheritDoc */
  getDreamStatus(): DreamStatus {
    return this.dreamer.getDreamStatus()
  }

  /** @inheritDoc */
  consumeDreamNotes(noteIds?: readonly string[]): Promise<readonly DreamNote[]> {
    return this.dreamer.consumeDreamNotes(noteIds)
  }

  /** @inheritDoc */
  synthesizeIcebreaker(options: SynthesizeIcebreakerOptions = {}): Promise<IcebreakerCard | undefined> {
    return this.dreamer.synthesizeIcebreaker(options)
  }

  /** @inheritDoc */
  getLatestIcebreaker(): IcebreakerCard | undefined {
    return this.dreamer.getLatestIcebreaker()
  }

  /** @inheritDoc */
  registerDreamContextProvider(provider: DreamContextProvider): () => void {
    return this.dreamer.registerContextProvider(provider)
  }

  /** @inheritDoc */
  startAsyncTask(request: StartAsyncTaskRequest): AsyncTaskRecord {
    return this.tasks.startAsyncTask(request)
  }

  /** @inheritDoc */
  checkpointTask(taskId: AsyncTaskId, input: CheckpointTaskInput): TaskCheckpoint {
    return this.tasks.checkpointTask(taskId, input)
  }

  /** @inheritDoc */
  pauseTask(taskId: AsyncTaskId, reason: string = 'manual'): AsyncTaskRecord {
    return this.tasks.pauseTask(taskId, reason)
  }

  /** @inheritDoc */
  resumeTask(taskId: AsyncTaskId): AsyncTaskRecord {
    return this.tasks.resumeTask(taskId)
  }

  /** @inheritDoc */
  steerTask(taskId: AsyncTaskId, instruction: string): AsyncTaskRecord {
    return this.tasks.steerTask(taskId, instruction)
  }

  /** @inheritDoc */
  cancelTask(taskId: AsyncTaskId, reason: string = 'cancelled'): AsyncTaskRecord {
    return this.tasks.cancelTask(taskId, reason)
  }

  /** @inheritDoc */
  completeTask(taskId: AsyncTaskId, summary?: string, artifacts?: readonly AsyncTaskArtifact[]): AsyncTaskRecord {
    return this.tasks.completeTask(taskId, summary, artifacts)
  }

  /** @inheritDoc */
  listAsyncTasks(filter: AsyncTaskFilter = {}): readonly AsyncTaskRecord[] {
    return this.tasks.listAsyncTasks(filter)
  }

  /** @inheritDoc */
  interruptForUserActivity(activity: UserActivityInterrupt): readonly AsyncTaskRecord[] {
    return this.tasks.interruptForUserActivity(activity)
  }

  /** @inheritDoc */
  reportUserActivity(activity: UserActivityInterrupt): readonly AsyncTaskRecord[] {
    return this.interruptForUserActivity(activity)
  }

  /** @inheritDoc */
  resumeIdleTasks(): readonly AsyncTaskRecord[] {
    return this.tasks.resumeIdleTasks()
  }

  /** @inheritDoc */
  async collectPersonalAgenda(now: Date = this.ports.clock.now()): Promise<readonly AgendaItem[]> {
    return this.agenda.collect(PERSONAL_AGENT_ID, now)
  }

  /** @inheritDoc */
  async runPersonalCycle(
    now: Date = this.ports.clock.now(),
    evaluator?: (items: readonly AgendaItem[]) => string | Promise<string>,
  ): Promise<PersonalCycleResult> {
    const at = now.getTime()
    const tickId = HeartbeatTickId(`${PERSONAL_AGENT_ID}:${at}`)
    const scratchpad = this.openScratchpad(tickId, PERSONAL_AGENT_ID, at)
    if (this.proactivePaused) {
      const snap = this.closeScratchpad(scratchpad, 'deferred', at)
      await this.store(PERSONAL_AGENT_ID, { id: tickId, at, state: 'deferred', reason: 'proactive-paused', agenda: countByClass([]) })
      return { tickId, outcome: 'deferred', reason: 'proactive-paused', agenda: [], scratchpad: snap }
    }
    const breaker = this.breakers.evaluate(PERSONAL_AGENT_ID, at)
    if (breaker.open) {
      const snap = this.closeScratchpad(scratchpad, 'deferred', at)
      await this.store(PERSONAL_AGENT_ID, { id: tickId, at, state: 'deferred', reason: 'circuit-open', agenda: countByClass([]) })
      return { tickId, outcome: 'deferred', reason: 'circuit-open', agenda: [], scratchpad: snap }
    }
    for (const probe of this.probes) {
      if (await probe.isBusy(PERSONAL_AGENT_ID)) {
        const reason = `busy:${probe.name}`
        const snap = this.closeScratchpad(scratchpad, 'deferred', at)
        await this.store(PERSONAL_AGENT_ID, { id: tickId, at, state: 'deferred', reason, agenda: countByClass([]) })
        return { tickId, outcome: 'deferred', reason, agenda: [], scratchpad: snap }
      }
    }
    const items = await this.collectPersonalAgenda(now)
    this.eventBus.drainQueued(PERSONAL_AGENT_ID, this.options.maxAgendaItems)
    const classified: ClassifiedItem[] = items.map(entry => ({ item: entry, agendaClass: this.classes.get(entry) ?? 'check' }))
    const counts = countByClass(classified)
    if (items.length === 0) {
      scratchpad.append('suppression', 'empty-agenda', at)
      const snap = this.closeScratchpad(scratchpad, 'nothing-to-report', at)
      this.breakers.recordSuccess(PERSONAL_AGENT_ID, at)
      await this.store(PERSONAL_AGENT_ID, { id: tickId, at, state: 'nothing-to-report', reason: 'empty-agenda', agenda: counts })
      return { tickId, outcome: 'nothing-to-report', reason: 'empty-agenda', agenda: [], scratchpad: snap }
    }
    for (const entry of items) scratchpad.append('agenda', `${entry.kind}: ${entry.summary}`, at)
    try {
      const reply = evaluator === undefined
        ? items.map(entry => `- ${entry.summary}`).join('\n')
        : await evaluator(items)
      const endAt = this.ports.clock.now().getTime()
      scratchpad.append('model-reply', reply, endAt)
      if (isSilentHeartbeatReply(reply)) {
        scratchpad.append('suppression', 'silent-ack', endAt)
        const snap = this.closeScratchpad(scratchpad, 'nothing-to-report', endAt)
        this.breakers.recordSuccess(PERSONAL_AGENT_ID, endAt)
        await this.store(PERSONAL_AGENT_ID, { id: tickId, at, state: 'nothing-to-report', reason: 'model-acknowledged', agenda: counts })
        return { tickId, outcome: 'nothing-to-report', reason: 'model-acknowledged', agenda: items, scratchpad: snap }
      }
      const snap = this.closeScratchpad(scratchpad, 'reported', endAt)
      this.breakers.recordSuccess(PERSONAL_AGENT_ID, endAt)
      this.breakers.recordNotification(PERSONAL_AGENT_ID, endAt)
      await this.store(PERSONAL_AGENT_ID, { id: tickId, at, state: 'reported', reason: 'personal-cycle-reported', agenda: counts })
      return { tickId, outcome: 'reported', reason: 'personal-cycle-reported', agenda: items, scratchpad: snap }
    } catch (error: unknown) {
      const endAt = this.ports.clock.now().getTime()
      const message = error instanceof Error ? error.message : String(error)
      scratchpad.append('error', message, endAt)
      const snap = this.closeScratchpad(scratchpad, 'dropped', endAt)
      this.breakers.recordFailure(PERSONAL_AGENT_ID, endAt)
      await this.store(PERSONAL_AGENT_ID, { id: tickId, at, state: 'dropped', reason: 'personal-cycle-error', agenda: counts })
      return { tickId, outcome: 'dropped', reason: 'personal-cycle-error', agenda: items, scratchpad: snap }
    }
  }

  /** Stop registered event sources and automatic Dreamer scheduler on shutdown. */
  dispose(): void {
    this.disposed = true
    if (this.dreamerTimer !== undefined) {
      this.ports.clock.clearTimeout(this.dreamerTimer)
      this.dreamerTimer = undefined
    }
    this.eventBus.dispose()
  }

  private armDreamerTimer(delayMs: number, topic: string): void {
    if (this.disposed) return
    if (this.dreamerTimer !== undefined) this.ports.clock.clearTimeout(this.dreamerTimer)
    const boundedDelay = Math.max(100, delayMs)
    this.dreamerTimer = this.ports.clock.setTimeout(() => {
      this.dreamerTimer = undefined
      void this.runScheduledDreamerSweep(topic)
    }, boundedDelay)
  }

  private async runScheduledDreamerSweep(topic: string): Promise<void> {
    if (this.disposed) return
    const intervalMs = Math.max(60_000, (this.options.dreamerIntervalMinutes ?? 30) * 60_000)
    const nowMs = this.ports.clock.now().getTime()
    if (this.proactivePaused) {
      this.armDreamerTimer(intervalMs, 'idle-exploration')
      return
    }
    const breaker = this.breakers.evaluate('dreamer', nowMs)
    if (breaker.open && breaker.retryAt !== undefined) {
      this.armDreamerTimer(Math.max(1_000, breaker.retryAt - nowMs), topic)
      return
    }
    for (const probe of this.probes) {
      if (await probe.isBusy(PERSONAL_AGENT_ID)) {
        this.armDreamerTimer(Math.min(intervalMs, 5 * 60_000), topic)
        return
      }
    }
    try {
      const note = await this.dreamer.runDreamCycle({ topic })
      const finishMs = this.ports.clock.now().getTime()
      this.breakers.recordSuccess('dreamer', finishMs)
      const opportune = this.options.isOpportuneForDelivery?.() ?? true
      if (opportune && (note !== undefined || this.dreamer.getDreamStatus().unconsumedNotes > 0)) {
        const thoughts = this.options.readEligibleThoughts?.() ?? []
        if (this.options.dreamerLlmSynthesizer !== undefined || thoughts.length > 0) {
          await this.dreamer.synthesizeIcebreaker({
            thoughts,
            isOpportuneMoment: () => this.options.isOpportuneForDelivery?.() ?? true,
          })
        }
      }
    } catch (error: unknown) {
      const failMs = this.ports.clock.now().getTime()
      this.breakers.recordFailure('dreamer', failMs)
      this.ports.logger.warn('heartbeat: scheduled read-only Dreamer sweep failed; backing off.', error)
      const after = this.breakers.evaluate('dreamer', failMs)
      if (after.open && after.retryAt !== undefined) {
        this.armDreamerTimer(Math.max(1_000, after.retryAt - failMs), 'idle-exploration')
        return
      }
    }
    this.armDreamerTimer(intervalMs, 'idle-exploration')
  }

  /**
   * List the residents that run a heartbeat: active ones whose charter has a `heartbeat` section.
   * @returns resident ids.
   */
  eligible(): readonly ResidentId[] {
    return this.ports.residents.list()
      .filter(view => view.state !== 'archived' && view.charter.heartbeat !== undefined && !switchedOff(view.charter))
      .map(view => view.id)
  }

  /**
   * Cadence for the duty source. A section that cannot resolve ends that resident's chain until the charter changes.
   * @param resident - resident whose next beat is armed.
   * @returns the cadence, or `undefined`.
   */
  cadence(resident: ResidentId): HeartbeatCadence | undefined {
    const view = this.ports.residents.get(resident)
    if (view === undefined) return undefined
    try {
      const spec = this.specOf(view)
      return spec === undefined ? undefined : { minutes: spec.intervalMinutes, jitterMinutes: spec.jitterMinutes }
    } catch (error: unknown) {
      this.warnOnce(`spec:${resident}:${view.charterRevision}`,
        `heartbeat: resident '${resident}' has no heartbeat until its charter is amended.`, error)
      return undefined
    }
  }

  /** Agenda provider for the duty source: every class in priority order, cut to `maxAgendaItems`, plus the daily reflect item. */
  readonly agenda: AgendaProvider = {
    name: 'heartbeat',
    collect: async (resident, now) => {
      // What the charter says to look after is work of its own: it reaches the model with no other agenda item.
      const view = this.ports.residents.get(resident)
      const own = view?.charter.duties.some(duty => duty.id === WORKS_ALONE_DUTY_ID) === true
      const checklist = own ? view.charter.heartbeat?.checklist ?? [] : []
      const collected: AgendaItem[] = checklist.map((entry, index) => ({ kind: 'watch', summary: entry, ref: `watch:${index + 1}` }))
      for (const item of collected) this.classes.set(item, 'check')
      for (const [agendaClass, providers] of this.agendas) {
        const items: AgendaItem[] = []
        for (const provider of providers) items.push(...await provider.collect(resident, now))
        if (agendaClass === 'reflect') items.push(...this.reflectItems(resident, now))
        for (const item of items) this.classes.set(item, agendaClass)
        collected.push(...items)
      }
      return collected.slice(0, this.options.maxAgendaItems)
    },
  }

  /** Ledger sink of the duty source: an empty agenda is a silent tick. */
  readonly ledger: HeartbeatLedger = {
    recordNoop: (resident, event) => {
      const at = event.occurredAt.getTime()
      this.breakers.recordSuccess(resident, at)
      this.enqueue(() => this.store(resident, {
        id: HeartbeatTickId(`${resident}:${at}`),
        at,
        state: 'nothing-to-report',
        reason: 'empty-agenda',
        agenda: countByClass([]),
      }))
      return Promise.resolve()
    },
  }

  /**
   * Decide before the agenda is built whether a beat may run, and record a deferral.
   * @param resident - resident that beats.
   * @param now - beat instant.
   * @returns the verdict for the duty source.
   */
  async gate(resident: ResidentId, now: Date): Promise<HeartbeatGateVerdict> {
    const view = this.ports.residents.get(resident)
    if (view === undefined || view.state === 'archived') return { run: false }
    const spec = this.specOf(view)
    if (spec === undefined) return { run: false }
    const defer = (reason: string, retryInMinutes?: number): HeartbeatGateVerdict => {
      this.recordEarly(resident, now, 'deferred', reason)
      return retryInMinutes === undefined ? { run: false } : { run: false, retryInMinutes }
    }
    if (this.proactivePaused) return defer('proactive-paused')
    const breaker = this.breakers.evaluate(resident, now.getTime())
    if (breaker.open && breaker.retryAt !== undefined) {
      const waitMinutes = Math.max(1 / 60, (breaker.retryAt - now.getTime()) / 60_000)
      return defer('circuit-open', waitMinutes)
    }
    const windows = evaluateWindows(spec, now)
    if (!windows.open) return defer(windows.reason, windows.retryInMinutes)
    const duty = heartbeatDuty(view.charter)
    if (duty === undefined) {
      this.warnOnce(`duty:${resident}:${view.charterRevision}`,
        `heartbeat: resident '${resident}' has a heartbeat section but no duty with a 'heartbeat' trigger; ticks cannot run.`)
      this.recordEarly(resident, now, 'misconfigured', 'no-heartbeat-duty')
      return { run: false }
    }
    const busy = await this.busyReason(view, duty)
    if (busy !== undefined) return defer(`busy:${busy}`)
    const budget = await this.idleBudget(resident)
    if (budget?.exhausted === true) {
      if (!budget.bounded) {
        this.warnOnce(`budget:${resident}:${view.charterRevision}`,
          `heartbeat: resident '${resident}' has no cost limit, token limit or plugin idle cap, so idle ticks never run.`)
      }
      return defer(budget.bounded ? 'idle-budget-exhausted' : 'no-idle-budget', minutesUntilNextDay(now, spec.timeZone))
    }
    return { run: true }
  }

  /**
   * Render the light context of a non-empty beat inside an isolated ephemeral scratchpad and remember its plan until the turn ends.
   * @param resident - resident that beats.
   * @param agenda - items collected by {@link agenda}.
   * @param now - beat instant.
   * @param why - what made the agent look: its schedule by default.
   * @returns the payload of the trigger event.
   */
  async compose(
    resident: ResidentId, agenda: readonly AgendaItem[], now: Date, why: LookReason = 'schedule',
  ): Promise<readonly ContentBlock[]> {
    const spec = this.requireSpec(resident)
    const items: ClassifiedItem[] = agenda.map(item => ({ item, agendaClass: this.classes.get(item) ?? 'check' }))
    const counts = countByClass(items)
    const local = localTime(now, spec.timeZone)
    const reflectDay = counts.reflect > 0 ? local.day : undefined
    this.eventBus.drainQueued(resident, this.options.maxAgendaItems)
    const { memory } = this.ports
    let notes: { content: string; untrusted: boolean } | undefined
    let bundle: Awaited<ReturnType<MemoryService['compile']>> | undefined
    if (memory !== undefined) {
      try {
        const found = await memory.latestNotes(resident, now)
        notes = found === undefined ? undefined : { content: found.content, untrusted: found.trust === 'untrusted' }
        bundle = await memory.compile({
          resident,
          text: [...spec.checklist, ...agenda.map(item => item.summary)].join('\n').slice(0, 2000),
          limit: this.options.memoryLimit,
          recordUse: false,
        }, { tokenBudget: this.options.contextTokenBudget, asOf: now })
      } catch (error: unknown) {
        this.ports.logger.warn(`heartbeat: tick context for resident '${resident}' has no memory this time.`, error)
      }
    }
    const at = now.getTime()
    const id = HeartbeatTickId(`${resident}:${at}`)
    const scratchpad = this.openScratchpad(id, resident, at)
    for (const entry of items) scratchpad.append('agenda', `[${entry.agendaClass}] ${entry.item.summary}`, at)
    this.plans.set(eventIdOf(resident, now), {
      id, resident, at, counts, reflectDay, scratchpad, firstSeq: undefined, sessionId: undefined, resolved: false,
    })
    return [{
      type: 'text',
      text: renderTickContext({
        now,
        why,
        spec,
        items,
        agendaClasses: this.agendaClasses(),
        notes,
        memory: bundle,
        notesMaxChars: this.options.notesMaxChars,
        previous: this.lastReport(resident),
        asked: this.ports.openQuestions?.(resident),
      }),
    }]
  }

  /** @inheritDoc */
  async runNow(
    resident: ResidentId, options: { readonly respectWindows?: boolean | undefined; readonly why?: LookReason | undefined } = {},
  ): Promise<RunNowResult> {
    const view = this.ports.residents.get(resident)
    const spec = view === undefined ? undefined : this.specOf(view)
    if (view === undefined || spec === undefined || heartbeatDuty(view.charter) === undefined) {
      return { started: false, reason: 'off' }
    }
    const now = this.ports.clock.now()
    if (options.respectWindows === true) {
      const verdict = await this.gate(resident, now)
      if (!verdict.run) return { started: false, reason: 'not-now' }
    } else if ([...this.plans.values()].some(plan => plan.resident === resident)) {
      return { started: false, reason: 'previous-tick-running' }
    }
    const agenda = await this.agenda.collect(resident, now)
    if (agenda.length === 0) return { started: false, reason: 'empty-agenda' }
    const event: TriggerEvent = {
      id: TriggerEventId(eventIdOf(resident, now)),
      kind: 'heartbeat',
      origin: { source: 'heartbeat', ref: resident },
      trust: 'internal',
      dedupeKey: JSON.stringify([resident, now.getTime()]),
      occurredAt: now,
      payload: await this.compose(resident, agenda, now, options.why ?? 'request'),
      targets: [resident],
      topicHint: this.options.topicHint,
    }
    const plan = this.plans.get(event.id)
    await this.dispatch(event)
    await this.settled()
    return plan?.sessionId === undefined
      ? { started: false, reason: plan?.refused ?? 'admission-error' }
      : { started: true, sessionId: plan.sessionId }
  }

  private lastReport(resident: ResidentId): string | undefined {
    return this.ticks(resident, { limit: Number.MAX_SAFE_INTEGER }).find(tick => tick.summary !== undefined)?.summary
  }

  /**
   * Deliver one emitted tick through duty admission and record what admission decided.
   * @param event - the tick event built by the duty source.
   */
  async dispatch(event: TriggerEvent): Promise<void> {
    const [resident] = event.targets ?? []
    const plan = this.plans.get(event.id)
    if (resident === undefined || plan === undefined) return
    let decision: AdmissionDecision
    try {
      decision = await this.ports.duties.deliver(event, { deferredRedelivery: 'caller' })
    } catch (error: unknown) {
      this.ports.logger.warn(`heartbeat: admission of the tick of resident '${resident}' failed.`, error)
      this.breakers.recordFailure(resident, this.ports.clock.now().getTime())
      this.fail(event.id, plan, 'dropped', 'admission-error')
      return
    }
    switch (decision.decision) {
      case 'activated':
      case 'coalesced':
        plan.sessionId = decision.sessionId
        if (plan.reflectDay !== undefined) {
          const day = plan.reflectDay
          this.enqueue(() => this.ports.domain.table('residents').put(resident, { lastReflectDay: day }))
        }
        this.enqueue(async () => {
          if (plan.resolved) return
          await this.store(resident, {
            id: plan.id, at: plan.at, state: 'dispatched', reason: decision.decision, agenda: plan.counts, sessionId: decision.sessionId,
          })
        })
        return
      case 'deferred':
        this.fail(event.id, plan, 'deferred', 'resident-quiet-hours')
        return
      case 'dropped':
        this.fail(event.id, plan, 'dropped', decision.reason)
        return
    }
  }

  /**
   * Fold one committed Session event: match tick triggers to their thread, pause conflicting background tasks on
   * interactive user messages, and resolve ticks when their turn ends.
   * @param session - Session that committed the event.
   * @param event - the committed event.
   */
  observe(session: Session, event: SessionEvent): void {
    if (event.type === 'user/message') {
      const { source } = event.data
      const plan = source.kind === 'duty-trigger' && source.eventId !== undefined ? this.plans.get(source.eventId) : undefined
      const isBackgroundSession = source.kind === 'duty-trigger'
        || session.id.startsWith('subagent:')
        || session.id.startsWith('bg-task:')
        || (session as { readonly origin?: string }).origin === 'subagent'
      if (isBackgroundSession) {
        this.ensureSessionAsyncTask(session, event.data.content, plan?.resident)
      }
      if (plan === undefined) {
        if (!isBackgroundSession) {
          this.tasks.interruptForUserActivity({ sessionId: session.id, note: 'user-activity' })
        }
        return
      }
      if (plan.resolved) return
      plan.sessionId = session.id
      plan.firstSeq ??= event.seq
      const watch = this.watches.get(session.id) ?? { plans: [], lastText: '' }
      watch.plans.push(plan)
      this.watches.set(session.id, watch)
      const { onWorkSession } = this.options
      // A Session refuses an append while it is publishing this event, so marking and naming it waits for the queue.
      if (onWorkSession !== undefined) this.enqueue(async () => { await onWorkSession(plan.resident, session) })
      return
    }
    const trackedTaskId = this.sessionTasks.get(session.id)
    if (trackedTaskId !== undefined) {
      this.advanceSessionAsyncTask(session.id, trackedTaskId, event)
    }
    const watch = this.watches.get(session.id)
    if (watch === undefined) return
    if (event.type === 'assistant/message') {
      watch.lastText = event.data.message.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n')
    } else if (event.type === 'turn/end') {
      this.watches.delete(session.id)
      this.resolveTurn(session, watch, event)
    }
  }

  private ensureSessionAsyncTask(
    session: Session,
    content: readonly ContentBlock[] | string,
    residentId?: ResidentId,
  ): void {
    if (this.sessionTasks.has(session.id)) return
    const rawText = typeof content === 'string'
      ? content
      : content.flatMap(block => block.type === 'text' ? [block.text] : []).join(' ')
    const view = residentId === undefined ? undefined : this.ports.residents.get(residentId)
    const firstLine = rawText.split('\n').map(line => line.trim()).find(Boolean) ?? 'Background task'
    const title = view === undefined ? firstLine.slice(0, 72) : lookTitle(view.name, view.charter.heartbeat?.checklist ?? [])
    try {
      const created = this.tasks.startAsyncTask({
        title,
        ...(residentId === undefined ? {} : { residentId }),
        sessionId: session.id,
        initialCheckpoint: { summary: title },
        autoResumeOnIdle: true,
      })
      this.sessionTasks.set(session.id, created.id)
    } catch (_error: unknown) {
      // Ignore malformed session-derived task registration without interrupting session observation.
    }
  }

  private advanceSessionAsyncTask(sessionId: SessionId, taskId: AsyncTaskId, event: SessionEvent): void {
    const task = this.tasks.getAsyncTask(taskId)
    if (task === undefined || task.state === 'completed' || task.state === 'cancelled' || task.state === 'failed') {
      this.sessionTasks.delete(sessionId)
      return
    }
    if (event.type === 'assistant/message') {
      const text = event.data.message.content.flatMap(block => block.type === 'text' ? [block.text] : []).join(' ').trim()
      if (text !== '' && !isSilentHeartbeatReply(text)) {
        try {
          this.tasks.checkpointTask(taskId, {
            expectedRevision: task.revision,
            summary: text.slice(0, 140),
            cursor: `seq:${event.seq}`,
          })
        } catch (_error: unknown) {
          // Concurrent state change skips stale checkpoint cleanly.
        }
      }
      return
    }
    if (event.type === 'turn/end') {
      this.sessionTasks.delete(sessionId)
      const reasonKind = event.data.reason.kind
      try {
        if (reasonKind === 'completed') {
          this.tasks.completeTask(taskId, task.latestCheckpoint?.summary ?? task.title)
        } else if (reasonKind === 'aborted') {
          this.tasks.pauseTask(taskId, 'turn-aborted')
        } else {
          this.tasks.cancelTask(taskId, `turn-${reasonKind}`)
        }
      } catch (_error: unknown) {
        // Terminal task state transitions are idempotent.
      }
    }
  }

  /**
   * Wait until every queued write has finished.
   * @returns resolution after the write queue drains.
   */
  settled(): Promise<void> {
    return this.queue
  }

  private resolveTurn(session: Session, watch: SessionWatch, end: SessionEvent<'turn/end'>): void {
    const completed = end.data.reason.kind === 'completed'
    const silent = completed && isSilentHeartbeatReply(watch.lastText)
    const text = watch.lastText.trim()
    const needsPerson = text.startsWith(NEEDS_PERSON_PREFIX)
    const summary = (needsPerson ? text.slice(NEEDS_PERSON_PREFIX.length) : text).trim().slice(0, SUMMARY_MAX_CHARS)
    const nowMs = this.ports.clock.now().getTime()
    for (const plan of watch.plans) {
      const last = this.lastReport(plan.resident)
      // A request the person closed unanswered counts as reported, also after other reports in between.
      const repeated = completed && !silent && ((last !== undefined && comparable(last) === comparable(summary))
        || (needsPerson && this.options.isDeclined?.(plan.resident, summary) === true))
      const quiet = silent || repeated
      const outcome: TickOutcome = !completed ? 'dropped' : quiet ? 'nothing-to-report' : 'reported'
      const reason = !completed ? `turn-${end.data.reason.kind}`
        : repeated ? 'already-reported' : silent ? 'model-acknowledged' : 'model-reported'
      plan.resolved = true
      if (watch.lastText.trim() !== '') plan.scratchpad.append('model-reply', watch.lastText, nowMs)
      if (silent) plan.scratchpad.append('suppression', 'silent-ack', nowMs)
      if (!completed) {
        plan.scratchpad.append('error', reason, nowMs)
        this.breakers.recordFailure(plan.resident, nowMs)
      } else {
        this.breakers.recordSuccess(plan.resident, nowMs)
        if (outcome === 'reported') this.breakers.recordNotification(plan.resident, nowMs)
      }
      this.closeScratchpad(plan.scratchpad, outcome, nowMs)
      this.enqueue(async () => {
        const record: HeartbeatTickRecord = {
          id: plan.id, residentId: plan.resident, at: plan.at, state: outcome, reason, agenda: plan.counts,
          sessionId: session.id, resolvedAt: this.ports.clock.now().getTime(),
          ...outcome === 'reported' ? { summary, needsPerson } : {},
        }
        await this.ports.domain.table('ticks').put(plan.id, record)
        session.append('heartbeat/tick', { tick: plan.id, at: plan.at, outcome, reason, agenda: plan.counts }, { ignorable: true })
        if (outcome === 'reported' && plan.reflectDay !== undefined) await this.recordRetrospective(session, plan, watch.lastText, end.seq)
        this.emitChange()
        if (outcome === 'reported' && needsPerson) await this.options.onNeedsPerson?.(plan.resident, summary, session.id)
      })
      this.dropPlan(plan)
    }
  }

  private async recordRetrospective(session: Session, plan: TickPlan, text: string, toSeq: number): Promise<void> {
    const { memory } = this.ports
    if (memory === undefined || plan.firstSeq === undefined) return
    try {
      await memory.recordEpisode({
        resident: plan.resident,
        session: session.id,
        fromSeq: plan.firstSeq,
        toSeq,
        summary: text.slice(0, this.options.episodeMaxChars),
        commitments: [],
        // The agenda that prompted the retrospective can carry untrusted text.
        trust: 'untrusted',
      })
    } catch (error: unknown) {
      this.ports.logger.warn(`heartbeat: the retrospective of resident '${plan.resident}' was not stored as an episode.`, error)
    }
  }

  private openScratchpad(tickId: HeartbeatTickId, resident: ResidentId, at: number): HeartbeatCycleScratchpad {
    this.scratchpadSeq += 1
    const pad = new HeartbeatCycleScratchpad(`scratchpad:${resident}:${at}:${this.scratchpadSeq}`, tickId, resident, at)
    this.openScratchpads.set(pad.id, pad)
    this.emitChange()
    return pad
  }

  private closeScratchpad(pad: HeartbeatCycleScratchpad, outcome: TickOutcome, at: number): HeartbeatCycleScratchpadSnapshot {
    const snapshot = pad.close(outcome, at)
    this.openScratchpads.delete(pad.id)
    this.latestScratchpad = snapshot
    this.lastScratchpadByResident.set(pad.residentId, snapshot)
    this.emitChange()
    return snapshot
  }

  private emitChange(): void {
    for (const listener of this.listeners) {
      try {
        listener()
      } catch (_error: unknown) {
        // An observer listener failure must not disrupt heartbeat scheduling or persistence.
      }
    }
  }

  private dropPlan(plan: TickPlan): void {
    for (const [key, candidate] of this.plans) if (candidate === plan) this.plans.delete(key)
  }

  private fail(eventId: string, plan: TickPlan, outcome: 'deferred' | 'dropped', reason: string): void {
    plan.resolved = true
    plan.refused = reason
    this.plans.delete(eventId)
    const nowMs = this.ports.clock.now().getTime()
    plan.scratchpad.append('error', reason, nowMs)
    this.closeScratchpad(plan.scratchpad, outcome, nowMs)
    this.enqueue(() => this.store(plan.resident, { id: plan.id, at: plan.at, state: outcome, reason, agenda: plan.counts }))
  }

  private recordEarly(resident: ResidentId, now: Date, state: TickOutcome, reason: string): void {
    this.enqueue(() => this.store(resident, {
      id: HeartbeatTickId(`${resident}:${now.getTime()}`), at: now.getTime(), state, reason, agenda: countByClass([]),
    }))
  }

  private async store(
    resident: ResidentId, row: Omit<HeartbeatTickRecord, 'residentId' | 'resolvedAt'> & { readonly resolvedAt?: number },
  ): Promise<void> {
    const resolvedAt = row.state === 'dispatched' ? undefined : this.ports.clock.now().getTime()
    await this.ports.domain.table('ticks').put(row.id, { ...row, residentId: resident, ...resolvedAt === undefined ? {} : { resolvedAt } })
    await this.prune()
    this.emitChange()
  }

  private async prune(): Promise<void> {
    const now = this.ports.clock.now().getTime()
    if (now - this.lastPruneAt < PRUNE_INTERVAL_MS) return
    this.lastPruneAt = now
    const cutoff = now - this.options.retentionDays * 86_400_000
    const table = this.ports.domain.table('ticks')
    for (const [key, record] of table.entries()) if (record.at < cutoff && record.state !== 'dispatched') await table.delete(key)
  }

  private enqueue(work: () => Promise<unknown>): void {
    this.queue = this.queue.then(work).then(() => undefined, (error: unknown) => {
      this.ports.logger.warn('heartbeat: a tick record was not written; the heartbeat log is incomplete.', error)
    })
  }

  private reflectItems(resident: ResidentId, now: Date): AgendaItem[] {
    const spec = this.spec(resident)
    if (spec === undefined) return []
    const local = localTime(now, spec.timeZone)
    if (local.minutes < clockMinutes(this.options.reflectAfter)) return []
    if (this.ports.domain.table('residents').get(resident)?.lastReflectDay === local.day) return []
    return [{
      kind: 'daily-retrospective',
      summary: 'Summarize today in a short retrospective, and propose checklist changes through a charter proposal if the checklist no longer fits.',
      ref: `reflect:${local.day}`,
    }]
  }

  private async busyReason(view: ResidentView, duty: DutySpec): Promise<string | undefined> {
    const topic = this.heartbeatTopic(duty)
    const openWork = this.ports.residents.threads(view.id)
      // A thread stays open long after its last turn; only a running one is work a beat would interrupt.
      .some(thread => thread.state === 'open' && thread.kind === 'work' && thread.topicKey !== topic
        && (this.ports.isWorking?.(thread.sessionId) ?? true))
    if (openWork) return 'open-work-thread'
    if (this.ports.duties.pendingTopics(view.id).some(pending => pending !== topic)) return 'queued-duty'
    if ([...this.plans.values()].some(plan => plan.resident === view.id)) return 'previous-tick-running'
    for (const probe of this.probes) if (await probe.isBusy(view.id)) return probe.name
    return undefined
  }

  private heartbeatTopic(duty: DutySpec): TopicKey {
    const probe: TriggerEvent = {
      id: TriggerEventId('probe'),
      kind: 'heartbeat',
      origin: { source: 'heartbeat' },
      trust: 'internal',
      dedupeKey: 'probe',
      occurredAt: new Date(0),
      payload: [],
      topicHint: this.options.topicHint,
    }
    return deriveTopicKey(duty.topicKey.template, probe, duty.id)
  }

  private specOf(view: ResidentView): HeartbeatSpec | undefined {
    const section = view.charter.heartbeat
    return view.state === 'archived' || section === undefined ? undefined : resolveHeartbeatSpec(section, this.options.defaults)
  }

  private requireSpec(resident: ResidentId): HeartbeatSpec {
    const spec = this.spec(resident)
    if (spec === undefined) throw new HeartbeatError(`resident '${resident}' has no heartbeat`, 'HEARTBEAT_INVALID_SPEC')
    return spec
  }

  private warnOnce(key: string, message: string, error?: unknown): void {
    if (this.warned.has(key)) return
    this.warned.add(key)
    this.ports.logger.warn(message, error)
  }
}

/**
 * Find the duty that runs a resident's ticks.
 * @param charter - the resident's charter.
 * @returns the "Works on its own" duty if the charter has one, else the first duty; only with a `heartbeat` trigger.
 */
export function heartbeatDuty(charter: Charter): DutySpec | undefined {
  // The person's switch and limits govern: a role duty must not take the beat in their place.
  const own = charter.duties.find(duty => duty.id === WORKS_ALONE_DUTY_ID)
  return (own === undefined ? charter.duties : [own]).find(duty => duty.triggers.some(trigger => trigger.kind === 'heartbeat'))
}

/**
 * Mint the event id that the duty heartbeat source gives a beat.
 * @param resident - resident that beats.
 * @param now - beat instant.
 * @returns the event id.
 */
export function eventIdOf(resident: ResidentId, now: Date): string {
  return `${HEARTBEAT_EVENT_PREFIX}${resident}:${now.getTime()}`
}
