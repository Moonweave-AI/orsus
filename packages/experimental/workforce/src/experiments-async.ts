/**
 * Abort and error text helpers for trial I/O that must not outlive the service.
 * @module @moonweaveai/dsh-experimental-workforce/experiments-async
 */

/**
 * Text of an unknown failure, for a log line.
 * @param error - the thrown value.
 * @returns its message, or its string form when it is not an Error.
 */
export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Await `work` until it finishes or `signal` aborts.
 * @param signal - aborted when the service closes.
 * @param closed - builds the error thrown on abort. Called at most once.
 * @param work - the operation to abandon.
 * @returns the result of `work`.
 * @throws the error from `closed` when the signal is already aborted or aborts while `work` is pending.
 * @throws the rejection of `work` when that settles first.
 */
export async function raceClosed<T>(signal: AbortSignal, closed: () => Error, work: Promise<T>): Promise<T> {
  if (signal.aborted) throw closed()
  let rejectClosed!: (error: Error) => void
  const aborted = new Promise<never>((_resolve, reject) => { rejectClosed = reject })
  const onAbort = (): void => { rejectClosed(closed()) }
  signal.addEventListener('abort', onAbort, { once: true })
  try {
    return await Promise.race([work, aborted])
  } finally {
    signal.removeEventListener('abort', onAbort)
  }
}
