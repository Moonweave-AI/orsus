/**
 * Duty admission service: orchestration of trigger sources, 6-stage admission
 * pipeline, durable ledger, and pause management.
 * @module @moonweaveai/orsus-experimental-duty/service
 */

import { randomUUID } from 'node:crypto'
import type { Context } from '@moonweaveai/cordis'
import type { Domain } from '@moonweaveai/orsus-storage-domain'
import type { Agent } from '@moonweaveai/orsus-agent'
import { brandString } from '@moonweaveai/orsus-brand'
import type { UserMessage } from '@moonweaveai/orsus-llm'
import type { Session, SessionEvent, SessionId } from '@moonweaveai/orsus-session'
import type { Clock, TimerHandle } from '@moonweaveai/orsus-util-time'
import { classifyTopicKey, residentBindingForSession, type ResidentService } from '@moonweaveai/orsus-experimental-resident'
import type { MemoryService } from '@moonweaveai/orsus-experimental-memory'
import { TopicKey, type AutonomyLevel, type Charter, type DutyId, type MemberRef, type ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import { DutyError } from './errors.ts'
import { AUTOMATION_ROUTE_ID, currentDutyOf, routeTriggerEvent, type CandidateDuty } from './routing.ts'
import { evaluateDirectMessageRule, evaluateRuleFilter, type DutyRuleState, type RuleFilterResult } from './rule-filter.ts'
import { evaluateAdmissionCheck, type AdmissionCheckResult } from './admission.ts'
import { carriesOwnContext, deriveTopicKey, executeAdmission, queueOnThread, recallForThread } from './execution.ts'
import { pauseTargetKey, type dutyDomainSpec } from './schema.ts'
import { TurnUsageFold } from './usage.ts'
import { withAdmissionTrust } from './trust.ts'
import type { SocialAttentionGateDelegate } from './interruption-types.ts'
import type {
  AdmissionDecision, AdmittedTrigger, DirectMessage, DirectMessageDecision, DirectMessageDropped, DropReason, DroppedDecision,
  DutyAdmissionHook, DutyDeliveryOptions, DutyLedgerRange, DutyLedgerRecord, DutyTurnUsage, DutyUserActivity,
  DutyLifecycleAdmission, DutyService, PauseTarget, StageRecord, StoredPauseRecord, TriageDecision, TriageHandler,
  TriggerEvent, TriggerLimitBinding, TriggerPrincipalId, TriggerSource,
} from './types.ts'

/** Options supplied when constructing the duty service. */
export interface DutyServiceOptions {
  /** Clock port for time queries and timers. */
  readonly clock: Clock
  /** Maximum activations permitted globally per day. */
  readonly globalDailyActivationCap: number
  /** Maximum direct messages one resident takes per UTC day. */
  readonly directMessagesPerDay: number
  /** Maximum automation runs one resident takes per UTC day through the built-in automation route. */
  readonly automationRunsPerDay: number
  /** Maximum concurrent open work threads per resident. */
  readonly maxConcurrentThreads: number
  /** Maximum memory recall items injected into newly activated threads. */
  readonly memoryRecallLimit: number
  /** Time memory recall may delay a turn before it starts without recalled memory. */
  readonly memoryRecallBudgetMs: number
  /** Days to retain duty ledger entries before pruning. */
  readonly ledgerRetentionDays: number
  /**
   * Installs a trigger ceiling on the resident Session.
   * @param session - the thread Session.
   * @param limits - ceilings from the trigger and the duty.
   * @returns whether the ceiling is installed.
   */
  readonly triggerLimits: (session: Agent['session'], limits: TriggerLimitBinding) => boolean
  /**
   * Verify whether a trigger principal holds active owner standing for the target resident's Space.
   * Omit to fail closed (`false`).
   * @param principal - branded principal id from a `chat` or `owner` trigger event.
   * @param spaceId - Space id of the routed resident's persona page.
   * @returns true only when the principal is a verified active owner.
   */
  readonly isOwnerPrincipal?: ((principal: TriggerPrincipalId, spaceId: string) => boolean) | undefined
}

/** An activation charged provisionally until its trigger reaches the Agent. */
interface PendingActivation {
  readonly residentId: ResidentId
  /** Absent for the direct-message route, so no duty rule counts it. */
  readonly dutyId?: DutyId | undefined
  readonly dedupeKey: string
  readonly topicKey: TopicKey
  readonly dayKey: string
}

interface ExecutionRefused {
  readonly stage: 'execute'
  readonly reason: DroppedDecision['reason']
  readonly message?: string | undefined
}

type ExecutionWithheld =
  | ExecutionRefused
  | { readonly stage: 'rule-filter'; readonly rule: Exclude<RuleFilterResult, { outcome: 'pass' }> }

/** Withholds a delivery whose caller cancelled it while it was being admitted. */
function cancelledDelivery(signal: AbortSignal | undefined): ExecutionRefused | undefined {
  return signal?.aborted === true
    ? { stage: 'execute', reason: 'lifecycle', message: 'The delivery was cancelled before the turn started.' }
    : undefined
}

/** Implementation of the duty service and admission pipeline. */
export class DutyServiceImpl implements DutyService, DutyRuleState {
  private readonly sources = new Set<TriggerSource>()
  private readonly lifecycleAdmissions: DutyLifecycleAdmission[] = []
  private readonly lastDedupe = new Map<string, number>()
  private readonly lastActivation = new Map<string, number>()
  private readonly dailyActivations = new Map<string, number>()
  private readonly globalDailyActivations = new Map<string, number>()
  private readonly pendingActivations = new Set<PendingActivation>()
  private readonly admissionHooks = new Set<DutyAdmissionHook>()
  private readonly admissionTails = new Map<string, Promise<void>>()
  private readonly turnUsage = new TurnUsageFold()
  /** Orders the read and write that add one turn's usage to a ledger row. */
  private usageWrites: Promise<void> = Promise.resolve()
  private readonly deferredTimers = new Map<string, TimerHandle>()
  private readonly deliveries = new Set<Promise<unknown>>()
  /** Direct messages already queued, keyed by resident and message id. */
  private readonly directDelivered = new Set<string>()
  /** Direct messages queued per resident and UTC day. */
  private readonly directDaily = new Map<string, number>()
  private closed = false
  private triageHandler?: TriageHandler | undefined
  private canonicalGate?: SocialAttentionGateDelegate | undefined
  private readonly userActivityListeners = new Set<(activity: DutyUserActivity) => void>()

  /**
   * @param ctx - Cordis Context owning this service.
   * @param domain - storage domain for duty_ledger and paused_targets.
   * @param residents - resident service.
   * @param options - configured limits and clock.
   * @param memory - optional memory service.
   * @param defaultTriageHandler - production triage worker used unless overridden.
   */
  constructor(
    private readonly ctx: Context,
    private readonly domain: Domain<typeof dutyDomainSpec>,
    private readonly residents: ResidentService,
    private readonly options: DutyServiceOptions,
    private readonly memory?: MemoryService,
    private readonly defaultTriageHandler?: TriageHandler,
  ) {
    this.restoreActivationCounts()
  }

  /** Count today's admitted deliveries from the ledger, so daily limits hold across a restart. */
  private restoreActivationCounts(): void {
    const dayKey = this.options.clock.now().toISOString().slice(0, 10)
    for (const [, record] of this.domain.table('ledger').entries()) {
      const { decision, residentId, dutyId, createdAt } = record
      if (decision.decision !== 'activated' && decision.decision !== 'coalesced') continue
      if (residentId === undefined || dutyId === undefined || new Date(createdAt).toISOString().slice(0, 10) !== dayKey) continue
      const key = `${residentId}:${dutyId}:${dayKey}`
      this.dailyActivations.set(key, (this.dailyActivations.get(key) ?? 0) + 1)
      this.globalDailyActivations.set(dayKey, (this.globalDailyActivations.get(dayKey) ?? 0) + 1)
    }
  }

  /** Stop intake and cancel pending redelivery timers. */
  dispose(): void {
    this.closed = true
    this.lifecycleAdmissions.length = 0
    for (const timer of this.deferredTimers.values()) {
      this.options.clock.clearTimeout(timer)
    }
    this.deferredTimers.clear()
    this.sources.clear()
  }

  /** Wait for accepted deliveries and observed turn usage to finish their ledger writes before closing storage. */
  async drain(): Promise<void> {
    await Promise.allSettled(this.deliveries)
    await this.usageWrites
  }

  /**
   * Record the usage a committed Session event reports on the delivery that its work thread is serving.
   * Sessions outside a thread that a delivery reached are ignored. A failed write is logged; the daily token
   * limit and the spending rate then miss that turn until a later sample of it is stored.
   * @param session - Session that committed the event.
   * @param event - committed event.
   * @returns after the write settles, or immediately when the event reports nothing.
   */
  observeUsage(session: Session, event: SessionEvent): Promise<void> {
    if (this.closed) return Promise.resolve()
    if (event.type === 'turn/end') this.turnUsage.forget(session.id)
    const usage = this.turnUsage.observe(session.id, event)
    if (usage === undefined) return Promise.resolve()
    // A turn can report usage before the delivery that queued it has written its row.
    const delivering = [...this.deliveries]
    this.usageWrites = this.usageWrites.then(async () => {
      await Promise.allSettled(delivering)
      await this.storeUsage(session, usage)
    }).catch((error: unknown) => {
      this.ctx.logger.error(`duty: usage of session '${usage.sessionId}' turn ${usage.turn} was not recorded; `
        + 'the daily token limit and the spending rate do not include it.', error)
    })
    return this.usageWrites
  }

  /** @inheritDoc */
  pendingTopics(resident: ResidentId): readonly TopicKey[] {
    return [...this.pendingActivations].filter(pending => pending.residentId === resident).map(pending => pending.topicKey)
  }

  /** @inheritDoc */
  usageSince(resident: ResidentId, since: Date): Promise<readonly DutyTurnUsage[]> {
    const results: DutyTurnUsage[] = []
    for (const [, record] of this.domain.table('ledger').entries()) {
      if (record.residentId !== resident) continue
      for (const usage of record.usage ?? []) if (usage.at >= since.getTime()) results.push(usage)
    }
    return Promise.resolve(results)
  }

  private async storeUsage(session: Session, usage: DutyTurnUsage): Promise<void> {
    const bindings = this.ctx.get('residentBindings')
    const threadId: SessionId = bindings === undefined ? session.id
      : residentBindingForSession(bindings, session, id => this.ctx.get('sessions')?.get(id))?.sessionId ?? session.id
    const table = this.domain.table('ledger')
    const sameTurn = (other: DutyTurnUsage) => other.sessionId === usage.sessionId && other.turn === usage.turn
    let latest: DutyLedgerRecord | undefined
    let charged: DutyLedgerRecord | undefined
    for (const [, record] of table.entries()) {
      const { decision } = record
      if ((decision.decision !== 'activated' && decision.decision !== 'coalesced') || decision.sessionId !== threadId) continue
      if (record.usage?.some(sameTurn)) charged = record
      if (latest === undefined || record.createdAt >= latest.createdAt) latest = record
    }
    const row = charged ?? latest
    if (row === undefined) return
    const turns = [...(row.usage ?? []).filter(other => !sameTurn(other)), usage]
    const fees = turns.flatMap(turn => turn.costUsd === undefined ? [] : [turn.costUsd])
    await table.put(row.id, {
      ...row, usage: turns, ...fees.length === 0 ? {} : { cost: fees.reduce((sum, fee) => sum + fee, 0) },
    })
  }

  private tokensUsed(residentId: ResidentId, dayKey: string): number {
    let tokens = 0
    for (const [, record] of this.domain.table('ledger').entries()) {
      if (record.residentId !== residentId) continue
      for (const usage of record.usage ?? []) {
        if (new Date(usage.at).toISOString().startsWith(dayKey)) tokens += usage.tokens
      }
    }
    return tokens
  }

  // --- DutyRuleState interface methods ---

  automationUseToday(resident: ResidentId): { readonly used: number; readonly limit: number; readonly own?: true } | undefined {
    const dayKey = this.options.clock.now().toISOString().slice(0, 10)
    // A charter duty for automations takes the runs instead of the built-in route, under its own limit.
    const duty = this.readResident(resident).resident?.charter.duties
      .find(spec => spec.triggers.some(trigger => trigger.kind === 'automation'))
    if (duty === undefined) {
      return { used: this.dailyActivationsFor(resident, AUTOMATION_ROUTE_ID, dayKey), limit: this.options.automationRunsPerDay }
    }
    // A duty without a daily limit has no number to show.
    if (duty.maxActivationsPerDay <= 0) return undefined
    return { used: this.dailyActivationsFor(resident, duty.id, dayKey), limit: duty.maxActivationsPerDay, own: true }
  }

  getLastDedupe(residentId: ResidentId, dutyId: DutyId, dedupeKey: string): number | undefined {
    return this.lastDedupeFor(residentId, dutyId, dedupeKey)
  }

  private lastDedupeFor(residentId: ResidentId, dutyId: DutyId, dedupeKey: string, excluded?: PendingActivation): number | undefined {
    for (const pending of this.pendingActivations) {
      if (pending !== excluded && pending.residentId === residentId && pending.dutyId === dutyId && pending.dedupeKey === dedupeKey) {
        return this.options.clock.now().getTime()
      }
    }
    return this.lastDedupe.get(`${residentId}:${dutyId}:${dedupeKey}`)
  }

  getLastActivation(residentId: ResidentId, dutyId: DutyId): number | undefined {
    return this.lastActivationFor(residentId, dutyId)
  }

  private lastActivationFor(residentId: ResidentId, dutyId: DutyId, excluded?: PendingActivation): number | undefined {
    for (const pending of this.pendingActivations) {
      if (pending !== excluded && pending.residentId === residentId && pending.dutyId === dutyId) return this.options.clock.now().getTime()
    }
    return this.lastActivation.get(`${residentId}:${dutyId}`)
  }

  getDailyActivations(residentId: ResidentId, dutyId: DutyId, dayKey: string): number {
    return this.dailyActivationsFor(residentId, dutyId, dayKey)
  }

  private dailyActivationsFor(residentId: ResidentId, dutyId: DutyId, dayKey: string, excluded?: PendingActivation): number {
    let count = this.dailyActivations.get(`${residentId}:${dutyId}:${dayKey}`) ?? 0
    for (const pending of this.pendingActivations) {
      if (pending !== excluded && pending.residentId === residentId && pending.dutyId === dutyId && pending.dayKey === dayKey) count++
    }
    return count
  }

  getGlobalDailyActivations(dayKey: string): number {
    return this.globalDailyActivationsFor(dayKey)
  }

  private globalDailyActivationsFor(dayKey: string, excluded?: PendingActivation): number {
    let count = this.globalDailyActivations.get(dayKey) ?? 0
    for (const pending of this.pendingActivations) {
      if (pending !== excluded && pending.dayKey === dayKey) count++
    }
    return count
  }

  /** Keep the original day reservation through midnight and omit it from its own recheck. */
  private ruleStateExcept(pending: PendingActivation): DutyRuleState {
    return {
      getLastDedupe: (residentId, dutyId, dedupeKey) => this.lastDedupeFor(residentId, dutyId, dedupeKey, pending),
      getLastActivation: (residentId, dutyId) => this.lastActivationFor(residentId, dutyId, pending),
      getDailyActivations: (residentId, dutyId) => this.dailyActivationsFor(residentId, dutyId, pending.dayKey, pending),
      getGlobalDailyActivations: () => this.globalDailyActivationsFor(pending.dayKey, pending),
    }
  }

  private checkAdmission(
    residentId: ResidentId, charter: Charter, topicKey: TopicKey, dayKey: string, excluded?: PendingActivation,
    triggerBudget?: number,
  ): AdmissionCheckResult {
    const pendingTopics = new Set<TopicKey>()
    for (const pending of this.pendingActivations) {
      if (pending !== excluded && pending.residentId === residentId) pendingTopics.add(pending.topicKey)
    }
    return evaluateAdmissionCheck(
      residentId, charter, id => this.isPaused(id), this.residents, this.options.maxConcurrentThreads,
      charter.budget.dailyTokenLimit === undefined ? 0 : this.tokensUsed(residentId, dayKey),
      { topicKey, pendingTopics }, triggerBudget, sessionId => this.isWorking(sessionId),
    )
  }

  /** Whether a thread's Agent is live and working; without the agents service every open thread counts. */
  private isWorking(sessionId: Agent['id']): boolean {
    const agents = this.ctx.get('agents')
    if (agents === undefined) return true
    const agent = agents.get(sessionId)
    return agent !== undefined && agent.status !== 'idle'
  }

  private recordDedupe(residentId: ResidentId, dutyId: DutyId, dedupeKey: string, timeMs: number): void {
    this.lastDedupe.set(`${residentId}:${dutyId}:${dedupeKey}`, timeMs)
  }

  private recordActivation(residentId: ResidentId, dutyId: DutyId, timeMs: number, dayKey: string): void {
    this.lastActivation.set(`${residentId}:${dutyId}`, timeMs)
    const dutyDayKey = `${residentId}:${dutyId}:${dayKey}`
    this.dailyActivations.set(dutyDayKey, (this.dailyActivations.get(dutyDayKey) ?? 0) + 1)
    this.globalDailyActivations.set(dayKey, (this.globalDailyActivations.get(dayKey) ?? 0) + 1)
  }

  // --- Public DutyService methods ---

  registerSource(source: TriggerSource): () => void {
    if (this.sources.has(source)) {
      throw new DutyError(`Trigger source '${source.kind}' is already registered`, 'DUTY_SOURCE_EXISTS')
    }
    this.sources.add(source)

    const stop = source.start((event) => {
      void this.deliver(event)
    })

    const dispose = this.ctx.effect(() => () => {
      this.sources.delete(source)
      stop()
    }, `duty.source.${source.kind}`)

    return () => {
      void dispose()
    }
  }

  setTriageHandler(handler?: TriageHandler): void {
    this.triageHandler = handler
  }

  /** @inheritDoc */
  registerLifecycleAdmission(check: DutyLifecycleAdmission): () => void {
    if (this.closed) throw new DutyError('Duty admission is shutting down.', 'DUTY_CLOSED')
    this.lifecycleAdmissions.push(check)
    return () => {
      const index = this.lifecycleAdmissions.indexOf(check)
      if (index !== -1) this.lifecycleAdmissions.splice(index, 1)
    }
  }

  beforeDelivery(hook: DutyAdmissionHook): () => void {
    this.admissionHooks.add(hook)
    return () => { this.admissionHooks.delete(hook) }
  }

  /** @inheritDoc */
  setInterruptGate(gate: SocialAttentionGateDelegate): () => void {
    this.canonicalGate = gate
    return () => {
      if (this.canonicalGate === gate) this.canonicalGate = undefined
    }
  }

  /** @inheritDoc */
  interruptGate(): SocialAttentionGateDelegate | undefined {
    return this.canonicalGate
  }

  /** @inheritDoc */
  onUserActivity(listener: (activity: DutyUserActivity) => void): () => void {
    this.userActivityListeners.add(listener)
    return () => { this.userActivityListeners.delete(listener) }
  }

  private emitUserActivity(activity: DutyUserActivity): void {
    for (const listener of this.userActivityListeners) {
      try {
        listener(activity)
      } catch (_error: unknown) {
        // User activity listener failures must never block message admission.
      }
    }
  }

  private mirrorToProactiveBus(event: TriggerEvent): void {
    const heartbeat = (this.ctx as {
      get(key: 'heartbeat'): {
        enqueueEvent?(input: {
          readonly source: 'message' | 'heartbeat' | 'cron' | 'hook' | 'webhook'
          readonly sourceName: string
          readonly kind: string
          readonly summary: string
          readonly priority?: 'low' | 'normal' | 'high' | 'urgent'
          readonly residentId?: ResidentId
          readonly dedupeKey?: string
          readonly occurredAt?: number
        }): Promise<unknown>
      } | undefined
    }).get('heartbeat')
    if (heartbeat === undefined || typeof heartbeat.enqueueEvent !== 'function') return
    const sourceMap: Readonly<Record<TriggerEvent['kind'], 'message' | 'heartbeat' | 'cron' | 'hook' | 'webhook'>> = {
      chat: 'message',
      owner: 'message',
      heartbeat: 'heartbeat',
      schedule: 'cron',
      'space-event': 'hook',
      page: 'hook',
      webhook: 'webhook',
      feed: 'webhook',
    }
    const source = sourceMap[event.kind] ?? 'hook'
    const firstText = event.payload.find(block => block.type === 'text')
    const rawSummary = firstText !== undefined ? firstText.text.trim() : ''
    const summary = (event.topicHint ?? rawSummary.slice(0, 140)).trim() || event.kind
    const priority = event.kind === 'owner' || event.kind === 'chat'
      ? 'high'
      : event.kind === 'heartbeat'
        ? 'low'
        : 'normal'
    const targetResident = event.targets?.length === 1 ? event.targets[0] : undefined
    void heartbeat.enqueueEvent({
      source,
      sourceName: event.origin.source || event.kind,
      kind: `duty-${event.kind}`,
      summary,
      priority,
      ...(targetResident === undefined ? {} : { residentId: targetResident }),
      dedupeKey: `duty:${event.id}`,
      occurredAt: event.occurredAt.getTime(),
    }).catch(() => {
      // Proactive event mirroring is best-effort telemetry and must never fail duty admission.
    })
  }

  async pause(target: PauseTarget, reason: string, actor: MemberRef): Promise<void> {
    const key = pauseTargetKey(target)
    const record: StoredPauseRecord = {
      targetKey: key,
      target,
      reason,
      actor,
      pausedAt: this.options.clock.now().getTime(),
    }
    await this.domain.table('paused_targets').put(key, record)
  }

  async resume(target: PauseTarget, _actor: MemberRef): Promise<void> {
    const key = pauseTargetKey(target)
    await this.domain.table('paused_targets').delete(key)
  }

  isPaused(target: ResidentId): boolean {
    const table = this.domain.table('paused_targets')
    if (table.get('all') !== undefined) return true
    if (table.get(`resident:${target}`) !== undefined) return true
    return false
  }

  ledger(resident: ResidentId, range?: DutyLedgerRange): Promise<readonly DutyLedgerRecord[]> {
    const table = this.domain.table('ledger')
    const results: DutyLedgerRecord[] = []
    const sinceMs = range?.since !== undefined ? range.since.getTime() : undefined
    const untilMs = range?.until !== undefined ? range.until.getTime() : undefined
    const limit = range?.limit ?? 100

    for (const [, record] of table.entries()) {
      if (record.residentId !== resident) continue
      if (range?.directMessages !== true && 'route' in record.decision) continue
      if (sinceMs !== undefined && record.occurredAt < sinceMs) continue
      if (untilMs !== undefined && record.occurredAt > untilMs) continue
      results.push(record)
    }

    // Newest first
    results.sort((a, b) => b.occurredAt - a.occurredAt || b.createdAt - a.createdAt)
    return Promise.resolve(results.slice(0, limit))
  }

  async deliver(event: TriggerEvent, options?: DutyDeliveryOptions): Promise<AdmissionDecision> {
    if (this.closed) {
      return { decision: 'dropped', eventId: event.id, reason: 'triage-noop', message: 'Duty admission is shutting down.' }
    }
    this.mirrorToProactiveBus(event)
    const delivery = this.deliverEvent(event, options?.signal)
    this.deliveries.add(delivery)
    try {
      const decision = await delivery
      if (decision.decision === 'deferred' && options?.deferredRedelivery !== 'caller') {
        this.scheduleDeferredRedelivery(event, decision.until)
      }
      return decision
    } finally {
      this.deliveries.delete(delivery)
    }
  }

  async deliverDirectMessage(message: DirectMessage): Promise<DirectMessageDecision> {
    if (this.closed) {
      return this.directDrop(message, 'triage-noop', 'Duty admission is shutting down.')
    }
    this.emitUserActivity({
      residentId: message.residentId,
      conversationId: message.conversationId,
      principal: message.sender.principal,
      at: this.options.clock.now().getTime(),
    })
    const delivery = this.admitDirectMessage(message)
    this.deliveries.add(delivery)
    try {
      return await delivery
    } finally {
      this.deliveries.delete(delivery)
    }
  }

  private directDrop(message: DirectMessage, reason: DropReason, detail: string | undefined): DirectMessageDropped {
    return {
      decision: 'dropped', route: 'direct-message', eventId: message.eventId, residentId: message.residentId,
      reason, message: detail,
    }
  }

  private directRule(message: DirectMessage, charter: Charter, now: Date, pending?: PendingActivation): RuleFilterResult {
    const { residentId, messageId } = message
    const key = JSON.stringify([residentId, messageId])
    const dayKey = pending?.dayKey ?? now.toISOString().slice(0, 10)
    let duplicate = this.directDelivered.has(key)
    let residentToday = this.directDaily.get(`${residentId}:${dayKey}`) ?? 0
    for (const other of this.pendingActivations) {
      if (other === pending || other.residentId !== residentId || other.dutyId !== undefined) continue
      duplicate ||= other.dedupeKey === messageId
      residentToday += Number(other.dayKey === dayKey)
    }
    return evaluateDirectMessageRule(charter, {
      duplicate,
      residentToday,
      globalToday: this.globalDailyActivationsFor(dayKey, pending),
      residentDailyCap: this.options.directMessagesPerDay,
      globalDailyCap: this.options.globalDailyActivationCap,
    }, now)
  }

  private async admitDirectMessage(message: DirectMessage): Promise<DirectMessageDecision> {
    const startTimeMs = this.options.clock.now().getTime()
    const { residentId, eventId, messageId } = message
    const stageOutcomes: Record<string, StageRecord> = {
      route: { status: 'pass', detail: 'Built-in direct-message route' },
    }
    const finish = async (decision: DirectMessageDecision): Promise<DirectMessageDecision> => {
      await this.recordLedgerEntry(
        { id: eventId, occurredAt: message.occurredAt }, residentId, undefined, stageOutcomes, startTimeMs, decision,
      )
      return decision
    }
    const refuse = (stage: string, reason: DropReason, detail: string | undefined): Promise<DirectMessageDecision> => {
      stageOutcomes[stage] = { status: 'drop', detail }
      return finish(this.directDrop(message, reason, detail))
    }
    const rejectRule = (rule: Exclude<RuleFilterResult, { outcome: 'pass' }>): Promise<DirectMessageDecision> => {
      if (rule.outcome === 'drop') return refuse('rule-filter', rule.reason, rule.message)
      stageOutcomes['rule-filter'] = { status: 'defer', detail: `Quiet hours until ${rule.until.toISOString()}; not retried` }
      return finish({
        decision: 'deferred', route: 'direct-message', eventId, residentId, until: rule.until, reason: 'quiet-hours',
      })
    }

    const blocked = this.lifecycleReason() ?? this.lifecycleReason(residentId)
    if (blocked !== undefined) return refuse('lifecycle', 'lifecycle', blocked)
    const read = this.readResident(residentId)
    const resident = read.resident
    if (resident === undefined || resident.state === 'archived') {
      return refuse('route', 'no-route', read.failure ?? 'The resident is archived or does not exist.')
    }
    const admissionTime = this.options.clock.now()
    const rule = this.directRule(message, resident.charter, admissionTime)
    if (rule.outcome !== 'pass') return rejectRule(rule)
    stageOutcomes['rule-filter'] = { status: 'pass' }
    stageOutcomes.triage = { status: 'skip', detail: 'A person addressed the resident directly' }

    const topicKey = TopicKey(`chat:${message.conversationId}`)
    const dayKey = admissionTime.toISOString().slice(0, 10)
    const admission = this.checkAdmission(residentId, resident.charter, topicKey, dayKey)
    if (admission.outcome === 'drop') return refuse('admission', admission.reason, admission.message)
    stageOutcomes.admission = { status: 'pass' }

    const pending: PendingActivation = { residentId, dedupeKey: messageId, topicKey, dayKey }
    this.pendingActivations.add(pending)
    let queued: { readonly decision: 'activated' | 'coalesced'; readonly sessionId: Agent['id'] } | { readonly withheld: ExecutionWithheld }
    let withoutMemory: true | undefined
    try {
      const agent = await this.residents.openThread(residentId, topicKey)
      const recalled = await recallForThread(
        agent, residentId, message.content, this.memory, this.options.memoryRecallLimit,
        { budgetMs: this.options.memoryRecallBudgetMs, signal: message.signal },
      )
      withoutMemory = recalled.withoutMemory
      // The thread open and recall may take time, so every check runs again before the message is queued.
      const result = queueOnThread(agent, this.withVerifiedChatTrust(message, resident.charter.personaPage.spaceId),
        recalled.message, thread => cancelledDelivery(message.signal)
          ?? this.checkDirectDelivery(message, resident.charterRevision, pending, thread))
      queued = 'withheld' in result ? result : { decision: result.decision, sessionId: agent.id }
      if (!('withheld' in queued)) {
        // Charge the queued message even if the subsequent ledger write fails.
        this.directDelivered.add(JSON.stringify([residentId, messageId]))
        this.directDaily.set(`${residentId}:${dayKey}`, (this.directDaily.get(`${residentId}:${dayKey}`) ?? 0) + 1)
        this.globalDailyActivations.set(dayKey, (this.globalDailyActivations.get(dayKey) ?? 0) + 1)
      }
    } finally {
      this.pendingActivations.delete(pending)
    }
    if ('withheld' in queued) {
      const { withheld } = queued
      return withheld.stage === 'rule-filter' ? rejectRule(withheld.rule)
        : refuse('execute', withheld.reason, withheld.message)
    }
    const { decision, sessionId } = queued
    stageOutcomes.execute = {
      status: decision === 'coalesced' ? 'coalesce' : 'pass', detail: `Topic ${topicKey} on session ${sessionId}`,
    }
    const recorded = await finish({ decision, route: 'direct-message', eventId, residentId, topicKey, sessionId })
    return withoutMemory === true && (recorded.decision === 'activated' || recorded.decision === 'coalesced')
      ? { ...recorded, withoutMemory }
      : recorded
  }

  private async deliverEvent(submitted: TriggerEvent, signal?: AbortSignal): Promise<AdmissionDecision> {
    const startTimeMs = this.options.clock.now().getTime()
    const stageOutcomes: Record<string, StageRecord> = {}

    // Stage 1: Normalize and Validate
    const validationError = this.validateEvent(submitted)
    if (validationError !== undefined) {
      stageOutcomes.normalize = { status: 'drop', detail: validationError }
      const decision: AdmissionDecision = {
        decision: 'dropped',
        eventId: submitted.id,
        reason: 'invalid-event',
        message: validationError,
      }
      await this.recordLedgerEntry(submitted, undefined, undefined, stageOutcomes, startTimeMs, decision)
      return decision
    }
    stageOutcomes.normalize = { status: 'pass' }

    const blocked = this.lifecycleReason()
    if (blocked !== undefined) {
      stageOutcomes.lifecycle = { status: 'drop', detail: blocked }
      const decision: AdmissionDecision = {
        decision: 'dropped', eventId: submitted.id, reason: 'lifecycle', message: blocked,
      }
      await this.recordLedgerEntry(submitted, undefined, undefined, stageOutcomes, startTimeMs, decision)
      return decision
    }

    // Stage 2: Route
    const candidates = routeTriggerEvent(submitted, this.residents, this.options)
    if (candidates.length === 0) {
      stageOutcomes.route = { status: 'drop', detail: 'No candidate resident duties matched' }
      const decision: AdmissionDecision = {
        decision: 'dropped',
        eventId: submitted.id,
        reason: 'no-route',
      }
      await this.recordLedgerEntry(submitted, undefined, undefined, stageOutcomes, startTimeMs, decision)
      return decision
    }
    stageOutcomes.route = { status: 'pass', detail: `${candidates.length} candidate(s) matched` }

    // Process first candidate (or evaluate across candidates)
    const candidate = candidates[0] as CandidateDuty
    const decision = await this.evaluateCandidate(submitted, candidate, stageOutcomes, startTimeMs, signal)
    return decision
  }

  private async evaluateCandidate(
    submitted: TriggerEvent,
    candidate: CandidateDuty,
    stageOutcomes: Record<string, StageRecord>,
    startTimeMs: number,
    signal: AbortSignal | undefined,
  ): Promise<AdmissionDecision> {
    const { residentId, duty } = candidate
    let resident: ReturnType<ResidentService['get']> | undefined
    try {
      resident = this.residents.get(residentId)
    } catch {
      // Resident missing or archived
    }
    if (!resident) {
      stageOutcomes.route = { status: 'drop', detail: `Resident '${residentId}' not found` }
      const decision: AdmissionDecision = {
        decision: 'dropped',
        eventId: submitted.id,
        residentId,
        dutyId: duty.id,
        reason: 'no-route',
        message: `Resident '${residentId}' not found`,
      }
      await this.recordLedgerEntry(submitted, residentId, duty.id, stageOutcomes, startTimeMs, decision)
      return decision
    }
    // Every later stage and the injected trigger message see the trust the source kind and verified identity earn.
    const event = withAdmissionTrust(submitted, {
      isOwner: principal => this.verifyOwnerPrincipal(principal, resident.charter.personaPage.spaceId),
      isResident: id => this.isActiveResident(id),
    })
    const blocked = this.lifecycleReason(residentId)
    if (blocked !== undefined) {
      stageOutcomes.lifecycle = { status: 'drop', detail: blocked }
      const decision: AdmissionDecision = {
        decision: 'dropped', eventId: event.id, residentId, dutyId: duty.id, reason: 'lifecycle', message: blocked,
      }
      await this.recordLedgerEntry(event, residentId, duty.id, stageOutcomes, startTimeMs, decision)
      return decision
    }
    const now = this.options.clock.now()

    if (event.kind === 'chat' || event.kind === 'owner') {
      this.emitUserActivity({
        residentId,
        ...(event.origin.ref === undefined ? {} : { conversationId: event.origin.ref }),
        ...(event.principal === undefined ? {} : { principal: event.principal }),
        at: now.getTime(),
      })
    }

    // Stage 3: Rule Filter
    const ruleResult = evaluateRuleFilter(
      event,
      residentId,
      duty,
      resident.charter,
      this,
      now,
      this.options.globalDailyActivationCap,
    )

    if (ruleResult.outcome !== 'pass') {
      return this.recordRuleRejection(event, residentId, duty.id, ruleResult, stageOutcomes, startTimeMs)
    }
    stageOutcomes['rule-filter'] = { status: 'pass' }

    // Stage 4: Triage
    const ownContext = carriesOwnContext(event)
    const chosen = duty.id === AUTOMATION_ROUTE_ID
    const handler = ownContext || chosen ? undefined : this.triageHandler ?? this.defaultTriageHandler
    let triageDecision: TriageDecision | undefined
    let triageError: string | undefined
    if (handler !== undefined) {
      try {
        const decisions = await handler([{ residentId, dutyId: duty.id, event }])
        const [reply] = decisions
        if (decisions.length !== 1 || reply?.eventId !== event.id || reply.dutyId !== duty.id) {
          triageError = 'Duty triage did not return the exact event and duty.'
        } else {
          triageDecision = reply
          if (!reply.act) triageError = reply.reason ?? 'Duty triage decided not to act.'
        }
      } catch (error: unknown) {
        this.ctx.logger.warn('Duty triage handler failed', error)
        triageError = 'Duty triage could not evaluate this event.'
      }
    }

    const triageRef = triageDecision?.triageRef
    const triageTopicKey = triageDecision?.topicKey
    if (this.closed) triageError ??= 'Duty admission is shutting down.'
    if (triageError !== undefined) {
      stageOutcomes.triage = { status: 'drop', detail: triageError }
      const decision: AdmissionDecision = {
        decision: 'dropped', eventId: event.id, residentId, dutyId: duty.id,
        reason: 'triage-noop', message: triageError,
      }
      await this.recordLedgerEntry(event, residentId, duty.id, stageOutcomes, startTimeMs, decision, triageRef)
      return decision
    }
    stageOutcomes.triage = handler === undefined
      ? { status: 'skip', detail: ownContext ? 'The producer built the agenda in code'
        : chosen ? 'An automation named this resident' : 'No triage handler configured' }
      : { status: 'pass' }

    // Reserve against the current charter, clock, and in-flight admissions before opening a thread.
    const currentResident = this.residents.get(residentId)
    const currentDuty = currentResident && currentDutyOf(currentResident.charter, duty.id, event, this.options)
    if (currentResident === undefined || currentResident.state === 'archived' || currentDuty === undefined
      || currentResident.charterRevision !== resident.charterRevision) {
      const message = 'The resident or duty is no longer available for this triage decision.'
      stageOutcomes.admission = { status: 'drop', detail: message }
      const decision: AdmissionDecision = {
        decision: 'dropped', eventId: event.id, residentId, dutyId: duty.id, reason: 'no-route', message,
      }
      await this.recordLedgerEntry(event, residentId, duty.id, stageOutcomes, startTimeMs, decision, triageRef)
      return decision
    }
    const channel = event.kind === 'chat' && event.origin.source === 'space-chat' ? event.origin.ref : undefined
    const topicKey = channel === undefined
      ? triageTopicKey ?? deriveTopicKey(currentDuty.topicKey.template, event, duty.id)
      : TopicKey(`chat:${channel}`)
    const topic = classifyTopicKey(topicKey)
    if (!topic.valid || topic.kind !== 'work') {
      const message = 'Duty admission requires a work thread topic.'
      stageOutcomes.triage = { status: 'drop', detail: message }
      const decision: AdmissionDecision = {
        decision: 'dropped', eventId: event.id, residentId, dutyId: duty.id, reason: 'triage-noop', message,
      }
      await this.recordLedgerEntry(event, residentId, duty.id, stageOutcomes, startTimeMs, decision, triageRef)
      return decision
    }
    const admissionTime = this.options.clock.now()
    const currentRule = evaluateRuleFilter(
      event, residentId, currentDuty, currentResident.charter, this, admissionTime, this.options.globalDailyActivationCap,
    )
    if (currentRule.outcome !== 'pass') {
      return this.recordRuleRejection(event, residentId, duty.id, currentRule, stageOutcomes, startTimeMs, triageRef)
    }

    // Stage 5: Admission Checks
    const dayKey = admissionTime.toISOString().slice(0, 10)
    const admissionCheck = this.checkAdmission(residentId, currentResident.charter, topicKey, dayKey, undefined, event.limits?.budgetCap)

    if (admissionCheck.outcome === 'drop') {
      stageOutcomes.admission = { status: 'drop', detail: admissionCheck.message }
      const decision: AdmissionDecision = {
        decision: 'dropped',
        eventId: event.id,
        residentId,
        dutyId: duty.id,
        reason: admissionCheck.reason,
        message: admissionCheck.message,
      }
      await this.recordLedgerEntry(event, residentId, duty.id, stageOutcomes, startTimeMs, decision, triageRef)
      return decision
    }
    stageOutcomes.admission = { status: 'pass' }

    const pending: PendingActivation = { residentId, dutyId: duty.id, dedupeKey: event.dedupeKey, topicKey, dayKey }
    this.pendingActivations.add(pending)
    let executionDecision: Awaited<ReturnType<typeof executeAdmission<ExecutionWithheld>>>
    try {
      const admitted: AdmittedTrigger = { residentId, dutyId: duty.id, event }
      const hooked = await this.deliverAfterHooks(admitted, async () => {
        // Hooks may amend the charter, so the baseline revision for the delivery checks is read after they return.
        const afterHooks = this.readResident(residentId)
        const revision = afterHooks.resident?.charterRevision ?? currentResident.charterRevision
        const early = this.checkDelivery(event, revision, pending)
        if (early !== undefined) return early
        /* v8 ignore next -- the check above already refused a resident without this duty */
        const fresh = (afterHooks.resident && currentDutyOf(afterHooks.resident.charter, duty.id, event, this.options)) ?? currentDuty
        /* v8 ignore next -- the check above already refused an unreadable resident */
        const deliverySpaceId = (afterHooks.resident ?? currentResident).charter.personaPage.spaceId
        const deliveredEvent = withAdmissionTrust(event, {
          isOwner: principal => this.verifyOwnerPrincipal(principal, deliverySpaceId),
          isResident: id => this.isActiveResident(id),
        })
        return executeAdmission<ExecutionWithheld>(
          deliveredEvent, residentId, fresh, topicKey, this.residents, ownContext ? undefined : this.memory, this.options.memoryRecallLimit,
          admitted.experiment,
          agent => cancelledDelivery(signal) ?? this.checkDelivery(deliveredEvent, revision, pending, agent),
          { budgetMs: this.options.memoryRecallBudgetMs, signal },
        )
      })
      if (hooked.kind === 'rejected') {
        executionDecision = {
          stage: 'execute', reason: 'admission-hook', message: hookFailureMessage(hooked.error),
        }
      } else {
        executionDecision = hooked.value
      }
      if (!('stage' in executionDecision)) {
        // Charge the delivered trigger even if the subsequent ledger write fails.
        const finishedMs = this.options.clock.now().getTime()
        this.recordDedupe(residentId, duty.id, event.dedupeKey, finishedMs)
        this.recordActivation(residentId, duty.id, finishedMs, dayKey)
      }
    } finally {
      this.pendingActivations.delete(pending)
    }
    if ('stage' in executionDecision) {
      if (executionDecision.stage === 'rule-filter') {
        return this.recordRuleRejection(event, residentId, duty.id, executionDecision.rule, stageOutcomes, startTimeMs, triageRef)
      }
      const { reason, message } = executionDecision
      stageOutcomes.execute = { status: 'drop', detail: message }
      const decision: DroppedDecision = { decision: 'dropped', eventId: event.id, residentId, dutyId: duty.id, reason, message }
      await this.recordLedgerEntry(event, residentId, duty.id, stageOutcomes, startTimeMs, decision, triageRef)
      return decision
    }
    stageOutcomes.execute = {
      status: executionDecision.decision === 'coalesced' ? 'coalesce' : 'pass',
      detail: `Topic ${executionDecision.topicKey} on session ${executionDecision.sessionId}`,
    }

    const { withoutMemory: _transient, ...recorded } = executionDecision
    await this.recordLedgerEntry(event, residentId, duty.id, stageOutcomes, startTimeMs, recorded, triageRef)
    return executionDecision
  }

  /** Read the resident, reporting a store failure instead of throwing. */
  private readResident(id: ResidentId): { readonly resident?: ReturnType<ResidentService['get']>; readonly failure?: string } {
    try {
      return { resident: this.residents.get(id) }
    } catch (error: unknown) {
      return { failure: error instanceof Error ? error.message : 'The resident store is unavailable.' }
    }
  }

  private verifyOwnerPrincipal(principal: TriggerPrincipalId, spaceId: string): boolean {
    const check = this.options.isOwnerPrincipal
    if (check === undefined) return false
    try {
      return check(principal, spaceId)
    } catch (error: unknown) {
      this.ctx.logger.warn(`duty: owner principal verification failed for '${principal}'`, error)
      return false
    }
  }

  /**
   * Rewrite the trust a chat message carries from standing checked here, so a caller's stamp is never relied on.
   * A human sender is `verified` only as an active owner of the space; an agent author is `internal` only while
   * active. Other sources pass through unchanged.
   */
  private withVerifiedChatTrust(message: DirectMessage, spaceId: string): UserMessage {
    // The `chat` source is declared by the space-chat package, which this package does not import.
    const source: { readonly kind: string; readonly author?: unknown } = message.message.source
    if (source.kind !== 'chat' || typeof source.author !== 'string') return message.message
    const author = source.author
    let trust: 'verified' | 'internal' | 'untrusted' = 'untrusted'
    if (author.startsWith('human:')) {
      const principal = brandString<TriggerPrincipalId>(author.slice('human:'.length))
      if (this.verifyOwnerPrincipal(principal, spaceId)) trust = 'verified'
    } else if (author.startsWith('agent:') && this.isActiveResident(brandString<ResidentId>(author.slice('agent:'.length)))) {
      trust = 'internal'
    }
    return { ...message.message, source: Object.assign({}, message.message.source, { trust }) }
  }

  private isActiveResident(id: ResidentId): boolean {
    const author = this.readResident(id).resident
    return author !== undefined && author.state !== 'archived'
  }

  private async deliverAfterHooks<T>(
    trigger: AdmittedTrigger,
    deliver: () => Promise<T>,
  ): Promise<
    | { readonly kind: 'delivered'; readonly value: T }
    | { readonly kind: 'rejected'; readonly error: unknown }
  > {
    if (this.admissionHooks.size === 0) return { kind: 'delivered', value: await deliver() }
    const key = `${trigger.residentId}:${trigger.dutyId}`
    const previous = this.admissionTails.get(key) ?? Promise.resolve()
    let releaseTail!: () => void
    const gate = new Promise<void>((resolve) => { releaseTail = resolve })
    const prepared = previous.then(async () => {
      const hooks = [...this.admissionHooks]
      for (const hook of hooks) await hook(trigger)
    })
    this.admissionTails.set(key, prepared.then(() => gate, () => gate))
    try {
      await prepared
    } catch (error) {
      releaseTail()
      return { kind: 'rejected', error }
    }
    try {
      return { kind: 'delivered', value: await deliver() }
    } finally {
      releaseTail()
    }
  }

  /**
   * One delivery check used before the thread opens (no `agent`) and again immediately before the trigger is queued.
   * A charter revision other than `charterRevision` withholds the trigger.
   */
  private checkDelivery(
    event: TriggerEvent,
    charterRevision: number,
    pending: PendingActivation,
    agent?: Agent,
  ): ExecutionWithheld | undefined {
    const { residentId, dutyId, topicKey } = pending
    const gone = 'The resident or duty is no longer available for this triage decision.'
    const target = this.checkTarget(residentId, charterRevision, gone, agent)
    if ('stage' in target) return target
    const resident = target
    const duty = dutyId === undefined ? undefined : currentDutyOf(resident.charter, dutyId, event, this.options)
    if (duty === undefined) return { stage: 'execute', reason: 'no-route', message: gone }
    const now = this.options.clock.now()
    const rule = evaluateRuleFilter(
      event, residentId, duty, resident.charter, this.ruleStateExcept(pending), now, this.options.globalDailyActivationCap,
    )
    if (rule.outcome !== 'pass') return { stage: 'rule-filter', rule }

    const dayKey = now.toISOString().slice(0, 10)
    const admission = this.checkAdmission(residentId, resident.charter, topicKey, dayKey, pending, event.limits?.budgetCap)
    if (admission.outcome === 'drop') return { stage: 'execute', reason: admission.reason, message: admission.message }
    if (agent !== undefined && event.limits !== undefined && !this.installTriggerLimits(agent, event.limits, duty)) {
      return { stage: 'execute', reason: 'autonomy-cap', message: 'the autonomy cap could not be installed before the resident ran' }
    }
    return undefined
  }

  /** The final check of the direct-message route, immediately before the message is queued. */
  private checkDirectDelivery(
    message: DirectMessage,
    charterRevision: number,
    pending: PendingActivation,
    agent: Agent,
  ): ExecutionWithheld | undefined {
    const target = this.checkTarget(
      pending.residentId, charterRevision, 'The resident changed while the message was being admitted.', agent,
    )
    if ('stage' in target) return target
    const now = this.options.clock.now()
    const rule = this.directRule(message, target.charter, now, pending)
    if (rule.outcome !== 'pass') return { stage: 'rule-filter', rule }
    const admission = this.checkAdmission(
      pending.residentId, target.charter, pending.topicKey, now.toISOString().slice(0, 10), pending,
    )
    return admission.outcome === 'drop' ? { stage: 'execute', reason: admission.reason, message: admission.message } : undefined
  }

  /** Shutdown, workforce, resident, binding and freeze checks shared by both routes. */
  private checkTarget(
    residentId: ResidentId,
    charterRevision: number,
    gone: string,
    agent: Agent | undefined,
  ): NonNullable<ReturnType<ResidentService['get']>> | ExecutionRefused {
    if (this.closed) return { stage: 'execute', reason: 'triage-noop', message: 'Duty admission is shutting down.' }
    const blocked = this.lifecycleReason(residentId)
    if (blocked !== undefined) return { stage: 'execute', reason: 'lifecycle', message: blocked }
    const read = this.readResident(residentId)
    if (read.failure !== undefined) return { stage: 'execute', reason: 'no-route', message: read.failure }
    const resident = read.resident
    if (resident === undefined || resident.state === 'archived' || resident.charterRevision !== charterRevision) {
      return { stage: 'execute', reason: 'no-route', message: gone }
    }
    const bindings = agent === undefined ? undefined : this.ctx.get('residentBindings')
    if (agent !== undefined && bindings !== undefined && (
      bindings.boundResidentId(agent.id) !== residentId || this.ctx.get('agents')?.get(agent.id) !== agent
    )) {
      return { stage: 'execute', reason: 'no-route', message: 'The resident work thread is no longer available.' }
    }
    if (agent !== undefined && this.ctx.get('residentControls')?.isFrozen(agent.id)) {
      return { stage: 'execute', reason: 'paused', message: 'The resident work thread is frozen.' }
    }
    return resident
  }

  private async recordRuleRejection(
    event: TriggerEvent,
    residentId: ResidentId,
    dutyId: DutyId,
    ruleResult: Exclude<RuleFilterResult, { outcome: 'pass' }>,
    stageOutcomes: Record<string, StageRecord>,
    startTimeMs: number,
    triageRef?: TriageDecision['triageRef'],
  ): Promise<AdmissionDecision> {
    if (ruleResult.outcome === 'defer') {
      stageOutcomes['rule-filter'] = { status: 'defer', detail: `Deferred until ${ruleResult.until.toISOString()} (quiet-hours)` }
      const decision: AdmissionDecision = {
        decision: 'deferred',
        eventId: event.id,
        residentId,
        dutyId,
        until: ruleResult.until,
        reason: 'quiet-hours',
      }
      await this.recordLedgerEntry(event, residentId, dutyId, stageOutcomes, startTimeMs, decision, triageRef)
      return decision
    }

    stageOutcomes['rule-filter'] = { status: 'drop', detail: ruleResult.message }
    const decision: AdmissionDecision = {
      decision: 'dropped',
      eventId: event.id,
      residentId,
      dutyId,
      reason: ruleResult.reason,
      message: ruleResult.message,
    }
    await this.recordLedgerEntry(event, residentId, dutyId, stageOutcomes, startTimeMs, decision, triageRef)
    return decision
  }

  private lifecycleReason(residentId?: ResidentId): string | undefined {
    for (const check of this.lifecycleAdmissions) {
      if (residentId === undefined) {
        const global = check.denyAll?.()
        if (global !== undefined) return global === '' ? 'Duty lifecycle admission refused delivery.' : global
        continue
      }
      const reason = check.deny(residentId)
      if (reason !== undefined) return reason === '' ? 'Duty lifecycle admission refused this resident.' : reason
    }
    return undefined
  }

  private installTriggerLimits(
    agent: Agent,
    limits: NonNullable<TriggerEvent['limits']>,
    duty: { readonly id: DutyId; readonly autonomy: AutonomyLevel },
  ): boolean {
    // A chosen permission states what the work may do, so the duty's own level does not lower it.
    const dutyAutonomy: AutonomyLevel = limits.permission === undefined && duty.autonomy < limits.autonomyCap
      ? duty.autonomy
      : limits.autonomyCap
    return this.options.triggerLimits(agent.session, {
      dutyId: duty.id,
      dutyAutonomy,
      autonomyCap: limits.autonomyCap,
      budgetCap: limits.budgetCap,
      ...(limits.permission === undefined ? {} : { permission: limits.permission }),
    })
  }

  private validateEvent(event: TriggerEvent): string | undefined {
    if (!event.id || typeof event.id !== 'string') return 'Missing or invalid event id'
    if (!event.kind || typeof event.kind !== 'string') return 'Missing or invalid event kind'
    const origin = (event as Partial<TriggerEvent>).origin
    if (!origin || typeof origin.source !== 'string' || origin.source.trim() === '') {
      return 'Missing or invalid origin source'
    }
    const trust = (event as Partial<TriggerEvent>).trust as string
    if (trust !== 'verified' && trust !== 'internal' && trust !== 'untrusted') {
      return 'Invalid event trust level'
    }
    if (event.principal !== undefined && typeof event.principal !== 'string') return 'Invalid event principal'
    if (event.authorResident !== undefined && typeof event.authorResident !== 'string') return 'Invalid event authorResident'
    if (typeof event.dedupeKey !== 'string') return 'Missing or invalid event dedupeKey'
    if (!(event.occurredAt instanceof Date) || Number.isNaN(event.occurredAt.getTime())) {
      return 'Missing or invalid occurredAt instant'
    }
    if (!Array.isArray(event.payload)) return 'Payload must be an array of ContentBlocks'
    return undefined
  }

  private scheduleDeferredRedelivery(event: TriggerEvent, until: Date): void {
    if (this.closed) return
    const nowMs = this.options.clock.now().getTime()
    const delayMs = Math.max(0, until.getTime() - nowMs)
    const timerId = `${event.id}:${until.getTime()}`

    const timer = this.options.clock.setTimeout(() => {
      this.deferredTimers.delete(timerId)
      void this.deliver(event)
    }, delayMs)

    this.deferredTimers.set(timerId, timer)
  }

  private async recordLedgerEntry(
    event: Pick<TriggerEvent, 'id' | 'occurredAt'>,
    residentId: ResidentId | undefined,
    dutyId: DutyId | undefined,
    stageOutcomes: Record<string, StageRecord>,
    startTimeMs: number,
    decision: AdmissionDecision | DirectMessageDecision,
    triageRef?: string,
  ): Promise<void> {
    const completedAt = this.options.clock.now().getTime()
    const ledgerTable = this.domain.table('ledger')
    const id = randomUUID()

    const occurredAt = event.occurredAt instanceof Date && !Number.isNaN(event.occurredAt.getTime())
      ? event.occurredAt.getTime()
      : completedAt

    const entry: DutyLedgerRecord = {
      id,
      eventId: event.id,
      residentId,
      dutyId,
      occurredAt,
      stageOutcomes,
      triageRef,
      timings: {
        receivedAt: startTimeMs,
        completedAt,
        durationMs: completedAt - startTimeMs,
      },
      decision,
      createdAt: completedAt,
    }

    await ledgerTable.put(id, entry)

    // Periodic or opportunistic pruning of older ledger records
    if (this.options.ledgerRetentionDays > 0) {
      const cutoffMs = completedAt - this.options.ledgerRetentionDays * 86_400_000
      for (const [, record] of ledgerTable.entries()) {
        if (record.createdAt < cutoffMs) {
          await ledgerTable.delete(record.id)
        }
      }
    }
  }
}

function hookFailureMessage(error: unknown): string {
  return error instanceof Error && error.message !== '' ? error.message : 'The admission hook failed.'
}
