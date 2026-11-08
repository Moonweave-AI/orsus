/** Provider request admission. A cancelled waiter leaves the next request time unchanged. */
import { setTimeout as delay } from 'node:timers/promises'

/** Request pacing state scoped to one Feed Controller. */
export class FeedRequestIntervals {
  private readonly nextByKey = new Map<string, number>()
  private readonly backoff = new Map<string, number>()
  private readonly activeByOrigin = new Map<string, Set<() => void>>()

  /** Delay requests to this provider until its rate-limit interval elapses.
   * @param target - URL on the provider that signaled the rate limit.
   * @param retryAfterMs - Validated minimum retry delay in milliseconds.
   */
  defer(target: URL, retryAfterMs: number): void {
    const previous = this.backoff.get(target.origin) ?? 0
    this.backoff.set(target.origin, Math.max(previous, performance.now() + retryAfterMs))
  }

  /** Run a provider request once its interval allows a new request.
   * @param target - Validated provider URL.
   * @param intervalMs - Minimum delay between request starts, when required by the provider.
   * @param signal - Cancellation while waiting for admission. The caller also passes it to the transport.
   * @param operation - Request to start after admission.
   * @param scope - Resource scope paces each URL independently and serializes requests to the same origin.
   * @returns The request result. Cancellation before admission consumes no slot.
   */
  async run<T>(
    target: URL, intervalMs: number | undefined, signal: AbortSignal, operation: () => Promise<T>, scope?: 'resource',
  ): Promise<T> {
    signal.throwIfAborted()
    const key = scope === 'resource' ? target.href : target.origin
    for (;;) {
      signal.throwIfAborted()
      const now = performance.now()
      const backoffUntil = this.backoff.get(target.origin)
      const pacedUntil = intervalMs === undefined ? now : this.nextByKey.get(key) ?? now
      const remaining = Math.max(pacedUntil, backoffUntil ?? now) - now
      if (remaining > 0) {
        await delay(Math.min(Math.ceil(remaining), 2_147_483_647), undefined, { signal })
        continue
      }
      if (backoffUntil !== undefined) this.backoff.delete(target.origin)
      if (intervalMs === undefined) return operation()
      const active = scope === 'resource' ? this.activeByOrigin.get(target.origin) : undefined
      if (active) {
        await untilIdle(active, signal)
        continue
      }
      for (const [id, until] of this.nextByKey) {
        if (until <= now) this.nextByKey.delete(id)
      }
      this.nextByKey.set(key, now + intervalMs)
      if (scope === undefined) return operation()
      const waiters = new Set<() => void>()
      this.activeByOrigin.set(target.origin, waiters)
      try {
        return await operation()
      } finally {
        this.activeByOrigin.delete(target.origin)
        for (const release of waiters) release()
      }
    }
  }
}

function untilIdle(waiters: Set<() => void>, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const clear = () => {
      signal.removeEventListener('abort', cancelled)
      waiters.delete(release)
    }
    const cancelled = () => {
      clear()
      const reason: unknown = signal.reason
      reject(reason instanceof Error ? reason : new Error('Feed request admission cancelled', { cause: reason }))
    }
    const release = () => {
      clear()
      resolve()
    }
    signal.addEventListener('abort', cancelled, { once: true })
    waiters.add(release)
  })
}
