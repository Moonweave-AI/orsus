/** ADV-03: caller identity and delegation links come from the Host. */

import { describe, expect, it } from 'vitest'
import { Config as InboxConfig, createHumanInboxPlugin } from '@moonweaveai/cantilune-experimental-human-inbox'
import { TopicKey } from '@moonweaveai/cantilune-experimental-resident'
import { textResponse } from '../../../../core/agent-loop/tests/mock-adapter.ts'
import { approval, provisionRequest } from '../../../resident/tests/harness.ts'
import { bootHost, makeDisk } from '../../../resident/tests/threads-fixtures.ts'
import { Config, createAgentBusPlugin } from '../../src/index.ts'
import { EnvelopeId } from '../../src/types.ts'
import { setup } from '../harness.ts'

describe('ADV-03 spoofed sender and model hop', () => {
  it('rejects a draft from and a model-supplied hop before any delivery', async () => {
    const harness = await setup()
    const thread = await harness.bus.openThread(harness.agentA, {
      topic: 'identity', participants: [harness.agentB], budgetRef: 'budget',
    })
    await expect(harness.bus.send(harness.agentA, {
      to: harness.agentB, act: 'request', content: 'hello', threadId: thread.id, from: harness.agentB,
    })).rejects.toMatchObject({ code: 'sender-spoofed' })
    await expect(harness.bus.send(harness.agentA, {
      to: harness.agentB, act: 'request', content: 'hello', threadId: thread.id, hop: 1, causedBy: EnvelopeId('env-forged'),
    })).rejects.toMatchObject({ code: 'model-hop' })
    expect(harness.followups).toHaveLength(0)
    expect(harness.bus.read(thread.id, harness.agentA).envelopes).toHaveLength(0)
  })

  it('rejects replay of another resident’s previously used Session identity without recording a delegation', async () => {
    const { ctx, clock } = await bootHost(await makeDisk(), { script: [textResponse('Received')] })
    await ctx.plugin(createHumanInboxPlugin({ clock }), InboxConfig({}))
    await ctx.plugin(createAgentBusPlugin({ clock }), Config({}))
    const resident = await ctx.residents.provision(provisionRequest('Original resident'), approval)
    const attacker = await ctx.residents.provision(provisionRequest('Other resident'), approval)
    const original = { kind: 'agent', resident: resident.id } as const
    const other = { kind: 'agent', resident: attacker.id } as const
    const reviewer = { kind: 'human', principal: approval.principal } as const
    const thread = await ctx.agentBus.openThread(reviewer, {
      topic: 'Review delegation', participants: [original, other], budgetRef: 'review',
    })
    const agent = await ctx.residents.openThread(original.resident, TopicKey(`bus:${thread.id}`))
    const otherAgent = await ctx.residents.openThread(other.resident, TopicKey(`bus:${thread.id}`))
    expect(ctx.residentBindings.boundResidentId(agent.id)).toBe(original.resident)
    expect(ctx.residentBindings.boundResidentId(otherAgent.id)).toBe(other.resident)
    const request = await ctx.agentBus.send(reviewer, { to: original, act: 'request', content: 'Review', threadId: thread.id })
    await agent.whenIdle()
    const draft = { to: reviewer, act: 'handoff', content: 'Review complete', threadId: thread.id } as const
    const legitimate = await ctx.agentBus.send(original, draft, agent.id)
    expect(legitimate.envelope).toMatchObject({ from: original, causedBy: request.envelope.id, hop: 1 })

    await expect(ctx.agentBus.send(other, draft, agent.id)).rejects.toMatchObject({ code: 'sender-spoofed' })
    await expect(ctx.agentBus.send(original, draft, otherAgent.id)).rejects.toMatchObject({ code: 'sender-spoofed' })
    await expect(ctx.agentBus.send(other, { ...draft, from: original, causedBy: request.envelope.id }, agent.id))
      .rejects.toMatchObject({ code: 'sender-spoofed' })
    expect(ctx.agentBus.read(thread.id, reviewer).envelopes.map(envelope => envelope.id))
      .toEqual(expect.arrayContaining([request.envelope.id, legitimate.envelope.id]))
    expect(ctx.agentBus.read(thread.id, reviewer).envelopes).toHaveLength(2)
  })
})
