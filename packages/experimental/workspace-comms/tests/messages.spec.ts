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
