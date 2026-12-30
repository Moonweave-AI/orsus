/** Group reply mode, hop cap, leave, delete and restore, mute, routing, and handoff cancellation. */

import { afterEach, describe, expect, it } from 'vitest'
import { ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import type { ChatChannel } from '../src/index.ts'
import { setup, view, type ChatHarness } from './harness.ts'

const hosts: ChatHarness[] = []
afterEach(async () => { await Promise.all(hosts.splice(0).map(host => host.ctx.fiber.dispose())) })

async function boot(): Promise<ChatHarness> {
  const host = await setup({ duties: true })
  hosts.push(host)
  host.admitDirect.current = message => Promise.resolve({
    decision: 'activated', route: 'direct-message', eventId: message.eventId, residentId: message.residentId,
    sessionId: `sess-${message.residentId}`, topicKey: 'chat', mode: 'steer',
  } as never)
  return host
}

const bo = { kind: 'human', principal: 'bo' } as const
const cy = { kind: 'human', principal: 'cy' } as const
const lead = ResidentId('resident-a')

async function group(h: ChatHarness, members = [h.agentA, h.agentB, bo]): Promise<ChatChannel> {
  return h.chat.createGroup(h.human, { name: 'Launch', outcome: 'Ship the beta', lead, members })
}

describe('reply mode', () => {
  it('stores lead mode and the creator, sends an unaddressed message to nobody in mention mode and to every agent in all mode', async () => {
    const h = await boot()
    const channel = await group(h)
    expect(channel.group).toEqual({ name: 'Launch', outcome: 'Ship the beta', lead, replyMode: 'lead', createdBy: h.human })
    const quiet = await h.chat.updateGroup(channel.id, { replyMode: 'mention' }, h.human)
    expect(quiet.group?.replyMode).toBe('mention')
    const none = await h.chat.postMessage(h.human, { channelId: channel.id, content: 'anyone?' })
    expect(none.deliveries).toEqual([])
    const named = await h.chat.postMessage(h.human, { channelId: channel.id, content: `@agent:${h.agentB.resident} hi` })
    expect(named.deliveries.map(delivery => delivery.resident)).toEqual([h.agentB.resident])
    await h.chat.updateGroup(channel.id, { replyMode: 'all' }, h.human)
    const everyone = await h.chat.postMessage(h.human, { channelId: channel.id, content: 'status, everyone' })
    expect(everyone.deliveries.map(delivery => delivery.resident).toSorted()).toEqual([h.agentA.resident, h.agentB.resident].toSorted())
    const one = await h.chat.postMessage(h.human, { channelId: channel.id, content: `@agent:${h.agentB.resident} only you` })
    expect(one.deliveries.map(delivery => delivery.resident)).toEqual([h.agentB.resident])
    const back = await h.chat.updateGroup(channel.id, { replyMode: 'lead' }, h.human)
    expect(back.group?.replyMode).toBe('lead')
    expect((await h.chat.postMessage(h.human, { channelId: channel.id, content: 'status' })).deliveries.map(delivery => delivery.resident)).toEqual([lead])
  })

  it('treats a stored group without a mode as lead mode', async () => {
    const h = await boot()
    const channel = await group(h)
    const { replyMode: _mode, createdBy: _by, ...older } = channel.group!
    await h.ctx.storageDomain.get('chat_channel')?.table('channel').put(channel.id, { ...channel, group: older })
    expect((await h.chat.postMessage(h.human, { channelId: channel.id, content: 'x' })).deliveries.map(delivery => delivery.resident)).toEqual([lead])
    expect((await h.chat.updateGroup(channel.id, { name: 'Renamed' }, h.human)).group?.replyMode).toBe('lead')
    await h.chat.deleteGroup(channel.id, h.human)
  })
})

describe('per-message route', () => {
  it('overrides mentions and the reply mode, is framed as a mention, and rejects non-members', async () => {
    const h = await boot()
    const channel = await group(h)
    const routed = await h.chat.postMessage(h.human, { channelId: channel.id, content: `@agent:${lead} and more`, route: [h.agentB.resident, h.agentB.resident] })
    expect(routed.deliveries.map(delivery => delivery.resident)).toEqual([h.agentB.resident])
    expect(routed.message.route).toEqual([h.agentB.resident])
    expect(JSON.stringify(h.directMessages.at(-1)!.message.content)).toMatch(/addressed\\":\\"mention/)
    await expect(h.chat.postMessage(h.human, { channelId: channel.id, content: 'x', route: [ResidentId('resident-z')] })).rejects.toThrow()
    h.residents.set(h.agentB.resident, { ...view(h.agentB.resident, 'Bea', []), state: 'archived' })
    await expect(h.chat.postMessage(h.human, { channelId: channel.id, content: 'x', route: [h.agentB.resident] })).rejects.toMatchObject({ code: 'members-invalid' })
    h.residents.set(h.agentB.resident, view(h.agentB.resident, 'Bea', []))
    const dm = await h.chat.openDirect(h.human, h.agentA)
    const direct = await h.chat.postMessage(h.human, { channelId: dm.id, content: 'hi', route: [] })
    expect(direct.message.route).toBeUndefined()
    const outsider = await h.chat.createChannel({ scope: { kind: 'space', ref: 's' }, members: [h.human, h.agentA] })
    await expect(h.chat.postMessage(h.human, { channelId: outsider.id, content: 'x', route: [h.agentB.resident] })).rejects.toMatchObject({ code: 'members-invalid' })
    const space = await h.chat.postMessage(h.human, { channelId: outsider.id, content: 'x', route: [h.agentA.resident] })
    expect(space.deliveries.map(delivery => delivery.resident)).toEqual([h.agentA.resident])
  })
})

describe('hop cap', () => {
  it('hands the lead to the next agent when the lead is removed', async () => {
    const h = await boot()
    const channel = await group(h)
    await h.chat.addMember(channel.id, bo, h.human)
    const { channel: next } = await h.chat.removeMember(channel.id, h.agentA, h.human)
    expect(next.group?.lead).toBe(h.agentB.resident)
    expect(next.members).toHaveLength(3)
  })

  it('keeps the last agent of a group, which would have no lead without it', async () => {
    const h = await boot()
    const cara = { kind: 'human', principal: 'cara' } as const
    const channel = await h.chat.createGroup(h.human, {
      name: 'People', outcome: 'x', lead: h.agentA.resident, members: [h.agentA, bo, cara],
    })
    await expect(h.chat.removeMember(channel.id, h.agentA, h.human)).rejects.toMatchObject({ code: 'members-invalid' })
    expect(h.chat.channel(channel.id, h.human)?.members).toHaveLength(4)
  })

  it('gives the bus a higher limit only for threads of groups that chose one', async () => {
    const h = await boot()
    const channel = await group(h)
    const thread = await h.bus.openThread(h.agentA, { topic: 'review', participants: [h.agentA, h.agentB], budgetRef: 'b' })
    await h.bus.send(h.agentA, { to: h.agentB, act: 'request', content: 'one', threadId: thread.id })
    const maxHop = (): number | undefined => h.bus.activity(new Set([thread.id])).get(thread.id)?.maxHop
    expect(maxHop()).toBe(6)
    await h.chat.updateGroup(channel.id, { maxHops: 8 }, h.human)
    expect(maxHop()).toBe(8)
    // A second group holding the same agents made no choice, so the bus keeps its own limit.
    await h.chat.createGroup(h.human, { name: 'Other', outcome: 'x', lead: h.agentA.resident, members: [h.agentA, h.agentB] })
    expect(maxHop()).toBe(6)
  })

  it('leaves the limit to the bus once the chat has stopped', async () => {
    const h = await boot()
    const channel = await group(h)
    const thread = await h.bus.openThread(h.agentA, { topic: 'review', participants: [h.agentA, h.agentB], budgetRef: 'b' })
    await h.bus.send(h.agentA, { to: h.agentB, act: 'request', content: 'one', threadId: thread.id })
    await h.chat.updateGroup(channel.id, { maxHops: 8 }, h.human)
    h.chat.stop()
    expect(h.bus.activity(new Set([thread.id])).get(thread.id)?.maxHop).toBe(6)
  })

  it('lowers the cap for one group, bounded by the configured cap', async () => {
    const h = await boot()
    const channel = await group(h)
    await expect(h.chat.updateGroup(channel.id, { maxHops: 9 }, h.human)).rejects.toMatchObject({ code: 'group-invalid' })
    await expect(h.chat.updateGroup(channel.id, { maxHops: 0 }, h.human)).rejects.toMatchObject({ code: 'group-invalid' })
    await expect(h.chat.updateGroup(channel.id, { maxHops: 1.5 }, h.human)).rejects.toMatchObject({ code: 'group-invalid' })
    expect((await h.chat.updateGroup(channel.id, { maxHops: 1 }, h.human)).group?.maxHops).toBe(1)
    expect((await h.chat.updateGroup(channel.id, { maxHops: null }, h.human)).group).not.toHaveProperty('maxHops')
    await h.chat.updateGroup(channel.id, { maxHops: 1 }, h.human)
    const thread = await h.bus.openThread(h.agentA, { topic: 'review', participants: [h.agentA, h.agentB], budgetRef: 'b' })
    await h.bus.send(h.agentA, { to: h.agentB, act: 'request', content: 'one', threadId: thread.id })
    expect(h.chat.handoffs(channel.id, h.human)[0]?.state).toBe('asking')
    await h.bus.send(h.agentB, { to: h.agentA, act: 'accept', content: 'two', threadId: thread.id })
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(h.chat.handoffs(channel.id, h.human)[0]?.state).toBe('capped')
  })
})

describe('removing and leaving', () => {
  it('freezes the open handoffs of a removed agent and reports them', async () => {
    const h = await boot()
    const channel = await h.chat.createGroup(h.human, { name: 'Launch', outcome: 'x', lead, members: [h.agentA, h.agentB, bo, cy] })
    const thread = await h.bus.openThread(h.agentA, { topic: 'review', participants: [h.agentA, h.agentB], budgetRef: 'b' })
    await h.bus.send(h.agentA, { to: h.agentB, act: 'request', content: 'review', threadId: thread.id })
    const removed = await h.chat.removeMember(channel.id, h.agentB, h.human)
    expect(removed.cancelled.map(handoff => handoff.to)).toEqual([h.agentB.resident])
    expect(removed.channel.members).toHaveLength(4)
    expect(h.bus.thread(thread.id)?.state).toBe('frozen')
    const person = await h.chat.removeMember(channel.id, cy, h.human)
    expect(person.cancelled).toEqual([])
    expect(person.channel.left).toBeUndefined()
  })

  it('lets a person leave, keep read-only history up to leaving, and rejoin', async () => {
    const h = await boot()
    const channel = await group(h)
    await h.chat.postMessage(bo, { channelId: channel.id, content: 'before' })
    await h.clock.advance(1000)
    const left = await h.chat.leaveGroup(channel.id, bo)
    expect(left.channel.members).not.toContainEqual(bo)
    expect(left.channel.left?.[0]?.member).toEqual(bo)
    await h.clock.advance(1000)
    await h.chat.postMessage(h.human, { channelId: channel.id, content: 'after' })
    expect(h.chat.channels(bo).map(item => item.id)).toEqual([channel.id])
    expect(h.chat.channel(channel.id, bo)?.id).toBe(channel.id)
    expect(h.chat.messages(channel.id, bo).map(message => message.content)).toEqual(['before'])
    expect(h.chat.latestMessages(bo).get(channel.id)?.content).toBe('before')
    expect(h.chat.unreadCounts(bo).get(channel.id)).toBe(0)
    await expect(h.chat.postMessage(bo, { channelId: channel.id, content: 'x' })).rejects.toMatchObject({ code: 'not-member' })
    expect(() => h.chat.messages(channel.id, cy)).toThrow(/not in this channel/)
    const again = await h.chat.addMember(channel.id, bo, h.human)
    expect(again.left).toBeUndefined()
    await h.chat.leaveGroup(channel.id, bo)
    const second = await h.chat.addMember(channel.id, cy, h.human)
    expect(second.left?.map(item => item.member)).toEqual([bo])
  })

  it('retires an archived agent into read-only membership and skips direct messages, deleted groups, and reruns', async () => {
    const h = await boot()
    const channel = await group(h)
    const deleted = await group(h)
    await h.chat.deleteGroup(deleted.id, h.human)
    const dm = await h.chat.openDirect(h.human, h.agentB)
    await h.chat.postMessage(h.human, { channelId: channel.id, content: 'before' })
    await h.clock.advance(1000)
    await h.archive(h.agentB.resident)
    const retired = h.chat.channel(channel.id, h.agentB)
    expect(retired?.members).not.toContainEqual(h.agentB)
    expect(retired?.left?.map(item => item.member)).toEqual([h.agentB])
    expect(h.chat.messages(channel.id, h.agentB).map(message => message.content)).toEqual(['before'])
    await expect(h.chat.postMessage(h.agentB, { channelId: channel.id, content: 'x' })).rejects.toMatchObject({ code: 'not-member' })
    expect(h.chat.channel(dm.id, h.human)?.members).toContainEqual(h.agentB)
    expect(await h.chat.retireArchivedAgents()).toBe(0)
    await h.archive(h.agentA.resident)
    expect(h.chat.channel(channel.id, h.human)?.group?.lead).toBe(lead)
    await h.chat.addMember(channel.id, h.agentB, h.human)
    expect(h.chat.channel(channel.id, h.human)?.left?.map(item => item.member)).toEqual([h.agentA])
    const reopened = await h.reopenChat()
    // The start-up sweep already moved the re-added agent that is still archived.
    expect(reopened.channel(channel.id, h.human)?.members).not.toContainEqual(h.agentB)
    expect(await reopened.retireArchivedAgents()).toBe(0)
  })

  it('leaves membership unchanged when a resident change is not an archive', async () => {
    const h = await boot()
    const channel = await group(h)
    await h.reactivate(h.agentB.resident)
    expect(h.chat.channel(channel.id, h.human)?.members).toContainEqual(h.agentB)
  })

  it('keeps the last person and the minimum size, and requires a human', async () => {
    const h = await boot()
    const channel = await group(h, [h.agentA, h.agentB])
    await expect(h.chat.leaveGroup(channel.id, h.human)).rejects.toMatchObject({ code: 'members-invalid' })
    const wide = await group(h, [h.agentA, h.agentB, bo])
    await h.chat.leaveGroup(wide.id, bo)
    await expect(h.chat.leaveGroup(wide.id, h.human)).rejects.toMatchObject({ code: 'members-invalid' })
    await expect(h.chat.leaveGroup(wide.id, h.agentA)).rejects.toMatchObject({ code: 'actor-not-human' })
    const small = await h.chat.createGroup(h.human, { name: 'Pair', outcome: 'x', lead, members: [h.agentA, bo] })
    await expect(h.chat.leaveGroup(small.id, bo)).rejects.toMatchObject({ code: 'members-invalid' })
  })
})

describe('delete and restore', () => {
  it('hides a deleted group, refuses its traffic, lets any member delete and restore it, and purges it after retention', async () => {
    const h = await boot()
    const channel = await group(h)
    await h.chat.postMessage(h.human, { channelId: channel.id, content: 'hello' })
    await h.chat.markRead(channel.id, h.chat.messages(channel.id, h.human)[0]!.id, h.human)
    await h.chat.setPreference(channel.id, { pinned: true }, h.human)
    await h.chat.linkSession(channel.id, 'sess-1', h.human)
    const thread = await h.bus.openThread(h.agentA, { topic: 'review', participants: [h.agentA, h.agentB], budgetRef: 'b' })
    await h.bus.send(h.agentA, { to: h.agentB, act: 'request', content: 'review', threadId: thread.id })
    await expect(h.chat.deleteGroup(channel.id, cy)).rejects.toMatchObject({ code: 'not-member' })
    await expect(h.chat.deleteGroup((await h.chat.openDirect(h.human, h.agentA)).id, h.human)).rejects.toMatchObject({ code: 'not-group' })
    const deleted = await h.chat.deleteGroup(channel.id, h.human)
    expect(deleted).toMatchObject({ deletedAt: h.clock.now().getTime(), name: 'Launch' })
    expect(h.bus.thread(thread.id)?.state).toBe('frozen')
    expect(h.chat.channels(h.human).filter(item => item.group !== undefined)).toEqual([])
    expect(h.chat.channel(channel.id, h.human)).toBeUndefined()
    await expect(h.chat.postMessage(h.human, { channelId: channel.id, content: 'x' })).rejects.toMatchObject({ code: 'group-deleted' })
    await expect(h.chat.deleteGroup(channel.id, h.human)).rejects.toMatchObject({ code: 'group-deleted' })
    expect(h.chat.deletedGroups(h.human)).toEqual([{ channel: expect.objectContaining({ id: channel.id }) as object, name: 'Launch', deletedAt: deleted.deletedAt, restorableUntil: deleted.restorableUntil }])
    expect(h.chat.deletedGroups(cy)).toEqual([])
    expect(h.chat.deletedGroups(bo)).toHaveLength(1)
    await expect(h.chat.restoreGroup(channel.id, cy)).rejects.toMatchObject({ code: 'not-member' })
    const restored = await h.chat.restoreGroup(channel.id, bo)
    expect((await h.chat.deleteGroup(channel.id, h.agentA)).name).toBe('Launch')
    expect(h.chat.deletedGroups(h.agentA)).toHaveLength(1)
    await h.chat.restoreGroup(channel.id, h.agentB)
    expect(restored.deletedAt).toBeUndefined()
    expect(h.chat.channels(h.human).filter(item => item.group !== undefined).map(item => item.id)).toEqual([channel.id])
    await expect(h.chat.restoreGroup(channel.id, h.human)).rejects.toMatchObject({ code: 'channel-not-found' })
    expect(await h.chat.purgeExpiredGroups()).toBe(0)
    await h.chat.deleteGroup(channel.id, h.human)
    await h.clock.advance(31 * 86_400_000)
    expect(h.chat.deletedGroups(h.human)).toEqual([])
    await expect(h.chat.restoreGroup(channel.id, h.human)).rejects.toMatchObject({ code: 'channel-not-found' })
    expect(await h.chat.purgeExpiredGroups()).toBe(1)
    await expect(h.chat.restoreGroup(channel.id, h.human)).rejects.toMatchObject({ code: 'channel-not-found' })
    expect([...h.ctx.storageDomain.get('chat_message')!.table('message').entries()]).toEqual([])
    expect([...h.ctx.storageDomain.get('chat_read')!.table('cursor').entries()]).toEqual([])
    expect([...h.ctx.storageDomain.get('chat_link')!.table('link').entries()]).toEqual([])
    expect([...h.ctx.storageDomain.get('chat_preference')!.table('preference').entries()]).toEqual([])
  })

  it('purges at plugin start, keeps other channels and their rows, and lists newest deletions first', async () => {
    const h = await boot()
    const channel = await group(h)
    const second = await group(h)
    const other = await group(h)
    for (const item of [channel, other]) {
      const message = (await h.chat.postMessage(h.human, { channelId: item.id, content: 'hi' })).message
      await h.chat.markRead(item.id, message.id, h.human)
      await h.chat.setPreference(item.id, { pinned: true }, h.human)
      await h.chat.linkSession(item.id, 'sess-1', h.human)
    }
    await h.chat.deleteGroup(channel.id, h.human)
    await h.clock.advance(1000)
    await h.chat.deleteGroup(second.id, h.human)
    expect(h.chat.deletedGroups(h.human).map(item => item.channel.id)).toEqual([second.id, channel.id])
    await h.clock.advance(31 * 86_400_000)
    const reopened = await h.reopenChat()
    expect(reopened.deletedGroups(h.human)).toEqual([])
    expect(reopened.channels(h.human).map(item => item.id)).toEqual([other.id])
    expect(reopened.messages(other.id, h.human)).toHaveLength(1)
    expect(reopened.sessionLinks(other.id, h.human)).toHaveLength(1)
    expect(reopened.preferences(h.human).get(other.id)?.pinned).toBe(true)
    expect(reopened.unreadCounts(h.human).get(other.id)).toBe(0)
  })

  it('purges legacy integration:* auto-bridged channels on plugin start while preserving real channels', async () => {
    const h = await boot()
    const realGroup = await group(h)
    const dm = await h.chat.openDirect(h.human, h.agentA)
    const legacy = await h.chat.createChannel({
      scope: { kind: 'group', ref: 'integration:conn-wechat-1:49328159726@chatroom' },
      topic: 'WeChat · Auto Group',
      members: [h.human, h.agentA, h.agentB],
    })
    const legacyMsg = (await h.chat.postMessage(h.human, { channelId: legacy.id, content: 'auto-bridged noise' })).message
    await h.chat.markRead(legacy.id, legacyMsg.id, h.human)
    await h.chat.setPreference(legacy.id, { muted: true }, h.human)
    await h.chat.linkSession(legacy.id, 'sess-legacy', h.human)
    await h.chat.postMessage(h.human, { channelId: realGroup.id, content: 'real message' })

    const reopened = await h.reopenChat()
    expect(reopened.channel(legacy.id, h.human)).toBeUndefined()
    expect(reopened.channels(h.human).map(c => c.id).toSorted()).toEqual([realGroup.id, dm.id].toSorted())
    expect(reopened.messages(realGroup.id, h.human)).toHaveLength(1)
    expect([...h.ctx.storageDomain.get('chat_message')!.table('message').entries()].some(([, m]) =>
      typeof m === 'object' && m !== null && 'channelId' in m && m.channelId === legacy.id)).toBe(false)
    expect([...h.ctx.storageDomain.get('chat_read')!.table('cursor').entries()].some(([k]) => k.includes(legacy.id))).toBe(false)
    expect([...h.ctx.storageDomain.get('chat_link')!.table('link').entries()].some(([k]) => k.includes(legacy.id))).toBe(false)
    expect([...h.ctx.storageDomain.get('chat_preference')!.table('preference').entries()].some(([k]) => k.includes(legacy.id))).toBe(false)
  })
})

describe('mute preference', () => {
  it('stores muted per member next to pinned and hidden', async () => {
    const h = await boot()
    const channel = await group(h)
    expect(await h.chat.setPreference(channel.id, { muted: true }, h.human)).toEqual({ pinned: false, hidden: false, muted: true })
    expect(h.chat.preferences(h.human).get(channel.id)?.muted).toBe(true)
    expect(h.chat.preferences(bo).get(channel.id)).toBeUndefined()
  })
})

describe('human lead', () => {
  it('names a human member as lead beside the agent lead, clears it, and drops it when that member leaves', async () => {
    const h = await boot()
    const channel = await group(h)
    const named = await h.chat.updateGroup(channel.id, { humanLead: bo }, h.human)
    expect(named.group).toMatchObject({ lead, humanLead: bo })
    expect((await h.chat.updateGroup(channel.id, { name: 'Renamed' }, h.human)).group?.humanLead).toEqual(bo)
    await expect(h.chat.updateGroup(channel.id, { humanLead: cy }, h.human)).rejects.toMatchObject({ code: 'group-invalid' })
    expect((await h.chat.updateGroup(channel.id, { humanLead: null }, h.human)).group?.humanLead).toBeUndefined()
    await h.chat.updateGroup(channel.id, { humanLead: bo }, h.human)
    const left = await h.chat.leaveGroup(channel.id, bo)
    expect(left.channel.group?.humanLead).toBeUndefined()
    const kept = await h.chat.updateGroup(left.channel.id, { humanLead: h.human }, h.human)
    await h.chat.addMember(kept.id, cy, h.human)
    expect((await h.chat.removeMember(kept.id, cy, h.human)).channel.group?.humanLead).toEqual(h.human)
  })
})
