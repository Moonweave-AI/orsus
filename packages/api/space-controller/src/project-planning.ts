/** Native project planning conversations expose draft revisions for human adoption. */
import { z } from 'zod'
import { createHash } from 'node:crypto'
import type { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/cantilune-agent'
import type { SessionRequestId } from '@moonweaveai/cantilune-api-session-controller'
import { brandString } from '@moonweaveai/cantilune-brand'
import type SpaceRegistry from '@moonweaveai/cantilune-space'
import { SpaceStateError } from '@moonweaveai/cantilune-space'
import { structuredPlan, type ProjectOverview, type StructuredPlan, type StructuredPlanState } from '@moonweaveai/cantilune-space/types'
import { defineTool } from '@moonweaveai/cantilune-tools'

const toolName = 'canti_project_plan_draft'

const text = { type: 'string', required: true } as const
const item = { id: { type: 'string', description: 'Retain this identifier when revising an existing item.' },
  title: text, acceptance: { type: 'array', items: { type: 'string' } } } as const
const outline = {
  type: 'object', additionalProperties: false, properties: {
    goal: text,
    milestones: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: {
      ...item, tasks: { type: 'array', required: true, items: { type: 'object', additionalProperties: false,
        properties: { ...item, objective: text } } },
    } } },
  },
} as const
const entry = z.object({ id: z.string().min(1).optional(), title: z.string().min(1), acceptance: z.array(z.string().min(1)).optional() })
const task = entry.extend({ objective: z.string().min(1) })
const proposal = z.object({ goal: z.string().min(1), milestones: z.array(entry.extend({ tasks: z.array(task) })).min(1) })

function localId(kind: string, owner: string, title: string): string {
  return `${kind}-${createHash('sha256').update(JSON.stringify([owner, title])).digest('hex').slice(0, 16)}`
}

function planFromProposal(input: z.infer<typeof proposal>, previous: StructuredPlan | undefined): StructuredPlan {
  const tasks: StructuredPlan['taskBlueprints'] = []
  const milestones = input.milestones.map((milestone) => {
    const retained = previous?.milestones.find(row => milestone.id ? row.id === milestone.id : row.title === milestone.title)
    const id = milestone.id ?? retained?.id ?? localId('milestone', '', milestone.title)
    for (const task of milestone.tasks) {
      const existing = previous?.taskBlueprints.find(row => task.id
        ? row.id === task.id
        : row.milestoneId === id && row.title === task.title)
      tasks.push({ id: task.id ?? existing?.id ?? localId('task', id, task.title), milestoneId: id,
        title: task.title, objective: task.objective, acceptance: task.acceptance ?? existing?.acceptance ?? [] })
    }
    return { ...retained, id, title: milestone.title, acceptance: milestone.acceptance ?? retained?.acceptance ?? [] }
  })
  if (previous !== undefined) {
    tasks.push(...unlinkedBlueprints(previous).filter(item => !tasks.some(task => task.id === item.id)).map(viewBlueprint))
  }
  if (!input.milestones.some(milestone => milestone.tasks.length > 0)) {
    throw new SpaceStateError('page/forbidden', 'Provide at least one actionable task under a milestone.')
  }
  return structuredPlan.parse({ ...previous, goal: input.goal, phases: previous?.phases ?? [], milestones, taskBlueprints: tasks })
}

function unlinkedBlueprints(plan: StructuredPlan): StructuredPlan['taskBlueprints'] {
  return plan.taskBlueprints.filter(task => !plan.milestones.some(milestone => milestone.id === task.milestoneId))
}

function viewBlueprint({ id, title, objective, acceptance }: StructuredPlan['taskBlueprints'][number]) {
  return { id, title, objective, acceptance }
}

function draftView(state: StructuredPlanState) {
  const plan = state.versions.find(row => row.version === (state.draftVersion ?? state.activeVersion))?.plan
  const unlinkedTasks = plan === undefined ? [] : unlinkedBlueprints(plan).map(viewBlueprint)
  return { revision: state.revision, draftVersion: state.draftVersion, activeVersion: state.activeVersion,
    plan: plan === undefined ? null : { goal: plan.goal, milestones: plan.milestones.map(({ id, title, acceptance }) => ({
      id, title, acceptance, tasks: plan.taskBlueprints.filter(row => row.milestoneId === id).map(viewBlueprint),
    })), ...(unlinkedTasks.length === 0 ? {} : { unlinkedTasks }) } }
}

/** Register the selected planner's draft action for this Session, including on restore.
 * @param agent - Native planning Agent.
 * @param registry - Current Space registry.
 * @param projectId - Bound logical project.
 * @param actorId - Authenticated human who assigned this planner.
 * @param authorize - Recheck current assignment and project access before writing.
 */
export function installPlanningTool(
  agent: Agent,
  registry: SpaceRegistry,
  projectId: string,
  actorId: string,
  authorize: () => void,
): void {
  let lastReadRevision: number | undefined
  const { tools } = agent.ctx
  agent.ctx.effect(() => tools.presentAs('native'))
  agent.ctx.effect(() => tools.restrict({ allow: [] }))
  agent.ctx.on('system-prompt/assemble', async (_assembly, _request, next) => {
    const assembled = await next()
    return { ...assembled, tools: assembled.tools.filter(tool => tool.name === toolName) }
  }, { prepend: true })
  agent.ctx.effect(() => tools.guardBody(call => call.name === toolName
    ? undefined : 'This planning Session may only prepare its project draft.'))
  agent.ctx.effect(() => tools.register(defineTool({
    name: toolName,
    description: 'Read the current project plan or save a draft for its owner to review. Only the owner adopts tasks. Pass plan to save or omit it to read. A first draft can be saved directly. Further revisions use the last revision read by this Session.',
    parameters: {
      plan: { ...outline, description: 'Proposed milestones with their actionable tasks nested underneath. Supply a title and an objective for each task.' },
      revision: { type: 'integer', description: 'Expected draft revision. Defaults to the last read revision, or zero for a new plan.' },
    },
    output: { schema: { type: 'json' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    presentCall: () => ({ card: 'generic', title: toolName, kind: 'other' }),
    async execute(args, call) {
      call.signal.throwIfAborted()
      authorize()
      if (call.agent !== agent) throw new SpaceStateError('page/forbidden', 'This project draft belongs to another Session.')
      const current = registry.structuredPlan(projectId, actorId)
      if (args.plan === undefined) {
        lastReadRevision = current.revision
        return draftView(current)
      }
      const revision = args.revision ?? lastReadRevision ?? 0
      const input = proposal.parse(args.plan)
      const digest = createHash('sha256').update(JSON.stringify([agent.id, revision, input])).digest('hex')
      const receipt = registry.structuredPlanRequestReceipt(projectId, actorId, digest)
      if (receipt) return draftView(current)
      const currentVersion = current.draftVersion ?? current.activeVersion
      const previous = current.versions.find(row => row.version === currentVersion)?.plan
      const plan = planFromProposal(input, previous)
      return draftView(await registry.applyPlan({ ownerPageId: projectId, actorId, requestId: digest, expectedRevision: revision,
        action: current.draftVersion === null ? 'create_draft' : 'revise_draft', plan }, authorize))
    },
  })))
}

/** Queue the project brief through ordinary Session admission so the conversation can be continued.
 * @param ctx - Host with native Session controller.
 * @param agent - Project's retained planning agent.
 * @param project - Authorized project brief.
 * @param requestId - Stable kickoff request identity from the creating client.
 */
export async function promptPlanning(ctx: Context, agent: Agent, project: ProjectOverview, requestId: string): Promise<void> {
  if (!requestId.trim()) throw new SpaceStateError('page/forbidden', 'The planning request requires an identity.')
  const sessions = ctx.get('sessionController')
  if (sessions === undefined) throw new SpaceStateError('page/forbidden', 'The native Session controller is required for project planning.')
  await sessions.prompt({ sessionId: agent.id, requestId: brandString<SessionRequestId>(`project-planning:${requestId}`),
    mode: 'queue', content: [{ type: 'text', text: `Design milestones and actionable tasks for the project below. Use only ${toolName}. Call it with a plan object to save the first draft. Write one sentence for the goal. For each milestone, supply its title and a tasks array. Give every task a title and an objective. The Host assigns their identifiers. Save the draft before replying. The project owner will select and adopt the items. Write in the language of the project.\n${JSON.stringify({ title: project.title, description: project.description })}` }] }, new AbortController().signal)
}
