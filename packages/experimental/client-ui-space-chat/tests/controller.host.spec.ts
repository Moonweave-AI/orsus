/** Host tests for the chat controller: authorization, request parsing, views, and failure mapping. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { BusError } from '@moonweaveai/dsh-experimental-agent-bus'
import { SpaceChatError } from '@moonweaveai/dsh-experimental-space-chat'
import * as peerAuth from '@moonweaveai/dsh-experimental-space-peer-auth'
import { RemoteError } from '@moonweaveai/dsh-typert-protocol'
import * as plugin from '../src/index.ts'
import { Config, SpaceChatController, type SpaceChatControllerConfigInput } from '../src/chat/controller.ts'
import SpaceChatControllerDefault from '../src/chat/controller.ts'

vi.mock('@moonweaveai/dsh-experimental-space-peer-auth', () => ({ verifiedSpaceMember: vi.fn() }))

const NOW = new Date('2026-11-12T15:00:00.000Z')
const SPACE = 'space-1'
const ME = 'principal-me'
const roots: Context[] = []

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  vi.mocked(peerAuth.verifiedSpaceMember).mockReturnValue({ kind: 'space-member', spaceId: SPACE, principalId: ME } as never)
})

afterEach(async () => {
  vi.useRealTimers()
  await Promise.all(roots.splice(0).map(ctx => ctx.fiber.dispose()))
  vi.mocked(peerAuth.verifiedSpaceMember).mockReset()
})

const human = (principal: string) => ({ kind: 'human' as const, principal })
const agent = (resident: string) => ({ kind: 'agent' as const, resident })

function chatChannel(patch: Record<string, unknown> = {}) {
  return {
    id: 'chan-1', scope: { kind: 'space', ref: SPACE }, members: [human(ME), agent('r1'), agent('r2')], projectionOf: 'circ-1', ...patch,
  }
}

function stored(id: string, patch: Record<string, unknown> = {}) {
  return { id, channelId: 'chan-1', author: agent('r1'), content: `text ${id}`, refs: [], createdAt: 10, ...patch }
}

function envelope(id: string, patch: Record<string, unknown> = {}) {
  return { id, threadId: 'thread-1', act: 'cfp', to: { kind: 'circle', id: 'circ-1' }, ...patch }
}

interface Options {
  readonly channels?: readonly object[]
  readonly channel?: object | undefined
  readonly messages?: readonly object[]
  readonly threads?: readonly object[]
  readonly envelopes?: readonly object[]
  readonly config?: SpaceChatControllerConfigInput
  readonly invocation?: object | undefined
  readonly principals?: Readonly<Record<string, string>>
  readonly brokenPrincipal?: boolean
  readonly residents?: Readonly<Record<string, string>>
}

function fixture(options: Options = {}) {
  const ctx = new Context()
  roots.push(ctx)
  const invocation = 'invocation' in options ? options.invocation : { peer: {} }
  ctx.root.accessor('invocation', { get: () => invocation })
  const agentBus = {
    threads: vi.fn(() => options.threads ?? [{ id: 'thread-1', state: 'open' }]),
    read: vi.fn(() => ({ envelopes: options.envelopes ?? [] })),
  }
  const spaceChat = {
    channels: vi.fn(() => options.channels ?? [chatChannel()]),
    channel: vi.fn(() => 'channel' in options ? options.channel : chatChannel()),
    messages: vi.fn(() => options.messages ?? []),
    postMessage: vi.fn(),
    convertToTask: vi.fn(),
    reassign: vi.fn(),
    freeze: vi.fn(),
    escalate: vi.fn(),
  }
  ctx.provide('spaceChat', spaceChat as never)
  ctx.provide('agentBus', agentBus as never)
  const residents = options.residents ?? { r1: 'Analyst', r2: '  ' }
  ctx.provide('residents', {
    get: (id: string) => id in residents ? { id, name: residents[id] } : undefined,
  } as never)
  ctx.provide('org', { circle: (id: string) => id === 'circ-1' ? { id, name: 'Product engineering' } : undefined } as never)
  ctx.provide('spaceRegistry', {
    getPrincipal: (id: string) => {
      if (options.brokenPrincipal === true) throw new Error('registry offline')
      if (id === 'gone') {
        const error = new Error('gone')
        error.name = 'SpaceStateError'
        throw error
      }
      const name = options.principals?.[id]
      return name === undefined ? undefined : { displayName: name }
    },
  } as never)
  ctx.provide('verifiedSpaceMember', peerAuth.verifiedSpaceMember)
  const controller = new SpaceChatController(ctx, Config({ ...options.config }))
  return { controller, ctx, spaceChat, agentBus }
}

const signal = () => new AbortController().signal
const rejectedWith = (source: string, code: string): unknown => expect.objectContaining({ code: 'space-chat/rejected', details: { source, code } })

describe('plugin entry', () => {
  it('validates config defaults, mounts the controller, and exposes it as the default export', async () => {
    expect(Config({})).toEqual({ spaceChat: { messageLimit: 200, contentMaxChars: 4000 } })
    expect(plugin.name).toBe('client-ui-space-chat')
    expect(plugin.Config).toBe(Config)
    expect(plugin.inject).toEqual(['spaceChat', 'agentBus', 'residents', 'org', 'spaceRegistry', 'verifiedSpaceMember'])
    expect(SpaceChatControllerDefault).toBe(SpaceChatController)
    const { ctx } = fixture()
    const spy = vi.spyOn(ctx, 'plugin').mockReturnValue(undefined as never)
    plugin.apply(ctx, Config({}))
    expect(spy).toHaveBeenCalledWith(SpaceChatController, Config({}))
  })
})

describe('authorization', () => {
  it('refuses a call outside a Remote invocation', async () => {
    const { controller } = fixture({ invocation: undefined })
    await expect(controller.listChannels(signal())).rejects.toMatchObject({ code: 'space-chat/unauthenticated' })
  })

  it('refuses a Peer without a verified Space member', async () => {
    vi.mocked(peerAuth.verifiedSpaceMember).mockReturnValue(undefined)
    const { controller, spaceChat } = fixture()
    const failure = await controller.listChannels(signal()).catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(RemoteError)
    expect(failure).toMatchObject({ code: 'space-chat/unauthenticated', details: { reason: 'authenticated Space member peer is required' } })
    await expect(controller.post({ channelId: 'c', content: 'x' }, signal())).rejects.toMatchObject({ code: 'space-chat/unauthenticated' })
    expect(spaceChat.postMessage).not.toHaveBeenCalled()
  })

  it('stops for an aborted request before any work', async () => {
    const { controller, spaceChat } = fixture()
    const aborted = new AbortController()
    aborted.abort()
    await expect(controller.listChannels(aborted.signal)).rejects.toBeDefined()
    await expect(controller.getTimeline({ channelId: 'chan-1' }, aborted.signal)).rejects.toBeDefined()
    await expect(controller.post({ channelId: 'chan-1', content: 'x' }, aborted.signal)).rejects.toBeDefined()
    await expect(controller.convertToTask({ messageId: 'm' }, aborted.signal)).rejects.toBeDefined()
    await expect(controller.reassign({ messageId: 'm', residentId: 'r1' }, aborted.signal)).rejects.toBeDefined()
    await expect(controller.freeze({ messageId: 'm', reason: 'x' }, aborted.signal)).rejects.toBeDefined()
    await expect(controller.escalate({ messageId: 'm' }, aborted.signal)).rejects.toBeDefined()
    expect(spaceChat.channels).not.toHaveBeenCalled()
  })

  it('stops when the request is aborted while the timeline is read', async () => {
    const late = new AbortController()
    const { controller, spaceChat } = fixture()
    spaceChat.messages.mockImplementation(() => { late.abort(); return [] })
    await expect(controller.getTimeline({ channelId: 'chan-1' }, late.signal)).rejects.toBeDefined()
  })
})

describe('channels', () => {
  it('lists channels for the verified member with names and conversion eligibility', async () => {
    const { controller, spaceChat } = fixture({
      channels: [
        chatChannel(),
        chatChannel({ id: 'chan-2', scope: { kind: 'project', ref: 'proj-9' }, projectionOf: undefined, members: [human(ME), human('gone'), human('ada'), agent('missing')] }),
        chatChannel({ id: 'chan-3', scope: { kind: 'space', ref: 'other-space' }, projectionOf: 'circ-unknown' }),
      ],
      principals: { ada: 'Ada Lovelace', [ME]: 'Mika' },
    })
    const view = await controller.listChannels(signal())
    expect(spaceChat.channels).toHaveBeenCalledWith({ kind: 'human', principal: ME })
    expect(view.generatedAt).toBe(NOW.getTime())
    expect(view.viewerId).toBe(ME)
    expect(view.channels[0]).toEqual({
      id: 'chan-1', name: 'Product engineering', scopeKind: 'space', projection: true, canConvert: true,
      members: [
        { kind: 'human', id: ME, name: 'Mika' },
        { kind: 'agent', id: 'r1', name: 'Analyst' },
        { kind: 'agent', id: 'r2', name: 'r2' },
      ],
    })
    expect(view.channels[1]).toMatchObject({ name: 'proj-9', projection: false, canConvert: false })
    expect(view.channels[1]?.members).toEqual([
      { kind: 'human', id: ME, name: 'Mika' },
      { kind: 'human', id: 'gone', name: 'gone' },
      { kind: 'human', id: 'ada', name: 'Ada Lovelace' },
      { kind: 'agent', id: 'missing', name: 'missing' },
    ])
    expect(view.channels[2]).toMatchObject({ name: 'other-space', canConvert: false })
  })

  it('does not hide a principal lookup that fails for another reason', async () => {
    const { controller } = fixture({ brokenPrincipal: true })
    await expect(controller.listChannels(signal())).rejects.toThrow('registry offline')
  })
})

describe('timeline', () => {
  it('returns messages with cards, task links, edits, and refs from the bus', async () => {
    const { controller, spaceChat } = fixture({
      messages: [
        stored('plain', { refs: [{ kind: 'page', id: 'p1' }] }),
        stored('card', { envelopeId: 'env-1', editedAt: 20, refs: [{ kind: 'task', id: 'task-7' }] }),
        stored('rich', { envelopeId: 'env-2', author: human(ME) }),
        stored('orphan', { envelopeId: 'env-gone' }),
        stored('lost', { envelopeId: 'env-3' }),
      ],
      threads: [{ id: 'thread-1', state: 'frozen', frozenReason: 'loop' }],
      envelopes: [
        envelope('env-1'),
        envelope('env-2', { act: 'handoff', to: agent('r1'), priority: 'urgent', deadline: '2026-11-20' }),
        envelope('env-3', { to: { kind: 'circle', id: 'circ-x' } }),
      ],
    })
    const view = await controller.getTimeline({ channelId: 'chan-1' }, signal())
    expect(spaceChat.messages).toHaveBeenCalledWith('chan-1', { kind: 'human', principal: ME })
    expect(view.truncated).toBe(false)
    expect(view.channel.name).toBe('Product engineering')
    expect(view.messages.map(row => row.id)).toEqual(['plain', 'card', 'rich', 'orphan', 'lost'])
    expect(view.messages[0]).toEqual({
      id: 'plain', author: { kind: 'agent', id: 'r1', name: 'Analyst' }, content: 'text plain', createdAt: 10,
      refs: [{ kind: 'page', id: 'p1' }],
    })
    expect(view.messages[1]).toMatchObject({
      editedAt: 20, taskId: 'task-7',
      card: { act: 'cfp', to: 'Product engineering', threadId: 'thread-1', threadState: 'frozen', frozenReason: 'loop' },
    })
    expect(view.messages[2]?.card).toEqual({
      act: 'handoff', to: 'Analyst', threadId: 'thread-1', threadState: 'frozen', frozenReason: 'loop', priority: 'urgent', deadline: '2026-11-20',
    })
    expect(view.messages[3]?.card).toBeUndefined()
    expect(view.messages[4]?.card?.to).toBe('circ-x')
  })

  it('reads each bus thread once even when several members share it, and skips the bus for a plain channel', async () => {
    const { controller, agentBus } = fixture({ messages: [stored('a', { envelopeId: 'env-1' })], envelopes: [envelope('env-1', { to: agent('r1') })] })
    await controller.getTimeline({ channelId: 'chan-1' }, signal())
    expect(agentBus.read).toHaveBeenCalledTimes(1)
    const plain = fixture({ channel: chatChannel({ projectionOf: undefined }), messages: [stored('a', { envelopeId: 'env-1' })] })
    const view = await plain.controller.getTimeline({ channelId: 'chan-1' }, signal())
    expect(plain.agentBus.threads).not.toHaveBeenCalled()
    expect(view.messages[0]?.card).toBeUndefined()
  })

  it('keeps only the newest messages up to the configured limit and says so', async () => {
    const { controller } = fixture({
      config: { spaceChat: { messageLimit: 2 } },
      messages: [stored('a'), stored('b'), stored('c')],
    })
    const view = await controller.getTimeline({ channelId: 'chan-1' }, signal())
    expect(view.messages.map(row => row.id)).toEqual(['b', 'c'])
    expect(view.truncated).toBe(true)
  })

  it('reports an unknown channel or a non-member as one refusal', async () => {
    const { controller } = fixture({ channel: undefined })
    await expect(controller.getTimeline({ channelId: 'nope' }, signal())).rejects.toEqual(rejectedWith('chat', 'channel-not-found'))
  })

  it('maps a service refusal to a typed rejection and rethrows anything else', async () => {
    const { controller, spaceChat } = fixture()
    spaceChat.messages.mockImplementation(() => { throw new SpaceChatError('not-member', 'not a member') })
    await expect(controller.getTimeline({ channelId: 'chan-1' }, signal())).rejects.toEqual(rejectedWith('chat', 'not-member'))
    spaceChat.messages.mockImplementation(() => { throw new Error('disk') })
    await expect(controller.getTimeline({ channelId: 'chan-1' }, signal())).rejects.toThrow('disk')
  })
})

describe('request parsing', () => {
  it('rejects blank, missing, non-string, and over-long fields before the service is called', async () => {
    const { controller, spaceChat } = fixture({ config: { spaceChat: { contentMaxChars: 5 } } })
    const invalid = (reason: string): unknown => expect.objectContaining({ code: 'space-chat/invalid-request', details: { reason } })
    await expect(controller.getTimeline({ channelId: ' ' }, signal())).rejects.toEqual(invalid('channelId'))
    await expect(controller.getTimeline(undefined as never, signal())).rejects.toEqual(invalid('channelId'))
    await expect(controller.post({ channelId: 'c', content: 7 } as never, signal())).rejects.toEqual(invalid('content'))
    await expect(controller.post({ channelId: 'c', content: '123456' }, signal())).rejects.toEqual(invalid('content'))
    await expect(controller.convertToTask({ messageId: '' }, signal())).rejects.toEqual(invalid('messageId'))
    await expect(controller.reassign({ messageId: 'm', residentId: '' }, signal())).rejects.toEqual(invalid('residentId'))
    await expect(controller.reassign({ messageId: 'm', residentId: 'unknown' }, signal())).rejects.toEqual(invalid('residentId'))
    await expect(controller.freeze({ messageId: 'm', reason: '  ' }, signal())).rejects.toEqual(invalid('reason'))
    await expect(controller.freeze({ messageId: 'm', reason: '1234567' }, signal())).rejects.toEqual(invalid('reason'))
    await expect(controller.escalate({ messageId: '' }, signal())).rejects.toEqual(invalid('messageId'))
    expect(spaceChat.postMessage).not.toHaveBeenCalled()
    expect(spaceChat.reassign).not.toHaveBeenCalled()
  })
})

describe('post', () => {
  it('stores replies to a message in this channel and refuses other message ids', async () => {
    const { controller, spaceChat } = fixture({ messages: [stored('root')] })
    spaceChat.postMessage.mockResolvedValue({
      message: stored('answer', { author: human(ME), refs: [{ kind: 'message', id: 'root' }] }),
      trigger: {}, deliveries: [],
    } as never)
    await expect(controller.post({ channelId: 'chan-1', content: 'hello', replyTo: 'other' }, signal()))
      .rejects.toMatchObject({ code: 'space-chat/invalid-request', details: { reason: 'replyTo' } })
    expect(spaceChat.postMessage).not.toHaveBeenCalled()
    const response = await controller.post({ channelId: 'chan-1', content: 'hello', replyTo: 'root' }, signal())
    expect(spaceChat.postMessage).toHaveBeenCalledWith(human(ME), {
      channelId: 'chan-1', content: 'hello', refs: [{ kind: 'message', id: 'root' }],
    })
    expect(response.message.refs).toEqual([{ kind: 'message', id: 'root' }])
  })

  it('posts as the verified member and returns every delivery result, including failures', async () => {
    const { controller, spaceChat } = fixture()
    spaceChat.postMessage.mockResolvedValue({
      message: stored('new', { author: human(ME), content: 'hi @agent:r1' }),
      trigger: {},
      deliveries: [
        { status: 'delivered', resident: 'r1', mode: 'steer', via: 'direct', sessionId: 's' },
        { status: 'skipped', resident: 'r2', reason: 'paused', detail: 'duty paused' },
        { status: 'skipped', resident: 'r3', reason: 'deferred' },
        { status: 'failed', resident: 'r4', phase: 'deliver', outcome: 'unknown', message: 'steer threw', error: new SpaceChatError('delivery-failed', 'x') },
      ],
    })
    const result = await controller.post({ channelId: 'chan-1', content: 'hi @agent:r1' }, signal())
    expect(spaceChat.postMessage).toHaveBeenCalledWith({ kind: 'human', principal: ME }, { channelId: 'chan-1', content: 'hi @agent:r1' })
    expect(result.message).toMatchObject({ id: 'new', content: 'hi @agent:r1', author: { kind: 'human', id: ME } })
    expect(result.deliveries).toEqual([
      { status: 'delivered', resident: { kind: 'agent', id: 'r1', name: 'Analyst' }, mode: 'steer' },
      { status: 'skipped', resident: { kind: 'agent', id: 'r2', name: 'r2' }, reason: 'paused', detail: 'duty paused' },
      { status: 'skipped', resident: { kind: 'agent', id: 'r3', name: 'r3' }, reason: 'deferred' },
      { status: 'failed', resident: { kind: 'agent', id: 'r4', name: 'r4' }, phase: 'deliver', outcome: 'unknown', message: 'steer threw' },
    ])
  })

  it('reports a membership refusal from the service', async () => {
    const { controller, spaceChat } = fixture()
    spaceChat.postMessage.mockRejectedValue(new SpaceChatError('not-member', 'no'))
    await expect(controller.post({ channelId: 'chan-1', content: 'x' }, signal())).rejects.toEqual(rejectedWith('chat', 'not-member'))
  })
})

describe('convert to task', () => {
  it('converts in the verified member\'s Space and reports the link outcome', async () => {
    const { controller, spaceChat } = fixture()
    spaceChat.convertToTask.mockResolvedValue({ task: { id: 'task-1' }, message: {}, backlink: 'failed' })
    expect(await controller.convertToTask({ messageId: 'msg-1' }, signal())).toEqual({ taskId: 'task-1', backlink: 'failed' })
    expect(spaceChat.convertToTask).toHaveBeenCalledWith('msg-1', { kind: 'human', principal: ME }, SPACE)
  })

  it('reports a Space mismatch from the service', async () => {
    const { controller, spaceChat } = fixture()
    spaceChat.convertToTask.mockRejectedValue(new SpaceChatError('space-mismatch', 'no'))
    await expect(controller.convertToTask({ messageId: 'msg-1' }, signal())).rejects.toEqual(rejectedWith('chat', 'space-mismatch'))
  })
})

describe('card actions', () => {
  it('returns a partial reassign result with the task write failure instead of hiding it', async () => {
    const { controller, spaceChat } = fixture()
    spaceChat.reassign.mockResolvedValue({
      receipt: {}, thread: {}, taskId: 'task-1', taskWrite: 'failed', taskError: new SpaceChatError('task-write-failed', 'unknown outcome'),
    })
    expect(await controller.reassign({ messageId: 'msg-1', residentId: 'r1' }, signal())).toEqual({
      taskId: 'task-1', taskWrite: 'failed', taskError: { code: 'task-write-failed', message: 'unknown outcome' },
    })
    expect(spaceChat.reassign).toHaveBeenCalledWith('msg-1', { kind: 'agent', resident: 'r1' }, { kind: 'human', principal: ME })
    spaceChat.reassign.mockResolvedValue({ receipt: {}, thread: {}, taskId: undefined, taskWrite: 'not-linked' })
    expect(await controller.reassign({ messageId: 'msg-1', residentId: 'r1' }, signal())).toEqual({ taskWrite: 'not-linked' })
    spaceChat.reassign.mockResolvedValue({ receipt: {}, thread: {}, taskId: 'task-2', taskWrite: 'assigned' })
    expect(await controller.reassign({ messageId: 'msg-1', residentId: 'r1' }, signal())).toEqual({ taskWrite: 'assigned', taskId: 'task-2' })
  })

  it('refuses to guess when the service reports an inconsistent task write', async () => {
    const { controller, spaceChat } = fixture()
    spaceChat.reassign.mockResolvedValue({ receipt: {}, thread: {}, taskId: undefined, taskWrite: 'assigned' })
    await expect(controller.reassign({ messageId: 'msg-1', residentId: 'r1' }, signal())).rejects.toThrow('without a task id')
    spaceChat.reassign.mockResolvedValue({ receipt: {}, thread: {}, taskId: 'task-1', taskWrite: 'failed', taskError: undefined })
    await expect(controller.reassign({ messageId: 'msg-1', residentId: 'r1' }, signal())).rejects.toThrow('without its error')
  })

  it('maps a bus refusal on freeze and returns the frozen thread', async () => {
    const { controller, spaceChat } = fixture()
    spaceChat.freeze.mockResolvedValue({ id: 'thread-1', state: 'frozen' })
    expect(await controller.freeze({ messageId: 'msg-1', reason: 'loop' }, signal())).toEqual({ threadId: 'thread-1', threadState: 'frozen' })
    expect(spaceChat.freeze).toHaveBeenCalledWith('msg-1', 'loop', { kind: 'human', principal: ME })
    spaceChat.freeze.mockRejectedValue(new BusError('thread-frozen', 'already'))
    await expect(controller.freeze({ messageId: 'msg-1', reason: 'loop' }, signal())).rejects.toEqual(rejectedWith('bus', 'thread-frozen'))
  })

  it('names who received an escalation, whether the bus delivered or escalated it', async () => {
    const { controller, spaceChat } = fixture()
    spaceChat.escalate.mockResolvedValue({ disposition: 'delivered', envelope: { to: { kind: 'circle', id: 'circ-1' } }, thread: { id: 'thread-1', state: 'open' } })
    expect(await controller.escalate({ messageId: 'msg-1' }, signal())).toEqual({ threadId: 'thread-1', threadState: 'open', target: 'Product engineering' })
    spaceChat.escalate.mockResolvedValue({ disposition: 'escalated', envelope: {}, thread: { id: 'thread-1', state: 'open' }, target: agent('r1') })
    expect(await controller.escalate({ messageId: 'msg-1' }, signal())).toMatchObject({ target: 'Analyst' })
    expect(spaceChat.escalate).toHaveBeenCalledWith('msg-1', { kind: 'human', principal: ME })
  })
})
