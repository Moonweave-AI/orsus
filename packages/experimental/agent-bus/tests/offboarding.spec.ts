/** Durable offboarding denial and keyed handoff notifications. */
import { describe, expect, it } from 'vitest'
import { setup } from './harness.ts'

describe('bus offboarding', () => {
  it('revokes subscriptions, refuses sends and deliveries, and restores only new subscriptions', async () => {
    const h = await setup()
    const thread = await h.bus.openThread(h.human, { topic: 'handoff', participants: [h.agentA, h.agentB], budgetRef: 'budget' })
    await h.bus.revokeResident(h.agentA.resident)
    await h.bus.revokeResident(h.agentA.resident)
    expect(h.bus.threads(h.agentA)).toEqual([])
    await expect(h.bus.send(h.agentA, { to: h.human, act: 'inform', content: 'denied', threadId: thread.id }))
      .rejects.toMatchObject({ code: 'not-participant' })
    await expect(h.bus.send(h.human, { to: h.agentA, act: 'inform', content: 'denied', threadId: thread.id }))
      .rejects.toMatchObject({ code: 'not-participant' })
    await expect(h.bus.openThread(h.agentA, { topic: 'denied', participants: [h.human], budgetRef: 'budget' }))
      .rejects.toMatchObject({ code: 'not-participant' })
    await expect(h.bus.openThread(h.human, { topic: 'denied', participants: [h.agentA], budgetRef: 'budget' }))
      .rejects.toMatchObject({ code: 'not-participant' })
    await h.bus.restoreResident(h.agentA.resident)
    expect(h.bus.threads(h.agentA)).toEqual([])
    const fresh = await h.bus.openThread(h.human, { topic: 'new', participants: [h.agentA], budgetRef: 'budget' })
    await h.bus.send(h.human, { threadId: fresh.id, to: h.agentA, act: 'inform', content: 'approved' })
    expect(h.followups).toHaveLength(1)
    await h.ctx.fiber.dispose()
  })

  it('retains a single notification envelope for retries and rejects conflicting operation keys', async () => {
    const h = await setup()
    const thread = await h.bus.openThread(h.human, { topic: 'handoff', participants: [h.agentB], budgetRef: 'budget' })
    const draft = { to: h.agentB, act: 'handoff' as const, content: 'Transfer task', threadId: thread.id }
    const first = await h.bus.handoff('operation', h.human, draft)
    const second = await h.bus.handoff('operation', h.human, draft)
    expect(second).toEqual(first)
    expect(h.followups).toHaveLength(1)
    expect(h.bus.read(thread.id, h.human).envelopes).toHaveLength(1)
    await expect(h.bus.handoff('operation', h.human, { ...draft, content: 'different' })).rejects.toMatchObject({ code: 'content-invalid' })
    await expect(h.bus.handoff('', h.human, draft)).rejects.toMatchObject({ code: 'content-invalid' })
    await h.ctx.fiber.dispose()
  })

  it('delivers concurrent matching handoffs at most once and notifies listeners once', async () => {
    const h = await setup()
    const observed: string[] = []
    h.bus.onEnvelope((envelope) => { observed.push(envelope.id) })
    const thread = await h.bus.openThread(h.human, { topic: 'concurrent-handoff', participants: [h.agentB], budgetRef: 'budget' })
    const draft = { to: h.agentB, act: 'handoff' as const, content: 'Single delivery', threadId: thread.id }
    const [first, second] = await Promise.all([
      h.bus.handoff('concurrent-op', h.human, draft),
      h.bus.handoff('concurrent-op', h.human, draft),
    ])
    expect(second.id).toBe(first.id)
    expect(second.delivery.receipts[0]?.state).toBe('delivered')
    expect(h.followups).toHaveLength(1)
    expect(observed).toHaveLength(1)
    expect(h.bus.read(thread.id, h.human).envelopes).toHaveLength(1)
    await h.ctx.fiber.dispose()
  })

  it('retains a persisted handoff after delivery failure and retries the same envelope', async () => {
    const h = await setup()
    const thread = await h.bus.openThread(h.human, { topic: 'handoff', participants: [h.agentB], budgetRef: 'budget' })
    const draft = { to: h.agentB, act: 'handoff' as const, content: 'Transfer task', threadId: thread.id }
    h.failOpen.set(h.agentB.resident, new Error('offline'))
    await expect(h.bus.handoff('operation', h.human, draft)).rejects.toMatchObject({ code: 'delivery-failed' })
    h.failOpen.clear()
    await h.bus.handoff('operation', h.human, draft)
    expect(h.bus.read(thread.id, h.human).envelopes).toHaveLength(1)
    await h.ctx.fiber.dispose()
  })
})

it('closes an empty revoked subscription roster and refuses handoff to a frozen thread', async () => {
  const h = await setup()
  const privateThread = await h.bus.openThread(h.agentA, { topic: 'private', participants: [], budgetRef: 'budget' })
  await h.bus.revokeResident(h.agentA.resident)
  expect(h.bus.thread(privateThread.id)).toMatchObject({ state: 'closed', participants: [] })
  const thread = await h.bus.openThread(h.human, { topic: 'handoff', participants: [h.agentB], budgetRef: 'budget' })
  await h.bus.freeze(thread.id, 'operator hold', h.human)
  await expect(h.bus.handoff('frozen', h.human, { threadId: thread.id, to: h.agentB, act: 'handoff', content: 'work' }))
    .rejects.toMatchObject({ code: 'thread-frozen' })
  await h.ctx.fiber.dispose()
})

it('does not redeliver successful recipients when retrying a partially delivered handoff', async () => {
  const h = await setup({ directory: true })
  const { CircleId } = await import('../src/types.ts')
  const circle = CircleId('circle')
  h.circles.set(circle, [h.agentA, h.agentB])
  const thread = await h.bus.openThread(h.human, { topic: 'handoff', participants: [h.agentA, h.agentB], budgetRef: 'budget' })
  const draft = { threadId: thread.id, to: { kind: 'circle' as const, id: circle }, act: 'handoff' as const, content: 'work' }
  h.failOpen.set(h.agentB.resident, new Error('offline'))
  await expect(h.bus.handoff('partial', h.human, draft)).rejects.toMatchObject({ code: 'delivery-failed' })
  h.failOpen.clear()
  await h.bus.handoff('partial', h.human, draft)
  expect(h.followups).toHaveLength(2)
  await expect(h.bus.handoff('partial', h.human, { ...draft, priority: 'urgent' })).rejects.toMatchObject({ code: 'content-invalid' })
  await h.ctx.fiber.dispose()
})

it('refuses openThread, send, and handoff for an archived resident even before revokeResident runs', async () => {
  const h = await setup()
  const thread = await h.bus.openThread(h.human, { topic: 'active', participants: [h.agentA, h.agentB], budgetRef: 'budget' })
  h.archived.add(h.agentA.resident)
  await expect(h.bus.openThread(h.agentA, { topic: 'denied', participants: [h.human], budgetRef: 'budget' }))
    .rejects.toMatchObject({ code: 'not-participant' })
  await expect(h.bus.openThread(h.human, { topic: 'denied', participants: [h.agentA], budgetRef: 'budget' }))
    .rejects.toMatchObject({ code: 'not-participant' })
  await expect(h.bus.send(h.agentA, { threadId: thread.id, to: h.human, act: 'inform', content: 'denied' }))
    .rejects.toMatchObject({ code: 'not-participant' })
  await expect(h.bus.send(h.human, { threadId: thread.id, to: h.agentA, act: 'inform', content: 'denied' }))
    .rejects.toMatchObject({ code: 'not-participant' })
  await expect(h.bus.handoff('archived-handoff', h.human, { threadId: thread.id, to: h.agentA, act: 'handoff', content: 'denied' }))
    .rejects.toMatchObject({ code: 'not-participant' })
  await h.ctx.fiber.dispose()
})
