/**
 * Environment-scoped cross-provider exclusive input lease with in-flight agent drain.
 * Shared agent operations (browser and desktop actions) acquire a guard at dispatch and release it in `finally`.
 * Human takeover requests exclusive input, immediately blocking new dispatches and draining in-flight operations
 * with a bounded timeout before granting human control.
 * @module @moonweaveai/cantilune-experimental-environment/input-lease
 */

import { randomUUID } from '@moonweaveai/cantilune-util-crypto'
import { MAX_CLOCK_DELAY_MS, type Clock, type TimerHandle } from '@moonweaveai/cantilune-util-time'
import { abortErrorOf } from './capacity.ts'
import { EnvironmentError } from './errors.ts'
import { EnvironmentInputLeaseToken, type EnvironmentId } from './ids.ts'
import type {
  EnvironmentExclusiveInputLease,
  EnvironmentInputGuard,
  EnvironmentInputOperation,
  ExclusiveInputOptions,
} from './types.ts'

/** Default bounded wait in milliseconds for in-flight agent operations to drain when exclusive input starts. */
export const DEFAULT_INPUT_DRAIN_TIMEOUT_MS = 10_000

interface ExclusiveEntry {
  readonly token: EnvironmentInputLeaseToken
  readonly owner: string
  readonly requestedAt: number
  phase: 'draining' | 'granted'
  readonly drained: PromiseWithResolvers<void>
  timer: TimerHandle | undefined
  cancelAbort: (() => void) | undefined
}

interface EnvironmentInputState {
  inFlight: number
  exclusive: ExclusiveEntry | undefined
}

function validateNonBlank(value: string, label: string): void {
  if (value.trim().length === 0) {
    throw new EnvironmentError(`${label} must be a non-empty string.`, 'ENVIRONMENT_INPUT_INVALID')
  }
}

function validateDrainTimeout(value: number): number {
  if (!Number.isSafeInteger(value) || value < 1 || value > MAX_CLOCK_DELAY_MS) {
    throw new EnvironmentError(
      `drainTimeoutMs must be an integer between 1 and ${MAX_CLOCK_DELAY_MS}.`,
      'ENVIRONMENT_INPUT_INVALID',
    )
  }
  return value
}

/**
 * Coordinates shared agent input guards and exclusive human takeover leases per environment.
 */
export class InputLeaseController {
  private readonly states = new Map<EnvironmentId, EnvironmentInputState>()
  private disposed = false

  /**
   * @param clock - clock owning bounded drain timers and timestamps.
   * @param defaultDrainTimeoutMs - fallback drain timeout when a caller omits `drainTimeoutMs`.
   */
  constructor(
    private readonly clock: Clock,
    private readonly defaultDrainTimeoutMs: number = DEFAULT_INPUT_DRAIN_TIMEOUT_MS,
  ) {}

  /**
   * Acquire a shared in-flight guard for one agent operation. Fails closed immediately when exclusive human input
   * is draining or active on `id`.
   * @param id - target environment id.
   * @param operation - dispatching provider and optional caller id.
   * @returns an idempotent guard that MUST be released in `finally`.
   * @throws EnvironmentError `ENVIRONMENT_INPUT_LEASED`, `ENVIRONMENT_INPUT_INVALID`, or `ENVIRONMENT_CLOSED`.
   */
  acquireInputLease(id: EnvironmentId, operation: EnvironmentInputOperation): EnvironmentInputGuard {
    this.assertOpen()
    validateNonBlank(operation.provider, 'input operation provider')
    let state = this.states.get(id)
    if (state?.exclusive !== undefined) {
      throw new EnvironmentError(
        `Environment '${id}' input is exclusively leased by '${state.exclusive.owner}'; agent '${operation.provider}' dispatch refused.`,
        'ENVIRONMENT_INPUT_LEASED',
        { environmentId: id, inputLeaseOwner: state.exclusive.owner },
      )
    }
    if (state === undefined) {
      state = { inFlight: 0, exclusive: undefined }
      this.states.set(id, state)
    }
    state.inFlight += 1
    let active = true
    return {
      environmentId: id,
      get active(): boolean { return active },
      release: (): void => {
        if (!active) return
        active = false
        this.releaseOperation(id)
      },
    }
  }

  /**
   * Request exclusive human input on `id`. Immediately blocks all new agent dispatches and awaits completion of
   * every already-admitted in-flight agent operation up to `drainTimeoutMs` before granting human input.
   * @param id - target environment id.
   * @param owner - identifier of the exclusive owner (such as a takeover id).
   * @param options - bounded drain timeout and optional cancellation signal.
   * @returns the active exclusive lease once all in-flight operations have drained.
   * @throws EnvironmentError `ENVIRONMENT_INPUT_LEASED`, `ENVIRONMENT_INPUT_DRAIN_TIMEOUT`,
   *   `ENVIRONMENT_INPUT_INVALID`, or `ENVIRONMENT_CLOSED`.
   */
  async beginExclusiveInput(
    id: EnvironmentId,
    owner: string,
    options?: ExclusiveInputOptions,
  ): Promise<EnvironmentExclusiveInputLease> {
    this.assertOpen()
    validateNonBlank(owner, 'exclusive input owner')
    const timeoutMs = validateDrainTimeout(options?.drainTimeoutMs ?? this.defaultDrainTimeoutMs)
    if (options?.signal?.aborted === true) {
      throw abortErrorOf(options.signal)
    }
    let state = this.states.get(id)
    if (state?.exclusive !== undefined) {
      throw new EnvironmentError(
        `Environment '${id}' input is already exclusively leased by '${state.exclusive.owner}'.`,
        'ENVIRONMENT_INPUT_LEASED',
        { environmentId: id, inputLeaseOwner: state.exclusive.owner },
      )
    }
    if (state === undefined) {
      state = { inFlight: 0, exclusive: undefined }
      this.states.set(id, state)
    }
    const requestedAt = this.clock.now().getTime()
    const token = EnvironmentInputLeaseToken(`inlease_${randomUUID()}`)
    const drainedOperations = state.inFlight
    const drained = Promise.withResolvers<void>()
    const exclusive: ExclusiveEntry = {
      token,
      owner,
      requestedAt,
      phase: drainedOperations === 0 ? 'granted' : 'draining',
      drained,
      timer: undefined,
      cancelAbort: undefined,
    }
    // Installed synchronously before any await so concurrent agent dispatches fail closed immediately.
    state.exclusive = exclusive
    if (drainedOperations === 0) {
      drained.resolve()
      return {
        token,
        environmentId: id,
        owner,
        requestedAt,
        grantedAt: requestedAt,
        drainedOperations: 0,
      }
    }
    return await this.awaitDrain(id, state, exclusive, drainedOperations, timeoutMs, options?.signal)
  }

  /**
   * Release an active (or draining) exclusive input lease matching `token`, immediately allowing agent operations to resume.
   * @param id - target environment id.
   * @param token - token returned by {@link beginExclusiveInput}.
   * @returns `true` when the matching lease was released; `false` when absent or mismatched.
   */
  endExclusiveInput(id: EnvironmentId, token: EnvironmentInputLeaseToken): boolean {
    const state = this.states.get(id)
    const exclusive = state?.exclusive
    if (state === undefined || exclusive === undefined || exclusive.token !== token) return false
    this.clearExclusive(id, state, exclusive)
    return true
  }

  /**
   * Report whether agent input dispatches are currently blocked on `id` by a draining or active exclusive lease.
   * @param id - target environment id.
   * @returns `true` while exclusive input is draining or active.
   */
  isInputBlocked(id: EnvironmentId): boolean {
    return this.states.get(id)?.exclusive !== undefined
  }

  /**
   * Count currently admitted in-flight shared agent input operations on `id`.
   * @param id - target environment id.
   * @returns in-flight operation count.
   */
  activeInputCount(id: EnvironmentId): number {
    return this.states.get(id)?.inFlight ?? 0
  }

  /**
   * Clear every exclusive lease and drain timer and refuse further acquisitions.
   */
  dispose(): void {
    this.disposed = true
    const closed = new EnvironmentError('Environment service is closed.', 'ENVIRONMENT_CLOSED')
    for (const [id, state] of this.states) {
      const exclusive = state.exclusive
      if (exclusive !== undefined) {
        this.clearExclusive(id, state, exclusive)
        if (exclusive.phase === 'draining') exclusive.drained.reject(closed)
      }
    }
    this.states.clear()
  }

  private async awaitDrain(
    id: EnvironmentId,
    state: EnvironmentInputState,
    exclusive: ExclusiveEntry,
    drainedOperations: number,
    timeoutMs: number,
    signal: AbortSignal | undefined,
  ): Promise<EnvironmentExclusiveInputLease> {
    exclusive.timer = this.clock.setTimeout(() => {
      this.clearExclusive(id, state, exclusive)
      exclusive.drained.reject(new EnvironmentError(
        `Environment '${id}' in-flight agent operations did not drain within ${timeoutMs} ms.`,
        'ENVIRONMENT_INPUT_DRAIN_TIMEOUT',
        { environmentId: id, inputLeaseOwner: exclusive.owner },
      ))
    }, timeoutMs)
    if (signal !== undefined) {
      const onAbort = (): void => {
        this.clearExclusive(id, state, exclusive)
        exclusive.drained.reject(abortErrorOf(signal))
      }
      signal.addEventListener('abort', onAbort, { once: true })
      exclusive.cancelAbort = () => { signal.removeEventListener('abort', onAbort) }
    }
    try {
      await exclusive.drained.promise
    } finally {
      this.cleanupDrainResources(exclusive)
    }
    return {
      token: exclusive.token,
      environmentId: id,
      owner: exclusive.owner,
      requestedAt: exclusive.requestedAt,
      grantedAt: this.clock.now().getTime(),
      drainedOperations,
    }
  }

  private releaseOperation(id: EnvironmentId): void {
    const state = this.states.get(id)
    if (state === undefined) return
    state.inFlight = Math.max(0, state.inFlight - 1)
    if (state.inFlight > 0) return
    const exclusive = state.exclusive
    if (exclusive === undefined) {
      this.states.delete(id)
      return
    }
    if (exclusive.phase === 'draining') {
      exclusive.phase = 'granted'
      this.cleanupDrainResources(exclusive)
      exclusive.drained.resolve()
    }
  }

  private clearExclusive(id: EnvironmentId, state: EnvironmentInputState, exclusive: ExclusiveEntry): void {
    this.cleanupDrainResources(exclusive)
    if (state.exclusive === exclusive) state.exclusive = undefined
    if (state.inFlight === 0 && state.exclusive === undefined) this.states.delete(id)
  }

  private cleanupDrainResources(exclusive: ExclusiveEntry): void {
    if (exclusive.timer !== undefined) {
      this.clock.clearTimeout(exclusive.timer)
      exclusive.timer = undefined
    }
    if (exclusive.cancelAbort !== undefined) {
      exclusive.cancelAbort()
      exclusive.cancelAbort = undefined
    }
  }

  private assertOpen(): void {
    if (this.disposed) {
      throw new EnvironmentError('Environment service is closed.', 'ENVIRONMENT_CLOSED')
    }
  }
}
