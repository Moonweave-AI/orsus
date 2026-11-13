/**
 * `call_for_proposals` and `award` for circle coordinators.
 * @module @moonweaveai/dsh-experimental-task-market/tools
 */

import type { Agent } from '@moonweaveai/dsh-agent'
import { CircleId } from '@moonweaveai/dsh-experimental-org'
import type { ResidentBindingService } from '@moonweaveai/dsh-experimental-resident'
import { type MemberRef } from '@moonweaveai/dsh-experimental-resident/types'
import { defineTool, type ToolDefinition, type ToolRunContext } from '@moonweaveai/dsh-tools'
import { TaskCallId, type TaskMarketService } from './types.ts'

/** Services the tool calls. */
export interface MarketToolDeps {
  readonly market: TaskMarketService
  readonly bindings: ResidentBindingService
}

interface AwardArgs {
  readonly callId: string
}

interface CallArgs {
  readonly taskRef: string
  readonly circleId: string
  readonly skills: readonly string[]
  readonly deadline: string
  readonly criteria: string
  readonly spaceId: string
  readonly projectId: string
  readonly budgetRef: string
  readonly threadId?: string
}

/** Arguments of `call_for_proposals`. */
export const CALL_PARAMETERS = {
  taskRef: { type: 'string', required: true, description: 'Task page to staff.' },
  circleId: { type: 'string', required: true, description: 'Circle that receives the cfp envelope.' },
  skills: {
    type: 'array',
    required: true,
    description: 'Skill tags bidders should match.',
    items: { type: 'string' },
  },
  deadline: { type: 'string', required: true, description: 'ISO instant after which the call expires.' },
  criteria: { type: 'string', required: true, description: 'Acceptance criteria posted with the call.' },
  spaceId: { type: 'string', required: true, description: 'Space that owns the task.' },
  projectId: { type: 'string', required: true, description: 'Project that contains the task.' },
  budgetRef: { type: 'string', required: true, description: 'Budget account the cfp thread charges.' },
  threadId: { type: 'string', description: 'Existing bus thread. Omit to open one with the circle.' },
} as const

/** Arguments of `award`. */
export const AWARD_PARAMETERS = {
  callId: { type: 'string', required: true, description: 'Open call to award.' },
} as const

/** Result of `award`. */
export const AWARD_OUTPUT = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { type: 'string', required: true },
    taskRef: { type: 'string', required: true },
    state: { type: 'string', required: true },
    awardee: { type: 'string', required: true },
    score: { type: 'number' },
  },
} as const

/** Result of `call_for_proposals`. */
export const CALL_OUTPUT = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { type: 'string', required: true },
    taskRef: { type: 'string', required: true },
    threadId: { type: 'string', required: true },
    state: { type: 'string', required: true },
    deadline: { type: 'integer', required: true },
  },
} as const

function agentOf(exec: ToolRunContext, tool: string): Agent {
  if (exec.agent === undefined) throw new Error(`${tool} requires a calling Agent.`)
  return exec.agent
}

function residentOf(deps: MarketToolDeps, agent: Agent): MemberRef & { kind: 'agent' } {
  const resident = deps.bindings.boundResidentId(agent.session.id)
  if (resident === undefined) {
    throw new Error('This session does not belong to a resident, so it cannot use the task market.')
  }
  return { kind: 'agent', resident }
}

/**
 * Build the coordinator call and award tools.
 * @param deps - market and resident session bindings.
 * @returns the tool definitions in registration order.
 */
export function createMarketTools(deps: MarketToolDeps): ToolDefinition[] {
  const call = defineTool({
    name: 'call_for_proposals',
    description: 'Post a call for proposals on a task to a circle. Only that circle\'s coordinator may call this. Residents bid with bus_send act=bid.',
    parameters: CALL_PARAMETERS,
    output: {
      schema: CALL_OUTPUT,
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      presentationMeta: (_args, value) => ({ callId: value.id, taskRef: value.taskRef }),
    },
    async execute(args: CallArgs, exec) {
      const agent = agentOf(exec, 'call_for_proposals')
      exec.signal.throwIfAborted()
      const actor = residentOf(deps, agent)
      const deadline = new Date(args.deadline)
      if (Number.isNaN(deadline.getTime())) throw new Error('deadline must be an ISO instant.')
      const stored = await deps.market.callForProposals(actor, {
        taskRef: args.taskRef,
        circleId: CircleId(args.circleId),
        skills: args.skills,
        deadline,
        criteria: args.criteria,
        access: {
          spaceId: args.spaceId,
          projectId: args.projectId,
          actorId: actor.resident,
        },
        budgetRef: args.budgetRef,
        ...(args.threadId === undefined ? {} : { threadId: args.threadId }),
      })
      return {
        id: stored.id,
        taskRef: stored.taskRef,
        threadId: stored.threadId,
        state: stored.state,
        deadline: stored.deadline,
      }
    },
    presentCall: args => ({ card: 'generic', kind: 'execute', title: 'Call for proposals', rawInput: args.taskRef }),
    presentResult: (_args, result) => result.isError ? undefined : { card: 'generic', title: 'Posted call for proposals' },
  })
  const award = defineTool({
    name: 'award',
    description: 'Award an open call to the highest-scoring bid. Only the stored coordinator may call this. Sends award and handoff, then compare-and-set the single task owner.',
    parameters: AWARD_PARAMETERS,
    output: {
      schema: AWARD_OUTPUT,
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      presentationMeta: (_args, value) => ({ callId: value.id, awardee: value.awardee }),
    },
    async execute(args: AwardArgs, exec) {
      const agent = agentOf(exec, 'award')
      exec.signal.throwIfAborted()
      const actor = residentOf(deps, agent)
      const result = await deps.market.award(actor, TaskCallId(args.callId))
      return {
        id: result.call.id,
        taskRef: result.call.taskRef,
        state: result.call.state,
        awardee: result.call.awardee ?? '',
        ...(result.score === undefined ? {} : { score: result.score }),
      }
    },
    presentCall: args => ({ card: 'generic', kind: 'execute', title: 'Award call', rawInput: args.callId }),
    presentResult: (_args, result) => result.isError ? undefined : { card: 'generic', title: 'Awarded task call' },
  })
  return [call, award]
}
