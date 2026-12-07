/** Host port for recurring plugin dispatches with no Session reminder or prompt. */

import { createHash } from 'node:crypto'
import { type Context, Service } from '@moonweaveai/cordis'
import type { Branded } from '@moonweaveai/cantilune-brand'
import type { Domain } from '@moonweaveai/cantilune-storage-domain'
import {
  firstCronScheduleTarget, firstEveryScheduleTarget, parseCronInput,
  resolveCronOccurrence, resolveEveryOccurrence, ScheduleInputError, ScheduleLogError,
} from './domain.ts'
import {
  scheduleDispatchDomain, scheduleDispatchKey,
  type DispatchSchedule, type ScheduleDispatchKey, type ScheduleDispatchOwnerId,
} from './dispatch-storage.ts'
import { MAX_TIMER_DELAY_MS } from './runtime.ts'
import type { CronInput, ScheduleId } from './types.ts'

export { ScheduleDispatchOwnerId } from './dispatch-storage.ts'

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Host-only recurring dispatch for plugins. */
    scheduleDispatch: ScheduleDispatchService
  }
}

/** Identity of a nominal occurrence of one owner's recurring dispatch rule. */
export type ScheduleDispatchOccurrenceId = Branded<'ScheduleDispatchOccurrenceId'>

/** One recurring timing rule, supplied by the consumer's authoritative registry. */
export interface RecurringDispatchRule {
  /** Stable identity within the owner. */
  readonly id: ScheduleId
  /** Fixed-rate or local-calendar timing. */
  readonly timing: { readonly kind: 'every'; readonly everySeconds: number }
    | { readonly kind: 'cron'; readonly cron: CronInput }
  /** Maximum nonnegative delay, distributed deterministically over rule identity and nominal occurrence. */
  readonly jitterMinutes: number
}

/** One eligible occurrence. */
export interface RecurringDispatchOccurrence {
  /** Stable across redelivery of this nominal occurrence. */
  readonly id: ScheduleDispatchOccurrenceId
  /** The rule that produced this occurrence. */
  readonly ruleId: ScheduleId
  /** Nominal wall-clock target in UTC, before jitter. */
  readonly scheduledAt: string
}

/** Consumer registration scoped to one Host effect. */
export interface RecurringDispatchSource {
  /** Stable owner id, unique among active registrations. */
  readonly owner: ScheduleDispatchOwnerId
  /**
   * Read the owner's complete current set of rules.
   * @returns A synchronous snapshot used to reconcile durable targets.
   */
  rules(): readonly RecurringDispatchRule[]
  /**
   * Accept one latest eligible occurrence and wait for the consumer's durable decision.
   * @param occurrence - Rule and nominal target identities.
   * @param signal - Aborts when the registration or service unloads.
   * @returns Nothing for a settled occurrence, or a UTC retry time that keeps this nominal occurrence pending.
   * Elapsed retry times run on the next timer tick.
   */
  dispatch(occurrence: RecurringDispatchOccurrence, signal: AbortSignal): Promise<void | { readonly retryAt: string }>
}

/** Control handle for a live recurring dispatch registration. */
export interface RecurringDispatchRegistration {
  /**
   * Reconcile timing and arm the timer. Removed rules lose their saved target.
   * This waits for durable reconciliation. Invalid configuration or storage failure rejects and leaves the timer disarmed.
   */
  refresh(): Promise<void>
  /**
   * Stop dispatch and drain in-flight work. A later registration can recover unacknowledged targets.
   */
  dispose(): Promise<void>
}

type DispatchDomain = Domain<typeof scheduleDispatchDomain>
type Timing = DispatchSchedule['timing']

function requireIdentity(id: string, label: string): void {
  if (id === '' || id.trim() !== id) {
    throw new ScheduleInputError('invalid_rule', `schedule dispatch ${label} must be nonempty and trimmed`)
  }
}

function normalizeTiming(timing: RecurringDispatchRule['timing']): Timing {
  return timing.kind === 'every'
    ? { kind: 'every', everySeconds: timing.everySeconds }
    : { kind: 'cron', ...parseCronInput(timing.cron) }
}

function sameTiming(left: Timing, right: Timing): boolean {
  if (left.kind === 'every') return right.kind === 'every' && left.everySeconds === right.everySeconds
  return right.kind === 'cron' && left.expression === right.expression && left.timeZone === right.timeZone
}

/** Delay in `[0, minutes]` fixed by the rule key and its pending nominal target, so each occurrence has its own offset. */
function jitterMs(key: ScheduleDispatchKey, scheduledAt: string, minutes: number): number {
  if (minutes === 0) return 0
  const seed = createHash('sha256').update(JSON.stringify([key, scheduledAt])).digest().readBigUInt64BE()
  return Number(seed % (BigInt(minutes * 60_000) + 1n))
}

function resolveOccurrence(rule: DispatchSchedule, at: number) {
  const input = { ...rule.timing, scheduledAt: rule.scheduledAt }
  return input.kind === 'every' ? resolveEveryOccurrence(input, at) : resolveCronOccurrence(input, at)
}

/** Latest eligible nominal target; newer jitter-delayed targets remain pending. */
function dispatchPlan(key: ScheduleDispatchKey, rule: DispatchSchedule, now: number) {
  if (rule.retryAt !== undefined) {
    const wakeAt = Date.parse(rule.retryAt)
    return now < wakeAt ? { wakeAt } : { wakeAt: now, occurrence: resolveOccurrence(rule, Date.parse(rule.scheduledAt)) }
  }
  const first = Date.parse(rule.scheduledAt)
  if (now < first) return { wakeAt: first }
  let candidate = resolveOccurrence(rule, now)
  let wakeAt = candidate.nextScheduledAt === undefined ? Infinity : Date.parse(candidate.nextScheduledAt)
  while (true) {
    const nominal = Date.parse(candidate.occurrenceAt)
    const dueAt = nominal + jitterMs(key, candidate.occurrenceAt, rule.jitterMinutes)
    if (dueAt <= now) return { wakeAt: now, occurrence: candidate }
    wakeAt = Math.min(wakeAt, dueAt)
    if (nominal === first) return { wakeAt }
    candidate = resolveOccurrence(rule, nominal - 1)
  }
}

class DispatchRegistration {
  private readonly controller = new AbortController()
  private timer: ReturnType<typeof setTimeout> | undefined
  private tail = Promise.resolve()
  private readonly failed = new Set<ScheduleDispatchKey>()

  constructor(
    private readonly ctx: Context,
    private readonly domain: Promise<DispatchDomain>,
    private readonly source: RecurringDispatchSource,
  ) {}

  async refresh(): Promise<void> {
    this.controller.signal.throwIfAborted()
    this.clearTimer()
    await this.enqueue(async () => {
      this.clearTimer()
      const domain = await this.domain
      this.controller.signal.throwIfAborted()
      const rules = this.source.rules()
      const now = Date.now()
      await domain.transaction((tx) => {
        const table = tx.table('rules')
        const retained = new Set<ScheduleDispatchKey>()
        for (const rule of rules) {
          requireIdentity(rule.id, 'rule id')
          if (!Number.isInteger(rule.jitterMinutes) || rule.jitterMinutes < 0
            || !Number.isSafeInteger(rule.jitterMinutes * 60_000)) {
            throw new ScheduleInputError('invalid_rule', `schedule dispatch rule ${JSON.stringify(rule.id)} has invalid jitter minutes`)
          }
          const key = scheduleDispatchKey(this.source.owner, rule.id)
          if (retained.has(key)) {
            throw new ScheduleInputError('invalid_rule', `duplicate schedule dispatch rule ${JSON.stringify(rule.id)}`)
          }
          retained.add(key)
          const timing = normalizeTiming(rule.timing)
          const saved = table.get(key)
          if (saved !== undefined && sameTiming(saved.timing, timing) && saved.jitterMinutes === rule.jitterMinutes) continue
          const scheduledAt = timing.kind === 'every'
            ? firstEveryScheduleTarget(timing.everySeconds, now)
            : firstCronScheduleTarget(timing.expression, timing.timeZone, now)
          table.put(key, {
            owner: this.source.owner, id: rule.id, timing, jitterMinutes: rule.jitterMinutes, scheduledAt, status: 'active',
          })
        }
        for (const [key, schedule] of table.entries()) {
          if (schedule.owner === this.source.owner && !retained.has(key)) table.delete(key)
        }
      })
      this.failed.clear()
      this.arm(domain)
    })
  }

  async stop(): Promise<void> {
    this.controller.abort()
    this.clearTimer()
    await this.tail
  }

  private enqueue(work: () => Promise<void>): Promise<void> {
    const result = this.tail.then(work)
    this.tail = result.catch(() => undefined)
    return result
  }

  private clearTimer(): void {
    if (this.timer !== undefined) clearTimeout(this.timer)
    this.timer = undefined
  }

  private active(domain: DispatchDomain): readonly [ScheduleDispatchKey, DispatchSchedule][] {
    return [...domain.table('rules').entries()].filter(([, rule]) => rule.owner === this.source.owner && rule.status === 'active')
  }

  private arm(domain: DispatchDomain): void {
    this.clearTimer()
    if (this.controller.signal.aborted) return
    const now = Date.now()
    let delay = Infinity
    for (const [key, rule] of this.active(domain)) {
      if (!this.failed.has(key)) delay = Math.min(delay, dispatchPlan(key, rule, now).wakeAt - now)
    }
    if (delay === Infinity) return
    this.timer = setTimeout(() => {
      this.timer = undefined
      void this.enqueue(async () => { await this.drive(domain) }).catch((error: unknown) => {
        this.ctx.logger.error(
          `Schedule dispatch owner ${JSON.stringify(this.source.owner)} stopped. Inspect timing storage before restarting dispatch.`,
          error,
        )
      })
    }, Math.min(Math.max(0, delay), MAX_TIMER_DELAY_MS))
    this.timer.unref()
  }

  private async drive(domain: DispatchDomain): Promise<void> {
    this.clearTimer()
    const table = domain.table('rules')
    const signal = this.controller.signal
    for (const [key, rule] of this.active(domain)) {
      if (signal.aborted) return
      if (this.failed.has(key)) continue
      const plan = dispatchPlan(key, rule, Date.now())
      if (plan.occurrence === undefined) continue
      const { occurrenceAt, nextScheduledAt } = plan.occurrence
      try {
        await table.put(key, { ...rule, scheduledAt: occurrenceAt, retryAt: rule.retryAt ?? occurrenceAt })
        const result = await this.ctx.agents.withoutInitiator(() => this.source.dispatch({
          id: JSON.stringify([key, occurrenceAt]) as ScheduleDispatchOccurrenceId,
          ruleId: rule.id,
          scheduledAt: occurrenceAt,
        }, signal))
        if (result !== undefined) {
          if (!Number.isFinite(Date.parse(result.retryAt))) {
            throw new ScheduleInputError('invalid_rule', 'schedule dispatch retryAt must be a UTC instant')
          }
          await table.put(key, { ...rule, scheduledAt: occurrenceAt, retryAt: result.retryAt, lastFailure: undefined })
          continue
        }
        await table.put(key, {
          ...rule,
          retryAt: undefined,
          scheduledAt: nextScheduledAt ?? occurrenceAt,
          status: nextScheduledAt === undefined ? 'inactive' : 'active',
          lastFailure: undefined,
        })
      } catch (error) {
        // A fenced domain must stop the entire drive before it uses another cached rule.
        table.get(key)
        this.failed.add(key)
        // oxlint-disable-next-line typescript/no-unnecessary-condition -- Dispatch awaits can abort the registration.
        if (error !== signal.reason || !signal.aborted) {
          this.ctx.logger.warn(
            `Schedule dispatch ${key} was not acknowledged; it remains pending and may have reached its consumer. `
              + 'Inspect the consumer before refreshing or restarting dispatch.',
            error,
          )
          await table.put(key, {
            ...rule,
            scheduledAt: occurrenceAt,
            retryAt: rule.retryAt ?? occurrenceAt,
            lastFailure: { scheduledAt: occurrenceAt, failedAt: new Date().toISOString(), code: 'dispatch_failed' },
          })
        }
      }
    }
    this.arm(domain)
  }
}

/**
 * Schedule-owned Host service for recurring dispatch to trusted local consumers.
 * A crash between consumer acceptance and timing acknowledgement can repeat an occurrence.
 */
export class ScheduleDispatchService extends Service {
  static inject = ['storageDomain', 'agents']

  private readonly domain: Promise<DispatchDomain>
  private readonly owners = new Map<ScheduleDispatchOwnerId, DispatchRegistration>()
  private closing = false

  /** @param ctx - Host services for durable timing and detached dispatch authority. */
  constructor(ctx: Context) {
    super(ctx, 'scheduleDispatch')
    this.domain = ctx.storageDomain.open(scheduleDispatchDomain).then(async (domain) => {
      for (const [key, rule] of domain.table('rules').entries()) {
        if (key !== scheduleDispatchKey(rule.owner, rule.id)) {
          try {
            await domain.close()
          } catch (error) {
            ctx.logger.error('Schedule dispatch storage could not close after a key mismatch.', error)
          }
          throw new ScheduleLogError(`Schedule dispatch storage key ${JSON.stringify(key)} differs from its stored owner and rule ids.`)
        }
      }
      return domain
    })
    ctx.effect(() => async () => {
      this.closing = true
      await Promise.all([...this.owners.values()].map(owner => owner.stop()))
      this.owners.clear()
      const domain = await this.domain.catch(() => undefined)
      await domain?.close()
    }, 'scheduleDispatch.lifecycle')
  }

  async [Service.init](): Promise<void> {
    await this.domain
  }

  /**
   * Register a unique owner without changing its durable schedule until refresh.
   * Consumers register their cleanup with their own plugin effect and refresh after source changes.
   * @param source - Live rule reader and dispatch callback for an exact owner.
   * @returns The owner's refresh and awaitable unregister operations.
   */
  register(source: RecurringDispatchSource): RecurringDispatchRegistration {
    if (this.closing) throw new ScheduleInputError('invalid_rule', 'schedule dispatch service is closing')
    requireIdentity(source.owner, 'owner id')
    const owner = source.owner
    if (this.owners.has(owner)) {
      throw new ScheduleInputError('invalid_rule', `schedule dispatch owner ${JSON.stringify(owner)} is already registered`)
    }
    const registration = new DispatchRegistration(this.ctx, this.domain, source)
    const dispose = this.ctx.effect(() => {
      this.owners.set(owner, registration)
      return async () => {
        await registration.stop()
        this.owners.delete(owner)
      }
    }, `scheduleDispatch.register(${owner})`)
    return {
      refresh: () => registration.refresh(),
      dispose,
    }
  }
}
