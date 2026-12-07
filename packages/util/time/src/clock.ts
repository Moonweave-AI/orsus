/**
 * Clock port: the one seam through which time-driven code reads the current
 * instant and schedules timers, so tests substitute a deterministic clock
 * without patching `globalThis`. {@link systemClock} is the platform
 * implementation; `createFakeClock` in `@moonweaveai/cantilune-agent-loop-testkit`
 * implements the same {@link Clock} contract.
 * @module @moonweaveai/cantilune-util-time/src/clock
 */

/**
 * Largest timer delay in milliseconds that platform timers keep. Node collapses
 * a larger delay to 1 ms, so every {@link Clock} rejects it instead.
 */
export const MAX_CLOCK_DELAY_MS = 2_147_483_647

/** Machine-readable failure classes of {@link ClockError}. */
export type ClockErrorCode = 'invalid-duration'

/**
 * Failure raised by clock misuse rather than by a timer callback. A caller
 * that receives it has scheduled nothing: no timer exists and no state changed.
 */
export class ClockError extends Error {
  override name = 'ClockError'

  /**
   * @param code - machine-readable failure class.
   * @param message - actionable description.
   */
  constructor(readonly code: ClockErrorCode, message: string) {
    super(message)
  }
}

/**
 * Opaque handle of one scheduled timer. A caller passes it back to the
 * matching `clear*` method of the clock that issued it and never reads it.
 */
export type TimerHandle = object

/**
 * Timer callback. A clock never catches its failures: a throw or rejection
 * belongs to the callback's owner, so a callback handles its own errors.
 * A returned promise is awaited by a test clock before the next timer fires;
 * {@link systemClock} does not await it.
 */
export type ClockCallback = () => void | Promise<void>

/**
 * Time source and timer scheduler that time-driven code receives through an
 * option instead of calling `Date` and the global timers.
 *
 * Contract shared by every implementation:
 * - A delay below 1 ms or not a number counts as 1 ms; a fractional delay is
 *   truncated.
 * - A delay above {@link MAX_CLOCK_DELAY_MS}, including `Infinity`, throws
 *   {@link ClockError} with `invalid-duration` and schedules nothing.
 * - Handles are distinct per scheduled timer; `clearTimeout` and
 *   `clearInterval` ignore unknown, foreign, and already fired handles, and
 *   either one cancels a timer of either kind.
 */
export interface Clock {
  /**
   * Read the current instant.
   * @returns a new `Date`; mutating it does not move the clock.
   */
  now(): Date
  /**
   * Schedule one callback.
   * @param callback - runs once after the delay.
   * @param delayMs - milliseconds from now, at most {@link MAX_CLOCK_DELAY_MS}.
   * @returns the handle for {@link Clock.clearTimeout}.
   * @throws {@link ClockError} with `invalid-duration` when the delay exceeds the maximum.
   */
  setTimeout(callback: ClockCallback, delayMs: number): TimerHandle
  /**
   * Cancel a pending timeout.
   * @param handle - handle from {@link Clock.setTimeout}.
   */
  clearTimeout(handle: TimerHandle): void
  /**
   * Schedule a repeating callback that may clear its own handle.
   * @param callback - runs every `delayMs`.
   * @param delayMs - period in milliseconds, at most {@link MAX_CLOCK_DELAY_MS}.
   * @returns the handle for {@link Clock.clearInterval}.
   * @throws {@link ClockError} with `invalid-duration` when the period exceeds the maximum.
   */
  setInterval(callback: ClockCallback, delayMs: number): TimerHandle
  /**
   * Cancel a repeating timer.
   * @param handle - handle from {@link Clock.setInterval}.
   */
  clearInterval(handle: TimerHandle): void
}

/**
 * Apply the {@link Clock} delay rules shared by every implementation.
 * @param delayMs - the caller's requested delay or period.
 * @returns a whole number of milliseconds, at least 1.
 * @throws {@link ClockError} with `invalid-duration` when `delayMs` exceeds {@link MAX_CLOCK_DELAY_MS}.
 */
export function normalizeTimerDelay(delayMs: number): number {
  if (delayMs > MAX_CLOCK_DELAY_MS) {
    throw new ClockError(
      'invalid-duration',
      `timer delay ${delayMs} ms exceeds ${MAX_CLOCK_DELAY_MS} ms, which Node would collapse to 1 ms`,
    )
  }
  return delayMs >= 1 ? Math.trunc(delayMs) : 1
}

/** Platform timer wrapped so callers hold an object on every runtime. */
class SystemTimer {
  /**
   * @param native - the value the platform timer function returned.
   * @param repeating - whether it came from `setInterval`.
   */
  constructor(
    readonly native: ReturnType<typeof globalThis.setTimeout>,
    readonly repeating: boolean,
  ) {
    Object.freeze(this)
  }
}

function schedule(callback: ClockCallback, delayMs: number, repeating: boolean): SystemTimer {
  const delay = normalizeTimerDelay(delayMs)
  const run = (): void => { void callback() }
  return new SystemTimer(repeating ? globalThis.setInterval(run, delay) : globalThis.setTimeout(run, delay), repeating)
}

function cancel(handle: TimerHandle): void {
  if (!(handle instanceof SystemTimer)) return
  if (handle.repeating) globalThis.clearInterval(handle.native)
  else globalThis.clearTimeout(handle.native)
}

/**
 * The platform clock: `Date` for the current instant and the global timers
 * for scheduling. It reads `globalThis` on every call, so a test that fakes
 * the platform timers also moves this clock. A timer keeps the process alive
 * while it is pending, as the platform timers do.
 */
export const systemClock: Clock = {
  now: () => new Date(),
  setTimeout: (callback, delayMs) => schedule(callback, delayMs, false),
  clearTimeout: cancel,
  setInterval: (callback, delayMs) => schedule(callback, delayMs, true),
  clearInterval: cancel,
}
