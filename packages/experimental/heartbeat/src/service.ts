/**
 * Heartbeat service: gates ticks, builds the agenda and light context, dispatches ticks through duty admission,
 * and resolves each tick when its turn ends.
 * @module @moonweaveai/cantilune-experimental-heartbeat/service
 */

import type { ContentBlock } from '@moonweaveai/cantilune-llm'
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
} from '@moonweaveai/cantilune-experimental-duty'
import type { MemoryService } from '@moonweaveai/cantilune-experimental-memory'
import type { Charter, DutySpec, ResidentId, TopicKey } from '@moonweaveai/cantilune-experimental-resident/types'
import type { ResidentService, ResidentView } from '@moonweaveai/cantilune-experimental-resident'
import type { Session, SessionEvent, SessionId } from '@moonweaveai/cantilune-session'
import type { Domain } from '@moonweaveai/cantilune-storage-domain'
import type { Clock } from '@moonweaveai/cantilune-util-time'
import { HEARTBEAT_EVENT_PREFIX, idleAllowance, idleSpend, isExhausted } from './budget.ts'
import { countByClass, renderTickContext, type ClassifiedItem } from './context.ts'
import { HeartbeatError } from './errors.ts'
import { DEFAULT_AGENDA_CLASSES, HeartbeatTickId, NOTHING_TO_REPORT, isValidAgendaClass, type AgendaClass } from './ids.ts'
import { resolveHeartbeatSpec, type HeartbeatDefaults } from './resolve.ts'
import { clockMinutes, evaluateWindows, localDayStart, localTime, minutesUntilNextDay } from './schedule.ts'
import type { heartbeatDomainSpec } from './schema.ts'
import './session-events.ts'
import type {
  AgendaCounts,
  BusyProbe,
  HeartbeatService,
  HeartbeatSpec,
  HeartbeatTickRange,
  HeartbeatTickRecord,
  IdleBudgetStatus,
  TickOutcome,
} from './types.ts'

/** Operations of other services that the heartbeat service uses; tests pass narrower fakes. */
export interface HeartbeatPorts {
  readonly clock: Clock
  readonly residents: Pick<ResidentService, 'get' | 'list' | 'threads'>
  readonly duties: Pick<DutyService, 'deliver' | 'ledger' | 'pendingTopics'>
  /** Absent when no memory service is mounted; ticks then carry no notes or memory. */
  readonly memory: Pick<MemoryService, 'compile' | 'latestNotes' | 'recordEpisode'> | undefined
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
}

/** Pending knowledge about one dispatched event, kept from the compose step until the turn ends. */
interface TickPlan {
  readonly id: HeartbeatTickId
  readonly resident: ResidentId
  readonly at: number
  readonly counts: AgendaCounts
  readonly reflectDay: string | undefined
  firstSeq: number | undefined
  sessionId: SessionId | undefined
  resolved: boolean
}

interface SessionWatch {
  plans: TickPlan[]
  lastText: string
}

const PRUNE_INTERVAL_MS = 6 * 3_600_000

/** Implementation of `ctx.heartbeat` and the duty-source hooks that drive it. */
export class HeartbeatServiceImpl implements HeartbeatService {
  private readonly agendas = new Map<AgendaClass, Set<AgendaProvider>>(DEFAULT_AGENDA_CLASSES.map(name => [name, new Set()]))
  private readonly probes = new Set<BusyProbe>()
  private readonly plans = new Map<string, TickPlan>()
  private readonly watches = new Map<SessionId, SessionWatch>()
  private readonly classes = new WeakMap<AgendaItem, AgendaClass>()
  private readonly warned = new Set<string>()
  private queue: Promise<void> = Promise.resolve()
  private lastPruneAt = 0

  /**
   * @param ports - services the heartbeat reads and calls.
   * @param options - validated settings.
   */
  constructor(private readonly ports: HeartbeatPorts, private readonly options: HeartbeatServiceOptions) {
    for (const customClass of options.customAgendaClasses ?? []) {
      this.registerAgendaClass(customClass)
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

  /**
   * List the residents that run a heartbeat: active ones whose charter has a `heartbeat` section.
   * @returns resident ids.
   */
  eligible(): readonly ResidentId[] {
    return this.ports.residents.list()
      .filter(view => view.state !== 'archived' && view.charter.heartbeat !== undefined)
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
      this.warnOnce(`spec:${resident}:${view.charterRevision}`, `heartbeat: resident '${resident}' has no heartbeat until its charter is amended.`, error)
      return undefined
    }
  }

  /** Agenda provider for the duty source: every class in priority order, cut to `maxAgendaItems`, plus the daily reflect item. */
  readonly agenda: AgendaProvider = {
    name: 'heartbeat',
    collect: async (resident, now) => {
      const collected: AgendaItem[] = []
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
      this.enqueue(() => this.store(resident, {
        id: HeartbeatTickId(`${resident}:${event.occurredAt.getTime()}`),
        at: event.occurredAt.getTime(),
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
   * Render the light context of a non-empty beat and remember its plan until the turn ends.
   * @param resident - resident that beats.
   * @param agenda - items collected by {@link agenda}.
   * @param now - beat instant.
   * @returns the payload of the trigger event.
   */
  async compose(resident: ResidentId, agenda: readonly AgendaItem[], now: Date): Promise<readonly ContentBlock[]> {
    const spec = this.requireSpec(resident)
    const items: ClassifiedItem[] = agenda.map(item => ({ item, agendaClass: this.classes.get(item) ?? 'check' }))
    const counts = countByClass(items)
    const local = localTime(now, spec.timeZone)
    const reflectDay = counts.reflect > 0 ? local.day : undefined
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
    const id = HeartbeatTickId(`${resident}:${now.getTime()}`)
    this.plans.set(eventIdOf(resident, now), {
      id, resident, at: now.getTime(), counts, reflectDay, firstSeq: undefined, sessionId: undefined, resolved: false,
    })
    return [{
      type: 'text',
      text: renderTickContext({
        now,
        spec,
        items,
        agendaClasses: this.agendaClasses(),
        notes,
        memory: bundle,
        notesMaxChars: this.options.notesMaxChars,
      }),
    }]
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
   * Fold one committed Session event: match tick triggers to their thread, then resolve them when the turn ends.
   * @param session - Session that committed the event.
   * @param event - the committed event.
   */
  observe(session: Session, event: SessionEvent): void {
    if (event.type === 'user/message') {
      const { source } = event.data
      const plan = source.kind === 'duty-trigger' && source.eventId !== undefined ? this.plans.get(source.eventId) : undefined
      if (plan === undefined || plan.resolved) return
      plan.sessionId = session.id
      plan.firstSeq ??= event.seq
      const watch = this.watches.get(session.id) ?? { plans: [], lastText: '' }
      watch.plans.push(plan)
      this.watches.set(session.id, watch)
      return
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

  /**
   * Wait until every queued write has finished.
   * @returns resolution after the write queue drains.
   */
  settled(): Promise<void> {
    return this.queue
  }

  private resolveTurn(session: Session, watch: SessionWatch, end: SessionEvent<'turn/end'>): void {
    const completed = end.data.reason.kind === 'completed'
    const silent = completed && watch.lastText.trim() === NOTHING_TO_REPORT
    const outcome: TickOutcome = !completed ? 'dropped' : silent ? 'nothing-to-report' : 'reported'
    const reason = completed ? (silent ? 'model-acknowledged' : 'model-reported') : `turn-${end.data.reason.kind}`
    for (const plan of watch.plans) {
      plan.resolved = true
      this.enqueue(async () => {
        const record: HeartbeatTickRecord = {
          id: plan.id, residentId: plan.resident, at: plan.at, state: outcome, reason, agenda: plan.counts,
          sessionId: session.id, resolvedAt: this.ports.clock.now().getTime(),
        }
        await this.ports.domain.table('ticks').put(plan.id, record)
        session.append('heartbeat/tick', { tick: plan.id, at: plan.at, outcome, reason, agenda: plan.counts }, { ignorable: true })
        if (outcome === 'reported' && plan.reflectDay !== undefined) await this.recordRetrospective(session, plan, watch.lastText, end.seq)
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

  private dropPlan(plan: TickPlan): void {
    for (const [key, candidate] of this.plans) if (candidate === plan) this.plans.delete(key)
  }

  private fail(eventId: string, plan: TickPlan, outcome: 'deferred' | 'dropped', reason: string): void {
    plan.resolved = true
    this.plans.delete(eventId)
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
      .some(thread => thread.state === 'open' && thread.kind === 'work' && thread.topicKey !== topic)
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
 * @returns the first duty with a `heartbeat` trigger, or `undefined`.
 */
export function heartbeatDuty(charter: Charter): DutySpec | undefined {
  return charter.duties.find(duty => duty.triggers.some(trigger => trigger.kind === 'heartbeat'))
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
