/**
 * Consecutive-failure and notification-burst circuit breaker with exponential backoff (`baseBackoffMs * 2^(n-1)`
 * capped at `maxBackoffMs`), per resident or agenda key, with snapshot inspection and manual reset.
 * @module @moonweaveai/orsus-experimental-heartbeat/circuit-breaker
 */

import { HeartbeatError } from './errors.ts'

/** Why a circuit breaker tripped open. */
export type CircuitBreakerTripReason = 'consecutive-failures' | 'notification-burst'

/** Validated tunables for {@link CircuitBreakerRegistry}. */
export interface CircuitBreakerConfig {
  /** Consecutive tick failures required to trip the breaker open. */
  readonly failureThreshold: number
  /** Maximum notifying/reported ticks inside `burstWindowMs` before tripping the spam breaker. */
  readonly burstLimit: number
  /** Sliding window in milliseconds for counting notification bursts. */
  readonly burstWindowMs: number
  /** Initial backoff duration in milliseconds on the first trip (`n = 1`). */
  readonly baseBackoffMs: number
  /** Upper ceiling in milliseconds for exponential backoff. */
  readonly maxBackoffMs: number
}

/** Public snapshot of one circuit breaker key. */
export interface CircuitBreakerSnapshot {
  /** Resident id or `<resident>:<agendaClass>` key. */
  readonly key: string
  /** `open` while backoff blocks execution; `closed` when traffic may flow. */
  readonly state: 'closed' | 'open'
  /** Why the breaker opened, when `state === 'open'`. */
  readonly reason?: CircuitBreakerTripReason | undefined
  /** Consecutive failures since the last success or manual reset. */
  readonly consecutiveFailures: number
  /** Number of trips since the last clean recovery or manual reset; drives exponential backoff exponent. */
  readonly tripCount: number
  /** Number of notifications recorded inside the active burst window. */
  readonly burstCount: number
  /** Epoch milliseconds when the breaker last opened. */
  readonly openedAt?: number | undefined
  /** Epoch milliseconds when the open backoff expires. */
  readonly retryAt?: number | undefined
  /** Current backoff duration in milliseconds (`0` when closed). */
  readonly backoffMs: number
}

interface BreakerEntry {
  consecutiveFailures: number
  tripCount: number
  burstTimestamps: number[]
  reason: CircuitBreakerTripReason | undefined
  openedAt: number | undefined
  retryAt: number | undefined
  backoffMs: number
}

/**
 * Compute capped exponential backoff `min(maxBackoffMs, baseBackoffMs * 2^(tripCount - 1))`.
 * @param tripCount - 1-based trip count.
 * @param baseBackoffMs - base backoff in milliseconds.
 * @param maxBackoffMs - maximum backoff in milliseconds.
 * @returns backoff duration in milliseconds.
 */
export function computeCircuitBackoffMs(tripCount: number, baseBackoffMs: number, maxBackoffMs: number): number {
  if (tripCount <= 0) return 0
  const factor = 2 ** Math.min(30, tripCount - 1)
  return Math.min(maxBackoffMs, Math.round(baseBackoffMs * factor))
}

/** Per-key circuit breaker tracking consecutive failures and notification spam bursts. */
export class CircuitBreakerRegistry {
  private readonly entries = new Map<string, BreakerEntry>()

  /**
   * @param config - validated thresholds, burst window, and backoff bounds.
   * @throws HeartbeatError `HEARTBEAT_INVALID_SPEC` when any bound is non-positive or `baseBackoffMs > maxBackoffMs`.
   */
  constructor(private readonly config: CircuitBreakerConfig) {
    if (
      config.failureThreshold < 1
      || config.burstLimit < 1
      || config.burstWindowMs < 1
      || config.baseBackoffMs < 1
      || config.maxBackoffMs < config.baseBackoffMs
    ) {
      throw new HeartbeatError('heartbeat circuit breaker bounds must be positive with baseBackoffMs <= maxBackoffMs', 'HEARTBEAT_INVALID_SPEC')
    }
  }

  /**
   * Check whether a key is currently blocked by an open circuit breaker at `nowMs`.
   * @param key - breaker key (resident or `<resident>:<agendaClass>`).
   * @param nowMs - current epoch milliseconds.
   * @returns open status and remaining wait when blocked.
   */
  evaluate(
    key: string,
    nowMs: number,
  ): { readonly open: boolean; readonly retryAt?: number | undefined; readonly reason?: CircuitBreakerTripReason | undefined } {
    const entry = this.entries.get(key)
    if (entry === undefined || entry.retryAt === undefined) return { open: false }
    if (nowMs >= entry.retryAt) {
      entry.openedAt = undefined
      entry.retryAt = undefined
      entry.backoffMs = 0
      entry.reason = undefined
      return { open: false }
    }
    return {
      open: true,
      retryAt: entry.retryAt,
      ...(entry.reason === undefined ? {} : { reason: entry.reason }),
    }
  }

  /**
   * Record one failure for `key`. Trips the breaker with exponential backoff once `failureThreshold` is reached.
   * @param key - breaker key.
   * @param nowMs - epoch milliseconds of the failure.
   * @returns updated snapshot.
   */
  recordFailure(key: string, nowMs: number): CircuitBreakerSnapshot {
    const entry = this.ensure(key)
    entry.consecutiveFailures += 1
    if (entry.consecutiveFailures >= this.config.failureThreshold) {
      this.trip(entry, 'consecutive-failures', nowMs)
    }
    return this.toSnapshot(key, entry, nowMs)
  }

  /**
   * Record a clean successful cycle for `key`, clearing consecutive failures and resetting trip count.
   * @param key - breaker key.
   * @param nowMs - epoch milliseconds of the success.
   * @returns updated snapshot.
   */
  recordSuccess(key: string, nowMs: number): CircuitBreakerSnapshot {
    const entry = this.ensure(key)
    entry.consecutiveFailures = 0
    if (entry.reason === 'consecutive-failures' || entry.retryAt === undefined || nowMs >= entry.retryAt) {
      entry.tripCount = 0
      entry.openedAt = undefined
      entry.retryAt = undefined
      entry.backoffMs = 0
      entry.reason = undefined
    }
    return this.toSnapshot(key, entry, nowMs)
  }

  /**
   * Record one proactive notification emitted for `key`. Trips the spam breaker if burst count exceeds `burstLimit`.
   * @param key - breaker key.
   * @param nowMs - epoch milliseconds of the notification.
   * @returns updated snapshot.
   */
  recordNotification(key: string, nowMs: number): CircuitBreakerSnapshot {
    const entry = this.ensure(key)
    this.pruneBurst(entry, nowMs)
    entry.burstTimestamps.push(nowMs)
    if (entry.burstTimestamps.length > this.config.burstLimit) {
      this.trip(entry, 'notification-burst', nowMs)
    }
    return this.toSnapshot(key, entry, nowMs)
  }

  /**
   * Read the current state of one breaker key.
   * @param key - breaker key.
   * @param nowMs - current epoch milliseconds.
   * @returns current snapshot.
   */
  state(key: string, nowMs: number): CircuitBreakerSnapshot {
    const entry = this.entries.get(key)
    if (entry === undefined) {
      return { key, state: 'closed', consecutiveFailures: 0, tripCount: 0, burstCount: 0, backoffMs: 0 }
    }
    this.evaluate(key, nowMs)
    return this.toSnapshot(key, entry, nowMs)
  }

  /**
   * List all tracked circuit breakers, open breakers first.
   * @param nowMs - current epoch milliseconds.
   * @returns snapshots across tracked keys.
   */
  list(nowMs: number): readonly CircuitBreakerSnapshot[] {
    const snapshots = [...this.entries.entries()].map(([key, entry]) => {
      this.evaluate(key, nowMs)
      return this.toSnapshot(key, entry, nowMs)
    })
    return snapshots.sort((left, right) => Number(right.state === 'open') - Number(left.state === 'open') || left.key.localeCompare(right.key))
  }

  /**
   * Manually reset a breaker key back to closed with zero failure, burst, and backoff counters.
   * @param key - breaker key to reset.
   * @param nowMs - current epoch milliseconds.
   * @returns cleared snapshot.
   */
  reset(key: string, nowMs: number): CircuitBreakerSnapshot {
    this.entries.delete(key)
    return this.state(key, nowMs)
  }

  private ensure(key: string): BreakerEntry {
    const existing = this.entries.get(key)
    if (existing !== undefined) return existing
    const created: BreakerEntry = {
      consecutiveFailures: 0,
      tripCount: 0,
      burstTimestamps: [],
      reason: undefined,
      openedAt: undefined,
      retryAt: undefined,
      backoffMs: 0,
    }
    this.entries.set(key, created)
    return created
  }

  private trip(entry: BreakerEntry, reason: CircuitBreakerTripReason, nowMs: number): void {
    entry.tripCount += 1
    entry.backoffMs = computeCircuitBackoffMs(entry.tripCount, this.config.baseBackoffMs, this.config.maxBackoffMs)
    entry.openedAt = nowMs
    entry.retryAt = nowMs + entry.backoffMs
    entry.reason = reason
  }

  private pruneBurst(entry: BreakerEntry, nowMs: number): void {
    const cutoff = nowMs - this.config.burstWindowMs
    entry.burstTimestamps = entry.burstTimestamps.filter(ts => ts > cutoff)
  }

  private toSnapshot(key: string, entry: BreakerEntry, nowMs: number): CircuitBreakerSnapshot {
    this.pruneBurst(entry, nowMs)
    const open = entry.retryAt !== undefined && nowMs < entry.retryAt
    return {
      key,
      state: open ? 'open' : 'closed',
      ...(open && entry.reason !== undefined ? { reason: entry.reason } : {}),
      consecutiveFailures: entry.consecutiveFailures,
      tripCount: entry.tripCount,
      burstCount: entry.burstTimestamps.length,
      ...(open && entry.openedAt !== undefined ? { openedAt: entry.openedAt } : {}),
      ...(open && entry.retryAt !== undefined ? { retryAt: entry.retryAt } : {}),
      backoffMs: open ? entry.backoffMs : 0,
    }
  }
}
