/**
 * `call_for_proposals` and `award` for circle coordinators.
 * @module @moonweaveai/dsh-experimental-task-market/tools
 */

import { z } from 'zod'
import type { Agent } from '@moonweaveai/dsh-agent'
import { CircleId } from '@moonweaveai/dsh-experimental-org'
import type { ResidentBindingService } from '@moonweaveai/dsh-experimental-resident'
import { type MemberRef } from '@moonweaveai/dsh-experimental-resident/types'
import { defineTool, type ToolDefinition, type ToolRunContext } from '@moonweaveai/dsh-tools'
import { TaskMarketInvalid, TaskMarketNoAgent, TaskMarketNotResident } from './errors.ts'
import { BID_FORMAT } from './schema.ts'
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
    description: 'Array of unique nonempty skill strings, for example ["typescript"]. Empty array accepts any skills.',
    items: { type: 'string' },
  },
  deadline: { type: 'string', required: true, description: 'Future ISO 8601 UTC instant, for example 2026-12-01T00:00:00.000Z.' },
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
    notificationFailure: { type: 'string' },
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
  if (exec.agent === undefined) throw new TaskMarketNoAgent(tool)
  return exec.agent
}

function residentOf(deps: MarketToolDeps, agent: Agent): MemberRef & { kind: 'agent' } {
  const resident = deps.bindings.boundResidentId(agent.session.id)
  if (resident === undefined) {
    throw new TaskMarketNotResident()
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
    description: 'Post a call for proposals on a task to a circle. Only that circle\'s coordinator may call this. ' + BID_FORMAT,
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
      if (!z.iso.datetime().safeParse(args.deadline).success) throw new TaskMarketInvalid('deadline must be an ISO 8601 UTC instant')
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
    description: 'Assign the task owner to the highest-scoring bid, then send award and handoff. You must be the stored and current circle coordinator. Next, monitor delivery and request work against the call criteria. no-bids: wait for bids; not-coordinator: ask the current coordinator; call-not-found: check callId; call-not-open: inspect the completed call; call-failed: ownership is unconfirmed, inspect the task owner and failure reason before opening another call; closed: ask the host to restart the market; no-agent or not-resident: use a resident-bound Session. notificationFailure means ownership succeeded but delivery is unconfirmed: inspect the thread and contact the awardee without awarding again.',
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
        ...(result.notificationFailure === undefined ? {} : { notificationFailure: result.notificationFailure }),
      }
    },
    presentCall: args => ({ card: 'generic', kind: 'execute', title: 'Award call', rawInput: args.callId }),
    presentResult: (_args, result) => result.isError ? undefined : { card: 'generic', title: 'Awarded task call' },
  })
  return [call, award]
}
