import { describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { createFakeClock, mountMemoryStorageDomain } from '@moonweaveai/dsh-agent-loop-testkit'
import { Config as BusConfig, createAgentBusPlugin } from '@moonweaveai/dsh-experimental-agent-bus'
import { CircleId, EnvelopeId, ThreadId } from '@moonweaveai/dsh-experimental-agent-bus/types'
import { InboxItemId, type HumanInboxService, type NewInboxItem } from '@moonweaveai/dsh-experimental-human-inbox'
import type { ResidentService } from '@moonweaveai/dsh-experimental-resident'
import { ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import type { AgentBusService, BusEnvelope } from '@moonweaveai/dsh-experimental-agent-bus/types'
import type { Agent } from '@moonweaveai/dsh-agent'
import { createUserMessage } from '@moonweaveai/dsh-llm'
import { Session, SessionId } from '@moonweaveai/dsh-session'
import {
  apply, assertSpaceChatConfig, ChannelId, ChatMessageId, chatChannelDomainSpec, chatChannelSchema,
  chatMessageDomainSpec, chatMessageSchema, chatSource, Config, createSpaceChatPlugin, escalateTarget,
  frameChatMessage, SPACE_CHAT_ERROR_CODES, SpaceChat, SpaceChatError, spaceRegistryTaskStore, watchProjection,
} from '../src/index.ts'
import { respondDuty, setup, view } from './harness.ts'

describe('space-chat', () => {
  it('accepts empty config at load', () => {
    expect(Config({})).toEqual({})
    expect(() => assertSpaceChatConfig({})).not.toThrow()
    expect(SPACE_CHAT_ERROR_CODES).toContain('task-owner-seam')
    expect(escalateTarget(
      [{ kind: 'human', principal: 'ada' }],
      { kind: 'agent', resident: ResidentId('resident-a') },
      { kind: 'human', principal: 'ada' },
    )).toEqual({ kind: 'agent', resident: ResidentId('resident-a') })
    expect(escalateTarget(
      [],
      { kind: 'human', principal: 'ada' },
      { kind: 'human', principal: 'ada' },
      { kind: 'agent', resident: ResidentId('resident-b') },
    )).toEqual({ kind: 'agent', resident: ResidentId('resident-b') })
    expect(escalateTarget(
      [],
      { kind: 'agent', resident: ResidentId('resident-a') },
      { kind: 'human', principal: 'ada' },
      { kind: 'human', principal: 'ada' },
    )).toEqual({ kind: 'agent', resident: ResidentId('resident-a') })
  })

  it('frames author, channel, and references on one line each', () => {
    const text = frameChatMessage({
      author: { kind: 'human', principal: 'ada' },
      channelId: ChannelId('channel-1'),
      refs: [{ kind: 'task', id: 'task-9' }],
      content: 'hello\u2028world',
    })
    expect(text.startsWith('[CHAT MESSAGE]\n')).toBe(true)
    expect(text).toContain('author_json: {"kind":"human","principal":"ada"}')
    expect(text).toContain('channel: channel-1')
    expect(text).toContain('task-9')
    expect(text).toContain('\\u2028')
    expect(frameChatMessage({
      author: { kind: 'agent', resident: ResidentId('resident-a') },
      channelId: ChannelId('channel-1'),
      refs: [],
      content: 'ok',
    })).toContain('"resident":"resident-a"')
    expect(chatSource({
      id: ChatMessageId('msg-1'),
      channelId: ChannelId('channel-1'),
      author: { kind: 'agent', resident: ResidentId('resident-a') },
    })).toEqual({
      kind: 'chat',
      messageId: 'msg-1',
      channelId: 'channel-1',
      author: 'agent:resident-a',
    })
  })

  it('persists a chat source on the current Session format without a version bump', () => {
    const source = chatSource({
      id: ChatMessageId('msg-1'),
      channelId: ChannelId('channel-1'),
      author: { kind: 'human', principal: 'ada' },
    })
    const session = Session.create(SessionId('chat-persist'))
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'hi' }],
      source,
    }), { surfaceOp: 'append' })
    const json = JSON.stringify(session.snapshotEvents())
    expect(json).toContain('"kind":"chat"')
    expect(json).toContain('"messageId":"msg-1"')
    const restored = Session.create(SessionId('chat-restore'), session.snapshotEvents())
    const stored = restored.snapshotEvents().find(event => event.type === 'user/message')
    expect(stored?.data.source).toEqual(source)
    expect(session.header.version).toBe(restored.header.version)
  })

  it('stores channels and rejects empty members or scope', async () => {
    const harness = await setup()
    const channel = await harness.chat.createChannel({
      scope: { kind: 'space', ref: 'space-1' },
      members: [harness.human, harness.agentA, harness.agentA],
    })
    expect(channel.members).toHaveLength(2)
    expect(harness.chat.channel(channel.id)?.id).toBe(channel.id)
    expect(harness.chat.channels()).toHaveLength(1)
    await expect(harness.chat.createChannel({
      scope: { kind: 'dm', ref: '   ' },
      members: [harness.human],
    })).rejects.toMatchObject({ code: 'scope-invalid' })
    await expect(harness.chat.createChannel({
      scope: { kind: 'group', ref: 'g1' },
      members: [],
    })).rejects.toMatchObject({ code: 'members-invalid' })
    expect(harness.chat.channel(ChannelId('missing'))).toBeUndefined()
  })

  it('posts a message and delivers source kind chat to a mentioned resident', async () => {
    const harness = await setup()
    const channel = await harness.chat.createChannel({
      scope: { kind: 'list', ref: 'list-1' },
      members: [harness.human, harness.agentA],
    })
    const posted = await harness.chat.postMessage(harness.human, {
      channelId: channel.id,
      content: 'Please look @agent:resident-a and @human:owner-ada',
      refs: [{ kind: 'page', id: 'page-1' }],
    })
    expect(posted.trigger.kind).toBe('chat')
    expect(posted.trigger.trust).toBe('verified')
    expect(posted.trigger.targets).toEqual([ResidentId('resident-a')])
    expect(posted.deliveries).toHaveLength(1)
    expect(posted.deliveries[0]?.mode).toBe('followup')
    expect(harness.followups[0]?.source).toMatchObject({
      kind: 'chat',
      messageId: posted.message.id,
      channelId: channel.id,
      author: 'human:owner-ada',
    })
    expect(harness.chat.messages(channel.id)).toHaveLength(1)
  })

  it('steers a running resident and skips the author', async () => {
    const harness = await setup()
    harness.running.add(harness.agentB.resident)
    const channel = await harness.chat.createChannel({
      scope: { kind: 'project', ref: 'proj-1' },
      members: [harness.agentA, harness.agentB],
    })
    const posted = await harness.chat.postMessage(harness.agentA, {
      channelId: channel.id,
      content: 'ping @agent:resident-a @agent:resident-b',
    })
    expect(posted.trigger.trust).toBe('internal')
    expect(posted.deliveries.map(item => item.resident)).toEqual([ResidentId('resident-b')])
    expect(harness.steered[0]?.source.kind).toBe('chat')
  })

  it('covers a respond duty by channel id, ref, and scope, and skips archived residents', async () => {
    const harness = await setup()
    const channel = await harness.chat.createChannel({
      scope: { kind: 'space', ref: 'space-1' },
      members: [harness.human, harness.agentA, harness.agentB],
    })
    harness.residents.set(harness.agentA.resident, view(harness.agentA.resident, 'Ada', [
      respondDuty('d-ref', { ref: channel.id }),
    ]))
    harness.residents.set(harness.agentB.resident, view(harness.agentB.resident, 'Bea', [
      respondDuty('d-scope', { scopeKind: 'space', scopeRef: 'space-1' }),
    ]))
    const archived = ResidentId('resident-archived')
    harness.residents.set(archived, { ...view(archived, 'Gone', [respondDuty('d-arch', { channelId: channel.id })]), state: 'archived' })
    const other = ResidentId('resident-watch')
    harness.residents.set(other, view(other, 'Watch', [{
      ...respondDuty('d-watch', { channelId: channel.id }),
      kind: 'watch',
    }]))
    const posted = await harness.chat.postMessage(harness.human, {
      channelId: channel.id,
      content: 'standup',
    })
    expect(posted.deliveries.map(item => item.resident).sort()).toEqual([
      ResidentId('resident-a'),
      ResidentId('resident-b'),
    ].sort())
  })

  it('covers a respond duty whose chat trigger has an empty config', async () => {
    const harness = await setup()
    const channel = await harness.chat.createChannel({
      scope: { kind: 'group', ref: 'g-all' },
      members: [harness.human, harness.agentA],
    })
    harness.residents.set(harness.agentA.resident, view(harness.agentA.resident, 'Ada', [
      respondDuty('d-any', {}),
    ]))
    const posted = await harness.chat.postMessage(harness.human, {
      channelId: channel.id,
      content: 'broadcast',
    })
    expect(posted.deliveries).toHaveLength(1)
  })

  it('matches a respond duty channelId config and ignores unrelated chat triggers', async () => {
    const harness = await setup()
    const channel = await harness.chat.createChannel({
      scope: { kind: 'dm', ref: 'dm-1' },
      members: [harness.human, harness.agentA],
    })
    harness.residents.set(harness.agentA.resident, view(harness.agentA.resident, 'Ada', [
      respondDuty('d-id', { channelId: channel.id }),
      respondDuty('d-miss', { channelId: 'other' }),
      respondDuty('d-kind', { scopeKind: 'space' }),
    ]))
    const posted = await harness.chat.postMessage(harness.human, {
      channelId: channel.id,
      content: 'hi',
    })
    expect(posted.deliveries).toHaveLength(1)
  })

  it('forwards the TriggerEvent to duties when that service is mounted', async () => {
    const harness = await setup({ duties: true })
    const channel = await harness.chat.createChannel({
      scope: { kind: 'group', ref: 'g-1' },
      members: [harness.human],
    })
    const posted = await harness.chat.postMessage(harness.human, {
      channelId: channel.id,
      content: 'note',
    })
    expect(harness.dutyEvents).toHaveLength(1)
    expect(posted.trigger.origin.source).toBe('space-chat')
    expect(posted.deliveries).toHaveLength(0)
  })

  it('rejects empty content, empty refs, unknown channels, and non-members', async () => {
    const harness = await setup()
    const channel = await harness.chat.createChannel({
      scope: { kind: 'space', ref: 'space-1' },
      members: [harness.human],
    })
    await expect(harness.chat.postMessage(harness.human, { channelId: channel.id, content: '  ' }))
      .rejects.toMatchObject({ code: 'content-invalid' })
    await expect(harness.chat.postMessage(harness.human, {
      channelId: channel.id, content: 'ok', refs: [{ kind: 'task', id: '  ' }],
    })).rejects.toMatchObject({ code: 'refs-invalid' })
    await expect(harness.chat.postMessage(harness.human, {
      channelId: ChannelId('missing'), content: 'ok',
    })).rejects.toMatchObject({ code: 'channel-not-found' })
    await expect(harness.chat.postMessage(harness.agentA, {
      channelId: channel.id, content: 'ok',
    })).rejects.toMatchObject({ code: 'not-member' })
    expect(() => harness.chat.messages(ChannelId('missing'))).toThrow(SpaceChatError)
  })

  it('mirrors envelopes whose participants all belong to a projecting channel', async () => {
    const harness = await setup()
    const circle = CircleId('circle-eng')
    const channel = await harness.chat.createChannel({
      scope: { kind: 'space', ref: 'space-1' },
      members: [harness.human, harness.agentA, harness.agentB],
      projectionOf: circle,
    })
    await harness.chat.createChannel({
      scope: { kind: 'dm', ref: 'plain' },
      members: [harness.human, harness.agentA, harness.agentB],
    })
    const other = await harness.chat.createChannel({
      scope: { kind: 'space', ref: 'space-2' },
      members: [harness.human],
      projectionOf: CircleId('other'),
    })
    const thread = await harness.bus.openThread(harness.human, {
      topic: 'handoff',
      participants: [harness.agentA],
      budgetRef: 'budget-1',
    })
    const sent = await harness.bus.send(harness.human, {
      to: harness.agentA,
      act: 'request',
      content: 'please take this',
      threadId: thread.id,
      refs: [{ kind: 'task', id: 'task-1' }],
    })
    await harness.chat.projectEnvelope(sent.envelope)
    const mirrored = harness.chat.messages(channel.id)
    expect(mirrored).toHaveLength(1)
    expect(mirrored[0]?.envelopeId).toBe(sent.envelope.id)
    expect(mirrored[0]?.refs).toEqual([{ kind: 'task', id: 'task-1' }])
    expect(harness.chat.messages(other.id)).toHaveLength(0)
    await harness.chat.projectEnvelope(sent.envelope)
    expect(harness.chat.messages(channel.id)).toHaveLength(1)
  })

  it('skips projection when the bus thread is gone or the plugin has stopped', async () => {
    const harness = await setup()
    await harness.chat.createChannel({
      scope: { kind: 'space', ref: 'space-1' },
      members: [harness.human, harness.agentA],
      projectionOf: CircleId('c1'),
    })
    await harness.chat.projectEnvelope({
      id: EnvelopeId('env-missing'),
      threadId: ThreadId('thread-missing'),
      from: harness.human,
      to: harness.agentA,
      act: 'inform',
      content: 'gone',
      refs: [],
      hop: 0,
      budgetRef: 'b',
      createdAt: 1,
      delivery: { receipts: [], charges: [] },
    })
    expect(harness.chat.channels()[0] && harness.chat.messages(harness.chat.channels()[0]!.id)).toEqual([])
    harness.chat.stop()
    await harness.chat.projectEnvelope({
      id: EnvelopeId('env-stopped'),
      threadId: ThreadId('thread-missing'),
      from: harness.human,
      to: harness.agentA,
      act: 'inform',
      content: 'stopped',
      refs: [],
      hop: 0,
      budgetRef: 'b',
      createdAt: 1,
      delivery: { receipts: [], charges: [] },
    })
    expect(() => harness.chat.channels()).toThrow(/stopped/)
  })

  it('creates a task with a backlink and records the task ref on the message', async () => {
    const harness = await setup({ taskStore: true })
    const channel = await harness.chat.createChannel({
      scope: { kind: 'space', ref: 'space-1' },
      members: [harness.human, harness.agentA],
    })
    const posted = await harness.chat.postMessage(harness.agentA, {
      channelId: channel.id,
      content: 'Ship the board\nmore',
    })
    const converted = await harness.chat.convertToTask(posted.message.id, harness.human, 'space-1')
    expect(converted.task.id).toBe('task-1')
    expect(harness.tasks[0]?.body).toContain(`chat_message:${posted.message.id}`)
    expect(converted.message.refs).toEqual([{ kind: 'task', id: 'task-1' }])
    const again = await harness.chat.convertToTask(converted.message.id, harness.human, 'space-1', 'Named')
    expect(again.message.refs).toHaveLength(2)
    expect(harness.tasks[1]?.title).toBe('Named')
  })

  it('rejects task conversion without a store, space, human, or message', async () => {
    const harness = await setup()
    const channel = await harness.chat.createChannel({
      scope: { kind: 'space', ref: 'space-1' },
      members: [harness.human],
    })
    const posted = await harness.chat.postMessage(harness.human, { channelId: channel.id, content: 'x' })
    await expect(harness.chat.convertToTask(posted.message.id, harness.human, 'space-1'))
      .rejects.toMatchObject({ code: 'task-store-required' })
    const withStore = await setup({ taskStore: true })
    const ch = await withStore.chat.createChannel({
      scope: { kind: 'space', ref: 'space-1' },
      members: [withStore.human],
    })
    const msg = await withStore.chat.postMessage(withStore.human, { channelId: ch.id, content: 'x' })
    await expect(withStore.chat.convertToTask(msg.message.id, withStore.agentA, 'space-1'))
      .rejects.toMatchObject({ code: 'actor-not-human' })
    await expect(withStore.chat.convertToTask(msg.message.id, withStore.human, '  '))
      .rejects.toMatchObject({ code: 'space-invalid' })
    await expect(withStore.chat.convertToTask(ChatMessageId('missing'), withStore.human, 'space-1'))
      .rejects.toMatchObject({ code: 'message-not-found' })
  })

  it('reassigns a card by sending handoff and changing the task owner', async () => {
    const harness = await setup({ taskStore: true })
    const channel = await harness.chat.createChannel({
      scope: { kind: 'space', ref: 'space-1' },
      members: [harness.human, harness.agentA, harness.agentB],
      projectionOf: CircleId('c1'),
    })
    const thread = await harness.bus.openThread(harness.human, {
      topic: 'work',
      participants: [harness.agentA, harness.agentB],
      budgetRef: 'budget-1',
    })
    const sent = await harness.bus.send(harness.human, {
      to: harness.agentA,
      act: 'request',
      content: 'do it',
      threadId: thread.id,
      refs: [{ kind: 'task', id: 'task-keep' }],
    })
    await harness.chat.projectEnvelope(sent.envelope)
    const card = harness.chat.messages(channel.id)[0]!
    harness.tasks.push({ id: 'task-keep', title: 'Keep', body: 'x' })
    const result = await harness.chat.reassign(card.id, harness.agentB, harness.human)
    expect(result.receipt.envelope.act).toBe('handoff')
    expect(result.receipt.envelope.to).toEqual(harness.agentB)
    expect(result.taskId).toBe('task-keep')
    expect(harness.tasks[0]?.owner).toEqual(harness.agentB)
    expect(result.thread.id).toBe(thread.id)
    expect(sent.envelope.id).toBe(card.envelopeId)
  })

  it('freezes and escalates from a projected card with the human actor', async () => {
    const harness = await setup()
    const channel = await harness.chat.createChannel({
      scope: { kind: 'space', ref: 'space-1' },
      members: [harness.human, harness.agentA],
      projectionOf: CircleId('c1'),
    })
    const thread = await harness.bus.openThread(harness.human, {
      topic: 'work',
      participants: [harness.agentA],
      budgetRef: 'budget-1',
    })
    const sent = await harness.bus.send(harness.human, {
      to: harness.agentA,
      act: 'request',
      content: 'do it',
      threadId: thread.id,
    })
    await harness.chat.projectEnvelope(sent.envelope)
    const card = harness.chat.messages(channel.id)[0]!
    const frozen = await harness.chat.freeze(card.id, 'pause', harness.human)
    expect(frozen.state).toBe('frozen')
    await harness.bus.unfreeze(thread.id, harness.human)
    const escalated = await harness.chat.escalate(card.id, harness.human)
    expect(escalated.envelope.act).toBe('escalate')
    await expect(harness.chat.freeze(card.id, 'x', harness.agentA)).rejects.toMatchObject({ code: 'actor-not-human' })
    const plain = await harness.chat.postMessage(harness.human, { channelId: channel.id, content: 'not a card' })
    await expect(harness.chat.reassign(plain.message.id, harness.agentA, harness.human))
      .rejects.toMatchObject({ code: 'not-projection' })
  })

  it('reassigns without a task ref and names the Space seam when a human would own the task', async () => {
    const harness = await setup({ taskStore: true })
    const channel = await harness.chat.createChannel({
      scope: { kind: 'space', ref: 'space-1' },
      members: [harness.human, harness.agentA],
      projectionOf: CircleId('c1'),
    })
    const thread = await harness.bus.openThread(harness.human, {
      topic: 'work',
      participants: [harness.agentA],
      budgetRef: 'budget-1',
    })
    const sent = await harness.bus.send(harness.human, {
      to: harness.agentA,
      act: 'request',
      content: 'no task',
      threadId: thread.id,
    })
    await harness.chat.projectEnvelope(sent.envelope)
    const card = harness.chat.messages(channel.id)[0]!
    const result = await harness.chat.reassign(card.id, harness.agentB, harness.human)
    expect(result.taskId).toBeUndefined()
    const tasked = await setup({ taskStore: true })
    const ch = await tasked.chat.createChannel({
      scope: { kind: 'space', ref: 'space-1' },
      members: [tasked.human, tasked.agentA],
      projectionOf: CircleId('c1'),
    })
    const th = await tasked.bus.openThread(tasked.human, {
      topic: 'work',
      participants: [tasked.agentA],
      budgetRef: 'budget-1',
    })
    const sentTask = await tasked.bus.send(tasked.human, {
      to: tasked.agentA,
      act: 'request',
      content: 'with task',
      threadId: th.id,
      refs: [{ kind: 'task', id: 'task-h' }],
    })
    await tasked.chat.projectEnvelope(sentTask.envelope)
    const card2 = tasked.chat.messages(ch.id)[0]!
    await expect(tasked.chat.reassign(card2.id, { kind: 'human', principal: 'owner-bob' }, tasked.human))
      .rejects.toMatchObject({ code: 'task-owner-seam' })
  })

  it('requires a task store when reassigning a card that already names a task', async () => {
    const harness = await setup()
    const channel = await harness.chat.createChannel({
      scope: { kind: 'space', ref: 'space-1' },
      members: [harness.human, harness.agentA],
      projectionOf: CircleId('c1'),
    })
    const thread = await harness.bus.openThread(harness.human, {
      topic: 'work',
      participants: [harness.agentA],
      budgetRef: 'budget-1',
    })
    const sent = await harness.bus.send(harness.human, {
      to: harness.agentA,
      act: 'request',
      content: 'with task',
      threadId: thread.id,
      refs: [{ kind: 'task', id: 'task-x' }],
    })
    await harness.chat.projectEnvelope(sent.envelope)
    const card = harness.chat.messages(channel.id)[0]!
    await expect(harness.chat.reassign(card.id, harness.agentB, harness.human))
      .rejects.toMatchObject({ code: 'task-store-required' })
  })

  it('uses a Space registry adapter for create and agent assign', async () => {
    const pages: { id: string; assignee: string | null }[] = []
    const store = spaceRegistryTaskStore({
      createPage: (input) => {
        const id = `page-${pages.length + 1}`
        pages.push({ id, assignee: input.assigneeAgentId ?? null })
        expect(input.kind).toBe('task')
        return Promise.resolve({ page: { id } })
      },
      updatePage: (pageId, input) => {
        const page = pages.find(item => item.id === pageId)
        if (page !== undefined) page.assignee = input.assigneeAgentId ?? null
        return Promise.resolve({})
      },
    })
    const created = await store.createTask({
      title: 'T',
      body: 'body\n\nchat_message:msg-1',
      spaceId: 'space-1',
      actor: { kind: 'human', principal: 'ada' },
      assignee: { kind: 'agent', resident: ResidentId('resident-a') },
    })
    expect(created.id).toBe('page-1')
    await store.assignTask(created.id, { kind: 'agent', resident: ResidentId('resident-b') }, { kind: 'human', principal: 'ada' })
    expect(pages[0]?.assignee).toBe('resident-b')
    await expect(store.assignTask(created.id, { kind: 'human', principal: 'ada' }, { kind: 'human', principal: 'ada' }))
      .rejects.toMatchObject({ code: 'task-owner-seam' })
    const fromAgent = await store.createTask({
      title: 'U',
      body: 'b',
      spaceId: 'space-1',
      actor: { kind: 'agent', resident: ResidentId('resident-a') },
    })
    expect(fromAgent.id).toBe('page-2')
  })

  it('parses durable schemas and starts apply with the system clock', async () => {
    expect(chatChannelSchema.parse({
      id: 'c1',
      scope: { kind: 'space', ref: 's' },
      members: [{ kind: 'human', principal: 'ada' }],
    }).id).toBe('c1')
    expect(chatMessageSchema.parse({
      id: 'm1',
      channelId: 'c1',
      author: { kind: 'agent', resident: 'r1' },
      content: 'hi',
      refs: [],
      createdAt: 1,
    }).content).toBe('hi')
    const ctx = new Context()
    const clock = createFakeClock(new Date('2026-11-12T18:00:00.000Z'))
    await mountMemoryStorageDomain(ctx)
    ctx.provide('residents', { openThread: () => Promise.reject(new Error('unused')), list: () => [] } as Partial<ResidentService> as ResidentService)
    ctx.provide('humanInbox', {
      post: (item: NewInboxItem) => Promise.resolve({
        ...item, id: InboxItemId('in-1'), state: 'open' as const, createdAt: 1, basis: item.basis ?? {},
      }),
    } as Partial<HumanInboxService> as HumanInboxService)
    await ctx.plugin(createAgentBusPlugin({ clock }), BusConfig({}))
    await apply(ctx, Config({}))
    expect(ctx.spaceChat.channels()).toEqual([])
    ctx.spaceChat.stop()
  })

  it('truncates a long default task title', async () => {
    const harness = await setup({ taskStore: true })
    const channel = await harness.chat.createChannel({
      scope: { kind: 'space', ref: 'space-1' },
      members: [harness.human],
    })
    const long = 'x'.repeat(90)
    const posted = await harness.chat.postMessage(harness.human, { channelId: channel.id, content: long })
    const converted = await harness.chat.convertToTask(posted.message.id, harness.human, 'space-1', '   ')
    expect(converted.task.id).toBe('task-1')
    expect(harness.tasks[0]?.title.endsWith('…')).toBe(true)
    expect(harness.tasks[0]?.title).toHaveLength(80)
  })

  it('escalates to the starter when the human is the only other participant', async () => {
    const harness = await setup()
    const channel = await harness.chat.createChannel({
      scope: { kind: 'space', ref: 'space-1' },
      members: [harness.human, harness.agentA],
      projectionOf: CircleId('c1'),
    })
    const thread = await harness.bus.openThread(harness.agentA, {
      topic: 'solo',
      participants: [harness.human],
      budgetRef: 'budget-1',
    })
    const sent = await harness.bus.send(harness.agentA, {
      to: harness.human,
      act: 'request',
      content: 'help',
      threadId: thread.id,
    })
    await harness.chat.projectEnvelope(sent.envelope)
    const card = harness.chat.messages(channel.id)[0]!
    const escalated = await harness.chat.escalate(card.id, harness.human)
    expect(escalated.envelope.act).toBe('escalate')
  })

  it('uses the thread starter when escalate has no other participant', async () => {
    const harness = await setup()
    const channel = await harness.chat.createChannel({
      scope: { kind: 'space', ref: 'space-1' },
      members: [harness.human, harness.agentA],
      projectionOf: CircleId('c1'),
    })
    const thread = await harness.bus.openThread(harness.human, {
      topic: 'solo',
      participants: [],
      budgetRef: 'budget-1',
    })
    const sent = await harness.bus.send(harness.human, {
      to: harness.agentA,
      act: 'request',
      content: 'help',
      threadId: thread.id,
    })
    await harness.chat.projectEnvelope(sent.envelope)
    const card = harness.chat.messages(channel.id)[0]!
    const escalated = await harness.chat.escalate(card.id, harness.human)
    expect(escalated.envelope.act).toBe('escalate')
    expect(escalated.envelope.to).toEqual(harness.agentA)
  })

  it('rejects a projected card whose envelope or thread is gone', async () => {
    const ctx = new Context()
    const clock = createFakeClock(new Date('2026-11-12T18:00:00.000Z'))
    await mountMemoryStorageDomain(ctx)
    const human = { kind: 'human' as const, principal: 'ada' }
    const agent = { kind: 'agent' as const, resident: ResidentId('resident-a') }
    ctx.provide('residents', {
      openThread: () => Promise.resolve({
        id: SessionId('sess-a'), status: 'idle', steer: () => {}, followup: () => {},
      } as Partial<Agent> as Agent),
      list: () => [],
    } as Partial<ResidentService> as ResidentService)
    const channels = await ctx.storageDomain.open(chatChannelDomainSpec)
    const messages = await ctx.storageDomain.open(chatMessageDomainSpec)
    const threadId = ThreadId('thread-1')
    const envelopeId = EnvelopeId('env-1')
    const bus = {
      thread: (id: ThreadId) => id === threadId
        ? {
          id: threadId, topic: 't', participants: [human], starter: human,
          budgetRef: 'b', state: 'open' as const, tokensUsed: 0, createdAt: 1,
        }
        : undefined,
      threads: () => [{
        id: threadId, topic: 't', participants: [human], starter: human,
        budgetRef: 'b', state: 'open' as const, tokensUsed: 0, createdAt: 1,
      }],
      read: () => ({
        thread: {
          id: threadId, topic: 't', participants: [human], starter: human,
          budgetRef: 'b', state: 'open' as const, tokensUsed: 0, createdAt: 1,
        },
        envelopes: [] as BusEnvelope[],
      }),
      send: () => Promise.reject(new Error('unused')),
      freeze: () => Promise.reject(new Error('unused')),
    } as Partial<AgentBusService> as AgentBusService
    const chat = new SpaceChat(channels, messages, ctx.residents, bus, clock, () => '1', undefined, undefined)
    await chat.createChannel({
      scope: { kind: 'dm', ref: 'other' },
      members: [human],
    })
    await chat.createChannel({
      scope: { kind: 'space', ref: 's' },
      members: [human, agent],
      projectionOf: CircleId('c'),
    })
    const channelId = chat.channels().find(item => item.projectionOf !== undefined)!.id
    await messages.table('message').put(ChatMessageId('msg-ghost'), {
      id: ChatMessageId('msg-ghost'),
      channelId,
      author: human,
      content: 'ghost',
      refs: [],
      envelopeId,
      createdAt: 1,
    })
    await expect(chat.freeze(ChatMessageId('msg-ghost'), 'x', human)).rejects.toMatchObject({ code: 'not-projection' })
    const missingThread = new SpaceChat(channels, messages, ctx.residents, {
      ...bus,
      thread: () => undefined,
      threads: () => [],
    } as Partial<AgentBusService> as AgentBusService, clock, () => '2', undefined, undefined)
    await expect(missingThread.freeze(ChatMessageId('msg-ghost'), 'x', human))
      .rejects.toMatchObject({ code: 'not-projection' })
    await chat.createChannel({
      scope: { kind: 'list', ref: 'other' },
      members: [human],
    })
    await expect(chat.freeze(ChatMessageId('msg-ghost'), 'x', human)).rejects.toMatchObject({ code: 'not-projection' })
    const circleTo: BusEnvelope = {
      id: envelopeId,
      threadId,
      from: human,
      to: { kind: 'circle', id: CircleId('c') },
      act: 'request',
      content: 'circle',
      refs: [],
      hop: 0,
      budgetRef: 'b',
      createdAt: 1,
      delivery: { receipts: [], charges: [] },
    }
    const circleBus = {
      ...bus,
      threads: () => [{
        id: threadId, topic: 't', participants: [human], starter: human,
        budgetRef: 'b', state: 'open' as const, tokensUsed: 0, createdAt: 1,
      }],
      read: () => ({
        thread: {
          id: threadId, topic: 't', participants: [human], starter: human,
          budgetRef: 'b', state: 'open' as const, tokensUsed: 0, createdAt: 1,
        },
        envelopes: [circleTo],
      }),
      send: (sender: typeof human, draft: { act: string; to: unknown }) => {
        expect(sender).toEqual(human)
        expect(draft.act).toBe('escalate')
        return Promise.resolve({
          disposition: 'delivered' as const,
          envelope: circleTo,
          thread: {
            id: threadId, topic: 't', participants: [human], starter: human,
            budgetRef: 'b', state: 'open' as const, tokensUsed: 0, createdAt: 1,
          },
        })
      },
    } as Partial<AgentBusService> as AgentBusService
    const circleChat = new SpaceChat(channels, messages, ctx.residents, circleBus, clock, () => '3', undefined, undefined)
    await circleChat.escalate(ChatMessageId('msg-ghost'), human)
    const noThreadBus = {
      ...circleBus,
      thread: () => undefined,
    } as Partial<AgentBusService> as AgentBusService
    const noThreadChat = new SpaceChat(channels, messages, ctx.residents, noThreadBus, clock, () => '4', undefined, undefined)
    await noThreadChat.escalate(ChatMessageId('msg-ghost'), human)
  })

  it('uses ctx.spaceRegistry when no taskStore option is passed', async () => {
    const ctx = new Context()
    const clock = createFakeClock(new Date('2026-11-12T18:00:00.000Z'))
    await mountMemoryStorageDomain(ctx)
    ctx.provide('residents', {
      openThread: () => Promise.resolve({
        id: SessionId('sess-a'), status: 'idle', steer: () => {}, followup: () => {},
      } as Partial<Agent> as Agent),
      list: () => [],
    } as Partial<ResidentService> as ResidentService)
    ctx.provide('humanInbox', {
      post: (item: NewInboxItem) => Promise.resolve({
        ...item, id: InboxItemId('in-1'), state: 'open' as const, createdAt: 1, basis: item.basis ?? {},
      }),
    } as Partial<HumanInboxService> as HumanInboxService)
    const created: string[] = []
    const assignees: (string | null | undefined)[] = []
    ctx.provide('spaceRegistry', {
      createPage: (input: { text?: string | null }) => {
        created.push(input.text ?? '')
        return Promise.resolve({ page: { id: 'task-space' } })
      },
      updatePage: (_pageId: string, input: { assigneeAgentId?: string | null }) => {
        assignees.push(input.assigneeAgentId)
        return Promise.resolve({ id: 'task-space' })
      },
    })
    await ctx.plugin(createAgentBusPlugin({ clock }), BusConfig({}))
    let n = 0
    await ctx.plugin(createSpaceChatPlugin({ clock, createId: () => String(++n) }), Config({}))
    const channel = await ctx.spaceChat.createChannel({
      scope: { kind: 'space', ref: 'space-1' },
      members: [{ kind: 'human', principal: 'ada' }],
    })
    const posted = await ctx.spaceChat.postMessage({ kind: 'human', principal: 'ada' }, {
      channelId: channel.id,
      content: 'from space',
    })
    const converted = await ctx.spaceChat.convertToTask(posted.message.id, { kind: 'human', principal: 'ada' }, 'space-1')
    expect(converted.task.id).toBe('task-space')
    expect(created[0]).toContain('chat_message:')
    const human = { kind: 'human' as const, principal: 'ada' }
    const agent = { kind: 'agent' as const, resident: ResidentId('resident-b') }
    const projected = await ctx.spaceChat.createChannel({
      scope: { kind: 'space', ref: 'space-1' },
      members: [human, agent],
      projectionOf: CircleId('c1'),
    })
    const thread = await ctx.agentBus.openThread(human, {
      topic: 'work',
      participants: [agent],
      budgetRef: 'budget-1',
    })
    const sent = await ctx.agentBus.send(human, {
      to: agent,
      act: 'request',
      content: 'card',
      threadId: thread.id,
      refs: [{ kind: 'task', id: 'task-space' }],
    })
    await ctx.spaceChat.projectEnvelope(sent.envelope)
    const card = ctx.spaceChat.messages(projected.id)[0]!
    await ctx.spaceChat.reassign(card.id, agent, human)
    expect(assignees).toEqual(['resident-b'])
  })

  it('keeps an existing task ref and prefers the message task on reassign', async () => {
    const harness = await setup({ taskStore: true })
    const channel = await harness.chat.createChannel({
      scope: { kind: 'space', ref: 'space-1' },
      members: [harness.human, harness.agentA, harness.agentB],
      projectionOf: CircleId('c1'),
    })
    const thread = await harness.bus.openThread(harness.human, {
      topic: 'work',
      participants: [harness.agentA],
      budgetRef: 'budget-1',
    })
    const sent = await harness.bus.send(harness.human, {
      to: harness.agentA,
      act: 'request',
      content: 'card',
      threadId: thread.id,
      refs: [{ kind: 'task', id: 'envelope-task' }],
    })
    await harness.chat.projectEnvelope(sent.envelope)
    const card = harness.chat.messages(channel.id).find(item => item.envelopeId !== undefined)!
    const linked = await harness.chat.convertToTask(card.id, harness.human, 'space-1')
    expect(linked.message.refs).toEqual([
      { kind: 'task', id: 'envelope-task' },
      { kind: 'task', id: 'task-1' },
    ])
    const result = await harness.chat.reassign(card.id, harness.agentB, harness.human)
    expect(result.taskId).toBe('task-1')
    expect(harness.tasks.find(item => item.id === 'task-1')?.owner).toEqual(harness.agentB)
    const again = await harness.chat.convertToTask(linked.message.id, harness.human, 'space-1')
    expect(again.message.refs.map(ref => ref.id)).toEqual(['envelope-task', 'task-1', 'task-2'])
  })

  it('does not duplicate a task ref when convertToTask returns the same id', async () => {
    const ctx = new Context()
    const clock = createFakeClock(new Date('2026-11-12T18:00:00.000Z'))
    await mountMemoryStorageDomain(ctx)
    const human = { kind: 'human' as const, principal: 'ada' }
    ctx.provide('residents', { openThread: () => Promise.reject(new Error('unused')), list: () => [] } as Partial<ResidentService> as ResidentService)
    ctx.provide('humanInbox', {
      post: (item: NewInboxItem) => Promise.resolve({
        ...item, id: InboxItemId('in-1'), state: 'open' as const, createdAt: 1, basis: item.basis ?? {},
      }),
    } as Partial<HumanInboxService> as HumanInboxService)
    await ctx.plugin(createAgentBusPlugin({ clock }), BusConfig({}))
    const store = { createTask: () => Promise.resolve({ id: 'task-fixed' }), assignTask: () => Promise.resolve() }
    await ctx.plugin(createSpaceChatPlugin({ clock, createId: () => 'x', taskStore: store }), Config({}))
    const channel = await ctx.spaceChat.createChannel({
      scope: { kind: 'space', ref: 's' },
      members: [human],
    })
    const posted = await ctx.spaceChat.postMessage(human, { channelId: channel.id, content: 'once' })
    const first = await ctx.spaceChat.convertToTask(posted.message.id, human, 'space-1')
    const second = await ctx.spaceChat.convertToTask(first.message.id, human, 'space-1')
    expect(second.message.refs).toEqual([{ kind: 'task', id: 'task-fixed' }])
  })

  it('creates a Space task without an agent assignee', async () => {
    const store = spaceRegistryTaskStore({
      createPage: (input) => {
        expect(input.assigneeAgentId).toBeNull()
        expect(input.actorId).toBe('ada')
        return Promise.resolve({ page: { id: 'page-h' } })
      },
      updatePage: () => Promise.resolve({}),
    })
    const created = await store.createTask({
      title: 'T',
      body: 'b',
      spaceId: 'space-1',
      actor: { kind: 'human', principal: 'ada' },
    })
    expect(created.id).toBe('page-h')
  })

  it('reports a failed envelope projection without throwing', async () => {
    const seen: unknown[] = []
    watchProjection(async () => {}, {
      id: EnvelopeId('env-ok'),
      threadId: ThreadId('thread-ok'),
      from: { kind: 'human', principal: 'ada' },
      to: { kind: 'agent', resident: ResidentId('resident-a') },
      act: 'inform',
      content: 'ok',
      refs: [],
      hop: 0,
      budgetRef: 'b',
      createdAt: 1,
      delivery: { receipts: [], charges: [] },
    }, () => { seen.push('nope') })
    watchProjection(() => Promise.reject(new Error('project')), {
      id: EnvelopeId('env-fail'),
      threadId: ThreadId('thread-fail'),
      from: { kind: 'human', principal: 'ada' },
      to: { kind: 'agent', resident: ResidentId('resident-a') },
      act: 'inform',
      content: 'x',
      refs: [],
      hop: 0,
      budgetRef: 'b',
      createdAt: 1,
      delivery: { receipts: [], charges: [] },
    }, (error) => { seen.push(error) })
    await Promise.resolve()
    expect(seen).toHaveLength(1)
  })

  it('skips projection when a participant is outside the channel and ignores non-chat respond triggers', async () => {
    const harness = await setup()
    await harness.chat.createChannel({
      scope: { kind: 'dm', ref: 'plain' },
      members: [harness.human],
    })
    const channel = await harness.chat.createChannel({
      scope: { kind: 'space', ref: 'space-1' },
      members: [harness.human, harness.agentA],
      projectionOf: CircleId('c1'),
    })
    const thread = await harness.bus.openThread(harness.human, {
      topic: 'work',
      participants: [harness.agentA, harness.agentB],
      budgetRef: 'budget-1',
    })
    const sent = await harness.bus.send(harness.human, {
      to: harness.agentB,
      act: 'request',
      content: 'outside',
      threadId: thread.id,
    })
    await harness.chat.projectEnvelope(sent.envelope)
    expect(harness.chat.messages(channel.id)).toEqual([])
    harness.residents.set(harness.agentA.resident, view(harness.agentA.resident, 'Ada', [{
      ...respondDuty('d-hb', { channelId: channel.id }),
      triggers: [{ kind: 'heartbeat', config: {} }],
    }]))
    const posted = await harness.chat.postMessage(harness.human, { channelId: channel.id, content: 'hi' })
    expect(posted.deliveries).toEqual([])
  })

  it('withdraws the service when the plugin fiber is disposed', async () => {
    const harness = await setup()
    const chat = harness.chat
    await harness.ctx.fiber.dispose()
    expect(() => chat.channels()).toThrow(/stopped/)
  })

  it('parses optional projection and edit fields', () => {
    expect(chatChannelSchema.parse({
      id: 'c1',
      scope: { kind: 'project', ref: 'p' },
      members: [{ kind: 'agent', resident: 'r1' }],
      projectionOf: 'circle-1',
    }).projectionOf).toBe('circle-1')
    expect(chatMessageSchema.parse({
      id: 'm1',
      channelId: 'c1',
      author: { kind: 'human', principal: 'ada' },
      content: 'hi',
      refs: [{ kind: 'message', id: 'm0' }],
      envelopeId: 'env-1',
      createdAt: 1,
      editedAt: 2,
    }).editedAt).toBe(2)
  })

  it('sorts same-time messages and skips duplicate mentions', async () => {
    const harness = await setup()
    const channel = await harness.chat.createChannel({
      scope: { kind: 'space', ref: 'space-1' },
      members: [harness.human, harness.agentA],
    })
    await harness.chat.postMessage(harness.human, {
      channelId: channel.id,
      content: 'first @agent:resident-a @agent:resident-a',
    })
    await harness.chat.postMessage(harness.human, { channelId: channel.id, content: 'second' })
    expect(harness.chat.messages(channel.id).map(item => item.content)).toEqual(['first @agent:resident-a @agent:resident-a', 'second'])
    expect(harness.followups).toHaveLength(1)
  })

  it('reports a projection failure from the plugin listener', async () => {
    const ctx = new Context()
    const clock = createFakeClock(new Date('2026-11-12T18:00:00.000Z'))
    await mountMemoryStorageDomain(ctx)
    ctx.provide('residents', {
      openThread: () => Promise.resolve({
        id: SessionId('sess-a'), status: 'idle', steer: () => {}, followup: () => {},
      } as Partial<Agent> as Agent),
      list: () => [],
    } as Partial<ResidentService> as ResidentService)
    ctx.provide('humanInbox', {
      post: (item: NewInboxItem) => Promise.resolve({
        ...item, id: InboxItemId('in-1'), state: 'open' as const, createdAt: 1, basis: item.basis ?? {},
      }),
    } as Partial<HumanInboxService> as HumanInboxService)
    const errors: unknown[] = []
    let busIds = 0
    await ctx.plugin(createAgentBusPlugin({ clock, createId: () => `bus-${++busIds}` }), BusConfig({}))
    let n = 0
    await ctx.plugin(createSpaceChatPlugin({
      clock,
      createId: () => {
        n += 1
        if (n > 1) throw new Error('id fail')
        return `chat-${n}`
      },
    }), Config({}))
    ctx.logger.error = ((error: unknown) => { errors.push(error) }) as typeof ctx.logger.error
    const channel = await ctx.spaceChat.createChannel({
      scope: { kind: 'space', ref: 'space-1' },
      members: [{ kind: 'human', principal: 'owner-ada' }, { kind: 'agent', resident: ResidentId('resident-a') }],
      projectionOf: CircleId('c1'),
    })
    expect(channel.id).toContain('chat-1')
    const thread = await ctx.agentBus.openThread({ kind: 'human', principal: 'owner-ada' }, {
      topic: 'work',
      participants: [{ kind: 'agent', resident: ResidentId('resident-a') }],
      budgetRef: 'budget-1',
    })
    await ctx.agentBus.send({ kind: 'human', principal: 'owner-ada' }, {
      to: { kind: 'agent', resident: ResidentId('resident-a') },
      act: 'inform',
      content: 'mirror',
      threadId: thread.id,
    })
    await Promise.resolve()
    expect(errors.some(item => item instanceof Error && item.message === 'id fail')).toBe(true)
  })

  it('escalates using envelope extras when the thread is gone', async () => {
    const ctx = new Context()
    const clock = createFakeClock(new Date('2026-11-12T18:00:00.000Z'))
    await mountMemoryStorageDomain(ctx)
    const human = { kind: 'human' as const, principal: 'ada' }
    const agent = { kind: 'agent' as const, resident: ResidentId('resident-a') }
    const threadId = ThreadId('thread-1')
    const envelopeId = EnvelopeId('env-1')
    const sent: { to?: unknown; act?: string }[] = []
    const envelope: BusEnvelope = {
      id: envelopeId,
      threadId,
      from: agent,
      to: agent,
      act: 'request',
      content: 'need',
      refs: [{ kind: 'task', id: 'from-envelope' }],
      hop: 0,
      budgetRef: 'b',
      createdAt: 1,
      delivery: { receipts: [], charges: [] },
    }
    const storedThread = {
      id: threadId, topic: 't', participants: [human], starter: human,
      budgetRef: 'b', state: 'open' as const, tokensUsed: 0, createdAt: 1,
    }
    let hideThread = false
    const bus = {
      thread: () => hideThread ? undefined : storedThread,
      threads: () => [storedThread],
      read: () => ({
        thread: {
          id: threadId, topic: 't', participants: [human], starter: human,
          budgetRef: 'b', state: 'open' as const, tokensUsed: 0, createdAt: 1,
        },
        envelopes: [envelope],
      }),
      send: (_sender: unknown, draft: { to: unknown; act: string }) => {
        sent.push(draft)
        return Promise.resolve({
          disposition: 'delivered' as const,
          envelope: { ...envelope, act: draft.act, to: draft.to },
          thread: {
            id: threadId, topic: 't', participants: [human], starter: human,
            budgetRef: 'b', state: 'open' as const, tokensUsed: 0, createdAt: 1,
          },
        })
      },
      freeze: () => Promise.reject(new Error('unused')),
    } as Partial<AgentBusService> as AgentBusService
    ctx.provide('residents', { openThread: () => Promise.reject(new Error('unused')), list: () => [] } as Partial<ResidentService> as ResidentService)
    const channels = await ctx.storageDomain.open(chatChannelDomainSpec)
    const messages = await ctx.storageDomain.open(chatMessageDomainSpec)
    let seq = 0
    const chat = new SpaceChat(channels, messages, ctx.residents, bus, clock, () => String(++seq), {
      createTask: () => Promise.resolve({ id: 't' }),
      assignTask: () => Promise.resolve(),
    }, undefined)
    await chat.createChannel({
      scope: { kind: 'dm', ref: 'other' },
      members: [human],
    })
    await chat.createChannel({
      scope: { kind: 'space', ref: 's' },
      members: [human, agent],
      projectionOf: CircleId('c'),
    })
    const channelId = chat.channels().find(item => item.projectionOf !== undefined)!.id
    await messages.table('message').put(ChatMessageId('msg-card'), {
      id: ChatMessageId('msg-card'),
      channelId,
      author: human,
      content: 'card',
      refs: [],
      envelopeId,
      createdAt: 1,
    })
    await chat.projectEnvelope(envelope)
    await chat.projectEnvelope(envelope)
    hideThread = true
    const result = await chat.reassign(ChatMessageId('msg-card'), agent, human)
    expect(result.taskId).toBe('from-envelope')
    expect(result.thread.id).toBe(threadId)
    await chat.escalate(ChatMessageId('msg-card'), human)
    expect(sent.at(-1)?.act).toBe('escalate')
    expect(sent.at(-1)?.to).toEqual(agent)
    const circled: BusEnvelope = { ...envelope, to: { kind: 'circle', id: CircleId('c') } }
    bus.read = () => ({ thread: storedThread, envelopes: [circled] })
    await chat.escalate(ChatMessageId('msg-card'), human)
    expect(escalateTarget([], human, human, agent)).toEqual(agent)
    expect(escalateTarget([], agent, human)).toEqual(agent)
  })

  it('logs a rejected projection from the bus listener and sorts same-time messages', async () => {
    const harness = await setup()
    const errors: unknown[] = []
    harness.ctx.logger.error = ((error: unknown) => { errors.push(error) }) as typeof harness.ctx.logger.error
    const channel = await harness.chat.createChannel({
      scope: { kind: 'space', ref: 'space-1' },
      members: [harness.human, harness.agentA],
      projectionOf: CircleId('c1'),
    })
    const original = harness.chat.projectEnvelope.bind(harness.chat)
    harness.chat.projectEnvelope = () => Promise.reject(new Error('project-fail'))
    const thread = await harness.bus.openThread(harness.human, {
      topic: 'work',
      participants: [harness.agentA],
      budgetRef: 'budget-1',
    })
    await harness.bus.send(harness.human, {
      to: harness.agentA,
      act: 'request',
      content: 'go',
      threadId: thread.id,
    })
    await Promise.resolve()
    expect(errors.some(item => item instanceof Error && item.message === 'project-fail')).toBe(true)
    harness.chat.projectEnvelope = original
    const first = await harness.chat.postMessage(harness.human, { channelId: channel.id, content: 'a @agent:resident-a @agent:resident-a' })
    const second = await harness.chat.postMessage(harness.human, { channelId: channel.id, content: 'b' })
    expect(first.deliveries).toHaveLength(1)
    expect(second.message.content).toBe('b')
    expect(harness.chat.messages(channel.id)).toHaveLength(2)
  })

  it('escalates with the envelope recipient when it is not a circle', async () => {
    const ctx = new Context()
    const clock = createFakeClock(new Date('2026-11-12T18:00:00.000Z'))
    await mountMemoryStorageDomain(ctx)
    const human = { kind: 'human' as const, principal: 'ada' }
    const agent = { kind: 'agent' as const, resident: ResidentId('resident-a') }
    ctx.provide('residents', { openThread: () => Promise.reject(new Error('unused')), list: () => [] } as Partial<ResidentService> as ResidentService)
    const channels = await ctx.storageDomain.open(chatChannelDomainSpec)
    const messages = await ctx.storageDomain.open(chatMessageDomainSpec)
    const threadId = ThreadId('thread-extra')
    const envelopeId = EnvelopeId('env-extra')
    let currentTo: BusEnvelope['to'] = agent
    const envelope = (): BusEnvelope => ({
      id: envelopeId,
      threadId,
      from: agent,
      to: currentTo,
      act: 'request',
      content: 'need',
      refs: [],
      hop: 0,
      budgetRef: 'b',
      createdAt: 1,
      delivery: { receipts: [], charges: [] },
    })
    const sent: { to?: unknown }[] = []
    const bus = {
      thread: () => undefined,
      threads: () => [{
        id: threadId, topic: 't', participants: [], starter: agent,
        budgetRef: 'b', state: 'open' as const, tokensUsed: 0, createdAt: 1,
      }],
      read: () => ({
        thread: {
          id: threadId, topic: 't', participants: [], starter: agent,
          budgetRef: 'b', state: 'open' as const, tokensUsed: 0, createdAt: 1,
        },
        envelopes: [envelope()],
      }),
      send: (_sender: unknown, draft: { to: unknown; act: string }) => {
        sent.push(draft)
        return Promise.resolve({
          disposition: 'delivered' as const,
          envelope: { ...envelope(), act: draft.act, to: draft.to },
          thread: {
            id: threadId, topic: 't', participants: [], starter: agent,
            budgetRef: 'b', state: 'open' as const, tokensUsed: 0, createdAt: 1,
          },
        })
      },
      freeze: () => Promise.reject(new Error('unused')),
    } as Partial<AgentBusService> as AgentBusService
    let seq = 0
    const chat = new SpaceChat(channels, messages, ctx.residents, bus, clock, () => `extra-${++seq}`, undefined, undefined)
    const channel = await chat.createChannel({
      scope: { kind: 'space', ref: 's' },
      members: [human, agent],
      projectionOf: CircleId('c'),
    })
    await messages.table('message').put(ChatMessageId('msg-extra'), {
      id: ChatMessageId('msg-extra'),
      channelId: channel.id,
      author: human,
      content: 'card',
      refs: [],
      envelopeId,
      createdAt: 1,
    })
    expect(currentTo.kind).not.toBe('circle')
    await chat.escalate(ChatMessageId('msg-extra'), human)
    expect(sent.at(-1)?.to).toEqual(agent)
    currentTo = { kind: 'circle', id: CircleId('c') }
    await chat.escalate(ChatMessageId('msg-extra'), human)
    expect(sent.at(-1)?.to).toEqual(agent)
  })

  it('skips a channel that does not project bus envelopes', async () => {
    const ctx = new Context()
    const clock = createFakeClock(new Date('2026-11-12T18:00:00.000Z'))
    await mountMemoryStorageDomain(ctx)
    const human = { kind: 'human' as const, principal: 'ada' }
    const agent = { kind: 'agent' as const, resident: ResidentId('resident-a') }
    ctx.provide('residents', { openThread: () => Promise.reject(new Error('unused')), list: () => [] } as Partial<ResidentService> as ResidentService)
    const channels = await ctx.storageDomain.open(chatChannelDomainSpec)
    const messages = await ctx.storageDomain.open(chatMessageDomainSpec)
    const threadId = ThreadId('thread-plain')
    const envelope: BusEnvelope = {
      id: EnvelopeId('env-plain'),
      threadId,
      from: human,
      to: agent,
      act: 'inform',
      content: 'skip me',
      refs: [],
      hop: 0,
      budgetRef: 'b',
      createdAt: 1,
      delivery: { receipts: [], charges: [] },
    }
    const storedThread = {
      id: threadId, topic: 't', participants: [human, agent], starter: human,
      budgetRef: 'b', state: 'open' as const, tokensUsed: 0, createdAt: 1,
    }
    const bus = {
      thread: () => storedThread,
      threads: () => [storedThread],
      read: () => ({ thread: storedThread, envelopes: [envelope] }),
      send: () => Promise.reject(new Error('unused')),
      freeze: () => Promise.reject(new Error('unused')),
    } as Partial<AgentBusService> as AgentBusService
    let seq = 0
    const chat = new SpaceChat(channels, messages, ctx.residents, bus, clock, () => `plain-${++seq}`, undefined, undefined)
    const none = await chat.createChannel({
      scope: { kind: 'dm', ref: 'plain' },
      members: [human, agent],
    })
    const projected = await chat.createChannel({
      scope: { kind: 'space', ref: 's' },
      members: [human],
      projectionOf: CircleId('c'),
    })
    expect(none.projectionOf).toBeUndefined()
    await chat.projectEnvelope(envelope)
    expect(chat.messages(none.id)).toEqual([])
    expect(chat.messages(projected.id)).toEqual([])
  })

  it('walks past a channel that does not own the projected card', async () => {
    const ctx = new Context()
    const clock = createFakeClock(new Date('2026-11-12T18:00:00.000Z'))
    await mountMemoryStorageDomain(ctx)
    const human = { kind: 'human' as const, principal: 'ada' }
    const agent = { kind: 'agent' as const, resident: ResidentId('resident-a') }
    ctx.provide('residents', {
      openThread: () => Promise.resolve({
        id: SessionId('sess-a'), status: 'idle', steer: () => {}, followup: () => {},
      } as Partial<Agent> as Agent),
      list: () => [],
    } as Partial<ResidentService> as ResidentService)
    const channels = await ctx.storageDomain.open(chatChannelDomainSpec)
    const messages = await ctx.storageDomain.open(chatMessageDomainSpec)
    const threadId = ThreadId('thread-walk')
    const envelopeId = EnvelopeId('env-walk')
    const envelope: BusEnvelope = {
      id: envelopeId,
      threadId,
      from: human,
      to: agent,
      act: 'request',
      content: 'walk',
      refs: [],
      hop: 0,
      budgetRef: 'b',
      createdAt: 1,
      delivery: { receipts: [], charges: [] },
    }
    const storedThread = {
      id: threadId, topic: 't', participants: [human, agent], starter: human,
      budgetRef: 'b', state: 'open' as const, tokensUsed: 0, createdAt: 1,
    }
    const bus = {
      thread: () => storedThread,
      threads: () => [storedThread],
      read: () => ({ thread: storedThread, envelopes: [envelope] }),
      send: () => Promise.resolve({
        disposition: 'delivered' as const,
        envelope,
        thread: storedThread,
      }),
      freeze: () => Promise.resolve(storedThread),
    } as Partial<AgentBusService> as AgentBusService
    let seq = 0
    const chat = new SpaceChat(channels, messages, ctx.residents, bus, clock, () => `walk-${++seq}`, undefined, undefined)
    const other = await chat.createChannel({
      scope: { kind: 'dm', ref: 'other' },
      members: [human],
    })
    const owner = await chat.createChannel({
      scope: { kind: 'space', ref: 's' },
      members: [human, agent],
      projectionOf: CircleId('c'),
    })
    expect(other.id).not.toBe(owner.id)
    await messages.table('message').put(ChatMessageId('msg-walk'), {
      id: ChatMessageId('msg-walk'),
      channelId: owner.id,
      author: human,
      content: 'walk',
      refs: [],
      envelopeId,
      createdAt: 1,
    })
    const frozen = await chat.freeze(ChatMessageId('msg-walk'), 'pause', human)
    expect(frozen.id).toBe(threadId)
  })
})
