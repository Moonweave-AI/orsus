/**
 * Host-side takeover state: which Sessions have a human in control of their environment, the logged start and return
 * records, and the gate that holds the Agent's tool calls until control returns.
 * @module @moonweaveai/orsus-experimental-client-ui-environment-view/takeover
 */

import { Service, type Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import { brandString } from '@moonweaveai/orsus-brand'
import type {
  ComputerInputLease,
  EnvironmentExclusiveInputLease,
  EnvironmentId,
  EnvironmentInputLeaseToken,
  InputLeaseTarget,
} from '@moonweaveai/orsus-experimental-environment'
import type { SessionId } from '@moonweaveai/orsus-session'
import { randomUUID } from '@moonweaveai/orsus-util-crypto'
import type { Clock, TimerHandle } from '@moonweaveai/orsus-util-time'
import { assertNever } from '@moonweaveai/orsus-util-values'
import type { Config } from './config.ts'
import { EnvironmentViewError } from './errors.ts'
import type {
  ComputerTakeoverData,
  ComputerTakeoverReason,
  ComputerTakeoverReturnedData,
  ComputerTakeoverReturnReason,
  ComputerTakeoverStartedData,
  ComputerTakeoverTarget,
} from './session-events.ts'
import { registerTakeoverSummaryContext } from './summary-context.ts'
import type { TakeoverId, TakeoverView, ViewId, ViewSurface } from './types.ts'
import './session-events.ts'
import type {} from '@moonweaveai/orsus-experimental-environment'
import type {} from '@moonweaveai/orsus-tools'
import type {} from '@moonweaveai/orsus-experimental-human-inbox'
import type {} from '@moonweaveai/orsus-system-prompt'
import type {} from '@moonweaveai/orsus-session-projection'

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Human takeover of Agent environments: start, return, pause gate, and summary seam. */
    environmentTakeover: EnvironmentTakeover
  }
}

/** Optional target and acquisition-reason overrides for {@link EnvironmentTakeover.start}. */
export interface StartTakeoverOptions {
  /** Computer target class; when omitted, resolves to `'host'` for same-world bindings and `'environment'` otherwise. */
  readonly target?: ComputerTakeoverTarget | undefined
  /** Why the human took control; when omitted, resolves to `'manual'`. */
  readonly reason?: ComputerTakeoverReason | undefined
  /** Agent browser tab identifier when `target === 'tab'`. */
  readonly tabId?: string | undefined
}

/** One takeover as Host code sees it. */
export interface TakeoverRecord {
  /** Identity of the takeover. */
  readonly id: TakeoverId
  /** Session whose environment the human controls. */
  readonly sessionId: SessionId
  /** Computer target class (`'host'`, `'environment'`, or `'tab'`). */
  readonly target: ComputerTakeoverTarget
  /** Why the human took control (`'mouse'`, `'keyboard'`, `'manual'`, or `'signin'`). */
  readonly reason: ComputerTakeoverReason
  /** Environment bound to the Session when the takeover started (or synthetic tab id when unbound). */
  readonly environmentId: EnvironmentId
  /** Agent browser tab identifier when `target === 'tab'`. */
  readonly tabId?: string | undefined
  /** Surface the human took over. */
  readonly surface: ViewSurface
  /** Epoch milliseconds when the takeover started. */
  readonly startedAt: number
}

/**
 * Produces the text of a takeover summary when control returns; a browser summarizer reports visited URLs,
 * cookie names by domain, and touched files.
 * @param takeover - the takeover that is returning.
 * @param signal - aborts when the summary timeout elapses. Failed or timed-out observations are reported as unknown.
 * @returns the summary text, or `undefined` when it has nothing to report.
 */
export type TakeoverSummarizer = (takeover: TakeoverRecord, signal: AbortSignal) => string | undefined | Promise<string | undefined>

declare module '@moonweaveai/cordis' {
  interface Events {
    /**
     * Human input was revoked while a takeover return is pending.
     * @mode emit
     * @param sessionId - Session whose takeover is returning.
     */
    'environment/takeover-input-revoked'(sessionId: SessionId): void
    /**
     * A takeover's attached viewer can begin submitting input.
     * @mode emit
     * @param sessionId - Session whose viewer can now submit input.
     */
    'environment/takeover-input-ready'(sessionId: SessionId): void
    /**
     * Standalone Agent pause state toggled for a Session.
     * @mode emit
     * @param sessionId - Session whose pause state changed.
     * @param paused - `true` when paused, `false` when resumed.
     */
    'environment/pause'(sessionId: SessionId, paused: boolean): void
  }
}

interface ActiveTakeover {
  readonly record: TakeoverRecord
  readonly agent: Agent
  readonly timer: TimerHandle
  readonly drainAbort: AbortController
  readonly leaseTarget: InputLeaseTarget | undefined
  inputLease: Promise<ComputerInputLease | EnvironmentExclusiveInputLease | undefined>
  inputLeaseToken: EnvironmentInputLeaseToken | undefined
  viewId: ViewId | undefined
  ready: boolean
  preparation: Promise<void> | undefined
  input: Promise<void> | undefined
  revoked: boolean
  returnData: ComputerTakeoverReturnedData | undefined
  shutdownFailure: EnvironmentViewError | undefined
  readonly done: PromiseWithResolvers<void>
  returning: Promise<TakeoverRecord> | undefined
}

/**
 * Project a record to what the Client may see.
 * @param record - the takeover.
 * @returns its id, surface, and start time.
 */
export function takeoverView(record: TakeoverRecord): TakeoverView {
  return {
    id: record.id, surface: record.surface, startedAt: record.startedAt,
    ...(isPageSignIn(record) ? { signin: true as const } : {}),
  }
}

/** A sign-in the person completes through the view, unlike a Desktop tab handoff that reparents the native tab. */
function isPageSignIn(record: TakeoverRecord): boolean {
  return record.reason === 'signin' && record.target !== 'tab'
}

/** The cancellation as an Error that keeps the abort reason as its cause. */
function abortReason(signal: AbortSignal): Error {
  return new Error('The wait was cancelled.', { cause: signal.reason })
}

/** Reject when the signal aborts; the awaited promise keeps running for its other waiters. */
function untilAborted(signal: AbortSignal): Promise<never> {
  return new Promise<never>((_, reject) => {
    if (signal.aborted) reject(abortReason(signal))
    else signal.addEventListener('abort', () => { reject(abortReason(signal)) }, { once: true })
  })
}

/** Explicit default resolution for {@link EnvironmentTakeover.start}. */
function resolveStartTakeover(
  isolation: 'same-world' | 'container' | 'vm' | 'remote',
  options: StartTakeoverOptions | undefined,
): { readonly target: ComputerTakeoverTarget; readonly reason: ComputerTakeoverReason } {
  return {
    target: options?.target ?? (isolation === 'same-world' ? 'host' : 'environment'),
    reason: options?.reason ?? 'manual',
  }
}

function startedAuditSummary(target: ComputerTakeoverTarget): string {
  switch (target) {
    case 'environment':
      return 'Human took control of the environment.'
    case 'host':
      return 'Human took control of this computer.'
    case 'tab':
      return 'Human took control of the browser tab.'
    /* v8 ignore next 2 -- closed ComputerTakeoverTarget union. */
    default:
      return assertNever(target, 'ComputerTakeoverTarget')
  }
}

/**
 * Tracks takeovers per Session. A takeover starts on a Session bound to an isolated environment (or an opted-in
 * same-world Host browser), pauses the Agent's new tool calls, and ends by an explicit return, by the configured
 * maximum duration, or when the binding or the Agent goes away. Each start and return is a logged `computer/takeover`
 * Session event.
 */
export class EnvironmentTakeover extends Service {
  static inject = ['environments', 'environmentBindings', 'systemPrompt', 'sessionProjections']

  private readonly starting = new Set<SessionId>()
  private readonly active = new Map<SessionId, ActiveTakeover>()
  private readonly handoffs = new Map<SessionId, PromiseWithResolvers<void>>()
  private readonly paused = new Map<SessionId, PromiseWithResolvers<void>>()
  private readonly summarizers = new Set<TakeoverSummarizer>()
  private readonly startListeners = new Set<(takeover: TakeoverRecord, signal: AbortSignal) => void | Promise<void>>()
  private auditTail = Promise.resolve()
  private disposing = false

  /**
   * @param ctx - Host context carrying the environment bindings and the tool pipeline.
   * @param config - validated takeover settings.
   * @param clock - clock owning the maximum-duration and summary timers.
   * @param releaseDesktopInput - sends any outstanding button release after admitted input settles. A failed write
   *   keeps the takeover paused. Omit when no desktop relay can submit input.
   * @param revokeAccess - ends temporary permissions synchronously before pending input or logging can delay return.
   */
  constructor(
    ctx: Context, private readonly config: Config, private readonly clock: Clock,
    private readonly releaseDesktopInput?: (takeover: TakeoverRecord) => Promise<void>,
    private readonly revokeAccess?: (takeover: TakeoverRecord) => void,
  ) {
    super(ctx, 'environmentTakeover')
    registerTakeoverSummaryContext(ctx)
    ctx.effect(() => [
      ctx.on('tools/execute', async (exec, next) => {
        const sessionId = exec.agent?.id
        if (sessionId !== undefined && !this.config.exemptTools.includes(exec.name)) await this.waitForReturn(sessionId, exec.signal)
        return await next()
      }),
      ctx.on('environment/changed', (sessionId) => { this.returnQuietly(sessionId, 'released') }),
      ctx.on('agent/disposed', ({ agent }) => {
        this.setPaused(agent.id, false)
        this.returnQuietly(agent.id, 'released')
      }),
      async () => {
        this.disposing = true
        for (const sessionId of [...this.paused.keys()]) this.setPaused(sessionId, false)
        await Promise.all([...this.active.keys()].map(id => this.returnControl(id, 'released').catch((error: unknown) => {
          const entry = this.active.get(id)
          const releaseFailed = error instanceof EnvironmentViewError && error.code === 'VIEW_INPUT_RELEASE_FAILED'
          if (entry !== undefined) {
            entry.shutdownFailure = releaseFailed ? new EnvironmentViewError(error.message, error.code)
              : new EnvironmentViewError('The takeover return could not be saved.', 'VIEW_LOG_FAILED')
            entry.done.resolve()
          }
          ctx.logger.warn(releaseFailed ? error.message : 'A takeover could not be recorded as returned while the plugin stopped.')
        })))
        await this.auditTail
      },
    ], 'environment-view.takeover')
  }

  /**
   * Read the takeover of one Session.
   * @param sessionId - Session to look up.
   * @returns the takeover in progress, or `undefined` when the Agent has control.
   */
  current(sessionId: SessionId): TakeoverRecord | undefined {
    return this.active.get(sessionId)?.record
  }

  /**
   * Read the takeover state for a view.
   * @param sessionId - Session being viewed.
   * @returns the active takeover, including whether an attached viewer may claim it.
   */
  view(sessionId: SessionId): TakeoverView | null {
    const entry = this.active.get(sessionId)
    if (entry === undefined) return null
    return {
      ...takeoverView(entry.record),
      ...(entry.viewId === undefined && (entry.record.reason !== 'signin' || isPageSignIn(entry.record)) && !entry.revoked
        ? { claimable: true }
        : {}),
    }
  }

  /**
   * List every takeover in progress, so a scheduler can treat the owner of a taken-over environment as busy.
   * @returns the records, oldest first.
   */
  list(): readonly TakeoverRecord[] {
    return [...this.active.values()].map(entry => entry.record)
  }

  /**
   * Add a summary producer that runs when control returns; the texts of all producers are joined in registration order.
   * @param summarizer - the producer.
   * @returns a disposer that removes the producer.
   */
  registerSummarizer(summarizer: TakeoverSummarizer): () => void {
    this.summarizers.add(summarizer)
    return () => { this.summarizers.delete(summarizer) }
  }

  /**
   * Add a listener that collects a baseline after the start is logged. Human input waits for all listeners to settle
   * or for the configured summary timeout. Listeners receive a signal that aborts on timeout.
   * @param listener - receives the new takeover.
   * @returns a disposer that removes the listener.
   */
  onStart(listener: (takeover: TakeoverRecord, signal: AbortSignal) => void | Promise<void>): () => void {
    this.startListeners.add(listener)
    return () => { this.startListeners.delete(listener) }
  }

  /**
   * Give the environment of an Agent to a human. The Agent's later tool calls wait until control returns.
   * @param agent - the Agent whose Session is bound to the environment.
   * @param surface - what the human takes over.
   * @param viewId - attached stream allowed to submit human input, including when claiming an approved takeover.
   * @param options - optional target and acquisition-reason overrides; defaults to `'environment'` (or `'host'` in
   *   same-world mode) and `'manual'`.
   * @returns the started or claimed takeover.
   * @throws EnvironmentViewError `VIEW_NOT_BOUND` or `VIEW_UNSUPPORTED` when the Agent has no isolated environment,
   *   `VIEW_SURFACE_UNAVAILABLE` without a display, `VIEW_TAKEOVER_ACTIVE` if another viewer owns input,
   *   `VIEW_CLOSED` while the plugin stops, or `VIEW_LOG_FAILED` if the start could not be logged.
   */
  start(agent: Agent, surface: ViewSurface, viewId?: ViewId, options?: StartTakeoverOptions): TakeoverRecord {
    if (this.disposing) throw new EnvironmentViewError('The takeover service is stopping.', 'VIEW_CLOSED')
    const binding = this.ctx.environmentBindings.current(agent)
    const isTabTarget = options?.target === 'tab'
    if (!isTabTarget) {
      if (binding === undefined) throw new EnvironmentViewError('The Session is not bound to an environment.', 'VIEW_NOT_BOUND')
      const hostBrowserOk = binding.data.isolation === 'same-world' && surface === 'browser' && this.config.allowHostBrowser
      if (binding.data.isolation === 'same-world' && !hostBrowserOk) {
        throw new EnvironmentViewError('The Session runs in the Host world; only an isolated environment can be taken over.', 'VIEW_UNSUPPORTED')
      }
      if (!hostBrowserOk && binding.data.display !== 'available') {
        throw new EnvironmentViewError('The environment image has no virtual display.', 'VIEW_SURFACE_UNAVAILABLE')
      }
    }
    const environmentId = binding?.data.environmentId
      ?? brandString<EnvironmentId>(`tab:${options?.tabId ?? agent.id}`)
    const leaseTarget: InputLeaseTarget | undefined = options?.target === 'tab' && options.tabId !== undefined
      ? { kind: 'tab', tabId: options.tabId }
      : undefined
    const active = this.active.get(agent.id)
    if (active !== undefined && active.agent === agent && active.record.environmentId === environmentId
      && (active.record.reason !== 'signin' || isPageSignIn(active.record)) && active.record.tabId === options?.tabId
      && active.record.surface === surface && !active.revoked && active.viewId === undefined && viewId !== undefined) {
      active.viewId = viewId
      if (active.ready) this.notifyInput(agent.id, 'environment/takeover-input-ready')
      return active.record
    }
    if (active !== undefined || this.starting.has(agent.id)) throw new EnvironmentViewError('A takeover is already in progress for this Session.', 'VIEW_TAKEOVER_ACTIVE')
    if (leaseTarget !== undefined && typeof this.ctx.environments.isTargetInputBlocked === 'function') {
      if (this.ctx.environments.isTargetInputBlocked(leaseTarget)) {
        throw new EnvironmentViewError('A takeover is already in progress for this browser tab.', 'VIEW_TAKEOVER_ACTIVE')
      }
    } else if (!isTabTarget && this.ctx.environments.isInputBlocked(environmentId)) {
      throw new EnvironmentViewError('A takeover is already in progress for this environment.', 'VIEW_TAKEOVER_ACTIVE')
    }
    const resolved = resolveStartTakeover(binding?.data.isolation ?? 'same-world', options)
    const record: TakeoverRecord = {
      id: brandString<TakeoverId>(randomUUID()),
      sessionId: agent.id,
      target: resolved.target,
      reason: resolved.reason,
      environmentId,
      ...(options?.tabId === undefined ? {} : { tabId: options.tabId }),
      surface,
      startedAt: this.clock.now().getTime(),
    }
    const data: ComputerTakeoverStartedData = {
      phase: 'started',
      takeoverId: record.id,
      target: record.target,
      reason: record.reason,
      startedAt: record.startedAt,
      surface,
      ...(record.target === 'environment' ? { environmentId: record.environmentId } : {}),
    }
    this.starting.add(agent.id)
    try {
      this.append(agent, data)
    } finally {
      this.starting.delete(agent.id)
    }
    const needsDrain = leaseTarget !== undefined
      ? (typeof this.ctx.environments.activeTargetInputCount === 'function'
        && this.ctx.environments.activeTargetInputCount(leaseTarget) > 0)
      : (!isTabTarget && this.ctx.environments.activeInputCount(record.environmentId) > 0)
    const drainAbort = new AbortController()
    const timer = this.clock.setTimeout(() => { this.returnQuietly(agent.id, 'timeout') }, this.config.maxTakeoverMinutes * 60_000)
    const entry: ActiveTakeover = {
      record, agent, timer, drainAbort, leaseTarget,
      inputLease: Promise.resolve(undefined),
      inputLeaseToken: undefined,
      viewId, done: Promise.withResolvers<void>(), returning: undefined,
      ready: !needsDrain && this.startListeners.size === 0, preparation: undefined,
      input: undefined, revoked: false, returnData: undefined, shutdownFailure: undefined,
    }
    if (leaseTarget !== undefined && typeof this.ctx.environments.beginTargetExclusiveInput === 'function') {
      entry.inputLease = this.ctx.environments.beginTargetExclusiveInput(leaseTarget, record.id, {
        drainTimeoutMs: this.config.inputDrainTimeoutMs,
        reason: record.reason,
        signal: drainAbort.signal,
      }).then((lease) => {
        entry.inputLeaseToken = lease.token
        return lease
      })
    } else if (!isTabTarget) {
      entry.inputLease = this.ctx.environments.beginExclusiveInput(record.environmentId, record.id, {
        drainTimeoutMs: this.config.inputDrainTimeoutMs,
        reason: record.reason,
        signal: drainAbort.signal,
      }).then((lease) => {
        entry.inputLeaseToken = lease.token
        return lease
      })
    }
    this.active.set(agent.id, entry)
    void this.enqueueAudit(record, data)
    if (!entry.ready) entry.preparation = this.prepare(entry, needsDrain)
    this.publish(record, data)
    return record
  }

  /**
   * Hand control back to the Agent: run the summarizers, log the return, and release the paused tool calls.
   * Concurrent calls share the first return. If the Session append fails, human input stays revoked and
   * Agent calls stay paused. A later call retries the same return record.
   * @param sessionId - Session whose takeover ends.
   * @param returnReason - why control returns.
   * @returns the ended takeover.
   * @throws EnvironmentViewError `VIEW_NO_TAKEOVER` when no takeover is in progress, or `VIEW_LOG_FAILED` on a failed append.
   * @remarks A desktop release failure rejects with `VIEW_INPUT_RELEASE_FAILED` before summarization or logging.
   * Human input stays revoked and Agent calls stay paused until the release is sent.
   */
  returnControl(sessionId: SessionId, returnReason: ComputerTakeoverReturnReason): Promise<TakeoverRecord> {
    const entry = this.active.get(sessionId)
    if (entry === undefined) return Promise.reject(new EnvironmentViewError('No takeover is in progress for this Session.', 'VIEW_NO_TAKEOVER'))
    if (entry.returning !== undefined) return entry.returning
    const newlyRevoked = !entry.revoked
    entry.revoked = true
    this.clock.clearTimeout(entry.timer)
    const returning = Promise.withResolvers<TakeoverRecord>()
    entry.returning = returning.promise
    if (newlyRevoked) {
      this.revokeAccess?.(entry.record)
      this.notifyInput(sessionId, 'environment/takeover-input-revoked')
    }
    void this.finish(entry, returnReason).then(
      (record) => { entry.returning = undefined; returning.resolve(record) },
      (error: unknown) => { entry.returning = undefined; returning.reject(error) },
    )
    return returning.promise
  }

  /**
   * Read this viewer's authority to apply human input.
   * @param sessionId - Session whose environment is viewed.
   * @param viewId - attached stream requesting input.
   * @returns the takeover id while this stream owns input.
   */
  inputAuthority(sessionId: SessionId, viewId: ViewId): TakeoverId | undefined {
    const entry = this.active.get(sessionId)
    if (entry?.viewId !== viewId || !entry.ready || entry.revoked) return undefined
    return entry.record.id
  }

  /**
   * Let another view claim a takeover whose view ended, for example after a lost connection. The Agent keeps waiting.
   * @param sessionId - Session whose takeover it is.
   * @param viewId - the view that ended; ignored when it did not hold the input.
   */
  releaseView(sessionId: SessionId, viewId: ViewId): void {
    const entry = this.active.get(sessionId)
    if (entry?.viewId !== viewId || entry.revoked) return
    entry.viewId = undefined
    this.notifyInput(sessionId, 'environment/takeover-input-revoked')
  }

  /**
   * Dispatch one input operation after rechecking ownership. Return waits for the operation to settle.
   * @param sessionId - Session whose environment receives input.
   * @param viewId - attached stream submitting input.
   * @param apply - dispatches the input.
   * @returns false when input was refused, or true when it was applied.
   */
  async applyInput(sessionId: SessionId, viewId: ViewId, apply: () => Promise<void>): Promise<boolean> {
    const entry = this.active.get(sessionId)
    if (entry?.viewId !== viewId || !entry.ready || entry.revoked || entry.input !== undefined) return false
    const input = Promise.withResolvers<void>()
    entry.input = input.promise
    try {
      await apply()
      return true
    } finally {
      entry.input = undefined
      input.resolve()
    }
  }

  /**
   * Read whether a Session is paused independently of an active input takeover.
   * @param sessionId - Session to inspect.
   * @returns `true` while the Session is paused.
   */
  isPaused(sessionId: SessionId): boolean {
    return this.paused.has(sessionId)
  }

  /**
   * Pause or resume a Session's Agent tool execution independently of interactive surface takeover.
   * @param sessionId - Session to pause or resume.
   * @param next - `true` to pause new tool calls, `false` to resume them.
   * @returns the resulting pause state.
   */
  setPaused(sessionId: SessionId, next: boolean): boolean {
    const existing = this.paused.get(sessionId)
    if (next) {
      if (existing !== undefined) return true
      this.paused.set(sessionId, Promise.withResolvers<void>())
      try {
        this.ctx.emit('environment/pause', sessionId, true)
      } catch (_observerFailed) {
        this.ctx.logger.warn('A pause observer could not be notified.')
      }
      return true
    }
    if (existing === undefined) return false
    this.paused.delete(sessionId)
    existing.resolve()
    try {
      this.ctx.emit('environment/pause', sessionId, false)
    } catch (_observerFailed) {
      this.ctx.logger.warn('A pause observer could not be notified.')
    }
    return false
  }

  /**
   * Keep tool calls paused between returning a manual tab takeover and acquiring the native sign-in lease.
   * @param sessionId - Session changing input owner.
   * @param begin - Starts the native handoff while the tool gate remains closed.
   * @returns The new sign-in state.
   */
  async handoffToSignIn<T>(sessionId: SessionId, begin: () => Promise<T>): Promise<T> {
    if (this.handoffs.has(sessionId)) throw new EnvironmentViewError('Sign-in is already starting.', 'VIEW_TAKEOVER_ACTIVE')
    const gate = Promise.withResolvers<void>()
    this.handoffs.set(sessionId, gate)
    try {
      await this.returnControl(sessionId, 'human')
      return await begin()
    } finally {
      this.handoffs.delete(sessionId)
      gate.resolve()
    }
  }

  /**
   * Wait while a human controls the Session's environment or while the Agent is paused. Used by the tool gate;
   * callable by any Host code that must not act on the environment during a takeover or pause.
   * @param sessionId - Session to wait on.
   * @param signal - stops this caller waiting.
   * @returns resolution once neither a takeover nor a standalone pause is active for the Session.
   */
  async waitForReturn(sessionId: SessionId, signal: AbortSignal): Promise<void> {
    for (;;) {
      const entry = this.active.get(sessionId)
      const pauseGate = this.handoffs.get(sessionId) ?? this.paused.get(sessionId)
      if (entry === undefined && pauseGate === undefined) return
      signal.throwIfAborted()
      const cancelled = Promise.withResolvers<never>()
      const abort = (): void => { cancelled.reject(abortReason(signal)) }
      signal.addEventListener('abort', abort, { once: true })
      try {
        const blocker = entry !== undefined ? entry.done.promise : (pauseGate?.promise ?? Promise.resolve())
        await Promise.race([blocker, cancelled.promise])
        if (entry?.shutdownFailure !== undefined) throw entry.shutdownFailure
      } finally {
        signal.removeEventListener('abort', abort)
      }
    }
  }

  private returnQuietly(sessionId: SessionId, returnReason: ComputerTakeoverReturnReason): void {
    if (!this.active.has(sessionId)) return
    this.returnControl(sessionId, returnReason).catch((error: unknown) => {
      if (error instanceof EnvironmentViewError && error.code === 'VIEW_INPUT_RELEASE_FAILED') {
        this.ctx.logger.warn(error.message, { sessionId })
        return
      }
      this.ctx.logger.warn('A takeover could not be recorded as returned. Environment actions remain paused. Retry Return control.', { sessionId })
    })
  }

  private async finish(entry: ActiveTakeover, returnReason: ComputerTakeoverReturnReason): Promise<TakeoverRecord> {
    const { record } = entry
    if (entry.inputLeaseToken === undefined) entry.drainAbort.abort()
    if (entry.input !== undefined) await entry.input
    if (entry.returnData === undefined) {
      if (record.surface === 'desktop' && this.releaseDesktopInput !== undefined) {
        try {
          await this.releaseDesktopInput(record)
        } catch (cause) {
          throw new EnvironmentViewError(
            'The desktop button release could not be sent. Environment actions remain paused. Retry Return control or end the Session if the view disconnected.',
            'VIEW_INPUT_RELEASE_FAILED', { cause },
          )
        }
      }
      if (entry.preparation !== undefined) await entry.preparation
      const summary = await this.summarize(record)
      const endedAt = this.clock.now().getTime()
      entry.returnData = {
        phase: 'returned',
        takeoverId: record.id,
        target: record.target,
        reason: record.reason,
        returnReason,
        startedAt: record.startedAt,
        endedAt,
        durationMs: Math.max(0, endedAt - record.startedAt),
        surface: record.surface,
        ...(record.target === 'environment' ? { environmentId: record.environmentId } : {}),
        ...(summary === undefined ? {} : { summary }),
      }
    }
    const returned = entry.returnData
    this.append(entry.agent, returned)
    const audit = this.enqueueAudit(record, returned)
    await this.releaseInputLease(entry, returned.returnReason)
    this.active.delete(record.sessionId)
    entry.done.resolve()
    this.publish(record, returned)
    await audit
    return record
  }

  private async releaseInputLease(entry: ActiveTakeover, returnReason: ComputerTakeoverReturnReason): Promise<void> {
    const lease = await entry.inputLease.catch(() => undefined)
    const token = entry.inputLeaseToken ?? lease?.token
    entry.inputLeaseToken = undefined
    if (token !== undefined) {
      if (entry.leaseTarget !== undefined && typeof this.ctx.environments.endTargetExclusiveInput === 'function') {
        this.ctx.environments.endTargetExclusiveInput(entry.leaseTarget, token, returnReason)
      } else {
        this.ctx.environments.endExclusiveInput(entry.record.environmentId, token, returnReason)
      }
    }
  }

  private async prepare(entry: ActiveTakeover, needsDrain: boolean): Promise<void> {
    if (needsDrain) {
      try {
        await entry.inputLease
      } catch (_drainFailed) {
        if (!entry.revoked) {
          this.ctx.logger.warn('In-flight environment operations did not drain before the takeover timeout.')
          this.returnQuietly(entry.record.sessionId, 'released')
        }
        return
      }
      if (entry.revoked) return
    }
    if (this.startListeners.size > 0) {
      const abort = new AbortController()
      const timer = this.clock.setTimeout(() => { abort.abort(new Error('The takeover baseline timed out.')) }, this.config.summaryTimeoutMs)
      const timeout = untilAborted(abort.signal)
      try {
        await Promise.all([...this.startListeners].map(async (listener) => {
          try {
            await Promise.race([timeout, listener(entry.record, abort.signal)])
          } catch (_baselineFailed) {
            // Baseline failures can contain credentials or paths.
            this.ctx.logger.warn('A takeover start listener failed.')
          }
        }))
      } finally {
        this.clock.clearTimeout(timer)
      }
    }
    if (entry.revoked) return
    entry.ready = true
    if (entry.viewId !== undefined) this.notifyInput(entry.record.sessionId, 'environment/takeover-input-ready')
  }

  private notifyInput(sessionId: SessionId, event: 'environment/takeover-input-ready' | 'environment/takeover-input-revoked'): void {
    try {
      this.ctx.emit(event, sessionId)
    } catch (_observerFailed) {
      // Input authority is already committed in the Host.
      this.ctx.logger.warn('A takeover observer could not be notified of an input change.')
    }
  }

  private append(agent: Agent, data: ComputerTakeoverData): void {
    try {
      agent.session.append('computer/takeover', data)
    } catch (cause) {
      throw new EnvironmentViewError('The takeover transition could not be saved to the Session.', 'VIEW_LOG_FAILED', { cause })
    }
  }

  private publish(record: TakeoverRecord, data: ComputerTakeoverData): void {
    try {
      this.ctx.emit('computer/takeover', record.sessionId, data)
    } catch {
      // The Session transition committed before publication.
      this.ctx.logger.warn('A takeover observer could not be notified.', { phase: data.phase })
    }
  }

  private enqueueAudit(record: TakeoverRecord, data: ComputerTakeoverData): Promise<void> {
    this.auditTail = this.auditTail.then(() => this.audit(record, data))
    return this.auditTail
  }

  private async audit(record: TakeoverRecord, data: ComputerTakeoverData): Promise<void> {
    try {
      const stream = this.ctx.get('humanInbox')?.auditStream
      if (stream === undefined) return
      await stream.append({
        kind: 'environment-takeover',
        actor: { kind: 'system', source: 'environment-view' },
        subject: record.environmentId,
        summary: data.phase === 'started' ? startedAuditSummary(record.target)
          : data.summary?.replace(/\s+/gu, ' ').trim() || 'Human takeover ended.',
        detail: {
          phase: data.phase === 'started' ? 'started' : 'ended',
          takeoverId: record.id,
          target: record.target,
          reason: record.reason,
          surface: record.surface,
          ...(data.phase === 'returned' ? { returnReason: data.returnReason, durationMs: data.durationMs } : {}),
        },
      }, { redact: true })
    } catch {
      // Both stores commit independently. The Session remains authoritative for control.
      this.ctx.logger.warn('A takeover record could not be saved to the human inbox audit stream.', { phase: data.phase })
    }
  }

  private async summarize(record: TakeoverRecord): Promise<string | undefined> {
    if (this.summarizers.size === 0) return undefined
    const abort = new AbortController()
    const timer = this.clock.setTimeout(() => { abort.abort(new Error('The takeover summary timed out.')) }, this.config.summaryTimeoutMs)
    try {
      type Outcome = { text: string | undefined; failed: boolean }
      const results = await Promise.all([...this.summarizers].map(async (summarizer): Promise<Outcome> => {
        try {
          return { text: await Promise.race([summarizer(record, abort.signal), untilAborted(abort.signal)]), failed: false }
        } catch (_summarizerFailed) {
          // The timeout and producer failures are reported without logging their private diagnostic data.
          this.ctx.logger.warn('A takeover summarizer failed. Its observations are unknown.')
          return { text: undefined, failed: true }
        }
      }))
      const texts = results.map(result => result.text)
      if (results.some(result => result.failed)) texts.push('Some takeover observations are unknown.')
      const joined = texts.filter((text): text is string => text !== undefined && text !== '').join('\n')
      return joined === '' ? undefined : joined
    } finally {
      this.clock.clearTimeout(timer)
    }
  }
}
