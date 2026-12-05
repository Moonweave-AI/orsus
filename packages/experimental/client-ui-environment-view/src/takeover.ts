/**
 * Host-side takeover state: which Sessions have a human in control of their environment, the logged start and return
 * records, and the gate that holds the Agent's tool calls until control returns.
 * @module @moonweaveai/dsh-experimental-client-ui-environment-view/takeover
 */

import { Service, type Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/dsh-agent'
import { brandString } from '@moonweaveai/dsh-brand'
import type { EnvironmentId } from '@moonweaveai/dsh-experimental-environment'
import type { SessionId } from '@moonweaveai/dsh-session'
import { randomUUID } from '@moonweaveai/dsh-util-crypto'
import type { Clock, TimerHandle } from '@moonweaveai/dsh-util-time'
import type { Config } from './config.ts'
import { EnvironmentViewError } from './errors.ts'
import type { EnvironmentTakeoverReturnReason } from './session-events.ts'
import { registerTakeoverSummaryContext } from './summary-context.ts'
import type { TakeoverId, TakeoverView, ViewSurface } from './types.ts'
import './session-events.ts'
import type {} from '@moonweaveai/dsh-experimental-environment'
import type {} from '@moonweaveai/dsh-tools'
import type {} from '@moonweaveai/dsh-system-prompt'
import type {} from '@moonweaveai/dsh-session-projection'

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Human takeover of Agent environments: start, return, pause gate, and summary seam. */
    environmentTakeover: EnvironmentTakeover
  }
}

/** One takeover as Host code sees it. */
export interface TakeoverRecord {
  /** Identity of the takeover. */
  readonly id: TakeoverId
  /** Session whose environment the human controls. */
  readonly sessionId: SessionId
  /** Environment bound to the Session when the takeover started. */
  readonly environmentId: EnvironmentId
  /** Surface the human took over. */
  readonly surface: ViewSurface
  /** Epoch milliseconds when the takeover started. */
  readonly startedAt: number
}

/**
 * Produces the text of a takeover summary when control returns; a browser summarizer reports visited URLs,
 * cookie names by domain, and touched files.
 * @param takeover - the takeover that is returning.
 * @param signal - aborts when the summary timeout elapses; a summarizer that ignores it only loses its text.
 * @returns the summary text, or `undefined` when it has nothing to report.
 */
export type TakeoverSummarizer = (takeover: TakeoverRecord, signal: AbortSignal) => string | undefined | Promise<string | undefined>

interface ActiveTakeover {
  readonly record: TakeoverRecord
  readonly agent: Agent
  readonly timer: TimerHandle
  readonly done: PromiseWithResolvers<void>
  returning: Promise<TakeoverRecord> | undefined
}

/**
 * Project a record to what the Client may see.
 * @param record - the takeover.
 * @returns its id, surface, and start time.
 */
export function takeoverView(record: TakeoverRecord): TakeoverView {
  return { id: record.id, surface: record.surface, startedAt: record.startedAt }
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

/**
 * Tracks takeovers per Session. A takeover starts only on a Session bound to an isolated environment, pauses the
 * Agent's new tool calls, and ends by an explicit return, by the configured maximum duration, or when the binding or
 * the Agent goes away. Each start and return is a logged `environment/takeover` Session event.
 */
export class EnvironmentTakeover extends Service {
  static inject = ['environmentBindings', 'systemPrompt', 'sessionProjections']

  private readonly active = new Map<SessionId, ActiveTakeover>()
  private readonly summarizers = new Set<TakeoverSummarizer>()
  private readonly startListeners = new Set<(takeover: TakeoverRecord) => void>()
  private disposing = false

  /**
   * @param ctx - Host context carrying the environment bindings and the tool pipeline.
   * @param config - validated takeover settings.
   * @param clock - clock owning the maximum-duration and summary timers.
   */
  constructor(ctx: Context, private readonly config: Config, private readonly clock: Clock) {
    super(ctx, 'environmentTakeover')
    registerTakeoverSummaryContext(ctx)
    ctx.effect(() => [
      ctx.on('tools/execute', async (exec, next) => {
        const sessionId = exec.agent?.id
        if (sessionId !== undefined && !this.config.exemptTools.includes(exec.name)) await this.waitForReturn(sessionId, exec.signal)
        return await next()
      }),
      ctx.on('environment/changed', (sessionId) => { this.returnQuietly(sessionId, 'released') }),
      ctx.on('agent/disposed', ({ agent }) => { this.returnQuietly(agent.id, 'released') }),
      async () => {
        this.disposing = true
        await Promise.all([...this.active.keys()].map(id => this.returnControl(id, 'released').catch((error: unknown) => {
          ctx.logger.warn('A takeover could not be recorded as returned while the plugin stopped.', { error })
        })))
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
   * Add a listener that runs synchronously when a takeover starts, after its `started` record is logged, so a summarizer
   * can record the state the human begins from. A listener that throws is logged and does not stop the takeover.
   * @param listener - receives the new takeover.
   * @returns a disposer that removes the listener.
   */
  onStart(listener: (takeover: TakeoverRecord) => void): () => void {
    this.startListeners.add(listener)
    return () => { this.startListeners.delete(listener) }
  }

  /**
   * Give the environment of an Agent to a human. The Agent's later tool calls wait until control returns.
   * @param agent - the Agent whose Session is bound to the environment.
   * @param surface - what the human takes over.
   * @returns the new takeover.
   * @throws EnvironmentViewError `VIEW_NOT_BOUND` or `VIEW_UNSUPPORTED` when the Agent has no isolated environment,
   *   `VIEW_TAKEOVER_ACTIVE` when a takeover is already in progress, and `VIEW_CLOSED` while the plugin stops.
   */
  start(agent: Agent, surface: ViewSurface): TakeoverRecord {
    if (this.disposing) throw new EnvironmentViewError('The takeover service is stopping.', 'VIEW_CLOSED')
    const binding = this.ctx.environmentBindings.current(agent)
    if (binding === undefined) throw new EnvironmentViewError('The Session is not bound to an environment.', 'VIEW_NOT_BOUND')
    if (binding.data.isolation === 'same-world') {
      throw new EnvironmentViewError('The Session runs in the Host world; only an isolated environment can be taken over.', 'VIEW_UNSUPPORTED')
    }
    if (this.active.has(agent.id)) throw new EnvironmentViewError('A takeover is already in progress for this Session.', 'VIEW_TAKEOVER_ACTIVE')
    const record: TakeoverRecord = {
      id: brandString<TakeoverId>(randomUUID()),
      sessionId: agent.id,
      environmentId: binding.data.environmentId,
      surface,
      startedAt: this.clock.now().getTime(),
    }
    const timer = this.clock.setTimeout(() => { this.returnQuietly(agent.id, 'timeout') }, this.config.maxTakeoverMinutes * 60_000)
    this.active.set(agent.id, { record, agent, timer, done: Promise.withResolvers<void>(), returning: undefined })
    const data = { phase: 'started', takeoverId: record.id, surface, environmentId: record.environmentId } as const
    agent.session.append('environment/takeover', data)
    this.ctx.emit('environment/takeover', agent.id, data)
    for (const listener of this.startListeners) {
      try {
        listener(record)
      } catch (error) {
        this.ctx.logger.warn('A takeover start listener failed.', { error })
      }
    }
    return record
  }

  /**
   * Hand control back to the Agent: run the summarizers, log the return, and release the paused tool calls.
   * Concurrent calls for one Session share the first return.
   * @param sessionId - Session whose takeover ends.
   * @param reason - why control returns.
   * @returns the ended takeover.
   * @throws EnvironmentViewError `VIEW_NO_TAKEOVER` when no takeover is in progress.
   */
  returnControl(sessionId: SessionId, reason: EnvironmentTakeoverReturnReason): Promise<TakeoverRecord> {
    const entry = this.active.get(sessionId)
    if (entry === undefined) return Promise.reject(new EnvironmentViewError('No takeover is in progress for this Session.', 'VIEW_NO_TAKEOVER'))
    return entry.returning ??= this.finish(entry, reason)
  }

  /**
   * Wait while a human controls the Session's environment. Used by the tool gate; callable by any Host code that must not
   * act on the environment during a takeover.
   * @param sessionId - Session to wait on.
   * @param signal - stops this caller waiting.
   * @returns resolution once no takeover is in progress for the Session.
   */
  async waitForReturn(sessionId: SessionId, signal: AbortSignal): Promise<void> {
    for (let entry = this.active.get(sessionId); entry !== undefined; entry = this.active.get(sessionId)) {
      await Promise.race([entry.done.promise, untilAborted(signal)])
    }
  }

  private returnQuietly(sessionId: SessionId, reason: EnvironmentTakeoverReturnReason): void {
    if (!this.active.has(sessionId)) return
    this.returnControl(sessionId, reason).catch((error: unknown) => {
      this.ctx.logger.warn('A takeover could not be recorded as returned.', { sessionId, error })
    })
  }

  private async finish(entry: ActiveTakeover, reason: EnvironmentTakeoverReturnReason): Promise<TakeoverRecord> {
    const { record } = entry
    this.clock.clearTimeout(entry.timer)
    try {
      const summary = await this.summarize(record)
      const returned = {
        phase: 'returned', takeoverId: record.id, surface: record.surface, environmentId: record.environmentId, reason,
        durationMs: this.clock.now().getTime() - record.startedAt, ...summary === undefined ? {} : { summary },
      } as const
      entry.agent.session.append('environment/takeover', returned)
      // Listeners of the event read `current()`, which must already report the Agent in control.
      this.active.delete(record.sessionId)
      this.ctx.emit('environment/takeover', record.sessionId, returned)
      return record
    } finally {
      this.active.delete(record.sessionId)
      entry.done.resolve()
    }
  }

  private async summarize(record: TakeoverRecord): Promise<string | undefined> {
    if (this.summarizers.size === 0) return undefined
    const abort = new AbortController()
    const timer = this.clock.setTimeout(() => { abort.abort(new Error('The takeover summary timed out.')) }, this.config.summaryTimeoutMs)
    try {
      const texts = await Promise.all([...this.summarizers].map(async (summarizer) => {
        try {
          return await Promise.race([summarizer(record, abort.signal), untilAborted(abort.signal)])
        } catch (error) {
          this.ctx.logger.warn('A takeover summarizer failed; its text is omitted.', { error })
          return undefined
        }
      }))
      const joined = texts.filter((text): text is string => text !== undefined && text !== '').join('\n')
      return joined === '' ? undefined : joined
    } finally {
      this.clock.clearTimeout(timer)
    }
  }
}
