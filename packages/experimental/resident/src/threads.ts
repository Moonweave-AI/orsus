/**
 * Resident threads: one Session per `(resident, topic key)`,
 * found live, resumed from its stored Session, or created; idle work threads
 * close through the Clock port.
 * @module @moonweaveai/orsus-experimental-resident/src/threads
 */

import { isResidentAdmissionFrozen } from './controls.ts'
import { residentBindingForSession, type ResidentBindingService } from './binding.ts'
import { randomUUID } from 'node:crypto'
import { mkdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { Context } from '@moonweaveai/cordis'
import { resolveOrsusHome } from '@moonweaveai/orsus-home-paths'
import { installModelSelection, type Agent, type AgentHandle, type AgentOptions, type AgentSetup, type ModelSelection, type ModelSelectionRef, type PreStepDecision } from '@moonweaveai/orsus-agent'
// Type-only: `ctx.get('agentDefaultModel')` and `ctx.get('agentPresets')` resolve when composed.
import type {} from '@moonweaveai/orsus-agent-default-model'
import type {} from '@moonweaveai/orsus-agent-preset-registry'
import { SessionId, type Session, type SessionUseAuthority, type UserMessage } from '@moonweaveai/orsus-session'
import { createAssistantMessage, type LlmCallConfig } from '@moonweaveai/orsus-llm'
import type {} from '@moonweaveai/orsus-skill'
import { RUN_CODE_NAME, type ToolDefinition, type ToolExecution } from '@moonweaveai/orsus-tools'
import type {} from '@moonweaveai/orsus-system-prompt'
import { SessionPersistenceNotFoundError } from '@moonweaveai/orsus-session-persistence'
import type { Domain } from '@moonweaveai/orsus-storage-domain'
import { MAX_CLOCK_DELAY_MS } from '@moonweaveai/orsus-util-time'
import type { Clock, TimerHandle } from '@moonweaveai/orsus-util-time'
import './charter-attachment.ts'
import { registerResidentIdentity } from './context.ts'
import type { ResidentDisplayNameResolver, ResidentIdentityMessageReader, ResidentRoleTitleSource } from './context.ts'
import { THREAD_FREEZE_CANCEL_REASON } from './controls.ts'
import { ResidentThreadFrozen } from './controls-errors.ts'
import { ResidentAdmissionDenied, ResidentArchived, ResidentMaintenanceOccupied, ResidentNotFound, ResidentThreadsClosed, ResidentThreadsUnavailable } from './errors.ts'
import type { residentDomainSpec } from './schema.ts'
import { serializeByKey } from './serialize.ts'
import type { ResidentTriageRequest } from './service.ts'
import { ResidentTriageOwned } from './threads-errors.ts'
import { threadKindOf } from './threads-schema.ts'
import type { ResidentThreadRecord } from './threads-types.ts'
import { MCP_PLUGIN_PREFIX, SKILL_PLUGIN_ID, TopicKey, resolveResidentHarnessId } from './types.ts'
import type { AgentCapabilityConfig, ResidentId, ResidentView } from './types.ts'
import { latestSessionModelSelectionEvent, primeResidentModelCache, resolveResidentCallConfig, resolveResidentModel, resolveResidentModelAsync } from './model-resolution.ts'

/** Dependencies of {@link ResidentThreads}. */
export interface ResidentThreadsOptions {
  /** Plugin context: reads `agents`, `agentPresets`, and `agentDefaultModel`, owns created Agents, and receives warnings. */
  readonly ctx: Context
  /** The opened `resident` domain, closed by the caller after {@link ResidentThreads.dispose}. */
  readonly domain: Domain<typeof residentDomainSpec>
  /** Exact Resident bindings and prepared ancestor headers. */
  readonly bindings: ResidentBindingService
  /** Reads the current view of a resident. */
  readonly resident: (id: ResidentId) => ResidentView | undefined
  /** Optional lookup for human escalation names scoped to the persona Space. */
  readonly humanDisplayName?: ResidentDisplayNameResolver | undefined
  /** Milliseconds a work thread may stay idle before it closes. */
  readonly idleCloseMs: number
  /** Longest a model request waits for the resident's memory lookup before it goes without. */
  readonly memoryRecallBudgetMs: number
  /** Reserve daily maintenance threads for episode extraction. */
  readonly extractionEnabled?: boolean
  /** Private factory owner of restricted Duty Agents. */
  readonly triageOwner: Context
  /** Time source and timer scheduler. */
  readonly clock: Clock
  /**
   * Refuse a thread open, Session use, or a running turn.
   * @param residentId - resident that would be admitted.
   * @returns a denial reason, or undefined when admission may continue. An empty string is a denial.
   */
  readonly denyAdmission: (residentId: ResidentId) => string | undefined
  /**
   * Refuse only a thread open or resume, leaving Session use and running turns unaffected.
   * @param residentId - resident whose thread would open.
   * @returns a denial reason, or undefined when the thread may open.
   */
  readonly denyThreadAdmission: (residentId: ResidentId) => string | undefined
}

/** Names of the services a thread Agent needs. */
const THREAD_SERVICES = ['agents', 'agentPresets', 'agentDefaultModel'] as const

/** Services a thread Agent needs. */
interface ThreadServices {
  readonly agents: Context['agents']
  readonly presets: Context['agentPresets']
  readonly defaultModel: Context['agentDefaultModel']
}

interface ManagedThreadSetup {
  readonly kind: 'maintenance' | 'triage'
  readonly owner: Context
  readonly model: AgentOptions
  readonly signal: AbortSignal
  readonly setup: AgentSetup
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
  private readonly maintenanceQueue = new Map<string, Promise<void>>()
  private readonly queues = new Map<string, Promise<undefined>>()
  private readonly handles = new Map<SessionId, AgentHandle>()
  private readonly timers = new Map<SessionId, TimerHandle>()
  private readonly pendingOpens = new Map<AbortController, ResidentId>()
  private readonly extractionAgents = new WeakSet<Agent>()
  private readonly triageSessions = new WeakSet<Session>()
  private readonly ownedAgents = new WeakSet<Agent>()
  private readonly identities = new Map<Agent, () => void>()
  private readonly resumedCharters = new Map<Agent, () => void>()
  private readonly identityReaders: ResidentIdentityMessageReader[] = []
  private readonly roleTitleSources: ResidentRoleTitleSource[] = []
  private readonly stopIdentity: () => void
  private readonly stopIdle: () => void
  private readonly stopArchive: () => void
  private disposed = false

  /**
   * Observe Agent and resident lifecycle changes, and schedule the idle close of every stored open work thread.
   * @param options - dependencies.
   */
  constructor(private readonly options: ResidentThreadsOptions) {
    this.stopIdle = options.ctx.on('agent/status', ({ agent, status }) => {
      if (status === 'idle') this.noteIdle(agent)
      else if (this.isFrozen(agent)) this.stopFrozen(agent)
    })
    // Storage emits after publishing the archived row. Cancel before asynchronous Agent publication resumes.
    this.stopArchive = options.ctx.on('domain/changed', ({ domain, table, key, operation }) => {
      if (domain !== 'resident' || table !== 'residents' || operation !== 'put') return
      for (const [controller, id] of this.pendingOpens) {
        if (key === id && this.options.resident(id)?.state === 'archived') {
          controller.abort(new ResidentArchived(id, 'open a thread'))
        }
      }
    }, { prepend: true })
    this.stopIdentity = options.ctx.on('agent/created', async ({ agent }) => {
      if (this.disposed) return undefined
      const thread = options.domain.table('resident_thread').get(agent.id)
      if (thread?.kind === 'maintenance' && options.extractionEnabled && !this.extractionAgents.has(agent)) {
        throw new Error('Resident extraction owns this maintenance Session.')
      }
      if (thread !== undefined && thread.kind !== 'triage' && !this.extractionAgents.has(agent)) {
        this.ensureIdentity(agent, thread.residentId)
        if (!this.ownedAgents.has(agent) && (thread.kind === 'main' || thread.kind === 'work')) {
          const binding = await this.bindCharter(agent.ctx, thread.residentId, false, agent)
          // oxlint-disable-next-line typescript/no-unnecessary-condition -- close() can run during the await.
          if (this.disposed) binding.dispose()
          else this.resumedCharters.set(agent, binding.dispose)
        }
      }
      return undefined
    }, { prepend: true })
    options.ctx.on('agent/disposed', ({ agent }) => {
      this.handles.delete(agent.id)
      this.identities.get(agent)?.()
      this.identities.delete(agent)
      this.resumedCharters.get(agent)?.()
      this.resumedCharters.delete(agent)
    })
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
   * @throws ResidentTriageOwned when the topic names a daily triage thread.
   */
  async openThread(residentId: ResidentId, topicKey: TopicKey): Promise<Agent> {
    const kind = threadKindOf(topicKey)
    if (kind === 'triage') throw new ResidentTriageOwned(topicKey)
    if (this.options.extractionEnabled && kind === 'maintenance') {
      throw new Error('Resident extraction owns maintenance threads.')
    }
    return await this.open(residentId, topicKey)
  }

  /**
   * Await earlier maintenance leases and open the daily thread with its restricted model setup.
   * Cancellation rejects queued admission promptly without letting later callers bypass earlier leases.
   * @param residentId - resident that owns the thread.
   * @param day - UTC date of the maintenance day.
   * @param owner - factory caller whose teardown waits for the extraction worker.
   * @param model - configured extraction route and token limit.
   * @param signal - cancellation owned by the extraction worker.
   * @param setup - installs the maintenance-only tool and turn restrictions.
   * @returns the managed Agent handle. Disposing it releases admission for the next extraction or consolidation.
   */
  async openExtraction(
    residentId: ResidentId, day: string, owner: Context, model: AgentOptions, signal: AbortSignal,
    setup: (ctx: Context, agent: Agent) => void,
  ): Promise<AgentHandle> {
    const key = JSON.stringify([residentId, day])
    const previous = this.maintenanceQueue.get(key) ?? Promise.resolve()
    const release = Promise.withResolvers<void>()
    const tail = previous.then(() => release.promise)
    this.maintenanceQueue.set(key, tail)
    void tail.then(() => {
      if (this.maintenanceQueue.get(key) === tail) this.maintenanceQueue.delete(key)
    })
    const cancelled = Promise.withResolvers<never>()
    const onAbort = () => { cancelled.reject(signal.reason) }
    try {
      signal.throwIfAborted()
      signal.addEventListener('abort', onAbort, { once: true })
      try {
        await Promise.race([previous, cancelled.promise])
      } finally {
        signal.removeEventListener('abort', onAbort)
      }
      signal.throwIfAborted()
      const handle = await this.open(residentId, TopicKey(`maintenance:${day}`), {
        kind: 'maintenance', owner, model, signal, setup: (ctx, agent) => {
          setup(ctx, agent)
          return { commit: () => {
            signal.throwIfAborted()
            this.activeResident(residentId)
            this.ownedAgents.add(agent)
            this.extractionAgents.add(agent)
          } }
        },
      })
      let closing: Promise<void> | undefined
      return { ...handle, dispose: () => closing ??= handle.dispose().finally(() => {
        release.resolve()
      }) }
    } catch (error: unknown) {
      release.resolve()
      throw error
    }
  }

  /**
   * Check exact stored Session ownership and the restricted preparation proof.
   */
  readonly authorizeSessionUse: SessionUseAuthority = (request) => {
    const binding = this.options.domain.table('resident_thread').get(request.sessionId)
    if (binding === undefined) return undefined
    const denial = this.admissionReason(binding.residentId)
    if (denial !== undefined) return { allowed: false, reason: denial }
    if (this.options.resident(binding.residentId)?.state === 'archived'
      || isResidentAdmissionFrozen(this.options.domain, binding.residentId)) {
      return { allowed: false, reason: 'Resident admissions are frozen.' }
    }
    const freeze = this.options.domain.table('thread_freezes').get(request.sessionId)
    if (freeze !== undefined) return { allowed: false, reason: new ResidentThreadFrozen(request.sessionId, freeze.reason).message }
    if (binding.kind !== 'triage') return { allowed: true }
    if (!this.disposed && (
      (request.operation === 'open' && request.requester === this.options.triageOwner.fiber)
      || (request.operation === 'publish' && this.triageSessions.delete(request.session))
    )) return { allowed: true }
    return { allowed: false, reason: `Resident triage Session "${request.sessionId}" opens only through Duty and cannot be forked.` }
  }

  /**
   * Resolve the model route using the same Host model services as Resident threads.
   * @param route - model with an optional explicit provider.
   * @returns the LLM runtime's concrete call configuration.
   */
  async resolveTriageModel(route: { readonly provider?: string; readonly model: string }): Promise<LlmCallConfig> {
    return await resolveResidentCallConfig(this.options.ctx, route)
  }

  /**
   * Open one restricted daily triage Agent before returning it to the Duty worker.
   * @param residentId - resident owning the triage Session.
   * @param day - UTC calendar date.
   * @param request - worker route, cancellation, and exact turn setup.
   * @returns the restricted Agent and its disposer.
   */
  async openTriage(residentId: ResidentId, day: string, request: ResidentTriageRequest): Promise<AgentHandle> {
    const { triageOwner } = this.options
    return await this.open(residentId, TopicKey(`triage:${day}`), {
      kind: 'triage', owner: triageOwner, model: request.model, signal: request.signal,
      setup: async (agentCtx, agent) => {
        const tools = agentCtx.get('tools')
        const systemPrompt = agentCtx.get('systemPrompt')
        if (tools === undefined || systemPrompt === undefined) {
          throw new Error('Resident triage requires Agent tool and prompt isolation.')
        }
        tools.guard(() => 'Resident triage cannot execute tools.')
        tools.restrict({ allow: [] }, { includeLocal: true })
        tools.presentAs('native')
        agentCtx.on('system-prompt/assemble', async (_assembly, _request, next) => ({
          ...await next(), contexts: [],
        }), { prepend: true })
        const workerCommit = await request.setup(agentCtx, agent)
        return { commit: () => {
          request.signal.throwIfAborted()
          this.activeResident(residentId)
          workerCommit?.commit()
          this.ownedAgents.add(agent)
          this.triageSessions.add(agent.session)
        } }
      },
    })
  }

  private open(residentId: ResidentId, topicKey: TopicKey): Promise<Agent>
  private open(residentId: ResidentId, topicKey: TopicKey, managed: ManagedThreadSetup): Promise<AgentHandle>
  private async open(residentId: ResidentId, topicKey: TopicKey, managed?: ManagedThreadSetup): Promise<Agent | AgentHandle> {
    managed?.signal.throwIfAborted()
    this.assertOpen()
    const kind = threadKindOf(topicKey)
    return await serializeByKey(this.queues, JSON.stringify([residentId, topicKey]), async () => {
      managed?.signal.throwIfAborted()
      this.assertOpen()
      this.assertAdmitted(residentId)
      // Episode extraction maintains stored memory, so a thread pause does not refuse it.
      const assertThreadAdmitted = (): void => {
        if (managed?.kind !== 'maintenance') this.assertThreadAdmitted(residentId)
      }
      assertThreadAdmitted()
      const services = this.services(managed?.owner)
      const resident = this.activeResident(residentId)
      const presetId = resident.charter.presetId
      const setup = managed?.setup ?? this.mountPreset(residentId)
      const residentModel = managed?.model ?? await resolveResidentModelAsync(this.options.ctx, resident.charter.capabilities?.model)
      const model = managed?.kind === 'triage'
        ? { ...agentOptions(services), ...managed.model }
        : residentModel
      const now = this.options.clock.now().getTime()
      let stored = this.findThread(residentId, topicKey)
      if (stored !== undefined && this.sessionDeleted(stored.sessionId)) {
        // A person deleted the thread's Session: the topic continues in a new one. One topic keeps one record.
        await this.options.domain.table('resident_thread').delete(stored.sessionId)
        stored = undefined
      }
      if (stored !== undefined) this.assertNotFrozen(stored.sessionId)
      const sessionId = stored?.sessionId ?? SessionId(`resident-${randomUUID()}`)
      if (managed !== undefined && services.agents.get(sessionId) !== undefined) {
        if (managed.kind === 'maintenance') throw new ResidentMaintenanceOccupied(sessionId)
        throw new ResidentTriageOwned(topicKey)
      }
      await this.write({ residentId, topicKey, sessionId, kind, state: 'open', lastActivityAt: now })
      managed?.signal.throwIfAborted()
      this.activeResident(residentId)
      assertThreadAdmitted()
      if (managed === undefined) {
        const live = services.agents.get(sessionId)
        if (live !== undefined) {
          this.ensureIdentity(live, residentId)
          return live
        }
      }
      const controller = new AbortController()
      const signal = managed === undefined ? controller.signal : AbortSignal.any([managed.signal, controller.signal])
      this.pendingOpens.set(controller, residentId)
      try {
        const spaceId = resident.charter.personaPage.spaceId
        const opening = stored === undefined
          ? this.create(services, sessionId, spaceId, managed === undefined ? presetId : undefined, model, setup, signal)
          : this.resume(services, sessionId, spaceId, managed === undefined ? presetId : undefined, model, setup, signal)
        const handle = managed === undefined
          ? await opening.catch((error: unknown) => {
            controller.signal.throwIfAborted()
            throw error
          })
          : await opening
        try {
          managed?.signal.throwIfAborted()
          this.activeResident(residentId)
          this.assertNotFrozen(sessionId)
          assertThreadAdmitted()
        } catch (error: unknown) {
          await handle.dispose()
          throw error
        }
        return managed === undefined ? handle.agent : handle
      } finally {
        this.pendingOpens.delete(controller)
      }
    })
  }

  /** Stop accepting requests, cancel timers, and drain thread operations before the domain closes. */
  async dispose(): Promise<void> {
    this.disposed = true
    this.stopIdle()
    this.stopIdentity()
    for (const [agent, dispose] of this.identities) {
      // Thread-created Agents release their own effects during Agent teardown.
      if (!this.ownedAgents.has(agent)) dispose()
    }
    this.identities.clear()
    for (const dispose of this.resumedCharters.values()) dispose()
    this.resumedCharters.clear()
    this.stopArchive()
    for (const controller of this.pendingOpens.keys()) controller.abort(new ResidentThreadsClosed())
    for (const timer of this.timers.values()) this.options.clock.clearTimeout(timer)
    this.timers.clear()
    await Promise.all(this.queues.values())
    this.handles.clear()
  }

  /**
   * Read every stored thread record of one resident without opening or resuming an Agent.
   * @param residentId - resident whose threads to read.
   * @returns stored thread records, ordered by activity descending, then topic key.
   */
  threads(residentId: ResidentId): readonly ResidentThreadRecord[] {
    this.assertOpen()
    const records: ResidentThreadRecord[] = []
    for (const [, record] of this.options.domain.table('resident_thread').entries()) {
      if (record.residentId === residentId) records.push(record)
    }
    return records.sort((a, b) => b.lastActivityAt - a.lastActivityAt || a.topicKey.localeCompare(b.topicKey))
  }

  private assertOpen(): void {
    if (this.disposed) throw new ResidentThreadsClosed()
  }

  /** The registered precondition's reason; the registry has already replaced an empty reason. */
  private admissionReason(residentId: ResidentId): string | undefined {
    return this.options.denyAdmission(residentId)
  }

  private assertAdmitted(residentId: ResidentId): void {
    const reason = this.admissionReason(residentId)
    if (reason !== undefined) throw new ResidentAdmissionDenied(residentId, reason)
  }

  private assertThreadAdmitted(residentId: ResidentId): void {
    const reason = this.options.denyThreadAdmission(residentId)
    if (reason !== undefined) throw new ResidentAdmissionDenied(residentId, reason)
  }

  private isFrozen(agent: Agent): boolean {
    const binding = residentBindingForSession(this.options.bindings, agent.session, id => this.options.ctx.get('sessions')?.get(id))
    return binding !== undefined && (this.options.domain.table('thread_freezes').get(binding.sessionId) !== undefined
      || isResidentAdmissionFrozen(this.options.domain, binding.residentId)
      || this.options.resident(binding.residentId)?.state === 'archived'
      || this.admissionReason(binding.residentId) !== undefined)
  }

  private assertNotFrozen(sessionId: SessionId): void {
    const freeze = this.options.domain.table('thread_freezes').get(sessionId)
    if (freeze !== undefined) throw new ResidentThreadFrozen(sessionId, freeze.reason)
  }

  /** Cancel a turn that started on a frozen thread; its pending input stays in the Session inbox. */
  private stopFrozen(agent: Agent): void {
    agent.cancel({ kind: 'hook', reason: THREAD_FREEZE_CANCEL_REASON }, {
      keepInbox: true, keepInboxOnDispose: () => this.isFrozen(agent),
    })
  }

  private activeResident(residentId: ResidentId): ResidentView {
    this.assertOpen()
    const resident = this.resident(residentId)
    if (resident.state === 'archived' || isResidentAdmissionFrozen(this.options.domain, residentId)) {
      throw new ResidentArchived(residentId, 'open a thread while admissions are frozen')
    }
    return resident
  }

  private resident(id: ResidentId): ResidentView {
    const resident = this.options.resident(id)
    if (resident === undefined) throw new ResidentNotFound(id)
    return resident
  }

  private ensureIdentity(agent: Agent, residentId: ResidentId): void {
    if (this.identities.has(agent)) return
    this.identities.set(agent, registerResidentIdentity(
      agent,
      () => this.disposed ? undefined : this.resident(residentId),
      this.options.resident,
      this.options.humanDisplayName,
      () => this.options.domain.table('residents').get(residentId)?.selfSummary ?? '',
      message => this.readIdentityMessage(message),
      id => this.roleTitles(id),
      this.options.memoryRecallBudgetMs,
    ))
  }

  /**
   * Register a reader for experiment identity carried on a user message.
   * @param reader - returns charter fields for a message, or `undefined` when that message has none.
   * @returns a disposer that removes the reader. Calling it again has no effect.
   */
  registerIdentityMessage(reader: ResidentIdentityMessageReader): () => void {
    this.identityReaders.push(reader)
    return () => {
      const index = this.identityReaders.indexOf(reader)
      if (index !== -1) this.identityReaders.splice(index, 1)
    }
  }

  /**
   * Register a source of the role titles the identity context renders.
   * @param source - returns a resident's current role titles, or `undefined` when it cannot answer.
   * @returns a disposer that removes the source. Calling it again has no effect.
   */
  registerRoleTitles(source: ResidentRoleTitleSource): () => void {
    this.roleTitleSources.push(source)
    return () => {
      const index = this.roleTitleSources.indexOf(source)
      if (index !== -1) this.roleTitleSources.splice(index, 1)
    }
  }

  /**
   * Delegate a turn for a resident bound to an external execution harness (`harnessId !== 'orsus'`)
   * cleanly through `ctx.harnessScheduler`, returning the settled run record (or `undefined` when
   * the resident uses the native `'orsus'` runtime).
   * @param residentId - resident whose charter specifies the bound harness.
   * @param prompt - task prompt to execute on the bound harness.
   * @param options - priority and permission mode overrides; a turn of a thread Agent works in the thread's folder.
   * @returns settled harness run record, or `undefined` if the resident is bound to `'orsus'`.
   */
  async delegateExternalHarnessTurn(
    residentId: ResidentId,
    prompt: string,
    options: {
      readonly cwd?: string | undefined
      readonly priority?: 'urgent' | 'high' | 'normal' | 'low' | undefined
      readonly permissionMode?: 'ask' | 'auto' | 'full' | undefined
      readonly isolateWorktree?: boolean | undefined
      readonly signal?: AbortSignal | undefined
      /**
       * Thread Agent the turn belongs to: its rules, mode, history, and lasting answers decide the actions of the
       * command-line agent, and the caller records the result.
       */
      readonly parent?: Agent | undefined
      /** Input of the running turn that the Session log does not hold yet. */
      readonly pendingInput?: readonly UserMessage[] | undefined
    } = {},
  ): Promise<{
    readonly runId: string
    readonly harnessId: string
    readonly status: string
    readonly output: string
    readonly diagnostic?: string | undefined
  } | undefined> {
    const view = this.activeResident(residentId)
    const harnessId = resolveResidentHarnessId(view.charter)
    if (harnessId === 'orsus') return undefined
    const host: {
      get(key: 'harnessScheduler'): {
        dispatch(request: {
          readonly prompt: string
          readonly label?: string | undefined
          readonly preferredHarness?: string | undefined
          readonly cwd?: string | undefined
          readonly priority?: 'urgent' | 'high' | 'normal' | 'low' | undefined
          readonly permissionMode?: 'ask' | 'auto' | 'full' | undefined
          readonly isolateWorktree?: boolean | undefined
          readonly allowFailover?: boolean | undefined
        }, context?: {
            readonly parent: Agent
            readonly awaitsResult: true
            readonly pendingInput?: readonly UserMessage[] | undefined
          }): { readonly runId: string } | Promise<{ readonly runId: string }>
        waitForRun(runId: string): Promise<{
          readonly runId: string
          readonly harnessId: string
          readonly status: string
          readonly output: string
          readonly diagnostic?: string | undefined
        }>
        cancelRun?(runId: string): Promise<boolean>
      } | undefined
    } = this.options.ctx
    const scheduler = host.get('harnessScheduler')
    if (scheduler === undefined) {
      throw new Error(`resident "${residentId}" is bound to harness "${harnessId}", but ctx.harnessScheduler is not mounted`)
    }
    options.signal?.throwIfAborted()
    const cwd = options.cwd ?? options.parent?.session.header.cwd ?? this.spaceFolder(view.charter.personaPage.spaceId)
    const dispatched = await scheduler.dispatch({
      prompt,
      label: view.name,
      preferredHarness: harnessId,
      cwd,
      priority: options.priority ?? 'normal',
      permissionMode: options.permissionMode ?? 'auto',
      isolateWorktree: options.isolateWorktree ?? false,
      allowFailover: false,
    }, options.parent === undefined
      ? undefined
      : {
        parent: options.parent,
        awaitsResult: true,
        ...options.pendingInput === undefined ? {} : { pendingInput: options.pendingInput },
      })
    const onAbort = (): void => {
      void scheduler.cancelRun?.(dispatched.runId)
    }
    options.signal?.addEventListener('abort', onAbort, { once: true })
    try {
      const settled = await scheduler.waitForRun(dispatched.runId)
      return {
        ...settled,
        harnessId: settled.harnessId || harnessId,
      }
    } finally {
      options.signal?.removeEventListener('abort', onAbort)
    }
  }

  private isExternalHarnessAvailable(harnessId: string): boolean {
    const host = this.options.ctx as {
      get(key: string): unknown
    }
    if (host.get('harnessScheduler') === undefined) return false
    const registry = host.get('harnessRegistry') as {
      getHarness?(id: string): { readonly installed: boolean; readonly health: string } | undefined
      getAdapter?(id: string): unknown
    } | undefined
    if (registry === undefined) return true
    if (typeof registry.getAdapter === 'function' && registry.getAdapter(harnessId) !== undefined) {
      return true
    }
    if (typeof registry.getHarness === 'function') {
      const descriptor = registry.getHarness(harnessId)
      return descriptor !== undefined && descriptor.installed && descriptor.health === 'ready'
    }
    return false
  }

  /**
   * Read the role titles the registered sources report for a resident.
   * @param residentId - resident to read.
   * @returns the first source's answer, or `undefined` when no source answers.
   */
  roleTitles(residentId: ResidentId): readonly string[] | undefined {
    for (const source of this.roleTitleSources) {
      const titles = source(residentId)
      if (titles !== undefined) return titles
    }
    return undefined
  }

  private readIdentityMessage(message: Parameters<ResidentIdentityMessageReader>[0]): ReturnType<ResidentIdentityMessageReader> {
    for (const reader of this.identityReaders) {
      const fields = reader(message)
      if (fields !== undefined) return fields
    }
    return undefined
  }

  private services(ctx = this.options.ctx): ThreadServices {
    const agents = ctx.get('agents')
    const presets = ctx.get('agentPresets')
    const defaultModel = ctx.get('agentDefaultModel')
    if (agents !== undefined && presets !== undefined && defaultModel !== undefined) return { agents, presets, defaultModel }
    throw new ResidentThreadsUnavailable(THREAD_SERVICES.filter(service => ctx.get(service) === undefined))
  }

  private sessionDeleted(sessionId: SessionId): boolean {
    const host: { get?(name: string): unknown } = this.options.ctx
    const registry = host.get?.('workspaceRegistry') as { readonly deletedSessionIds?: readonly string[] } | undefined
    return registry?.deletedSessionIds?.includes(sessionId) === true
  }

  private findThread(residentId: ResidentId, topicKey: TopicKey): ResidentThreadRecord | undefined {
    for (const [, record] of this.options.domain.table('resident_thread').entries()) {
      if (record.residentId === residentId && record.topicKey === topicKey) return record
    }
    return undefined
  }

  /** Resume the Agent on a stored Session; a Session that was never stored is created under its id. */
  private async resume(
    services: ThreadServices, sessionId: SessionId, spaceId: string, presetId: string | undefined,
    model: AgentOptions, setup: AgentSetup, signal: AbortSignal,
  ): Promise<AgentHandle> {
    let handle: AgentHandle
    try {
      handle = await services.agents.resume({
        resumeSessionId: sessionId,
        signal,
        agentOptions: model,
        setup,
      })
    } catch (error: unknown) {
      // An Agent that never wrote an event has no stored Session; every other failure stays loud.
      if (!(error instanceof SessionPersistenceNotFoundError)) throw error
      return await this.create(services, sessionId, spaceId, presetId, model, setup, signal)
    }
    this.handles.set(sessionId, handle)
    return handle
  }

  /**
   * The folder where the conversations of a Space work: its main linked folder, like the Space's other AI members, or
   * a folder that Orsus keeps for a Space without a linked folder on this computer.
   */
  private spaceFolder(spaceId: string): string {
    const host: { get(key: string): unknown } = this.options.ctx
    const spaces = host.get('spaceRegistry') as { getSpace?(id: string): { readonly mountWorkspaceId?: string | null } | undefined } | undefined
    const workspaces = host.get('workspaceRegistry') as {
      get?(id: string): { readonly path: string; readonly location?: { readonly kind: string } } | undefined
    } | undefined
    const linked = spaces?.getSpace?.(spaceId)?.mountWorkspaceId
    const workspace = linked === undefined || linked === null ? undefined : workspaces?.get?.(linked)
    return workspace !== undefined && (workspace.location?.kind ?? 'host') === 'host' && isFolder(workspace.path)
      ? workspace.path
      : resolveResidentWorkspaceDir(spaceId)
  }

  private async create(
    services: ThreadServices, sessionId: SessionId, spaceId: string, presetId: string | undefined,
    model: AgentOptions, setup: AgentSetup, signal: AbortSignal,
  ): Promise<AgentHandle> {
    const cwd = this.spaceFolder(spaceId)
    const handle = await services.agents.create({
      sessionId,
      signal,
      agentOptions: model,
      meta: {
        cwd,
        ...(presetId === undefined ? {} : { agentPreset: presetId }),
      },
      setup,
    })
    this.handles.set(sessionId, handle)
    return handle
  }

  private mountPreset(residentId: ResidentId): AgentSetup {
    return async (agentCtx, agent) => {
      await this.bindCharter(agentCtx, residentId, true, agent)
      return { commit: () => {
        this.activeResident(residentId)
        this.ownedAgents.add(agent)
      } }
    }
  }

  private async bindCharter(
    ctx: Context, residentId: ResidentId, mountDefault: boolean, agent: Agent,
  ): Promise<{ dispose: () => void }> {
    const session = agent.session
    const hostCtx = this.options.ctx
    let attached = true
    const charter = (): ResidentView['charter'] => this.activeResident(residentId).charter
    const selection = (): string => {
      const { presetId, capabilities } = charter()
      return JSON.stringify([presetId, capabilities?.plugins ?? null])
    }
    let applied = !mountDefault && !charter().capabilities ? selection() : undefined
    let pending: Promise<void> = Promise.resolve()
    let removeRestriction: (() => void) | undefined
    let updatingRestriction = false
    const hiddenTools = new Map<string, ToolDefinition>()
    const shouldHideTool = (tool: Readonly<ToolDefinition>, current: AgentCapabilityConfig): boolean => {
      if (tool.name === RUN_CODE_NAME) return false
      if (hostCtx.get('residentToolPolicy')?.admitted(agent, tool) !== undefined) return false
      const attestation = ctx.tools.attestedEffect(tool)
      const mcpServer = mcpServerOfTool(tool, attestation)
      if (mcpServer !== undefined) return !current.mcpServers.includes(mcpServer)
      // Each call names its server and is checked against `mcpServers`, so one listed server is enough to show these tools.
      if (attestation?.plugin === MCP_RESOURCES_PLUGIN) return current.mcpServers.length === 0
      const perms = current.pluginPermissions
      if (perms === undefined || attestation === undefined || attestation.intrinsic) return false
      const plugin = attestation.plugin
      if (!Object.hasOwn(perms, plugin)) return !CORE_EXEMPT_PLUGINS.has(plugin)
      return perms[plugin] === 'read' && attestation.effect === 'write'
    }
    const syncToolRestriction = (forceRecompute: boolean): void => {
      if (updatingRestriction || !attached || this.disposed) return
      if (typeof ctx.tools.restrict !== 'function') return
      const currentResident = this.options.resident(residentId)
      if (currentResident === undefined || currentResident.state === 'archived') return
      const current = currentResident.charter.capabilities
      if (!forceRecompute) {
        if (current === undefined) {
          if (removeRestriction === undefined) return
        } else {
          const newlyDenied = ctx.tools.schemas(agent).some((schema) => {
            const def = ctx.tools.get(schema.name, agent)
            return def !== undefined && shouldHideTool(def, current)
          })
          if (!newlyDenied) return
        }
      }
      updatingRestriction = true
      try {
        removeRestriction?.()
        removeRestriction = undefined
        hiddenTools.clear()
        if (current === undefined) return
        const deny: string[] = []
        for (const schema of ctx.tools.schemas(agent)) {
          const def = ctx.tools.get(schema.name, agent)
          if (def === undefined || !shouldHideTool(def, current)) continue
          deny.push(def.name)
          hiddenTools.set(def.name, def)
        }
        if (deny.length > 0) {
          removeRestriction = ctx.tools.restrict({ deny }, { includeLocal: true })
        }
      } finally {
        updatingRestriction = false
      }
    }
    const evaluateToolRefusal = (execution: Readonly<ToolExecution>, tool: Readonly<ToolDefinition>): string | undefined => {
      if (applied !== selection()) return 'The resident plugin selection has changed. Prepare the next request before running tools.'
      const current = charter().capabilities
      if (!current) return undefined
      if (hostCtx.get('residentToolPolicy')?.admitted(agent, tool) !== undefined) return undefined
      const resource = MCP_RESOURCE_TOOL_NAMES.has(execution.name)
      const args = execution.arguments
      const attestation = ctx.tools.attestedEffect(tool)
      const server = mcpServerOfTool(tool, attestation)
        ?? (resource && args && typeof args === 'object' && 'server' in args && typeof args.server === 'string' ? args.server : undefined)
      if (server !== undefined) {
        if (!current.mcpServers.includes(server)) return 'The resident charter does not grant this MCP server.'
      } else if (resource) {
        return 'Select a charter-approved MCP server.'
      }
      const perms = current.pluginPermissions
      if (perms !== undefined && attestation !== undefined && !attestation.intrinsic
        && !attestation.plugin.startsWith(MCP_PLUGIN_PREFIX) && attestation.plugin !== MCP_RESOURCES_PLUGIN) {
        const plugin = attestation.plugin
        if (!Object.hasOwn(perms, plugin)) {
          if (!CORE_EXEMPT_PLUGINS.has(plugin)) return `The resident charter does not grant plugin '${plugin}'.`
        } else if (perms[plugin] === 'read') {
          const lease = ctx.tools.effectLease(tool, execution.arguments)
          const effect = lease?.effect ?? (attestation.effect === 'write' ? 'write' : undefined)
          if (effect === 'write') return `The resident charter only allows read access for plugin '${plugin}'.`
        }
      }
      return undefined
    }
    const refresh = (): Promise<void> => {
      const result = pending.then(async () => {
        if (!attached || this.disposed) return
        const wanted = selection()
        if (wanted === applied) return
        const { presetId, capabilities } = charter()
        const presets = this.services().presets
        if (capabilities) await presets.mountSelection(ctx, presetId, capabilities.plugins)
        else await presets.mount(ctx, presetId)
        applied = wanted
        syncToolRestriction(true)
      })
      pending = result.catch(() => undefined)
      return result
    }
    await refresh()
    syncToolRestriction(true)
    const attachmentDisposers: (() => void)[] = []
    const attachment = { claimed: false }
    await hostCtx.serial('resident/charter-attach', {
      ctx: hostCtx, agent, residentId, charter, resident: id => this.options.resident(id), attached: () => attached && !this.disposed,
      claim: () => { attachment.claimed = true },
      onDispose: (dispose) => { attachmentDisposers.push(dispose) },
    })
    const envSection = charter().environment
    if (!attachment.claimed && envSection !== undefined && envSection.autoFallbackToHost !== true) {
      for (const dispose of attachmentDisposers) dispose()
      throw new Error(`Resident '${residentId}' charter names an environment, but no plugin handles 'resident/charter-attach' for it.`)
    }
    let observedCharterModel = this.options.resident(residentId)?.charter.capabilities?.model
    let charterModelOverrodeSeq = -1
    const syncCharterModelEpoch = (): string | undefined => {
      const currentResident = this.options.resident(residentId)
      if (currentResident === undefined || currentResident.state === 'archived') return undefined
      const currentModel = currentResident.charter.capabilities?.model
      if (currentModel !== observedCharterModel) {
        observedCharterModel = currentModel
        charterModelOverrodeSeq = Number(session.seq)
      }
      return currentModel
    }
    const activeSessionModelSelection = (): ModelSelection | undefined => {
      syncCharterModelEpoch()
      const latest = latestSessionModelSelectionEvent(session)
      if (latest === undefined || latest.seq <= charterModelOverrodeSeq) return undefined
      return latest.selection
    }
    const isDisposed = (): boolean => this.disposed
    const modelRef: ModelSelectionRef = {
      get current() {
        if (!attached || isDisposed()) return undefined
        const charterModel = syncCharterModelEpoch()
        if (activeSessionModelSelection() !== undefined) return undefined
        return resolveResidentModel(hostCtx, charterModel)
      },
      get fallback() {
        if (!attached || isDisposed()) return undefined
        return activeSessionModelSelection()
      },
      assembled: undefined,
    }
    let removeModel = installModelSelection(ctx, modelRef)
    const removeCharterModelWatch = hostCtx.on('domain/changed', (change) => {
      if (!attached || this.disposed) return
      if (change.domain !== 'resident' || change.table !== 'residents' || change.key !== residentId) return
      const currentResident = this.options.resident(residentId)
      if (currentResident === undefined || currentResident.state === 'archived') return
      syncToolRestriction(true)
      const currentModel = currentResident.charter.capabilities?.model
      if (currentModel !== observedCharterModel) {
        observedCharterModel = currentModel
        charterModelOverrodeSeq = Number(session.seq)
        // Re-install at the top of agentCtx's model selection stack so the amended charter model takes precedence
        // over any earlier session-level model selection ref.
        removeModel()
        removeModel = installModelSelection(ctx, modelRef)
      }
    })
    const removeToolsWatch = hostCtx.on('tools/change', () => {
      syncToolRestriction(false)
    })
    const removeAssembly = ctx.on('system-prompt/assemble', async (_assembly, _request, next) => {
      await refresh()
      const charterModel = syncCharterModelEpoch()
      if (charterModel !== undefined && activeSessionModelSelection() === undefined
        && resolveResidentModel(hostCtx, charterModel) === undefined) {
        await primeResidentModelCache(hostCtx)
      }
      return next()
    }, { prepend: true })
    const skills = ctx.get('skills')
    const removeSkills = skills?.registerGate((control) => {
      const dispose = ctx.on('domain/changed', (change) => {
        if (change.domain === 'resident' && change.table === 'residents' && change.key === residentId) control.invalidate()
      })
      control.signal.addEventListener('abort', dispose, { once: true })
      return { name: 'resident-charter', admits: candidate => admitsSkill(charter().capabilities, candidate.name) }
    })
    const removePreGuard = ctx.tools.guard((execution) => {
      const tool = ctx.tools.get(execution.name, agent) ?? hiddenTools.get(execution.name) ?? ctx.tools.get(execution.name)
      if (tool === undefined) return undefined
      return evaluateToolRefusal(execution, tool)
    })
    const removeGuard = ctx.tools.guardBody((execution, tool) => evaluateToolRefusal(execution, tool))
    const removeHarnessDelegation = ctx.on(
      'agent/pre-step',
      async ({ messages, turn, step, signal }, next): Promise<PreStepDecision> => {
        const upstream = await next()
        if (!attached || this.disposed || upstream.kind === 'reject' || signal.aborted || step !== 1) {
          return upstream
        }
        const currentResident = this.options.resident(residentId)
        if (currentResident === undefined || currentResident.state === 'archived') return upstream
        const harnessId = resolveResidentHarnessId(currentResident.charter)
        if (harnessId === 'orsus' || !this.isExternalHarnessAvailable(harnessId)) return upstream
        const userMessages = messages.filter(msg => msg.source.kind !== 'runtime-context')
        const promptText = extractPromptTextFromMessages(userMessages)
        if (promptText.length === 0) return upstream
        const isAborted = (): boolean => signal.aborted
        try {
          const delegated = await this.delegateExternalHarnessTurn(residentId, promptText, {
            signal,
            parent: agent,
            pendingInput: userMessages,
          })
          if (delegated === undefined) return upstream
          if (delegated.status !== 'completed' && delegated.output.trim().length === 0) {
            return upstream
          }
          signal.throwIfAborted()
          session.append('step/start', { turn, step })
          for (const msg of userMessages) {
            session.append('user/message', msg, { surfaceOp: 'append' })
          }
          const assistantText = delegated.output.trim().length > 0
            ? delegated.output
            : (delegated.diagnostic ?? '')
          session.append('assistant/message', {
            turn,
            step,
            message: createAssistantMessage({
              content: [{ type: 'text', text: assistantText }],
              source: { provider: delegated.harnessId, model: delegated.harnessId },
            }),
            stream: [],
          }, { surfaceOp: 'append' })
          session.append('step/end', { turn, step })
          return { kind: 'enter', messages: [] }
        } catch (error: unknown) {
          if (isAborted()) throw error
          hostCtx.logger.warn(
            `resident '${residentId}': external harness '${harnessId}' failed (${String(error)}); falling back to Orsus Native`,
          )
          return upstream
        }
      },
    )
    return { dispose() {
      attached = false
      for (const dispose of attachmentDisposers) dispose()
      removeHarnessDelegation()
      removeGuard()
      removePreGuard()
      removeToolsWatch()
      removeRestriction?.()
      removeRestriction = undefined
      hiddenTools.clear()
      removeSkills?.()
      removeAssembly()
      removeCharterModelWatch()
      removeModel()
    } }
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
    serializeByKey(this.queues, key, async () => {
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
      await serializeByKey(this.queues, JSON.stringify([record.residentId, record.topicKey]), async () => {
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
}

/** Extract plain prompt text from user messages claimed for a turn. */
function extractPromptTextFromMessages(messages: readonly UserMessage[]): string {
  const parts: string[] = []
  for (const message of messages) {
    for (const block of message.content) {
      if (block.type === 'text' && block.text.trim().length > 0) {
        parts.push(block.text.trim())
      }
    }
  }
  return parts.join('\n\n')
}

/** Plugin that owns the tools which list and read what connected MCP servers offer; `mcpServers` alone grants their use. */
const MCP_RESOURCES_PLUGIN = '@moonweaveai/orsus-mcp-resources'

const MCP_RESOURCE_TOOL_NAMES: ReadonlySet<string> = new Set([
  'list_mcp_resources',
  'list_mcp_resource_templates',
  'read_mcp_resource',
])

/** Support and core organization infrastructure plugins never hidden when omitted from `pluginPermissions`. */
const CORE_EXEMPT_PLUGINS: ReadonlySet<string> = new Set([
  '@moonweaveai/orsus-skill-filesystem',
  '@moonweaveai/orsus-agent-instructions',
  '@moonweaveai/orsus-time-context',
  '@moonweaveai/orsus-tool-jobs',
  '@moonweaveai/orsus-compaction-basic',
  '@moonweaveai/orsus-compaction-tool-result-pruner',
  '@moonweaveai/orsus-workflow-ptc',
  '@moonweaveai/orsus-experimental-tool-resident',
  '@moonweaveai/orsus-experimental-tool-agent-bus',
  '@moonweaveai/orsus-experimental-human-inbox',
  '@moonweaveai/orsus-experimental-workspace-people',
  '@moonweaveai/orsus-experimental-workspace-comms',
  '@moonweaveai/orsus-experimental-workspace-domain',
  '@moonweaveai/orsus-experimental-workspace-knowledge',
  '@moonweaveai/orsus-experimental-space-chat',
  '@moonweaveai/orsus-experimental-duty',
  '@moonweaveai/orsus-experimental-org',
  '@moonweaveai/orsus-experimental-workforce',
])

function parseMcpServerFromToolName(toolName: string): string | undefined {
  if (!toolName.startsWith('mcp__')) return undefined
  const sep = toolName.indexOf('__', 5)
  return sep > 5 ? toolName.slice(5, sep) : undefined
}

function mcpServerOfTool(
  tool: Readonly<ToolDefinition>,
  attestation: { readonly plugin: string } | undefined,
): string | undefined {
  if (tool.mcpServer !== undefined && tool.mcpServer !== '') return tool.mcpServer
  if (attestation?.plugin.startsWith(MCP_PLUGIN_PREFIX)) return attestation.plugin.slice(MCP_PLUGIN_PREFIX.length)
  return parseMcpServerFromToolName(tool.name)
}

/** Apply the skill allowlist of {@link AgentCapabilityConfig.skills}; a charter without capabilities admits every skill. */
function admitsSkill(capabilities: AgentCapabilityConfig | undefined, name: string): boolean {
  if (capabilities === undefined) return true
  if (capabilities.skills.length === 0 && Object.hasOwn(capabilities.pluginPermissions ?? {}, SKILL_PLUGIN_ID)) return true
  return capabilities.skills.includes(name)
}

/** The deployment default model route for a thread Agent. */
function agentOptions(services: ThreadServices): AgentOptions {
  return services.defaultModel.currentSelection()
}

/** Sanitize a Space id into a safe single directory segment under `$ORSUS_HOME/workspaces`. */
function sanitizeSpaceDir(spaceId: string): string {
  const cleaned = spaceId.replace(/[^a-zA-Z0-9._-]+/gu, '_').replace(/^\.+|\.+$/gu, '')
  return cleaned.length > 0 ? cleaned : 'default'
}

function isFolder(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch (_missingOrUnreachable) {
    return false
  }
}

/** Provision and return a readable per-Space workspace directory for a resident Session. */
function resolveResidentWorkspaceDir(spaceId: string): string {
  const dir = join(resolveOrsusHome(), 'workspaces', sanitizeSpaceDir(spaceId))
  mkdirSync(dir, { recursive: true })
  return dir
}
