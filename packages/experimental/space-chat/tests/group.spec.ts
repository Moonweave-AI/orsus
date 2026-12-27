/** Group creation, membership, reply routing, preferences, stop, and handoffs. */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import type { ChatChannel } from '../src/index.ts'
import { assertSpaceChatConfig, chatChannelMigration, chatChannelSchema, SpaceChat } from '../src/index.ts'
import { frameChatMessage } from '../src/frame.ts'
import { mentionedMembers } from '../src/service.ts'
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
const lead = ResidentId('resident-a')

async function group(h: ChatHarness): Promise<ChatChannel> {
  return h.chat.createGroup(h.human, { name: ' Launch ', outcome: 'Ship the beta', lead, members: [h.agentA, h.agentB] })
}

describe('createGroup', () => {
  it('reports the configured limits', async () => {
    expect((await boot()).chat.groupLimits())
      .toEqual({ maxGroupRecipients: 5, maxHandoffHops: 8, defaultHandoffHops: 6, groupRetentionDays: 30 })
  })

  it('stores trimmed rules with the creator first and a durable group scope', async () => {
    const h = await boot()
    const channel = await group(h)
    expect(channel.group).toEqual({ name: 'Launch', outcome: 'Ship the beta', lead, replyMode: 'lead', createdBy: h.human })
    expect(channel.members[0]).toEqual(h.human)
    expect(channel.scope.kind).toBe('group')
    expect(chatChannelSchema.parse(JSON.parse(JSON.stringify(channel)))).toEqual(channel)
    const reopened = await h.reopenChat()
    expect(reopened.channel(channel.id, h.human)).toEqual(channel)
  })

  it('refuses a bad size, a non-agent lead, blank text, and an agent creator', async () => {
    const h = await boot()
    await expect(h.chat.createGroup(h.human, { name: 'a', outcome: 'b', lead, members: [h.agentA] })).rejects.toMatchObject({ code: 'members-invalid' })
    const many = Array.from({ length: 7 }, (_, index) => ({ kind: 'human' as const, principal: `p${index}` }))
    await expect(h.chat.createGroup(h.human, { name: 'a', outcome: 'b', lead, members: many })).rejects.toMatchObject({ code: 'members-invalid' })
    await expect(h.chat.createGroup(h.human, { name: 'a', outcome: 'b', lead, members: [h.agentB, bo] })).rejects.toMatchObject({ code: 'group-invalid' })
    await expect(h.chat.createGroup(h.human, { name: ' ', outcome: 'b', lead, members: [h.agentA, bo] })).rejects.toMatchObject({ code: 'group-invalid' })
    await expect(h.chat.createGroup(h.agentA, { name: 'a', outcome: 'b', lead, members: [h.agentB, bo] })).rejects.toMatchObject({ code: 'actor-not-human' })
  })
})

describe('membership', () => {
  it('edits rules, adds and removes members, and protects the lead and the minimum size', async () => {
    const h = await boot()
    const channel = await group(h)
    const renamed = await h.chat.updateGroup(channel.id, { name: 'Beta', lead: h.agentB.resident }, h.human)
    expect(renamed.group).toEqual({ name: 'Beta', outcome: 'Ship the beta', lead: h.agentB.resident, replyMode: 'lead', createdBy: h.human })
    await expect(h.chat.updateGroup(channel.id, { lead: ResidentId('nobody') }, h.human)).rejects.toMatchObject({ code: 'group-invalid' })
    await expect(h.chat.removeMember(channel.id, h.agentB, h.human)).rejects.toMatchObject({ code: 'members-invalid' })
    await expect(h.chat.removeMember(channel.id, h.agentA, h.human)).rejects.toMatchObject({ code: 'members-invalid' })
    const added = await h.chat.addMember(channel.id, bo, h.human)
    expect(added.members).toHaveLength(4)
    await expect(h.chat.addMember(channel.id, bo, h.human)).resolves.toEqual(added)
    const removed = (await h.chat.removeMember(channel.id, h.agentA, h.human)).channel
    expect(removed.members).toHaveLength(3)
    await expect(h.chat.removeMember(channel.id, bo, bo)).rejects.toMatchObject({ code: 'members-invalid' })
    await expect(h.chat.removeMember(channel.id, h.agentA, h.human)).rejects.toMatchObject({ code: 'members-invalid' })
    const dm = await h.chat.openDirect(h.human, h.agentA)
    await expect(h.chat.updateGroup(dm.id, {}, h.human)).rejects.toMatchObject({ code: 'not-group' })
  })

  it('refuses a sixth recipient beyond the 6-seat group cap', async () => {
    const h = await boot()
    const people = Array.from({ length: 6 }, (_, index) => ({ kind: 'human' as const, principal: `p${index}` }))
    const channel = await h.chat.createGroup(h.human, { name: 'Big', outcome: 'x', lead, members: [h.agentA, ...people.slice(0, 3)] })
    const full = await h.chat.addMember(channel.id, people[4]!, h.human)
    expect(full.members).toHaveLength(6)
    await expect(h.chat.addMember(channel.id, bo, h.human)).rejects.toMatchObject({ code: 'members-invalid' })
  })
})

describe('reply routing', () => {
  it('sends an unaddressed message to the lead only, with the group frame', async () => {
    const h = await boot()
    h.residents.set(lead, view(lead, 'Ada', []))
    h.residents.set(h.agentB.resident, view(h.agentB.resident, 'Bea', []))
    const channel = await group(h)
    const posted = await h.chat.postMessage(h.human, { channelId: channel.id, content: 'status?' })
    expect(posted.deliveries.map(delivery => delivery.resident)).toEqual([lead])
    expect(h.directMessages).toHaveLength(1)
    expect(JSON.stringify(h.directMessages[0]!.message.content)).toMatch(/addressed\\":\\"lead/)
    expect(JSON.stringify(h.directMessages[0]!.message.content)).toContain('group_rules')
    expect(JSON.stringify(h.directMessages[0]!.message.content)).toContain('Coordinate visibly in chat')
    expect(JSON.stringify(h.directMessages[0]!.message.content)).not.toContain('do NOT call send_message')
  })

  it('resolves multi-word @<ResidentName> mentions longest-first and frames mention guidance without refusal text', async () => {
    const h = await boot()
    const role1 = ResidentId('resident-a')
    const role2 = ResidentId('resident-b')
    const role3 = ResidentId('resident-c')
    h.residents.set(role1, view(role1, 'test role', []))
    h.residents.set(role2, view(role2, 'test role 2', []))
    h.residents.set(role3, view(role3, 'test role 3', []))
    const channel = await h.chat.createGroup(h.human, {
      name: 'Roles', outcome: 'Coordinate tasks', lead: role1,
      members: [h.agentA, h.agentB, { kind: 'agent', resident: role3 }],
    })
    const posted = await h.chat.postMessage(h.human, {
      channelId: channel.id,
      content: '（@test role 2），@test role 3 please compare notes',
    })
    expect(posted.deliveries.map(delivery => delivery.resident)).toEqual([role2, role3])
    const deliveredText = JSON.stringify(h.directMessages.at(-1)!.message.content)
    expect(deliveredText).toMatch(/addressed\\":\\"mention/)
    expect(deliveredText).toContain('You were directly addressed in this group')
    expect(deliveredText).not.toContain('do NOT call send_message')
  })

  it('dispatches agent-to-agent group mentions with groupFrame up to hopCap and projects bus_send envelopes into the group', async () => {
    const h = await boot()
    h.residents.set(lead, view(lead, 'Ada', []))
    h.residents.set(h.agentB.resident, view(h.agentB.resident, 'Bea', []))
    const channel = await group(h)
    await h.chat.updateGroup(channel.id, { maxHops: 2 }, h.human)

    // Human starts the conversation.
    await h.chat.postMessage(h.human, { channelId: channel.id, content: 'coordinate this' })
    h.directMessages.length = 0

    // Hop 1: Agent A mentions Agent B by display name -> delivered with full groupFrame (addressed: 'mention').
    const hop1 = await h.chat.postMessage(h.agentA, { channelId: channel.id, content: '@Bea please review the diff' })
    expect(hop1.deliveries.map(delivery => delivery.resident)).toEqual([h.agentB.resident])
    const frameText = JSON.stringify(h.directMessages.at(-1)!.message.content)
    expect(frameText).toContain('group_json')
    expect(frameText).toMatch(/addressed\\":\\"mention/)
    expect(frameText).toContain('Ada')
    expect(frameText).toContain('Bea')

    // Hop 2: Agent B mentions Agent A -> still within maxHops (2).
    await h.clock.advance(1000)
    const hop2 = await h.chat.postMessage(h.agentB, { channelId: channel.id, content: '@Ada looks good, please check edge case' })
    expect(hop2.deliveries.map(delivery => delivery.resident)).toEqual([lead])

    // Hop 3: exceeds maxHops (2) -> loop guard blocks delivery.
    await h.clock.advance(1000)
    const hop3 = await h.chat.postMessage(h.agentA, { channelId: channel.id, content: '@Bea one more ping' })
    expect(hop3.deliveries).toEqual([])

    // Human message resets consecutive agent message counter.
    await h.clock.advance(1000)
    await h.chat.postMessage(h.human, { channelId: channel.id, content: 'continue' })
    await h.clock.advance(1000)
    const afterHuman = await h.chat.postMessage(h.agentA, { channelId: channel.id, content: '@Bea back to you' })
    expect(afterHuman.deliveries.map(delivery => delivery.resident)).toEqual([h.agentB.resident])

    // Bus envelope sent between group members is projected into the matching group channel.
    const thread = await h.bus.openThread(h.agentA, { topic: 'delegate', participants: [h.agentA, h.agentB], budgetRef: 'b' })
    const sent = await h.bus.send(h.agentA, { to: h.agentB, act: 'request', content: 'Run check', threadId: thread.id })
    await new Promise(resolve => setTimeout(resolve, 10))
    const messages = h.chat.messages(channel.id, h.human)
    expect(messages.some(item => item.envelopeId === sent.envelope.id && item.content === 'Run check')).toBe(true)
  })

  it('gives a named agent ownership and a reply to its author', async () => {
    const h = await boot()
    h.residents.set(lead, view(lead, 'Ada', []))
    h.residents.set(h.agentB.resident, view(h.agentB.resident, 'Bea', []))
    const channel = await group(h)
    const named = await h.chat.postMessage(h.human, { channelId: channel.id, content: `@agent:${h.agentB.resident} do it` })
    expect(named.deliveries.map(delivery => delivery.resident)).toEqual([h.agentB.resident])
    const answer = await h.chat.postMessage(h.agentB, { channelId: channel.id, content: 'done' })
    const reply = await h.chat.postMessage(h.human, { channelId: channel.id, content: 'thanks', refs: [{ kind: 'message', id: answer.message.id }] })
    expect(reply.deliveries.map(delivery => delivery.resident)).toEqual([h.agentB.resident])
    expect(JSON.stringify(h.directMessages.at(-1)!.message.content)).toMatch(/addressed\\":\\"reply/)
    const plain = await h.chat.postMessage(h.human, { channelId: channel.id, content: 'ok', refs: [{ kind: 'message', id: reply.message.id }] })
    expect(plain.deliveries.map(delivery => delivery.resident)).toEqual([lead])
  })

  it('delivers nothing when the lead is archived, and frames group messages only', async () => {
    const h = await boot()
    h.residents.set(lead, { ...view(lead, 'Ada', []), state: 'archived' })
    const channel = await group(h)
    const posted = await h.chat.postMessage(h.human, { channelId: channel.id, content: 'hello' })
    expect(posted.deliveries).toEqual([])
    expect(frameChatMessage({ author: h.human, channelId: channel.id, refs: [], content: 'x' })).not.toContain('group_json')
  })

  it('resolves mixed human and agent mentions symmetrically via mentionedMembers', () => {
    const members = [
      { kind: 'human' as const, principal: 'u-chika' },
      { kind: 'human' as const, principal: 'u-bo' },
      { kind: 'agent' as const, resident: ResidentId('r1') },
      { kind: 'agent' as const, resident: ResidentId('r2') },
    ]
    const names = new Map<string, string | readonly string[]>([
      ['u-chika', ['Chika Komari', 'chikakomari']],
      ['u-bo', 'Bo'],
      ['r1', 'test role'],
      ['r2', 'test role 2'],
    ])
    const found = mentionedMembers(
      '@Chika Komari @test role 2 please check with @human:u-bo and @agent:r1 and @chikakomari',
      members,
      names,
    )
    expect(found).toEqual([
      { kind: 'human', principal: 'u-chika' },
      { kind: 'agent', resident: ResidentId('r2') },
      { kind: 'human', principal: 'u-bo' },
      { kind: 'agent', resident: ResidentId('r1') },
    ])
  })

  it('populates <room_blackboard> with the last 20 non-deleted messages and renders <wave_assignment> via deliverStep', async () => {
    const h = await boot()
    h.residents.set(lead, view(lead, 'Ada', []))
    h.residents.set(h.agentB.resident, view(h.agentB.resident, 'Bea', []))
    const channel = await group(h)

    // Post 22 public messages and delete #2 so only the newest 20 non-deleted prior messages appear.
    for (let index = 1; index <= 22; index += 1) {
      await h.clock.advance(10)
      const author = index % 2 === 0 ? h.agentA : h.human
      const body = index === 22 ? `Long message ${'x'.repeat(760)}` : `msg-${index}`
      const res = await h.chat.postMessage(author, { channelId: channel.id, content: body })
      if (index === 2) await h.chat.deleteMessage(res.message.id, h.human)
    }

    h.directMessages.length = 0
    await h.clock.advance(10)
    expect(h.chat).toBeInstanceOf(SpaceChat)
    const spaceChat = h.chat as SpaceChat
    const delivery = await spaceChat.deliverStep({
      channelId: channel.id,
      resident: h.agentB.resident,
      author: h.human,
      content: 'Research 3D reconstruction',
      assignedSlice: 'Research 3D reconstruction only',
      waveLedger: [
        { assigneeName: 'Ada', slice: 'Research NLP and CV', status: 'running' },
        { assigneeName: 'Bea', slice: 'Research 3D reconstruction only', status: 'running' },
      ],
      humanNames: { [h.human.principal]: 'Chika' },
    })
    expect(delivery.status).toBe('delivered')
    const text = h.directMessages.at(-1)!.message.content
      .map(part => ('text' in part ? part.text : ''))
      .join('\n')

    expect(text).toContain('<room_blackboard>')
    expect(text).toContain('</room_blackboard>')
    expect(text).not.toContain('msg-1\n')
    expect(text).not.toContain('msg-2\n')
    expect(text).toContain('[Human: Chika] msg-3')
    expect(text).toContain('[Agent: Ada] msg-4')
    expect(text).toContain('Long message ')
    expect(text).toContain('…')
    expect(text).toContain('<wave_assignment>')
    expect(text).toContain('Assigned exclusive slice: Research 3D reconstruction only')
    expect(text).toContain('<wave_ledger>')
    expect(text).toContain('- Ada [running]: Research NLP and CV')
    expect(text).toContain('- Bea [running]: Research 3D reconstruction only')
  })

  it('delivers sequential floor turns with <floor_control> and exposes replies posted after the trigger message', async () => {
    const h = await boot()
    h.residents.set(lead, view(lead, 'Ada', []))
    h.residents.set(h.agentB.resident, view(h.agentB.resident, 'Bea', []))
    const channel = await group(h)

    const spaceChat = h.chat as SpaceChat
    const trigger = await spaceChat.postMessage(h.human, {
      channelId: channel.id,
      content: '@Ada @Bea please respond in sequence',
      deliver: false,
    })
    await h.clock.advance(50)
    await spaceChat.postMessage(h.agentA, {
      channelId: channel.id,
      content: 'Ada checked in first with architectural findings.',
      deliver: false,
    })

    h.directMessages.length = 0
    const delivery = await spaceChat.deliverFloorTurn({
      channelId: channel.id,
      messageId: trigger.message.id,
      resident: h.agentB.resident,
      floorState: {
        turnPosition: 2,
        turnTotal: 2,
        previousSpeakers: ['Ada'],
        upcomingSpeakers: [],
        allowPass: true,
        isFinalTurn: true,
      },
      humanNames: { [h.human.principal]: 'Chika' },
      sponsorHuman: h.human,
    })
    expect(delivery.status).toBe('delivered')
    const text = h.directMessages.at(-1)!.message.content
      .map(part => ('text' in part ? part.text : ''))
      .join('\n')

    expect(text).toContain('<floor_control>')
    expect(text).toContain('You are agent 2 of 2 in this group turn.')
    expect(text).toContain('Already replied earlier in this round: Ada.')
    expect(text).toContain('output ONLY (pass)')
    expect(text).toContain('final speaker in this sequence')
    expect(text).toContain('<room_blackboard>')
    expect(text).toContain('[Agent: Ada] Ada checked in first with architectural findings.')
  })
})

describe('turns for a resident that cannot take them', () => {
  it('are skipped without reaching the resident', async () => {
    const h = await boot()
    h.residents.set(lead, view(lead, 'Ada', []))
    const channel = await group(h)
    const spaceChat = h.chat as SpaceChat
    const trigger = await spaceChat.postMessage(h.human, { channelId: channel.id, content: 'anyone?', deliver: false })
    h.residents.set(h.agentB.resident, { ...view(h.agentB.resident, 'Bea', []), state: 'archived' })
    h.directMessages.length = 0
    const skipped = { status: 'skipped', resident: h.agentB.resident, reason: 'unavailable' }
    const turn = { channelId: channel.id, resident: h.agentB.resident }
    await expect(spaceChat.deliverStep({ ...turn, author: h.human, content: 'work', assignedSlice: 'all' })).resolves.toEqual(skipped)
    await expect(spaceChat.deliverFloorTurn({ ...turn, messageId: trigger.message.id, floorState: {
      turnPosition: 1, turnTotal: 1, previousSpeakers: [], upcomingSpeakers: [], allowPass: false, isFinalTurn: true,
    } })).resolves.toEqual(skipped)
    expect(h.directMessages).toEqual([])
  })
})

describe('latestMessages', () => {
  it('returns the newest message of each channel the member belongs to', async () => {
    const h = await boot()
    const channel = await group(h)
    expect(h.chat.latestMessages(h.human).size).toBe(0)
    await h.chat.postMessage(h.human, { channelId: channel.id, content: 'first' })
    await h.clock.advance(1000)
    const second = await h.chat.postMessage(h.human, { channelId: channel.id, content: 'second' })
    const other = await h.chat.openDirect(bo, h.agentA)
    await h.chat.postMessage(bo, { channelId: other.id, content: 'private' })
    expect([...h.chat.latestMessages(h.human).values()].map(message => message.id)).toEqual([second.message.id])
  })
})

describe('preferences', () => {
  it('merges concurrent preference changes and never moves a clear cutoff backward', async () => {
    const h = await boot()
    const channel = await group(h)
    await h.chat.setPreference(channel.id, { hidden: true }, h.human)
    await Promise.all([
      h.chat.setPreference(channel.id, { pinned: true }, h.human),
      h.chat.setPreference(channel.id, { clearedThrough: { at: 2, id: 'new' } }, h.human),
      h.chat.setPreference(channel.id, { muted: true }, h.human),
    ])
    await h.chat.setPreference(channel.id, { clearedThrough: { at: 1, id: 'old' } }, h.human)
    const reopened = await h.reopenChat()
    expect(reopened.preferences(h.human).get(channel.id)).toMatchObject({
      hidden: false, muted: true, pinned: true, clearedThrough: { at: 2, id: 'new' },
    })
  })

  it('keeps pinned and hidden per member and survives restart', async () => {
    const h = await boot()
    const channel = await group(h)
    expect(h.chat.preferences(h.human).size).toBe(0)
    await h.chat.setPreference(channel.id, { pinned: true }, h.human)
    const both = await h.chat.setPreference(channel.id, { hidden: true }, h.human)
    expect(both).toEqual({ pinned: true, hidden: true })
    const reopened = await h.reopenChat()
    expect(reopened.preferences(h.human).get(channel.id)).toEqual(both)
    await expect(reopened.setPreference(channel.id, { pinned: true }, bo)).rejects.toMatchObject({ code: 'not-member' })
  })

  it('clears humanLead when that human leaves and falls back to first member for legacy groupCreator', async () => {
    const { groupCreator } = await import('../src/service.ts')
    const h = await boot()
    const channel = await h.chat.createGroup(h.human, {
      name: 'Lead Test', outcome: 'Ship', members: [bo, h.agentA, h.agentB], lead: lead, humanLead: bo,
    } as never)
    const removed = await h.chat.removeMember(channel.id, bo, h.human)
    expect(removed.channel.group?.humanLead).toBeUndefined()
    const legacy = { ...channel, group: { name: 'Lead Test', outcome: 'Ship', lead } }
    expect(groupCreator(legacy)).toEqual(channel.members[0])
  })
})

describe('session links', () => {
  it('stores each linked Session once, lists it for members only, and survives restart', async () => {
    const h = await boot()
    const channel = await group(h)
    expect(h.chat.sessionLinks(channel.id, h.human)).toEqual([])
    const first = await h.chat.linkSession(channel.id, 'sess-1', h.human)
    await h.clock.advance(1000)
    await expect(h.chat.linkSession(channel.id, 'sess-1', h.human)).resolves.toEqual(first)
    await h.chat.linkSession(channel.id, 'sess-2', h.human)
    const reopened = await h.reopenChat()
    expect(reopened.sessionLinks(channel.id, h.human).map(link => link.sessionId)).toEqual(['sess-1', 'sess-2'])
    expect(first).toMatchObject({ channelId: channel.id, linkedBy: h.human })
    expect(() => reopened.sessionLinks(channel.id, bo)).toThrow(expect.objectContaining({ code: 'not-member' }))
    await expect(reopened.linkSession(channel.id, 'sess-3', bo)).rejects.toMatchObject({ code: 'not-member' })
    await expect(reopened.linkSession(channel.id, ' ', h.human)).rejects.toMatchObject({ code: 'session-invalid' })
  })
})

describe('stop', () => {
  it('cancels only running agents that have a thread in this channel', async () => {
    const h = await boot()
    const channel = await group(h)
    h.threaded.set(lead, [channel.id])
    h.threaded.set(h.agentB.resident, [channel.id])
    h.running.add(lead)
    await expect(h.chat.stopAgents(channel.id, h.human)).resolves.toEqual([lead])
    expect(h.cancelled).toEqual([lead])
    h.running.add(h.agentB.resident)
    await expect(h.chat.stopAgents(channel.id, h.human, h.agentB.resident)).resolves.toEqual([h.agentB.resident])
    h.failures.openThread = new Error('closed')
    await expect(h.chat.stopAgents(channel.id, h.human)).resolves.toEqual([])
    await expect(h.chat.stopAgents(channel.id, h.agentA)).rejects.toMatchObject({ code: 'actor-not-human' })
  })
})

describe('handoffs', () => {
  it('lists agent exchanges inside the group, caps hops, and stops one', async () => {
    const h = await boot()
    const channel = await group(h)
    const thread = await h.bus.openThread(h.agentA, { topic: 'review', participants: [h.agentA, h.agentB], budgetRef: 'b' })
    const first = await h.bus.send(h.agentA, { to: h.agentB, act: 'request', content: 'review this', threadId: thread.id })
    expect(h.chat.handoffs(channel.id, h.human)).toEqual([
      { threadId: first.thread.id, from: lead, to: h.agentB.resident, state: 'asking', hops: 1, cap: 6, granted: 0, grantable: 0, ceiling: 6 },
    ])
    await h.bus.send(h.agentB, { to: h.agentA, act: 'accept', content: 'on it', threadId: first.thread.id })
    expect(h.chat.handoffs(channel.id, h.agentA)[0]?.state).toBe('working')
    await h.bus.send(h.agentA, { to: h.agentB, act: 'escalate', content: 'blocked', threadId: first.thread.id })
    expect(h.chat.handoffs(channel.id, h.human)[0]?.state).toBe('needs-you')
    await h.bus.send(h.agentB, { to: h.agentA, act: 'inform', content: 'again', threadId: first.thread.id })
    await h.bus.send(h.agentA, { to: h.agentB, act: 'inform', content: 'again', threadId: first.thread.id })
    await h.bus.send(h.agentB, { to: h.agentA, act: 'inform', content: 'again', threadId: first.thread.id })
    await h.bus.send(h.agentA, { to: h.agentB, act: 'inform', content: 'again', threadId: first.thread.id })
    await h.bus.send(h.agentB, { to: h.agentA, act: 'inform', content: 'again', threadId: first.thread.id }).catch(() => undefined)
    expect(h.chat.handoffs(channel.id, h.human)[0]?.state).toBe('capped')
    const other = await h.bus.openThread(h.agentB, { topic: 'other', participants: [h.agentA, h.agentB], budgetRef: 'b' })
    const second = await h.bus.send(h.agentB, { to: h.agentA, act: 'request', content: 'other', threadId: other.id })
    const stopped = await h.chat.stopHandoff(channel.id, second.thread.id, h.human)
    expect(stopped.state).toBe('frozen')
    expect(h.chat.handoffs(channel.id, h.human).find(item => item.threadId === second.thread.id)?.state).toBe('stopped')
    await expect(h.chat.stopHandoff(channel.id, 'missing', h.human)).rejects.toMatchObject({ code: 'message-not-found' })
    expect(h.chat.handoffs((await h.chat.openDirect(h.human, h.agentA)).id, h.human)).toEqual([])
  })
})

describe('allowing more handoffs', () => {
  const capped = async () => {
    const h = await boot()
    const channel = await group(h)
    await h.chat.updateGroup(channel.id, { maxHops: 2 }, h.human)
    const thread = await h.bus.openThread(h.agentA, { topic: 'loop', participants: [h.agentA, h.agentB], budgetRef: 'b' })
    let sent = 0
    const say = async (count: number) => {
      for (let index = 0; index < count; index++) {
        const [from, to] = sent++ % 2 === 0 ? [h.agentA, h.agentB] : [h.agentB, h.agentA]
        await h.bus.send(from, { to, act: 'inform', content: 'more', threadId: thread.id })
      }
    }
    const frozen = () => vi.waitFor(() => { expect(h.bus.thread(thread.id)?.state).toBe('frozen') })
    await say(3)
    await frozen()
    return { h, channel, thread, say, frozen }
  }

  it('adds two to one thread, records who and when, and opens it again', async () => {
    const { h, channel, thread } = await capped()
    expect(h.chat.handoffs(channel.id, h.human)[0]).toMatchObject({ state: 'capped', cap: 2, granted: 0, grantable: 2 })
    expect(await h.chat.allowHandoffs(channel.id, thread.id, h.human)).toMatchObject({ cap: 4, granted: 2, grantable: 0 })
    expect(h.bus.thread(thread.id)?.state).toBe('open')
    const reopened = await h.reopenChat()
    expect(reopened.channel(channel.id, h.human)?.handoffGrants).toEqual([
      { threadId: thread.id, hops: 2, by: h.human, at: h.clock.now().getTime() },
    ])
  })

  it('adds grants up to the deployment limit and then offers no more', async () => {
    const { h, channel, thread, say, frozen } = await capped()
    for (const cap of [4, 6]) {
      expect(await h.chat.allowHandoffs(channel.id, thread.id, h.human)).toMatchObject({ cap })
      await say(2)
      await frozen()
    }
    expect(h.chat.handoffs(channel.id, h.human)[0]).toMatchObject({ state: 'capped', cap: 6, grantable: 0, ceiling: 6 })
    await expect(h.chat.allowHandoffs(channel.id, thread.id, h.human)).rejects.toMatchObject({ code: 'group-invalid' })
  })

  it('refuses an agent and leaves the thread frozen', async () => {
    const { h, channel, thread } = await capped()
    await expect(h.chat.allowHandoffs(channel.id, thread.id, h.agentA)).rejects.toMatchObject({ code: 'actor-not-human' })
    expect(h.bus.thread(thread.id)?.state).toBe('frozen')
  })

  it('leaves a thread the bus froze for another reason frozen', async () => {
    const { h, channel, thread } = await capped()
    await h.bus.unfreeze(thread.id, h.human)
    await h.bus.freeze(thread.id, 'loop', h.human)
    expect(h.chat.handoffs(channel.id, h.human)[0]).toMatchObject({ state: 'capped', grantable: 0 })
    await expect(h.chat.allowHandoffs(channel.id, thread.id, h.human)).rejects.toMatchObject({ code: 'group-invalid' })
    expect(h.bus.thread(thread.id)).toMatchObject({ state: 'frozen', frozenReason: 'loop' })
  })

  it('allows more on a thread that reached its limit while the bus could not freeze it', async () => {
    const h = await boot()
    h.ctx.logger.error = (() => undefined) as never
    h.bus.freeze = () => Promise.reject(new Error('bus down'))
    const channel = await group(h)
    await h.chat.updateGroup(channel.id, { maxHops: 2 }, h.human)
    const thread = await h.bus.openThread(h.agentA, { topic: 'loop', participants: [h.agentA, h.agentB], budgetRef: 'b' })
    for (const [from, to] of [[h.agentA, h.agentB], [h.agentB, h.agentA], [h.agentA, h.agentB]] as const) {
      await h.bus.send(from, { to, act: 'inform', content: 'more', threadId: thread.id })
    }
    expect(h.chat.handoffs(channel.id, h.human)[0]?.state).toBe('capped')
    expect(await h.chat.allowHandoffs(channel.id, thread.id, h.human)).toMatchObject({ cap: 4, granted: 2 })
    expect(h.bus.thread(thread.id)?.state).toBe('open')
  })

  it('counts what was allowed for each thread on its own', async () => {
    const { h, channel, thread } = await capped()
    const other = await h.bus.openThread(h.agentA, { topic: 'other', participants: [h.agentA, h.agentB], budgetRef: 'b' })
    await h.bus.send(h.agentA, { to: h.agentB, act: 'inform', content: 'more', threadId: other.id })
    await h.chat.allowHandoffs(channel.id, thread.id, h.human)
    const granted = new Map(h.chat.handoffs(channel.id, h.human).map(item => [item.threadId, item.granted]))
    expect(granted.get(thread.id)).toBe(2)
    expect(granted.get(other.id)).toBe(0)
  })

  it('refuses a thread that is not at its limit or not listed', async () => {
    const { h, channel, thread } = await capped()
    await h.chat.allowHandoffs(channel.id, thread.id, h.human)
    await expect(h.chat.allowHandoffs(channel.id, thread.id, h.human)).rejects.toMatchObject({ code: 'group-invalid' })
    await expect(h.chat.allowHandoffs(channel.id, 'missing', h.human)).rejects.toMatchObject({ code: 'message-not-found' })
  })

  it('records one grant when two calls overlap', async () => {
    const { h, channel, thread } = await capped()
    const results = await Promise.allSettled([1, 2].map(() => h.chat.allowHandoffs(channel.id, thread.id, h.human)))
    expect(results.map(result => result.status)).toEqual(['fulfilled', 'rejected'])
    expect(h.chat.channel(channel.id, h.human)?.handoffGrants).toHaveLength(1)
  })

  it('takes the grant back when the thread cannot be reopened', async () => {
    const { h, channel, thread } = await capped()
    h.bus.unfreeze = () => Promise.reject(new Error('bus down'))
    await expect(h.chat.allowHandoffs(channel.id, thread.id, h.human)).rejects.toThrow('bus down')
    expect(h.chat.channel(channel.id, h.human)?.handoffGrants ?? []).toEqual([])
  })

  it('records a takeover as the member stopping the thread', async () => {
    const { h, channel, thread } = await capped()
    await h.chat.stopHandoff(channel.id, thread.id, h.human)
    expect(h.bus.thread(thread.id)).toMatchObject({ frozenReason: 'Stopped from the group', frozenBy: h.human })
    expect(h.chat.handoffs(channel.id, h.human)[0]?.state).toBe('stopped')
  })
})

describe('forwarded copies of a deleted message', () => {
  it('stores and returns no text until the original is restored', async () => {
    const h = await boot()
    const channel = await group(h)
    const other = await group(h)
    const original = (await h.chat.postMessage(h.human, { channelId: channel.id, content: 'secret plan' })).message
    const copy = (await h.chat.postMessage(h.human, { channelId: other.id, content: 'secret plan', forwardedFrom: original.id })).message
    await h.chat.deleteMessage(original.id, h.human)
    const gone = h.chat.message(copy.id, h.agentA)
    expect(gone).toMatchObject({ content: '', originalDeleted: true })
    expect(gone).not.toHaveProperty('withheld')
    expect(JSON.stringify(h.chat.messages(other.id, h.agentA))).not.toContain('secret plan')
    await expect(h.chat.editMessage(copy.id, 'x', h.human)).rejects.toMatchObject({ code: 'message-deleted' })
    await h.chat.restoreMessage(original.id, h.human)
    expect(h.chat.message(copy.id, h.agentA)).toMatchObject({ content: 'secret plan' })
    expect(h.chat.message(copy.id, h.agentA)?.originalDeleted).toBeUndefined()
  })

  it('keeps the text of a copy when two members delete the original at once', async () => {
    const h = await boot()
    const channel = await group(h)
    const other = await group(h)
    const attachments = [{ fileName: 'plan.txt', mediaType: 'text/plain', data: 'SGVsbG8=' }]
    const original = (await h.chat.postMessage(h.human, { channelId: channel.id, content: 'secret plan' })).message
    const copy = (await h.chat.postMessage(h.human, {
      channelId: other.id, content: 'secret plan', attachments, forwardedFrom: original.id,
    })).message
    await Promise.all([h.chat.deleteMessage(original.id, h.human), h.chat.deleteMessage(original.id, h.human)])
    const gone = h.chat.message(copy.id, h.agentA)
    expect(gone).toMatchObject({ content: '', originalDeleted: true })
    expect(gone).not.toHaveProperty('attachments')
    await Promise.all([h.chat.restoreMessage(original.id, h.human), h.chat.restoreMessage(original.id, h.human)])
    expect(h.chat.message(copy.id, h.agentA)).toMatchObject({ content: 'secret plan', attachments })
  })

  it('refuses a change to a copy, whose readers see the original', async () => {
    const h = await boot()
    const channel = await group(h)
    const original = (await h.chat.postMessage(h.human, { channelId: channel.id, content: 'plan' })).message
    const copy = (await h.chat.postMessage(h.human, { channelId: channel.id, content: 'plan', forwardedFrom: original.id })).message
    await expect(h.chat.editMessage(copy.id, 'x', h.human)).rejects.toMatchObject({ code: 'message-forbidden' })
    expect(h.chat.message(copy.id, h.human)?.content).toBe('plan')
  })

  it('refuses a new copy of a deleted original and drops kept text when the original is purged', async () => {
    const h = await boot()
    const channel = await group(h)
    const other = await group(h)
    const original = (await h.chat.postMessage(h.human, { channelId: channel.id, content: 'secret plan' })).message
    const copy = (await h.chat.postMessage(h.human, { channelId: other.id, content: 'secret plan', forwardedFrom: original.id })).message
    await h.chat.deleteMessage(original.id, h.human)
    await expect(h.chat.postMessage(h.human, { channelId: other.id, content: 'secret plan', forwardedFrom: original.id }))
      .rejects.toMatchObject({ code: 'message-deleted' })
    await h.chat.deleteGroup(channel.id, h.human)
    await h.clock.advance(31 * 86_400_000)
    expect(await h.chat.purgeExpiredGroups()).toBe(1)
    const stored = h.ctx.storageDomain.get('chat_message')!.table('message').get(copy.id)
    expect(stored).toMatchObject({ content: '', originalDeleted: true })
    expect(stored).not.toHaveProperty('withheld')
  })
})

describe('handoff edge cases', () => {
  it('shows a finished exchange as done and reports a failed hop-cap freeze', async () => {
    const h = await boot()
    const channel = await group(h)
    const thread = await h.bus.openThread(h.agentA, { topic: 'quick', participants: [h.agentA, h.agentB], budgetRef: 'b' })
    await h.bus.send(h.agentA, { to: h.agentB, act: 'request', content: 'q', threadId: thread.id })
    await h.bus.send(h.agentB, { to: h.agentA, act: 'inform', content: 'a', threadId: thread.id })
    expect(h.chat.handoffs(channel.id, h.human)[0]?.state).toBe('done')
    const reported: unknown[] = []
    h.ctx.logger.error = ((error: unknown) => { reported.push(error) }) as never
    const frozen = h.bus.freeze.bind(h.bus)
    h.bus.freeze = () => Promise.reject(new Error('bus down'))
    for (let index = 0; index < 6; index++) {
      await h.bus.send(h.agentA, { to: h.agentB, act: 'inform', content: 'more', threadId: thread.id }).catch(() => undefined)
    }
    await new Promise(resolve => setTimeout(resolve, 20))
    h.bus.freeze = frozen
    expect(reported.length).toBeGreaterThan(0)
  })

  it('shows a closed exchange as done whatever its last act was', async () => {
    const h = await boot()
    const channel = await group(h)
    const thread = await h.bus.openThread(h.agentA, { topic: 'over', participants: [h.agentA, h.agentB], budgetRef: 'b' })
    await h.bus.send(h.agentA, { to: h.agentB, act: 'request', content: 'q', threadId: thread.id })
    const threads = h.bus.threads.bind(h.bus)
    h.bus.threads = member => threads(member).map(item => ({ ...item, state: 'closed' as const }))
    expect(h.chat.handoffs(channel.id, h.human)[0]?.state).toBe('done')
  })

  it('shows an open exchange past the hop cap as capped when the freeze failed', async () => {
    const h = await boot()
    const channel = await group(h)
    h.ctx.logger.error = (() => undefined) as never
    h.bus.freeze = () => Promise.reject(new Error('bus down'))
    const thread = await h.bus.openThread(h.agentA, { topic: 'long', participants: [h.agentA, h.agentB], budgetRef: 'b' })
    await h.bus.send(h.agentA, { to: h.agentB, act: 'request', content: 'q', threadId: thread.id })
    for (let index = 0; index < 3; index++) {
      await h.bus.send(h.agentB, { to: h.agentA, act: 'accept', content: 'a', threadId: thread.id })
      await h.bus.send(h.agentA, { to: h.agentB, act: 'request', content: 'q', threadId: thread.id })
    }
    expect(h.chat.handoffs(channel.id, h.human)[0]).toMatchObject({ state: 'capped', hops: 7 })
  })

  it('keeps version 1 channel rows readable', () => {
    expect(chatChannelMigration.prepare()).toEqual([])
  })
})

describe('identity grounding and AC3 context curation', () => {
  it('injects explicit <your_identity>, marks own blackboard messages as (you), and strips transient error notices', async () => {
    const h = await boot()
    h.residents.set(lead, view(lead, 'Role A', []))
    h.residents.set(h.agentB.resident, view(h.agentB.resident, 'Role B', []))
    const channel = await group(h)

    await h.chat.postMessage(h.agentB, {
      channelId: channel.id,
      content: 'Unable to reply: llm-pi-ai: no credential for provider route "openai"',
    })
    await h.chat.postMessage(h.agentB, {
      channelId: channel.id,
      content: 'Concrete finding on harness architecture.',
    })
    await h.chat.postMessage(h.agentA, {
      channelId: channel.id,
      content: 'Stopped after reaching the maximum number of steps before finishing the reply.',
    })

    h.directMessages.length = 0
    await h.chat.postMessage(h.human, {
      channelId: channel.id,
      content: '@Role B 请继续补充细节',
      route: [h.agentB.resident],
    })
    expect(h.directMessages).toHaveLength(1)
    const delivered = JSON.stringify(h.directMessages[0]!.message.content)
    expect(delivered).toContain('<your_identity>')
    expect(delivered).toContain('Role B')
    expect(delivered).toContain('NOT the group lead')
    expect(delivered).toContain('[Agent: Role B (you)] Concrete finding on harness architecture.')
    expect(delivered).not.toContain('Unable to reply:')
    expect(delivered).not.toContain('Stopped after reaching the maximum number of steps')
  })
})

describe('config', () => {
  it('rejects limits outside their range', () => {
    const valid = { maxGroupRecipients: 5, maxHandoffHops: 6, groupRetentionDays: 30 }
    expect(() => { assertSpaceChatConfig({ ...valid, groupRetentionDays: 0 }) }).toThrow(/groupRetentionDays/)
    expect(() => { assertSpaceChatConfig({ ...valid, maxGroupRecipients: 1 }) }).toThrow(/maxGroupRecipients/)
    expect(() => { assertSpaceChatConfig({ maxGroupRecipients: 5, maxHandoffHops: 0, groupRetentionDays: 30 }) }).toThrow(/maxHandoffHops/)
    expect(() => { assertSpaceChatConfig({ ...valid, defaultHandoffHops: 21 }) }).toThrow(/defaultHandoffHops/)
    expect(() => { assertSpaceChatConfig({ ...valid, defaultHandoffHops: 6 }) }).not.toThrow()
  })
})

describe('what automations hear', () => {
  it('announces a message of a person in a group, with who may read it, and nothing else', async () => {
    const h = await boot()
    const heard: unknown[] = []
    h.ctx.on('space/group-message', (posted) => { heard.push(posted) })
    const channel = await group(h)
    const posted = await h.chat.postMessage(h.human, { channelId: channel.id, content: 'Ship it?' })
    await h.chat.postMessage(h.agentA, { channelId: channel.id, content: 'Soon.' })
    const direct = await h.chat.createChannel({ scope: { kind: 'dm', ref: 'dm-1' }, members: [h.human, bo] })
    await h.chat.postMessage(h.human, { channelId: direct.id, content: 'Between us' })
    expect(heard).toEqual([{
      messageId: posted.message.id, groupId: channel.id, groupName: 'Launch', authorId: h.human.principal, text: 'Ship it?',
      at: posted.message.createdAt, memberIds: [h.human.principal, h.agentA.resident, h.agentB.resident],
    }])
  })
})

describe('a send that is retried', () => {
  it('stores one message per request id, also while the first is still being stored', async () => {
    const h = await boot()
    const channel = await group(h)
    const spaceChat = h.chat as SpaceChat
    const post = () => spaceChat.postMessage(h.human, { channelId: channel.id, content: '@Ada go', deliver: false, requestId: 'req-1' })
    const [first, second] = await Promise.all([post(), post()])
    const third = await post()
    expect(first.repeated).toBeUndefined()
    expect([second.repeated, third.repeated]).toEqual([true, true])
    expect(new Set([first.message.id, second.message.id, third.message.id]).size).toBe(1)
    expect(spaceChat.messages(channel.id, h.human)).toHaveLength(1)
    // The retry still learns whom the message is for, so a send that stopped half way can be finished.
    expect(third.pending).toEqual(first.pending)
    expect(first.pending).toEqual([{ resident: lead, mentioned: true }])
    const other = await spaceChat.postMessage(h.human, { channelId: channel.id, content: 'next', deliver: false, requestId: 'req-2' })
    expect(other.message.id).not.toBe(first.message.id)
  })
})

describe('one round turn', () => {
  async function delivered(extra: Partial<Parameters<SpaceChat['deliverFloorTurn']>[0]>) {
    const h = await boot()
    const channel = await group(h)
    const spaceChat = h.chat as SpaceChat
    const trigger = await spaceChat.postMessage(h.human, { channelId: channel.id, content: '@Ada go', deliver: false })
    h.directMessages.length = 0
    const result = await spaceChat.deliverFloorTurn({
      channelId: channel.id, messageId: trigger.message.id, resident: lead, sponsorHuman: h.human, ...extra,
    })
    const message = h.directMessages.at(-1)!
    return { result, message, text: message.message.content.map(part => ('text' in part ? part.text : '')).join('\n') }
  }

  it('carries the cancel signal, gives a repeated turn its own message id, and omits floor control for a lone turn', async () => {
    const signal = new AbortController().signal
    const { message, text } = await delivered({ signal, turnKey: 'again-1' })
    expect(message.signal).toBe(signal)
    expect(message.messageId.endsWith(':floor:again-1')).toBe(true)
    expect(text).not.toContain('<floor_control>')
  })

  it('tells an Agent who works beside it and who gets its result', async () => {
    const { text } = await delivered({ floorState: {
      turnPosition: 2, turnTotal: 3, previousSpeakers: [], upcomingSpeakers: ['Cy'], concurrentSpeakers: ['Bea'],
      handedOverBy: 'Ada', allowPass: false,
    } })
    expect(text).toContain('Working at the same time as you: Bea.')
    expect(text).toContain('Queued to start after you: Cy.')
    expect(text).toContain('When you finish, the results go back to Ada, who handed this work to you.')
  })

  it('tells the Agent that handed work over how each teammate ended', async () => {
    const { text } = await delivered({ floorState: {
      turnPosition: 1, turnTotal: 3, previousSpeakers: [], upcomingSpeakers: [],
      returned: [{ name: 'Bea', outcome: 'replied' }, { name: 'Cy', outcome: 'no-reply' }, { name: 'Dee', outcome: 'stopped' }],
    } })
    expect(text).toContain('- Bea: replied')
    expect(text).toContain('- Cy: ended without a reply')
    expect(text).toContain('- Dee: was stopped by a person')
    expect(text).not.toContain('You are agent')
  })

  it('says when the turn starts without memory', async () => {
    const h = await boot()
    const channel = await group(h)
    const admit = h.admitDirect.current
    h.admitDirect.current = async message => ({ ...await admit(message), withoutMemory: true }) as never
    const spaceChat = h.chat as SpaceChat
    const trigger = await spaceChat.postMessage(h.human, { channelId: channel.id, content: '@Ada go', deliver: false })
    await expect(spaceChat.deliverFloorTurn({
      channelId: channel.id, messageId: trigger.message.id, resident: lead, sponsorHuman: h.human,
    })).resolves.toMatchObject({ status: 'delivered', withoutMemory: true })
  })
})
