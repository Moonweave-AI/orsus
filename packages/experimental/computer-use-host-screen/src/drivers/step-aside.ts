/**
 * Moves Orsus's own windows out of the way of an agent action. The agent acts on what the picture showed, and the
 * picture leaves Orsus out, so an Orsus window at the target is an obstacle and never the target the agent meant.
 * @module @moonweaveai/orsus-experimental-computer-use-host-screen/drivers/step-aside
 */

import type { Clock } from '@moonweaveai/orsus-util-time'

/**
 * What the desktop does with its own windows: `none` only leaves them out of the picture, `bar` lets the pointer
 * and the keyboard focus through the floating bar, and `all` also moves the main window away. `done` says that the
 * action was sent, so the bar takes the pointer again.
 */
export type OrsusStepAside = 'none' | 'bar' | 'all' | 'done'

/** Asks the process that owns the Orsus windows to make room; it resolves when the request was sent. */
export type RequestOrsusStepAside = (stepAside: OrsusStepAside, signal: AbortSignal) => Promise<void>

/** Options of every driver that acts beside the windows of Orsus. */
export interface OrsusWindowOptions {
  /** Current process IDs of Orsus, whose windows stay out of pictures and out of the way of actions. */
  readonly resolveExcludedPids?: (() => readonly number[]) | undefined
  /** Ask the desktop to move its own windows out of the way of an action. */
  readonly requestStepAside?: RequestOrsusStepAside | undefined
  /** Abortable sleep between two looks at the target (defaults to the driver's clock). */
  readonly sleep?: ((ms: number, signal?: AbortSignal) => Promise<void>) | undefined
  /** Diagnostic log sink (never receives captured frame bytes). */
  readonly log?: ((message: string) => void) | undefined
}

/** Milliseconds between two looks at the target while Orsus makes room. */
export const STEP_ASIDE_POLL_MS = 50
/** The bar answers at once, so a longer wait would only delay the request for the main window. */
const BAR_WAIT_MS = 150

/** Dependencies of {@link clearOrsusAway}. */
export interface ClearOrsusAwayOptions {
  /** Sends the request; without a desktop there is nobody to ask. */
  readonly request: RequestOrsusStepAside | undefined
  /** Reads whether the target is free of Orsus now. */
  readonly isClear: () => Promise<boolean>
  /** Longest wait for the main window in milliseconds. */
  readonly waitMs: number
  readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>
  readonly signal: AbortSignal
}

/**
 * Ask the bar first and the main window only when that was not enough.
 * @param options - Request, check, and timing.
 * @returns Whether the target is free of Orsus windows. The caller acts in either case.
 */
export async function clearOrsusAway(options: ClearOrsusAwayOptions): Promise<boolean> {
  if (options.request === undefined) return false
  for (const stepAside of ['bar', 'all'] as const) {
    await options.request(stepAside, options.signal)
    const limit = stepAside === 'bar' ? Math.min(BAR_WAIT_MS, options.waitMs) : options.waitMs
    for (let waited = 0; waited < limit; waited += STEP_ASIDE_POLL_MS) {
      await options.sleep(STEP_ASIDE_POLL_MS, options.signal)
      if (await options.isClear()) return true
    }
  }
  return false
}

/**
 * Tell the desktop after each input that asked Orsus to make room that the input was sent. The person's own click on
 * the bar, such as Stop, otherwise keeps going through it until the desktop's own time limit ends.
 * @param request - Sends a request to the desktop.
 * @returns the request to hand to a driver, and `around`, which runs one input or inspection of that driver. While
 * several run at once, the last one to end tells the desktop.
 */
export function endStepAsideAfterInput(request: RequestOrsusStepAside): {
  readonly request: RequestOrsusStepAside
  readonly around: <T>(input: () => Promise<T>) => Promise<T>
} {
  let making = false
  let running = 0
  return {
    request: (stepAside, signal) => {
      if (stepAside === 'bar' || stepAside === 'all') making = true
      return request(stepAside, signal)
    },
    around: async (input) => {
      running++
      try {
        return await input()
      } finally {
        running--
        if (making && running === 0) {
          making = false
          await request('done', new AbortController().signal)
        }
      }
    },
  }
}

/**
 * Wait on a clock and stop at once when the action is cancelled.
 * @param clock - Clock owning the timer.
 * @param ms - Milliseconds to wait; zero or less returns at once.
 * @param signal - Cancels the wait.
 * @returns completion after the wait.
 */
export function abortableSleep(clock: Clock, ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve()
  signal?.throwIfAborted()
  return new Promise<void>((resolve, reject) => {
    const onAbort = (): void => {
      clock.clearTimeout(timer)
      reject(signal?.reason instanceof Error ? signal.reason : new Error('Aborted'))
    }
    const timer = clock.setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}
