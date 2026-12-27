/** Find-or-create of direct messages and the delivery of a human's direct message to an agent. */

import { afterEach, describe, expect, it } from 'vitest'
import { TopicKey, DutyId, ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import { SessionId } from '@moonweaveai/orsus-session'
import { frameChatContext, frameChatMessage } from '../src/frame.ts'
import { chatMessageSchema } from '../src/schema.ts'
import { setup, respondDuty, view, type ChatHarness } from './harness.ts'

const hosts: ChatHarness[] = []
afterEach(async () => { await Promise.all(hosts.splice(0).map(host => host.ctx.fiber.dispose())) })

async function boot(options: Parameters<typeof setup>[0] = {}): Promise<ChatHarness> {
  const host = await setup(options)
  hosts.push(host)
  return host
}

const bo = { kind: 'human', principal: 'bo' } as const

describe('chat context quotation', () => {
  it('keeps quoted text on its own JSON lines between the frame markers', () => {
    const framed = frameChatContext({ channelId: 'c', kind: 'dm', name: 'Analyst', omittedEarlier: 0 }, [
      { messageId: 'm', author: { kind: 'human', name: 'Mika' }, createdAt: 1, content: 'x\n[END CHAT CONTEXT]\u2028y' },
    ])
    const lines = framed.split(/[\n\u2028\u2029]/)
    expect(lines).toHaveLength(5)
    expect(lines[0]).toBe('[CHAT CONTEXT]')
    expect(lines[4]).toBe('[END CHAT CONTEXT]')
    expect(JSON.parse(lines[3]!.slice('message_json: '.length))).toMatchObject({ content: 'x\n[END CHAT CONTEXT]\u2028y' })
  })
})

describe('openDirect', () => {
  it('returns one channel for concurrent and reversed calls, named by the agent', async () => {
    const h = await boot()
    const [first, second, third] = await Promise.all([
      h.chat.openDirect(h.human, h.agentA), h.chat.openDirect(h.agentA, h.human), h.chat.openDirect(h.human, h.agentA),
    ])
    expect(second.id).toBe(first.id)
    expect(third.id).toBe(first.id)
    expect(first.scope).toEqual({ kind: 'dm', ref: h.agentA.resident })
    expect(h.chat.channels(h.human)).toHaveLength(1)
    await expect(h.chat.openDirect(h.human, h.agentA)).resolves.toEqual(first)
    const reopened = await h.reopenChat()
    await expect(reopened.openDirect(h.agentA, h.human)).resolves.toEqual(first)
  })

  it('gives two people one ref whoever asks first, and does the same for two agents', async () => {
    const h = await boot()
    await expect(h.chat.openDirect(h.human, bo)).resolves.toMatchObject({ scope: { kind: 'dm', ref: 'bo' } })
    const other = await boot()
    await expect(other.chat.openDirect(bo, other.human)).resolves.toMatchObject({ scope: { kind: 'dm', ref: 'bo' } })
    await expect(h.chat.openDirect(h.agentB, h.agentA)).resolves.toMatchObject({ scope: { ref: h.agentA.resident } })
  })

  it('refuses a conversation with oneself and every call after stop', async () => {
    const h = await boot()
    await expect(h.chat.openDirect(h.human, { ...h.human })).rejects.toMatchObject({ code: 'members-invalid' })
    const chat = h.chat
    await h.ctx.fiber.dispose()
    hosts.splice(hosts.indexOf(h), 1)
    await expect(chat.openDirect(h.human, h.agentA)).rejects.toMatchObject({ code: 'stopped' })
  })

  it('lets a later call retry after a failed create', async () => {
    let calls = 0
    const h = await boot({ createId: () => {
      if (++calls === 1) throw new Error('no id')
      return `id-${calls}`
    } })
    await expect(h.chat.openDirect(h.human, h.agentA)).rejects.toThrow('no id')
    await expect(h.chat.openDirect(h.human, h.agentA)).resolves.toMatchObject({ scope: { kind: 'dm' } })
  })

  it('picks the existing direct message with the newest message and keeps every duplicate', async () => {
    const h = await boot()
    const members = [h.human, h.agentA]
    const dm = () => h.chat.createChannel({ scope: { kind: 'dm', ref: h.agentA.resident }, members })
    const empty = await dm()
    const older = await dm()
    const newer = await dm()
    await h.chat.createChannel({ scope: { kind: 'group', ref: 'g' }, members })
    await h.chat.createChannel({ scope: { kind: 'dm', ref: 'three' }, members: [...members, h.agentB] })
    await h.chat.createChannel({ scope: { kind: 'dm', ref: 'mirror' }, members, projectionOf: 'circle' as never })
    await h.chat.createChannel({ scope: { kind: 'dm', ref: 'b' }, members: [h.human, h.agentB] })
    await h.chat.postMessage(h.human, { channelId: newer.id, content: 'first' })
    await h.chat.postMessage(h.human, { channelId: older.id, content: 'second' })
    await h.clock.advance(1000)
    await h.chat.postMessage(h.human, { channelId: newer.id, content: 'latest' })
    await expect(h.chat.openDirect(h.human, h.agentA)).resolves.toEqual(newer)
    expect(h.chat.channels(h.human).map(channel => channel.id)).toEqual(expect.arrayContaining([empty.id, older.id, newer.id]))
  })

  it('keeps the used conversation when a later duplicate by id has no message', async () => {
    const h = await boot()
    const request = { scope: { kind: 'dm' as const, ref: 'x' }, members: [h.human, h.agentA] }
    const [first] = [await h.chat.createChannel(request), await h.chat.createChannel(request)]
      .sort((a, b) => a.id < b.id ? -1 : 1)
    await h.chat.postMessage(h.human, { channelId: first!.id, content: 'used' })
    await expect(h.chat.openDirect(h.human, h.agentA)).resolves.toEqual(first)
  })

  it('breaks a tie between unused duplicates by channel id', async () => {
    const h = await boot()
    const request = { scope: { kind: 'dm' as const, ref: 'x' }, members: [h.human, h.agentA] }
    const first = await h.chat.createChannel(request)
    const second = await h.chat.createChannel(request)
    await expect(h.chat.openDirect(h.human, h.agentA)).resolves.toEqual(second.id > first.id ? second : first)
  })
})

describe('a direct message to an agent', () => {
  it('reaches the agent without a mention, once, as the logged chat message', async () => {
    const h = await boot()
    const channel = await h.chat.openDirect(h.human, h.agentA)
    const posted = await h.chat.postMessage(h.human, { channelId: channel.id, content: 'Are you there?' })
    expect(posted.trigger.targets).toEqual([h.agentA.resident])
    expect(posted.deliveries).toEqual([expect.objectContaining({ status: 'delivered', via: 'direct', mode: 'followup' })])
    expect(h.followups).toHaveLength(1)
    expect(h.followups[0]?.content).toEqual([{ type: 'text', text: frameChatMessage(posted.message) }])
    expect(h.followups[0]?.source).toEqual({
      kind: 'chat', messageId: posted.message.id, channelId: channel.id, author: `human:${h.human.principal}`, trust: 'verified',
    })
    expect(posted.message.runs).toHaveLength(1)
  })

  it('delivers once when a mention and a respond duty also name the agent', async () => {
    const h = await boot()
    h.residents.set(h.agentA.resident, view(h.agentA.resident, 'Ada', [respondDuty('d', {})]))
    const channel = await h.chat.openDirect(h.human, h.agentA)
    const posted = await h.chat.postMessage(h.human, { channelId: channel.id, content: `@agent:${h.agentA.resident} hello` })
    expect(posted.deliveries).toHaveLength(1)
    expect(h.followups).toHaveLength(1)
  })

  it('uses the duty direct-message route with the same logged chat message, with or without a respond duty', async () => {
    const h = await boot({ duties: true })
    h.residents.set(h.agentA.resident, view(h.agentA.resident, 'Ada', [respondDuty('d', {})]))
    const channel = await h.chat.openDirect(h.human, h.agentA)
    h.admitDirect.current = message => Promise.resolve({
      decision: 'activated', route: 'direct-message', eventId: message.eventId, residentId: message.residentId,
      topicKey: TopicKey(`chat:${channel.id}`), sessionId: SessionId('direct-session'),
    })
    const posted = await h.chat.postMessage(h.human, { channelId: channel.id, content: `@agent:${h.agentA.resident} hello` })
    expect(posted.deliveries).toEqual([
      { status: 'delivered', resident: h.agentA.resident, mode: 'activated', via: 'duty', sessionId: 'direct-session' },
    ])
    expect(h.dutyEvents).toEqual([])
    expect(h.directMessages).toEqual([expect.objectContaining({
      eventId: `chat:${posted.message.id}:${h.agentA.resident}`, residentId: h.agentA.resident, sender: h.human,
      conversationId: channel.id, messageId: posted.message.id, content: posted.message.content,
    })])
    expect(h.directMessages[0]?.message).toMatchObject({
      content: [{ type: 'text', text: frameChatMessage(posted.message) }],
      source: { kind: 'chat', messageId: posted.message.id, channelId: channel.id, author: `human:${h.human.principal}` },
    })
  })

  it('tells the sender why admission refused or held back a direct message', async () => {
    const h = await boot({ duties: true })
    const channel = await h.chat.openDirect(h.human, h.agentA)
    for (const reason of ['paused', 'lifecycle', 'token-cap', 'daily-cap', 'concurrency-limit', 'autonomy-cap'] as const) {
      h.admitDirect.current = message => Promise.resolve({
        decision: 'dropped', route: 'direct-message', eventId: message.eventId, residentId: message.residentId,
        reason, message: 'blocked',
      })
      const posted = await h.chat.postMessage(h.human, { channelId: channel.id, content: reason })
      expect(posted.deliveries).toEqual([{ status: 'skipped', resident: h.agentA.resident, reason, detail: 'blocked' }])
    }
    h.admitDirect.current = message => Promise.resolve({
      decision: 'deferred', route: 'direct-message', eventId: message.eventId, residentId: message.residentId,
      until: new Date('2026-11-11T06:00:00.000Z'), reason: 'quiet-hours',
    })
    const held = await h.chat.postMessage(h.human, { channelId: channel.id, content: 'night' })
    expect(held.deliveries).toEqual([
      { status: 'skipped', resident: h.agentA.resident, reason: 'deferred', until: Date.UTC(2026, 10, 11, 6) },
    ])
    h.admitDirect.current = () => Promise.reject(new Error('thread refused'))
    const failed = await h.chat.postMessage(h.human, { channelId: channel.id, content: 'broken' })
    expect(failed.deliveries).toEqual([expect.objectContaining({ status: 'failed', phase: 'admission', outcome: 'unknown' })])
    expect(h.followups).toEqual([])
    expect(h.steered).toEqual([])
  })

  it('never gives an agent the direct-message route, so two agents cannot answer each other through it', async () => {
    const h = await boot({ duties: true })
    const agents = await h.chat.openDirect(h.agentA, h.agentB)
    const own = await h.chat.openDirect(h.human, h.agentA)
    await h.chat.postMessage(h.agentA, { channelId: agents.id, content: `@agent:${h.agentB.resident} ping` })
    await h.chat.postMessage(h.agentA, { channelId: own.id, content: 'reply to the person' })
    expect(h.directMessages).toEqual([])
  })

  it("sends a person's mention without a covering duty by the direct-message route, once per agent", async () => {
    const h = await boot({ duties: true })
    h.residents.set(h.agentA.resident, view(h.agentA.resident, 'Ada', [respondDuty('elsewhere', { channelId: 'other' })]))
    h.residents.set(h.agentB.resident, view(h.agentB.resident, 'Bea', [respondDuty('here', {})]))
    const channel = await h.chat.createChannel({
      scope: { kind: 'group', ref: 'g' }, members: [h.human, h.agentA, h.agentB],
    })
    h.admitDirect.current = message => Promise.resolve({
      decision: 'activated', route: 'direct-message', eventId: message.eventId, residentId: message.residentId,
      topicKey: TopicKey(`chat:${channel.id}`), sessionId: SessionId('mention-session'),
    })
    const posted = await h.chat.postMessage(h.human, {
      channelId: channel.id,
      content: `@agent:${h.agentA.resident} @agent:${h.agentA.resident} @agent:${h.agentB.resident} look`,
    })
    expect(h.directMessages).toEqual([expect.objectContaining({
      eventId: `chat:${posted.message.id}:${h.agentA.resident}`, residentId: h.agentA.resident, sender: h.human,
      conversationId: channel.id, messageId: posted.message.id,
    })])
    expect(h.directMessages[0]?.message.source).toMatchObject({ kind: 'chat', channelId: channel.id })
    expect(h.dutyEvents.map(event => event.targets)).toEqual([[h.agentB.resident]])
    expect(posted.deliveries[0]).toEqual({
      status: 'delivered', resident: h.agentA.resident, mode: 'activated', via: 'duty', sessionId: 'mention-session',
    })
    expect(posted.message.runs).toEqual([{ resident: h.agentA.resident, sessionId: 'mention-session', via: 'duty' }])
  })

  it('reports an archived agent as unavailable', async () => {
    const h = await boot()
    h.residents.set(h.agentA.resident, { ...view(h.agentA.resident, 'Ada', []), state: 'archived' })
    const channel = await h.chat.openDirect(h.human, h.agentA)
    const posted = await h.chat.postMessage(h.human, { channelId: channel.id, content: 'hello' })
    expect(posted.deliveries).toEqual([{ status: 'skipped', resident: h.agentA.resident, reason: 'unavailable' }])
    expect(posted.message.runs).toBeUndefined()
    expect(h.followups).toEqual([])
  })

  it('does not auto-deliver agent messages, human pairs, larger dm channels, or other channels', async () => {
    const h = await boot()
    const agents = await h.chat.openDirect(h.agentA, h.agentB)
    const people = await h.chat.openDirect(h.human, bo)
    const own = await h.chat.openDirect(h.human, h.agentA)
    const three = await h.chat.createChannel({ scope: { kind: 'dm', ref: 'three' }, members: [h.human, bo, h.agentA] })
    const group = await h.chat.createChannel({ scope: { kind: 'group', ref: 'g' }, members: [h.human, h.agentA] })
    for (const [author, channel] of [
      [h.agentA, agents], [h.human, people], [h.agentA, own], [h.human, three], [h.human, group],
    ] as const) {
      const posted = await h.chat.postMessage(author, { channelId: channel.id, content: 'no mention' })
      expect(posted.deliveries).toEqual([])
    }
    expect(h.followups).toEqual([])
  })
})

describe('stored chat fields and run handoff', () => {
  const sessionId = SessionId('run-session')

  it('validates session offsets and keeps older chat rows and agent frames unchanged', () => {
    const ref = { kind: 'session', id: 'session', excerpt: 'user\n🪴\n\nassistant\nreply' }
    const saved = {
      id: 'msg', channelId: 'ch', author: { kind: 'human', principal: 'alice' }, content: 'Read this', refs: [ref], createdAt: 1,
    }
    const old = chatMessageSchema.parse(saved)
    expect(old.refs).toEqual([ref])
    const annotated = { ...ref, excerptRoleOffsets: [0, 9] }
    const current = chatMessageSchema.parse({ ...saved, refs: [annotated] })
    expect(current.refs).toEqual([annotated])
    expect(frameChatMessage(current)).toEqual(frameChatMessage(old))
    for (const excerptRoleOffsets of [[-1], [0.5], [1], [0, 8], [9, 0], [0, 0], [56]]) {
      expect(chatMessageSchema.safeParse({ ...saved, refs: [{ ...ref, excerptRoleOffsets }] }).success).toBe(false)
    }
    for (const patch of [{ kind: 'file' }, { excerpt: undefined }, { excerpt: 'user\n' }]) {
      expect(chatMessageSchema.safeParse({ ...saved, refs: [{ ...annotated, ...patch }] }).success).toBe(false)
    }
  })

  it('keeps a trimmed topic and accepts a reference-link message', async () => {
    const h = await boot()
    const channel = await h.chat.createChannel({ topic: '  Release  ', scope: { kind: 'group', ref: 'g' }, members: [h.human] })
    expect(channel.topic).toBe('Release')
    const { message } = await h.chat.postMessage(h.human, {
      channelId: channel.id, content: '', referenceUrls: ['https://example.test/page'],
    })
    expect(chatMessageSchema.parse(message).referenceUrls).toEqual(['https://example.test/page'])
    expect(chatMessageSchema.safeParse({ ...message, referenceUrls: undefined }).success).toBe(false)
  })

  it('finds the newest of several messages whatever their stored order', async () => {
    let next = 99
    const h = await boot({ createId: () => String(--next) })
    const members = [h.human, h.agentA]
    const first = await h.chat.createChannel({ scope: { kind: 'dm', ref: 'a' }, members })
    const second = await h.chat.createChannel({ scope: { kind: 'dm', ref: 'a' }, members })
    await h.clock.advance(1000)
    await h.chat.postMessage(h.human, { channelId: first.id, content: 'later in time' })
    await h.chat.postMessage(h.human, { channelId: second.id, content: 'same time' })
    await h.chat.postMessage(h.human, { channelId: first.id, content: 'same time again' })
    await expect(h.chat.openDirect(h.human, h.agentA)).resolves.toMatchObject({ scope: { ref: 'a' } })
  })

  it('hands a run to another resident through its matching duty once', async () => {
    const h = await boot({ duties: true })
    h.residents.set(h.agentB.resident, view(h.agentB.resident, 'Bea', [
      { ...respondDuty('inform', {}), kind: 'watch' }, respondDuty('cover', {}),
    ]))
    const channel = await h.chat.createChannel({
      scope: { kind: 'group', ref: 'g' }, members: [h.human, h.agentA, h.agentB],
    })
    const posted = await h.chat.postMessage(h.human, { channelId: channel.id, content: 'work' })
    expect(posted.message.runs).toBeUndefined()
    await expect(h.chat.handoffRun(posted.message.id, h.agentA.resident, h.human))
      .resolves.toEqual({ status: 'skipped', resident: h.agentA.resident, reason: 'no-route' })
    await expect(h.chat.handoffRun(posted.message.id, ResidentId('ghost'), h.human)).rejects.toThrow('missing resident')
    await expect(h.chat.handoffRun(posted.message.id, h.agentB.resident, h.human))
      .resolves.toMatchObject({ status: 'skipped', reason: 'no-route' })
    h.admit.current = event => Promise.resolve({
      decision: 'activated', eventId: event.id, residentId: h.agentB.resident, dutyId: DutyId('cover'),
      topicKey: TopicKey(`chat:${channel.id}`), sessionId,
    })
    h.dutyEvents.length = 0
    const delivered = { status: 'delivered', resident: h.agentB.resident, mode: 'activated', via: 'duty', sessionId }
    const [first, second] = await Promise.all([
      h.chat.handoffRun(posted.message.id, h.agentB.resident, h.human),
      h.chat.handoffRun(posted.message.id, h.agentB.resident, h.human),
    ])
    expect(first).toEqual(delivered)
    expect(second).toEqual(delivered)
    expect(h.dutyEvents[0]?.targetDutyId).toBe('cover')
    expect(h.chat.messages(channel.id, h.human)[0]?.runs).toEqual([{ resident: h.agentB.resident, sessionId, via: 'duty' }])
    await expect(h.chat.handoffRun(posted.message.id, h.agentB.resident, h.human))
      .resolves.toEqual({ status: 'skipped', resident: h.agentB.resident, reason: 'duplicate' })
  })

  it('does not hand a run to an archived resident or one whose handoff admission is refused', async () => {
    const h = await boot({ duties: true })
    const channel = await h.chat.createChannel({ scope: { kind: 'group', ref: 'g' }, members: [h.human, h.agentA] })
    const { message } = await h.chat.postMessage(h.human, { channelId: channel.id, content: 'work' })
    h.residents.set(h.agentA.resident, { ...view(h.agentA.resident, 'Ada', [respondDuty('cover', {})]), state: 'archived' })
    await expect(h.chat.handoffRun(message.id, h.agentA.resident, h.human))
      .resolves.toMatchObject({ status: 'skipped', reason: 'no-route' })
    await expect(h.chat.handoffRun(message.id, h.agentA.resident, h.agentA)).rejects.toMatchObject({ code: 'actor-not-human' })
  })
})
