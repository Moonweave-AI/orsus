/**
 * Timers, serialization, and teardown shared by every account.
 * @module @moonweaveai/cantilune-experimental-connectors/runtime
 */

import { MAX_CLOCK_DELAY_MS, type Clock, type TimerHandle } from '@moonweaveai/cantilune-util-time'
import { ConnectorError, toError } from './errors.ts'

/** Timing settings of one account's renewal loop. */
export interface RenewalTiming {
  /** Milliseconds before expiry at which a watch is renewed. */
  readonly renewBeforeMs: number
  /** Milliseconds before a failed renewal or sync repeats. */
  readonly retryMs: number
}

/**
 * Owns everything an account runs after it starts: renewal timers, queued sync work, and the abort signal of its
 * provider calls. `dispose` leaves no timer armed and no call in flight.
 */
export class AccountRuntime {
  private readonly controller = new AbortController()
  private readonly timers = new Map<string, TimerHandle>()
  private readonly inflight = new Set<Promise<unknown>>()
  private chain: Promise<unknown> = Promise.resolve()
  private disposing: Promise<void> | undefined

  /**
   * @param clock - timer source.
   * @param timing - renewal and retry delays.
   * @param report - receives failures of background work.
   */
  constructor(
    private readonly clock: Clock,
    private readonly timing: RenewalTiming,
    private readonly report: (where: string, error: Error) => void,
  ) {}

  /** Aborts when the account disposes. */
  get signal(): AbortSignal {
    return this.controller.signal
  }

  /**
   * Run work after earlier serialized work, one at a time.
   * @param work - the work.
   * @returns the work's result; a failure rejects this call without blocking later work.
   * @throws ConnectorError `CONNECTOR_CLOSED` (as a rejection) when the account disposed.
   */
  serial<T>(work: () => Promise<T>): Promise<T> {
    if (this.controller.signal.aborted) return Promise.reject(new ConnectorError('connector account is closed', 'CONNECTOR_CLOSED'))
    const run = this.chain.then(work, work)
    this.chain = run.catch(() => undefined)
    return this.track(run)
  }

  /**
   * Run work now without blocking the caller; a failure is reported and repeats after the retry delay.
   * @param key - timer key naming the work.
   * @param work - the work.
   */
  background(key: string, work: () => Promise<void>): void {
    if (this.controller.signal.aborted) return
    const run = this.serial(work).catch((error: unknown) => {
      this.fail(key, error)
      this.after(key, this.timing.retryMs, () => { this.background(key, work) })
    })
    void run
  }

  /**
   * Run work repeatedly until disposal, as a tracked task outside the serial queue. The work must block until
   * it has something to report, as an IMAP IDLE call does; a failure is reported and followed by the retry delay.
   * @param key - timer key naming the loop.
   * @param work - one iteration.
   */
  loop(key: string, work: () => Promise<void>): void {
    const run = (async () => {
      while (!this.controller.signal.aborted) {
        try {
          await work()
        } catch (error: unknown) {
          this.fail(key, error)
          await this.sleep(key, this.timing.retryMs)
        }
      }
    })()
    void this.track(run)
  }

  /**
   * Wait on the clock.
   * @param key - timer key; it replaces an earlier timer of the same key.
   * @param delayMs - delay.
   * @returns resolution when the delay ends or the account disposes.
   */
  sleep(key: string, delayMs: number): Promise<void> {
    return new Promise<void>((resolve) => {
      if (this.controller.signal.aborted) {  resolve(); return }
      this.controller.signal.addEventListener('abort', () => { resolve() }, { once: true })
      this.after(key, delayMs, resolve)
    })
  }

  /**
   * Arm a timer under a key, replacing the earlier timer of that key.
   * @param key - timer key.
   * @param delayMs - delay; a delay above the clock's maximum chains shorter timers.
   * @param fire - runs when the delay ends.
   */
  after(key: string, delayMs: number, fire: () => void): void {
    this.cancel(key)
    if (this.controller.signal.aborted) return
    const step = Math.min(delayMs, MAX_CLOCK_DELAY_MS)
    const handle = this.clock.setTimeout(() => {
      this.timers.delete(key)
      if (delayMs > step) this.after(key, delayMs - step, fire)
      else fire()
    }, step)
    this.timers.set(key, handle)
  }

  /**
   * Keep a watch alive: renew it `renewBeforeMs` before each expiry, and again after `retryMs` when a renewal fails.
   * @param key - timer key of the watch.
   * @param expiresAt - current expiry in Unix epoch milliseconds.
   * @param renew - replaces the watch and returns the new expiry.
   */
  keepAlive(key: string, expiresAt: number, renew: () => Promise<number>): void {
    const delay = Math.max(0, expiresAt - this.timing.renewBeforeMs - this.clock.now().getTime())
    this.after(key, delay, () => { this.renewNow(key, renew) })
  }

  private renewNow(key: string, renew: () => Promise<number>): void {
    this.serial(renew).then(
      (next) => { this.keepAlive(key, next, renew) },
      (error: unknown) => {
        this.fail(key, error)
        this.after(key, this.timing.retryMs, () => { this.renewNow(key, renew) })
      },
    )
  }

  /**
   * Cancel one timer.
   * @param key - timer key.
   */
  cancel(key: string): void {
    const handle = this.timers.get(key)
    if (handle === undefined) return
    this.clock.clearTimeout(handle)
    this.timers.delete(key)
  }

  /**
   * Abort provider calls, cancel every timer, and wait for tracked work. Idempotent.
   * @returns resolution once no tracked work runs.
   */
  dispose(): Promise<void> {
    this.disposing ??= (async () => {
      this.controller.abort()
      for (const key of [...this.timers.keys()]) this.cancel(key)
      await Promise.allSettled([...this.inflight])
    })()
    return this.disposing
  }

  private track<T>(run: Promise<T>): Promise<T> {
    this.inflight.add(run)
    const forget = (): void => { this.inflight.delete(run) }
    run.then(forget, forget)
    return run
  }

  private fail(where: string, error: unknown): void {
    if (this.controller.signal.aborted) return
    this.report(where, toError(error))
  }
}
