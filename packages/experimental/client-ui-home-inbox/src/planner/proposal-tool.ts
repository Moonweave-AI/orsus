/** Scoped calendar proposals for the human who authorized a native Space Agent. */
import { randomUUID } from 'node:crypto'
import type { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/dsh-agent'
import type {} from '@moonweaveai/dsh-tools'
import type { PlannerBlockDomain } from './block-storage.ts'
import { canonicalInstant } from './schedule.ts'
import { PlannerBlockId } from './types.ts'

const AUTHORITY_CHANGES = new Set(['work-set', 'run-session', 'run-phase', 'agent-saved', 'agent-status-changed', 'agent-deleted', 'member', 'member-role', 'space-archived', 'space-deleted', 'space-restored'])

interface Audience {
  readonly spaceId: string
  readonly principalId: string
  readonly workSetId: string
  readonly agentId: string
}

function audience(registry: Context['spaceRegistry'], agent: Agent): Audience | undefined {
  const run = registry.getSessionRun(agent.id)
  if (run !== undefined && (run.phase !== 'running' || run.endedAt !== null)) return undefined
  const work = run === undefined ? registry.getSessionWorkSet(agent.id) : registry.getRunWorkSet(run.id)
  if (work === undefined || work.authorizedBy === null || work.aiMemberId === null || work.purpose === 'mention') return undefined
  const space = registry.getSpace(work.spaceId)
  if (space?.lifecycle !== 'active' || space.archived) return undefined
  const source = registry.getAgent(work.aiMemberId)
  if (source?.spaceId !== work.spaceId || source.status !== 'active') return undefined
  const recipient = registry.getPrincipal(work.authorizedBy)
  if (recipient?.kind !== 'local-user' && recipient?.kind !== 'account') return undefined
  if (!registry.listMembers(work.spaceId).some(member => member.principalId === recipient.id)) return undefined
  return { spaceId: work.spaceId, principalId: recipient.id, workSetId: work.id, agentId: source.id }
}

function sameAudience(left: Audience, right: Audience): boolean {
  return left.spaceId === right.spaceId && left.principalId === right.principalId
    && left.workSetId === right.workSetId && left.agentId === right.agentId
}

/**
 * Expose the proposal tool only in live scopes with an authorized Space Agent. A proposal never changes the linked task.
 * @param ctx - Host context with native Space authority, live Agents, and the tool runtime.
 * @param blocks - member-scoped calendar storage.
 * @returns after the scoped tool registration is active.
 */
export async function registerPlannerProposalTool(ctx: Context, blocks: PlannerBlockDomain): Promise<void> {
  const { defineTool } = await import('@moonweaveai/dsh-tools')
  const registry = ctx.spaceRegistry
  const installed = new Map<Agent, () => void>()
  const remove = (agent: Agent): void => {
    installed.get(agent)?.()
    installed.delete(agent)
  }
  const refreshAgent = (agent: Agent): void => {
    if (audience(registry, agent) === undefined) { remove(agent); return }
    const runtime = agent.ctx.get('tools')
    if (runtime === undefined || installed.has(agent)) return
    const dispose = runtime.register(defineTool({
      name: 'planner_propose_block',
      description: 'Suggest a calendar time block for a delegated task. The human who authorized this Space work set can accept or ignore it in Planner.',
      parameters: {
        task_id: { type: 'string', required: true, description: 'The delegated task page id.' },
        title: { type: 'string', required: true, description: 'A short description of the task activity.' },
        start: { type: 'string', required: true, description: 'Start as an ISO-8601 UTC instant ending in Z.' },
        end: { type: 'string', required: true, description: 'End as an ISO-8601 UTC instant ending in Z.' },
      },
      output: {
        schema: { type: 'string' },
        render: (_args, id) => [{ type: 'text', text: `Planner proposal ${id} is waiting for the work set’s authorizer.` }],
      },
      async execute(args, execution) {
        execution.signal.throwIfAborted()
        const owner = audience(registry, agent)
        if (execution.agent !== agent || ctx.agents.get(agent.id) !== agent || owner === undefined) throw new Error('A verified Space work set is required.')
        const title = args.title.trim()
        const start = canonicalInstant(args.start)
        const end = canonicalInstant(args.end)
        if (title === '' || start === undefined || end === undefined || Date.parse(end) <= Date.parse(start)) {
          throw new Error('Supply a title and a valid start and end in UTC.')
        }
        const id = PlannerBlockId(randomUUID())
        return await blocks.transaction((transaction) => {
          execution.signal.throwIfAborted()
          const current = audience(registry, agent)
          if (ctx.agents.get(agent.id) !== agent || current === undefined || !sameAudience(owner, current)) throw new Error('The Space work set changed.')
          registry.assertWorkSetPage(current.workSetId, args.task_id, 'write')
          const snapshot = registry.snapshot(current.spaceId, current.principalId)
          const task = snapshot.pages.find(page => page.id === args.task_id && page.kind === 'task' && page.lifecycle === 'active'
            && page.status !== 'draft' && page.status !== 'done' && page.status !== 'cancelled')
          const taskMeta = snapshot.taskMeta.find(row => row.pageId === args.task_id)
          if (task === undefined || taskMeta?.verificationFor != null) throw new Error('Select a delegated active task.')
          transaction.table('blocks').put(id, {
            id, title, start, end, kind: 'proposal', taskId: task.id, proposedBy: current.agentId,
            spaceId: current.spaceId, principalId: current.principalId, revision: 1,
          })
          return id
        })
      },
    }))
    installed.set(agent, dispose)
  }
  const refresh = (): void => {
    for (const agent of ctx.agents.list()) refreshAgent(agent)
  }
  ctx.effect(() => () => {
    for (const agent of installed.keys()) remove(agent)
  }, 'planner: scoped proposal tools')
  ctx.on('agent/created', ({ agent }) => { refreshAgent(agent) })
  ctx.on('agent/disposed', ({ agent }) => { remove(agent) })
  ctx.on('space/changed', ({ reason }) => { if (AUTHORITY_CHANGES.has(reason)) refresh() })
  refresh()
}
