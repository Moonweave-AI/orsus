/**
 * Deterministic clock for tests of time-driven behavior (idle close, quiet
 * hours, cooldowns, heartbeats). The clock owns its own timer queue and never
 * patches `globalThis`; code under test receives it through whatever clock
 * option it exposes and schedules through {@link FakeClock.setTimeout} and
 * {@link FakeClock.setInterval}.
 * @module @moonweaveai/dsh-agent-loop-testkit/src/fake-clock
 */

import { setImmediate as yieldToEventLoop } from 'node:timers/promises'
import type { BrandedNumber } from '@moonweaveai/dsh-brand'

/** Opaque handle of one timer scheduled on a {@link FakeClock}. */
export type FakeTimerHandle = BrandedNumber<'FakeTimerHandle'>

/** Timer callback; a returned promise is awaited before the next timer fires. */
export type FakeTimerCallback = () => void | Promise<void>

/** Machine-readable failure classes of {@link FakeClockError}. */
export type FakeClockErrorCode = 'invalid-duration' | 'reentrant' | 'idle-limit'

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
export interface FakeClock {
  /**
   * Read the current fake time.
   * @returns a new `Date` at the current fake instant.
   */
  now(): Date
  /**
   * Move time forward, firing every timer that falls due in due-time order
   * (creation order breaks ties) and yielding to the event loop after each
   * callback so promise continuations settle before the next timer. Timers a
   * callback schedules inside the window fire in the same call. A callback
   * failure rejects the call, leaves time at that timer's due instant, and
   * leaves later timers pending.
   * @param ms - non-negative finite milliseconds to advance.
   * @returns resolution once time reached `now() + ms`.
   * @throws {@link FakeClockError} with `invalid-duration` or `reentrant`.
   */
  advance(ms: number): Promise<void>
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
   * @param delayMs - milliseconds after `now()`.
   * @returns the handle for {@link clearTimeout}.
   */
  setTimeout(callback: FakeTimerCallback, delayMs: number): FakeTimerHandle
  /**
   * Cancel a pending timeout; unknown or already fired handles are ignored.
   * @param handle - handle from {@link setTimeout}.
   */
  clearTimeout(handle: FakeTimerHandle): void
  /**
   * Schedule a repeating callback, rescheduled before each firing so the
   * callback may clear its own handle.
   * @param callback - runs every `delayMs` of fake time.
   * @param delayMs - period; below 1 ms or not a number counts as 1 ms.
   * @returns the handle for {@link clearInterval}.
   */
  setInterval(callback: FakeTimerCallback, delayMs: number): FakeTimerHandle
  /**
   * Cancel a repeating timer; unknown handles are ignored.
   * @param handle - handle from {@link setInterval}.
   */
  clearInterval(handle: FakeTimerHandle): void
  /** Number of timeouts and intervals currently pending. */
  readonly pendingTimers: number
}

/** Options of {@link createFakeClock}. */
export interface FakeClockOptions {
  /** Timer firings {@link FakeClock.runUntilIdle} may run before rejecting; default 10 000. */
  readonly idleLimit?: number
}

interface PendingTimer {
  readonly callback: FakeTimerCallback
  readonly period: number | undefined
  due: number
  order: number
}

const DEFAULT_IDLE_LIMIT = 10_000

function normalizeDelay(delayMs: number): number {
  return Number.isFinite(delayMs) && delayMs >= 1 ? Math.trunc(delayMs) : 1
}

/**
 * Create a fake clock starting at a fixed instant.
 * @param start - the instant `now()` returns until time advances.
 * @param options - optional idle budget.
 * @returns a clock whose timers fire only inside `advance` and `runUntilIdle`.
 */
export function createFakeClock(start: Date, options: FakeClockOptions = {}): FakeClock {
  const idleLimit = options.idleLimit ?? DEFAULT_IDLE_LIMIT
  const timers = new Map<FakeTimerHandle, PendingTimer>()
  let current = start.getTime()
  let nextHandle = 0
  let nextOrder = 0
  let running = false

  const schedule = (callback: FakeTimerCallback, delayMs: number, repeat: boolean): FakeTimerHandle => {
    const delay = normalizeDelay(delayMs)
    nextHandle += 1
    nextOrder += 1
    const handle = nextHandle as FakeTimerHandle
    timers.set(handle, { callback, period: repeat ? delay : undefined, due: current + delay, order: nextOrder })
    return handle
  }

  const earliest = (limit: number): [FakeTimerHandle, PendingTimer] | undefined => {
    let best: [FakeTimerHandle, PendingTimer] | undefined
    for (const entry of timers) {
      const timer = entry[1]
      if (timer.due > limit) continue
      if (best === undefined || timer.due < best[1].due || (timer.due === best[1].due && timer.order < best[1].order)) {
        best = entry
      }
    }
    return best
  }

  const fire = async (handle: FakeTimerHandle, timer: PendingTimer): Promise<void> => {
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
    if (running) throw new FakeClockError('reentrant', 'a timer callback called advance or runUntilIdle on its own clock')
    running = true
    try {
      await body()
    } finally {
      running = false
    }
  }

  return {
    now: () => new Date(current),
    advance: (ms) => {
      if (!Number.isFinite(ms) || ms < 0) {
        return Promise.reject(new FakeClockError('invalid-duration', `advance expects a non-negative finite number of milliseconds, got ${ms}`))
      }
      return exclusive(async () => {
        const target = current + ms
        for (let next = earliest(target); next !== undefined; next = earliest(target)) await fire(...next)
        current = target
      })
    },
    runUntilIdle: () => exclusive(async () => {
      for (let fired = 0, next = earliest(Infinity); next !== undefined; next = earliest(Infinity)) {
        if (fired === idleLimit) {
          throw new FakeClockError('idle-limit', `runUntilIdle fired ${idleLimit} timers and ${timers.size} remain; clear intervals before calling it`)
        }
        fired += 1
        await fire(...next)
      }
    }),
    setTimeout: (callback, delayMs) => schedule(callback, delayMs, false),
    clearTimeout: (handle) => { timers.delete(handle) },
    setInterval: (callback, delayMs) => schedule(callback, delayMs, true),
    clearInterval: (handle) => { timers.delete(handle) },
    get pendingTimers() { return timers.size },
  }
}
