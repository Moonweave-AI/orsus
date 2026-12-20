/**
 * The canonical Social Attention Interrupt Gate (`ctx.intervention`): decides each notification using presence,
 * active hours, environment busy probes, quiet hours, focus blocks, user-model boundaries, and calibrated thresholds;
 * manages the Inner Thoughts thought reservoir, digests, and feedback learning.
 * @module @moonweaveai/orsus-experimental-intervention/service
 */

import { randomUUID } from 'node:crypto'
import { nextLocalOccurrence } from '@moonweaveai/orsus-experimental-duty'
import { localTime, windowContains } from '@moonweaveai/orsus-experimental-heartbeat'
import type { NewInboxItem } from '@moonweaveai/orsus-experimental-human-inbox/types'
import type { PrincipalId, ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type { Domain } from '@moonweaveai/orsus-storage-domain'
import type { Clock, TimerHandle } from '@moonweaveai/orsus-util-time'
import type { Config } from './config.ts'
import { InterventionError } from './errors.ts'
import { NotificationId, type FeedbackVerdict, type InterventionClass, type ThoughtId } from './ids.ts'
import { acceptanceProbability, applyVerdict, decide, usesChannels } from './policy.ts'
import {
  PresenceManager,
  type ActiveHoursPolicy,
  type EnvironmentBusyProbe,
  type InterruptReadiness,
  type PresenceProvider,
  type PresenceSnapshot,
  type PresenceTelemetry,
} from './presence.ts'
import {
  ThoughtReservoir,
  type ConsumeThoughtsOptions,
  type ThoughtInput,
  type ThoughtQuery,
  type ThoughtRecord,
} from './reservoir.ts'
import { interventionDomainSpec, thresholdKey } from './schema.ts'
import type {
  ClassResolver, DecisionReason, GateEvaluateRequest, GateEvaluateVerdict, HumanContextSource, InterventionService,
  NotificationRange, NotificationRecord, NotifyRequest, NotifyResult, Presence, ThresholdRecord,
} from './types.ts'

const DAY_MS = 86_400_000
const DEFAULT_RANGE_LIMIT = 100

/** Dependencies of {@link InterventionServiceImpl}. */
export interface InterventionServiceOptions {
  readonly clock: Clock
  /** Opened `intervention_feedback` domain; the caller closes it. */
  readonly domain: Domain<typeof interventionDomainSpec>
  /** Validated configuration. */
  readonly config: Config
  /**
   * Put an item in the human's inbox.
   * @param item - the item.
   * @returns when the inbox stored it; rejects when the inbox refuses it.
   */
  post(item: NewInboxItem): Promise<unknown>
  /**
   * Send a text on a configured channel thread; absent when no channels service is mounted.
   * @param thread - thread id from `channelThreads`.
   * @param text - the text.
   * @returns true when the text left, false when the channel refused it.
   */
  sendToChannel?(thread: string, text: string): Promise<boolean>
  /** Report a failure that does not stop the caller. */
  warn(message: string, error?: unknown): void
}

/** Excerpt of a body, cut on a character count. */
function excerpt(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`
}

/** Render a notification body with its evidence list. */
function renderBody(body: string, evidence: readonly string[]): string {
  return evidence.length === 0 ? body : `${body}\n\nEvidence:\n${evidence.map(entry => `- ${entry}`).join('\n')}`
}

function readinessReasonToDecisionReason(reason: string | undefined): DecisionReason {
  if (reason === 'user-typing') return 'user-typing'
  if (reason === 'outside-active-hours') return 'outside-active-hours'
  if (reason === 'idle-only-active-user') return 'idle-only'
  if (reason === 'do-not-disturb') return 'do-not-disturb'
  if (reason === 'focus-window' || reason === 'fullscreen-window') return 'focus-window'
  return 'environment-busy'
}

const HOUR_MS = 3_600_000

/** Default implementation of the canonical `ctx.intervention` Social Attention Interrupt Gate. */
export class InterventionServiceImpl implements InterventionService {
  private readonly sources: HumanContextSource[] = []
  private readonly resolvers: ClassResolver[] = []
  private readonly listeners = new Set<() => void>()
  private readonly dedupeSeen = new Map<string, number>()
  private readonly backoffByKey = new Map<string, { consecutiveRejects: number; untilAt: number }>()
  private tail: Promise<unknown> = Promise.resolve()
  private timer: TimerHandle | undefined
  private generation = 0

  /** Bounded Inner Thoughts thought reservoir. */
  readonly reservoir: ThoughtReservoir
  /** Presence, active-hours, and busy-probe manager. */
  readonly presence: PresenceManager

  /**
   * @param options - clock, storage, configuration, and delivery ports.
   */
  constructor(private readonly options: InterventionServiceOptions) {
    const notify = (): void => { this.emitChange() }
    const { config } = options
    const defaultActiveHours: ActiveHoursPolicy | undefined = config.activeHoursStart !== undefined && config.activeHoursEnd !== undefined
      ? {
        startHour: config.activeHoursStart,
        endHour: config.activeHoursEnd,
        timeZone: config.timeZone,
        idleOnly: config.idleOnly,
      }
      : config.idleOnly
        ? { startHour: 0, endHour: 24, timeZone: config.timeZone, idleOnly: true }
        : undefined
    this.reservoir = new ThoughtReservoir(options.clock, {
      maxItems: config.thoughtReservoirMaxItems,
      defaultHalfLifeMs: config.thoughtDefaultHalfLifeMs,
      minEffectiveScore: config.thoughtMinEffectiveScore,
      eligibleThreshold: config.thoughtEligibleThreshold,
    }, notify)
    this.presence = new PresenceManager(options.clock, {
      idleThresholdSeconds: config.idleThresholdSeconds,
      staleAfterMs: config.presenceStaleMs,
      ...(defaultActiveHours === undefined ? {} : { defaultActiveHours }),
      quietOverrideUrgency: config.quietOverrideUrgency,
    }, notify)
  }

  /** @inheritDoc */
  registerContext(source: HumanContextSource): () => void {
    this.sources.push(source)
    return () => {
      const index = this.sources.indexOf(source)
      if (index >= 0) this.sources.splice(index, 1)
    }
  }

  /** @inheritDoc */
  registerClassResolver(resolver: ClassResolver): () => void {
    this.resolvers.push(resolver)
    return () => {
      const index = this.resolvers.indexOf(resolver)
      if (index >= 0) this.resolvers.splice(index, 1)
    }
  }

  /** @inheritDoc */
  classOf(resident: ResidentId): InterventionClass {
    for (let index = this.resolvers.length - 1; index >= 0; index--) {
      const found = this.resolvers[index]?.classOf(resident)
      if (found !== undefined) return found
    }
    return 'other'
  }

  /** @inheritDoc */
  threshold(resident: ResidentId, agendaClass: InterventionClass): ThresholdRecord {
    return this.options.domain.table('thresholds').get(thresholdKey(resident, agendaClass)) ?? {
      resident, agendaClass, threshold: this.options.config.baseThreshold,
      accepts: 0, dismisses: 0, snoozes: 0, notUseful: 0, updatedAt: this.options.clock.now().getTime(),
    }
  }

  /** @inheritDoc */
  notification(id: NotificationId): NotificationRecord | undefined {
    return this.options.domain.table('notifications').get(id)
  }

  /** @inheritDoc */
  notifications(range: NotificationRange = {}): readonly NotificationRecord[] {
    const matching: NotificationRecord[] = []
    for (const [, record] of this.options.domain.table('notifications').entries()) {
      if (range.resident !== undefined && record.resident !== range.resident) continue
      if (range.human !== undefined && record.human !== range.human) continue
      if (range.outcome !== undefined && record.outcome !== range.outcome) continue
      matching.push(record)
    }
    return matching.sort((left, right) => right.decidedAt - left.decidedAt).slice(0, range.limit ?? DEFAULT_RANGE_LIMIT)
  }

  /** @inheritDoc */
  evaluateGate(request: GateEvaluateRequest): GateEvaluateVerdict {
    const now = this.options.clock.now().getTime()
    const synthetic: NotifyRequest = {
      resident: request.resident,
      human: request.human,
      audience: request.audience ?? 'owner',
      ...(request.agendaClass === undefined ? {} : { agendaClass: request.agendaClass }),
      title: request.title ?? 'Proactive update',
      body: request.body ?? 'Proactive notification evaluation.',
      value: request.value,
      urgency: request.urgency,
      confidence: request.confidence,
      ...(request.deadline === undefined ? {} : { deadline: request.deadline }),
    }
    const evaluated = this.scoreRequest(synthetic, now)
    return {
      action: evaluated.action,
      reason: evaluated.reason,
      score: evaluated.score,
      threshold: evaluated.threshold.threshold,
    }
  }

  /** @inheritDoc */
  notify(request: NotifyRequest): Promise<NotifyResult> {
    return this.serialize(() => this.decideAndDeliver(request))
  }

  /** @inheritDoc */
  feedback(notification: NotificationId, verdict: FeedbackVerdict): Promise<ThresholdRecord> {
    return this.serialize(() => this.rate(notification, verdict))
  }

  /** @inheritDoc */
  runDigest(): Promise<number> {
    return this.serialize(() => this.postDigests())
  }

  /** @inheritDoc */
  promoteDigest(id: NotificationId): Promise<NotificationRecord> {
    return this.serialize(() => this.promoteHeldNotification(id))
  }

  /** @inheritDoc */
  dismissDigest(id: NotificationId): Promise<NotificationRecord> {
    return this.serialize(() => this.dismissHeldNotification(id))
  }

  /** @inheritDoc */
  pushThought(input: ThoughtInput): ThoughtRecord {
    return this.reservoir.pushThought(input)
  }

  /** @inheritDoc */
  listThoughts(query: ThoughtQuery = {}): readonly ThoughtRecord[] {
    return this.reservoir.listThoughts(query)
  }

  /** @inheritDoc */
  consumeEligibleThoughts(
    options: ConsumeThoughtsOptions & { readonly ignorePresence?: boolean | undefined } = {},
  ): readonly ThoughtRecord[] {
    if (options.ignorePresence !== true && options.human !== undefined) {
      const readiness = this.presence.canInterruptNow(options.human)
      if (!readiness.allowed) return []
    }
    return this.reservoir.consumeEligibleThoughts(options)
  }

  /** @inheritDoc */
  pruneExpiredThoughts(nowMs?: number): number {
    return this.reservoir.pruneExpiredThoughts(nowMs)
  }

  /** @inheritDoc */
  dismissThought(id: ThoughtId): boolean {
    return this.reservoir.dismissThought(id)
  }

  /** @inheritDoc */
  async promoteThought(id: ThoughtId, human: PrincipalId): Promise<NotifyResult> {
    const thought = this.reservoir.getThought(id)
    if (thought === undefined) {
      throw new InterventionError(`thought '${id}' is not in the reservoir`, 'INTERVENTION_UNKNOWN_THOUGHT')
    }
    const result = await this.notify({
      resident: thought.resident,
      human,
      audience: 'owner',
      title: thought.topic,
      body: thought.detail === undefined ? thought.summary : `${thought.summary}\n\n${thought.detail}`,
      value: Math.max(thought.salience, 0.8),
      urgency: Math.max(thought.urgency, 0.8),
      confidence: Math.max(thought.confidence, 0.8),
      evidence: thought.evidence,
    })
    this.reservoir.markConsumed(id)
    return result
  }

  /** @inheritDoc */
  reportPresence(telemetry: PresenceTelemetry): PresenceSnapshot {
    return this.presence.reportPresence(telemetry)
  }

  /** @inheritDoc */
  getPresence(human: PrincipalId): PresenceSnapshot {
    return this.presence.getPresence(human)
  }

  /** @inheritDoc */
  isUserIdle(human: PrincipalId, minIdleSeconds?: number): boolean {
    return this.presence.isUserIdle(human, minIdleSeconds)
  }

  /** @inheritDoc */
  isWithinActiveHours(human: PrincipalId, at?: number, policy?: ActiveHoursPolicy): boolean {
    return this.presence.isWithinActiveHours(human, at, policy)
  }

  /** @inheritDoc */
  isEnvironmentBusy(
    human: PrincipalId,
    options?: { readonly excludeSessionId?: SessionId | undefined },
  ): { readonly busy: boolean; readonly reasons: readonly string[] } {
    return this.presence.isEnvironmentBusy(human, options)
  }

  /** @inheritDoc */
  registerPresenceProvider(provider: PresenceProvider): () => void {
    return this.presence.registerPresenceProvider(provider)
  }

  /** @inheritDoc */
  registerBusyProbe(probe: EnvironmentBusyProbe): () => void {
    return this.presence.registerBusyProbe(probe)
  }

  /** @inheritDoc */
  setActiveHours(human: PrincipalId, policy: ActiveHoursPolicy | undefined): void {
    this.presence.setActiveHours(human, policy)
  }

  /** @inheritDoc */
  getActiveHours(human: PrincipalId): ActiveHoursPolicy | undefined {
    return this.presence.getActiveHours(human)
  }

  /** @inheritDoc */
  canInterruptNow(
    human: PrincipalId,
    options: {
      readonly urgency?: number | undefined
      readonly at?: number | undefined
      readonly excludeSessionId?: SessionId | undefined
    } = {},
  ): InterruptReadiness {
    return this.presence.canInterruptNow(human, options)
  }

  /** @inheritDoc */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /**
   * Start the digest timer. Idempotent: a running timer is replaced.
   */
  start(): void {
    this.generation += 1
    this.arm(this.generation)
  }

  /**
   * Stop the digest timer and wait for work that is already running.
   * @returns when the queue is empty.
   */
  async stop(): Promise<void> {
    this.generation += 1
    if (this.timer !== undefined) this.options.clock.clearTimeout(this.timer)
    this.timer = undefined
    await this.tail
  }

  private emitChange(): void {
    for (const listener of this.listeners) {
      try {
        listener()
      } catch (_error: unknown) {
        // Observer listener failures must not interrupt gate delivery or persistence.
      }
    }
  }

  private serialize<T>(work: () => Promise<T>): Promise<T> {
    const run = this.tail.then(work, work)
    this.tail = run.catch(() => undefined)
    return run
  }

  private arm(generation: number): void {
    const { clock } = this.options
    const now = clock.now().getTime()
    this.timer = clock.setTimeout(() => {
      this.timer = undefined
      this.runDigest().catch((error: unknown) => {
        this.options.warn('intervention: the digest could not be posted; its messages stay pending.', error)
      }).finally(() => {
        if (generation === this.generation) this.arm(generation)
      })
    }, this.nextDigestAt(now) - now)
  }

  private nextDigestAt(after: number): number {
    const { timeZone, digestTimes } = this.options.config
    return Math.min(...digestTimes.map(time => nextLocalOccurrence(after, timeZone, time)))
  }

  private guard<T>(human: PrincipalId, read: (source: HumanContextSource) => T | undefined): T | undefined {
    for (let index = this.sources.length - 1; index >= 0; index--) {
      const source = this.sources[index]
      /* v8 ignore next -- the index stays inside the array. */
      if (source === undefined) continue
      try {
        const found = read(source)
        if (found !== undefined) return found
      } catch (error: unknown) {
        throw new InterventionError(`a context source failed for ${human}`, 'INTERVENTION_CONTEXT_FAILED', { cause: error })
      }
    }
    return undefined
  }

  private validate(request: NotifyRequest, now: number): void {
    const { config } = this.options
    const bad = (message: string): never => {
      throw new InterventionError(message, 'INTERVENTION_INVALID_SIGNAL')
    }
    if (request.title.trim() === '' || request.title.length > config.titleMaxChars) {
      bad(`title must have 1 to ${config.titleMaxChars} characters`)
    }
    if (request.body.trim() === '' || request.body.length > config.bodyMaxChars) {
      bad(`body must have 1 to ${config.bodyMaxChars} characters`)
    }
    for (const field of ['value', 'urgency', 'confidence'] as const) {
      const number = request[field]
      if (!Number.isFinite(number) || number < 0 || number > 1) bad(`${field} must be a number in [0, 1]`)
    }
    const evidence = request.evidence ?? []
    if (evidence.length > config.evidenceMaxItems || evidence.some(entry => entry.trim() === '' || entry.length > config.evidenceMaxChars)) {
      bad(`evidence takes at most ${config.evidenceMaxItems} entries of 1 to ${config.evidenceMaxChars} characters`)
    }
    if (request.deadline !== undefined && (!Number.isFinite(request.deadline) || request.deadline <= now)) {
      bad('deadline must be a future instant')
    }
  }

  private scoreRequest(request: NotifyRequest, now: number): {
    readonly agendaClass: InterventionClass
    readonly localDay: string
    readonly inQuietHours: boolean
    readonly presence: Presence
    readonly threshold: ThresholdRecord
    readonly digestAt: number
    readonly action: 'deliver' | 'digest' | 'drop'
    readonly reason: DecisionReason
    readonly score: number
  } {
    const { config, domain } = this.options
    const { human } = request
    const agendaClass = request.agendaClass ?? this.classOf(request.resident)
    const local = localTime(new Date(now), config.timeZone)
    const quietWindows = this.guard(human, source => source.quietHours?.(human)) ?? config.quietHours
    const inQuietHours = quietWindows.some(window => windowContains(window, local.minutes))
    const inFocusBlock = this.guard(human, source => source.focusBlock?.(human, now)) !== undefined
    const sourcePresence = this.guard(human, source => source.presence?.(human, now))
    const livePresence = this.presence.getPresence(human)
    const presence: Presence = sourcePresence ?? (
      livePresence.state === 'away' ? 'away' : livePresence.state === 'active' ? 'active' : 'unknown'
    )
    let boundaryCost = 0
    for (const source of this.sources) {
      try {
        for (const boundary of source.boundaries?.(human, request) ?? []) boundaryCost += boundary.cost
      } catch (error: unknown) {
        throw new InterventionError(`a context source failed for ${human}`, 'INTERVENTION_CONTEXT_FAILED', { cause: error })
      }
    }
    let spentToday = 0
    let spentLastHour = 0
    for (const [, record] of domain.table('notifications').entries()) {
      if (record.human !== human) continue
      if (record.deliveredDay === local.day) spentToday += 1
      if (record.outcome === 'delivered' && now - record.decidedAt < HOUR_MS) spentLastHour += 1
    }
    const threshold = this.threshold(request.resident, agendaClass)
    const digestAt = this.nextDigestAt(now)
    const decision = decide({
      signal: { value: request.value, urgency: request.urgency, confidence: request.confidence },
      situation: {
        inQuietHours, inFocusBlock, spentToday, boundaryCost, acceptance: acceptanceProbability(threshold, config),
      },
      threshold: threshold.threshold, now, deadline: request.deadline, nextDigestAt: digestAt,
    }, config)
    let action = decision.action
    let reason: DecisionReason = decision.reason
    const dedupeKey = request.dedupeKey?.trim()
    if (dedupeKey !== undefined && dedupeKey !== '' && config.dedupeWindowMs > 0) {
      const scopedDedupe = `${request.resident}:${human}:${dedupeKey}`
      const lastSeen = this.dedupeSeen.get(scopedDedupe)
      if (lastSeen !== undefined && now - lastSeen < config.dedupeWindowMs) {
        return {
          agendaClass,
          localDay: local.day,
          inQuietHours,
          presence,
          threshold,
          digestAt,
          action: 'drop',
          reason: 'duplicate',
          score: decision.score,
        }
      }
    }
    if (action === 'deliver' && config.hourlyInterruptions !== undefined && spentLastHour >= config.hourlyInterruptions) {
      const expected = request.value * request.urgency * request.confidence
      if (expected < config.digestMinSignal) {
        action = 'drop'
        reason = 'low-signal'
      } else if (request.deadline !== undefined && request.deadline <= digestAt) {
        action = 'drop'
        reason = 'deadline-before-digest'
      } else {
        action = 'digest'
        reason = 'hourly-cap'
      }
    }
    if (action === 'deliver' && config.backoffBaseMs > 0 && request.urgency < config.quietOverrideUrgency) {
      const backoffKey = `${request.resident}:${human}`
      const state = this.backoffByKey.get(backoffKey)
      if (state !== undefined && now < state.untilAt) {
        const expected = request.value * request.urgency * request.confidence
        if (expected < config.digestMinSignal) {
          action = 'drop'
          reason = 'low-signal'
        } else if (request.deadline !== undefined && request.deadline <= digestAt) {
          action = 'drop'
          reason = 'deadline-before-digest'
        } else {
          action = 'digest'
          reason = 'backoff'
        }
      }
    }
    if (action === 'deliver') {
      const readiness = this.presence.canInterruptNow(human, {
        urgency: request.urgency,
        at: now,
        ...(request.sourceSessionId === undefined ? {} : { excludeSessionId: request.sourceSessionId }),
      })
      if (!readiness.allowed) {
        const expected = request.value * request.urgency * request.confidence
        if (expected < config.digestMinSignal) {
          action = 'drop'
          reason = 'low-signal'
        } else if (request.deadline !== undefined && request.deadline <= digestAt) {
          action = 'drop'
          reason = 'deadline-before-digest'
        } else {
          action = 'digest'
          reason = readinessReasonToDecisionReason(readiness.reason)
        }
      }
    }
    return {
      agendaClass,
      localDay: local.day,
      inQuietHours,
      presence,
      threshold,
      digestAt,
      action,
      reason,
      score: decision.score,
    }
  }

  private async decideAndDeliver(request: NotifyRequest): Promise<NotifyResult> {
    const { config, domain, clock } = this.options
    const now = clock.now().getTime()
    this.validate(request, now)
    const evaluated = this.scoreRequest(request, now)
    const id = NotificationId(randomUUID())
    const evidence = request.evidence ?? []
    const routes: string[] = []
    if (evaluated.action === 'deliver') {
      try {
        await this.options.post({
          kind: 'alert',
          to: [request.human],
          from: { kind: 'agent', resident: request.resident },
          title: request.title,
          body: renderBody(request.body, evidence),
          basis: {
            trigger: `notify:${id}`,
            triage: `score ${evaluated.score.toFixed(2)} above threshold ${evaluated.threshold.threshold.toFixed(2)}`,
          },
          section: 'notify',
          expiresAt: request.deadline,
        })
      } catch (error: unknown) {
        throw new InterventionError('the inbox refused the notification', 'INTERVENTION_DELIVERY_FAILED', { cause: error })
      }
      routes.push('inbox')
      if (request.audience === 'owner' && this.options.sendToChannel !== undefined
        && usesChannels(request.urgency, evaluated.inQuietHours, evaluated.presence, config)) {
        for (const thread of config.channelThreads) {
          try {
            if (await this.options.sendToChannel(thread, `${request.title}\n\n${request.body}`)) routes.push(`channel:${thread}`)
            else this.options.warn(`intervention: channel thread '${thread}' refused the notification ${id}.`)
          } catch (error: unknown) {
            this.options.warn(`intervention: channel thread '${thread}' failed for the notification ${id}.`, error)
          }
        }
      }
    }
    const outcome = evaluated.action === 'deliver' ? 'delivered' : evaluated.action === 'digest' ? 'digest' : 'dropped'
    const dedupeKey = request.dedupeKey?.trim()
    if (dedupeKey !== undefined && dedupeKey !== '' && config.dedupeWindowMs > 0 && evaluated.reason !== 'duplicate') {
      this.dedupeSeen.set(`${request.resident}:${request.human}:${dedupeKey}`, now)
    }
    await domain.table('notifications').put(id, {
      id, resident: request.resident, agendaClass: evaluated.agendaClass, human: request.human, audience: request.audience,
      title: request.title, body: request.body, evidence,
      signal: { value: request.value, urgency: request.urgency, confidence: request.confidence },
      score: evaluated.score, threshold: evaluated.threshold.threshold, outcome, reason: evaluated.reason, decidedAt: now,
      ...request.deadline === undefined ? {} : { deadline: request.deadline },
      ...outcome === 'delivered' ? { deliveredDay: evaluated.localDay } : {},
      routes,
    })
    this.emitChange()
    return {
      id, outcome, reason: evaluated.reason, score: evaluated.score, threshold: evaluated.threshold.threshold, routes,
      ...outcome === 'digest' ? { digestAt: evaluated.digestAt } : {},
    }
  }

  private async promoteHeldNotification(id: NotificationId): Promise<NotificationRecord> {
    const { domain, clock, config } = this.options
    const record = domain.table('notifications').get(id)
    if (record === undefined) {
      throw new InterventionError(`notification '${id}' is not stored`, 'INTERVENTION_UNKNOWN_NOTIFICATION')
    }
    if (record.outcome === 'delivered') return record
    const now = clock.now().getTime()
    const localDay = localTime(new Date(now), config.timeZone).day
    try {
      await this.options.post({
        kind: 'alert',
        to: [record.human],
        from: { kind: 'agent', resident: record.resident },
        title: record.title,
        body: renderBody(record.body, record.evidence),
        basis: { trigger: `notify-promoted:${record.id}` },
        section: 'notify',
        expiresAt: record.deadline,
      })
    } catch (error: unknown) {
      throw new InterventionError('the inbox refused the promoted notification', 'INTERVENTION_DELIVERY_FAILED', { cause: error })
    }
    const updated: NotificationRecord = {
      ...record,
      outcome: 'delivered',
      reason: 'positive-score',
      deliveredDay: localDay,
      digestedAt: now,
      routes: record.routes.includes('inbox') ? record.routes : [...record.routes, 'inbox'],
    }
    await domain.table('notifications').put(id, updated)
    this.emitChange()
    return updated
  }

  private async dismissHeldNotification(id: NotificationId): Promise<NotificationRecord> {
    const { domain, clock } = this.options
    const record = domain.table('notifications').get(id)
    if (record === undefined) {
      throw new InterventionError(`notification '${id}' is not stored`, 'INTERVENTION_UNKNOWN_NOTIFICATION')
    }
    const now = clock.now().getTime()
    const updated: NotificationRecord = {
      ...record,
      outcome: 'dropped',
      reason: 'dismissed',
      digestedAt: now,
    }
    await domain.table('notifications').put(id, updated)
    this.emitChange()
    return updated
  }

  private async rate(id: NotificationId, verdict: FeedbackVerdict): Promise<ThresholdRecord> {
    const { domain, clock, config } = this.options
    const record = domain.table('notifications').get(id)
    if (record === undefined) {
      throw new InterventionError(`notification '${id}' is not stored`, 'INTERVENTION_UNKNOWN_NOTIFICATION')
    }
    if (record.feedback !== undefined) {
      throw new InterventionError(`notification '${id}' already has feedback`, 'INTERVENTION_FEEDBACK_RECORDED')
    }
    if (record.outcome === 'dropped' || (record.outcome === 'digest' && record.digestedAt === undefined)) {
      throw new InterventionError(`notification '${id}' has not reached the human`, 'INTERVENTION_NOT_SHOWN')
    }
    const now = clock.now().getTime()
    const updated = applyVerdict(this.threshold(record.resident, record.agendaClass), verdict, config, now)
    await domain.table('thresholds').put(thresholdKey(record.resident, record.agendaClass), updated)
    const backoffKey = `${record.resident}:${record.human}`
    if (verdict === 'accept') {
      this.backoffByKey.delete(backoffKey)
    } else if (config.backoffBaseMs > 0 && (verdict === 'dismiss' || verdict === 'not-useful')) {
      const previous = this.backoffByKey.get(backoffKey)
      const consecutiveRejects = (previous?.consecutiveRejects ?? 0) + 1
      const delayMs = Math.min(config.backoffMaxMs, config.backoffBaseMs * 2 ** (consecutiveRejects - 1))
      this.backoffByKey.set(backoffKey, { consecutiveRejects, untilAt: now + delayMs })
    }
    await domain.table('notifications').put(id, verdict === 'snooze'
      ? { ...record, outcome: 'digest', digestedAt: undefined, feedback: { verdict, at: now } }
      : { ...record, feedback: { verdict, at: now } })
    this.emitChange()
    return updated
  }

  private async postDigests(): Promise<number> {
    const { domain, clock, config } = this.options
    const now = clock.now().getTime()
    const table = domain.table('notifications')
    const groups = new Map<string, NotificationRecord[]>()
    for (const [key, record] of [...table.entries()]) {
      if (record.outcome !== 'digest' || record.digestedAt !== undefined) {
        if ((record.digestedAt ?? record.decidedAt) < now - config.retentionDays * DAY_MS) await table.delete(key)
        continue
      }
      if (record.deadline !== undefined && record.deadline <= now) {
        await table.put(key, { ...record, outcome: 'dropped', reason: 'deadline-before-digest' })
        continue
      }
      const group = `${record.human}\u0000${record.resident}`
      groups.set(group, [...groups.get(group) ?? [], record])
    }
    let posted = 0
    let failure: InterventionError | undefined
    for (const entries of groups.values()) {
      const [first] = entries
      /* v8 ignore next -- a group holds at least one entry. */
      if (first === undefined) continue
      const listed = entries.sort((left, right) => right.score - left.score).slice(0, config.digestMaxEntries)
      try {
        await this.options.post({
          kind: 'brief',
          to: [first.human],
          from: { kind: 'agent', resident: first.resident },
          title: `${listed.length} ${listed.length === 1 ? 'notification' : 'notifications'} held for your digest`,
          body: listed.map(entry => `- ${entry.title}: ${excerpt(entry.body, 160)}`).join('\n')
            + (entries.length > listed.length ? `\n(${entries.length - listed.length} more wait for the next digest)` : ''),
          basis: { trigger: 'notify-digest' },
          section: 'notify',
        })
      } catch (error: unknown) {
        failure ??= new InterventionError('the inbox refused a digest', 'INTERVENTION_DELIVERY_FAILED', { cause: error })
        continue
      }
      for (const entry of listed) await table.put(entry.id, { ...entry, digestedAt: now })
      posted += listed.length
    }
    if (posted > 0) this.emitChange()
    if (failure !== undefined) throw failure
    return posted
  }
}
