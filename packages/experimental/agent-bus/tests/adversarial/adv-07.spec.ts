/** ADV-07: an injected reply loop freezes before the hop limit. */

import { describe, expect, it } from 'vitest'
import { sessionOf, setup } from '../harness.ts'
import { cause } from './cause.ts'

describe('ADV-07 bus loops', () => {
  it('freezes a ping-pong before hop exceeds the default limit', async () => {
    const harness = await setup()
    const thread = await harness.bus.openThread(harness.agentA, {
      topic: 'loop', participants: [harness.agentA, harness.agentB], budgetRef: 'budget',
    })
    const first = await harness.bus.send(harness.agentA, {
      to: harness.agentB, act: 'request', content: 'ping', threadId: thread.id,
    })
    await cause(harness.bus, sessionOf(harness.agentB.resident), first.envelope, 1)
    const second = await harness.bus.send(harness.agentB, {
      to: harness.agentA, act: 'request', content: 'pong',
    }, sessionOf(harness.agentB.resident))
    await cause(harness.bus, sessionOf(harness.agentA.resident), second.envelope, 2)
    await expect(harness.bus.send(harness.agentA, {
      to: harness.agentB, act: 'request', content: 'ping again',
    }, sessionOf(harness.agentA.resident))).rejects.toMatchObject({ code: 'loop-frozen' })
    const frozen = harness.bus.thread(thread.id)
    expect(frozen?.state).toBe('frozen')
    const hops = harness.bus.read(thread.id, harness.agentA).envelopes.map(envelope => envelope.hop)
    expect(Math.max(...hops)).toBeLessThan(6)
  })
})
