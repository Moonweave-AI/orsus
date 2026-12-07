/**
 * Host capacity tracker and priority wait queue for environment starts.
 * Enforces `maxRunningEnvironments` and `maxTotalMemoryMiB`, prioritizes
 * `'work'` leases ahead of `'heartbeat'`, and times out waiters after
 * `leaseWaitMs` on the injected {@link Clock}.
 * @module @moonweaveai/cantilune-experimental-environment/capacity
 */

import type { Clock } from '@moonweaveai/cantilune-util-time'
import { EnvironmentError } from './errors.ts'
import type { EnvironmentId } from './ids.ts'
import type { EnvironmentCapacityRefusal, EnvironmentCapacityStatus, LeasePriority } from './types.ts'

/** Validated host-wide capacity bounds governing environment starts. */
export interface CapacityLimits {
  /** Maximum number of concurrently running or starting environments. */
  readonly maxRunningEnvironments: number
  /** Maximum aggregate memory (MiB) across all running or starting environments. */
  readonly maxTotalMemoryMiB: number
  /** Maximum milliseconds a queued lease waits before failing with `ENVIRONMENT_CAPACITY`. */
  readonly leaseWaitMs: number
}

interface WaitEntry {
  readonly seq: number
  readonly environmentId: EnvironmentId
  readonly memoryMiB: number
  readonly priority: LeasePriority
  readonly resolve: () => void
  readonly reject: (error: Error) => void
}

/**
 * Convert an aborted {@link AbortSignal} into an `Error` instance suitable for throwing or rejecting.
 * @param signal - aborted signal.
 * @returns the signal's error reason, or an `AbortError` carrying the stringified non-`Error` reason.
 */
export function abortErrorOf(signal: AbortSignal): Error {
  if (signal.reason instanceof Error) return signal.reason
  const error = new Error(String(signal.reason))
  error.name = 'AbortError'
  return error
}

/** Priority weight: lower value is admitted first (`work` ahead of `heartbeat`). */
function priorityRank(priority: LeasePriority): number {
  return priority === 'work' ? 0 : 1
}

/**
 * Coordinates host-wide running environment count and memory reservations.
 * One instance belongs to one `EnvironmentServiceImpl` and holds no global state.
 */
export class CapacityScheduler {
  private readonly running = new Map<EnvironmentId, number>()
  private waitQueue: WaitEntry[] = []
  private nextSeq = 1
  private disposed = false

  /**
   * @param limits - host-wide count, memory, and queue-wait limits.
   * @param clock - clock owning wait-timeout timers.
   */
  constructor(
    private readonly limits: CapacityLimits,
    private readonly clock: Clock,
  ) {}

  /**
   * Record an already-running environment discovered at startup without waking waiters.
   * @param id - running environment id.
   * @param memoryMiB - memory allocation in MiB.
   */
  seedRunning(id: EnvironmentId, memoryMiB: number): void {
    this.running.set(id, memoryMiB)
  }

  /**
   * Test whether an environment currently holds a capacity reservation.
   * @param id - environment id.
   * @returns `true` when `id` is already counted as starting or running.
   */
  isReserved(id: EnvironmentId): boolean {
    return this.running.has(id)
  }

  /**
   * Aggregate reserved memory across all starting and running environments.
   * @returns total reserved MiB.
   */
  runningMemoryMiB(): number {
    let total = 0
    for (const memory of this.running.values()) total += memory
    return total
  }

  /**
   * Reserve capacity to start an environment, or queue until capacity frees.
   * Succeeds immediately without consuming additional capacity if `id` is already reserved.
   * @param id - environment to start.
   * @param memoryMiB - environment's memory allocation in MiB.
   * @param priority - wait-queue priority (`'work'` preempts `'heartbeat'`).
   * @param signal - cancels waiting before admission.
   * @param admission - `'queue'` waits for capacity; `'refuse'` fails at once when the start does not fit now.
   * @returns resolution once a slot for `id` is reserved.
   * @throws EnvironmentError `ENVIRONMENT_CAPACITY` with a `capacity` detail when `memoryMiB` exceeds
   *   `maxTotalMemoryMiB`, when `admission` is `'refuse'` and a limit is reached, or when the wait exceeds `leaseWaitMs`.
   * @throws EnvironmentError `ENVIRONMENT_CLOSED` when the scheduler has disposed.
   */
  reserve(
    id: EnvironmentId,
    memoryMiB: number,
    priority: LeasePriority,
    signal?: AbortSignal,
    admission: 'queue' | 'refuse' = 'queue',
  ): Promise<void> {
    if (this.disposed) {
      return Promise.reject(new EnvironmentError('Environment service is closed.', 'ENVIRONMENT_CLOSED', {
        environmentId: id,
      }))
    }
    if (this.running.has(id)) return Promise.resolve()
    if (memoryMiB > this.limits.maxTotalMemoryMiB) {
      return Promise.reject(new EnvironmentError(
        `Environment '${id}' requests ${memoryMiB} MiB, exceeding maxTotalMemoryMiB (${this.limits.maxTotalMemoryMiB} MiB).`,
        'ENVIRONMENT_CAPACITY',
        {
          environmentId: id,
          capacity: { limit: 'single-environment', max: this.limits.maxTotalMemoryMiB, inUse: 0, requested: memoryMiB },
        },
      ))
    }
    if (signal?.aborted) return Promise.reject(abortErrorOf(signal))

    if (this.canAdmitNow(memoryMiB, priority)) {
      this.running.set(id, memoryMiB)
      return Promise.resolve()
    }
    if (admission === 'refuse') return Promise.reject(this.refusal(id, memoryMiB))

    const { promise, resolve, reject } = Promise.withResolvers<void>()

    // Queue membership is the single owner of a pending wait: whichever path removes the entry from the
    // queue (admission, timeout, abort, cancel, dispose) is the only one that settles it.
    const dequeue = (): void => {
      this.waitQueue = this.waitQueue.filter(queued => queued !== entry)
    }

    let detachAbort = (): void => {}
    if (signal !== undefined) {
      const onAbort = (): void => {
        dequeue()
        this.clock.clearTimeout(timer)
        reject(abortErrorOf(signal))
        this.pump()
      }
      signal.addEventListener('abort', onAbort, { once: true })
      detachAbort = () => { signal.removeEventListener('abort', onAbort) }
    }

    const timer = this.clock.setTimeout(() => {
      dequeue()
      detachAbort()
      reject(new EnvironmentError(
        `Timed out after ${this.limits.leaseWaitMs} ms waiting for host capacity to start environment '${id}'.`,
        'ENVIRONMENT_CAPACITY',
        {
          environmentId: id,
          capacity: { limit: 'wait-timeout', max: this.limits.leaseWaitMs, inUse: 0, requested: memoryMiB },
        },
      ))
      this.pump()
    }, this.limits.leaseWaitMs)

    const entry: WaitEntry = {
      seq: this.nextSeq++,
      environmentId: id,
      memoryMiB,
      priority,
      resolve: () => {
        this.clock.clearTimeout(timer)
        detachAbort()
        resolve()
      },
      reject: (error: Error) => {
        this.clock.clearTimeout(timer)
        detachAbort()
        reject(error)
      },
    }

    this.waitQueue.push(entry)
    return promise
  }

  /**
   * Read current host usage against the configured limits.
   * @returns running count and reserved memory with both maxima.
   */
  status(): EnvironmentCapacityStatus {
    return {
      running: this.running.size,
      maxRunning: this.limits.maxRunningEnvironments,
      reservedMemoryMiB: this.runningMemoryMiB(),
      maxTotalMemoryMiB: this.limits.maxTotalMemoryMiB,
    }
  }

  /**
   * Release the capacity reservation held by a suspended, stopped, failed, or destroyed environment
   * and admit waiting callers in priority order.
   * @param id - environment whose reservation is released.
   */
  release(id: EnvironmentId): void {
    if (this.running.delete(id)) this.pump()
  }

  /**
   * Reject and remove every queued waiter targeting a specific environment (for example on destroy).
   * @param id - target environment id.
   * @param error - structured error delivered to each cancelled waiter.
   */
  cancelEnvironment(id: EnvironmentId, error: Error): void {
    const cancelled = this.waitQueue.filter(entry => entry.environmentId === id)
    if (cancelled.length === 0) return
    this.waitQueue = this.waitQueue.filter(entry => entry.environmentId !== id)
    for (const entry of cancelled) entry.reject(error)
    this.pump()
  }

  /**
   * Stop scheduling, reject every queued waiter, and clear all timers and reservations.
   * @param error - error delivered to waiting callers.
   */
  dispose(error: Error): void {
    this.disposed = true
    const pending = this.waitQueue
    this.waitQueue = []
    for (const entry of pending) entry.reject(error)
    this.running.clear()
  }

  private refusal(id: EnvironmentId, memoryMiB: number): EnvironmentError {
    const countFull = this.running.size + 1 > this.limits.maxRunningEnvironments
    const memoryFull = this.runningMemoryMiB() + memoryMiB > this.limits.maxTotalMemoryMiB
    const waiting = this.waitQueue.length
    const capacity: EnvironmentCapacityRefusal = countFull
      ? { limit: 'running-count', max: this.limits.maxRunningEnvironments, inUse: this.running.size, requested: 1 }
      : memoryFull
        ? { limit: 'total-memory', max: this.limits.maxTotalMemoryMiB, inUse: this.runningMemoryMiB(), requested: memoryMiB }
        : { limit: 'wait-queue', max: waiting, inUse: waiting, requested: 1 }
    const detail = capacity.limit === 'running-count'
      ? `${capacity.inUse} of ${capacity.max} environments are running`
      : capacity.limit === 'total-memory'
        ? `${capacity.inUse} of ${capacity.max} MiB are reserved and the environment needs ${memoryMiB} MiB`
        : `${waiting} earlier start(s) are waiting for capacity`
    return new EnvironmentError(
      `Host capacity refused environment '${id}': ${detail}.`,
      'ENVIRONMENT_CAPACITY',
      { environmentId: id, capacity },
    )
  }

  private fits(memoryMiB: number): boolean {
    return this.running.size + 1 <= this.limits.maxRunningEnvironments
      && this.runningMemoryMiB() + memoryMiB <= this.limits.maxTotalMemoryMiB
  }

  private canAdmitNow(memoryMiB: number, priority: LeasePriority): boolean {
    if (!this.fits(memoryMiB)) return false
    const rank = priorityRank(priority)
    const blockedByEarlier = this.waitQueue.some(entry => priorityRank(entry.priority) <= rank)
    return !blockedByEarlier
  }

  private pump(): void {
    // 'work' waiters are admitted before 'heartbeat' waiters, then in arrival order; the head blocks
    // everything behind it, and a head whose environment is already reserved coalesces without a slot.
    this.waitQueue.sort((a, b) => priorityRank(a.priority) - priorityRank(b.priority) || a.seq - b.seq)
    for (let head = this.waitQueue[0]; head !== undefined; head = this.waitQueue[0]) {
      if (!this.running.has(head.environmentId)) {
        if (!this.fits(head.memoryMiB)) break
        this.running.set(head.environmentId, head.memoryMiB)
      }
      this.waitQueue.shift()
      head.resolve()
    }
  }
}
