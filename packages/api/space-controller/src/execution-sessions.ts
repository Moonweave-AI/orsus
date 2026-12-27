/** Durable project ownership for native delegated executions. @module orsus-api-space-controller/execution-sessions */
import { randomUUID } from 'node:crypto'
import type { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import { SessionId } from '@moonweaveai/orsus-session'
import { createUserMessage, type UserMessage } from '@moonweaveai/orsus-llm'
import { defineDomain, domainTable } from '@moonweaveai/orsus-storage-domain'
import { SpaceStateError } from '@moonweaveai/orsus-space'
import { z } from 'zod'
import type {} from '@moonweaveai/orsus-subagent'
import { queueHostSubagentPrompt } from '@moonweaveai/orsus-subagent/internal'
import type { SessionPromptRequest, SessionRequestId } from '@moonweaveai/orsus-api-session-controller'
import { brandString } from '@moonweaveai/orsus-brand'
import type {} from '@moonweaveai/orsus-attachment'
import type {} from '@moonweaveai/orsus-client-file-upload'
import type {} from '@moonweaveai/orsus-session-persistence'
import { DisposableOwner } from './disposable-owner.ts'

const ownership = z.object({ key: z.string(), spaceId: z.string(), projectId: z.string(), taskId: z.string(),
  actorId: z.string(), memberId: z.string(), parentSessionId: z.string(), sessionId: z.string(),
  mode: z.enum(['spawn', 'fork']), label: z.string(), phase: z.enum(['reserved', 'running', 'settled', 'interrupted']),
  outcome: z.string().nullable(), error: z.string().nullable(), summary: z.string().nullable().default(null) })
const anchor = z.object({ plannerId: z.string().optional(), sessionId: z.string(), projectId: z.string(), actorId: z.string() })
const domain = defineDomain({ name: 'project_execution_sessions', version: 1,
  tables: { executions: domainTable(ownership), anchors: domainTable(anchor),
    legacy: domainTable(z.object({ seqFrom: z.number(), internal: z.boolean() })) } })
/** Durable identity and navigation ownership; a settled execution is not business acceptance. */
export type ExecutionSession = z.infer<typeof ownership>
/** Trusted launch request; Agent-selected mode never supplies authority. */
export interface ExecutionSessionRequest {
  readonly key: string
  readonly spaceId: string
  readonly projectId: string
  readonly taskId: string
  readonly actorId: string
  readonly memberId: string
  readonly parentSessionId: string | null
  readonly mode: 'spawn' | 'fork'
  readonly label: string
  readonly cwd: string | null
  readonly prepare: (agent: Agent) => Promise<SessionPromptRequest['content']>
}

/** Retains execution identities before native admission and keeps automatic work under a stable project entry. */
export class ExecutionSessions extends DisposableOwner {
  private readonly ready
  private readonly pending = new Map<string, Promise<unknown>>()
  private readonly ancestorGates = new Map<string, { ready: Promise<void>; release: () => void }>()
  private readonly preparations = new Map<string, (agent: Agent) => Promise<SessionPromptRequest['content']>>()

  /** @param ctx - Host services and teardown owner. */
  constructor(private readonly ctx: Context) {
    super()
    const storage = ctx.get('storageDomain')
    if (storage === undefined) throw new Error('Project execution ownership requires domain storage.')
    this.ready = storage.open(domain)
    ctx.on('agent/created', async ({ agent }) => {
      const prepare = this.preparations.get(agent.id)
      if (prepare === undefined) return
      this.assertSessionUse(agent.id)
      const parts = await prepare(agent)
      await this.inject(agent, parts)
    })
    ctx.on('agent/pre-step', async ({ agent, messages, signal }, next) => {
      const gate = this.ancestorGates.get(agent.id)
      const relay = (message: UserMessage): boolean => message.source.kind === 'user' && 'rpcId' in message.source && message.source.rpcId === `canti-ancestor-recovery:${agent.id}`
        && message.content.length === 1 && message.content[0]?.type === 'text' && message.content[0].text === recoveryText(agent.id)
      if (!messages.some(relay)) return next()
      const abort = (): void => gate?.release()
      if (signal.aborted) abort()
      signal.addEventListener('abort', abort, { once: true })
      try { await gate?.ready; signal.throwIfAborted() } finally { signal.removeEventListener('abort', abort) }
      if (messages.every(relay)) return { kind: 'reject' as const }
      const decision = await next()
      return decision.kind === 'enter' ? { ...decision, messages: decision.messages.filter(message => !relay(message)) } : decision
    })
    ctx.on('subagent/start', (info) => { this.observeActivation(info.id, { phase: 'running', outcome: null, error: null }) })
    ctx.on('subagent/end', (info) => { this.observeActivation(info.id, { phase: 'settled', outcome: info.stopReason,
      summary: info.lastAssistantMessage?.filter(part => part.type === 'text').map(part => part.text).join('\n') ?? null }) })
    // Failed initialization remains observable to every caller without an unhandled rejection.
    void this.ready.catch((error: unknown) => { ctx.logger.error('Project execution ownership storage is unavailable.', error) })
    ctx.effect(() => () => this.dispose())
  }

  /** Release owned storage after admitted bookkeeping drains; executions remain native-owned.
   * @returns Once the ownership store is closed. */
  protected async close(): Promise<void> {
    this.closing = true
    for (const gate of this.ancestorGates.values()) gate.release()
    await Promise.allSettled(this.pending.values())
    await (await this.ready).close()
  }

  private observeActivation(sessionId: SessionId, update: Partial<Pick<ExecutionSession, 'phase' | 'outcome' | 'error' | 'summary'>>): void {
    if (this.closing) return
    void this.ready.then(async (store) => {
      if (this.closing) return
      const table = store.table('executions')
      for (const [key, row] of table.entries()) if (row.sessionId === sessionId) {
        await this.serial(`execution:${key}`, async () => {
          if (this.closing) return
          const current = table.get(key)
          if (current !== undefined) await table.put(key, { ...current, ...update })
        })
      }
    }).catch((error: unknown) => { this.ctx.logger.error('Execution outcome could not be retained; inspect the original native Session.', error) })
  }

  private assertSessionUse(id: SessionId): void {
    const denied = this.ctx.get('sessions')?.checkUse(id, 'open')
    if (denied !== undefined) throw new SpaceStateError('forbidden', denied.message)
  }

  private async inject(agent: Agent, parts: SessionPromptRequest['content']): Promise<void> {
    this.assertSessionUse(agent.id)
    if (parts.every(part => part.type === 'text')) {
      agent.inject(createUserMessage({ content: [...parts], source: { kind: 'user' } }))
      return
    }
    const receipts = parts.flatMap(part => part.type === 'file' ? [part.receiptId] : [])
    const admitted = parts.map((part) => {
      if (part.type !== 'file') return part
      const attachment = this.ctx.get('fileUploads')?.resolve(agent, part.receiptId)
      if (attachment === undefined) throw new SpaceStateError('forbidden', 'The execution input file is no longer staged.')
      return { type: 'file' as const, attachment }
    })
    const attachments = this.ctx.get('attachments')
    if (attachments === undefined) throw new Error('Execution inputs require the attachment service.')
    const content = await attachments.admitPromptContent(admitted)
    this.assertSessionUse(agent.id)
    const uploads = this.ctx.get('fileUploads')
    if (receipts.length > 0 && uploads === undefined) throw new Error('Execution files require the upload service.')
    using binding = uploads?.bindPrompt(agent, receipts, brandString<SessionRequestId>(randomUUID()))
    agent.inject(createUserMessage({ content, source: { kind: 'user' } }))
    binding?.commit()
  }

  private requireRuntime() {
    const agents = this.ctx.get('agents'), sessionPersistence = this.ctx.get('sessionPersistence'),
      sessionController = this.ctx.get('sessionController'), subagents = this.ctx.get('subagents')
    if (agents === undefined || sessionPersistence === undefined || sessionController === undefined || subagents === undefined) {
      throw new SpaceStateError('forbidden', 'Project execution requires the native Session and subagent services.')
    }
    return { agents, sessionPersistence, sessionController, subagents }
  }

  private serial<T>(key: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.pending.get(key)
    const result = (previous ?? Promise.resolve()).catch(() => undefined).then(operation)
    this.pending.set(key, result)
    void result.finally(() => { if (this.pending.get(key) === result) this.pending.delete(key) }).catch(() => undefined)
    return result
  }

  private authorize(request: Pick<ExecutionSessionRequest, 'projectId' | 'actorId'> & { taskId?: string }): void {
    if (this.closing) throw new SpaceStateError('forbidden', 'Project execution is shutting down; resume the retained attempt after restart.')
    this.ctx.spaceRegistry.assertPageAction(request.projectId, request.actorId, 'read')
    if (request.taskId !== undefined) this.ctx.spaceRegistry.assertPageAction(request.taskId, request.actorId, 'read')
  }

  /** Read whether this Session is the application's retained project coordinator.
   * @param id - Session being created.
   * @returns Whether it owns a project coordinator identity. */
  async isCoordinator(id: string): Promise<boolean> {
    return [...(await this.ready).table('anchors').entries()].some(([, row]) => row.sessionId === id)
  }

  /** Obtain the stable project coordinator through ordinary Session lifecycle APIs.
   * @param request - Authorized project and directory selection.
   * @returns The project's retained coordinator Agent. */
  coordinator(request: Pick<ExecutionSessionRequest, 'actorId' | 'projectId' | 'taskId' | 'cwd' | 'label'>): Promise<Agent> {
    return this.resolveParent({ ...request, parentSessionId: null })
  }

  /** Resolve the project's planning Session independently of its execution coordinator.
   * @param projectId - Project page.
   * @param actorId - Authenticated project owner.
   * @param plannerId - Selected project agent.
   * @returns Native planning Agent.
   */
  planner(projectId: string, actorId: string, plannerId: string): Promise<Agent> {
    return this.resolveParent({ actorId, projectId, plannerId, cwd: null, label: projectId, parentSessionId: null })
  }

  /** Read the retained planning assignment matching the active project or Session.
   * @param where - Session identity or authenticated project selection.
   * @returns The planning assignment if admitted.
   */
  async planningAssignment(
    where: { sessionId: string } | { projectId: string; actorId: string },
  ): Promise<z.infer<typeof anchor> | undefined> {
    return [...(await this.ready).table('anchors').entries()].map(([, row]) => row).find(row => row.plannerId !== undefined &&
      ('sessionId' in where ? row.sessionId === where.sessionId : row.projectId === where.projectId && row.actorId === where.actorId))
  }

  private async resolveParent(request: Pick<ExecutionSessionRequest, 'actorId' | 'projectId' | 'cwd' | 'label' | 'parentSessionId'> & { taskId?: string; plannerId?: string }): Promise<Agent> {
    this.authorize(request)
    if (request.parentSessionId !== null) return this.restore(request.parentSessionId)
    return this.serial(`anchor:${request.actorId}:${request.projectId}`, async () => {
      const store = await this.ready
      const key = JSON.stringify(request.plannerId === undefined ? [request.actorId, request.projectId] : [request.actorId, request.projectId, 'planning'])
      const record = store.table('anchors').get(key)
      if (record !== undefined && request.plannerId !== record.plannerId) {
        throw new SpaceStateError('page/revision-conflict', 'Another agent owns this project planning Session.')
      }
      const { agents, sessionPersistence, sessionController } = this.requireRuntime()
      const kept = record === undefined ? undefined : SessionId(record.sessionId)
      const usable = kept !== undefined && this.ctx.get('workspaceRegistry')?.deletedSessionIds.includes(kept) !== true
        && (agents.get(kept) !== undefined || await sessionPersistence.stat(kept) !== undefined)
      const work = { kind: 'project' as const, ref: key }
      const id = usable ? kept : sessionController.workSessionIdFor(work)
      // The record precedes creation: 'agent/created' listeners read it to recognize the coordinator.
      await store.table('anchors').put(key, {
        sessionId: id, projectId: request.projectId, actorId: request.actorId,
        ...(request.plannerId === undefined ? {} : { plannerId: request.plannerId }),
      })
      this.authorize(request)
      const project = this.ctx.spaceRegistry.getPage(request.projectId)
      const found = await sessionController.forWork({ ...work, keep: id, title: project?.title ?? request.label,
        ...(request.cwd === null ? {} : { cwd: request.cwd }) })
      if (found.sessionId !== id) throw new SpaceStateError('forbidden', 'The project conversation identity changed during creation.')
      if (found.created && request.actorId !== 'owner' && project !== undefined) {
        await this.ctx.get('spaceRoot')?.noteSessionStarter(project.spaceId, id, request.actorId)
      }
      return this.restore(id)
    })
  }

  /** Restore the recorded parent before accessing a child; never allocate a substitute identity.
   * @param sessionId - Retained local Session identity.
   * @returns the live Agent without admitting a new turn. */
  async restore(sessionId: string): Promise<Agent> {
    const id = SessionId(sessionId)
    this.assertSessionUse(id)
    const resident = this.ctx.get('agents')?.get(id)
    if (resident !== undefined) return resident
    const header = await this.requireRuntime().sessionPersistence.stat(id)
    if (header === undefined) throw new SpaceStateError('page/not-found', 'The retained execution Session is missing; inspect the attempt before retrying.')
    if (header.header.origin === 'subagent') throw new SpaceStateError('forbidden', 'The retained native parent is inactive; resume it through its original parent before continuing this child.')
    const result = await this.requireRuntime().sessionController.resolveAgent(id)
    if ('error' in result) throw new SpaceStateError('forbidden', result.error.message)
    this.assertSessionUse(id)
    const agent = this.requireRuntime().agents.get(id)
    if (agent === undefined) throw new SpaceStateError('forbidden', 'The retained execution Session could not be restored.')
    return agent
  }

  private withParent<T>(sessionId: string, operation: (parent: Agent) => Promise<T>, ancestors = new Set<string>()): Promise<T> {
    if (ancestors.has(sessionId)) throw new SpaceStateError('forbidden', 'The retained native ancestry contains a cycle.')
    const visited = new Set(ancestors).add(sessionId)
    return this.serial(`ancestor:${sessionId}`, async () => {
      const id = SessionId(sessionId)
      this.assertSessionUse(id)
      const runtime = this.requireRuntime()
      const live = runtime.agents.get(id)
      if (live !== undefined) return operation(live)
      const header = (await runtime.sessionPersistence.stat(SessionId(sessionId)))?.header
      if (header === undefined) throw new SpaceStateError('page/not-found', 'A retained ancestor Session is unavailable.')
      if (header.origin !== 'subagent') return operation(await this.restore(sessionId))
      if (header.parentSession === undefined) throw new SpaceStateError('forbidden', 'A native ancestor has no retained parent.')
      return this.withParent(header.parentSession, async (parent) => {
        this.assertSessionUse(id)
        let release!: () => void
        const ready = new Promise<void>((resolve) => { release = resolve })
        const text = recoveryText(sessionId)
        this.ancestorGates.set(sessionId, { ready, release })
        try {
          await queueHostSubagentPrompt(runtime.subagents, parent, SessionId(sessionId), [{ type: 'text', text }],
            { kind: 'user', rpcId: brandString<SessionRequestId>(`canti-ancestor-recovery:${sessionId}`) }, new AbortController().signal)
          this.assertSessionUse(id)
          const restored = runtime.agents.get(id)
          if (restored === undefined) throw new SpaceStateError('forbidden', 'Native ancestor admission did not retain its Agent.')
          return await operation(restored)
        } finally {
          release()
          this.ancestorGates.delete(sessionId)
        }
      }, visited)
    })
  }

  /** Deliver an authorized continuation through the original execution owner.
   * @param sessionId - Existing execution; never replaced on restoration failure.
   * @param message - Logged caller-owned continuation and its durable recovery marker.
   * @param prepare - Optional preparation for a new attempt reusing the same local child.
   */
  async continue(sessionId: string, message: UserMessage, prepare?: ExecutionSessionRequest['prepare']): Promise<void> {
    const id = SessionId(sessionId)
    this.assertSessionUse(id)
    const resident = this.ctx.get('agents')?.get(id)
    const header = resident?.session.header ?? (await this.ctx.get('sessionPersistence')?.stat(id))?.header
    if (header === undefined) throw new SpaceStateError('page/not-found', 'The retained execution Session is missing.')
    this.assertSessionUse(id)
    if (prepare !== undefined) this.preparations.set(id, prepare)
    try {
      if (resident !== undefined && prepare !== undefined) {
        if (resident.status === 'running') throw new SpaceStateError('forbidden', 'The selected execution Session is busy.')
        const parts = await prepare(resident)
        // Reused task inputs use the same attachment admission as fresh executions.
        await this.inject(resident, parts)
      }
      if (header.origin === 'subagent' && header.parentSession !== undefined) {
        await this.withParent(header.parentSession, parent =>
          queueHostSubagentPrompt(
            this.requireRuntime().subagents, parent, id, [...message.content], message.source, new AbortController().signal,
          ))
      } else {
        const agent = await this.restore(sessionId)
        this.assertSessionUse(agent.id)
        agent.followup(message)
      }
    } finally { if (prepare !== undefined) this.preparations.delete(id) }
  }

  /** Launch a local native child exactly once per durable attempt key.
   * @param request - Trusted ownership, Agent-selected provider, and preparation before prompt admission.
   * @returns retained child identity; uncertain prior admission rejects rather than creating a replacement. */
  launch(request: ExecutionSessionRequest): Promise<string> {
    return this.serial(`execution:${request.key}`, async () => {
      const store = await this.ready, table = store.table('executions')
      this.authorize(request)
      const previous = table.get(request.key)
      if (previous !== undefined) {
        if (previous.actorId !== request.actorId || previous.taskId !== request.taskId || previous.projectId !== request.projectId
          || previous.memberId !== request.memberId || previous.mode !== request.mode) {
          throw new SpaceStateError('page/forbidden', 'The execution key belongs to a different dispatch.')
        }
        if (previous.phase === 'reserved' || previous.phase === 'interrupted') {
          throw new SpaceStateError('forbidden', 'The previous dispatch has an uncertain outcome; inspect and resume its retained Session instead of creating another.')
        }
        return previous.sessionId
      }
      if (request.parentSessionId !== null) return this.withParent(request.parentSessionId, parent => this.admit(request, parent))
      return this.admit(request, await this.resolveParent(request))
    })
  }

  private async admit(request: ExecutionSessionRequest, parent: Agent): Promise<string> {
    const table = (await this.ready).table('executions')
    this.authorize(request)
    const record: ExecutionSession = { key: request.key, spaceId: request.spaceId, projectId: request.projectId,
      taskId: request.taskId, actorId: request.actorId, memberId: request.memberId, parentSessionId: parent.id,
      sessionId: randomUUID(), mode: request.mode, label: request.label, phase: 'reserved', outcome: null, error: null, summary: null }
    await table.put(request.key, record)
    this.preparations.set(record.sessionId, async (child) => {
      this.authorize(request)
      const content = await request.prepare(child)
      this.authorize(request)
      return content
    })
    try {
      const maxDepth = this.requireRuntime().subagents.resolveMaxDepth()
      const activation = await this.requireRuntime().subagents.startActivation({ provider: request.mode, label: request.label,
        childId: SessionId(record.sessionId), delivery: request.parentSessionId === null ? 'caller' : 'parent',
        request: { parent, prompt: [{ type: 'text', text: request.label }], ...(request.cwd === null ? {} : { cwd: request.cwd }),
          ...(maxDepth === undefined ? {} : { maxDepth }) }, signal: new AbortController().signal })
      await table.put(request.key, { ...record, phase: 'running' })
      void activation.result.catch((error: unknown) => { this.ctx.logger.error('Native execution failed; its retained Session identifies the attempt.', error) })
      return record.sessionId
    } catch (error) {
      await table.put(request.key, { ...record, phase: 'interrupted', error: String(error) })
      throw error
    } finally { this.preparations.delete(record.sessionId) }
  }

  /** Classify a ledger-owned legacy Session without rewriting its released header.
   * @param sessionId - Session already authorized by the caller's project ledger query.
   * @param seqFrom - First execution's retained start position.
   * @returns Whether the execution began before any user conversation existed.
   */
  async legacyExecution(sessionId: string, seqFrom: number): Promise<boolean> {
    const cache = (await this.ready).table('legacy'), previous = cache.get(sessionId)
    if (previous?.seqFrom === seqFrom) return previous.internal
    const persistence = this.ctx.get('sessionPersistence')
    if (persistence === undefined || await persistence.stat(SessionId(sessionId)) === undefined) return false
    await using handle = await persistence.open(SessionId(sessionId), 'read')
    const { events } = await handle.read(0, seqFrom)
    if (events.length < seqFrom) return false
    const internal = !events.some((event) => {
      const messages = event.type === 'user/message' ? [event.data]
        : event.type === 'agent/inbox/spliced' ? event.data.inserted : []
      return messages.some(message => message.source.kind === 'user')
    })
    await cache.put(sessionId, { seqFrom, internal })
    return internal
  }

  /** Read authorized execution ownership without loading transcripts.
   * @param actorId - Current viewer.
   * @returns readable internal executions, including retained failures. */
  async list(actorId: string): Promise<ExecutionSession[]> {
    const store = await this.ready
    return [...store.table('executions').entries()].map(([, value]) => value).filter((value) => {
      if (value.actorId !== actorId) return false
      try { this.authorize(value); return true } catch (error) {
        if (error instanceof SpaceStateError && (error.code === 'page/not-found' || error.code === 'page/forbidden')) return false
        throw error
      }
    })
  }
}

function recoveryText(sessionId: string): string {
  return `Orsus recovery relay ${sessionId}: retain this native ancestor while its existing descendant receives a continuation.`
}
