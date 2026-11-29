/** Host tests for the chat controller branches the main controller spec leaves out: scopes, native runs, and request limits. */
import { describe, expect, it, vi } from 'vitest'
import { RemoteError } from '@moonweaveai/dsh-typert-protocol'
import { contentReferenceLink } from '@moonweaveai/dsh-space/references'
import * as peerAuth from '@moonweaveai/dsh-experimental-space-peer-auth'
import { SpaceStateError } from '@moonweaveai/dsh-space'
import { SessionSeq, type SessionEvent, type SessionEventMap, type SessionEventType } from '@moonweaveai/dsh-session'
import { ME, SPACE, agent, chatChannel, fixture, human, rejectedWith, signal, stored, useHostLifecycle, type Options } from './support.host.ts'

vi.mock('@moonweaveai/dsh-experimental-space-peer-auth', () => ({ verifiedSpaceMember: vi.fn() }))

useHostLifecycle()

const invalid = (reason: string): unknown => expect.objectContaining({ code: 'space-chat/invalid-request', details: { reason } })

type Fixture = ReturnType<typeof fixture>
type Registry = Record<string, unknown>

/** Add the page and action services the scoped-channel and persona checks call. */
function withRegistry(host: Fixture, patch: Registry): void {
  Object.assign(host.ctx.spaceRegistry, patch)
}

describe('channel scopes', () => {
  const created = { id: 'chan-new', scope: { kind: 'list', ref: 'page-1' }, members: [human(ME)] }
  const page = (patch: Record<string, unknown> = {}) => ({ spaceId: SPACE, lifecycle: 'active', organizationRole: 'collection', project: {}, ...patch })

  it('creates a list or project channel only for an active page of the member’s Space', async () => {
    const host = fixture()
    const create = vi.fn(async (_request: object) => created)
    Object.assign(host.spaceChat, { createChannel: create })
    const assertPageAction = vi.fn()
    withRegistry(host, { getPage: () => page(), assertPageAction })
    await expect(host.controller.createChannel({ scopeKind: 'list', scopeRef: 'page-1' }, signal())).resolves.toMatchObject({ id: 'chan-new' })
    await expect(host.controller.createChannel({ scopeKind: 'project', scopeRef: 'page-1' }, signal())).resolves.toMatchObject({ id: 'chan-new' })
    expect(assertPageAction).toHaveBeenCalledWith('page-1', ME, 'read')
    for (const [request] of create.mock.calls) expect(request).not.toHaveProperty('topic')
  })

  it('refuses a missing, foreign, inactive, or wrongly typed page', async () => {
    const host = fixture()
    const cases: [string, Record<string, unknown> | undefined][] = [
      ['list', undefined], ['list', page({ spaceId: 'other' })], ['list', page({ lifecycle: 'archived' })],
      ['project', page({ project: undefined })], ['list', page({ organizationRole: 'circle' })],
    ]
    for (const [scopeKind, row] of cases) {
      withRegistry(host, { getPage: () => row, assertPageAction: vi.fn() })
      await expect(host.controller.createChannel({ scopeKind: scopeKind as 'list', scopeRef: 'page-1' }, signal())).rejects.toEqual(invalid('scopeRef'))
    }
  })

  it('refuses a malformed topic, a malformed group id, a repeated group id, and malformed member lists', async () => {
    const host = fixture()
    Object.assign(host.spaceChat, { createChannel: vi.fn(async () => created) })
    await expect(host.controller.createChannel({ scopeKind: 'space', scopeRef: SPACE, topic: 'x'.repeat(201) }, signal())).rejects.toEqual(invalid('topic'))
    await expect(host.controller.createChannel({ scopeKind: 'space', scopeRef: SPACE, topic: 4 as never }, signal())).rejects.toEqual(invalid('topic'))
    await expect(host.controller.createChannel({ scopeKind: 'group', scopeRef: 'Not Valid' }, signal())).rejects.toEqual(invalid('scopeRef'))
    await expect(host.controller.createChannel({ scopeKind: 'group', scopeRef: 'g1', residentIds: 'r1' as never }, signal())).rejects.toEqual(invalid('members'))
    host.spaceChat.channels.mockReturnValue([chatChannel({ scope: { kind: 'group', ref: 'g1' } })])
    await expect(host.controller.createChannel({ scopeKind: 'group', scopeRef: 'g1' }, signal())).rejects.toEqual(invalid('scopeRef'))
  })

  it('creates the Space channel with a person as an extra member', async () => {
    const host = fixture({ spaceMembers: [{ principalId: ME, status: 'active' }, { principalId: 'ada', status: 'active' }], principals: { ada: 'Ada' } })
    const create = vi.fn(async () => ({ id: 'chan-space', scope: { kind: 'space', ref: SPACE }, members: [human(ME), human('ada')], topic: 'Plans' }))
    Object.assign(host.spaceChat, { createChannel: create })
    await expect(host.controller.createChannel({ scopeKind: 'space', scopeRef: SPACE, topic: 'Plans', humanIds: ['ada'] }, signal()))
      .resolves.toMatchObject({ id: 'chan-space' })
    expect(create).toHaveBeenCalledWith({ scope: { kind: 'space', ref: SPACE }, topic: 'Plans', members: [human(ME), human('ada')] })
  })

  it('routes a direct scope to the find-or-create path and refuses one that does not name exactly its peer', async () => {
    const host = fixture({ residents: { r1: 'Analyst', r2: 'Builder' } })
    const direct = chatChannel({ id: 'chan-dm', scope: { kind: 'dm', ref: 'r1' }, members: [human(ME), agent('r1')], projectionOf: undefined })
    Object.assign(host.spaceChat, { openDirect: vi.fn(async () => direct) })
    await expect(host.controller.createChannel({ scopeKind: 'dm', scopeRef: 'r1', residentIds: ['r1'] }, signal())).resolves.toMatchObject({ id: 'chan-dm' })
    await expect(host.controller.createChannel({ scopeKind: 'dm', scopeRef: 'r1' }, signal())).rejects.toEqual(invalid('scopeRef'))
    await expect(host.controller.createChannel({ scopeKind: 'dm', scopeRef: 'r1', residentIds: ['r1', 'r2'] }, signal())).rejects.toEqual(invalid('scopeRef'))
    await expect(host.controller.createChannel({ scopeKind: 'dm', scopeRef: 'r2', residentIds: ['r1'] }, signal())).rejects.toEqual(invalid('scopeRef'))
    await expect(host.controller.createChannel({ scopeKind: 'dm', scopeRef: ME, humanIds: [ME] }, signal())).rejects.toBeDefined()
  })
})

describe('request limits', () => {
  it('refuses malformed attachment and reference lists before storing anything', async () => {
    const host = fixture()
    const base = { channelId: 'chan-1', content: '' }
    const file = { fileName: 'a.txt', mediaType: 'text/plain', data: 'SGVsbG8=' }
    const bad: unknown[] = [
      'x', Array.from({ length: 7 }, () => file), [null], [{ fileName: 'a.txt' }], [{ ...file, fileName: ' ' }],
      [{ ...file, fileName: 'a/b.txt' }], [{ ...file, mediaType: 'bad' }], [{ ...file, mediaType: 4 }], [{ ...file, data: 4 }],
      [{ ...file, data: 'A'.repeat(1_500_000) }], [{ ...file, fileName: 'x'.repeat(256) }],
    ]
    for (const attachments of bad) {
      await expect(host.controller.post({ ...base, attachments: attachments as never }, signal())).rejects.toEqual(invalid('attachments'))
    }
    const total = { ...file, data: Buffer.alloc(700_000).toString('base64') }
    await expect(host.controller.post({ ...base, attachments: [total, total] }, signal())).rejects.toEqual(invalid('attachments'))
    for (const references of ['x', Array.from({ length: 7 }, () => 'u'), [4], ['u'.repeat(4097)]]) {
      await expect(host.controller.post({ ...base, references: references as never }, signal())).rejects.toEqual(invalid('references'))
    }
    expect(host.spaceChat.postMessage).not.toHaveBeenCalled()
  })

  it('refuses a malformed reference query and a Space without references', async () => {
    const host = fixture()
    await expect(host.controller.listReferences({ channelId: 'chan-1', query: 4 as never }, signal())).rejects.toEqual(invalid('query'))
    await expect(host.controller.listReferences({ channelId: 'chan-1', query: 'x'.repeat(257) }, signal())).rejects.toEqual(invalid('query'))
    await expect(host.controller.listReferences({ channelId: 'chan-1', query: 'x' }, signal())).rejects.toEqual(invalid('references'))
  })

  it('lists sessions and files but never project candidates', async () => {
    const host = fixture()
    host.ctx.provide('spaceController', { referenceCandidates: vi.fn(async () => ({ truncated: false, candidates: [
      { url: 'u1', label: 'A session', kind: 'session' }, { url: 'u2', label: 'A project', kind: 'project' }, { url: 'u3', label: 'A page', kind: 'page' },
    ] })) } as never)
    await expect(host.controller.listReferences({ channelId: 'chan-1', query: '' }, signal())).resolves.toMatchObject({
      items: [{ url: 'u1', label: 'A session', kind: 'session' }, { url: 'u3', label: 'A page', kind: 'file' }],
    })
  })

  it('orders equal timestamps by message id', async () => {
    const host = fixture({ messages: [stored('a', { content: 'release', createdAt: 5 }), stored('b', { content: 'release', createdAt: 5 })] })
    const found = await host.controller.searchMessages({ query: 'release' }, signal())
    expect(found.items.map(item => item.messageId)).toEqual(['b', 'a'])
  })
})

describe('timeline references and previews', () => {
  const target = { type: 'page' as const, spaceId: SPACE, pageId: 'page-1', revisionId: 'revision-1' }
  const url = contentReferenceLink(target)
  const sessionUrl = contentReferenceLink({ type: 'session', sessionId: 'sess-1' } as never)

  it('resolves a repeated link once, and hides links the member cannot read', async () => {
    const host = fixture({ messages: [
      stored('m1', { referenceUrls: [url, 'not-a-link'] }), stored('m2', { referenceUrls: [url, contentReferenceLink({ ...target, spaceId: 'other' })] }),
    ] })
    const resolveContentReference = vi.fn(async () => ({ url, title: 'Page' }))
    host.ctx.provide('spaceController', { resolveContentReference } as never)
    const timeline = await host.controller.getTimeline({ channelId: 'chan-1' }, signal())
    expect(resolveContentReference).toHaveBeenCalledTimes(1)
    expect(timeline.messages.map(message => message.refs)).toEqual([[{ kind: 'reference', id: url, label: 'Page' }], [{ kind: 'reference', id: url, label: 'Page' }]])
  })

  it('shows a Session link only to the member bound to it, and rethrows an unexpected resolution failure', async () => {
    const host = fixture({ messages: [stored('m1', { referenceUrls: [sessionUrl] })] })
    const bindings = vi.fn(() => [] as { sessionId: string; spaceId: string }[])
    withRegistry(host, { sessionBindings: bindings })
    const resolveContentReference = vi.fn(async () => ({ url: sessionUrl, title: 'Session' }))
    host.ctx.provide('spaceController', { resolveContentReference } as never)
    expect((await host.controller.getTimeline({ channelId: 'chan-1' }, signal())).messages[0]?.refs).toEqual([])
    bindings.mockReturnValue([{ sessionId: 'sess-1', spaceId: SPACE }])
    expect((await host.controller.getTimeline({ channelId: 'chan-1' }, signal())).messages[0]?.refs).toEqual([{ kind: 'reference', id: sessionUrl, label: 'Session' }])
    resolveContentReference.mockRejectedValue(new Error('offline'))
    await expect(host.controller.getTimeline({ channelId: 'chan-1' }, signal())).rejects.toThrow('offline')
  })

  it('names mentioned agents of the channel in a list preview and leaves other tokens', async () => {
    const host = fixture()
    host.spaceChat.latestMessages.mockReturnValue(new Map([['chan-1', stored('p', { content: 'ping @agent:r1 and @agent:stranger' })]]))
    const view = await host.controller.listChannels(signal())
    expect(view.channels[0]?.lastPreview).toBe('ping @Analyst and @agent:stranger')
  })
})

describe('native runs', () => {
  const run = { resident: 'r1', sessionId: 'sess-1', via: 'duty' }
  const threads = [{ residentId: 'r1', sessionId: 'sess-1', topicKey: 'chat:chan-1' }]
  const setup = (options: Options = {}, controls: Record<string, unknown> | null = { frozenThreads: () => [] }) => {
    const host = fixture({
      channel: chatChannel({ projectionOf: undefined }), messages: [stored('m-1', { runs: [run] })], residentThreads: threads, ...options,
    })
    withRegistry(host, { assertPageAction: vi.fn() })
    if (controls !== null) host.ctx.provide('residentControls', controls as never)
    return host
  }
  const target = { channelId: 'chan-1', sessionId: 'sess-1' }

  it('hides runs from a call made under another principal', async () => {
    const host = setup({ invocation: { peer: { principal: { kind: 'member', id: 'someone' } } } })
    expect((await host.controller.getTimeline({ channelId: 'chan-1' }, signal())).messages[0]?.runs).toBeUndefined()
  })

  it('hides a run of a resident from another Space, and offers management only for editable personas', async () => {
    const outside = setup({ residents: { r1: 'Analyst' } })
    ;(outside.ctx.residents as unknown as { get: (id: string) => unknown }).get = () => ({ id: 'r1', name: 'Analyst', state: 'active', charter: { personaPage: { spaceId: 'other', pageId: 'p' } } })
    expect((await outside.controller.getTimeline({ channelId: 'chan-1' }, signal())).messages[0]?.runs).toBeUndefined()

    const denied = setup()
    withRegistry(denied, { assertPageAction: () => { throw new SpaceStateError('page-forbidden' as never, 'denied') } })
    const runs = (await denied.controller.getTimeline({ channelId: 'chan-1' }, signal())).messages[0]?.runs
    expect(runs?.[0]).not.toHaveProperty('canManage')
    await expect(denied.controller.freeze({ messageId: 'm-1', run: target, reason: 'stop' }, signal())).rejects.toEqual(rejectedWith('chat', 'run-unavailable'))

    const broken = setup()
    withRegistry(broken, { assertPageAction: () => { throw new Error('registry offline') } })
    await expect(broken.controller.getTimeline({ channelId: 'chan-1' }, signal())).rejects.toThrow('registry offline')
  })

  it('reports a frozen run and no management for an archived resident', async () => {
    const host = setup({}, { frozenThreads: () => [{ sessionId: 'sess-1', reason: 'paused' }] })
    expect((await host.controller.getTimeline({ channelId: 'chan-1' }, signal())).messages[0]?.runs?.[0]).toMatchObject({ frozenReason: 'paused', canApprove: false })
  })

  it('reads a scoped reply from the Session log, withholding an unfinished frozen one', async () => {
    const turn = (type: SessionEventType, data: unknown) => ({ type, data, seq: SessionSeq(0), time: 0 }) as SessionEvent
    type Message = SessionEventMap['user/message']
    const source = { kind: 'duty-trigger', source: 'space-chat', ref: 'chan-1', eventId: 'chat:m-1:r1' }
    const events = [
      turn('turn/start', { turn: 1 }), turn('step/start', { turn: 1, step: 1 }),
      turn('user/message', { role: 'user', id: 'u' as Message['id'], source, content: [] }),
    ]
    const answered = [...events, turn('assistant/message', { turn: 1, step: 1, stream: [], message: {
      id: 'a', role: 'assistant', source: { kind: 'model', provider: 'qa', model: 'm' }, content: [{ type: 'text', text: 'Done' }],
    } }), turn('turn/end', { turn: 1, reason: { kind: 'completed' } })]
    let log: readonly SessionEvent[] = answered
    const persistence = { open: vi.fn(async () => ({ read: async () => ({ events: log }), [Symbol.asyncDispose]: async () => undefined })) }
    const host = setup()
    host.ctx.provide('sessionPersistence', persistence as never)
    await expect(host.controller.getRunReply({ ...target, messageId: 'm-1' }, signal())).resolves.toEqual({ status: 'ready', markdown: 'Done' })
    log = events
    await expect(host.controller.getRunReply({ ...target, messageId: 'm-1' }, signal())).resolves.toEqual({ status: 'pending' })

    const frozen = setup({}, { frozenThreads: () => [{ sessionId: 'sess-1', reason: 'paused' }] })
    frozen.ctx.provide('sessionPersistence', persistence as never)
    await expect(frozen.controller.getRunReply({ ...target, messageId: 'm-1' }, signal())).resolves.toEqual({ status: 'unavailable' })

    const unscoped = setup()
    await expect(unscoped.controller.getRunReply({ ...target, messageId: 'm-1' }, signal())).resolves.toEqual({ status: 'unavailable' })

    vi.mocked(peerAuth.verifiedSpaceMember).mockReturnValueOnce({ kind: 'space-member', spaceId: SPACE, principalId: ME } as never)
      .mockReturnValue({ kind: 'space-member', spaceId: SPACE, principalId: 'other' } as never)
    await expect(host.controller.getRunReply({ ...target, messageId: 'm-1' }, signal())).rejects.toMatchObject({ code: 'space-chat/unauthenticated' })
  })

  it('hands a run to another agent of the channel in the same Space and reports the delivery', async () => {
    const host = setup({ residents: { r1: 'Analyst', r2: 'Builder' } })
    ;(host.ctx.residents as unknown as { get: (id: string) => unknown }).get = (id: string) => ({
      id, name: id === 'r1' ? 'Analyst' : 'Builder', state: 'active', charter: { personaPage: { spaceId: SPACE, pageId: `page-${id}` } },
    })
    const handoffRun = vi.fn(async () => ({ status: 'delivered', resident: 'r2', mode: 'direct' }))
    Object.assign(host.spaceChat, { handoffRun })
    await expect(host.controller.reassign({ messageId: 'm-1', run: target, residentId: 'r2' }, signal()))
      .resolves.toMatchObject({ taskWrite: 'channel', delivery: { status: 'delivered' } })
    await expect(host.controller.reassign({ messageId: 'm-1', run: target, residentId: 'r1' }, signal())).rejects.toEqual(invalid('residentId'))
    await expect(host.controller.reassign({ messageId: 'm-1', run: target, residentId: 'nobody' }, signal())).rejects.toEqual(invalid('residentId'))
    const lacking = setup({ residents: { r1: 'Analyst', r2: 'Builder' }, channel: chatChannel({ projectionOf: undefined, members: [human(ME), agent('r1')] }) })
    ;(lacking.ctx.residents as unknown as { get: (id: string) => unknown }).get =
      (host.ctx.residents as unknown as { get: (id: string) => unknown }).get
    await expect(lacking.controller.reassign({ messageId: 'm-1', run: target, residentId: 'r2' }, signal())).rejects.toEqual(invalid('residentId'))
    const foreign = setup({ residents: { r1: 'Analyst', r2: 'Builder' } })
    ;(foreign.ctx.residents as unknown as { get: (id: string) => unknown }).get = (id: string) => ({
      id, name: id, state: 'active', charter: { personaPage: { spaceId: id === 'r1' ? SPACE : 'other', pageId: 'p' } },
    })
    await expect(foreign.controller.reassign({ messageId: 'm-1', run: target, residentId: 'r2' }, signal())).rejects.toEqual(invalid('residentId'))
  })

  it('refuses to reassign a frozen run', async () => {
    const host = setup({ residents: { r1: 'Analyst', r2: 'Builder' } }, { frozenThreads: () => [{ sessionId: 'sess-1', reason: 'paused' }] })
    await expect(host.controller.reassign({ messageId: 'm-1', run: target, residentId: 'r2' }, signal())).rejects.toEqual(invalid('residentId'))
  })

  it('freezes a run through the resident controls, and refuses without them', async () => {
    const freezeThread = vi.fn(async () => undefined)
    const host = setup({}, { frozenThreads: () => [], freezeThread })
    await expect(host.controller.freeze({ messageId: 'm-1', run: target, reason: 'stop' }, signal())).resolves.toEqual({ threadId: 'sess-1', threadState: 'frozen' })
    expect(freezeThread).toHaveBeenCalledWith({ sessionId: 'sess-1', residentId: 'r1', reason: 'stop' })
    const none = setup({}, null)
    await expect(none.controller.freeze({ messageId: 'm-1', run: target, reason: 'stop' }, signal())).rejects.toEqual(rejectedWith('chat', 'run-unavailable'))
  })

  describe('escalation', () => {
    const inboxFor = () => ({ list: () => ({ items: [], total: 0 }), postSystemAlert: vi.fn(async () => ({ item: { to: ['ada'] } })) })
    const withSupervisors = (ids: string[], members = [human(ME), human('ada'), agent('r1')]) => {
      const host = setup({
        channel: chatChannel({ projectionOf: undefined, members }),
        spaceMembers: [{ principalId: 'ada', status: 'active' }, { principalId: ME, status: 'active' }, { principalId: 'idle', status: 'invited' }],
        principals: { ada: 'Ada' },
      }, { frozenThreads: () => [], escalationRecipients: async () => ids })
      return host
    }

    it('sends one Inbox alert to the first eligible channel supervisor', async () => {
      const host = withSupervisors([ME, 'idle', 'outsider', 'ada'])
      const inbox = inboxFor()
      host.ctx.provide('humanInbox', inbox as never)
      await expect(host.controller.escalate({ messageId: 'm-1', run: target }, signal())).resolves.toEqual({ threadId: 'sess-1', threadState: 'open', target: 'Ada' })
      expect(inbox.postSystemAlert).toHaveBeenCalledWith(expect.objectContaining({ source: 'space-chat', to: ['ada'] }))
    })

    it('names the missing supervisor when nobody is eligible', async () => {
      const host = withSupervisors(['outsider'])
      host.ctx.provide('humanInbox', inboxFor() as never)
      await expect(host.controller.escalate({ messageId: 'm-1', run: target }, signal())).rejects.toEqual(rejectedWith('chat', 'no-channel-supervisor'))
    })

    it('needs the controls, the Inbox, and a run that is not frozen', async () => {
      const noInbox = withSupervisors(['ada'])
      await expect(noInbox.controller.escalate({ messageId: 'm-1', run: target }, signal())).rejects.toEqual(invalid('run'))
      const noControls = setup({}, null)
      noControls.ctx.provide('humanInbox', inboxFor() as never)
      await expect(noControls.controller.escalate({ messageId: 'm-1', run: target }, signal())).rejects.toEqual(rejectedWith('chat', 'run-unavailable'))
      const frozen = setup({}, { frozenThreads: () => [{ sessionId: 'sess-1', reason: 'paused' }], escalationRecipients: async () => ['ada'] })
      frozen.ctx.provide('humanInbox', inboxFor() as never)
      await expect(frozen.controller.escalate({ messageId: 'm-1', run: target }, signal())).rejects.toEqual(invalid('run'))
    })

    it('stops when the member changes while recipients are read', async () => {
      const host = withSupervisors(['ada'])
      host.ctx.provide('humanInbox', inboxFor() as never)
      const lease = new AbortController()
      const controls = host.ctx.residentControls as unknown as { escalationRecipients: () => Promise<string[]> }
      controls.escalationRecipients = async () => { lease.abort(); return ['ada'] }
      await expect(host.controller.escalate({ messageId: 'm-1', run: target }, lease.signal)).rejects.toBeDefined()
    })
  })

  it('shows the same unavailable failure for a message that is not in the channel', async () => {
    const host = setup()
    await expect(host.controller.freeze({ messageId: 'absent', run: target, reason: 'x' }, signal())).rejects.toEqual(rejectedWith('chat', 'run-unavailable'))
    expect(new RemoteError('space-chat/rejected', 'x', { source: 'chat', code: 'run-unavailable' }).code).toBe('space-chat/rejected')
  })
})
