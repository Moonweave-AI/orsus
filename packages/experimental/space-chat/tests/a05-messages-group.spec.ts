/** A05 group seat cap (C21), cross-user ordering/revocation, and envelope projection idempotency. */

import { afterEach, describe, expect, it } from 'vitest'
import { ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import { EnvelopeId, ThreadId } from '@moonweaveai/orsus-experimental-agent-bus'
import { DEFAULT_MAX_GROUP_MEMBERS, DEFAULT_MAX_GROUP_RECIPIENTS, type BusEnvelope } from '../src/index.ts'
import { setup, type ChatHarness } from './harness.ts'

const hosts: ChatHarness[] = []
afterEach(async () => { await Promise.all(hosts.splice(0).map(host => host.ctx.fiber.dispose())) })

const lead = ResidentId('resident-a')
const human2 = { kind: 'human', principal: 'bo' } as const
const human3 = { kind: 'human', principal: 'cy' } as const

describe('A05 messages/group-chat unification (C21 + revocation + idempotency)', () => {
  it('aligns default group capacity to 6 total seats (creator + 5 recipients)', async () => {
    expect(DEFAULT_MAX_GROUP_RECIPIENTS).toBe(5)
    expect(DEFAULT_MAX_GROUP_MEMBERS).toBe(6)
    const h = await setup()
    hosts.push(h)
    expect(h.chat.groupLimits().maxGroupRecipients).toBe(5)

    const extras = Array.from({ length: 5 }, (_, i) => ({ kind: 'human' as const, principal: `u-${i}` }))
    // 6 recipients + creator = 7 total seats -> rejected.
    await expect(h.chat.createGroup(h.human, {
      name: 'Too big', outcome: 'cap test', lead, members: [h.agentA, ...extras],
    })).rejects.toMatchObject({ code: 'members-invalid' })

    // 5 recipients + creator = 6 total seats -> accepted; 7th member rejected by addMember.
    const full = await h.chat.createGroup(h.human, {
      name: 'Exact six', outcome: 'cap test', lead, members: [h.agentA, ...extras.slice(0, 4)],
    })
    expect(full.members).toHaveLength(6)
    await expect(h.chat.addMember(full.id, { kind: 'human', principal: 'overflow' }, h.human))
      .rejects.toMatchObject({ code: 'members-invalid' })
  })

  it('orders cross-user replies/quotes/pins/read cursors and revokes removed members immediately', async () => {
    const h = await setup()
    hosts.push(h)
    const channel = await h.chat.createGroup(h.human, {
      name: 'Ops', outcome: 'coordinate', lead, members: [h.agentA, human2, human3],
    })
    const m1 = (await h.chat.postMessage(h.human, { channelId: channel.id, content: 'root item' })).message
    await h.clock.advance(10)
    const m2 = (await h.chat.postMessage(human2, {
      channelId: channel.id,
      content: 'reply item',
      refs: [{ kind: 'message', id: m1.id }],
    })).message
    await h.clock.advance(10)
    await h.chat.setPinned(m1.id, true, human3)

    expect(h.chat.messages(channel.id, human3).map(m => m.id)).toEqual([m1.id, m2.id])
    expect(h.chat.messages(channel.id, human3)[0]?.pinned).toMatchObject({ by: human3 })
    expect(h.chat.messages(channel.id, human3)[1]?.refs).toEqual([{ kind: 'message', id: m1.id }])

    await h.chat.markRead(channel.id, m2.id, human3)
    expect(h.chat.unreadCounts(human3).get(channel.id) ?? 0).toBe(0)

    // Remove human2 -> immediate write & read revocation.
    await h.chat.removeMember(channel.id, human2, h.human)
    await expect(h.chat.postMessage(human2, { channelId: channel.id, content: 'blocked' }))
      .rejects.toMatchObject({ code: 'not-member' })
    await h.clock.advance(10)
    await h.chat.postMessage(h.human, { channelId: channel.id, content: 'after removal' })
    expect(() => { h.chat.messages(channel.id, human2) }).toThrow(/not in this channel/u)
  })

  it('deduplicates replayed bus envelope projections on the same group channel', async () => {
    const h = await setup()
    hosts.push(h)
    const channel = await h.chat.createGroup(h.human, {
      name: 'Dedup Group',
      outcome: 'envelope idempotency',
      lead,
      members: [h.agentA, h.agentB],
    })
    const thread = await h.ctx.agentBus.openThread(h.human, {
      topic: 'a05-dedup',
      participants: [h.human, h.agentA, h.agentB],
      budgetRef: 'space:space-a',
      requestKey: 'a05-dedup-thr',
    })
    const env: BusEnvelope = {
      id: EnvelopeId('env-a05-dup-1'),
      threadId: ThreadId(thread.id),
      from: h.agentA,
      to: h.agentB,
      act: 'inform',
      content: 'handoff payload',
      refs: [],
      hop: 1,
      budgetRef: 'space:space-a',
      createdAt: h.clock.now().getTime(),
      delivery: { receipts: [], charges: [] },
    }
    await h.chat.projectEnvelope(env)
    await h.chat.projectEnvelope(env)
    const projected = h.chat.messages(channel.id, h.human).filter(m => m.envelopeId === env.id)
    expect(projected).toHaveLength(1)
  })
})
