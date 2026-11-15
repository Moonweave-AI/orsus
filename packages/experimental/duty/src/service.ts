/**
 * Duty admission service: orchestration of trigger sources, 6-stage admission
 * pipeline, durable ledger, and pause management.
 * @module @moonweaveai/dsh-experimental-duty/service
 */

import { randomUUID } from 'node:crypto'
import type { Context } from '@moonweaveai/cordis'
import type { Domain } from '@moonweaveai/dsh-storage-domain'
import type { Clock, TimerHandle } from '@moonweaveai/dsh-util-time'
import { classifyTopicKey, type ResidentService } from '@moonweaveai/dsh-experimental-resident'
import type { MemoryService } from '@moonweaveai/dsh-experimental-memory'
import type { DutyId, DutySpec, MemberRef, ResidentId, TopicKey } from '@moonweaveai/dsh-experimental-resident/types'
import { DutyError } from './errors.ts'
import { routeTriggerEvent, type CandidateDuty } from './routing.ts'
import { evaluateRuleFilter, type DutyRuleState, type RuleFilterResult } from './rule-filter.ts'
import { evaluateAdmissionCheck } from './admission.ts'
import { deriveTopicKey, executeAdmission } from './execution.ts'
import { pauseTargetKey, type dutyDomainSpec } from './schema.ts'
import type {
  AdmissionDecision, AdmittedTrigger, DutyAdmissionHook, DutyDeliveryOptions, DutyLedgerRange, DutyLedgerRecord,
  DutyService, PauseTarget, StageRecord, StoredPauseRecord, TriageDecision, TriageHandler,
  TriggerEvent, TriggerSource,
} from './types.ts'

/** Options supplied when constructing the duty service. */
export interface DutyServiceOptions {
  /** Clock port for time queries and timers. */
  readonly clock: Clock
  /** Maximum activations permitted globally per day. */
  readonly globalDailyActivationCap: number
  /** Maximum concurrent open work threads per resident. */
  readonly maxConcurrentThreads: number
  /** Maximum memory recall items injected into newly activated threads. */
  readonly memoryRecallLimit: number
  /** Days to retain duty ledger entries before pruning. */
  readonly ledgerRetentionDays: number
}

/** An activation charged provisionally until its trigger reaches the Agent. */
/** Synchronous delivery check result. A withheld result writes its ledger entry when `record` is awaited. */
type DeliveryAssessment =
  | { readonly kind: 'ready'; readonly duty: DutySpec }
  | {
    readonly kind: 'withheld'
    readonly record: (
      stageOutcomes: Record<string, StageRecord>,
      startTimeMs: number,
      triageRef?: TriageDecision['triageRef'],
    ) => Promise<AdmissionDecision>
  }

interface PendingActivation {
  readonly residentId: ResidentId
  readonly dutyId: DutyId
  readonly dedupeKey: string
  readonly topicKey: TopicKey
  readonly dayKey: string
}

/** Implementation of the duty service and admission pipeline. */
export class DutyServiceImpl implements DutyService, DutyRuleState {
  private readonly sources = new Set<TriggerSource>()
  private readonly lastDedupe = new Map<string, number>()
  private readonly lastActivation = new Map<string, number>()
  private readonly dailyActivations = new Map<string, number>()
  private readonly globalDailyActivations = new Map<string, number>()
  private readonly pendingActivations = new Set<PendingActivation>()
  private readonly residentTokensUsed = new Map<string, number>()
  private readonly deferredTimers = new Map<string, TimerHandle>()
  private readonly deliveries = new Set<Promise<AdmissionDecision>>()
  private readonly admissionHooks = new Set<DutyAdmissionHook>()
  private readonly admissionTails = new Map<string, Promise<void>>()
  private closed = false
  private triageHandler?: TriageHandler | undefined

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
  ) {}

  /** Stop intake and cancel pending redelivery timers. */
  dispose(): void {
    this.closed = true
    for (const timer of this.deferredTimers.values()) {
      this.options.clock.clearTimeout(timer)
    }
    this.deferredTimers.clear()
    this.sources.clear()
  }

  /** Wait for accepted deliveries to finish their ledger writes before closing storage. */
  async drain(): Promise<void> {
    await Promise.allSettled(this.deliveries)
  }

  // --- DutyRuleState interface methods ---

  getLastDedupe(residentId: ResidentId, dutyId: DutyId, dedupeKey: string): number | undefined {
    return this.lastDedupeExcept(residentId, dutyId, dedupeKey)
  }

  getLastActivation(residentId: ResidentId, dutyId: DutyId): number | undefined {
    return this.lastActivationExcept(residentId, dutyId)
  }

  getDailyActivations(residentId: ResidentId, dutyId: DutyId, dayKey: string): number {
    return this.dailyActivationsExcept(residentId, dutyId, dayKey)
  }

  getGlobalDailyActivations(dayKey: string): number {
    return this.globalDailyActivationsExcept(dayKey)
  }

  /**
   * Rule counts for a delivery that is already reserved.
   * The reservation stays visible to other deliveries and is omitted from this delivery's own recheck.
   */
  private ruleStateExcept(current: PendingActivation): DutyRuleState {
    return {
      getLastDedupe: (residentId, dutyId, dedupeKey) => this.lastDedupeExcept(residentId, dutyId, dedupeKey, current),
      getLastActivation: (residentId, dutyId) => this.lastActivationExcept(residentId, dutyId, current),
      getDailyActivations: (residentId, dutyId, dayKey) => this.dailyActivationsExcept(residentId, dutyId, dayKey, current),
      getGlobalDailyActivations: dayKey => this.globalDailyActivationsExcept(dayKey, current),
    }
  }

  private lastDedupeExcept(
    residentId: ResidentId, dutyId: DutyId, dedupeKey: string, skip?: PendingActivation,
  ): number | undefined {
    for (const pending of this.pendingActivations) {
      if (pending === skip) continue
      if (pending.residentId === residentId && pending.dutyId === dutyId && pending.dedupeKey === dedupeKey) {
        return this.options.clock.now().getTime()
      }
    }
    return this.lastDedupe.get(`${residentId}:${dutyId}:${dedupeKey}`)
  }

  private lastActivationExcept(
    residentId: ResidentId, dutyId: DutyId, skip?: PendingActivation,
  ): number | undefined {
    for (const pending of this.pendingActivations) {
      if (pending === skip) continue
      if (pending.residentId === residentId && pending.dutyId === dutyId) return this.options.clock.now().getTime()
    }
    return this.lastActivation.get(`${residentId}:${dutyId}`)
  }

  private dailyActivationsExcept(
    residentId: ResidentId, dutyId: DutyId, dayKey: string, skip?: PendingActivation,
  ): number {
    let count = this.dailyActivations.get(`${residentId}:${dutyId}:${dayKey}`) ?? 0
    for (const pending of this.pendingActivations) {
      if (pending === skip) continue
      if (pending.residentId === residentId && pending.dutyId === dutyId && pending.dayKey === dayKey) count++
    }
    return count
  }

  private globalDailyActivationsExcept(dayKey: string, skip?: PendingActivation): number {
    let count = this.globalDailyActivations.get(dayKey) ?? 0
    for (const pending of this.pendingActivations) {
      if (pending === skip) continue
      if (pending.dayKey === dayKey) count++
    }
    return count
  }

  private pendingTopicsExcept(residentId: ResidentId, skip?: PendingActivation): Set<TopicKey> {
    const pendingTopics = new Set<TopicKey>()
    for (const pending of this.pendingActivations) {
      if (pending === skip) continue
      if (pending.residentId === residentId) pendingTopics.add(pending.topicKey)
    }
    return pendingTopics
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

  beforeDelivery(hook: DutyAdmissionHook): () => void {
    this.admissionHooks.add(hook)
    return () => { this.admissionHooks.delete(hook) }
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
    const delivery = this.deliverEvent(event)
    this.deliveries.add(delivery)
    try {
      const decision = await delivery
      if (decision.decision === 'deferred' && options === undefined) this.scheduleDeferredRedelivery(event, decision.until)
      return decision
    } finally {
      this.deliveries.delete(delivery)
    }
  }

  private async deliverEvent(event: TriggerEvent): Promise<AdmissionDecision> {
    const startTimeMs = this.options.clock.now().getTime()
    const stageOutcomes: Record<string, StageRecord> = {}

    // Stage 1: Normalize and Validate
    const validationError = this.validateEvent(event)
    if (validationError !== undefined) {
      stageOutcomes.normalize = { status: 'drop', detail: validationError }
      const decision: AdmissionDecision = {
        decision: 'dropped',
        eventId: event.id,
        reason: 'invalid-event',
        message: validationError,
      }
      await this.recordLedgerEntry(event, undefined, undefined, stageOutcomes, startTimeMs, decision)
      return decision
    }
    stageOutcomes.normalize = { status: 'pass' }

    // Stage 2: Route
    const candidates = routeTriggerEvent(event, this.residents)
    if (candidates.length === 0) {
      stageOutcomes.route = { status: 'drop', detail: 'No candidate resident duties matched' }
      const decision: AdmissionDecision = {
        decision: 'dropped',
        eventId: event.id,
        reason: 'no-route',
      }
      await this.recordLedgerEntry(event, undefined, undefined, stageOutcomes, startTimeMs, decision)
      return decision
    }
    stageOutcomes.route = { status: 'pass', detail: `${candidates.length} candidate(s) matched` }

    // Process first candidate (or evaluate across candidates)
    const candidate = candidates[0] as CandidateDuty
    const decision = await this.evaluateCandidate(event, candidate, stageOutcomes, startTimeMs)
    return decision
  }

  private async evaluateCandidate(
    event: TriggerEvent,
    candidate: CandidateDuty,
    stageOutcomes: Record<string, StageRecord>,
    startTimeMs: number,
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
        eventId: event.id,
        residentId,
        dutyId: duty.id,
        reason: 'no-route',
        message: `Resident '${residentId}' not found`,
      }
      await this.recordLedgerEntry(event, residentId, duty.id, stageOutcomes, startTimeMs, decision)
      return decision
    }
    const now = this.options.clock.now()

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
    const handler = this.triageHandler ?? this.defaultTriageHandler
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
      ? { status: 'skip', detail: 'No triage handler configured' }
      : { status: 'pass' }

    // Reserve against the current charter, clock, and in-flight admissions before opening a thread.
    const currentResident = this.residents.get(residentId)
    const currentDuty = currentResident?.charter.duties.find(spec => spec.id === duty.id)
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
    const topicKey = triageTopicKey ?? deriveTopicKey(currentDuty.topicKey.template, event, duty.id)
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
    const tokensToday = this.residentTokensUsed.get(`${residentId}:${dayKey}`) ?? 0
    const pendingTopics = this.pendingTopicsExcept(residentId)
    const admissionCheck = evaluateAdmissionCheck(
      residentId,
      currentResident.charter,
      id => this.isPaused(id),
      this.residents,
      this.options.maxConcurrentThreads,
      tokensToday,
      { topicKey, pendingTopics },
    )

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
    const admitted: AdmittedTrigger = { residentId, dutyId: duty.id, event }
    try {
      const hooked = await this.deliverAfterHooks(admitted, async () => {
        const assessed = this.assessDelivery(event, residentId, duty.id, topicKey, pending)
        if (assessed.kind === 'withheld') {
          return { kind: 'withheld' as const, decision: await assessed.record(stageOutcomes, startTimeMs, triageRef) }
        }
        const decision = await executeAdmission(
          event, residentId, assessed.duty, topicKey, this.residents, this.memory, this.options.memoryRecallLimit,
          admitted.experiment,
          () => {
            const fresh = this.assessDelivery(event, residentId, duty.id, topicKey, pending)
            return fresh.kind === 'withheld' ? fresh : undefined
          },
        )
        if ('kind' in decision) {
          return { kind: 'withheld' as const, decision: await decision.record(stageOutcomes, startTimeMs, triageRef) }
        }
        return { kind: 'executed' as const, decision }
      })
      if (hooked.kind === 'rejected') {
        const message = hookFailureMessage(hooked.error)
        stageOutcomes.execute = { status: 'drop', detail: message }
        const decision: AdmissionDecision = {
          decision: 'dropped', eventId: event.id, residentId, dutyId: duty.id, reason: 'admission-hook', message,
        }
        await this.recordLedgerEntry(event, residentId, duty.id, stageOutcomes, startTimeMs, decision, triageRef)
        return decision
      }
      if (hooked.value.kind === 'withheld') return hooked.value.decision
      const executionDecision = hooked.value.decision
      // Charge the delivered trigger even if the subsequent ledger write fails.
      const finishedMs = this.options.clock.now().getTime()
      this.recordDedupe(residentId, duty.id, event.dedupeKey, finishedMs)
      this.recordActivation(residentId, duty.id, finishedMs, dayKey)
      stageOutcomes.execute = {
        status: executionDecision.decision === 'coalesced' ? 'coalesce' : 'pass',
        detail: `Topic ${executionDecision.topicKey} on session ${executionDecision.sessionId}`,
      }
      await this.recordLedgerEntry(event, residentId, duty.id, stageOutcomes, startTimeMs, executionDecision, triageRef)
      return executionDecision
    } finally {
      this.pendingActivations.delete(pending)
    }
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
   * Re-read pause, budget, concurrency, rules, and the resident, synchronously.
   * A charter revision change alone does not withhold the trigger.
   * A withheld result records its ledger entry only when `record` is called.
   */
  private assessDelivery(
    event: TriggerEvent,
    residentId: ResidentId,
    dutyId: DutyId,
    topicKey: TopicKey,
    current: PendingActivation,
  ): DeliveryAssessment {
    let fresh: ReturnType<ResidentService['get']>
    try {
      fresh = this.residents.get(residentId)
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'The resident store is unavailable.'
      return { kind: 'withheld', record: (outcomes, startMs, triageRef) =>
        this.dropUnavailable(event, residentId, dutyId, outcomes, startMs, message, triageRef) }
    }
    const duty = fresh?.state === 'archived' ? undefined : fresh?.charter.duties.find(spec => spec.id === dutyId)
    if (fresh === undefined || fresh.state === 'archived' || duty === undefined) {
      return { kind: 'withheld', record: (outcomes, startMs, triageRef) => this.dropUnavailable(
        event, residentId, dutyId, outcomes, startMs,
        'The resident or duty is no longer available for this trigger.', triageRef,
      ) }
    }
    const now = this.options.clock.now()
    const rule = evaluateRuleFilter(
      event, residentId, duty, fresh.charter, this.ruleStateExcept(current), now, this.options.globalDailyActivationCap,
    )
    if (rule.outcome !== 'pass') {
      return { kind: 'withheld', record: (outcomes, startMs, triageRef) =>
        this.recordRuleRejection(event, residentId, dutyId, rule, outcomes, startMs, triageRef) }
    }
    const dayKey = now.toISOString().slice(0, 10)
    const tokensToday = this.residentTokensUsed.get(`${residentId}:${dayKey}`) ?? 0
    const pendingTopics = this.pendingTopicsExcept(residentId, current)
    const admission = evaluateAdmissionCheck(
      residentId, fresh.charter, id => this.isPaused(id), this.residents, this.options.maxConcurrentThreads,
      tokensToday, { topicKey, pendingTopics },
    )
    if (admission.outcome === 'drop') {
      return { kind: 'withheld', record: async (outcomes, startMs, triageRef) => {
        outcomes.admission = { status: 'drop', detail: admission.message }
        const decision: AdmissionDecision = {
          decision: 'dropped', eventId: event.id, residentId, dutyId, reason: admission.reason, message: admission.message,
        }
        await this.recordLedgerEntry(event, residentId, dutyId, outcomes, startMs, decision, triageRef)
        return decision
      } }
    }
    return { kind: 'ready', duty }
  }

  private async dropUnavailable(
    event: TriggerEvent,
    residentId: ResidentId,
    dutyId: DutyId,
    stageOutcomes: Record<string, StageRecord>,
    startTimeMs: number,
    message: string,
    triageRef?: TriageDecision['triageRef'],
  ): Promise<AdmissionDecision> {
    stageOutcomes.admission = { status: 'drop', detail: message }
    const decision: AdmissionDecision = {
      decision: 'dropped', eventId: event.id, residentId, dutyId, reason: 'no-route', message,
    }
    await this.recordLedgerEntry(event, residentId, dutyId, stageOutcomes, startTimeMs, decision, triageRef)
    return decision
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
    event: TriggerEvent,
    residentId: ResidentId | undefined,
    dutyId: DutyId | undefined,
    stageOutcomes: Record<string, StageRecord>,
    startTimeMs: number,
    decision: AdmissionDecision,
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
