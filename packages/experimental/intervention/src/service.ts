/**
 * The intervention service: decides each notification, delivers it to the inbox and channels, keeps the digest,
 * and learns thresholds from ratings.
 * @module @moonweaveai/cantilune-experimental-intervention/service
 */

import { randomUUID } from 'node:crypto'
import { nextLocalOccurrence } from '@moonweaveai/cantilune-experimental-duty'
import { localTime, windowContains } from '@moonweaveai/cantilune-experimental-heartbeat'
import type { NewInboxItem } from '@moonweaveai/cantilune-experimental-human-inbox/types'
import type { PrincipalId, ResidentId } from '@moonweaveai/cantilune-experimental-resident/types'
import type { Domain } from '@moonweaveai/cantilune-storage-domain'
import type { Clock, TimerHandle } from '@moonweaveai/cantilune-util-time'
import type { Config } from './config.ts'
import { InterventionError } from './errors.ts'
import { NotificationId, type FeedbackVerdict, type InterventionClass } from './ids.ts'
import { acceptanceProbability, applyVerdict, decide, usesChannels } from './policy.ts'
import { interventionDomainSpec, thresholdKey } from './schema.ts'
import type {
  ClassResolver, HumanContextSource, InterventionService, NotificationRange, NotificationRecord, NotifyRequest,
  NotifyResult, Presence, ThresholdRecord,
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

/** Default implementation of the `ctx.intervention` service. */
export class InterventionServiceImpl implements InterventionService {
  private readonly sources: HumanContextSource[] = []
  private readonly resolvers: ClassResolver[] = []
  private tail: Promise<unknown> = Promise.resolve()
  private timer: TimerHandle | undefined
  private generation = 0

  /**
   * @param options - clock, storage, configuration, and delivery ports.
   */
  constructor(private readonly options: InterventionServiceOptions) {}

  registerContext(source: HumanContextSource): () => void {
    this.sources.push(source)
    return () => {
      const index = this.sources.indexOf(source)
      if (index >= 0) this.sources.splice(index, 1)
    }
  }

  registerClassResolver(resolver: ClassResolver): () => void {
    this.resolvers.push(resolver)
    return () => {
      const index = this.resolvers.indexOf(resolver)
      if (index >= 0) this.resolvers.splice(index, 1)
    }
  }

  classOf(resident: ResidentId): InterventionClass {
    for (let index = this.resolvers.length - 1; index >= 0; index--) {
      const found = this.resolvers[index]?.classOf(resident)
      if (found !== undefined) return found
    }
    return 'other'
  }

  threshold(resident: ResidentId, agendaClass: InterventionClass): ThresholdRecord {
    return this.options.domain.table('thresholds').get(thresholdKey(resident, agendaClass)) ?? {
      resident, agendaClass, threshold: this.options.config.baseThreshold,
      accepts: 0, dismisses: 0, snoozes: 0, notUseful: 0, updatedAt: this.options.clock.now().getTime(),
    }
  }

  notification(id: NotificationId): NotificationRecord | undefined {
    return this.options.domain.table('notifications').get(id)
  }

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

  notify(request: NotifyRequest): Promise<NotifyResult> {
    return this.serialize(() => this.decideAndDeliver(request))
  }

  feedback(notification: NotificationId, verdict: FeedbackVerdict): Promise<ThresholdRecord> {
    return this.serialize(() => this.rate(notification, verdict))
  }

  runDigest(): Promise<number> {
    return this.serialize(() => this.postDigests())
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

  private async decideAndDeliver(request: NotifyRequest): Promise<NotifyResult> {
    const { config, domain, clock } = this.options
    const now = clock.now().getTime()
    this.validate(request, now)
    const { human } = request
    const agendaClass = request.agendaClass ?? this.classOf(request.resident)
    const local = localTime(new Date(now), config.timeZone)
    const quietWindows = this.guard(human, source => source.quietHours?.(human)) ?? config.quietHours
    const inQuietHours = quietWindows.some(window => windowContains(window, local.minutes))
    const inFocusBlock = this.guard(human, source => source.focusBlock?.(human, now)) !== undefined
    const presence: Presence = this.guard(human, source => source.presence?.(human, now)) ?? 'unknown'
    let boundaryCost = 0
    for (const source of this.sources) {
      try {
        for (const boundary of source.boundaries?.(human, request) ?? []) boundaryCost += boundary.cost
      } catch (error: unknown) {
        throw new InterventionError(`a context source failed for ${human}`, 'INTERVENTION_CONTEXT_FAILED', { cause: error })
      }
    }
    let spentToday = 0
    for (const [, record] of domain.table('notifications').entries()) {
      if (record.human === human && record.deliveredDay === local.day) spentToday += 1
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
    const id = NotificationId(randomUUID())
    const evidence = request.evidence ?? []
    const routes: string[] = []
    if (decision.action === 'deliver') {
      try {
        await this.options.post({
          kind: 'alert',
          to: [human],
          from: { kind: 'agent', resident: request.resident },
          title: request.title,
          body: renderBody(request.body, evidence),
          basis: { trigger: `notify:${id}`, triage: `score ${decision.score.toFixed(2)} above threshold ${threshold.threshold.toFixed(2)}` },
          section: 'notify',
          expiresAt: request.deadline,
        })
      } catch (error: unknown) {
        throw new InterventionError('the inbox refused the notification', 'INTERVENTION_DELIVERY_FAILED', { cause: error })
      }
      routes.push('inbox')
      if (request.audience === 'owner' && this.options.sendToChannel !== undefined && usesChannels(request.urgency, inQuietHours, presence, config)) {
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
    const outcome = decision.action === 'deliver' ? 'delivered' : decision.action === 'digest' ? 'digest' : 'dropped'
    await domain.table('notifications').put(id, {
      id, resident: request.resident, agendaClass, human, audience: request.audience,
      title: request.title, body: request.body, evidence,
      signal: { value: request.value, urgency: request.urgency, confidence: request.confidence },
      score: decision.score, threshold: threshold.threshold, outcome, reason: decision.reason, decidedAt: now,
      ...request.deadline === undefined ? {} : { deadline: request.deadline },
      ...outcome === 'delivered' ? { deliveredDay: local.day } : {},
      routes,
    })
    return {
      id, outcome, reason: decision.reason, score: decision.score, threshold: threshold.threshold, routes,
      ...outcome === 'digest' ? { digestAt } : {},
    }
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
    await domain.table('notifications').put(id, verdict === 'snooze'
      ? { ...record, outcome: 'digest', digestedAt: undefined, feedback: { verdict, at: now } }
      : { ...record, feedback: { verdict, at: now } })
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
    if (failure !== undefined) throw failure
    return posted
  }
}
