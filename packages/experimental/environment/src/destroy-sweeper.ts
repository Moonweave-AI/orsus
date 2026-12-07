/**
 * Destroys environments that stayed suspended for `destroyAfterDays`. One timer is armed for the earliest
 * due environment; a delay beyond the clock maximum re-checks at the maximum.
 * @module @moonweaveai/cantilune-experimental-environment/destroy-sweeper
 */

import { MAX_CLOCK_DELAY_MS, type Clock, type TimerHandle } from '@moonweaveai/cantilune-util-time'
import type { EnvironmentId } from './ids.ts'
import type { EnvironmentRecord } from './types.ts'

const DAY_MS = 86_400_000

/** Collaborators of {@link DestroySweeper}. */
export interface DestroySweeperDeps {
  /** Clock owning the sweep timer. */
  readonly clock: Clock
  /** Milliseconds a failed destroy waits before the environment is tried again. */
  readonly retryMs: number
  /** Lists suspended environments. */
  readonly suspended: () => readonly EnvironmentRecord[]
  /**
   * Destroy one due environment, keeping its volumes.
   * @param record - the due record.
   * @returns resolution once destroyed; a rejection defers the environment by `retryMs`.
   */
  readonly destroy: (record: EnvironmentRecord) => Promise<void>
  /** Registers an operation the service awaits before it finishes disposing. */
  readonly track: (operation: Promise<unknown>) => void
  /** Logs a contained failure. */
  readonly warn: (message: string, error: unknown) => void
}

/**
 * Instant a suspended environment becomes due for destroy.
 * @param record - suspended environment.
 * @returns epoch milliseconds: suspension time (else last lease, else creation) plus `destroyAfterDays`.
 */
export function destroyDueAt(record: EnvironmentRecord): number {
  return (record.suspendedAt ?? record.lastLeaseAt ?? record.createdAt) + record.destroyAfterDays * DAY_MS
}

/** Arms one timer for the earliest due suspended environment and destroys due ones when it fires. */
export class DestroySweeper {
  private timer: TimerHandle | undefined
  private readonly deferredUntil = new Map<EnvironmentId, number>()
  private disposed = false

  /** @param deps - service-supplied collaborators. */
  constructor(private readonly deps: DestroySweeperDeps) {}

  /** Recompute the timer from the suspended environments; call after any suspend, resume, or `destroyAfterDays` change. */
  rearm(): void {
    if (this.timer !== undefined) this.deps.clock.clearTimeout(this.timer)
    this.timer = undefined
    if (this.disposed) return
    let next: number | undefined
    for (const record of this.deps.suspended()) {
      const due = Math.max(destroyDueAt(record), this.deferredUntil.get(record.id) ?? 0)
      if (next === undefined || due < next) next = due
    }
    if (next === undefined) return
    const delay = Math.min(Math.max(next - this.deps.clock.now().getTime(), 0), MAX_CLOCK_DELAY_MS)
    this.timer = this.deps.clock.setTimeout(() => {
      this.timer = undefined
      this.deps.track(this.sweep())
    }, delay)
  }

  /** Stop the timer; later calls to {@link rearm} do nothing. */
  dispose(): void {
    this.disposed = true
    if (this.timer !== undefined) this.deps.clock.clearTimeout(this.timer)
    this.timer = undefined
  }

  private async sweep(): Promise<void> {
    const now = this.deps.clock.now().getTime()
    for (const record of this.deps.suspended()) {
      if (this.disposed) return
      if (destroyDueAt(record) > now || (this.deferredUntil.get(record.id) ?? 0) > now) continue
      try {
        await this.deps.destroy(record)
        this.deferredUntil.delete(record.id)
      } catch (error: unknown) {
        this.deferredUntil.set(record.id, now + this.deps.retryMs)
        this.deps.warn(`Destroy of expired environment '${record.id}' failed; retrying later.`, error)
      }
    }
    this.rearm()
  }
}
