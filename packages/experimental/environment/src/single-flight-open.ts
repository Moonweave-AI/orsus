/**
 * Single-flight open shared by provider instances that connect to a helper.
 * @module @moonweaveai/cantilune-experimental-environment/single-flight-open
 */
import { abortErrorOf } from './capacity.ts'

/** Instance fields that hold one in-flight open and the controller that cancels it. */
export interface OpenSlot<T> {
  /** The in-flight open; cleared when it settles. */
  opening: Promise<T> | undefined
  /** Cancels `opening`; cleared when it settles. */
  openAbort: AbortController | undefined
}

/**
 * Reject when `signal` aborts while `promise` is pending, without cancelling `promise`.
 * @param promise - work the caller waits for.
 * @param signal - caller cancellation; absent means wait without a cancellation path.
 * @returns the settled value of `promise`; rejects with the abort error when `signal` aborts first.
 */
export async function waitUnlessAborted<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (signal === undefined) return await promise
  if (signal.aborted) throw abortErrorOf(signal)
  const aborted = Promise.withResolvers<never>()
  const onAbort = (): void => { aborted.reject(abortErrorOf(signal)) }
  signal.addEventListener('abort', onAbort, { once: true })
  try {
    return await Promise.race([promise, aborted.promise])
  } finally {
    signal.removeEventListener('abort', onAbort)
  }
}

/**
 * Share one open among all callers. A caller's `signal` only stops that caller from waiting; the
 * open itself is cancelled by aborting `slot.openAbort`.
 * @param slot - instance fields holding the in-flight open.
 * @param open - starts the open; receives the signal that `slot.openAbort` controls.
 * @param signal - the calling request's cancellation.
 * @returns the shared open's result.
 */
export function openSingleFlight<T>(
  slot: OpenSlot<T>,
  open: (signal: AbortSignal) => Promise<T>,
  signal: AbortSignal | undefined,
): Promise<T> {
  if (slot.opening === undefined) {
    const openAbort = new AbortController()
    slot.openAbort = openAbort
    slot.opening = open(openAbort.signal).finally(() => {
      slot.opening = undefined
      slot.openAbort = undefined
    })
  }
  return waitUnlessAborted(slot.opening, signal)
}
