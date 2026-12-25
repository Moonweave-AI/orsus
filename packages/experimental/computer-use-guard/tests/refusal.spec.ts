/**
 * A refused computer action ends the turn: the production Agent loop, tool
 * registry and approval service with the guard plugin mounted.
 */

import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import AgentLoop from '@moonweaveai/orsus-agent-loop'
import { mountAgentLoopTestDependencies } from '@moonweaveai/orsus-agent-loop-testkit'
import { ToolCallId, createUserMessage } from '@moonweaveai/orsus-llm'
import { SessionId, type SessionEvent } from '@moonweaveai/orsus-session'
import ApprovalService, { type ApprovalPolicy } from '@moonweaveai/orsus-user-approval'
import { defineContentToolFixture } from '@moonweaveai/orsus-tools'
import { MockAdapter, textResponse, toolCallResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import * as guard from '../src/index.ts'

const contexts: Context[] = []

afterEach(async () => {
  while (contexts.length > 0) await contexts.pop()?.fiber.dispose()
})

/** `asks` names the tool a sub-call of `toolName` asks for; without it the call of `toolName` itself asks. */
async function run(toolName: string, policy: ApprovalPolicy, asks?: string) {
  const ctx = new Context()
  contexts.push(ctx)
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(ApprovalService, { policy })
  await ctx.plugin(guard, guard.Config({}))
  await ctx.plugin(AgentLoop, { agents: [] })
  const adapter = new MockAdapter([toolCallResponse('call-1', toolName, {}), textResponse('continued')])
  ctx.llm.registerAdapter(['mock'], adapter)
  const bodies: string[] = []
  ctx.tools.register(defineContentToolFixture({
    name: toolName,
    description: 'test action',
    parameters: {},
    execute: async (_args, { agent }) => {
      bodies.push(toolName)
      if (asks !== undefined) await ctx.approval.request({ agent: agent!, toolName: asks, callId: ToolCallId('sub-call') })
      return [{ type: 'text', text: 'done' }]
    },
  }))
  if (asks === undefined) ctx.on('tools/pre-execute', () => Promise.resolve({ kind: 'ask' as const }))
  ctx.on('approval/request', () => Promise.resolve('rejected' as const))
  const agent = await ctx.agentLoop.create(SessionId(`refusal-${toolName}-${policy}`), { provider: 'mock', model: 'mock' })
  agent.followup(createUserMessage({ content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }))
  await agent.whenIdle()
  const events = agent.session.snapshotEvents()
  const end = events.findLast((event): event is SessionEvent<'turn/end'> => event.type === 'turn/end')
  const result = events.find((event): event is SessionEvent<'tool/result'> => event.type === 'tool/result')
  return { requests: adapter.requests.length, reason: end?.data.reason, result: result?.data.message.content, bodies }
}

describe('refused computer action', () => {
  it.each(['browser_click', 'cua'])('ends the turn after %s records its refused result', async (tool) => {
    const { requests, reason, result, bodies } = await run(tool, 'ask')
    expect(bodies).toEqual([])
    expect(result).toEqual([{ type: 'text', text: `Error: the user rejected tool "${tool}"` }])
    expect(requests).toBe(1)
    expect(reason).toEqual({ kind: 'aborted', reason: { kind: 'hook', reason: guard.COMPUTER_ACTION_REFUSED } })
  })

  it('ends the turn with the step when the refused call records no result of its own', async () => {
    const { requests, reason, bodies } = await run('code', 'ask', 'browser_click')
    expect(bodies).toEqual(['code'])
    expect(requests).toBe(1)
    expect(reason).toEqual({ kind: 'aborted', reason: { kind: 'hook', reason: guard.COMPUTER_ACTION_REFUSED } })
  })

  it('leaves the turn running when the approval policy rejected without asking', async () => {
    const { requests, reason } = await run('browser_click', 'never')
    expect(requests).toBe(2)
    expect(reason).toEqual({ kind: 'completed' })
  })

  it('leaves the turn running for a tool that does not act on a computer', async () => {
    const { requests, reason } = await run('write', 'ask')
    expect(requests).toBe(2)
    expect(reason).toEqual({ kind: 'completed' })
  })
})
