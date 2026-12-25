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

it('uses the configured hop limit for an envelope whose thread row is gone', async () => {
  const { ctx, bus, human, agentA } = await setup({ config: { maxHop: 4 } })
  bus.registerHopLimit(() => 9)
  const thread = await bus.openThread(human, { topic: 'thread', participants: [agentA], budgetRef: 'b' })
  await bus.send(human, { threadId: thread.id, to: agentA, act: 'request', content: 'objective' })
  const maxHop = () => bus.activity(new Set([thread.id])).get(thread.id)?.maxHop
  expect(maxHop()).toBe(9)
  await ctx.storageDomain.get('bus_thread')!.table('thread').delete(thread.id)
  expect(maxHop()).toBe(4)
})
