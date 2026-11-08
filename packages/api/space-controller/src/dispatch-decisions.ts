/** Agent-authored dispatch choices stored independently of task attempts. */
import { createHash } from 'node:crypto'
import type { Agent } from '@moonweaveai/dsh-agent'
import type { Context } from '@moonweaveai/cordis'
import { defineTool, RUN_CODE_NAME } from '@moonweaveai/dsh-tools'
import { brandString } from '@moonweaveai/dsh-brand'
import type { SessionRequestId } from '@moonweaveai/dsh-api-session-controller'
import { defineDomain, domainTable } from '@moonweaveai/dsh-storage-domain'
import { SpaceStateError } from '@moonweaveai/dsh-space'
import { z } from 'zod'
import type { ExecutionSessions, ExecutionSessionRequest } from './execution-sessions.ts'

const reason = z.string().trim().min(1)
const choice = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('spawn'), sessionId: z.null(), reason }),
  z.object({ mode: z.literal('fork'), sessionId: z.null(), reason }),
  z.object({ mode: z.literal('reuse'), sessionId: z.string().min(1), reason }),
])
const record = z.object({ digest: z.string(), coordinatorId: z.string(), prompt: z.string(),
  phase: z.enum(['reserved', 'prompted', 'decided']), choice: choice.nullable() })
const domain = defineDomain({ name: 'project_dispatch_decisions', version: 1, tables: { decisions: domainTable(record) } })
/** An Agent's retained selection; an ordinary runtime default is not a decision. */
export type DispatchChoice = z.infer<typeof choice>
/** Ready-node information and current permission revalidation supplied by the project owner. */
export interface DispatchDecisionRequest extends Omit<ExecutionSessionRequest, 'mode' | 'prepare'> {
  readonly context: string
  readonly authorize: () => void
}

/** Uses a retained project Agent and a scoped tool, without bypassing the Agent loop. */
export class DispatchDecisions {
  private readonly ready
  private readonly pending = new Map<string, Promise<DispatchChoice>>()
  private shutdown: Promise<void> | undefined
  private closing = false
  private readonly active = new Set<Agent>()

  /** @param ctx - Domain storage and native Agent services.
   * @param sessions - Existing project/native Session adapter.
   * @param timeoutMs - Configured maximum time for one decision turn. */
  constructor(private readonly ctx: Context, private readonly sessions: ExecutionSessions, private readonly timeoutMs: number) {
    this.ready = ctx.storageDomain.open(domain)
    void this.ready.catch((error: unknown) => { ctx.logger.error('Project dispatch decisions could not be opened.', error) })
    ctx.effect(() => () => this.dispose())
  }

  /** Stop owned coordination turns, drain their bookkeeping and release storage.
   * @returns Once the decision store is closed; retained decisions remain recoverable. */
  dispose(): Promise<void> {
    this.shutdown ??= this.close()
    return this.shutdown
  }

  private async close(): Promise<void> {
    this.closing = true
    for (const agent of this.active) agent.cancel({ kind: 'hook', reason: 'Project decision plugin is unloading' })
    await Promise.allSettled(this.pending.values())
    await (await this.ready).close()
  }

  /** Ask the project Agent to choose a ready node's execution method, or reuse its retained decision.
   * @param request - Trusted task identity, bounded context and current authorization.
   * @returns A durable Agent choice; missing, conflicting or uncertain choices reject without dispatch. */
  decide(request: DispatchDecisionRequest): Promise<DispatchChoice> {
    const lane = JSON.stringify([request.actorId, request.projectId])
    const previous = this.pending.get(lane)
    const result = (previous ?? Promise.resolve()).catch(() => undefined).then(() => this.run(request))
    this.pending.set(lane, result)
    void result.finally(() => { if (this.pending.get(lane) === result) this.pending.delete(lane) }).catch(() => undefined)
    return result
  }

  private async run(request: DispatchDecisionRequest): Promise<DispatchChoice> {
    if (this.closing) throw new SpaceStateError('forbidden', 'Project dispatch is shutting down.')
    request.authorize()
    const table = (await this.ready).table('decisions')
    const digest = createHash('sha256').update(JSON.stringify([request.actorId, request.projectId, request.taskId, request.memberId, request.context])).digest('hex')
    const retained = table.get(request.key)
    if (retained !== undefined && retained.digest !== digest) throw new SpaceStateError('page/revision-conflict', 'The retained dispatch decision does not match the current node, member or inputs.')
    if (retained?.choice !== null && retained?.choice !== undefined) return retained.choice
    let release!: () => void
    const setup = new Promise<void>((resolve) => { release = resolve })
    const removeGate = this.ctx.on('agent/pre-step', async ({ agent }, next) => {
      if (await this.sessions.isCoordinator(agent.id)) await setup
      return next()
    })
    try { return await this.runReady(request, digest, retained, () => { release(); removeGate() }) }
    finally { release(); removeGate() }
  }

  private async runReady(request: DispatchDecisionRequest, digest: string, retained: z.infer<typeof record> | undefined,
    releaseSetup: () => void): Promise<DispatchChoice> {
    const store = await this.ready, table = store.table('decisions')
    const coordinator = await this.sessions.coordinator(request)
    request.authorize()
    if (retained !== undefined && retained.coordinatorId !== coordinator.id) throw new SpaceStateError('page/revision-conflict', 'The retained coordinator identity changed.')
    const candidates = (await this.sessions.list(request.actorId)).filter((row) => {
      if (row.projectId !== request.projectId || row.memberId !== request.memberId || row.phase !== 'settled' || !row.key.startsWith('task:')) return false
      try { this.ctx.spaceRegistry.assertTaskSession(row.sessionId, request.memberId, request.actorId); return true }
      catch (error) { if (error instanceof SpaceStateError) return false; throw error }
    })
    const subagents = this.ctx.get('subagents')
    if (subagents === undefined) throw new SpaceStateError('forbidden', 'Native subagent providers are unavailable for this project.')
    const available = subagents.list().filter(name => name === 'spawn' || name === 'fork')
    const prompt = retained?.prompt ?? `Choose the execution method for this ready Cantilune project node. Call canti_dispatch_decide exactly once with the exact requestId below. Do not perform the task in this coordination turn.\nRequest: ${request.key}\n${request.context}\nChoose spawn for independent fresh context, fork when the initiating parent's completed context is useful, or reuse a compatible retained member Session. Available new-child providers: ${available.join(', ')}. There is no default; justify the choice from this node's needs. Reuse candidates: ${JSON.stringify(candidates.map(row => ({ sessionId: row.sessionId, taskId: row.taskId, label: row.label })))}.`
    if (retained === undefined) {
      retained = { digest, coordinatorId: coordinator.id, prompt, phase: 'reserved', choice: null }
      const reservation = retained
      await store.transaction((transaction) => {
        const decisions = transaction.table('decisions')
        if (decisions.get(request.key) !== undefined) throw new SpaceStateError('page/revision-conflict', 'Another coordinator already reserved this decision.')
        decisions.put(request.key, reservation)
      })
    }
    const tools = coordinator.ctx.tools
    const removeTool = tools.register(defineTool({ name: 'canti_dispatch_decide',
      description: 'Persist the execution method for the pending project node. Choose deliberately; this does not execute or accept the task.',
      parameters: { requestId: { type: 'string', required: true, description: 'Exact coordination request identifier.' }, mode: { type: 'string', enum: ['spawn', 'fork', 'reuse'], required: true },
        sessionId: { type: 'string', description: 'Required only for reuse; select an offered compatible member Session.' },
        reason: { type: 'string', required: true } },
      output: { schema: { type: 'json' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
      presentCall: () => ({ card: 'generic', title: 'Project dispatch decision', kind: 'other' }),
      async execute(args, call) {
        call.signal.throwIfAborted(); request.authorize()
        if (args.requestId !== request.key) throw new SpaceStateError('page/revision-conflict', 'This tool call belongs to another dispatch request.')
        if (call.agent !== coordinator) throw new SpaceStateError('page/forbidden', 'This decision belongs to another coordinator.')
        const selected = choice.parse({ mode: args.mode, sessionId: args.sessionId ?? null, reason: args.reason })
        if (selected.mode !== 'reuse' && !available.includes(selected.mode)) throw new SpaceStateError('forbidden', 'The selected native provider is not installed.')
        if (selected.mode === 'reuse' && !candidates.some(row => row.sessionId === selected.sessionId)) {
          throw new SpaceStateError('page/forbidden', 'Select an offered Session for reuse, or omit sessionId for a new child.')
        }
        await store.transaction((transaction) => {
          request.authorize()
          const decisions = transaction.table('decisions'), current = decisions.get(request.key)
          if (current === undefined) throw new SpaceStateError('page/not-found', 'The pending dispatch decision is unavailable.')
          if (current.choice !== null && JSON.stringify(current.choice) !== JSON.stringify(selected)) {
            throw new SpaceStateError('page/revision-conflict', 'A different dispatch decision is already retained.')
          }
          decisions.put(request.key, { ...current, phase: 'decided', choice: selected })
        })
        return { ...selected, recorded: true }
      } }))
    const removeRestriction = tools.restrict({ allow: [] })
    const removeGuard = this.ctx.on('tools/execute', async (call, next) => {
      if (call.agent === coordinator && call.name !== 'canti_dispatch_decide' && call.name !== RUN_CODE_NAME) {
        throw new SpaceStateError('page/forbidden', 'A coordination turn can only record its dispatch decision.')
      }
      return next()
    })
    const stopAfterDecision = this.ctx.on('agent/pre-step', async ({ agent }, next) => {
      if (agent === coordinator && table.get(request.key)?.choice != null) return { kind: 'reject' as const }
      return next()
    })
    this.active.add(coordinator)
    releaseSetup()
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      if (retained.phase === 'reserved') {
        if (table.get(request.key)?.phase !== 'reserved') throw new SpaceStateError('page/revision-conflict', 'Dispatch admission changed.')
        await table.put(request.key, { ...retained, phase: 'prompted' })
      }
      const controller = this.ctx.get('sessionController')
      if (controller === undefined) throw new SpaceStateError('forbidden', 'Project coordination requires the Session prompt service.')
      await controller.prompt({ sessionId: coordinator.id, requestId: brandString<SessionRequestId>(`project-decision:${request.key}`),
        mode: 'queue', content: [{ type: 'text', text: prompt }] }, new AbortController().signal)
      await Promise.race([coordinator.whenIdle(), new Promise<never>((_, reject) => {
        timer = setTimeout(() => { coordinator.cancel({ kind: 'hook', reason: 'Project dispatch decision deadline' })
          reject(new SpaceStateError('forbidden', 'The project Agent did not decide before the deadline; no node was dispatched.')) }, this.timeoutMs)
      })])
      request.authorize()
      const decided = table.get(request.key)?.choice
      if (decided == null) throw new SpaceStateError('forbidden', 'The project Agent ended without a durable dispatch decision; inspect its coordinator Session. No default was selected.')
      return decided
    } finally {
      if (timer !== undefined) clearTimeout(timer)
      this.active.delete(coordinator)
      stopAfterDecision(); removeGuard(); removeRestriction(); removeTool()
    }
  }
}
