/**
 * Session close and idle retain flush lifecycle controller for `memory-pipeline`.
 * Subscribes to Session activity, turn completion, and disposal events, triggers asynchronous
 * deadline-bounded `flushSession` runs with per-Session deduplication, and surfaces failures
 * into `EngineDoctorReport.retainFlush` instead of blocking or failing turns.
 * @module @moonweaveai/orsus-experimental-memory-pipeline/src/session-flush-lifecycle
 */

import type { Context } from '@moonweaveai/cordis'
import {
  ResidentId,
  type EngineDoctorComponent,
  type EngineFlushSessionResult,
  type MemoryScope,
} from '@moonweaveai/orsus-experimental-memory'
import type {} from '@moonweaveai/orsus-session'
import type { QualifiedNamespace } from './types.ts'

/** Opaque timer handle returned by {@link RetainFlushTimerHost.setTimeout}. */
export type RetainFlushTimerHandle = ReturnType<typeof setTimeout>

/** Trigger reason that initiated a lifecycle retain flush. */
export type RetainFlushTrigger = 'idle' | 'session_close' | 'trailing' | 'retry' | 'resume'

/** Injectable timer and clock surface for deterministic fake-clock tests. */
export interface RetainFlushTimerHost {
  setTimeout(callback: () => void, delayMs: number): RetainFlushTimerHandle
  clearTimeout(handle: RetainFlushTimerHandle): void
  now(): number
}

/** Diagnostic record of the latest automatic retain flush failure for one target scope and Session. */
export interface RetainFlushFailureRecord {
  readonly sessionId: string
  readonly scope: MemoryScope
  readonly trigger: RetainFlushTrigger
  readonly code: string
  readonly detail: string
  readonly failedAt: string
}

/** Target Session scope scheduled for lifecycle retain flushing. */
export interface RetainFlushTarget {
  readonly resident: ResidentId
  readonly scope: MemoryScope
}

/** Dependencies for {@link SessionFlushLifecycleController}. */
export interface SessionFlushLifecycleOptions {
  /** Idle duration in milliseconds after `turn/end` before triggering an automatic flush (0 disables idle flush). */
  readonly idleFlushMs: number
  /** Maximum wait budget in milliseconds for one lifecycle flush before recording a timeout diagnostic. */
  readonly flushDeadlineMs: number
  /** Delay in milliseconds before repeating a flush the model could not serve; it doubles with each further failure. */
  readonly retryMs: number
  /** Time until the hourly model limit admits another request; zero when it does now. */
  readonly modelBlockedForMs?: (() => number) | undefined
  /** Bounded capacity for tracked sessions and health diagnostics (from `config.retain.session_hint_capacity`). */
  readonly maxTrackedSessions: number
  /** Execute one `flushSession` call for the resolved resident, session, and scope. */
  readonly executeFlush: (
    resident: ResidentId,
    sessionId: string,
    scope: MemoryScope,
  ) => Promise<EngineFlushSessionResult>
  /** Discover additional namespaces with observed conversational turns for a Session. */
  readonly listObservedNamespaces: (sessionId: string) => readonly QualifiedNamespace[]
  /** Most Sessions whose turns an earlier process left unprocessed that one start continues (0 continues none). */
  readonly resumeSessionLimit: number
  /** List those Sessions, the latest first, by the turns of their conversations; a storage that cannot returns none. */
  readonly listPendingSessions: (
    limit: number,
  ) => Promise<readonly { readonly namespace: QualifiedNamespace; readonly sessionId: string }[]>
  /** Map a pipeline namespace back into an Orsus {@link MemoryScope}. */
  readonly namespaceToScope: (namespace: QualifiedNamespace) => MemoryScope
  /** Log a quiet warning diagnostic when a background flush fails or times out. */
  readonly reportWarning: (message: string, details: Readonly<Record<string, unknown>>) => void
  /** Optional timer host override (defaults to `globalThis` timers with `unref()`). */
  readonly timerHost?: RetainFlushTimerHost | undefined
}

/** Longest delay that `setTimeout` accepts. */
const MAX_TIMER_DELAY_MS = 2 ** 31 - 1

const DEFAULT_TIMER_HOST: RetainFlushTimerHost = {
  setTimeout(callback, delayMs) {
    const handle = setTimeout(callback, delayMs)
    if (typeof handle === 'object' && 'unref' in handle && typeof handle.unref === 'function') {
      handle.unref()
    }
    return handle
  },
  clearTimeout(handle) {
    clearTimeout(handle)
  },
  now() {
    return Date.now()
  },
}

function makeTargetKey(scope: MemoryScope, sessionId: string): string {
  return JSON.stringify([scope.layer, scope.id, sessionId])
}

function makeScopeKey(scope: MemoryScope): string {
  return JSON.stringify([scope.layer, scope.id])
}

function residentForScope(scope: MemoryScope): ResidentId {
  return ResidentId(scope.id)
}

function describeError(error: unknown): { readonly code: string; readonly message: string } {
  if (error instanceof Error) {
    const maybeCode = 'code' in error && typeof error.code === 'string' ? error.code : 'RETAIN_FLUSH_FAILED'
    return { code: maybeCode, message: error.message }
  }
  return { code: 'RETAIN_FLUSH_FAILED', message: String(error) }
}

function setBounded<K, V>(map: Map<K, V>, key: K, value: V, capacity: number): void {
  map.delete(key)
  map.set(key, value)
  if (map.size > capacity) {
    const oldest = map.keys().next().value
    if (oldest !== undefined) map.delete(oldest)
  }
}

function addBounded<K>(set: Set<K>, value: K, capacity: number): void {
  set.delete(value)
  set.add(value)
  if (set.size > capacity) {
    const oldest = set.values().next().value
    if (oldest !== undefined) set.delete(oldest)
  }
}

/**
 * Coordinates automatic non-blocking `flushSession` triggers at Session idle and Session close,
 * deduplicates concurrent flushes per `(scope, sessionId)`, cancels timers on dispose, and tracks
 * health diagnostics for `EngineDoctorReport.retainFlush`.
 */
export class SessionFlushLifecycleController {
  private readonly timerHost: RetainFlushTimerHost
  private readonly idleTimers = new Map<string, RetainFlushTimerHandle>()
  private readonly activeDeadlineTimers = new Set<RetainFlushTimerHandle>()
  private readonly sessionTargets = new Map<string, Map<string, RetainFlushTarget>>()
  private readonly activeTurnSessions = new Set<string>()
  private readonly closedSessions = new Set<string>()
  private readonly inFlight = new Map<string, Promise<void>>()
  private readonly dirtyWhileInFlight = new Map<string, { readonly target: RetainFlushTarget; readonly sessionId: string }>()
  private readonly failures = new Map<string, RetainFlushFailureRecord>()
  private readonly retries = new Map<string, {
    readonly handle: RetainFlushTimerHandle
    readonly delayMs: number
    readonly run: () => void
  }>()
  private lastSuccessAt: string | undefined
  private accepting = true
  private stopListeners: readonly (() => void)[] = []
  private resumeTimer: RetainFlushTimerHandle | undefined
  private idleFlushMs: number

  constructor(private readonly options: SessionFlushLifecycleOptions) {
    this.timerHost = options.timerHost ?? DEFAULT_TIMER_HOST
    this.idleFlushMs = options.idleFlushMs
  }

  /**
   * Update the idle flush delay in milliseconds for future turns (`0` disables idle flushes).
   * @param ms - non-negative idle delay in milliseconds.
   */
  setIdleFlushMs(ms: number): void {
    this.idleFlushMs = Math.max(0, Math.round(ms))
  }

  /**
   * Subscribe to `session/event` and `session/disposed` on the Cordis context, and continue once, after the idle
   * delay, with the turns that an earlier process saved but did not process.
   * @param ctx - Cordis context owning the lifecycle subscriptions.
   */
  attach(ctx: Context): void {
    if (this.stopListeners.length > 0) return
    const stopEvent = ctx.on('session/event', (session, event) => {
      if (!this.accepting) return
      switch (event.type) {
        case 'turn/start':
          this.activeTurnSessions.add(session.id)
          this.cancelIdleTimer(session.id)
          break
        case 'user/message':
        case 'assistant/message':
          this.cancelIdleTimer(session.id)
          break
        case 'turn/end':
          this.activeTurnSessions.delete(session.id)
          this.scheduleIdleFlush(session.id)
          break
        default:
          break
      }
    })
    const stopDisposed = ctx.on('session/disposed', (session) => {
      if (!this.accepting) return
      this.activeTurnSessions.delete(session.id)
      this.cancelIdleTimer(session.id)
      addBounded(this.closedSessions, session.id, this.options.maxTrackedSessions)
      this.triggerFlushForSession(session.id, 'session_close', false)
    })
    this.stopListeners = [stopEvent, stopDisposed]
    if (this.idleFlushMs <= 0 || this.options.resumeSessionLimit <= 0) return
    this.resumeTimer = this.timerHost.setTimeout(() => { void this.resumePending() }, this.idleFlushMs)
  }

  /**
   * Associate a Session with an owning resident and scope so idle and close events can flush it.
   * @param sessionId - Session identifier receiving observations.
   * @param resident - Owning resident or scope principal identifier.
   * @param scope - Target memory scope for the Session's observations.
   * @param hasNewObservations - Whether new un-flushed observations were just committed for this target.
   */
  noteSessionTarget(
    sessionId: string,
    resident: ResidentId,
    scope: MemoryScope,
    hasNewObservations = false,
  ): void {
    if (!this.accepting || sessionId.trim().length === 0) return
    let targets = this.sessionTargets.get(sessionId)
    if (targets === undefined) {
      targets = new Map<string, RetainFlushTarget>()
      setBounded(this.sessionTargets, sessionId, targets, this.options.maxTrackedSessions)
    }
    const target: RetainFlushTarget = { resident, scope }
    targets.set(makeScopeKey(scope), target)

    if (!hasNewObservations) return
    const targetKey = makeTargetKey(scope, sessionId)
    if (this.inFlight.has(targetKey)) {
      this.dirtyWhileInFlight.set(targetKey, { target, sessionId })
      return
    }
    if (this.closedSessions.has(sessionId)) {
      this.launchTargetFlush(targetKey, target, sessionId, 'session_close')
      return
    }
    if (!this.activeTurnSessions.has(sessionId)) {
      this.scheduleIdleFlush(sessionId)
    }
  }

  /**
   * Record that an explicit `flushSession` call completed cleanly, clearing any stale health failure for that Session.
   * @param scope - Flushed memory scope.
   * @param sessionId - Flushed Session identifier.
   * @param result - Flush result to inspect for deferred derivation failures.
   */
  recordManualFlushOutcome(scope: MemoryScope, sessionId: string, result: EngineFlushSessionResult): void {
    const targetKey = makeTargetKey(scope, sessionId)
    if (this.waitsForModelLimit(result.derivationFailure?.code)) return
    if (result.derivationFailure !== undefined) {
      this.recordFailure(targetKey, {
        sessionId,
        scope,
        trigger: 'session_close',
        code: result.derivationFailure.code,
        detail: `Retain flush for session ${sessionId} deferred derivation (${result.derivationFailure.code}).`,
        failedAt: new Date(this.timerHost.now()).toISOString(),
      })
      return
    }
    this.failures.delete(targetKey)
    this.clearRetry(targetKey)
    this.lastSuccessAt = new Date(this.timerHost.now()).toISOString()
  }

  /**
   * Build the quiet Memory health component reported in `EngineDoctorReport.retainFlush`.
   * @returns Ready or degraded health status summarizing recent automatic retain flushes.
   */
  getHealthComponent(): EngineDoctorComponent {
    if (this.failures.size === 0) {
      return {
        ready: true,
        degraded: false,
        detail: this.lastSuccessAt === undefined
          ? 'Automatic retain flush ready.'
          : `Automatic retain flush healthy (last flush at ${this.lastSuccessAt}).`,
      }
    }
    let latest: RetainFlushFailureRecord | undefined
    for (const entry of this.failures.values()) latest = entry
    const baseDetail = latest === undefined ? 'Automatic retain flush failed.' : latest.detail
    const detail = this.failures.size > 1
      ? `${baseDetail} (${String(this.failures.size)} sessions degraded)`
      : baseDetail
    return {
      ready: false,
      degraded: true,
      detail,
    }
  }

  /**
   * Return the ISO timestamp of the latest successful automatic retain flush, if any.
   * @returns ISO-8601 timestamp or `undefined` before the first completed flush.
   */
  getLastSuccessAt(): string | undefined {
    return this.lastSuccessAt
  }

  /**
   * Return the active failure diagnostics snapshot for inspection and tests.
   * @returns Immutable list of currently degraded Session flush records.
   */
  getActiveFailures(): readonly RetainFlushFailureRecord[] {
    return [...this.failures.values()]
  }

  /**
   * Await every currently in-flight lifecycle flush up to the configured deadline (primarily for tests and teardown).
   * @returns Resolves once in-flight flushes settle or the deadline expires.
   */
  async waitForIdle(): Promise<void> {
    while (this.inFlight.size > 0) {
      await Promise.allSettled([...this.inFlight.values()])
    }
  }

  /**
   * Stop accepting new lifecycle triggers, clear all pending timers, and await active flushes bounded by `flushDeadlineMs`.
   */
  async dispose(): Promise<void> {
    this.accepting = false
    for (const stop of this.stopListeners) stop()
    this.stopListeners = []

    for (const handle of this.idleTimers.values()) {
      this.timerHost.clearTimeout(handle)
    }
    this.idleTimers.clear()
    if (this.resumeTimer !== undefined) this.timerHost.clearTimeout(this.resumeTimer)
    for (const { handle } of this.retries.values()) this.timerHost.clearTimeout(handle)
    this.retries.clear()
    this.dirtyWhileInFlight.clear()
    this.activeTurnSessions.clear()

    if (this.inFlight.size > 0) {
      const pending = Promise.allSettled([...this.inFlight.values()])
      await this.raceWithDeadline(pending)
    }

    for (const handle of this.activeDeadlineTimers) {
      this.timerHost.clearTimeout(handle)
    }
    this.activeDeadlineTimers.clear()
  }

  private cancelIdleTimer(sessionId: string): void {
    const existing = this.idleTimers.get(sessionId)
    if (existing !== undefined) {
      this.timerHost.clearTimeout(existing)
      this.idleTimers.delete(sessionId)
    }
  }

  private scheduleIdleFlush(sessionId: string): void {
    if (!this.accepting || this.idleFlushMs <= 0) return
    this.cancelIdleTimer(sessionId)
    const handle = this.timerHost.setTimeout(() => {
      this.idleTimers.delete(sessionId)
      if (!this.accepting || this.activeTurnSessions.has(sessionId)) return
      this.triggerFlushForSession(sessionId, 'idle', false)
    }, this.idleFlushMs)
    this.idleTimers.set(sessionId, handle)
  }

  /** One Session at a time, so that a long backlog does not become many model requests at once. */
  private async resumePending(): Promise<void> {
    let pending: Awaited<ReturnType<SessionFlushLifecycleOptions['listPendingSessions']>>
    try {
      pending = await this.options.listPendingSessions(this.options.resumeSessionLimit)
    } catch (error) {
      this.options.reportWarning('The unprocessed turns of earlier sessions could not be listed.', describeError(error))
      return
    }
    for (const { namespace, sessionId } of pending) {
      const scope = this.options.namespaceToScope(namespace)
      const targetKey = makeTargetKey(scope, sessionId)
      if (!this.accepting) return
      // An active turn, a waiting idle flush, or a running flush derives the same interval.
      if (this.activeTurnSessions.has(sessionId) || this.idleTimers.has(sessionId) || this.inFlight.has(targetKey)) continue
      this.launchTargetFlush(targetKey, { resident: residentForScope(scope), scope }, sessionId, 'resume')
      await this.inFlight.get(targetKey)
      // A waiting retry means no model answered, so the other Sessions would fail the same way.
      if (this.retries.has(targetKey) || this.failures.get(targetKey)?.code === 'MODEL_UNAVAILABLE') return
    }
  }

  private resolveTargetsForSession(sessionId: string): readonly RetainFlushTarget[] {
    const merged = new Map<string, RetainFlushTarget>()
    const known = this.sessionTargets.get(sessionId)
    if (known !== undefined) {
      for (const [key, target] of known) merged.set(key, target)
    }
    for (const namespace of this.options.listObservedNamespaces(sessionId)) {
      const scope = this.options.namespaceToScope(namespace)
      const scopeKey = makeScopeKey(scope)
      if (!merged.has(scopeKey)) {
        merged.set(scopeKey, { resident: residentForScope(scope), scope })
      }
    }
    return [...merged.values()]
  }

  private triggerFlushForSession(
    sessionId: string,
    trigger: RetainFlushTrigger,
    markDirtyIfInFlight: boolean,
  ): void {
    const targets = this.resolveTargetsForSession(sessionId)
    for (const target of targets) {
      const targetKey = makeTargetKey(target.scope, sessionId)
      if (this.inFlight.has(targetKey)) {
        if (markDirtyIfInFlight) {
          this.dirtyWhileInFlight.set(targetKey, { target, sessionId })
        }
        continue
      }
      this.launchTargetFlush(targetKey, target, sessionId, trigger)
    }
  }

  private launchTargetFlush(
    targetKey: string,
    target: RetainFlushTarget,
    sessionId: string,
    trigger: RetainFlushTrigger,
  ): void {
    const run = this.executeWithDeadline(targetKey, target, sessionId, trigger).finally(() => {
      if (this.inFlight.get(targetKey) === run) {
        this.inFlight.delete(targetKey)
      }
      const trailing = this.dirtyWhileInFlight.get(targetKey)
      if (trailing !== undefined) {
        this.dirtyWhileInFlight.delete(targetKey)
        if (this.accepting) {
          this.launchTargetFlush(targetKey, trailing.target, trailing.sessionId, 'trailing')
          return
        }
      }
      if (this.closedSessions.has(sessionId) && !this.hasInFlightForSession(sessionId)) {
        this.sessionTargets.delete(sessionId)
      }
    })
    this.inFlight.set(targetKey, run)
  }

  private hasInFlightForSession(sessionId: string): boolean {
    const targets = this.sessionTargets.get(sessionId)
    if (targets === undefined) return false
    for (const target of targets.values()) {
      if (this.inFlight.has(makeTargetKey(target.scope, sessionId))) return true
    }
    return false
  }

  private async executeWithDeadline(
    targetKey: string,
    target: RetainFlushTarget,
    sessionId: string,
    trigger: RetainFlushTrigger,
  ): Promise<void> {
    let deadlineHandle: RetainFlushTimerHandle | undefined
    const timeoutPromise = new Promise<'timeout'>((resolve) => {
      deadlineHandle = this.timerHost.setTimeout(() => {
        resolve('timeout')
      }, this.options.flushDeadlineMs)
      this.activeDeadlineTimers.add(deadlineHandle)
    })

    const flushPromise = Promise.resolve().then(() =>
      this.options.executeFlush(target.resident, sessionId, target.scope),
    )
    // Always attach a rejection absorber so a late rejection after deadline never escapes unhandled.
    void flushPromise.catch(() => undefined)

    try {
      const outcome = await Promise.race([
        flushPromise.then(
          result => ({ kind: 'result' as const, result }),
          (error: unknown) => ({ kind: 'error' as const, error }),
        ),
        timeoutPromise.then(() => ({ kind: 'timeout' as const })),
      ])

      if (outcome.kind === 'timeout') {
        const detail = `Background retain flush (${trigger}) for session ${sessionId} timed out after ${String(this.options.flushDeadlineMs)}ms.`
        this.recordFailure(targetKey, {
          sessionId,
          scope: target.scope,
          trigger,
          code: 'FLUSH_DEADLINE_EXCEEDED',
          detail,
          failedAt: new Date(this.timerHost.now()).toISOString(),
        })
        this.options.reportWarning(detail, {
          sessionId,
          scope: target.scope,
          trigger,
          deadlineMs: this.options.flushDeadlineMs,
        })
        // The flush keeps running past its wait budget; its result replaces the timeout record.
        void flushPromise.then((result) => { this.settleFlush(targetKey, target, sessionId, trigger, result) }, () => undefined)
        return
      }

      if (outcome.kind === 'error') {
        const { code, message } = describeError(outcome.error)
        const detail = `Background retain flush (${trigger}) for session ${sessionId} failed (${code}): ${message}`
        this.reportFlushFailure(targetKey, sessionId, target.scope, trigger, code, detail)
        return
      }

      this.settleFlush(targetKey, target, sessionId, trigger, outcome.result)
    } finally {
      if (deadlineHandle !== undefined) {
        this.timerHost.clearTimeout(deadlineHandle)
        this.activeDeadlineTimers.delete(deadlineHandle)
      }
    }
  }

  private settleFlush(
    targetKey: string, target: RetainFlushTarget, sessionId: string, trigger: RetainFlushTrigger, result: EngineFlushSessionResult,
  ): void {
    const code = result.derivationFailure?.code
    if (code === undefined) {
      this.failures.delete(targetKey)
      this.clearRetry(targetKey)
      this.lastSuccessAt = new Date(this.timerHost.now()).toISOString()
      return
    }
    // A used-up hourly limit is no fault: the turns wait, and the Memory health report stays as it was.
    if (this.waitsForModelLimit(code)) {
      this.scheduleRetry(targetKey, target, sessionId)
      return
    }
    const detail = `Background retain flush (${trigger}) for session ${sessionId} deferred derivation (${code}).`
    this.reportFlushFailure(targetKey, sessionId, target.scope, trigger, code, detail)
    if (code === 'MODEL_UNAVAILABLE') this.scheduleRetry(targetKey, target, sessionId)
  }

  private waitsForModelLimit(code: string | undefined): boolean {
    return code === 'MODEL_UNAVAILABLE' && (this.options.modelBlockedForMs?.() ?? 0) > 0
  }

  private clearRetry(targetKey: string): void {
    const retry = this.retries.get(targetKey)
    if (retry === undefined) return
    this.timerHost.clearTimeout(retry.handle)
    this.retries.delete(targetKey)
  }

  private scheduleRetry(targetKey: string, target: RetainFlushTarget, sessionId: string): void {
    if (!this.accepting) return
    const previousMs = this.retries.get(targetKey)?.delayMs
    this.clearRetry(targetKey)
    const blockedMs = this.options.modelBlockedForMs?.() ?? 0
    const delayMs = Math.min(previousMs === undefined ? this.options.retryMs : previousMs * 2, MAX_TIMER_DELAY_MS)
    const run = (): void => {
      // An active turn or a running flush derives the same interval when it ends.
      if (!this.accepting || this.activeTurnSessions.has(sessionId) || this.inFlight.has(targetKey)) return
      this.launchTargetFlush(targetKey, target, sessionId, 'retry')
    }
    // While the hourly limit is used up, the retry waits for exactly that and no longer.
    const handle = this.timerHost.setTimeout(run, blockedMs > 0 ? Math.min(blockedMs, MAX_TIMER_DELAY_MS) : delayMs)
    setBounded(this.retries, targetKey, { handle, delayMs, run }, this.options.maxTrackedSessions)
  }

  /** Start every waiting retry now, for example after the person raised the hourly limit. */
  retryNow(): void {
    for (const [targetKey, retry] of [...this.retries]) {
      this.clearRetry(targetKey)
      retry.run()
    }
  }

  private reportFlushFailure(
    targetKey: string, sessionId: string, scope: MemoryScope, trigger: RetainFlushTrigger, code: string, detail: string,
  ): void {
    this.recordFailure(targetKey, {
      sessionId,
      scope,
      trigger,
      code,
      detail,
      failedAt: new Date(this.timerHost.now()).toISOString(),
    })
    this.options.reportWarning(detail, { sessionId, scope, trigger, code })
  }

  private recordFailure(targetKey: string, record: RetainFlushFailureRecord): void {
    setBounded(this.failures, targetKey, record, this.options.maxTrackedSessions)
  }

  private async raceWithDeadline(promise: Promise<unknown>): Promise<void> {
    let handle: RetainFlushTimerHandle | undefined
    const timer = new Promise<void>((resolve) => {
      handle = this.timerHost.setTimeout(resolve, this.options.flushDeadlineMs)
      this.activeDeadlineTimers.add(handle)
    })
    try {
      await Promise.race([promise, timer])
    } finally {
      if (handle !== undefined) {
        this.timerHost.clearTimeout(handle)
        this.activeDeadlineTimers.delete(handle)
      }
    }
  }
}
