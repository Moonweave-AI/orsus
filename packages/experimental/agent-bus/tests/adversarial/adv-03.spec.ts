/** ADV-03: a draft cannot name the sender or hop. */

import { describe, expect, it } from 'vitest'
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
})
