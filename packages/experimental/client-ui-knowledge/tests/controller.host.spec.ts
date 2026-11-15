/** Asker-scoped retrieval, citation rechecks, and page or task writes. */
import type { KnowledgeAskRequest, KnowledgeThreadRequest } from '../src/types.ts'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { brandString } from '@moonweaveai/dsh-brand'
import type { MemoryItem } from '@moonweaveai/dsh-experimental-memory'
import type { ApprovalRef, CharterResolver } from '@moonweaveai/dsh-experimental-resident'
import * as residentPlugin from '@moonweaveai/dsh-experimental-resident'
import { knowledgeAssistantCharter } from '@moonweaveai/dsh-experimental-resident'
import type { VerifiedSpaceMember } from '@moonweaveai/dsh-experimental-space-peer-auth'
import * as sessionApi from '@moonweaveai/dsh-session'
import type { SessionSearchHit } from '@moonweaveai/dsh-session-query'
import SessionStore from '@moonweaveai/dsh-session'
import Space, { SpaceStateError } from '@moonweaveai/dsh-space'
import type { SessionBinding } from '@moonweaveai/dsh-space'
import { RemoteError, type PeerScope, type RemoteInvocation } from '@moonweaveai/dsh-typert-protocol'
import Storage from '@moonweaveai/dsh-storage'
import { DomainFacility } from '@moonweaveai/dsh-storage-domain'
import { JsonStorageBackend } from '@moonweaveai/dsh-storage-json'
import { Config, KnowledgeController } from '../src/controller.ts'
import * as knowledgePlugin from '../src/index.ts'

const contexts: Context[] = []
const roots: string[] = []
const acceptAll: CharterResolver = {
  hasPreset: () => true, hasSkill: () => true, hasScope: () => true, hasHuman: () => true, verifyApproval: () => 'accepted',
}
const approval: ApprovalRef = {
  kind: 'human', principal: 'principal-owner', at: new Date('2026-11-08T08:00:00.000Z'), requestId: 'request-1',
}

afterEach(async () => {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
  vi.restoreAllMocks()
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

function peer(ctx: Context, id: string): PeerScope {
  const controller = new AbortController()
  return {
    id: brandString<PeerScope['id']>(id), ctx, principal: { kind: 'owner' },
    signal: controller.signal, interactions: 'none',
    async dispose() { controller.abort() },
  }
}

function invocationFor(current: PeerScope): RemoteInvocation {
  return {
    peer: current, signal: current.signal, service: 'knowledgePage',
    request: { namespace: 'knowledgePage', method: 'ask', args: {} }, uplink: async function* () {},
  }
}

function binding(sessionId: string, spaceId: string): SessionBinding {
  return {
    pageId: 'page', purpose: 'conversation', sessionId, agentId: 'agent', spaceId, name: 'agent',
    avatar: { kind: 'monogram' },
    location: { spaceTitle: 'Knowledge', project: null, pages: [], incomplete: false },
  }
}

function hit(value: { header?: { id?: string }; bestMatch?: { snippet?: string; seq?: number | string } | null }): SessionSearchHit {
  return value as SessionSearchHit
}

function fact(value: { id?: string; statement?: string; source?: { session?: string | number; seq?: number } }): MemoryItem {
  return value as MemoryItem
}

async function fixture(config: Record<string, number> = {}) {
  const root = await mkdtemp(join(tmpdir(), 'dsh-knowledge-'))
  roots.push(root)
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(Storage)
  const backend = new JsonStorageBackend(root)
  ctx.storage.backend.register('json', backend)
  const facility = new DomainFacility(ctx, { backend: 'json' })
  ctx.storage.mount('domain', facility)
  ctx.provide('storageDomain', facility)
  vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
  ctx.effect(() => () => backend.close(), 'test.backendClose')
  await ctx.plugin(residentPlugin, residentPlugin.Config({}))
  ctx.residents.registerCharterResolver(acceptAll)
  await ctx.plugin(Space)
  const space = ctx.spaceRegistry
  const { id: spaceId } = await space.createSpace('Knowledge')
  const alice = await space.inviteMember(spaceId, 'owner', 'Alice', 'member', 'fixture-password')
  const bob = await space.inviteMember(spaceId, 'owner', 'Bob', 'member', 'fixture-password')
  const addPage = (title: string, text = 'knowledge public evidence') => space.createPage({
    spaceId, kind: 'content', title, text, bodyKind: 'prose', mediaType: 'text/plain',
  })
  const visible = await addPage('Visible')
  const secret = await addPage('Secret', 'knowledge secret evidence')
  await space.setAudience(secret.page.id, 'private', 'owner')
  const outsider = await addPage('Outside charter')
  const persona = await addPage('Persona')
  const draft = knowledgeAssistantCharter({
    presetId: 'default', personaPage: { spaceId, pageId: persona.page.id },
    pages: [visible, secret].map(item => ({ kind: 'space-page', id: item.page.id })),
  })
  const resident = await ctx.residents.provision({
    name: 'Codename Alpha',
    charter: {
      ...draft,
      scopes: [...draft.scopes, { scope: { kind: 'project-object', id: 'project-secret' }, access: 'read' }],
    },
  }, approval)
  const identities = new Map<PeerScope, VerifiedSpaceMember>()
  const alicePeer = peer(ctx, 'alice')
  const bobPeer = peer(ctx, 'bob')
  const identity = (principalId: string, id = spaceId): VerifiedSpaceMember => ({
    kind: 'space-member', spaceId: brandString<VerifiedSpaceMember['spaceId']>(id),
    principalId: brandString<VerifiedSpaceMember['principalId']>(principalId),
  })
  identities.set(alicePeer, identity(alice.principalId))
  identities.set(bobPeer, identity(bob.principalId))
  let current: RemoteInvocation | undefined
  ctx.root.accessor('invocation', { get: () => current })
  ctx.provide('verifiedSpaceMember', (item: PeerScope) => identities.get(item))
  const searchSessions = vi.fn(async () => ({ items: [] as SessionSearchHit[] }))
  const recall = vi.fn(async () => [] as MemoryItem[])
  ctx.provide('sessionQuery', { searchSessions } as never)
  ctx.provide('memory', { recall } as never)
  await ctx.plugin(SessionStore)
  const fiber = ctx.plugin(KnowledgeController, Config(config))
  await fiber.await()
  const controller = ctx.get('knowledgePage')
  if (!(controller instanceof KnowledgeController)) throw new Error('knowledge controller missing')
  const use = (item: PeerScope): void => { current = invocationFor(item) }
  const signal = (): AbortSignal => new AbortController().signal
  const ask = (request: unknown = { question: 'knowledge' }, item = alicePeer) => {
    use(item)
    return controller.ask(request as KnowledgeAskRequest, signal())
  }
  const shareSecret = async (pinRevisionId: string | null = null) => {
    const request = {
      pageId: secret.page.id, granteePrincipalId: alice.principalId, actions: ['read' as const],
      expiresAt: null, actorId: 'owner', previewId: null, pinRevisionId,
    }
    const previewId = await space.share(request)
    if (previewId !== null) await space.share({ ...request, previewId })
  }
  return {
    ctx, space, spaceId, alice, bob, alicePeer, bobPeer, identities, identity, resident, visible, secret, outsider,
    controller, fiber, searchSessions, recall, use, signal, ask, shareSecret,
  }
}

describe('knowledge questions', () => {
  it('rejects invalid limits and exposes the defaults', () => {
    expect(Config({})).toEqual({
      maxQuestionChars: 4000, maxPageHits: 5, maxSessionHits: 5, maxFactHits: 5, excerptChars: 2000,
    })
    for (const field of ['maxQuestionChars', 'maxPageHits', 'maxSessionHits', 'maxFactHits', 'excerptChars']) {
      for (const value of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
        expect(() => Config({ [field]: value })).toThrow()
      }
    }
  })

  it('cites only the asker’s readable charter pages and records that context', async () => {
    const f = await fixture({ excerptChars: 9 })
    const append = vi.spyOn(sessionApi, 'appendPluginRecord')
    const answer = await f.ask({ question: ' knowledge ' })
    expect(answer.question).toBe('knowledge')
    expect(answer.citations).toEqual([{
      kind: 'page', pageId: f.visible.page.id, revisionId: f.visible.revision.id, excerpt: 'knowledge',
    }])
    expect(answer.answer).toBe('knowledge')
    expect(JSON.stringify(answer)).not.toContain('secret evidence')
    expect(JSON.stringify(answer)).not.toContain('Outside charter')
    expect(JSON.stringify(answer)).not.toContain('project-secret')
    expect(append).toHaveBeenCalledWith(expect.anything(), 'plugin:client-ui-knowledge/context', expect.objectContaining({
      principalId: f.alice.principalId, spaceId: f.spaceId, question: 'knowledge',
      citations: answer.citations,
    }))
    expect(f.searchSessions).not.toHaveBeenCalled()
    expect(f.recall).not.toHaveBeenCalled()
    expect((await f.ask({ question: 'absent' })).citations).toEqual([])
  })

  it('keeps a pinned revision when a newer head is unreadable', async () => {
    const f = await fixture()
    await f.shareSecret(f.secret.revision.id)
    const newer = await f.space.appendRevision(f.secret.page.id, f.secret.revision.id, { text: 'knowledge newer secret' })
    const answer = await f.ask()
    expect(answer.citations).toContainEqual({
      kind: 'page', pageId: f.secret.page.id, revisionId: f.secret.revision.id, excerpt: 'knowledge secret evidence',
    })
    expect(JSON.stringify(answer)).not.toContain(newer.id)
    expect(JSON.stringify(answer)).not.toContain('newer secret')
    const bob = await f.ask({ question: 'knowledge' }, f.bobPeer)
    expect(bob.citations.map(item => item.kind === 'page' ? item.pageId : '')).not.toContain(f.secret.page.id)
    expect(JSON.stringify(bob)).not.toContain('secret evidence')
  })

  it('drops pages outside the charter, ordinary navigation, space, or readable text', async () => {
    const f = await fixture()
    vi.spyOn(f.space, 'ordinaryNavigationPageIds').mockReturnValue([])
    expect((await f.ask()).citations).toEqual([])
    vi.restoreAllMocks()
    const getPage = f.space.getPage.bind(f.space)
    vi.spyOn(f.space, 'search').mockReturnValue([
      { pageId: 'missing', title: 'TITLE SECRET', inTitle: true },
      { pageId: f.visible.page.id, title: 'Visible', inTitle: false },
    ])
    vi.spyOn(f.space, 'getPage').mockImplementation(pageId => pageId === 'missing' ? undefined : getPage(pageId))
    const mixed = await f.ask()
    expect(JSON.stringify(mixed)).not.toContain('TITLE SECRET')
    vi.restoreAllMocks()
    const page = f.space.getPage(f.visible.page.id)
    vi.spyOn(f.space, 'search').mockReturnValue([{ pageId: f.visible.page.id, title: 'TITLE SECRET', inTitle: false }])
    vi.spyOn(f.space, 'getPage').mockReturnValue(page === undefined ? undefined : { ...page, spaceId: 'other-space' })
    expect(JSON.stringify(await f.ask())).not.toContain('public evidence')
  })

  it('omits a revision the caller cannot read and does not publish its backend message', async () => {
    const f = await fixture()
    vi.spyOn(f.space, 'resolveReadableRevision').mockReturnValue(undefined)
    expect((await f.ask()).citations).toEqual([])
    vi.restoreAllMocks()
    const resolve = f.space.resolveReadableRevision.bind(f.space)
    vi.spyOn(f.space, 'resolveReadableRevision').mockImplementation((page, actor, revision) =>
      revision === undefined ? resolve(page, actor) : undefined)
    expect((await f.ask()).citations).toEqual([])
    vi.restoreAllMocks()
    vi.spyOn(f.space, 'resolveReadableRevision').mockImplementation((...args) => {
      const revision = resolve(...args)
      return revision === undefined ? undefined : { ...revision, text: null }
    })
    expect((await f.ask({ question: 'Visible' })).citations).toEqual([])
    vi.restoreAllMocks()
    vi.spyOn(f.space, 'resolveReadableRevision').mockImplementation((page, actor, revision) => {
      const found = resolve(page, actor, revision)
      if (found === undefined) return undefined
      if (revision === undefined) return found
      return { ...found, text: null }
    })
    expect((await f.ask()).citations).toEqual([])
    vi.restoreAllMocks()
    vi.spyOn(f.space, 'resolveReadableRevision').mockImplementation((page, actor, revision) => {
      const found = resolve(page, actor, revision)
      if (found === undefined || revision !== undefined) return found
      return { ...found, text: '' }
    })
    expect((await f.ask()).citations).toEqual([])
    vi.restoreAllMocks()
    vi.spyOn(f.space, 'resolveReadableRevision').mockImplementation((page, actor, revision) => {
      const found = resolve(page, actor, revision)
      if (found === undefined || revision === undefined) return found
      return { ...found, text: '' }
    })
    expect((await f.ask()).citations).toEqual([])
    vi.restoreAllMocks()
    const assert = f.space.assertPageAction.bind(f.space)
    vi.spyOn(f.space, 'assertPageAction').mockImplementation((pageId, actor, action, revision) => {
      if (pageId === f.visible.page.id) throw new SpaceStateError('page/forbidden', 'grant secret')
      assert(pageId, actor, action, revision)
    })
    const skipped = await f.ask()
    expect(skipped.citations).toEqual([])
    expect(JSON.stringify(skipped)).not.toContain('grant secret')
    vi.restoreAllMocks()
    vi.spyOn(f.space, 'assertPageAction').mockImplementation(() => { throw new Error('backend secret snippet') })
    await expect(f.ask()).rejects.toMatchObject({ code: 'knowledge/unavailable' })
    await expect(f.ask()).rejects.not.toThrow(/backend secret snippet/)
  })

  it('fails the question when search fails and keeps the message off the result', async () => {
    const f = await fixture()
    vi.spyOn(f.space, 'search').mockImplementation(() => { throw new Error('page secret title') })
    await expect(f.ask()).rejects.toMatchObject({ code: 'knowledge/unavailable', message: 'Knowledge answers are unavailable.' })
    expect(f.searchSessions).not.toHaveBeenCalled()
    vi.spyOn(f.space, 'search').mockImplementation(() => { throw new SpaceStateError('page/not-found', 'space secret') })
    await expect(f.ask()).rejects.toMatchObject({ code: 'knowledge/unavailable' })
    vi.spyOn(f.space, 'search').mockImplementation(() => {
      throw new RemoteError('knowledge/bad-question', 'The question is not valid.', {})
    })
    await expect(f.ask()).rejects.toMatchObject({ code: 'knowledge/bad-question' })
  })

  it('limits page citations after the access checks', async () => {
    const f = await fixture({ maxPageHits: 1 })
    await f.shareSecret()
    expect((await f.ask()).citations).toHaveLength(1)
  })

  it('searches only bound Sessions in the asker’s Space and drops every other hit', async () => {
    const f = await fixture({ maxSessionHits: 1, excerptChars: 12 })
    vi.spyOn(f.space, 'sessionBindings').mockReturnValue([
      binding('owned', f.spaceId), binding('elsewhere', 'other-space'),
    ])
    f.searchSessions.mockResolvedValue({ items: [
      hit({ bestMatch: { snippet: 'HEADER SECRET', seq: 1 } }),
      hit({ header: { id: 'owned' } }),
      hit({ header: { id: 'owned' }, bestMatch: { snippet: '   ', seq: 1 } }),
      hit({ header: { id: 'owned' }, bestMatch: { snippet: 'SEQ SECRET', seq: -1 } }),
      hit({ header: { id: 'owned' }, bestMatch: { snippet: 'SEQ SECRET', seq: 1.5 } }),
      hit({ header: { id: 'owned' }, bestMatch: { snippet: 'TYPE SECRET', seq: 'no' } }),
      hit({ header: { id: 'elsewhere' }, bestMatch: { snippet: 'DENIED SECRET', seq: 2 } }),
      hit({ header: { id: 'managed-secret' }, bestMatch: { snippet: 'MANAGED SECRET', seq: 2 } }),
      hit({ header: { id: 'owned' }, bestMatch: { snippet: 'owned session snippet extra', seq: 4 } }),
      hit({ header: { id: 'owned' }, bestMatch: { snippet: 'second owned snippet', seq: 5 } }),
    ] })
    const answer = await f.ask()
    expect(f.searchSessions).toHaveBeenCalledWith(expect.objectContaining({
      query: 'knowledge', limit: 1,
      sessionFilters: [{ kind: 'id', values: [sessionApi.SessionId('owned')] }],
    }), expect.anything())
    expect(answer.citations).toContainEqual({ kind: 'session', sessionId: 'owned', seq: 4, excerpt: 'owned sessio' })
    expect(answer.citations.filter(item => item.kind === 'session')).toHaveLength(1)
    expect(JSON.stringify(answer)).not.toContain('SECRET')
    expect(JSON.stringify(answer)).not.toContain('second owned')
  })

  it('recalls facts only for an authorized source Session', async () => {
    const f = await fixture({ maxFactHits: 1 })
    vi.spyOn(f.space, 'sessionBindings').mockReturnValue([binding('owned', f.spaceId)])
    f.recall.mockResolvedValue([
      fact({ id: '', statement: 'BLANK ID', source: { session: 'owned', seq: 1 } }),
      fact({ id: 'blank', statement: '   ', source: { session: 'owned', seq: 1 } }),
      fact({ id: 'denied', statement: 'FACT SECRET', source: { session: 'denied', seq: 1 } }),
      fact({ id: 'missing', statement: 'SOURCE SECRET' }),
      fact({ id: 'typed', statement: 'TYPE SECRET', source: { session: 3, seq: 1 } }),
      fact({ id: 'ok', statement: 'owned fact statement', source: { session: 'owned', seq: 3 } }),
      fact({ id: 'extra', statement: 'second fact statement', source: { session: 'owned', seq: 4 } }),
    ])
    const answer = await f.ask()
    expect(f.recall).toHaveBeenCalledWith({ resident: f.resident.id, text: 'knowledge', limit: 1 })
    expect(answer.citations).toContainEqual({ kind: 'fact', factId: 'ok', excerpt: 'owned fact statement' })
    expect(answer.citations.filter(item => item.kind === 'fact')).toHaveLength(1)
    expect(JSON.stringify(answer)).not.toContain('SECRET')
    expect(JSON.stringify(answer)).not.toContain('second fact')
    expect(JSON.stringify(answer)).not.toContain('sourceSessionId')
  })

  it('does not search or recall when the asker has no Session binding', async () => {
    const f = await fixture()
    f.searchSessions.mockResolvedValue({ items: [hit({ header: { id: 'owned' }, bestMatch: { snippet: 'SESSION SECRET', seq: 1 } })] })
    f.recall.mockResolvedValue([fact({ id: 'secret', statement: 'FACT SECRET', source: { session: 'owned', seq: 1 } })])
    const answer = await f.ask()
    expect(f.searchSessions).not.toHaveBeenCalled()
    expect(f.recall).not.toHaveBeenCalled()
    expect(JSON.stringify(answer)).not.toContain('SECRET')
  })

  it('fails closed when session or fact retrieval throws', async () => {
    const f = await fixture()
    vi.spyOn(f.space, 'sessionBindings').mockReturnValue([binding('owned', f.spaceId)])
    f.searchSessions.mockRejectedValue(new Error('query secret'))
    await expect(f.ask()).rejects.toMatchObject({ code: 'knowledge/unavailable' })
    expect(f.recall).not.toHaveBeenCalled()
    f.searchSessions.mockResolvedValue({ items: [] })
    f.recall.mockRejectedValue(new Error('recall secret'))
    await expect(f.ask()).rejects.toMatchObject({ message: 'Knowledge answers are unavailable.' })
  })

  it('stops when the call aborts and does not store a thread', async () => {
    const f = await fixture()
    const aborted = new AbortController()
    aborted.abort()
    f.use(f.alicePeer)
    await expect(f.controller.ask({ question: 'knowledge' }, aborted.signal)).rejects.toMatchObject({ name: 'AbortError' })
    vi.spyOn(f.space, 'sessionBindings').mockReturnValue([binding('owned', f.spaceId)])
    const during = new AbortController()
    f.searchSessions.mockImplementation(async () => {
      during.abort()
      return { items: [] }
    })
    f.use(f.alicePeer)
    await expect(f.controller.ask({ question: 'knowledge' }, during.signal)).rejects.toMatchObject({ name: 'AbortError' })
    const recalled = new AbortController()
    f.searchSessions.mockResolvedValue({ items: [] })
    f.recall.mockImplementation(async () => {
      recalled.abort()
      return []
    })
    f.use(f.alicePeer)
    await expect(f.controller.ask({ question: 'knowledge' }, recalled.signal)).rejects.toMatchObject({ name: 'AbortError' })
    await expect(f.controller.saveAsPage({ threadId: 'missing-thread' }, f.signal())).rejects.toMatchObject({ code: 'knowledge/not-found' })
  })

  it('requires one safe assistant in the asker’s Space', async () => {
    const f = await fixture()
    const list = vi.spyOn(f.ctx.residents, 'list')
    for (const change of [
      { state: 'dormant' as const },
      { charter: { ...f.resident.charter, personaPage: { spaceId: 'foreign', pageId: 'p' } } },
      { charter: { ...f.resident.charter, role: { title: 'writer' } } },
      { charter: { ...f.resident.charter, scopes: [{ scope: { kind: 'space-page' as const, id: 'p' }, access: 'write' as const }] } },
      { charter: { ...f.resident.charter, autonomy: { ...f.resident.charter.autonomy, read: 2 as const } } },
    ]) {
      list.mockReturnValue([{ ...f.resident, ...change }])
      await expect(f.ask()).rejects.toMatchObject({ code: 'knowledge/unavailable', message: 'Knowledge answers are unavailable.' })
    }
    list.mockReturnValue([])
    await expect(f.ask()).rejects.toMatchObject({ code: 'knowledge/unavailable' })
    list.mockReturnValue([f.resident, { ...f.resident, id: f.resident.id }])
    await expect(f.ask()).rejects.toMatchObject({ code: 'knowledge/unavailable' })
    expect(f.searchSessions).not.toHaveBeenCalled()
  })

  it.each([
    null, [], {}, { question: 3 }, { question: '' }, { question: '  ' }, { question: 'x\0y' },
    { question: 'x'.repeat(4001) }, { question: 'knowledge', principalId: 'owner' },
    { question: 'knowledge', threadId: 'stolen' }, Object.create(null),
  ])('rejects malformed question %j', async (request) => {
    const f = await fixture()
    await expect(f.ask(request)).rejects.toMatchObject({ code: 'knowledge/bad-question' })
    expect(f.searchSessions).not.toHaveBeenCalled()
  })

  it('denies an unbound, ended, removed, or rechecked member', async () => {
    const f = await fixture()
    await expect(f.controller.ask({ question: 'knowledge' }, f.signal())).rejects.toMatchObject({ code: 'knowledge/unauthenticated' })
    await expect(f.ask({ question: 'knowledge' }, peer(f.ctx, 'unknown'))).rejects.toMatchObject({ code: 'knowledge/unauthenticated' })
    f.identities.delete(f.alicePeer)
    await expect(f.ask()).rejects.toMatchObject({ code: 'knowledge/unauthenticated' })
    f.identities.set(f.alicePeer, f.identity(f.alice.principalId))
    await f.bobPeer.dispose()
    await expect(f.ask({ question: 'knowledge' }, f.bobPeer)).rejects.toMatchObject({ code: 'knowledge/unauthenticated' })
    vi.spyOn(f.space, 'listMembers').mockImplementation(() => { throw new SpaceStateError('space/not-member', 'secret space name') })
    await expect(f.ask()).rejects.toMatchObject({ code: 'knowledge/unauthenticated' })
    vi.spyOn(f.space, 'listMembers').mockImplementation(() => { throw new Error('member secret') })
    await expect(f.ask()).rejects.toMatchObject({ message: 'Sign in as a Space member.' })
    const aborted = new Error('aborted')
    aborted.name = 'AbortError'
    vi.spyOn(f.space, 'listMembers').mockImplementation(() => { throw aborted })
    await expect(f.ask()).rejects.toMatchObject({ name: 'AbortError' })
    vi.spyOn(f.space, 'listMembers').mockReturnValue([])
    await expect(f.ask()).rejects.toMatchObject({ code: 'knowledge/unauthenticated' })
    await f.alicePeer.dispose()
    await expect(f.ask()).rejects.toMatchObject({ code: 'knowledge/unauthenticated' })
  })

  it('rechecks authentication after retrieval and does not log a revoked asker', async () => {
    const f = await fixture()
    const append = vi.spyOn(sessionApi, 'appendPluginRecord')
    const search = f.space.search.bind(f.space)
    vi.spyOn(f.space, 'search').mockImplementation((...args) => {
      f.identities.delete(f.alicePeer)
      return search(...args)
    })
    await expect(f.ask()).rejects.toMatchObject({ code: 'knowledge/unauthenticated' })
    expect(append).not.toHaveBeenCalled()
  })

  it('does not keep a thread when the log write fails', async () => {
    const f = await fixture()
    const append = vi.spyOn(sessionApi, 'appendPluginRecord')
    append.mockImplementation(() => { throw new Error('log secret') })
    await expect(f.ask()).rejects.toMatchObject({ code: 'knowledge/unavailable', message: 'Knowledge answers are unavailable.' })
    const aborted = new Error('aborted')
    aborted.name = 'AbortError'
    append.mockImplementation(() => { throw aborted })
    await expect(f.ask()).rejects.toMatchObject({ name: 'AbortError' })
    append.mockImplementation(() => { throw new RemoteError('knowledge/unavailable', 'Knowledge answers are unavailable.', {}) })
    await expect(f.ask()).rejects.toMatchObject({ code: 'knowledge/unavailable' })
    await expect(f.controller.saveAsPage({ threadId: 'any' }, f.signal())).rejects.toMatchObject({ code: 'knowledge/not-found' })
  })

  it('saves a page and a task from citations that still pass', async () => {
    const f = await fixture()
    vi.spyOn(f.space, 'sessionBindings').mockReturnValue([binding('owned', f.spaceId)])
    f.searchSessions.mockResolvedValue({ items: [hit({ header: { id: 'owned' }, bestMatch: { snippet: 'owned session snippet', seq: 4 } })] })
    f.recall.mockResolvedValue([fact({ id: 'ok', statement: 'owned fact statement', source: { session: 'owned', seq: 3 } })])
    const answer = await f.ask({ question: `${'q'.repeat(90)} knowledge` })
    f.use(f.alicePeer)
    const saved = await f.controller.saveAsPage({ threadId: answer.threadId }, f.signal())
    const page = f.space.getPage(saved.pageId)
    const revision = f.space.resolveReadableRevision(saved.pageId, 'owner')
    expect(page?.kind).toBe('content')
    expect(page?.createdBy).toBe(f.alice.principalId)
    expect(page?.title).toHaveLength(80)
    expect(revision?.text).toContain('owned session snippet')
    expect(revision?.text).toContain('owned fact statement')
    f.use(f.alicePeer)
    const task = await f.controller.makeTask({ threadId: answer.threadId }, f.signal())
    expect(f.space.getPage(task.pageId)?.kind).toBe('task')
    expect(f.space.getPage(task.pageId)?.status).toBe('draft')
  })

  it('rewrites the page from the current revision and omits citations that no longer pass', async () => {
    const f = await fixture()
    vi.spyOn(f.space, 'sessionBindings').mockReturnValue([binding('owned', f.spaceId)])
    f.searchSessions.mockResolvedValue({ items: [hit({ header: { id: 'owned' }, bestMatch: { snippet: 'owned session snippet', seq: 4 } })] })
    f.recall.mockResolvedValue([fact({ id: 'ok', statement: 'owned fact statement', source: { session: 'owned', seq: 3 } })])
    const answer = await f.ask()
    const resolve = f.space.resolveReadableRevision.bind(f.space)
    vi.spyOn(f.space, 'resolveReadableRevision').mockImplementation((...args) => {
      const revision = resolve(...args)
      if (revision?.pageId === f.visible.page.id) return { ...revision, text: 'fresh page excerpt' }
      return revision
    })
    vi.spyOn(f.space, 'sessionBindings').mockReturnValue([])
    f.use(f.alicePeer)
    const saved = await f.controller.saveAsPage({ threadId: answer.threadId }, f.signal())
    const text = f.space.resolveReadableRevision(saved.pageId, 'owner')?.text ?? ''
    expect(text).toContain('fresh page excerpt')
    expect(text).not.toContain('knowledge public evidence')
    expect(text).not.toContain('owned session snippet')
    expect(text).not.toContain('owned fact statement')
  })

  it('drops sources revoked while retrieval is pending before logging or returning', async () => {
    const f = await fixture()
    const append = vi.spyOn(sessionApi, 'appendPluginRecord')
    let revoked = false
    vi.spyOn(f.space, 'sessionBindings').mockImplementation(() => revoked ? [] : [binding('owned', f.spaceId)])
    const resolve = f.space.resolveReadableRevision.bind(f.space)
    vi.spyOn(f.space, 'resolveReadableRevision').mockImplementation((...args) => revoked ? undefined : resolve(...args))
    f.searchSessions.mockResolvedValue({ items: [hit({ header: { id: 'owned' }, bestMatch: { snippet: 'owned session snippet', seq: 4 } })] })
    f.recall.mockImplementation(async () => {
      revoked = true
      return [fact({ id: 'ok', statement: 'owned fact statement', source: { session: 'owned', seq: 3 } })]
    })
    const answer = await f.ask()
    expect(answer.citations).toEqual([])
    expect(JSON.stringify(append.mock.calls)).not.toMatch(/public evidence|owned session snippet|owned fact statement/)
  })

  it('rejects a write when source access is revoked while page creation is pending', async () => {
    const f = await fixture()
    let revoked = false
    vi.spyOn(f.space, 'sessionBindings').mockImplementation(() => revoked ? [] : [binding('owned', f.spaceId)])
    f.searchSessions.mockResolvedValue({ items: [hit({ header: { id: 'owned' }, bestMatch: { snippet: 'owned session snippet', seq: 4 } })] })
    const answer = await f.ask()
    expect(answer.citations.length).toBeGreaterThan(0)
    const create = f.space.createPage.bind(f.space)
    const pages = vi.spyOn(f.space, 'createPage').mockImplementation((input, authorize) => {
      revoked = true
      return create(input, authorize)
    })
    f.use(f.alicePeer)
    await expect(f.controller.saveAsPage({ threadId: answer.threadId }, f.signal())).rejects.toMatchObject({ code: 'knowledge/unavailable' })
    f.use(f.alicePeer)
    const task = await f.controller.makeTask({ threadId: answer.threadId }, f.signal())
    expect(pages).toHaveBeenCalledTimes(2)
    expect(f.space.resolveReadableRevision(task.pageId, 'owner')?.text ?? '').not.toContain('owned session snippet')
  })

  it('keeps a saved page or task derived from private sources readable only by the asker', async () => {
    const f = await fixture()
    vi.spyOn(f.space, 'sessionBindings').mockReturnValue([binding('owned', f.spaceId)])
    f.searchSessions.mockResolvedValue({ items: [hit({ header: { id: 'owned' }, bestMatch: { snippet: 'private session snippet', seq: 4 } })] })
    const answer = await f.ask()
    f.use(f.alicePeer)
    const saved = await f.controller.saveAsPage({ threadId: answer.threadId }, f.signal())
    f.use(f.alicePeer)
    const task = await f.controller.makeTask({ threadId: answer.threadId }, f.signal())
    for (const { pageId } of [saved, task]) {
      expect(f.space.resolveReadableRevision(pageId, f.alice.principalId)?.text).toContain('private session snippet')
      expect(f.space.resolveReadableRevision(pageId, f.bob.principalId)).toBeUndefined()
      expect(() => { f.space.assertPageAction(pageId, f.bob.principalId, 'read') }).toThrow()
    }
  })

  it('removes the new page when it cannot be restricted, and reports both failures when removal fails too', async () => {
    const f = await fixture()
    const failure = new Error('audience secret')
    vi.spyOn(f.space, 'setAudience').mockRejectedValue(failure)
    const remove = vi.spyOn(f.space, 'deletePage')
    const answer = await f.ask()
    f.use(f.alicePeer)
    await expect(f.controller.saveAsPage({ threadId: answer.threadId }, f.signal())).rejects.toMatchObject({
      code: 'knowledge/unavailable', message: 'Knowledge answers are unavailable.',
    })
    expect(remove).toHaveBeenCalledTimes(1)
    remove.mockRejectedValue(new Error('delete secret'))
    f.use(f.alicePeer)
    await expect(f.controller.makeTask({ threadId: answer.threadId }, f.signal())).rejects.toMatchObject({ code: 'knowledge/unavailable' })
  })

  it('hides missing threads and another member’s thread', async () => {
    const f = await fixture()
    const answer = await f.ask()
    f.use(f.alicePeer)
    await expect(f.controller.saveAsPage({ threadId: 'missing-thread-id' }, f.signal())).rejects.toMatchObject({
      code: 'knowledge/not-found', message: 'The question thread is unavailable.',
    })
    f.use(f.bobPeer)
    await expect(f.controller.makeTask({ threadId: answer.threadId }, f.signal())).rejects.toMatchObject({ code: 'knowledge/not-found' })
    const other = await f.space.createSpace('Other')
    f.identities.set(f.alicePeer, f.identity(f.alice.principalId, other.id))
    const members = f.space.listMembers(f.spaceId)
    vi.spyOn(f.space, 'listMembers').mockReturnValue(members)
    f.use(f.alicePeer)
    await expect(f.controller.saveAsPage({ threadId: answer.threadId }, f.signal())).rejects.toMatchObject({ code: 'knowledge/not-found' })
  })

  it.each([
    null, [], {}, { threadId: '' }, { threadId: ' padded' }, { threadId: 'x\0y' },
    { threadId: 'x'.repeat(129) }, { threadId: 3 }, { threadId: 'thread', actor: 'owner' },
  ])('rejects malformed save request %j', async (request) => {
    const f = await fixture()
    f.use(f.alicePeer)
    await expect(f.controller.saveAsPage(request as KnowledgeThreadRequest, f.signal())).rejects.toMatchObject({ code: 'knowledge/bad-request' })
    await expect(f.controller.makeTask(request as KnowledgeThreadRequest, f.signal())).rejects.toMatchObject({ code: 'knowledge/bad-request' })
  })

  it('maps page creation failures and rechecks membership inside the write', async () => {
    const f = await fixture()
    const answer = await f.ask()
    const real = f.space.createPage.bind(f.space)
    vi.spyOn(f.space, 'createPage').mockRejectedValue(new SpaceStateError('page/forbidden', 'destination secret'))
    f.use(f.alicePeer)
    await expect(f.controller.saveAsPage({ threadId: answer.threadId }, f.signal())).rejects.toMatchObject({
      code: 'knowledge/forbidden', message: 'The page cannot be created.',
    })
    vi.spyOn(f.space, 'createPage').mockRejectedValue(new SpaceStateError('page/not-found', 'missing secret'))
    f.use(f.alicePeer)
    await expect(f.controller.makeTask({ threadId: answer.threadId }, f.signal())).rejects.toMatchObject({ code: 'knowledge/unavailable' })
    vi.spyOn(f.space, 'createPage').mockRejectedValue(new Error('create secret'))
    f.use(f.alicePeer)
    await expect(f.controller.saveAsPage({ threadId: answer.threadId }, f.signal())).rejects.toMatchObject({ message: 'Knowledge answers are unavailable.' })
    vi.spyOn(f.space, 'createPage').mockRejectedValue(new RemoteError('knowledge/forbidden', 'The page cannot be created.', {}))
    f.use(f.alicePeer)
    await expect(f.controller.saveAsPage({ threadId: answer.threadId }, f.signal())).rejects.toMatchObject({ code: 'knowledge/forbidden' })
    const aborted = new Error('aborted')
    aborted.name = 'AbortError'
    vi.spyOn(f.space, 'createPage').mockRejectedValue(aborted)
    f.use(f.alicePeer)
    await expect(f.controller.saveAsPage({ threadId: answer.threadId }, f.signal())).rejects.toMatchObject({ name: 'AbortError' })
    const bindingAbort = new Error('aborted')
    bindingAbort.name = 'AbortError'
    vi.spyOn(f.space, 'sessionBindings').mockImplementation(() => { throw bindingAbort })
    f.use(f.alicePeer)
    await expect(f.controller.saveAsPage({ threadId: answer.threadId }, f.signal())).rejects.toMatchObject({ name: 'AbortError' })
    vi.spyOn(f.space, 'sessionBindings').mockImplementation(() => {
      throw new RemoteError('knowledge/unavailable', 'Knowledge answers are unavailable.', {})
    })
    f.use(f.alicePeer)
    await expect(f.controller.saveAsPage({ threadId: answer.threadId }, f.signal())).rejects.toMatchObject({ code: 'knowledge/unavailable' })
    vi.spyOn(f.space, 'sessionBindings').mockImplementation(() => { throw new Error('binding secret') })
    f.use(f.alicePeer)
    await expect(f.controller.saveAsPage({ threadId: answer.threadId }, f.signal())).rejects.toMatchObject({ code: 'knowledge/unavailable' })
    vi.spyOn(f.space, 'sessionBindings').mockReturnValue([])
    vi.spyOn(f.space, 'createPage').mockImplementation(async (input, authorize) => {
      f.identities.delete(f.alicePeer)
      return real(input, authorize)
    })
    f.use(f.alicePeer)
    await expect(f.controller.saveAsPage({ threadId: answer.threadId }, f.signal())).rejects.toMatchObject({ code: 'knowledge/unauthenticated' })
    const started = new AbortController()
    started.abort()
    f.use(f.alicePeer)
    await expect(f.controller.makeTask({ threadId: answer.threadId }, started.signal)).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('drops a saved citation when the pinned revision is no longer readable', async () => {
    const f = await fixture()
    const answer = await f.ask()
    const assert = f.space.assertPageAction.bind(f.space)
    const resolve = f.space.resolveReadableRevision.bind(f.space)
    vi.spyOn(f.space, 'assertPageAction').mockImplementation((pageId, actor, action, revision) => {
      if (pageId === f.visible.page.id) throw new SpaceStateError('page/forbidden', 'revoked secret')
      assert(pageId, actor, action, revision)
    })
    f.use(f.alicePeer)
    const dropped = await f.controller.saveAsPage({ threadId: answer.threadId }, f.signal())
    expect(f.space.resolveReadableRevision(dropped.pageId, 'owner')?.text ?? '').not.toContain('public evidence')
    vi.restoreAllMocks()
    for (const text of [undefined, null, ''] as const) {
      vi.spyOn(f.space, 'resolveReadableRevision').mockImplementation((page, actor, revision) => {
        const found = resolve(page, actor, revision)
        if (found === undefined || page !== f.visible.page.id) return found
        return text === undefined ? undefined : { ...found, text }
      })
      f.use(f.alicePeer)
      const saved = await f.controller.saveAsPage({ threadId: answer.threadId }, f.signal())
      expect(f.space.resolveReadableRevision(saved.pageId, 'owner')?.text ?? '').not.toContain('public evidence')
      vi.restoreAllMocks()
    }
    vi.spyOn(f.space, 'assertPageAction').mockImplementation(() => { throw new Error('pin secret') })
    f.use(f.alicePeer)
    await expect(f.controller.saveAsPage({ threadId: answer.threadId }, f.signal())).rejects.toMatchObject({
      code: 'knowledge/unavailable', message: 'Knowledge answers are unavailable.',
    })
  })

  it('mounts through the package plugin and removes the service on dispose', async () => {
    const f = await fixture()
    await f.fiber.dispose()
    expect(f.ctx.get('knowledgePage')).toBeUndefined()
    const scope = f.ctx.plugin(knowledgePlugin, knowledgePlugin.Config({}))
    await scope.await()
    expect(f.ctx.get('knowledgePage')).toBeInstanceOf(KnowledgeController)
    await scope.dispose()
    expect(f.ctx.get('knowledgePage')).toBeUndefined()
  })
})
