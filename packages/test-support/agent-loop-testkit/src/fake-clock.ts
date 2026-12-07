/**
 * Deterministic clock for tests of time-driven behavior (idle close, quiet
 * hours, cooldowns, heartbeats). The clock implements the shared {@link Clock}
 * port of `@moonweaveai/cantilune-util-time`, owns its own timer queue, and never
 * patches `globalThis`; code under test accepts a `clock: Clock` option and
 * schedules through it, so a test passes the fake and production passes
 * `systemClock`.
 * @module @moonweaveai/cantilune-agent-loop-testkit/src/fake-clock
 */

import { setImmediate as yieldToEventLoop } from 'node:timers/promises'
import { MAX_CLOCK_DELAY_MS, normalizeTimerDelay } from '@moonweaveai/cantilune-util-time'
import type { Clock, ClockCallback, TimerHandle } from '@moonweaveai/cantilune-util-time'

/**
 * Opaque handle of one timer scheduled on a {@link FakeClock}. Consumers pass it
 * back to `clearTimeout` or `clearInterval` and never read it, so a real-clock
 * adapter can satisfy the same surface with its own handle object.
 */
export interface FakeTimerHandle {
  /** Creation sequence number; diagnostic only. */
  readonly id: number
}

/** Largest delay in milliseconds that Node timers keep; the fake clock rejects larger ones like every {@link Clock}. */
export const MAX_FAKE_TIMER_DELAY_MS = MAX_CLOCK_DELAY_MS

/** Timer callback; a returned promise is awaited before the next timer fires. */
export type FakeTimerCallback = ClockCallback

/**
 * Machine-readable failure classes of {@link FakeClockError}. A timer delay
 * above the maximum throws `ClockError` from `dsh-util-time` instead.
 */
export type FakeClockErrorCode = 'invalid-duration' | 'invalid-time' | 'reentrant' | 'idle-limit'

/** Failure raised by clock misuse rather than by a timer callback. */
export class FakeClockError extends Error {
  override name = 'FakeClockError'

  /**
   * @param code - machine-readable failure class.
   * @param message - actionable description.
   */
  constructor(readonly code: FakeClockErrorCode, message: string) {
    super(message)
  }
}

/** Test clock whose time moves only when the test advances it. */
export interface FakeClock extends Clock {
  /**
   * Read the current fake time.
   * @returns a new `Date` at the current fake instant.
   */
  now(): Date
  /**
   * Move time forward, firing every timer that falls due in due-time order
   * (creation order breaks ties) and yielding to the event loop after each
   * callback so promise continuations settle before the next timer. Timers a
   * callback schedules inside the window fire in the same call, up to the
   * firing budget of {@link FakeClockOptions.idleLimit}. A callback failure
   * rejects the call, leaves time at that timer's due instant, and leaves
   * later timers pending; so does an exhausted budget.
   * @param ms - non-negative finite milliseconds to advance, ending within the `Date` range.
   * @returns resolution once time reached `now() + ms`.
   * @throws {@link FakeClockError} with `invalid-duration`, `reentrant`, or `idle-limit`.
   */
  advance(ms: number): Promise<void>
  /**
   * Move time forward to an absolute instant with the semantics of {@link advance}.
   * @param instant - valid date at or after `now()`.
   * @returns resolution once `now()` equals `instant`.
   * @throws {@link FakeClockError} with `invalid-time`, `reentrant`, or `idle-limit`.
   */
  advanceTo(instant: Date): Promise<void>
  /**
   * Fire timers in due order until none remain, moving time to each due
   * instant. Intervals never go idle: the call rejects with `idle-limit` once
   * the firing budget is spent, so clear intervals before calling it.
   * @returns resolution once no timer is pending.
   * @throws {@link FakeClockError} with `idle-limit` or `reentrant`.
   */
  runUntilIdle(): Promise<void>
  /**
   * Schedule one callback. Like Node, a delay below 1 ms or not a number counts as 1 ms.
   * @param callback - runs once when time reaches the due instant.
   * @param delayMs - milliseconds after `now()`, at most {@link MAX_FAKE_TIMER_DELAY_MS}.
   * @returns the handle for {@link clearTimeout}.
   * @throws `ClockError` from `dsh-util-time` with `invalid-duration` when the delay exceeds the maximum.
   */
  setTimeout(callback: FakeTimerCallback, delayMs: number): FakeTimerHandle
  /**
   * Cancel a pending timeout; unknown or already fired handles are ignored.
   * @param handle - handle from {@link setTimeout}.
   */
  clearTimeout(handle: TimerHandle): void
  /**
   * Schedule a repeating callback, rescheduled before each firing so the
   * callback may clear its own handle.
   * @param callback - runs every `delayMs` of fake time.
   * @param delayMs - period; below 1 ms or not a number counts as 1 ms; at most {@link MAX_FAKE_TIMER_DELAY_MS}.
   * @returns the handle for {@link clearInterval}.
   * @throws `ClockError` from `dsh-util-time` with `invalid-duration` when the period exceeds the maximum.
   */
  setInterval(callback: FakeTimerCallback, delayMs: number): FakeTimerHandle
  /**
   * Cancel a repeating timer; unknown handles are ignored.
   * @param handle - handle from {@link setInterval}.
   */
  clearInterval(handle: TimerHandle): void
  /** Number of timeouts and intervals currently pending. */
  readonly pendingTimers: number
}

/** Options of {@link createFakeClock}. */
export interface FakeClockOptions {
  /**
   * Timer firings one {@link FakeClock.advance}, {@link FakeClock.advanceTo}, or
   * {@link FakeClock.runUntilIdle} call may run before rejecting with `idle-limit`; default 10 000.
   */
  readonly idleLimit?: number
}

interface PendingTimer {
  readonly callback: FakeTimerCallback
  readonly period: number | undefined
  due: number
  order: number
}

const DEFAULT_IDLE_LIMIT = 10_000

/** Latest instant a `Date` can represent. */
const MAX_DATE_MS = 8.64e15

/**
 * Create a fake clock starting at a fixed instant.
 * @param start - the instant `now()` returns until time advances.
 * @param options - optional firing budget.
 * @returns a clock whose timers fire only inside `advance`, `advanceTo`, and `runUntilIdle`.
 * @throws {@link FakeClockError} with `invalid-time` when `start` is an Invalid Date.
 */
export function createFakeClock(start: Date, options: FakeClockOptions = {}): FakeClock {
  const idleLimit = options.idleLimit ?? DEFAULT_IDLE_LIMIT
  const timers = new Map<TimerHandle, PendingTimer>()
  let current = start.getTime()
  if (!Number.isFinite(current)) throw new FakeClockError('invalid-time', 'createFakeClock expects a valid start date')
  let nextHandle = 0
  let nextOrder = 0
  let running = false

  const schedule = (callback: FakeTimerCallback, delayMs: number, repeat: boolean): FakeTimerHandle => {
    const delay = normalizeTimerDelay(delayMs)
    nextHandle += 1
    nextOrder += 1
    const handle: FakeTimerHandle = Object.freeze({ id: nextHandle })
    timers.set(handle, { callback, period: repeat ? delay : undefined, due: current + delay, order: nextOrder })
    return handle
  }

  const earliest = (limit: number): [TimerHandle, PendingTimer] | undefined => {
    let best: [TimerHandle, PendingTimer] | undefined
    for (const entry of timers) {
      const timer = entry[1]
      if (timer.due > limit) continue
      if (best === undefined || timer.due < best[1].due || (timer.due === best[1].due && timer.order < best[1].order)) {
        best = entry
      }
    }
    return best
  }

  const fire = async (handle: TimerHandle, timer: PendingTimer): Promise<void> => {
    current = timer.due
    if (timer.period === undefined) {
      timers.delete(handle)
    } else {
      nextOrder += 1
      timer.due += timer.period
      timer.order = nextOrder
    }
    await timer.callback()
    await yieldToEventLoop()
  }

  const exclusive = async (body: () => Promise<void>): Promise<void> => {
    if (running) throw new FakeClockError('reentrant', 'advance, advanceTo, or runUntilIdle was called while another call on this clock was still running (a timer callback called it, or an earlier call was not awaited)')
    running = true
    try {
      await body()
    } finally {
      running = false
    }
  }

  const drain = async (target: number): Promise<void> => {
    let fired = 0
    for (let next = earliest(target); next !== undefined; next = earliest(target)) {
      if (fired === idleLimit) {
        throw new FakeClockError('idle-limit', `${idleLimit} timers fired and ${timers.size} remain; clear intervals or raise idleLimit`)
      }
      fired += 1
      await fire(...next)
    }
  }

  const advanceBy = (target: number): Promise<void> => exclusive(async () => {
    await drain(target)
    current = target
  })

  return {
    now: () => new Date(current),
    advance: (ms) => {
      if (!Number.isFinite(ms) || ms < 0 || current + ms > MAX_DATE_MS) {
        return Promise.reject(new FakeClockError(
          'invalid-duration',
          `advance expects non-negative finite milliseconds ending within the Date range, got ${ms}`,
        ))
      }
      return advanceBy(current + ms)
    },
    advanceTo: (instant) => {
      const target = instant.getTime()
      if (!Number.isFinite(target) || target < current) {
        return Promise.reject(new FakeClockError('invalid-time', `advanceTo expects a valid date at or after ${new Date(current).toISOString()}, got ${String(instant)}`))
      }
      return advanceBy(target)
    },
    runUntilIdle: () => exclusive(() => drain(Infinity)),
    setTimeout: (callback, delayMs) => schedule(callback, delayMs, false),
    clearTimeout: (handle) => { timers.delete(handle) },
    setInterval: (callback, delayMs) => schedule(callback, delayMs, true),
    clearInterval: (handle) => { timers.delete(handle) },
    get pendingTimers() { return timers.size },
  }
}
