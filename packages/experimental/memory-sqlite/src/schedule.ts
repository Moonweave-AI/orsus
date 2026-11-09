/**
 * The cron-driven timer behind nightly consolidation, armed on the shared {@link Clock} port.
 * @module @moonweaveai/dsh-experimental-memory-sqlite/src/schedule
 */

import { ScheduleId, createCronScheduleRecord } from '@moonweaveai/dsh-schedule'
import { MAX_CLOCK_DELAY_MS, type Clock, type TimerHandle } from '@moonweaveai/dsh-util-time'

/** A five-field cron rule and the IANA zone it is evaluated in. */
export interface CronRule {
  readonly expression: string
  readonly timeZone: string
}

/**
 * Find the first occurrence of a cron rule after an instant.
 * @param rule - five-field expression and IANA zone.
 * @param after - exclusive lower bound.
 * @returns the next occurrence.
 * @throws {Error} when the expression or zone is invalid or no occurrence is representable; the Schedule package's
 * `ScheduleInputError` carries the reason.
 */
export function nextOccurrence(rule: CronRule, after: Date): Date {
  const record = createCronScheduleRecord(
    ScheduleId('memory-sqlite'), 'consolidate', { expression: rule.expression, time_zone: rule.timeZone }, after.getTime(), 'memory consolidation',
  )
  return new Date(record.scheduledAt)
}

/**
 * Repeating timer that runs one job at every occurrence of a cron rule. A failed run is reported and the next
 * occurrence is still armed, so one bad night does not stop the schedule. A wait longer than
 * {@link MAX_CLOCK_DELAY_MS} is split: the timer fires early and re-arms until the occurrence is due.
 *
 * On `systemClock` the pending timer keeps the process alive, as platform timers do, until {@link stop} clears it;
 * the owner calls `stop` on disposal.
 */
export class ConsolidationSchedule {
  private handle: TimerHandle | undefined
  private target = 0
  private stopped = false
  private running: Promise<void> | undefined

  /**
   * @param clock - time source and timer.
   * @param rule - when to run.
   * @param job - work to run at an occurrence; receives the instant it started.
   * @param report - receives a rejection from `job`.
   */
  constructor(
    private readonly clock: Clock,
    private readonly rule: CronRule,
    private readonly job: (at: Date) => Promise<void>,
    private readonly report: (error: unknown) => void,
  ) {}

  /** Arm the first occurrence. Call once. */
  start(): void {
    this.arm()
  }

  /**
   * Cancel the pending timer and wait for a run in progress, which finishes without re-arming.
   * @returns after no job is running.
   */
  async stop(): Promise<void> {
    this.stopped = true
    if (this.handle !== undefined) this.clock.clearTimeout(this.handle)
    await this.running
  }

  private arm(): void {
    const now = this.clock.now()
    this.target = nextOccurrence(this.rule, now).getTime()
    this.handle = this.clock.setTimeout(() => { this.fire() }, Math.min(this.target - now.getTime(), MAX_CLOCK_DELAY_MS))
  }

  private fire(): void {
    if (this.clock.now().getTime() < this.target) {
      this.arm()
      return
    }
    this.running = this.runOnce()
  }

  private async runOnce(): Promise<void> {
    try {
      await this.job(this.clock.now())
    } catch (error: unknown) {
      this.report(error)
    }
    if (!this.stopped) this.arm()
  }
}
