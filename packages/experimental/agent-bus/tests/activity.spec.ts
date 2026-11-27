/** Operator metadata from actual persisted envelope delivery. */
import { expect, it } from 'vitest'
import { ThreadId } from '../src/types.ts'
import { setup } from './harness.ts'

it('projects the latest envelope on only the named threads, without message content', async () => {
  const { bus, human, agentA, agentB } = await setup({ config: { maxHop: 4 } })
  const thread = await bus.openThread(human, { topic: 'thread', participants: [agentA], budgetRef: 'b' })
  const other = await bus.openThread(human, { topic: 'other', participants: [agentB], budgetRef: 'b' })
  await bus.send(human, { threadId: thread.id, to: agentA, act: 'request', content: 'private objective' })
  await bus.send(human, { threadId: thread.id, to: agentA, act: 'inform', content: 'private follow-up' })
  await bus.send(human, { threadId: other.id, to: agentB, act: 'request', content: 'out of scope' })

  const activity = bus.activity(new Set([thread.id, ThreadId('absent')]))
  expect([...activity.keys()]).toEqual([thread.id])
  expect(activity.get(thread.id)).toEqual({
    from: human, to: agentA, recipients: [agentA], act: 'inform', hop: 0, maxHop: 4,
    createdAt: expect.any(Number) as number, delivery: 'delivered',
  })
})
