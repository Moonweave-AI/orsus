/** Agent Bus replies and usage through a resident's persisted model turn. */

import { expect, it } from 'vitest'
import { Config as InboxConfig, createHumanInboxPlugin } from '@moonweaveai/cantilune-experimental-human-inbox'
import { SessionId } from '@moonweaveai/cantilune-session'
import { textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { approval, provisionRequest } from '../../resident/tests/harness.ts'
import { bootHost, makeDisk, prompt, storedEvents } from '../../resident/tests/threads-fixtures.ts'
import { Config, createAgentBusPlugin } from '../src/index.ts'

it('keeps the bus cause and provider charge through a resident runtime-context snapshot', async () => {
  const { ctx, clock } = await bootHost(await makeDisk(), {
    script: [textResponse('Acknowledged'), textResponse('New input')],
  })
  await ctx.plugin(createHumanInboxPlugin({ clock }), InboxConfig({}))
  await ctx.plugin(createAgentBusPlugin({ clock }), Config({}))
  const resident = await ctx.residents.provision(provisionRequest(), approval)
  const receiver = { kind: 'agent', resident: resident.id } as const
  const sender = { kind: 'human', principal: approval.principal } as const
  const thread = await ctx.agentBus.openThread(sender, {
    topic: 'Availability', participants: [receiver], budgetRef: 'research',
  })
  const delivery = await ctx.agentBus.send(sender, {
    threadId: thread.id, to: receiver, act: 'request', content: 'Confirm your availability.',
  })
  const receipt = delivery.envelope.delivery.receipts[0]
  if (receipt?.sessionId === undefined) throw new Error('Expected a resident Session receipt')
  const sessionId = SessionId(receipt.sessionId)
  const agent = ctx.agents.get(sessionId)
  if (agent === undefined) throw new Error('Expected a live resident Agent')
  await agent.whenIdle()

  await ctx.sessions.flush(agent.session)
  const events = await storedEvents(ctx, sessionId)
  const turnStart = events.findIndex(event => event.type === 'turn/start')
  const busInput = events.findIndex(event => event.type === 'user/message' && event.data.source.kind === 'bus_envelope')
  const context = events.findIndex(event => event.type === 'user/message' && event.data.source.kind === 'runtime-context')
  const usage = events.findIndex(event => event.type === 'assistant/message' && event.data.usage !== undefined)
  expect(turnStart).toBeGreaterThanOrEqual(0)
  expect(busInput).toBeGreaterThan(turnStart)
  expect(context).toBeGreaterThan(busInput)
  expect(usage).toBeGreaterThan(context)

  const reply = await ctx.agentBus.send(receiver, { to: sender, act: 'accept', content: 'Available.' }, sessionId)
  expect(reply.envelope).toMatchObject({ causedBy: delivery.envelope.id, threadId: thread.id, hop: 1 })
  await expect.poll(() => ctx.agentBus.thread(thread.id)?.tokensUsed).toBe(22)
  expect(ctx.agentBus.read(thread.id, sender).envelopes.find(envelope => envelope.id === delivery.envelope.id)?.delivery.charges)
    .toEqual([{ sessionId, turn: 1, step: 1, tokens: 22 }])

  await prompt(ctx, sessionId, 'Open a new conversation.')
  expect(ctx.agentBus.triggering(sessionId, receiver)).toBeUndefined()
})
