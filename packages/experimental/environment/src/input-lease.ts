/**
 * Generalized cross-provider exclusive input lease with in-flight agent drain,
 * inactivity auto-expiry, renewal, and pinning across host, environment, and tab targets.
 * Shared agent operations (browser and desktop actions) acquire a guard at dispatch and release it in `finally`.
 * Human takeover requests exclusive input, immediately blocking new dispatches and draining in-flight operations
 * with a bounded timeout before granting human control.
 * @module @moonweaveai/orsus-experimental-environment/input-lease
 */

import { randomUUID } from '@moonweaveai/orsus-util-crypto'
import { MAX_CLOCK_DELAY_MS, type Clock, type TimerHandle } from '@moonweaveai/orsus-util-time'
import { assertNever } from '@moonweaveai/orsus-util-values'
import { abortErrorOf } from './capacity.ts'
import { EnvironmentError, type EnvironmentErrorOptions } from './errors.ts'
import { EnvironmentInputLeaseToken, type EnvironmentId } from './ids.ts'
import type {
  ComputerInputLease,
  ComputerInputLeaseSnapshot,
  ComputerTakeoverReason,
  ComputerTakeoverReturnReason,
  ComputerTakeoverTarget,
  EnvironmentExclusiveInputLease,
  EnvironmentInputGuard,
  EnvironmentInputOperation,
  ExclusiveInputOptions,
  ExclusiveInputRelease,
  InputLeaseTarget,
  ResolvedExclusiveInputSpec,
  TargetInputGuard,
} from './types.ts'

/** Default bounded wait in milliseconds for in-flight agent operations to drain when exclusive input starts. */
export const DEFAULT_INPUT_DRAIN_TIMEOUT_MS = 10_000

/** Every closed {@link ComputerTakeoverTarget} value. */
export const COMPUTER_TAKEOVER_TARGETS: readonly ComputerTakeoverTarget[] = ['host', 'environment', 'tab'] as const

/** Every closed {@link ComputerTakeoverReason} value. */
export const COMPUTER_TAKEOVER_REASONS: readonly ComputerTakeoverReason[] = ['mouse', 'keyboard', 'manual', 'signin'] as const

/** Every closed {@link ComputerTakeoverReturnReason} value. */
export const COMPUTER_TAKEOVER_RETURN_REASONS: readonly ComputerTakeoverReturnReason[] = ['human', 'timeout', 'released'] as const

interface ExclusiveEntry {
  readonly token: EnvironmentInputLeaseToken
  readonly target: InputLeaseTarget
  readonly owner: string
  readonly reason: ComputerTakeoverReason
  readonly requestedAt: number
  grantedAt: number | undefined
  phase: 'draining' | 'granted'
  pinned: boolean
  autoReleaseAfterMs: number | undefined
  expiresAt: number | undefined
  readonly onRelease: ((release: ExclusiveInputRelease) => void) | undefined
  releasedNotified: boolean
  readonly drained: PromiseWithResolvers<void>
  drainTimer: TimerHandle | undefined
  autoReleaseTimer: TimerHandle | undefined
  cancelAbort: (() => void) | undefined
}

interface TargetInputState {
  inFlight: number
  exclusive: ExclusiveEntry | undefined
  readonly waiters: Set<PromiseWithResolvers<void>>
}

function validateNonBlank(value: string, label: string): void {
  if (value.trim().length === 0) {
    throw new EnvironmentError(`${label} must be a non-empty string.`, 'ENVIRONMENT_INPUT_INVALID')
  }
}

function validateTimerMs(value: number, label: string): number {
  if (!Number.isSafeInteger(value) || value < 1 || value > MAX_CLOCK_DELAY_MS) {
    throw new EnvironmentError(
      `${label} must be an integer between 1 and ${MAX_CLOCK_DELAY_MS}.`,
      'ENVIRONMENT_INPUT_INVALID',
    )
  }
  return value
}

function normalizeTarget(target: InputLeaseTarget): { readonly key: string; readonly normalized: InputLeaseTarget } {
  switch (target.kind) {
    case 'host': {
      if (target.displayId !== undefined) {
        validateNonBlank(target.displayId, 'host displayId')
        return { key: `host:${target.displayId}`, normalized: { kind: 'host', displayId: target.displayId } }
      }
      return { key: 'host', normalized: { kind: 'host' } }
    }
    case 'environment':
      validateNonBlank(target.environmentId, 'environmentId')
      return {
        key: `environment:${target.environmentId}`,
        normalized: { kind: 'environment', environmentId: target.environmentId },
      }
    case 'tab':
      validateNonBlank(target.tabId, 'tabId')
      return { key: `tab:${target.tabId}`, normalized: { kind: 'tab', tabId: target.tabId } }
    /* v8 ignore next 2 -- closed InputLeaseTarget union. */
    default:
      return assertNever(target, 'InputLeaseTarget')
  }
}

function targetLabel(target: InputLeaseTarget): string {
  switch (target.kind) {
    case 'host':
      return target.displayId === undefined ? 'Host' : `Host display '${target.displayId}'`
    case 'environment':
      return `Environment '${target.environmentId}'`
    case 'tab':
      return `Tab '${target.tabId}'`
    /* v8 ignore next 2 -- closed InputLeaseTarget union. */
    default:
      return assertNever(target, 'InputLeaseTarget')
  }
}

function errorOptionsOf(target: InputLeaseTarget, owner?: string): EnvironmentErrorOptions | undefined {
  if (target.kind === 'environment') {
    return owner === undefined
      ? { environmentId: target.environmentId }
      : { environmentId: target.environmentId, inputLeaseOwner: owner }
  }
  return owner === undefined ? undefined : { inputLeaseOwner: owner }
}

/**
 * Resolve optional caller {@link ExclusiveInputOptions} into an explicit validated {@link ResolvedExclusiveInputSpec}.
 * @param options - caller options; absent fields receive explicit defaults.
 * @param defaultDrainTimeoutMs - fallback drain timeout when `options?.drainTimeoutMs` is omitted.
 * @returns validated specification ready for lease installation.
 * @throws EnvironmentError `ENVIRONMENT_INPUT_INVALID` when `drainTimeoutMs` or `autoReleaseAfterMs` is out of range.
 */
export function resolveExclusiveInputSpec(
  options: ExclusiveInputOptions | undefined,
  defaultDrainTimeoutMs: number,
): ResolvedExclusiveInputSpec {
  const drainTimeoutMs = validateTimerMs(options?.drainTimeoutMs ?? defaultDrainTimeoutMs, 'drainTimeoutMs')
  const autoReleaseAfterMs = options?.autoReleaseAfterMs === undefined
    ? undefined
    : validateTimerMs(options.autoReleaseAfterMs, 'autoReleaseAfterMs')
  return {
    drainTimeoutMs,
    reason: options?.reason ?? 'manual',
    autoReleaseAfterMs,
    pinned: options?.pinned ?? false,
    onRelease: options?.onRelease,
    signal: options?.signal,
  }
}

/**
 * Coordinates shared agent input guards and exclusive human takeover leases across host, environment, and tab targets.
 */
export class InputLeaseController {
  private readonly states = new Map<string, TargetInputState>()
  private disposed = false

  /**
   * @param clock - clock owning bounded drain timers, auto-release timers, and timestamps.
   * @param defaultDrainTimeoutMs - fallback drain timeout when a caller omits `drainTimeoutMs`.
   * @param onObserverError - optional handler invoked when an `onRelease` observer throws.
   */
  constructor(
    private readonly clock: Clock,
    private readonly defaultDrainTimeoutMs: number = DEFAULT_INPUT_DRAIN_TIMEOUT_MS,
    private readonly onObserverError?: (error: unknown) => void,
  ) {}

  /**
   * Acquire a shared in-flight guard for one agent operation on `target`. Fails closed immediately when exclusive
   * human input is draining or active on `target`.
   * @param target - host, environment, or tab target.
   * @param operation - dispatching provider and optional caller id.
   * @returns an idempotent guard that MUST be released in `finally`.
   * @throws EnvironmentError `ENVIRONMENT_INPUT_LEASED`, `ENVIRONMENT_INPUT_INVALID`, or `ENVIRONMENT_CLOSED`.
   */
  acquireTargetInputLease(target: InputLeaseTarget, operation: EnvironmentInputOperation): TargetInputGuard {
    this.assertOpen()
    const { key, normalized } = normalizeTarget(target)
    validateNonBlank(operation.provider, 'input operation provider')
    let state = this.states.get(key)
    if (state?.exclusive !== undefined) {
      throw new EnvironmentError(
        `${targetLabel(normalized)} input is exclusively leased by '${state.exclusive.owner}'; agent '${operation.provider}' dispatch refused.`,
        'ENVIRONMENT_INPUT_LEASED',
        errorOptionsOf(normalized, state.exclusive.owner),
      )
    }
    if (state === undefined) {
      state = { inFlight: 0, exclusive: undefined, waiters: new Set() }
      this.states.set(key, state)
    }
    state.inFlight += 1
    let active = true
    return {
      target: normalized,
      get active(): boolean { return active },
      release: (): void => {
        if (!active) return
        active = false
        this.releaseOperation(key)
      },
    }
  }

  /**
   * Acquire a shared in-flight guard for one agent operation on environment `id`. Fails closed immediately when
   * exclusive human input is draining or active on `id`.
   * @param id - target environment id.
   * @param operation - dispatching provider and optional caller id.
   * @returns an idempotent guard that MUST be released in `finally`.
   * @throws EnvironmentError `ENVIRONMENT_INPUT_LEASED`, `ENVIRONMENT_INPUT_INVALID`, or `ENVIRONMENT_CLOSED`.
   */
  acquireInputLease(id: EnvironmentId, operation: EnvironmentInputOperation): EnvironmentInputGuard {
    const target = { kind: 'environment', environmentId: id } as const
    const guard = this.acquireTargetInputLease(target, operation)
    return {
      target,
      environmentId: id,
      get active(): boolean { return guard.active },
      release: (): void => { guard.release() },
    }
  }

  /**
   * Request exclusive human input on `target`. Immediately blocks all new agent dispatches and awaits completion of
   * every already-admitted in-flight agent operation up to `drainTimeoutMs` before granting human input.
   * @param target - host, environment, or tab target.
   * @param owner - identifier of the exclusive owner (such as a takeover id or screen session id).
   * @param options - drain timeout, takeover reason, auto-expiry, pinning, release observer, and abort signal.
   * @returns the active exclusive lease once all in-flight operations have drained.
   * @throws EnvironmentError `ENVIRONMENT_INPUT_LEASED`, `ENVIRONMENT_INPUT_DRAIN_TIMEOUT`,
   *   `ENVIRONMENT_INPUT_INVALID`, `ENVIRONMENT_LEASE_EXPIRED`, or `ENVIRONMENT_CLOSED`.
   */
  async beginTargetExclusiveInput(
    target: InputLeaseTarget,
    owner: string,
    options?: ExclusiveInputOptions,
  ): Promise<ComputerInputLease> {
    const { key, state, exclusive, drainedOperations } = await this.installAndDrainExclusive(target, owner, options)
    return this.createLeaseHandle(key, state, exclusive, drainedOperations)
  }

  /**
   * Request exclusive human input on environment `id`. Immediately blocks all new agent dispatches and awaits
   * completion of every already-admitted in-flight agent operation up to `drainTimeoutMs` before granting human input.
   * @param id - target environment id.
   * @param owner - identifier of the exclusive owner (such as a takeover id).
   * @param options - drain timeout, takeover reason, auto-expiry, pinning, release observer, and abort signal.
   * @returns the active exclusive lease once all in-flight operations have drained.
   * @throws EnvironmentError `ENVIRONMENT_INPUT_LEASED`, `ENVIRONMENT_INPUT_DRAIN_TIMEOUT`,
   *   `ENVIRONMENT_INPUT_INVALID`, `ENVIRONMENT_LEASE_EXPIRED`, or `ENVIRONMENT_CLOSED`.
   */
  async beginExclusiveInput(
    id: EnvironmentId,
    owner: string,
    options?: ExclusiveInputOptions,
  ): Promise<EnvironmentExclusiveInputLease> {
    const target = { kind: 'environment', environmentId: id } as const
    const { key, state, exclusive, drainedOperations } = await this.installAndDrainExclusive(target, owner, options)
    const handle = this.createLeaseHandle(key, state, exclusive, drainedOperations)
    return {
      token: handle.token,
      target,
      environmentId: id,
      owner: handle.owner,
      reason: handle.reason,
      requestedAt: handle.requestedAt,
      grantedAt: handle.grantedAt,
      drainedOperations: handle.drainedOperations,
      get active(): boolean { return handle.active },
      get pinned(): boolean { return handle.pinned },
      get expiresAt(): number | undefined { return handle.expiresAt },
      pin: (pinned: boolean): boolean => handle.pin(pinned),
      renew: (autoReleaseAfterMs?: number): boolean => handle.renew(autoReleaseAfterMs),
      release: (returnReason?: ComputerTakeoverReturnReason): boolean => handle.release(returnReason),
    }
  }

  /**
   * Release an active (or draining) exclusive input lease on `target` matching `token`, immediately allowing agent
   * operations to resume.
   * @param target - host, environment, or tab target.
   * @param token - token returned by {@link beginTargetExclusiveInput} or {@link beginExclusiveInput}.
   * @param returnReason - why control returned; defaults to `'human'`.
   * @returns `true` when the matching lease was released; `false` when absent or mismatched.
   */
  endTargetExclusiveInput(
    target: InputLeaseTarget,
    token: EnvironmentInputLeaseToken,
    returnReason: ComputerTakeoverReturnReason = 'human',
  ): boolean {
    const { key } = normalizeTarget(target)
    return this.endExclusiveByKey(key, token, returnReason)
  }

  /**
   * Release an active (or draining) exclusive input lease on environment `id` matching `token`, immediately allowing
   * agent operations to resume.
   * @param id - target environment id.
   * @param token - token returned by {@link beginExclusiveInput}.
   * @param returnReason - why control returned; defaults to `'human'`.
   * @returns `true` when the matching lease was released; `false` when absent or mismatched.
   */
  endExclusiveInput(
    id: EnvironmentId,
    token: EnvironmentInputLeaseToken,
    returnReason: ComputerTakeoverReturnReason = 'human',
  ): boolean {
    return this.endTargetExclusiveInput({ kind: 'environment', environmentId: id }, token, returnReason)
  }

  /**
   * Pin or unpin an exclusive lease on `target`. Pinning suspends automatic timeout (`"Stay paused"`) until
   * unpinned or released; transitioning from pinned to unpinned rearms `autoReleaseAfterMs` from now when configured.
   * @param target - host, environment, or tab target.
   * @param token - token identifying the active lease.
   * @param pinned - `true` to hold without auto-timeout, `false` to resume auto-timeout.
   * @returns `true` when the matching lease is active, `false` when absent or mismatched.
   */
  pinTargetExclusiveInput(target: InputLeaseTarget, token: EnvironmentInputLeaseToken, pinned: boolean): boolean {
    const { key } = normalizeTarget(target)
    return this.pinExclusiveByKey(key, token, pinned)
  }

  /**
   * Reset the inactivity timer on an active exclusive lease from now. While pinned, updates any supplied
   * `autoReleaseAfterMs` without arming a timer.
   * @param target - host, environment, or tab target.
   * @param token - token identifying the active lease.
   * @param autoReleaseAfterMs - optional replacement inactivity timeout in milliseconds; omits to keep the current timeout.
   * @returns `true` when the matching lease is active, `false` when absent or mismatched.
   * @throws EnvironmentError `ENVIRONMENT_INPUT_INVALID` when `autoReleaseAfterMs` is out of range.
   */
  renewTargetExclusiveInput(
    target: InputLeaseTarget,
    token: EnvironmentInputLeaseToken,
    autoReleaseAfterMs?: number,
  ): boolean {
    const { key } = normalizeTarget(target)
    return this.renewExclusiveByKey(key, token, autoReleaseAfterMs)
  }

  /**
   * Report whether agent input dispatches are currently blocked on `target` by a draining or active exclusive lease.
   * @param target - host, environment, or tab target.
   * @returns `true` while exclusive input is draining or active.
   */
  isTargetInputBlocked(target: InputLeaseTarget): boolean {
    const { key } = normalizeTarget(target)
    return this.states.get(key)?.exclusive !== undefined
  }

  /**
   * Report whether agent input dispatches are currently blocked on environment `id` by a draining or active exclusive lease.
   * @param id - target environment id.
   * @returns `true` while exclusive input is draining or active.
   */
  isInputBlocked(id: EnvironmentId): boolean {
    return this.isTargetInputBlocked({ kind: 'environment', environmentId: id })
  }

  /**
   * Count currently admitted in-flight shared agent input operations on `target`.
   * @param target - host, environment, or tab target.
   * @returns in-flight operation count.
   */
  activeTargetInputCount(target: InputLeaseTarget): number {
    const { key } = normalizeTarget(target)
    return this.states.get(key)?.inFlight ?? 0
  }

  /**
   * Count currently admitted in-flight shared agent input operations on environment `id`.
   * @param id - target environment id.
   * @returns in-flight operation count.
   */
  activeInputCount(id: EnvironmentId): number {
    return this.activeTargetInputCount({ kind: 'environment', environmentId: id })
  }

  /**
   * Inspect the current draining or active exclusive input lease on `target`.
   * @param target - host, environment, or tab target.
   * @returns point-in-time lease snapshot, or `undefined` when no exclusive lease is held.
   */
  activeTargetExclusiveInput(target: InputLeaseTarget): ComputerInputLeaseSnapshot | undefined {
    const { key } = normalizeTarget(target)
    const exclusive = this.states.get(key)?.exclusive
    if (exclusive === undefined) return undefined
    return {
      token: exclusive.token,
      target: exclusive.target,
      owner: exclusive.owner,
      reason: exclusive.reason,
      phase: exclusive.phase,
      requestedAt: exclusive.requestedAt,
      grantedAt: exclusive.grantedAt,
      pinned: exclusive.pinned,
      expiresAt: exclusive.expiresAt,
    }
  }

  /**
   * Wait until `target` has no draining or active exclusive human input lease. Resolves immediately when unblocked.
   * @param target - host, environment, or tab target.
   * @param signal - optional signal that cancels waiting.
   * @returns resolution once no exclusive lease blocks `target`.
   * @throws EnvironmentError `ENVIRONMENT_CLOSED` when disposed, or the signal's abort error when aborted.
   */
  async waitForTargetInputAvailable(target: InputLeaseTarget, signal?: AbortSignal): Promise<void> {
    const { key } = normalizeTarget(target)
    for (;;) {
      this.assertOpen()
      if (signal?.aborted === true) throw abortErrorOf(signal)
      const state = this.states.get(key)
      if (state?.exclusive === undefined) return
      const waiter = Promise.withResolvers<void>()
      state.waiters.add(waiter)
      let onAbort: (() => void) | undefined
      if (signal !== undefined) {
        onAbort = (): void => {
          state.waiters.delete(waiter)
          this.pruneStateIfEmpty(key, state)
          waiter.reject(abortErrorOf(signal))
        }
        signal.addEventListener('abort', onAbort, { once: true })
      }
      try {
        await waiter.promise
      } finally {
        state.waiters.delete(waiter)
        if (signal !== undefined && onAbort !== undefined) {
          signal.removeEventListener('abort', onAbort)
        }
        this.pruneStateIfEmpty(key, state)
      }
    }
  }

  /**
   * Clear every exclusive lease, auto-release timer, drain timer, and waiter, and refuse further acquisitions.
   */
  dispose(): void {
    this.disposed = true
    const closed = new EnvironmentError('Environment service is closed.', 'ENVIRONMENT_CLOSED')
    const entries = [...this.states.values()]
    this.states.clear()
    for (const state of entries) {
      for (const waiter of state.waiters) waiter.reject(closed)
      state.waiters.clear()
      const exclusive = state.exclusive
      if (exclusive !== undefined) {
        state.exclusive = undefined
        this.cleanupAllResources(exclusive)
        if (exclusive.phase === 'draining') {
          exclusive.drained.reject(closed)
        } else {
          this.notifyRelease(exclusive, 'released')
        }
      }
    }
  }

  private async installAndDrainExclusive(
    target: InputLeaseTarget,
    owner: string,
    options: ExclusiveInputOptions | undefined,
  ): Promise<{
    readonly key: string
    readonly state: TargetInputState
    readonly exclusive: ExclusiveEntry
    readonly drainedOperations: number
  }> {
    this.assertOpen()
    const { key, normalized } = normalizeTarget(target)
    validateNonBlank(owner, 'exclusive input owner')
    const spec = resolveExclusiveInputSpec(options, this.defaultDrainTimeoutMs)
    if (spec.signal?.aborted === true) {
      throw abortErrorOf(spec.signal)
    }
    let state = this.states.get(key)
    if (state?.exclusive !== undefined) {
      throw new EnvironmentError(
        `${targetLabel(normalized)} input is already exclusively leased by '${state.exclusive.owner}'.`,
        'ENVIRONMENT_INPUT_LEASED',
        errorOptionsOf(normalized, state.exclusive.owner),
      )
    }
    if (state === undefined) {
      state = { inFlight: 0, exclusive: undefined, waiters: new Set() }
      this.states.set(key, state)
    }
    const requestedAt = this.clock.now().getTime()
    const token = EnvironmentInputLeaseToken(`inlease_${randomUUID()}`)
    const drainedOperations = state.inFlight
    const drained = Promise.withResolvers<void>()
    const exclusive: ExclusiveEntry = {
      token,
      target: normalized,
      owner,
      reason: spec.reason,
      requestedAt,
      grantedAt: drainedOperations === 0 ? requestedAt : undefined,
      phase: drainedOperations === 0 ? 'granted' : 'draining',
      pinned: spec.pinned,
      autoReleaseAfterMs: spec.autoReleaseAfterMs,
      expiresAt: undefined,
      onRelease: spec.onRelease,
      releasedNotified: false,
      drained,
      drainTimer: undefined,
      autoReleaseTimer: undefined,
      cancelAbort: undefined,
    }
    // Installed synchronously before any await so concurrent agent dispatches fail closed immediately.
    state.exclusive = exclusive
    if (drainedOperations === 0) {
      drained.resolve()
      if (!exclusive.pinned && exclusive.autoReleaseAfterMs !== undefined) {
        this.armAutoRelease(key, state, exclusive)
      }
      return { key, state, exclusive, drainedOperations: 0 }
    }
    await this.awaitDrain(key, state, exclusive, spec.drainTimeoutMs, spec.signal)
    return { key, state, exclusive, drainedOperations }
  }

  private createLeaseHandle(
    key: string,
    state: TargetInputState,
    exclusive: ExclusiveEntry,
    drainedOperations: number,
  ): ComputerInputLease {
    const grantedAt = exclusive.grantedAt ?? exclusive.requestedAt
    return {
      token: exclusive.token,
      target: exclusive.target,
      owner: exclusive.owner,
      reason: exclusive.reason,
      requestedAt: exclusive.requestedAt,
      grantedAt,
      drainedOperations,
      get active(): boolean { return state.exclusive === exclusive && exclusive.phase === 'granted' },
      get pinned(): boolean { return state.exclusive === exclusive && exclusive.pinned },
      get expiresAt(): number | undefined { return state.exclusive === exclusive ? exclusive.expiresAt : undefined },
      pin: (pinned: boolean): boolean => this.pinExclusiveByKey(key, exclusive.token, pinned),
      renew: (autoReleaseAfterMs?: number): boolean => this.renewExclusiveByKey(key, exclusive.token, autoReleaseAfterMs),
      release: (returnReason: ComputerTakeoverReturnReason = 'human'): boolean =>
        this.endExclusiveByKey(key, exclusive.token, returnReason),
    }
  }

  private endExclusiveByKey(
    key: string,
    token: EnvironmentInputLeaseToken,
    returnReason: ComputerTakeoverReturnReason,
  ): boolean {
    const state = this.states.get(key)
    const exclusive = state?.exclusive
    if (state === undefined || exclusive === undefined || exclusive.token !== token) return false
    const wasGranted = exclusive.phase === 'granted'
    this.clearExclusive(key, state, exclusive)
    if (wasGranted) {
      this.notifyRelease(exclusive, returnReason)
    } else {
      exclusive.drained.reject(new EnvironmentError(
        `${targetLabel(exclusive.target)} exclusive input lease was released before in-flight operations finished draining.`,
        'ENVIRONMENT_LEASE_EXPIRED',
        errorOptionsOf(exclusive.target, exclusive.owner),
      ))
    }
    return true
  }

  private pinExclusiveByKey(key: string, token: EnvironmentInputLeaseToken, pinned: boolean): boolean {
    const state = this.states.get(key)
    const exclusive = state?.exclusive
    if (state === undefined || exclusive === undefined || exclusive.token !== token) return false
    if (exclusive.pinned === pinned) return true
    exclusive.pinned = pinned
    if (pinned) {
      this.clearAutoReleaseTimer(exclusive)
    } else if (exclusive.phase === 'granted' && exclusive.autoReleaseAfterMs !== undefined) {
      this.armAutoRelease(key, state, exclusive)
    }
    return true
  }

  private renewExclusiveByKey(
    key: string,
    token: EnvironmentInputLeaseToken,
    autoReleaseAfterMs: number | undefined,
  ): boolean {
    const validatedTimeout = autoReleaseAfterMs === undefined
      ? undefined
      : validateTimerMs(autoReleaseAfterMs, 'autoReleaseAfterMs')
    const state = this.states.get(key)
    const exclusive = state?.exclusive
    if (state === undefined || exclusive === undefined || exclusive.token !== token) return false
    if (validatedTimeout !== undefined) exclusive.autoReleaseAfterMs = validatedTimeout
    if (exclusive.phase === 'granted' && !exclusive.pinned && exclusive.autoReleaseAfterMs !== undefined) {
      this.armAutoRelease(key, state, exclusive)
    }
    return true
  }

  private armAutoRelease(key: string, state: TargetInputState, exclusive: ExclusiveEntry): void {
    this.clearAutoReleaseTimer(exclusive)
    const delayMs = exclusive.autoReleaseAfterMs
    if (delayMs === undefined || exclusive.pinned || exclusive.phase !== 'granted') return
    exclusive.expiresAt = this.clock.now().getTime() + delayMs
    exclusive.autoReleaseTimer = this.clock.setTimeout(() => {
      if (state.exclusive !== exclusive || exclusive.pinned || exclusive.phase !== 'granted') return
      this.clearExclusive(key, state, exclusive)
      this.notifyRelease(exclusive, 'timeout')
    }, delayMs)
  }

  private async awaitDrain(
    key: string,
    state: TargetInputState,
    exclusive: ExclusiveEntry,
    timeoutMs: number,
    signal: AbortSignal | undefined,
  ): Promise<void> {
    exclusive.drainTimer = this.clock.setTimeout(() => {
      this.clearExclusive(key, state, exclusive)
      exclusive.drained.reject(new EnvironmentError(
        `${targetLabel(exclusive.target)} in-flight agent operations did not drain within ${timeoutMs} ms.`,
        'ENVIRONMENT_INPUT_DRAIN_TIMEOUT',
        errorOptionsOf(exclusive.target, exclusive.owner),
      ))
    }, timeoutMs)
    if (signal !== undefined) {
      const onAbort = (): void => {
        this.clearExclusive(key, state, exclusive)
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
  }

  private releaseOperation(key: string): void {
    const state = this.states.get(key)
    if (state === undefined) return
    state.inFlight = Math.max(0, state.inFlight - 1)
    if (state.inFlight > 0) return
    const exclusive = state.exclusive
    if (exclusive === undefined) {
      this.pruneStateIfEmpty(key, state)
      return
    }
    if (exclusive.phase === 'draining') {
      exclusive.phase = 'granted'
      exclusive.grantedAt = this.clock.now().getTime()
      this.cleanupDrainResources(exclusive)
      if (!exclusive.pinned && exclusive.autoReleaseAfterMs !== undefined) {
        this.armAutoRelease(key, state, exclusive)
      }
      exclusive.drained.resolve()
    }
  }

  private clearExclusive(key: string, state: TargetInputState, exclusive: ExclusiveEntry): void {
    this.cleanupAllResources(exclusive)
    if (state.exclusive === exclusive) state.exclusive = undefined
    if (state.exclusive === undefined && state.waiters.size > 0) {
      const waiters = [...state.waiters]
      state.waiters.clear()
      for (const waiter of waiters) waiter.resolve()
    }
    this.pruneStateIfEmpty(key, state)
  }

  private pruneStateIfEmpty(key: string, state: TargetInputState): void {
    if (state.inFlight === 0 && state.exclusive === undefined && state.waiters.size === 0) {
      if (this.states.get(key) === state) this.states.delete(key)
    }
  }

  private cleanupAllResources(exclusive: ExclusiveEntry): void {
    this.cleanupDrainResources(exclusive)
    this.clearAutoReleaseTimer(exclusive)
  }

  private cleanupDrainResources(exclusive: ExclusiveEntry): void {
    if (exclusive.drainTimer !== undefined) {
      this.clock.clearTimeout(exclusive.drainTimer)
      exclusive.drainTimer = undefined
    }
    if (exclusive.cancelAbort !== undefined) {
      exclusive.cancelAbort()
      exclusive.cancelAbort = undefined
    }
  }

  private clearAutoReleaseTimer(exclusive: ExclusiveEntry): void {
    if (exclusive.autoReleaseTimer !== undefined) {
      this.clock.clearTimeout(exclusive.autoReleaseTimer)
      exclusive.autoReleaseTimer = undefined
    }
    exclusive.expiresAt = undefined
  }

  private notifyRelease(exclusive: ExclusiveEntry, returnReason: ComputerTakeoverReturnReason): void {
    if (exclusive.releasedNotified || exclusive.onRelease === undefined) return
    exclusive.releasedNotified = true
    const grantedAt = exclusive.grantedAt ?? exclusive.requestedAt
    const endedAt = this.clock.now().getTime()
    const payload: ExclusiveInputRelease = {
      token: exclusive.token,
      target: exclusive.target,
      owner: exclusive.owner,
      reason: exclusive.reason,
      returnReason,
      requestedAt: exclusive.requestedAt,
      grantedAt,
      endedAt,
      durationMs: Math.max(0, endedAt - grantedAt),
    }
    try {
      exclusive.onRelease(payload)
    } catch (observerError: unknown) {
      this.onObserverError?.(observerError)
    }
  }

  private assertOpen(): void {
    if (this.disposed) {
      throw new EnvironmentError('Environment service is closed.', 'ENVIRONMENT_CLOSED')
    }
  }
}
