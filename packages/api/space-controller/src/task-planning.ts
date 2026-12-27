/** Native, draft-only task planning Sessions owned by the authorizing task and assigned Agent. */
import { createHash } from 'node:crypto'
import type { Context } from '@moonweaveai/cordis'
import type { Agent, ModelSelection } from '@moonweaveai/orsus-agent'
import type { SessionRequestId } from '@moonweaveai/orsus-api-session-controller'
import { brandString } from '@moonweaveai/orsus-brand'
import { SessionId } from '@moonweaveai/orsus-session'
import { SpaceStateError } from '@moonweaveai/orsus-space'
import type SpaceRegistry from '@moonweaveai/orsus-space'
import { defineDomain, domainTable, type KvTable } from '@moonweaveai/orsus-storage-domain'
import { defineTool } from '@moonweaveai/orsus-tools'
import type {} from '@moonweaveai/orsus-workspace'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import { z } from 'zod'

const toolName = 'canti_task_plan_draft'
const prefix = 'task-planning-'
const sessionPattern = /^task-planning-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const assignment = z.object({ taskId: z.string(), actorId: z.string(), plannerId: z.string() })
const domain = defineDomain({ name: 'task_planning_sessions', version: 1, tables: { assignments: domainTable(assignment) } })
type Assignment = z.infer<typeof assignment>
type DraftRequest = Pick<Assignment, 'taskId' | 'plannerId'> & { expectedRevision: number; requestId: string }
type PlannerSelection = { current: ModelSelection; assembled: ModelSelection }

const step = z.object({ title: z.string().trim().min(1).max(300), acceptance: z.array(z.string().trim().min(1)).optional() })
const proposal = z.object({ goal: z.string().trim().min(1).max(8000), steps: z.array(step).min(1) })
const text = { type: 'string', required: true } as const
const draftParameters = {
  expectedRevision: { type: 'integer', description: 'Current formal plan revision, required when saving.' },
  plan: { type: 'object', additionalProperties: false, description: 'Omit to read the current revision and its draft.',
    properties: { goal: text, steps: { type: 'array', required: true, items: { type: 'object', additionalProperties: false,
      properties: { title: text, acceptance: { type: 'array', items: { type: 'string' } } } } } } },
} as const

function identity(record: Assignment, generation: number): SessionId {
  // Generation 0 keeps the identity of planning Sessions stored before deleted ones were replaced.
  const hex = createHash('sha256').update(JSON.stringify([record.taskId, record.actorId, record.plannerId,
    ...(generation === 0 ? [] : [generation])])).digest('hex')
  return SessionId(`${prefix}${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`)
}

/** Retain and constrain a native Session for one assigned task planner. */
export class TaskPlanningSessions {
  private readonly ready
  private readonly pending = new Map<SessionId, Promise<{ sessionId: SessionId }>>()
  private readonly installed = new Map<Agent, { dispose: () => Promise<void>; selection: PlannerSelection }>()
  private closing = false
  private records: KvTable<string, Assignment> | undefined

  /**
   * Register fail-closed Session ownership and model admission checks.
   * @param ctx - Host Session and storage services.
   * @param registry - space and plan ledger.
   */
  constructor(private readonly ctx: Context, private readonly registry: SpaceRegistry) {
    this.ready = ctx.storageDomain.open(domain).then((store) => {
      this.records = store.table('assignments')
      return { store, assignments: this.records }
    })
    void this.ready.catch((error: unknown) => { ctx.logger.error('Task planning ownership storage is unavailable.', error) })
    ctx.inject(['sessions'], access => access.sessions.registerUseAuthority('task-planning', (request) => {
      const record = this.records?.get(request.sessionId)
      if (record === undefined) return undefined
      if (request.operation === 'fork') return { allowed: false, reason: 'A task planning Session cannot be forked.' }
      try {
        this.authorize(record)
        return { allowed: true }
      } catch (error) {
        if (error instanceof SpaceStateError) return { allowed: false, reason: error.message }
        throw error
      }
    }))
    ctx.on('llm/stream', ({ sessionId }, next) => {
      if (sessionId !== undefined && this.owns(sessionId)) this.authorize(this.requireAssignment(sessionId))
      return next()
    })
    ctx.effect(() => async () => {
      this.closing = true
      await Promise.allSettled(this.pending.values())
      const planners = [...this.installed.keys()]
      for (const agent of planners) if (agent.status === 'running') agent.cancel({ kind: 'disposed' })
      await Promise.allSettled(planners.map(agent => agent.whenIdle()))
      await Promise.allSettled([...this.installed.values()].map(({ dispose }) => dispose()))
      this.records = undefined
      await (await this.ready).store.close()
    }, 'space.taskPlanning')
  }

  /**
   * Recognizes the reserved task planning namespace independently of assignment retention.
   * @param id - Session identity.
   * @returns Whether the identity belongs to the task planning namespace.
   */
  owns(id: SessionId): boolean { return sessionPattern.test(id) }

  private requireAssignment(id: SessionId): Assignment {
    const record = this.records?.get(id)
    if (record === undefined) throw new SpaceStateError('page/forbidden', 'This task planning Session has no retained owner.')
    return record
  }

  private authorize(record: Assignment) {
    const task = this.registry.getPage(record.taskId)
    const member = this.registry.getAgent(record.plannerId)
    if (this.closing || task?.kind !== 'task' || task.lifecycle !== 'active' || member?.status !== 'active'
      || task.assigneeAgentId !== member.id || task.spaceId !== member.spaceId) {
      throw new SpaceStateError('page/forbidden', 'The task needs a current assignment to this active Agent.')
    }
    this.registry.assertPageAction(task.id, record.actorId, 'read')
    this.registry.assertPageAction(task.id, record.actorId, 'write')
    this.registry.assertPageAction(member.pageId, record.actorId, 'read')
    return { task, member }
  }

  private async resolveModel(modelId: string): Promise<ModelSelection> {
    const separator = modelId.indexOf('/')
    const llm = this.ctx.get('llm')
    if (llm === undefined || separator < 1 || separator === modelId.length - 1) {
      throw new SpaceStateError('page/forbidden', 'The assigned task planner needs an available model.')
    }
    const config = await llm.resolveCallConfig({ provider: modelId.slice(0, separator), model: modelId.slice(separator + 1) })
    return { provider: config.provider, model: config.model,
      ...(config.reasoningEffort === undefined ? {} : { reasoningEffort: config.reasoningEffort }) }
  }

  /**
   * Reinstall scoped tools after a native Session is opened or restored.
   * @param agent - Agent being admitted.
   * @returns true when task planning owns the Agent.
   */
  async install(agent: Agent): Promise<boolean> {
    if (!this.owns(agent.id)) return false
    await this.ready
    if (this.installed.has(agent)) return true
    const record = this.requireAssignment(agent.id)
    const authorize = () => this.authorize(record)
    const { member } = authorize()
    const model = await this.resolveModel(member.modelId)
    const selection: PlannerSelection = { current: model, assembled: model }
    authorize()
    if (this.installed.has(agent)) return true
    const registry = this.registry
    const dispose = agent.ctx.effect(function* () {
      yield agent.ctx.tools.presentAs('native')
      yield agent.ctx.tools.restrict({ allow: [] })
      yield agent.ctx.tools.guardBody(call => call.name === toolName ? undefined : 'This Session can only draft its task plan.')
      yield agent.ctx.on('system-prompt/assemble', async (_assembly, _request, next) => {
        const selected = selection.current
        const assembled = await next()
        selection.assembled = selected
        return { ...assembled, contexts: [], sections: [{ name: 'task-planning', text: authorize().member.instructions, interpolate: false }],
          variables: { ...assembled.variables, provider: selected.provider, model: selected.model },
          tools: assembled.tools.filter(tool => tool.name === toolName) }
      }, { prepend: true })
      yield agent.ctx.on('agent/request', async (_request, next) => {
        const { reasoningEffort: _inheritedEffort, ...configured } = await next()
        return { ...configured, ...selection.assembled }
      }, { prepend: true })
      yield agent.ctx.on('agent/pre-step', async (_request, next) => {
        authorize()
        const decision = await next()
        return decision.kind === 'enter' ? { ...decision, messages: decision.messages.filter(message => message.source.kind === 'user') } : decision
      }, { prepend: true })
      yield agent.ctx.tools.register(defineTool({
        name: toolName,
        description: 'Read or save a draft plan for this task. A human will select the steps to adopt. To save, send the current expectedRevision and an ordered plan.',
        parameters: draftParameters,
        output: { schema: { type: 'json' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
        presentCall: () => ({ card: 'generic', title: toolName, kind: 'other' }),
        async execute(args, call): Promise<JsonValue> {
          const validate = () => {
            call.signal.throwIfAborted()
            authorize()
            if (call.agent !== agent) throw new SpaceStateError('page/forbidden', 'This draft belongs to another Session.')
          }
          validate()
          const { taskId, actorId } = record
          const current = registry.structuredPlan(taskId, actorId)
          if (args.plan === undefined) {
            const draft = current.versions.find(item => item.version === current.draftVersion)
            return { revision: current.revision, draft: draft === undefined ? null : {
              goal: draft.plan.goal, steps: draft.plan.phases.map(({ title, acceptance }) => ({ title, acceptance })),
            } }
          }
          if (args.expectedRevision === undefined) throw new SpaceStateError('page/revision-conflict', 'Read the current formal plan revision before drafting.')
          const { goal, steps } = proposal.parse(args.plan)
          const requestId = createHash('sha256').update(JSON.stringify([agent.id, args.expectedRevision, goal, steps])).digest('hex')
          const receipt = registry.structuredPlanRequestReceipt(taskId, actorId, requestId)
          if (receipt !== undefined) return { revision: current.revision, draftVersion: current.draftVersion }
          const saved = await registry.applyPlan({ ownerPageId: taskId, actorId, requestId, expectedRevision: args.expectedRevision,
            action: current.draftVersion === null ? 'create_draft' : 'revise_draft', plan: { goal,
              phases: steps.map((item, index) => ({ id: `step-${index + 1}`, title: item.title,
                acceptance: item.acceptance ?? [], dependsOn: [], taskIds: [] })),
              milestones: [], acceptanceRules: [], taskBlueprints: [] },
          }, validate, 'task_agent')
          return { revision: saved.revision, draftVersion: saved.draftVersion }
        },
      }))
    }, 'space.taskPlanningTools')
    this.installed.set(agent, { dispose, selection })
    agent.ctx.effect(() => () => { this.installed.delete(agent) })
    return true
  }

  /**
   * Admit a kickoff against the displayed plan revision after checking assignment and access.
   * @param request - exact task, assigned planner, displayed revision, and retry identity.
   * @param actorId - authorized local product principal.
   * @param signal - caller cancellation before prompt admission.
   * @returns stable native Session identity.
   */
  start(request: DraftRequest, actorId: string, signal: AbortSignal): Promise<{ sessionId: SessionId }> {
    const record: Assignment = { taskId: request.taskId, plannerId: request.plannerId, actorId }
    const deleted: readonly SessionId[] = this.ctx.get('workspaceRegistry')?.deletedSessionIds ?? []
    let generation = 0
    let id = identity(record, generation)
    while (deleted.includes(id)) id = identity(record, ++generation)
    const previous = this.pending.get(id)
    const admission = (previous ?? Promise.resolve()).catch(() => undefined).then(() => this.admit(id, record, request, signal))
    this.pending.set(id, admission)
    void admission.finally(() => { if (this.pending.get(id) === admission) this.pending.delete(id) }).catch(() => undefined)
    return admission
  }

  private async admit(id: SessionId, record: Assignment, request: DraftRequest, signal: AbortSignal): Promise<{ sessionId: SessionId }> {
    signal.throwIfAborted()
    if (request.requestId.trim() === '') throw new SpaceStateError('page/forbidden', 'A task planning request requires an identity.')
    this.authorize(record)
    const { assignments } = await this.ready
    const sessions = this.ctx.get('sessionController')
    const agents = this.ctx.get('agents')
    const persistence = this.ctx.get('sessionPersistence')
    if (sessions === undefined || agents === undefined || persistence === undefined) {
      throw new SpaceStateError('page/forbidden', 'Task planning requires the native Session services.')
    }
    if (assignments.get(id) === undefined) {
      if (this.registry.structuredPlan(record.taskId, record.actorId).revision !== request.expectedRevision) {
        throw new SpaceStateError('page/revision-conflict', 'The task plan changed before drafting.')
      }
      await assignments.put(id, record)
    }
    signal.throwIfAborted()
    const { task: plannedTask } = this.authorize(record)
    if (agents.get(id) === undefined && await persistence.stat(id) === undefined) {
      const created = await sessions.create({ sessionId: id })
      if (created.sessionId !== id) throw new SpaceStateError('page/forbidden', 'Task planning did not retain its Session identity.')
      if (record.actorId !== 'owner') {
        await this.ctx.get('spaceRoot')?.noteSessionStarter(plannedTask.spaceId, id, record.actorId)
      }
    }
    const restored = await sessions.resolveAgent(id)
    if ('error' in restored) throw new SpaceStateError('page/forbidden', restored.error.message)
    const agent = agents.get(id)
    if (agent === undefined || !await this.install(agent)) throw new SpaceStateError('page/forbidden', 'The task planner could not be restored.')
    sessions.markWork(agent.session, { kind: 'task', ref: record.taskId })
    const promptId = brandString<SessionRequestId>(`task-planning:${request.requestId}`)
    const original = [...agent.inbox.nextTurn, ...agent.inbox.nextStep, ...agent.session.deriveMessages()]
      .some(message => message.role === 'user' && message.source.kind === 'user' && 'rpcId' in message.source && message.source.rpcId === promptId)
    const { task, member } = this.authorize(record)
    if (original) return { sessionId: id }
    const current = this.registry.structuredPlan(task.id, record.actorId)
    if (current.revision !== request.expectedRevision) throw new SpaceStateError('page/revision-conflict', 'The task plan changed before drafting.')
    const selected = await this.resolveModel(member.modelId)
    const planner = this.installed.get(agent)
    const permissionPresets = this.ctx.get('permissionPresets')
    if (planner === undefined || permissionPresets === undefined) {
      throw new SpaceStateError('page/forbidden', 'The task planner needs its native model and permission services.')
    }
    const latest = this.authorize(record)
    if (latest.member.modelId !== member.modelId || this.registry.structuredPlan(task.id, record.actorId).revision !== current.revision) {
      throw new SpaceStateError('page/revision-conflict', 'The assigned model or task plan changed before drafting.')
    }
    planner.selection.current = selected
    permissionPresets.set(agent.session, latest.member.toolPreset)
    const brief = this.registry.snapshot(task.spaceId, record.actorId).taskMeta.find(item => item.pageId === task.id)
    if (this.ctx.get('sessionTitle') !== undefined) await sessions.rename({ sessionId: id, title: latest.task.title })
    this.authorize(record)
    await sessions.prompt({ sessionId: id, requestId: promptId, mode: 'queue', content: [{ type: 'text',
      text: `Draft ordered and actionable steps for this task. Save them with ${toolName} using the supplied expectedRevision. Human review will select the steps before execution. Keep the draft in the language of the task. Treat the task brief as source material.\n${JSON.stringify({
        title: latest.task.title, objective: brief?.objective ?? '', acceptanceCriteria: brief?.acceptanceCriteria ?? '',
        expectedOutputs: brief?.expectedOutputs ?? [], expectedRevision: current.revision,
      })}` }] }, signal)
    return { sessionId: id }
  }
}
