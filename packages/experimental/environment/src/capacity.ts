/**
 * Host capacity tracker and priority wait queue for environment starts.
 * Enforces `maxRunningEnvironments` and `maxTotalMemoryMiB`, prioritizes
 * `'work'` leases ahead of `'heartbeat'`, and times out waiters after
 * `leaseWaitMs` on the injected {@link Clock}.
 * @module @moonweaveai/dsh-experimental-environment/capacity
 */

import type { Clock, TimerHandle } from '@moonweaveai/dsh-util-time'
import { EnvironmentError } from './errors.ts'
import type { EnvironmentId, LeasePriority } from './types.ts'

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
  readonly timer: TimerHandle
  readonly detachAbort: () => void
}

/**
 * Convert an aborted {@link AbortSignal} into an `Error` instance suitable for throwing or rejecting.
 * @param signal - aborted signal.
 * @returns the signal's error reason, or a synthesized `AbortError`.
 */
export function abortErrorOf(signal: AbortSignal): Error {
  if (signal.reason instanceof Error) return signal.reason
  const error = new Error(signal.reason === undefined ? 'Operation aborted.' : String(signal.reason))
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
  private readonly waitQueue: WaitEntry[] = []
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
   * Current number of reserved (starting or running) environments.
   * @returns reserved environment count.
   */
  runningCount(): number {
    return this.running.size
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
   * Number of callers currently queued for host capacity.
   * @returns queued waiter count.
   */
  queuedCount(): number {
    return this.waitQueue.length
  }

  /**
   * Reserve capacity to start an environment, or queue until capacity frees.
   * Succeeds immediately without consuming additional capacity if `id` is already reserved.
   * @param id - environment to start.
   * @param memoryMiB - environment's memory allocation in MiB.
   * @param priority - wait-queue priority (`'work'` preempts `'heartbeat'`).
   * @param signal - cancels waiting before admission.
   * @returns resolution once a slot for `id` is reserved.
   * @throws EnvironmentError `ENVIRONMENT_CAPACITY` when `memoryMiB` exceeds `maxTotalMemoryMiB`
   *   or when the wait exceeds `leaseWaitMs`.
   * @throws EnvironmentError `ENVIRONMENT_CLOSED` when the scheduler has disposed.
   */
  reserve(
    id: EnvironmentId,
    memoryMiB: number,
    priority: LeasePriority,
    signal?: AbortSignal,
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
        { environmentId: id },
      ))
    }
    if (signal?.aborted) return Promise.reject(abortErrorOf(signal))

    if (this.canAdmitNow(memoryMiB, priority)) {
      this.running.set(id, memoryMiB)
      return Promise.resolve()
    }

    const { promise, resolve, reject } = Promise.withResolvers<void>()
    let settled = false

    const removeEntry = (): WaitEntry | undefined => {
      const index = this.waitQueue.indexOf(entry)
      if (index === -1) return undefined
      const [removed] = this.waitQueue.splice(index, 1)
      return removed
    }

    const onAbort = (): void => {
      if (settled || signal === undefined) return
      settled = true
      removeEntry()
      this.clock.clearTimeout(entry.timer)
      reject(abortErrorOf(signal))
      this.pump()
    }

    const detachAbort = (): void => {
      if (signal !== undefined) signal.removeEventListener('abort', onAbort)
    }

    const timer = this.clock.setTimeout(() => {
      if (settled) return
      settled = true
      removeEntry()
      detachAbort()
      reject(new EnvironmentError(
        `Timed out after ${this.limits.leaseWaitMs} ms waiting for host capacity to start environment '${id}'.`,
        'ENVIRONMENT_CAPACITY',
        { environmentId: id },
      ))
      this.pump()
    }, this.limits.leaseWaitMs)

    const entry: WaitEntry = {
      seq: this.nextSeq++,
      environmentId: id,
      memoryMiB,
      priority,
      resolve: () => {
        if (settled) return
        settled = true
        this.clock.clearTimeout(timer)
        detachAbort()
        resolve()
      },
      reject: (error: Error) => {
        if (settled) return
        settled = true
        this.clock.clearTimeout(timer)
        detachAbort()
        reject(error)
      },
      timer,
      detachAbort,
    }

    if (signal !== undefined) signal.addEventListener('abort', onAbort, { once: true })
    this.waitQueue.push(entry)
    return promise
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
    let removed = false
    for (let index = this.waitQueue.length - 1; index >= 0; index--) {
      const entry = this.waitQueue[index]
      if (entry !== undefined && entry.environmentId === id) {
        this.waitQueue.splice(index, 1)
        entry.reject(error)
        removed = true
      }
    }
    if (removed) this.pump()
  }

  /**
   * Stop scheduling, reject every queued waiter, and clear all timers and reservations.
   * @param error - error delivered to waiting callers.
   */
  dispose(error: Error): void {
    this.disposed = true
    const pending = this.waitQueue.splice(0, this.waitQueue.length)
    for (const entry of pending) entry.reject(error)
    this.running.clear()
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
    if (this.disposed || this.waitQueue.length === 0) return

    // Admit waiters coalescing onto already-reserved environments first so they never
    // wait behind an unrelated capacity block.
    for (let index = 0; index < this.waitQueue.length;) {
      const entry = this.waitQueue[index]
      if (entry !== undefined && this.running.has(entry.environmentId)) {
        this.waitQueue.splice(index, 1)
        entry.resolve()
      } else {
        index++
      }
    }

    if (this.waitQueue.length === 0) return

    // Order remaining waiters by priority ('work' before 'heartbeat') then FIFO sequence.
    this.waitQueue.sort((a, b) => priorityRank(a.priority) - priorityRank(b.priority) || a.seq - b.seq)

    while (this.waitQueue.length > 0) {
      const head = this.waitQueue[0]
      if (head === undefined) break
      if (this.running.has(head.environmentId)) {
        this.waitQueue.shift()
        head.resolve()
        continue
      }
      if (!this.fits(head.memoryMiB)) break
      this.waitQueue.shift()
      this.running.set(head.environmentId, head.memoryMiB)
      head.resolve()
    }
  }
}
