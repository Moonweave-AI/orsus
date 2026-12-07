/**
 * `bus_send`, `bus_thread_read`, and `bus_list_threads`.
 * @module @moonweaveai/cantilune-experimental-tool-agent-bus/tools
 */

import type { Agent } from '@moonweaveai/cantilune-agent'
import type { AgentBusService, BusAct, BusPriority, BusRef, BusTarget, SendReceipt } from '@moonweaveai/cantilune-experimental-agent-bus'
import { CircleId, ThreadId } from '@moonweaveai/cantilune-experimental-agent-bus'
import { ResidentId, type MemberRef } from '@moonweaveai/cantilune-experimental-resident/types'
import type { ResidentBindingService } from '@moonweaveai/cantilune-experimental-resident'
import { defineTool, type ToolDefinition, type ToolRunContext } from '@moonweaveai/cantilune-tools'
import { LIST_OUTPUT, LIST_PARAMETERS, READ_OUTPUT, READ_PARAMETERS, SEND_OUTPUT, SEND_PARAMETERS } from './schemas.ts'

/** Services the tools call. */
export interface BusToolDeps {
  readonly bus: AgentBusService
  readonly bindings: ResidentBindingService
}

interface TargetArg { readonly kind: 'agent' | 'human' | 'circle'; readonly id: string }
interface SendArgs {
  readonly to: TargetArg
  readonly act: BusAct
  readonly content: string
  readonly refs?: readonly BusRef[]
  readonly deadline?: string
  readonly priority?: BusPriority
}

function agentOf(exec: ToolRunContext): Agent {
  if (exec.agent === undefined) throw new Error('Bus tools require a calling Agent.')
  return exec.agent
}

function residentOf(deps: BusToolDeps, agent: Agent): MemberRef & { kind: 'agent' } {
  const resident = deps.bindings.boundResidentId(agent.session.id)
  if (resident === undefined) throw new Error('This session does not belong to a resident, so it cannot use the bus.')
  return { kind: 'agent', resident }
}

function targetOf(to: TargetArg): BusTarget {
  if (to.id.trim().length === 0) throw new Error('to.id must not be empty.')
  if (to.kind === 'agent') return { kind: 'agent', resident: ResidentId(to.id) }
  if (to.kind === 'human') return { kind: 'human', principal: to.id }
  return { kind: 'circle', id: CircleId(to.id) }
}

/**
 * Topic stored for a thread the tool opens. The first line, at most 80 characters.
 * @param content - envelope text. A blank value becomes `bus`.
 * @returns the stored topic.
 */
export function topicFrom(content: string): string {
  const first = content.split('\n')[0]
  /* v8 ignore next -- String.split returns at least one element */
  const line = first === undefined ? '' : first
  const topic = line.trim().slice(0, 80)
  return topic.length > 0 ? topic : 'bus'
}

function memberJson(member: MemberRef): { kind: 'agent' | 'human'; id: string } {
  return member.kind === 'human'
    ? { kind: 'human', id: member.principal }
    : { kind: 'agent', id: member.resident }
}

function sendResult(receipt: SendReceipt): {
  disposition: 'delivered' | 'escalated'
  threadId: string
  envelopeId: string
  hop: number
  act: string
  target?: { kind: 'agent' | 'human'; id: string }
} {
  const base = {
    disposition: receipt.disposition,
    threadId: receipt.envelope.threadId,
    envelopeId: receipt.envelope.id,
    hop: receipt.envelope.hop,
    act: receipt.envelope.act,
  }
  return receipt.disposition === 'escalated' ? { ...base, target: memberJson(receipt.target) } : base
}

/**
 * Build the three bus tools.
 * @param deps - bus service and resident session bindings.
 * @returns tool definitions in registration order.
 */
export function createBusTools(deps: BusToolDeps): ToolDefinition[] {
  const send = defineTool({
    name: 'bus_send',
    description: 'Send a message on the agent bus. The bus sets the sender, hop, and cause. Do not try to set them. A reply stays on the thread that delivered the current envelope.',
    parameters: SEND_PARAMETERS,
    output: {
      schema: SEND_OUTPUT,
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      presentationMeta: (_args, value) => ({ envelopeId: value.envelopeId, disposition: value.disposition }),
    },
    async execute(args: SendArgs, exec) {
      const agent = agentOf(exec)
      exec.signal.throwIfAborted()
      const sender = residentOf(deps, agent)
      const draft = {
        to: targetOf(args.to),
        act: args.act,
        content: args.content,
        ...(args.refs === undefined ? {} : { refs: args.refs }),
        ...(args.deadline === undefined ? {} : { deadline: args.deadline }),
        ...(args.priority === undefined ? {} : { priority: args.priority }),
      }
      const origin = agent.session.id
      const cause = deps.bus.triggering(origin, sender)
      const threadId = cause?.threadId ?? (await deps.bus.openThread(sender, {
        topic: topicFrom(args.content),
        participants: [sender, draft.to],
        budgetRef: `resident:${sender.resident}`,
      })).id
      return sendResult(await deps.bus.send(sender, { ...draft, threadId }, origin))
    },
    presentCall: args => ({ card: 'generic', kind: 'execute', title: `Bus ${args.act}` }),
    presentResult: (_args, result) => result.isError ? undefined : { card: 'generic', title: 'Bus envelope' },
  })

  const read = defineTool({
    name: 'bus_thread_read',
    description: 'Read one agent-bus thread you participate in, oldest envelope first.',
    parameters: READ_PARAMETERS,
    output: {
      schema: READ_OUTPUT,
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    isConcurrencySafe: () => true,
    execute(args, exec) {
      const sender = residentOf(deps, agentOf(exec))
      exec.signal.throwIfAborted()
      const transcript = deps.bus.read(ThreadId(args.threadId), sender)
      return Promise.resolve({
        thread: {
          id: transcript.thread.id,
          topic: transcript.thread.topic,
          state: transcript.thread.state,
          tokensUsed: transcript.thread.tokensUsed,
          participants: transcript.thread.participants.map(memberJson),
        },
        envelopes: transcript.envelopes.map(envelope => ({
          id: envelope.id,
          from: memberJson(envelope.from),
          act: envelope.act,
          content: envelope.content,
          trust: envelope.trust ?? 'untrusted',
          hop: envelope.hop,
          createdAt: envelope.createdAt,
        })),
      })
    },
    presentCall: () => ({ card: 'generic', kind: 'read', title: 'Read bus thread' }),
    presentResult: (_args, result) => result.isError ? undefined : { card: 'generic', title: 'Bus thread' },
  })

  const list = defineTool({
    name: 'bus_list_threads',
    description: 'List agent-bus threads you participate in, newest first.',
    parameters: LIST_PARAMETERS,
    output: {
      schema: LIST_OUTPUT,
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    isConcurrencySafe: () => true,
    execute(_args, exec) {
      const sender = residentOf(deps, agentOf(exec))
      exec.signal.throwIfAborted()
      return Promise.resolve({
        threads: deps.bus.threads(sender).map(thread => ({
          id: thread.id,
          topic: thread.topic,
          state: thread.state,
          tokensUsed: thread.tokensUsed,
        })),
      })
    },
    presentCall: () => ({ card: 'generic', kind: 'read', title: 'List bus threads' }),
    presentResult: (_args, result) => result.isError ? undefined : { card: 'generic', title: 'Bus threads' },
  })

  return [send, read, list]
}
