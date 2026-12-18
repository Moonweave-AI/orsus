/**
 * Synchronous host person-input forwarding and Tier-3 multi-step sequence cancellation
 * coordinating `ctx.hostScreen` (`HostScreenService`) with `ctx.screenSession` (`ScreenSessionService`).
 * Non-synthetic person input triggers pause, host `InputLease` handoff, active sequence cancellation
 * between atomic steps, and `releaseHeldInputs()` synchronously with zero timer or microtask lag.
 * @module @moonweaveai/orsus-experimental-computer-use-host-screen/takeover-coordinator
 */

import type { Context } from '@moonweaveai/cordis'
import type { ScreenStateEvent } from '@moonweaveai/orsus-experimental-screen-session'
import type {
  PauseCause,
  PersonInput,
  ScreenSessionId,
  ScreenSessionService,
  ScreenSessionSnapshot,
  TargetInputGuard,
} from '@moonweaveai/orsus-experimental-screen-session/types'
import { HarnessError } from '@moonweaveai/orsus-llm'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type { HostScreenPersonInputPolicy } from './config.ts'
import type { HostScreenService, ReleasedHeldInputs } from './types.ts'

/** Diagnostic event reported whenever the coordinator cancels Tier-3 work for a pause or stop. */
export interface HostScreenTakeoverTriggerEvent {
  /** Screen session whose Tier-3 work was cancelled. */
  readonly screenSessionId: ScreenSessionId
  /** Cause that triggered cancellation (`'mouse'`, `'keyboard'`, `'manual'`, or `'stopped'`). */
  readonly cause: PauseCause | 'stopped'
  /** Number of active {@link Tier3SequenceGate} handles cancelled by this trigger. */
  readonly cancelledGateCount: number
  /** Epoch milliseconds when cancellation fired. */
  readonly triggeredAt: number
}

/** Dependencies configuring {@link HostScreenTakeoverCoordinator}. */
export interface HostScreenTakeoverCoordinatorOptions {
  /** Screen session state machine receiving person input and owning host `InputLease` gates. */
  readonly screenSession: ScreenSessionService
  /** Host screen service supplying filtered person-input events and held-input release. */
  readonly hostScreen: Pick<HostScreenService, 'subscribePersonInput' | 'releaseHeldInputs'>
  /** Optional observer invoked when `releaseHeldInputs()` rejects so cleanup failures stay logged. */
  readonly onReleaseError?: ((error: unknown) => void) | undefined
  /** Optional observer invoked synchronously when a pause or stop cancels active Tier-3 work. */
  readonly onTakeoverTriggered?: ((event: HostScreenTakeoverTriggerEvent) => void) | undefined
  /** Policy governing whether routine person input pauses background work (`'takeover-on-input'` vs `'coexist'`). */
  readonly personInputPolicy?: HostScreenPersonInputPolicy | undefined
}

/** Structured error raised by {@link Tier3SequenceGate.checkBetweenSteps} when takeover cancels remaining steps. */
export class Tier3SequenceInterruptedError extends HarnessError {
  declare readonly code: 'TIER3_SEQUENCE_INTERRUPTED'
  /** Screen session interrupted by person takeover or stop. */
  readonly screenSessionId: ScreenSessionId
  /** Tier-3 action verb whose remaining steps were cancelled. */
  readonly action: string
  /** Number of atomic steps already completed before cancellation. */
  readonly completedSteps: number

  /**
   * @param screenSessionId - screen session whose Tier-3 sequence was cancelled.
   * @param action - Tier-3 action name (`'drag'`, `'typeText'`, `'pressKey'`, etc.).
   * @param completedSteps - count of atomic steps completed before interruption.
   * @param cause - optional underlying cancellation reason.
   */
  constructor(
    screenSessionId: ScreenSessionId,
    action: string,
    completedSteps: number,
    cause?: unknown,
  ) {
    super(
      `TIER3_SEQUENCE_INTERRUPTED: Cancelled Tier-3 ${action} on screen session "${screenSessionId}" after ${String(completedSteps)} step(s) because person takeover or stop intervened.`,
      'TIER3_SEQUENCE_INTERRUPTED',
      cause === undefined ? undefined : { cause },
    )
    this.name = 'Tier3SequenceInterruptedError'
    this.screenSessionId = screenSessionId
    this.action = action
    this.completedSteps = completedSteps
  }
}

/**
 * Atomic step gate guarding one in-flight Tier-3 sequence (such as a multi-step drag,
 * multi-character typing run, or key sequence). Callers check {@link checkBetweenSteps}
 * between atomic events so chords and drags never leave mouse buttons or modifiers stuck down.
 */
export interface Tier3SequenceGate {
  /** Screen session owning this sequence. */
  readonly screenSessionId: ScreenSessionId
  /** Tier-3 action name being executed. */
  readonly action: string
  /** Synchronous flag flipped to `true` the instant a pause, stop, or abort cancels remaining steps. */
  readonly cancelled: boolean
  /** AbortSignal aborted synchronously when this gate cancels. */
  readonly signal: AbortSignal
  /** Count of atomic steps recorded via {@link recordStepCompleted}. */
  readonly completedSteps: number
  /** Active `releaseHeldInputs()` promise once cancellation triggers release, or `undefined` when uncancelled. */
  readonly releasePromise: Promise<ReleasedHeldInputs> | undefined
  /** Record that one atomic step completed cleanly. */
  recordStepCompleted(): void
  /**
   * Check between atomic steps whether person takeover or stop cancelled remaining work.
   * @throws Tier3SequenceInterruptedError when cancelled so no further atomic events are dispatched.
   */
  checkBetweenSteps(): void
  /**
   * Await completion of `driver.releaseHeldInputs()` when this gate was cancelled.
   * @returns released button names and modifier key codes, or `undefined` when not cancelled.
   */
  ensureReleased(): Promise<ReleasedHeldInputs | undefined>
  /** Unregister this gate from its coordinator and release internal signal listeners. Idempotent. */
  finish(): void
}

/** Outcome returned by {@link HostScreenTakeoverCoordinator.runTier3Steps}. */
export interface Tier3StepRunResult<T> {
  /** Results produced by atomic steps that completed before normal completion or interruption. */
  readonly completed: readonly T[]
  /** `true` when person takeover cancelled remaining steps between atomic boundaries. */
  readonly interrupted: boolean
  /** Buttons and modifiers released by `driver.releaseHeldInputs()` when interrupted. */
  readonly released?: ReleasedHeldInputs | undefined
}

/** Bound screen session snapshot paired with an acquired shared host `InputLease` guard. */
export interface HostScreenDispatchGuard {
  /** Snapshot of the open screen session bound to the dispatching agent. */
  readonly screenSession: ScreenSessionSnapshot
  /** Shared host `InputLease` guard that MUST be released in `finally` (and before awaiting pause resume). */
  readonly guard: TargetInputGuard
}

interface InternalGate {
  readonly screenSessionId: ScreenSessionId
  readonly action: string
  readonly controller: AbortController
  cancelled: boolean
  completedSteps: number
  releasePromise: Promise<ReleasedHeldInputs> | undefined
  finished: boolean
  cleanupParent: (() => void) | undefined
}

function isInputLeasedError(error: unknown): boolean {
  return typeof error === 'object'
    && error !== null
    && 'code' in error
    && (error as { readonly code?: unknown }).code === 'ENVIRONMENT_INPUT_LEASED'
}

/**
 * Coordinates filtered person-input monitoring from `ctx.hostScreen` with `ctx.screenSession`
 * pause transitions, shared host `InputLease` acquisition, in-flight Tier-3 sequence gates,
 * and immediate `releaseHeldInputs()` cleanup.
 */
export class HostScreenTakeoverCoordinator {
  private readonly screenSession: ScreenSessionService
  private readonly hostScreen: Pick<HostScreenService, 'subscribePersonInput' | 'releaseHeldInputs'>
  private readonly onReleaseError: ((error: unknown) => void) | undefined
  private readonly onTakeoverTriggered: ((event: HostScreenTakeoverTriggerEvent) => void) | undefined
  private readonly personInputPolicy: HostScreenPersonInputPolicy
  private readonly activeGates = new Map<ScreenSessionId, Set<InternalGate>>()
  private readonly lastRelease = new Map<ScreenSessionId, Promise<ReleasedHeldInputs>>()
  private readonly releasedInCurrentPause = new Set<ScreenSessionId>()
  private disposed = false

  /**
   * @param options - screen session service, host screen monitor/release hooks, and optional observers.
   */
  constructor(options: HostScreenTakeoverCoordinatorOptions) {
    this.screenSession = options.screenSession
    this.hostScreen = options.hostScreen
    this.onReleaseError = options.onReleaseError
    this.onTakeoverTriggered = options.onTakeoverTriggered
    this.personInputPolicy = options.personInputPolicy ?? 'takeover-on-input'
  }

  /**
   * Subscribe to `hostScreen.subscribePersonInput` and root `screen/state` transitions under `ctx.effect()`.
   * @param ctx - Host Cordis context owning the subscription lifetime.
   * @returns idempotent disposer stopping person-input forwarding and cancelling active gates.
   */
  mount(ctx: Context): () => void {
    let active = true
    let unsubscribe: (() => void) | undefined
    const syncMonitor = (): void => {
      const needed = this.screenSession.list().some(({ state }) => state.kind === 'working' || state.kind === 'paused')
      if (needed) {
        unsubscribe ??= this.hostScreen.subscribePersonInput((event) => { this.handlePersonInput(event) })
      } else {
        unsubscribe?.()
        unsubscribe = undefined
      }
    }
    const disposeEffect = ctx.effect(() => [
      ctx.on('screen/state', (event) => {
        this.handleScreenState(event)
        syncMonitor()
      }),
      () => { unsubscribe?.() },
      () => {
        if (!active) return
        active = false
        this.dispose()
      },
    ], 'computer-use-host-screen.takeover-coordinator')
    syncMonitor()
    return () => {
      if (!active) return
      active = false
      this.dispose()
      void disposeEffect()
    }
  }

  /**
   * Forward one genuine non-synthetic person event synchronously to every `working` or `paused`
   * screen session. If forwarding transitions a session into `paused`, cancels active Tier-3 gates
   * and invokes `releaseHeldInputs()` synchronously in the same turn.
   * @param event - non-synthetic pointer or keyboard event from the native monitor.
   */
  handlePersonInput(event: PersonInput): void {
    if (this.disposed) return
    const sessions = this.screenSession.list()
    for (const snapshot of sessions) {
      if (snapshot.state.kind !== 'working' && snapshot.state.kind !== 'paused') continue
      const wasWorking = snapshot.state.kind === 'working'
      // Under 'coexist', routine person activity never interrupts background Tier 1/2 work or idle thinking;
      // only an in-flight physical Tier-3 sequence yields, while explicit bar Pause and Esc Stop act immediately.
      if (wasWorking && this.personInputPolicy === 'coexist' && this.activeGateCount(snapshot.id) === 0) {
        continue
      }
      this.screenSession.personInput(snapshot.id, event)
      if (wasWorking) {
        const after = this.screenSession.get(snapshot.id)
        if (after?.state.kind === 'paused') {
          this.triggerPauseCancellation(snapshot.id, after.state.by)
        }
      }
    }
  }

  /**
   * React synchronously to `screen/state` transitions so programmatic pauses (`pin(true)`),
   * stops, and resumes keep Tier-3 cancellation and pause-cycle deduplication accurate.
   * @param event - emitted screen state event.
   */
  handleScreenState(event: ScreenStateEvent): void {
    if (this.disposed) return
    switch (event.state.kind) {
      case 'paused':
        this.triggerPauseCancellation(event.id, event.state.by)
        return
      case 'finished':
        this.triggerPauseCancellation(event.id, 'stopped')
        this.releasedInCurrentPause.delete(event.id)
        return
      case 'working':
      case 'ready':
      case 'teaching':
      case 'review':
        this.releasedInCurrentPause.delete(event.id)
        return
    }
  }

  /**
   * Open a {@link Tier3SequenceGate} tracking one in-flight Tier-3 input sequence on `screenSessionId`.
   * Always call `gate.finish()` in a `finally` block.
   * @param screenSessionId - open screen session executing the sequence.
   * @param action - Tier-3 action verb (`'drag'`, `'typeText'`, `'pressKey'`, etc.).
   * @param parentSignal - optional caller cancellation signal.
   * @returns live atomic-boundary gate.
   */
  beginTier3Sequence(
    screenSessionId: ScreenSessionId,
    action: string,
    parentSignal?: AbortSignal,
  ): Tier3SequenceGate {
    const internal: InternalGate = {
      screenSessionId,
      action,
      controller: new AbortController(),
      cancelled: false,
      completedSteps: 0,
      releasePromise: undefined,
      finished: false,
      cleanupParent: undefined,
    }
    let gates = this.activeGates.get(screenSessionId)
    if (gates === undefined) {
      gates = new Set()
      this.activeGates.set(screenSessionId, gates)
    }
    gates.add(internal)

    const cancelGate = (reason: string, release: Promise<ReleasedHeldInputs> | undefined): void => {
      if (internal.cancelled) return
      internal.cancelled = true
      if (release !== undefined && internal.releasePromise === undefined) {
        internal.releasePromise = release
      }
      if (!internal.controller.signal.aborted) {
        internal.controller.abort(new Tier3SequenceInterruptedError(screenSessionId, action, internal.completedSteps, reason))
      }
    }

    if (parentSignal !== undefined) {
      if (parentSignal.aborted) {
        cancelGate('signal-aborted', this.invokeReleaseHeldInputs(screenSessionId))
      } else {
        const onParentAbort = (): void => {
          cancelGate('signal-aborted', this.invokeReleaseHeldInputs(screenSessionId))
        }
        parentSignal.addEventListener('abort', onParentAbort, { once: true })
        internal.cleanupParent = () => {
          parentSignal.removeEventListener('abort', onParentAbort)
        }
      }
    }

    const current = this.screenSession.get(screenSessionId)
    if (this.disposed || current === undefined || current.state.kind === 'paused' || current.state.kind === 'finished') {
      const cause = current?.state.kind === 'paused' ? current.state.by : 'stopped'
      cancelGate(cause, this.invokeReleaseHeldInputs(screenSessionId))
    }

    const gate: Tier3SequenceGate = {
      screenSessionId,
      action,
      get cancelled(): boolean { return internal.cancelled },
      signal: internal.controller.signal,
      get completedSteps(): number { return internal.completedSteps },
      get releasePromise(): Promise<ReleasedHeldInputs> | undefined { return internal.releasePromise },
      recordStepCompleted: (): void => {
        internal.completedSteps += 1
      },
      checkBetweenSteps: (): void => {
        if (internal.cancelled || internal.controller.signal.aborted) {
          throw new Tier3SequenceInterruptedError(screenSessionId, action, internal.completedSteps)
        }
        const latest = this.screenSession.get(screenSessionId)
        if (latest === undefined || latest.state.kind === 'paused' || latest.state.kind === 'finished') {
          const release = this.invokeReleaseHeldInputs(screenSessionId)
          cancelGate(latest?.state.kind === 'paused' ? latest.state.by : 'stopped', release)
          throw new Tier3SequenceInterruptedError(screenSessionId, action, internal.completedSteps)
        }
      },
      ensureReleased: async (): Promise<ReleasedHeldInputs | undefined> => {
        if (!internal.cancelled) return undefined
        internal.releasePromise ??= this.invokeReleaseHeldInputs(screenSessionId)
        return await internal.releasePromise
      },
      finish: (): void => {
        if (internal.finished) return
        internal.finished = true
        internal.cleanupParent?.()
        internal.cleanupParent = undefined
        const set = this.activeGates.get(screenSessionId)
        if (set !== undefined) {
          set.delete(internal)
          if (set.size === 0) this.activeGates.delete(screenSessionId)
        }
      },
    }
    return gate
  }

  /**
   * Execute an ordered list of atomic Tier-3 steps under one {@link Tier3SequenceGate}.
   * Checks between every pair of steps without aborting mid-step; if person takeover triggers,
   * awaits `driver.releaseHeldInputs()` and returns cleanly with `interrupted: true`.
   * @param screenSessionId - open screen session executing the sequence.
   * @param action - Tier-3 action verb.
   * @param steps - atomic step callbacks receiving the combined cancellation signal and 0-based index.
   * @param signal - optional caller cancellation signal.
   * @returns completed step outputs, interruption flag, and released held inputs when interrupted.
   */
  async runTier3Steps<T>(
    screenSessionId: ScreenSessionId,
    action: string,
    steps: readonly ((stepSignal: AbortSignal, stepIndex: number) => Promise<T>)[],
    signal?: AbortSignal,
  ): Promise<Tier3StepRunResult<T>> {
    const gate = this.beginTier3Sequence(screenSessionId, action, signal)
    const stepSignal = signal === undefined ? gate.signal : AbortSignal.any([signal, gate.signal])
    const completed: T[] = []
    try {
      for (let index = 0; index < steps.length; index += 1) {
        gate.checkBetweenSteps()
        const step = steps[index]
        if (step === undefined) continue
        const value = await step(stepSignal, index)
        completed.push(value)
        gate.recordStepCompleted()
      }
      if (gate.cancelled) {
        const released = await gate.ensureReleased()
        return { completed, interrupted: true, released }
      }
      return { completed, interrupted: false }
    } catch (error: unknown) {
      const isDriverFailure = error instanceof Error && error.name === 'HostScreenDriverError'
      if (!isDriverFailure && gate.cancelled && (error instanceof Tier3SequenceInterruptedError || signal?.aborted !== true)) {
        const released = await gate.ensureReleased()
        return { completed, interrupted: true, released }
      }
      if (signal?.aborted === true) {
        await gate.ensureReleased().catch(() => undefined)
      }
      throw error
    } finally {
      gate.finish()
    }
  }

  /**
   * Wait until the open screen session bound to `sessionId` is no longer paused or host-leased.
   * @param sessionId - work Session identifier of the dispatching agent.
   * @param signal - optional cancellation signal.
   * @returns latest open screen session snapshot once allowed to dispatch, or `undefined` if none is bound.
   */
  async waitUntilAllowedToDispatch(
    sessionId: SessionId,
    signal?: AbortSignal,
  ): Promise<ScreenSessionSnapshot | undefined> {
    for (;;) {
      signal?.throwIfAborted()
      const bound = this.screenSession.findBySession(sessionId)
      if (bound === undefined) return undefined
      if (bound.state.kind !== 'paused' && !this.screenSession.isHostInputBlocked(bound.id)) {
        return bound
      }
      await this.screenSession.waitUntilNotPaused(bound.id, signal)
    }
  }

  /**
   * Await unpaused state and acquire a shared host `InputLease` guard for one agent input dispatch
   * on the screen session bound to `sessionId`. Retries waiting if a person takeover races with guard
   * acquisition.
   * @param sessionId - work Session identifier of the dispatching agent.
   * @param provider - dispatching provider name recorded on the shared input guard.
   * @param signal - optional cancellation signal.
   * @returns bound screen session and shared host guard, or `undefined` when no screen session is bound.
   */
  async acquireDispatchGuard(
    sessionId: SessionId,
    provider: string,
    signal?: AbortSignal,
  ): Promise<HostScreenDispatchGuard | undefined> {
    for (;;) {
      const bound = await this.waitUntilAllowedToDispatch(sessionId, signal)
      if (bound === undefined) return undefined
      try {
        const guard = this.screenSession.acquireHostInputGuard(bound.id, {
          provider,
          holderId: sessionId,
        })
        return { screenSession: bound, guard }
      } catch (error: unknown) {
        if (isInputLeasedError(error)) {
          await this.screenSession.waitUntilNotPaused(bound.id, signal)
          continue
        }
        throw error
      }
    }
  }

  /**
   * Read the most recent `releaseHeldInputs()` promise started for `screenSessionId`.
   * @param screenSessionId - screen session identifier.
   * @returns in-flight or settled release promise, or `undefined` when none has run.
   */
  lastReleaseFor(screenSessionId: ScreenSessionId): Promise<ReleasedHeldInputs> | undefined {
    return this.lastRelease.get(screenSessionId)
  }

  /**
   * Count currently active {@link Tier3SequenceGate} handles.
   * @param screenSessionId - optional session filter; omitted sums across all sessions.
   * @returns active gate count.
   */
  activeGateCount(screenSessionId?: ScreenSessionId): number {
    if (screenSessionId !== undefined) return this.activeGates.get(screenSessionId)?.size ?? 0
    let total = 0
    for (const gates of this.activeGates.values()) total += gates.size
    return total
  }

  /** Cancel all active gates and stop reacting to future events. Idempotent. */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    for (const [screenSessionId, gates] of [...this.activeGates.entries()]) {
      const release = this.invokeReleaseHeldInputs(screenSessionId)
      for (const gate of [...gates]) {
        gate.cancelled = true
        gate.releasePromise ??= release
        if (!gate.controller.signal.aborted) {
          gate.controller.abort(new Tier3SequenceInterruptedError(screenSessionId, gate.action, gate.completedSteps, 'disposed'))
        }
        gate.cleanupParent?.()
        gate.cleanupParent = undefined
      }
    }
    this.activeGates.clear()
    this.releasedInCurrentPause.clear()
  }

  private triggerPauseCancellation(screenSessionId: ScreenSessionId, cause: PauseCause | 'stopped'): void {
    const gates = this.activeGates.get(screenSessionId)
    const uncancelledGates = gates === undefined ? [] : [...gates].filter(gate => !gate.cancelled)
    const firstForThisPause = !this.releasedInCurrentPause.has(screenSessionId)
    if (!firstForThisPause && uncancelledGates.length === 0) return

    this.releasedInCurrentPause.add(screenSessionId)
    const releasePromise = this.invokeReleaseHeldInputs(screenSessionId)
    for (const gate of uncancelledGates) {
      gate.cancelled = true
      gate.releasePromise = releasePromise
      if (!gate.controller.signal.aborted) {
        gate.controller.abort(new Tier3SequenceInterruptedError(screenSessionId, gate.action, gate.completedSteps, cause))
      }
    }
    this.onTakeoverTriggered?.({
      screenSessionId,
      cause,
      cancelledGateCount: uncancelledGates.length,
      triggeredAt: Date.now(),
    })
  }

  private invokeReleaseHeldInputs(screenSessionId: ScreenSessionId): Promise<ReleasedHeldInputs> {
    const empty: ReleasedHeldInputs = { releasedButtons: [], releasedModifiers: [] }
    let promise: Promise<ReleasedHeldInputs>
    try {
      promise = this.hostScreen.releaseHeldInputs().catch((error: unknown) => {
        this.onReleaseError?.(error)
        return empty
      })
    } catch (error: unknown) {
      this.onReleaseError?.(error)
      promise = Promise.resolve(empty)
    }
    this.lastRelease.set(screenSessionId, promise)
    return promise
  }
}
