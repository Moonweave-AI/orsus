/** An ephemeral agent keeps its session out of persistence. */

import { expect, it, onTestFinished } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import LlmRuntime, { createUserMessage } from '@moonweaveai/cantilune-llm'
import SessionStore, { SessionId } from '@moonweaveai/cantilune-session'
import SystemPrompt from '@moonweaveai/cantilune-system-prompt'
import ToolRuntime from '@moonweaveai/cantilune-tools'
import AgentRegistry from '@moonweaveai/cantilune-agent'
import AgentLoop from '@moonweaveai/cantilune-agent-loop'
import SessionProjectionRegistry from '@moonweaveai/cantilune-session-projection'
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
