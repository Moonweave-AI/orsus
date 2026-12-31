/** Helper lease expiry and client heartbeat scheduling shared across remote-helper transports. */

/** Bounded inactivity lease that triggers remote cleanup when heartbeats stop arriving. */
export class HelperLease {
  private timer: NodeJS.Timeout | undefined
  private leaseMs: number
  private stopped = false

  /**
   * Create an inactivity lease whose deadline resets on each {@link touch}.
   * @param leaseMs - initial lease duration in milliseconds.
   * @param onExpire - callback invoked when no heartbeat arrives within the lease duration.
   */
  constructor(leaseMs: number, private readonly onExpire: () => void) {
    this.leaseMs = leaseMs
  }

  /**
   * Reset the lease deadline, optionally adopting a newly negotiated duration.
   * @param leaseMs - optional replacement lease duration in milliseconds.
   */
  touch(leaseMs?: number): void {
    if (this.stopped) return
    if (leaseMs !== undefined) this.leaseMs = leaseMs
    if (this.timer !== undefined) clearTimeout(this.timer)
    this.timer = setTimeout(() => { this.onExpire() }, this.leaseMs)
  }

  /** Cancel the active lease timer so normal shutdown does not trigger expiry. */
  stop(): void {
    this.stopped = true
    if (this.timer !== undefined) { clearTimeout(this.timer); this.timer = undefined }
  }
}

/**
 * Start an unref'd periodic heartbeat loop keeping at most one heartbeat outstanding at a time. A heartbeat that was
 * under way while this computer slept says nothing about the connection, so the next one decides.
 * @param leaseMs - negotiated remote lease duration in milliseconds.
 * @param send - sends one heartbeat RPC bounded by half the lease duration.
 * @param onError - reports a failed heartbeat so the connection fails closed.
 * @param now - reads the wall clock in milliseconds, which goes on while the computer sleeps.
 * @returns a disposer stopping the heartbeat interval.
 */
export function startHelperHeartbeat(
  leaseMs: number,
  send: (signal: AbortSignal) => Promise<unknown>,
  onError: (error: Error) => void,
  now: () => number = Date.now,
): () => void {
  let pending: Promise<unknown> | undefined
  const beat = async (): Promise<void> => {
    const deadline = AbortSignal.timeout(leaseMs / 2)
    const sentAt = now()
    try {
      await send(deadline)
    } catch (error: unknown) {
      if (deadline.aborted && now() - sentAt >= leaseMs) return
      onError(error instanceof Error ? error : new Error(String(error)))
    }
  }
  const timer = setInterval(() => {
    pending ??= beat().finally(() => { pending = undefined })
  }, Math.floor(leaseMs / 3))
  timer.unref()
  return () => { clearInterval(timer) }
}
