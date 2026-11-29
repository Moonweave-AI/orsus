/** An ephemeral agent keeps its session out of persistence. */

import { expect, it, onTestFinished } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import LlmRuntime, { createUserMessage } from '@moonweaveai/dsh-llm'
import SessionStore, { SessionId } from '@moonweaveai/dsh-session'
import SystemPrompt from '@moonweaveai/dsh-system-prompt'
import ToolRuntime from '@moonweaveai/dsh-tools'
import AgentRegistry from '@moonweaveai/dsh-agent'
import AgentLoop from '@moonweaveai/dsh-agent-loop'
import SessionProjectionRegistry from '@moonweaveai/dsh-session-projection'
import { MockAdapter, textResponse } from './mock-adapter.ts'

it('creates no persistence handle for an ephemeral agent but still stores an ordinary one', async () => {
  const created: string[] = []
  const ctx = new Context()
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt, { personaPrefix: '' })
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(AgentRegistry)
  ctx.provide('sessionPersistence', {
    create: (header: { id: string }) => {
      created.push(header.id)
      return Promise.resolve({ append: () => Promise.resolve(), flush: () => Promise.resolve(), close: () => Promise.resolve() })
    },
  } as never)
  await ctx.plugin(AgentLoop, { agents: [] })
  ctx.llm.registerAdapter(['mock'], new MockAdapter([textResponse('hi'), textResponse('hi')]))
  onTestFinished(() => ctx.fiber.dispose())

  const side = await ctx.agents.create({ sessionId: SessionId('side'), ephemeral: true, agentOptions: { provider: 'mock', model: 'mock' } })
  side.agent.followup(createUserMessage({ content: [{ type: 'text', text: 'hello' }], source: { kind: 'user' } }))
  await side.agent.whenIdle()
  const ordinary = await ctx.agents.create({ sessionId: SessionId('main'), agentOptions: { provider: 'mock', model: 'mock' } })

  expect(created).toEqual(['main'])
  expect(side.agent.session.snapshotEvents().some(event => event.type === 'assistant/message')).toBe(true)
  await side.dispose()
  await ordinary.dispose()
})
