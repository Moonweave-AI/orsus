/* oxlint-disable typescript/no-unsafe-assignment -- Vitest asymmetric matchers are typed as any. */
import { describe, expect, it, vi } from 'vitest'
import type { CommsContext } from '../src/core.ts'
import { resolveMentionedActors } from '../src/messages.ts'
import { RevisionBook } from '../src/revisions.ts'
import { setup } from './harness.ts'

async function withConversation(options: { historyWindow?: number } = {}) {
  const host = await setup(options)
  const actor = host.human(host.owner)
  const made = await host.act(actor, 'createGroup', { name: 'Launch', members: [host.member, 'scout'] })
  if (!made.ok) throw new Error('createGroup')
  const conv = made.value as string
  const sent = await host.act(actor, 'sendMessage', { conv, text: 'Hello team' })
  if (!sent.ok) throw new Error(`sendMessage ${JSON.stringify(sent)}`)
  return { host, actor, conv, id: (sent.value as { id: string }).id }
}

describe('message kind', () => {
  it('sends a message and reports the delivery counts', async () => {
    const { host, actor, conv, id } = await withConversation()
    const entity = host.domain.get('message', id as never, actor)
    expect(entity).toMatchObject({ conv, from: host.owner, text: 'Hello team', edited: false, deleted: false, rx: {}, files: [], card: false })
    const sent = await host.act(actor, 'sendMessage', { conv, text: 'More', files: [{ name: 'a.txt', mediaType: 'text/plain', data: 'aGk=' }], route: ['scout'] })
    const counts = { delivered: expect.any(Number) as number, skipped: expect.any(Number) as number, failed: expect.any(Number) as number }
    expect(sent).toMatchObject({ ok: true, value: { deliveries: counts } })
    const second = (sent as { value: Record<string, string> }).value['id']
    expect(host.domain.get('message', second as never, actor)?.['files']).toEqual([{ name: 'a.txt', mediaType: 'text/plain' }])
  })

  it('lists the latest historyWindow messages of a conversation, or of every conversation without a filter', async () => {
    const { host, actor, conv } = await withConversation({ historyWindow: 2 })
    await host.act(actor, 'sendMessage', { conv, text: 'two' })
    await host.act(actor, 'sendMessage', { conv, text: 'three' })
    const page = host.domain.query('message', { where: { conv } }, actor)
    expect(page.items.map(item => item['text'])).toEqual(['two', 'three'])
    const all = host.domain.query('message', {}, actor).items
    expect(all.map(item => item['text'])).toEqual(['two', 'three'])
    expect(host.domain.get('message', 'missing' as never, actor)).toBeUndefined()
  })

  it('replies, edits, deletes, restores, reacts and pins with inverses', async () => {
    const { host, actor, conv, id } = await withConversation()
    const reply = await host.act(actor, 'replyMessage', { id, text: 'Re: hello' })
    const replyId = (reply as { value: Record<string, string> }).value['id']
    expect(host.domain.get('message', replyId as never, actor)?.['replyTo']).toBe(id)
    expect(await host.act(actor, 'replyMessage', { id: 'missing', text: 'x' })).toMatchObject({ ok: false, status: 'invalid', reason: { key: 'message.not-found' } })

    const edit = await host.act(actor, 'editMessage', { id, text: 'Hello all' })
    expect(host.domain.get('message', id as never, actor)).toMatchObject({ text: 'Hello all', edited: true })
    await host.domain.undo((edit as { undo: { id: string } }).undo.id, actor)
    expect(host.domain.get('message', id as never, actor)?.['text']).toBe('Hello team')

    const del = await host.act(actor, 'deleteMessage', { id })
    expect(host.domain.get('message', id as never, actor)).toMatchObject({ deleted: true, text: '' })
    await host.domain.undo((del as { undo: { id: string } }).undo.id, actor)
    expect(host.domain.get('message', id as never, actor)?.['deleted']).toBe(false)
    await host.act(actor, 'deleteMessage', { id })
    expect((await host.act(actor, 'restoreMessage', { id })).ok).toBe(true)

    const react = await host.act(actor, 'toggleReaction', { id, emoji: '+1' })
    expect(host.domain.get('message', id as never, actor)?.['rx']).toEqual({ '+1': [host.owner] })
    await host.domain.undo((react as { undo: { id: string } }).undo.id, actor)
    expect(host.domain.get('message', id as never, actor)?.['rx']).toEqual({})

    const pin = await host.act(actor, 'pinMessage', { id })
    expect(host.domain.get('message', id as never, actor)?.['pinnedBy']).toBe(host.owner)
    await host.domain.undo((pin as { undo: { id: string } }).undo.id, actor)
    expect(host.domain.get('message', id as never, actor)?.['pinnedBy']).toBeUndefined()
    await host.act(actor, 'pinMessage', { id, pinned: true })
    await host.act(actor, 'pinMessage', { id })
    expect(host.domain.get('message', id as never, actor)?.['pinnedBy']).toBeUndefined()
    expect(conv).toBeTruthy()
  })

  it('lets an agent member post and refuses a non-member', async () => {
    const { host, conv } = await withConversation()
    expect((await host.act(host.agent('scout'), 'sendMessage', { conv, text: 'On it' })).ok).toBe(true)
    const outsider = await host.act(host.human(host.stranger, host.other.id), 'sendMessage', { conv, text: 'Hi' })
    expect(outsider).toMatchObject({ ok: false, status: 'invalid' })
  })

  it('supports string route, @Name mention resolution, attachments, refs, referenceUrls, replyMessage to, and handoff/runs projection', async () => {
    const { host, actor, conv, id } = await withConversation()

    // String route normalized to array and resolved by display name.
    const routed = await host.act(actor, 'sendMessage', {
      conv,
      text: 'Please check',
      route: 'Scout',
      attachments: [{ fileName: 'spec.txt', mediaType: 'text/plain', data: Buffer.from('hello').toString('base64') }],
      refs: [{ kind: 'message', id }],
      referenceUrls: ['https://example.com/doc'],
    })
    expect(routed.ok).toBe(true)
    const routedId = (routed.ok && typeof routed.value === 'object' && routed.value !== null && !Array.isArray(routed.value) ? routed.value['id'] : '') as string
    const routedEntity = host.domain.get('message', routedId as never, actor)
    expect(routedEntity).toMatchObject({
      replyTo: id,
      attachments: [{ name: 'spec.txt', mediaType: 'text/plain', size: 5 }],
      refs: [{ kind: 'message', id }],
      referenceUrls: ['https://example.com/doc'],
    })

    // Plain @Scout mention routes to resident 'scout'.
    const mentioned = await host.act(actor, 'sendMessage', { conv, text: 'Hey @Scout can you look?' })
    expect(mentioned.ok).toBe(true)
    const mentionedId = (mentioned.ok && typeof mentioned.value === 'object' && mentioned.value !== null && !Array.isArray(mentioned.value) ? mentioned.value['id'] : '') as string
    const mentionedMsg = host.ctx.spaceChat.message(mentionedId as never, host.ref(host.owner))
    expect(mentionedMsg?.route).toEqual(['scout'])

    // replyMessage accepts { to, text }.
    const replyTo = await host.act(actor, 'replyMessage', { to: id, text: 'Replying via to' })
    expect(replyTo.ok).toBe(true)
    const replyToId = (replyTo.ok && typeof replyTo.value === 'object' && replyTo.value !== null && !Array.isArray(replyTo.value) ? replyTo.value['id'] : '') as string
    expect(host.domain.get('message', replyToId as never, actor)?.['replyTo']).toBe(id)

    // Project runs and handoff envelope metadata onto messageEntity.
    const realMsg = host.ctx.spaceChat.message.bind(host.ctx.spaceChat)
    const thread = await host.ctx.agentBus.openThread(host.ref(host.owner), {
      topic: 'Handoff', participants: [host.ref(host.owner), { kind: 'agent', resident: 'scout' as never }], budgetRef: 'b1',
    })
    const env = await host.ctx.agentBus.handoff('k-1', host.ref(host.owner), {
      threadId: thread.id, act: 'handoff', to: { kind: 'agent', resident: 'scout' as never }, content: 'Take over',
    })
    const fakeCard = {
      ...realMsg(id as never, host.ref(host.owner))!,
      envelopeId: env.id,
      runs: [{ resident: 'scout' as never, sessionId: 'sess-1' as never, via: 'direct' as const }],
    }
    const spy = vi.spyOn(host.ctx.spaceChat, 'message').mockImplementation(() => fakeCard)
    try {
      const cardEntity = host.domain.get('message', id as never, actor)
      expect(cardEntity).toMatchObject({
        card: true,
        runs: [{ resident: 'scout', sessionId: 'sess-1', via: 'direct' }],
        handoff: { envelopeId: env.id, threadId: thread.id, act: 'handoff', from: host.owner, to: 'scout' },
      })
    } finally {
      spy.mockRestore()
    }
  })

  it('matches @mentions with spaces and CJK characters via longest-prefix display-name match', async () => {
    const host = await setup()
    host.resident('ops-lead', 'Ops Lead')
    host.resident('xiaomei', '小美 助理')
    const actor = host.human(host.owner)
    const made = await host.act(actor, 'createGroup', { name: 'Multi', members: [host.member, 'ops-lead', 'xiaomei'] })
    if (!made.ok) throw new Error('createGroup')
    const conv = made.value as string

    const spaced = await host.act(actor, 'sendMessage', { conv, text: 'Hey @Ops Lead please review this' })
    expect(spaced.ok).toBe(true)
    if (!spaced.ok) throw new Error('spaced')
    const spacedId = (spaced.value as { id: string }).id
    expect(host.ctx.spaceChat.message(spacedId as never, host.ref(host.owner))?.route).toEqual(['ops-lead'])

    const cjk = await host.act(actor, 'sendMessage', { conv, text: '请 @小美 助理 帮我看下方案' })
    expect(cjk.ok).toBe(true)
    if (!cjk.ok) throw new Error('cjk')
    const cjkId = (cjk.value as { id: string }).id
    expect(host.ctx.spaceChat.message(cjkId as never, host.ref(host.owner))?.route).toEqual(['xiaomei'])
  })

  it('unions explicitRoute with multi-word @mentions using longest-match and CJK punctuation boundaries', async () => {
    const host = await setup()
    host.resident('r1', 'test role')
    host.resident('r2', 'test role 2')
    host.resident('r3', 'test role 3')
    const actor = host.human(host.owner)
    const made = await host.act(actor, 'createGroup', { name: 'Roles', members: [host.member, 'r1', 'r2', 'r3'], lead: 'r2' })
    if (!made.ok) throw new Error('createGroup')
    const conv = made.value as string

    // Even when explicitRoute only names the lead ('r2'), both @test role 2 and @test role 3 are routed without @test role stealing them.
    const unioned = await host.act(actor, 'sendMessage', {
      conv,
      text: '（@test role 2），@test role 3 请协作核对方案',
      route: ['r2'],
    })
    expect(unioned.ok).toBe(true)
    if (!unioned.ok) throw new Error('unioned')
    const unionedId = (unioned.value as { id: string }).id
    expect(host.ctx.spaceChat.message(unionedId as never, host.ref(host.owner))?.route).toEqual(['r2', 'r3'])

    // Explicit route not mentioned in text is preserved after mentioned targets (deduplicated).
    const withExtraRoute = await host.act(actor, 'sendMessage', {
      conv,
      text: '@test role 3 please check',
      route: ['r1'],
    })
    expect(withExtraRoute.ok).toBe(true)
    if (!withExtraRoute.ok) throw new Error('withExtraRoute')
    const extraId = (withExtraRoute.value as { id: string }).id
    expect(host.ctx.spaceChat.message(extraId as never, host.ref(host.owner))?.route).toEqual(['r3', 'r1'])
  })

  it('preserves structured delivery failure diagnostics when a Resident fails to wake', async () => {
    const host = await setup()
    const actor = host.human(host.owner)
    const made = await host.act(actor, 'createGroup', { name: 'FailDiag', members: [host.member, 'scout'] })
    if (!made.ok) throw new Error('createGroup')
    const conv = made.value as string

    vi.spyOn(host.ctx.residents, 'openThread').mockRejectedValueOnce(new Error('No model configured'))

    const sent = await host.act(actor, 'sendMessage', { conv, text: 'Hello @Scout' })
    expect(sent.ok).toBe(true)
    if (!sent.ok) throw new Error('sent')
    expect(sent.value).toMatchObject({
      deliveries: {
        failed: 1,
        failures: [
          expect.objectContaining({
            resident: 'scout',
            name: 'Scout',
            status: 'failed',
            detail: expect.stringContaining('No model configured'),
          }),
        ],
      },
    })
  })

  it('resolves mixed @Human and @Agent mentions in order, preserves human self-mentions, and excludes agent self-mentions', async () => {
    const host = await setup()
    const chika = (await host.registry.inviteMember(host.space.id, host.owner, 'chikakomari@moonweave.ai', 'member', 'password-chika')).principalId
    host.resident('r1', 'test role')
    host.resident('r2', 'test role 2')
    host.resident('r3', 'test role 3')
    const ownerActor = host.human(host.owner)
    const made = await host.act(ownerActor, 'createGroup', {
      name: 'Mixed',
      members: [chika, 'r1', 'r2', 'r3'],
      lead: 'r2',
    })
    if (!made.ok) throw new Error('createGroup')
    const conv = made.value as string

    const domain = {
      table: () => ({ entries: () => [], put: () => Promise.resolve(), get: () => undefined }),
    } as never
    const c: CommsContext = {
      chat: host.ctx.spaceChat,
      inbox: host.ctx.humanInbox,
      allowances: host.ctx.autonomyAllowances,
      residents: host.ctx.residents,
      registry: host.registry,
      domain,
      revs: new RevisionBook(domain, () => {}),
      workspace: host.domain,
      deliverAnswer: () => true,
      now: () => host.clock.now().getTime(),
      limits: { historyWindow: 200, inboxWindow: 500 },
    }

    // Human author mentioning self via email local-part + two multi-word agents + duplicate mention + typed mentions.
    const chikaActor = host.human(chika)
    const resolved = resolveMentionedActors(
      c,
      conv,
      chikaActor,
      '@chikakomari @test role 2 @test role 3 调研并请 @chikakomari 和 @human:' + host.owner + ' 确认 @agent:r1',
    )
    expect(resolved).toEqual([
      { kind: 'human', principal: chika },
      { kind: 'agent', resident: 'r2' },
      { kind: 'agent', resident: 'r3' },
      { kind: 'human', principal: host.owner },
      { kind: 'agent', resident: 'r1' },
    ])

    // Agent author still excludes self-mention while keeping human and teammate mentions.
    const agentResolved = resolveMentionedActors(
      c,
      conv,
      host.agent('r2'),
      '@test role 2 @test role 3 @Ada please review',
    )
    expect(agentResolved).toEqual([
      { kind: 'agent', resident: 'r3' },
      { kind: 'human', principal: host.owner },
    ])
  })
})

describe('message notices, forwarded files, and refused posts', () => {
  it('serves a host notice until the message is edited or deleted', async () => {
    const { host, actor, conv } = await withConversation()
    const notice = { verb: 'waveRequest' as const, actor: 'Ada', title: 'Pick a date' }
    const post = () => host.ctx.spaceChat.postMessage(host.ref(host.owner), { channelId: conv as never, content: 'Pick a date', notice })
    const first = (await post()).message.id
    const second = (await post()).message.id
    const read = (id: string) => host.domain.get('message', id as never, actor)
    expect(read(first)?.['notice']).toEqual(notice)
    expect((await host.act(actor, 'editMessage', { id: first, text: 'Pick a day' })).ok).toBe(true)
    expect(read(first)).toMatchObject({ text: 'Pick a day' })
    expect(read(first)?.['notice']).toBeUndefined()
    expect((await host.act(actor, 'deleteMessage', { id: second })).ok).toBe(true)
    expect(read(second)?.['notice']).toBeUndefined()
  })

  it('carries the files of a forwarded message into the copy', async () => {
    const { host, actor, conv } = await withConversation()
    const target = await host.act(actor, 'createGroup', { name: 'Elsewhere', members: [host.member] })
    const to = (target as { value: string }).value
    const sent = await host.act(actor, 'sendMessage', { conv, text: 'Spec', files: [{ name: 'a.txt', mediaType: 'text/plain', data: 'aGk=' }] })
    if (!sent.ok) throw new Error('the message was refused')
    const source = (sent.value as { id: string }).id
    expect((await host.act(actor, 'forwardMessage', { id: source, targets: [to] })).ok).toBe(true)
    expect(host.domain.query('message', { where: { conv: to } }, actor).items[0]?.['attachments'])
      .toMatchObject([{ name: 'a.txt', mediaType: 'text/plain', size: 2 }])
  })

  it('hides a copy whose original was deleted even when the copy was not rewritten', async () => {
    const { host, actor, conv, id } = await withConversation()
    const target = await host.act(actor, 'createGroup', { name: 'Elsewhere', members: [host.member] })
    const to = (target as { value: string }).value
    expect((await host.act(actor, 'forwardMessage', { id, targets: [to] })).ok).toBe(true)
    // A Host that stops between the two writes of a delete leaves the original deleted and its copy unchanged.
    const messages = host.ctx.storageDomain.get('chat_message')!.table('message')
    await messages.update(id, row => ({ ...row as object, deleted: { by: host.ref(host.owner), at: 1 } }))
    expect(host.domain.query('message', { where: { conv: to } }, actor).items[0])
      .toMatchObject({ forwardedFrom: id, text: '', originalDeleted: true })
    expect(conv).not.toBe(to)
  })

  it('keeps the excerpt of a refused post, which names no stored message', async () => {
    const { host, actor, conv } = await withConversation()
    host.resident('scout', 'Scout', 'dormant')
    expect(await host.act(host.agent('scout'), 'sendMessage', { conv, text: 'Rotate the key' }))
      .toMatchObject({ ok: false, status: 'forbidden', reason: { key: 'act.frozen' } })
    const page = host.ctx.spaceRegistry.teamActivity({ spaceId: actor.spaceId, actorId: actor.id, limit: 50, cursor: null })
    expect(JSON.stringify(page.items)).toContain('Rotate the key')
  })
})

describe('forwarding to several conversations', () => {
  async function targets() {
    const at = await withConversation()
    const make = async (name: string): Promise<string> => {
      const made = await at.host.act(at.actor, 'createGroup', { name, members: [at.host.member, 'scout'] })
      return (made as { value: string }).value
    }
    return { ...at, first: await make('First'), second: await make('Second') }
  }

  it('leaves no copy anywhere when a later copy fails', async () => {
    const { host, actor, conv, id, first, second } = await targets()
    const post = host.ctx.spaceChat.postMessage.bind(host.ctx.spaceChat)
    vi.spyOn(host.ctx.spaceChat, 'postMessage').mockImplementation(async (author, request) => {
      if (request.channelId === second) throw new Error('storage is full')
      return post(author, request)
    })
    await expect(host.act(actor, 'forwardMessage', { id, targets: [first, second] })).rejects.toThrow('storage is full')
    const listed = (where: string) => host.domain.query('message', { where: { conv: where } }, actor).items
    expect(listed(first)).toEqual([])
    expect(listed(second)).toEqual([])
    expect(listed(conv)).toHaveLength(1)
    expect(host.ctx.spaceChat.unreadCounts(host.ref(host.owner) as never).get(first as never)).toBe(0)
    vi.restoreAllMocks()
    expect((await host.act(actor, 'forwardMessage', { id, targets: [first, second] })).ok).toBe(true)
    expect(listed(second)).toHaveLength(1)
  })

  const listedIn = (at: Awaited<ReturnType<typeof targets>>, where: string) =>
    at.host.domain.query('message', { where: { conv: where } }, at.actor).items

  it('takes back the earlier copies when a later conversation is deleted during the forward', async () => {
    const at = await targets()
    const { host, actor, id, first, second } = at
    const post = host.ctx.spaceChat.postMessage.bind(host.ctx.spaceChat)
    vi.spyOn(host.ctx.spaceChat, 'postMessage').mockImplementation(async (author, request) => {
      if (request.channelId === second) await host.ctx.spaceChat.deleteGroup(request.channelId, author)
      return post(author, request)
    })
    expect(await host.act(actor, 'forwardMessage', { id, targets: [first, second] }))
      .toMatchObject({ ok: false, reason: { key: 'chat.group-deleted' } })
    expect(listedIn(at, first)).toEqual([])
    vi.restoreAllMocks()
  })

  it('takes back a copy whose send failed after it was stored, and drops it from the reference index', async () => {
    const at = await targets()
    const { host, actor, id, first, second } = at
    const index = vi.spyOn(host.domain, 'indexEntityRefs')
    index.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('index is down'))
    await expect(host.act(actor, 'forwardMessage', { id, targets: [first, second] })).rejects.toThrow('index is down')
    expect(listedIn(at, first)).toEqual([])
    expect(listedIn(at, second)).toEqual([])
    expect(index.mock.calls.filter(call => call[2].length === 0)).toHaveLength(2)
    vi.restoreAllMocks()
  })

  it('reports that copies remain when they cannot be removed', async () => {
    const at = await targets()
    const { host, actor, id, first, second } = at
    const post = host.ctx.spaceChat.postMessage.bind(host.ctx.spaceChat)
    vi.spyOn(host.ctx.spaceChat, 'postMessage').mockImplementation(async (author, request) => {
      if (request.channelId === second) throw new Error('storage is full')
      return post(author, request)
    })
    vi.spyOn(host.ctx.spaceChat, 'withdrawMessage').mockRejectedValue(new Error('still full'))
    await expect(host.act(actor, 'forwardMessage', { id, targets: [first, second] }))
      .rejects.toThrow('some of its copies could not be removed')
    expect(listedIn(at, first)).toHaveLength(1)
    vi.restoreAllMocks()
  })

  it('posts one copy to a conversation named twice', async () => {
    const at = await targets()
    expect((await at.host.act(at.actor, 'forwardMessage', { id: at.id, targets: [at.first, at.first] })).ok).toBe(true)
    expect(listedIn(at, at.first)).toHaveLength(1)
  })

  it('posts nothing when one conversation can only be read', async () => {
    const { host, actor, id, first, second } = await targets()
    const member = host.human(host.member)
    // A group keeps at least three members, so one joins before one leaves.
    expect((await host.act(actor, 'inviteToGroup', { id: second, person: 'maker' })).ok).toBe(true)
    expect((await host.act(member, 'leaveGroup', { id: second })).ok).toBe(true)
    expect(await host.act(member, 'forwardMessage', { id, targets: [first, second] }))
      .toMatchObject({ ok: false, reason: { key: 'message.forward-target' } })
    expect(host.domain.query('message', { where: { conv: first } }, actor).items).toEqual([])
  })
})

describe('readAttachment', () => {
  const files = [
    { name: 'a.txt', mediaType: 'text/plain', data: 'aGk=' },
    { name: 'b.html', mediaType: 'text/html', data: 'PGI+' },
  ]

  async function sentWithFiles() {
    const talk = await withConversation()
    const sent = await talk.host.act(talk.actor, 'sendMessage', { conv: talk.conv, text: 'Files', files })
    if (!sent.ok) throw new Error(sent.reason.key)
    const file = (sent.value as { readonly id: string }).id
    return { ...talk, file }
  }

  it('returns one attachment to a member of the conversation without an activity row', async () => {
    const { host, file } = await sentWithFiles()
    const before = host.domain.activity({}, host.human(host.owner)).items.length
    expect(await host.act(host.human(host.member), 'readAttachment', { id: file, attachment: '2' }))
      .toMatchObject({ ok: true, value: { name: 'b.html', mediaType: 'text/html', data: 'PGI+' } })
    expect(host.domain.activity({}, host.human(host.owner)).items).toHaveLength(before)
    expect(await host.act(host.human(host.member), 'readAttachment', { id: file, attachment: '9' }))
      .toMatchObject({ ok: false, reason: { key: 'message.not-found' } })
  })

  it('refuses a member outside the conversation and a member of another Space', async () => {
    const { host, file } = await sentWithFiles()
    for (const actor of [host.human(host.third), host.human(host.stranger, host.other.id), host.human(host.stranger)]) {
      const outcome = await host.act(actor, 'readAttachment', { id: file, attachment: '1' })
      expect(outcome.ok).toBe(false)
      expect(JSON.stringify(outcome)).not.toContain('aGk=')
    }
  })

  it('refuses the files of a deleted message', async () => {
    const { host, actor, file } = await sentWithFiles()
    await host.act(actor, 'deleteMessage', { id: file })
    expect(await host.act(actor, 'readAttachment', { id: file, attachment: '1' }))
      .toMatchObject({ ok: false, reason: { key: 'message.gone' } })
  })
})
