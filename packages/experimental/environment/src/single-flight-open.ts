/**
 * Single-flight open shared by provider instances that connect to a helper, with
 * K02 generational fencing so canceled opens cannot overwrite a newer reconnect.
 * @module @moonweaveai/orsus-experimental-environment/single-flight-open
 */
import { FencingToken } from '@moonweaveai/orsus-storage-domain'
import { abortErrorOf } from './capacity.ts'

/** Instance fields that hold one in-flight open, its abort controller, and its fencing generation. */
export interface OpenSlot<T> {
  /** The in-flight open; cleared when it settles for the current generation. */
  opening: Promise<T> | undefined
  /** Cancels `opening`; cleared when it settles for the current generation. */
  openAbort: AbortController | undefined
  /** Monotonic fencing token incremented on every fresh open or explicit cancellation. */
  generation?: FencingToken | undefined
}

/**
 * Test whether a captured open generation is still the active generation for `slot`.
 * @param slot - instance fields holding the current fencing generation.
 * @param generation - generation captured when an open started.
 * @returns `true` only when no newer open or cancellation has superseded `generation`.
 */
export function isCurrentOpenGeneration<T>(slot: OpenSlot<T>, generation: FencingToken): boolean {
  return slot.generation === generation
}

/**
 * Cancel the active open on `slot` and advance its fencing generation so late
 * settlements or rejections from the canceled open cannot clobber a subsequent reconnect.
 * @param slot - instance fields holding the in-flight open.
 * @param reason - optional abort reason forwarded to `slot.openAbort`.
 * @returns the new fencing generation installed on `slot`.
 */
export function cancelOpenFlight<T>(slot: OpenSlot<T>, reason?: unknown): FencingToken {
  const previousAbort = slot.openAbort
  const nextGeneration = FencingToken((slot.generation ?? 0) + 1)
  slot.generation = nextGeneration
  slot.opening = undefined
  slot.openAbort = undefined
  previousAbort?.abort(reason)
  return nextGeneration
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
 * Share one open among all callers with a monotonic {@link FencingToken}. A caller's
 * `signal` only stops that caller from waiting; the open itself is cancelled by
 * {@link cancelOpenFlight} (or aborting `slot.openAbort`). Late settlements from a
 * superseded generation never clear a newer reconnect's slot.
 * @param slot - instance fields holding the in-flight open.
 * @param open - starts the open; receives the abort signal and monotonic fencing token.
 * @param signal - the calling request's cancellation.
 * @returns the shared open's result.
 */
export function openSingleFlight<T>(
  slot: OpenSlot<T>,
  open: (signal: AbortSignal, generation: FencingToken) => Promise<T>,
  signal: AbortSignal | undefined,
): Promise<T> {
  if (slot.opening === undefined) {
    const openAbort = new AbortController()
    const generation = FencingToken((slot.generation ?? 0) + 1)
    slot.generation = generation
    slot.openAbort = openAbort
    slot.opening = open(openAbort.signal, generation).finally(() => {
      if (slot.generation === generation) {
        slot.opening = undefined
        slot.openAbort = undefined
      }
    })
  }
  return waitUnlessAborted(slot.opening, signal)
}
