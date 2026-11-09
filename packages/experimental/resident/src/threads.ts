/**
 * Resident threads: one Session per `(resident, topic key)`,
 * found live, resumed from its stored Session, or created; idle work threads
 * close through the Clock port.
 * @module @moonweaveai/dsh-experimental-resident/src/threads
 */

import { randomUUID } from 'node:crypto'
import type { Context } from '@moonweaveai/cordis'
import type { Agent, AgentHandle, AgentOptions, AgentSetup } from '@moonweaveai/dsh-agent'
// Type-only: `ctx.get('agentDefaultModel')` and `ctx.get('agentPresets')` resolve when composed.
import type {} from '@moonweaveai/dsh-agent-default-model'
import type {} from '@moonweaveai/dsh-agent-preset-registry'
import { SessionId } from '@moonweaveai/dsh-session'
import { SessionPersistenceNotFoundError } from '@moonweaveai/dsh-session-persistence'
import type { Domain } from '@moonweaveai/dsh-storage-domain'
import { MAX_CLOCK_DELAY_MS } from '@moonweaveai/dsh-util-time'
import type { Clock, TimerHandle } from '@moonweaveai/dsh-util-time'
import { ResidentArchived, ResidentNotFound, ResidentThreadsClosed, ResidentThreadsUnavailable } from './errors.ts'
import type { residentDomainSpec } from './schema.ts'
import { threadKindOf } from './threads-schema.ts'
import type { ResidentThreadRecord } from './threads-types.ts'
import type { ResidentId, ResidentView, TopicKey } from './types.ts'

/** Dependencies of {@link ResidentThreads}. */
export interface ResidentThreadsOptions {
  /** Plugin context: reads `agents`, `agentPresets`, and `agentDefaultModel`, owns created Agents, and receives warnings. */
  readonly ctx: Context
  /** The opened `resident` domain, closed by the caller after {@link ResidentThreads.dispose}. */
  readonly domain: Domain<typeof residentDomainSpec>
  /** Reads the current view of a resident. */
  readonly resident: (id: ResidentId) => ResidentView | undefined
  /** Milliseconds a work thread may stay idle before it closes. */
  readonly idleCloseMs: number
  /** Time source and timer scheduler. */
  readonly clock: Clock
}

/** Names of the services a thread Agent needs. */
const THREAD_SERVICES = ['agents', 'agentPresets', 'agentDefaultModel'] as const

/** Services a thread Agent needs. */
interface ThreadServices {
  readonly agents: Context['agents']
  readonly presets: Context['agentPresets']
  readonly defaultModel: Context['agentDefaultModel']
}

/**
 * Opens resident threads and closes idle work threads.
 *
 * `openThread` runs one call at a time per `(resident, topic key)`, so
 * concurrent callers of one key receive the same Agent. Records are written
 * before their Agent is created: a crash or a failed creation leaves an open
 * record whose Session is created under the stored id on the next call.
 * Agents are created through the plugin context, so they stop when the plugin
 * unloads; their records stay open and the next call resumes them.
 */
export class ResidentThreads {
  private readonly queues = new Map<string, Promise<undefined>>()
  private readonly handles = new Map<SessionId, AgentHandle>()
  private readonly timers = new Map<SessionId, TimerHandle>()
  private readonly stopIdle: () => void
  private disposed = false

  /**
   * Subscribe to Agent status and disposal, and schedule the idle close of every stored open work thread.
   * @param options - dependencies.
   */
  constructor(private readonly options: ResidentThreadsOptions) {
    this.stopIdle = options.ctx.on('agent/status', ({ agent, status }) => {
      if (status === 'idle') this.noteIdle(agent)
    })
    options.ctx.on('agent/disposed', ({ agent }) => { this.handles.delete(agent.id) })
    for (const [, record] of options.domain.table('resident_thread').entries()) {
      if (record.state === 'open') this.schedule(record)
    }
  }

  /**
   * Reopen the thread for a resident and topic key on its existing Session.
   * A new topic creates a Session with the charter preset. Each call counts as
   * activity of the thread.
   * @param residentId - resident that owns the thread.
   * @param topicKey - topic key; it determines the thread kind.
   * @returns the thread's Agent.
   * @throws ThreadTopicInvalid when the topic key names no valid thread.
   * @throws ResidentThreadsUnavailable when `agents`, `agentPresets`, or `agentDefaultModel` is not composed.
   * @throws ResidentThreadsClosed when the resident plugin unloads.
   * @throws ResidentNotFound when no resident has that id.
   * @throws ResidentArchived when the resident is archived.
   */
  async openThread(residentId: ResidentId, topicKey: TopicKey): Promise<Agent> {
    this.assertOpen()
    const kind = threadKindOf(topicKey)
    return await this.serialized(JSON.stringify([residentId, topicKey]), async () => {
      this.assertOpen()
      const services = this.services()
      const resident = this.activeResident(residentId)
      const presetId = resident.charter.presetId
      const now = this.options.clock.now().getTime()
      const stored = this.findThread(residentId, topicKey)
      const sessionId = stored?.sessionId ?? SessionId(`resident-${randomUUID()}`)
      await this.write({ residentId, topicKey, sessionId, kind, state: 'open', lastActivityAt: now })
      this.activeResident(residentId)
      const live = services.agents.get(sessionId)
      if (live !== undefined) return live
      const handle = stored === undefined
        ? await this.create(services, sessionId, presetId)
        : await this.resume(services, sessionId, presetId)
      try {
        this.activeResident(residentId)
      } catch (error: unknown) {
        await handle.dispose()
        throw error
      }
      return handle.agent
    })
  }

  /** Stop accepting requests, cancel timers, and drain thread operations before the domain closes. */
  async dispose(): Promise<void> {
    this.disposed = true
    this.stopIdle()
    for (const timer of this.timers.values()) this.options.clock.clearTimeout(timer)
    this.timers.clear()
    await Promise.all(this.queues.values())
    this.handles.clear()
  }

  private assertOpen(): void {
    if (this.disposed) throw new ResidentThreadsClosed()
  }

  private activeResident(residentId: ResidentId): ResidentView {
    this.assertOpen()
    const resident = this.options.resident(residentId)
    if (resident === undefined) throw new ResidentNotFound(residentId)
    if (resident.state === 'archived') throw new ResidentArchived(residentId, 'open a thread')
    return resident
  }

  private services(): ThreadServices {
    const { ctx } = this.options
    const agents = ctx.get('agents')
    const presets = ctx.get('agentPresets')
    const defaultModel = ctx.get('agentDefaultModel')
    if (agents !== undefined && presets !== undefined && defaultModel !== undefined) return { agents, presets, defaultModel }
    throw new ResidentThreadsUnavailable(THREAD_SERVICES.filter(service => ctx.get(service) === undefined))
  }

  private findThread(residentId: ResidentId, topicKey: TopicKey): ResidentThreadRecord | undefined {
    for (const [, record] of this.options.domain.table('resident_thread').entries()) {
      if (record.residentId === residentId && record.topicKey === topicKey) return record
    }
    return undefined
  }

  /** Resume the Agent on a stored Session; a Session that was never stored is created under its id. */
  private async resume(services: ThreadServices, sessionId: SessionId, presetId: string): Promise<AgentHandle> {
    let handle: AgentHandle
    try {
      handle = await services.agents.resume({
        resumeSessionId: sessionId,
        agentOptions: agentOptions(services),
        setup: mountPreset(services, presetId),
      })
    } catch (error: unknown) {
      // An Agent that never wrote an event has no stored Session; every other failure stays loud.
      if (!(error instanceof SessionPersistenceNotFoundError)) throw error
      return await this.create(services, sessionId, presetId)
    }
    this.handles.set(sessionId, handle)
    return handle
  }

  private async create(services: ThreadServices, sessionId: SessionId, presetId: string): Promise<AgentHandle> {
    const handle = await services.agents.create({
      sessionId,
      agentOptions: agentOptions(services),
      meta: { agentPreset: presetId },
      setup: mountPreset(services, presetId),
    })
    this.handles.set(sessionId, handle)
    return handle
  }

  /** Store a record and restart its idle-close timer. */
  private async write(record: ResidentThreadRecord): Promise<void> {
    await this.options.domain.table('resident_thread').put(record.sessionId, record)
    this.schedule(record)
  }

  /** Record that a thread's Agent became idle. */
  private noteIdle(agent: Agent): void {
    const sessionId = agent.id
    const record = this.options.domain.table('resident_thread').get(sessionId)
    if (record?.state !== 'open') return
    const key = JSON.stringify([record.residentId, record.topicKey])
    this.serialized(key, async () => {
      const current = this.options.domain.table('resident_thread').get(sessionId)
      if (current?.state !== 'open' || this.options.ctx.get('agents')?.get(sessionId) !== agent) return
      await this.write({ ...current, lastActivityAt: this.options.clock.now().getTime() })
    }).catch((error: unknown) => {
      this.options.ctx.logger.warn(`resident thread '${sessionId}': recording activity failed: ${String(error)}`)
    })
  }

  private schedule(record: ResidentThreadRecord): void {
    if (record.kind !== 'work' || this.disposed) return
    const { clock, idleCloseMs } = this.options
    const existing = this.timers.get(record.sessionId)
    if (existing !== undefined) {
      clock.clearTimeout(existing)
      this.timers.delete(record.sessionId)
    }
    if (record.state === 'closed') return
    const remaining = record.lastActivityAt + idleCloseMs - clock.now().getTime()
    const delay = Math.min(Math.max(remaining, 0), MAX_CLOCK_DELAY_MS)
    this.timers.set(record.sessionId, clock.setTimeout(() => this.expire(record), delay))
  }

  /**
   * Close a work thread whose idle time has passed; a running Agent counts as
   * active. A failed close is logged and retried after another idle period.
   */
  private async expire(record: ResidentThreadRecord): Promise<void> {
    this.timers.delete(record.sessionId)
    try {
      await this.serialized(JSON.stringify([record.residentId, record.topicKey]), async () => {
        const current = this.options.domain.table('resident_thread').get(record.sessionId)
        /* v8 ignore next -- a timer belongs to an open row; closing the row cancels its timer. */
        if (current?.state !== 'open') return
        const agent = this.options.ctx.get('agents')?.get(current.sessionId)
        const now = this.options.clock.now().getTime()
        if (agent?.status === 'running') {
          this.schedule({ ...current, lastActivityAt: now })
          return
        }
        if (now - current.lastActivityAt < this.options.idleCloseMs) {
          this.schedule(current)
          return
        }
        await this.handles.get(current.sessionId)?.dispose()
        await this.write({ ...current, state: 'closed' })
      })
    } catch (error: unknown) {
      this.options.ctx.logger.warn(`resident thread '${record.sessionId}': idle close failed: ${String(error)}`)
      this.schedule({ ...record, lastActivityAt: this.options.clock.now().getTime() })
    }
  }

  /** Run `run` after earlier calls with the same key settle; a failure reaches only its own caller. */
  private async serialized<T>(key: string, run: () => Promise<T>): Promise<T> {
    const result = (this.queues.get(key) ?? Promise.resolve()).then(run)
    const tail = result.then(() => undefined, (_failure: unknown) => undefined)
    this.queues.set(key, tail)
    try {
      return await result
    } finally {
      if (this.queues.get(key) === tail) this.queues.delete(key)
    }
  }
}

/** The deployment default model route for a thread Agent. */
function agentOptions(services: ThreadServices): AgentOptions {
  return services.defaultModel.currentSelection()
}

/** Agent setup that binds the charter preset before publication. */
function mountPreset(services: ThreadServices, presetId: string): AgentSetup {
  return async (agentCtx) => {
    await services.presets.mount(agentCtx, presetId)
  }
}
