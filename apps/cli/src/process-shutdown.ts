/** Bounded, escalating process shutdown for the long-lived CLI surfaces. */

/** Maximum grace allowed for the application tree to dispose before process exit. */
export const PROCESS_SHUTDOWN_TIMEOUT_MS = 5_000

/** Process-exit controller shared by normal completion and Unix signal handlers. */
export interface ProcessShutdown {
  /** Start or join graceful disposal before allowing natural completion with `code`. */
  shutdown(code: number): Promise<void>
  /** Start graceful disposal followed by exit, or force exit when shutdown is already running. */
  interrupt(code: number): void
}

/**
 * Route the process's stop requests to `interrupt`, each with its exit code. SIGTERM is a supervisor's ordinary stop
 * request and exits 0 on every surface — the launcher does not know whether the app considered its work complete.
 * SIGINT is a user interrupt and reports 130. SIGHUP reports a closed terminal window with 129; without a handler it
 * would end the process at once and leave programs that Orsus started running. A closed window also refuses every
 * further write with EIO, which counts as the same report; other output errors stay fatal.
 * @param source - Process whose signals and output streams request a stop.
 * @param interrupt - Receives the exit code of each request; a repeated one may force the exit.
 */
export function onStopRequests(
  source: Pick<NodeJS.Process, 'on'> & Record<'stdout' | 'stderr', NodeJS.EventEmitter>, interrupt: (code: number) => void,
): void {
  source.on('SIGTERM', () => { interrupt(0) })
  source.on('SIGINT', () => { interrupt(130) })
  let closed = false
  const windowClosed = (): void => {
    // The system, the shell and each write can report the same closed window, which must not force the exit.
    if (closed) return
    closed = true
    interrupt(129)
  }
  source.on('SIGHUP', windowClosed)
  for (const output of [source.stdout, source.stderr]) {
    output.on('error', (error: NodeJS.ErrnoException) => {
      if (error.code !== 'EIO') throw error
      windowClosed()
    })
  }
}

/**
 * Create one process-exit controller around an application disposer.
 * @param dispose - Whole-application teardown that resolves at quiescence.
 * @param forceExit - Function that exits the process immediately, replaceable by tests.
 * @param complete - Function that records the natural completion code, replaceable by tests.
 * @param timeoutMs - Grace before forced exit, replaceable by tests.
 * @returns A controller whose normal calls coalesce and whose repeated signal call escalates.
 */
export function createProcessShutdown(
  dispose: () => Promise<void>,
  forceExit: (code: number) => void = (code) => { process.exit(code) },
  complete: (code: number) => void = (code) => { process.exitCode = code },
  timeoutMs = PROCESS_SHUTDOWN_TIMEOUT_MS,
): ProcessShutdown {
  let pending: Promise<void> | undefined
  let timeout: ReturnType<typeof setTimeout> | undefined
  let completed = false
  let forceExited = false

  const clearExitTimeout = (): void => {
    /* v8 ignore else -- shutdown() arms the timer before any asynchronous exit path can run. */
    if (timeout !== undefined) clearTimeout(timeout)
  }

  const forceExitOnce = (code: number): void => {
    if (forceExited) return
    forceExited = true
    clearExitTimeout()
    forceExit(code)
  }

  const completeOnce = (code: number): void => {
    if (completed || forceExited) return
    completed = true
    clearExitTimeout()
    complete(code)
  }

  const start = (code: number, forceAfterDispose: boolean): Promise<void> => {
    if (pending !== undefined) return pending
    timeout = setTimeout(() => { forceExitOnce(code) }, timeoutMs)
    pending = Promise.resolve().then(dispose).then(
      () => {
        if (forceAfterDispose) forceExitOnce(code)
        else completeOnce(code)
      },
      () => { forceExitOnce(code) },
    )
    return pending
  }

  return {
    shutdown(code) {
      return start(code, false)
    },
    interrupt(code) {
      if (pending !== undefined) {
        forceExitOnce(code)
        return
      }
      void start(code, true)
    },
  }
}
