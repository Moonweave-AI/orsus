/** Asker-scoped retrieval, citation rechecks, and page or task writes. */
import type { KnowledgeAskRequest, KnowledgeThreadRequest } from '../src/types.ts'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { brandString } from '@moonweaveai/cantilune-brand'
import type { MemoryItem } from '@moonweaveai/cantilune-experimental-memory'
import type { ApprovalRef, CharterResolver } from '@moonweaveai/cantilune-experimental-resident'
import * as residentPlugin from '@moonweaveai/cantilune-experimental-resident'
import { knowledgeAssistantCharter } from '@moonweaveai/cantilune-experimental-resident'
import type { VerifiedSpaceMember } from '@moonweaveai/cantilune-experimental-space-peer-auth'
import { SessionId } from '@moonweaveai/cantilune-session'
import { SessionQueryError, type SessionSearchHit } from '@moonweaveai/cantilune-session-query'
import Space, { SpaceStateError } from '@moonweaveai/cantilune-space'
import type { SessionBinding } from '@moonweaveai/cantilune-space'
import { contentReferenceLink, contentReferences } from '@moonweaveai/cantilune-space/references'
import { RemoteError, type PeerScope, type RemoteInvocation } from '@moonweaveai/cantilune-typert-protocol'
import Storage from '@moonweaveai/cantilune-storage'
import { DomainFacility } from '@moonweaveai/cantilune-storage-domain'
import { JsonStorageBackend } from '@moonweaveai/cantilune-storage-json'
import { knowledgeDomain } from '../src/storage.ts'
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

function fact(value: {
  id?: string
  statement?: string
  untrustedMarker?: boolean
  source?: { session?: string | number; seq?: number }
}): MemoryItem {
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
  const hasCurrentFact = vi.fn(async () => true)
  ctx.provide('sessionQuery', { searchSessions } as never)
  ctx.provide('memory', { recall, hasCurrentFact } as never)
  const fiber = ctx.plugin(knowledgePlugin, Config(config))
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
    controller, fiber, searchSessions, recall, hasCurrentFact, use, signal, ask, shareSecret,
  }
}

describe('knowledge questions', () => {
  it('rejects invalid limits and exposes the defaults', () => {
    expect(Config({})).toEqual({
      maxQuestionChars: 4000, maxPageHits: 5, maxSessionHits: 5, maxFactHits: 5, maxThreads: 200, excerptChars: 2000,
    })
    for (const field of ['maxQuestionChars', 'maxPageHits', 'maxSessionHits', 'maxFactHits', 'maxThreads', 'excerptChars']) {
      for (const value of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
        expect(() => Config({ [field]: value })).toThrow()
      }
    }
  })

  it('cites only the asker’s readable charter pages and records that context', async () => {
    const f = await fixture({ excerptChars: 9 })
    const answer = await f.ask({ question: ' knowledge ' })
    expect(answer.question).toBe('knowledge')
    expect(answer.spaceId).toBe(f.spaceId)
    expect(answer.citations).toEqual([{
      kind: 'page', pageId: f.visible.page.id, revisionId: f.visible.revision.id, title: 'Visible', excerpt: 'knowledge',
    }])
    expect(answer.answer).toBe('knowledge')
    expect(JSON.stringify(answer)).not.toContain('secret evidence')
    expect(JSON.stringify(answer)).not.toContain('Outside charter')
    expect(JSON.stringify(answer)).not.toContain('project-secret')
    expect(f.searchSessions).not.toHaveBeenCalled()
    expect(f.recall).not.toHaveBeenCalled()
    expect((await f.ask({ question: 'absent' })).citations).toEqual([])
  })

  it('excludes an assistant that is not active or that Workforce refuses for outside work', async () => {
    const f = await fixture()
    const list = vi.spyOn(f.ctx.residents, 'list')
    let refused: string | undefined = 'Resident workforce state is probation.'
    const refusal = vi.fn(() => refused)
    f.ctx.provide('workforceAdmission', { refusal } as never)
    await expect(f.ask()).rejects.toMatchObject({ code: 'knowledge/unavailable' })
    expect(refusal).toHaveBeenCalledWith(f.resident.id, 'assignment')
    refused = undefined
    expect((await f.ask()).citations.map(citation => citation.kind)).toEqual(['page'])
    list.mockReturnValue([{ ...f.resident, state: 'dormant' }])
    await expect(f.ask()).rejects.toMatchObject({ code: 'knowledge/unavailable' })
  })

  it('cites authorized pages when the profile opts out of Session indexing', async () => {
    const f = await fixture()
    vi.spyOn(f.space, 'sessionBindings').mockReturnValue([binding('owned', f.spaceId)])
    f.searchSessions.mockRejectedValue(new SessionQueryError('index disabled', 'SESSION_QUERY_SEARCH_DISABLED'))
    const answer = await f.ask()
    expect(answer.sessionSearchDisabled).toBe(true)
    expect(answer.citations.map(citation => citation.kind)).toEqual(['page'])
    f.searchSessions.mockRejectedValue(new Error('unexpected index failure'))
    await expect(f.ask()).rejects.toMatchObject({
      code: 'knowledge/unavailable', details: { stage: 'session-search' },
    })
  })

  it('keeps a pinned revision when a newer head is unreadable', async () => {
    const f = await fixture()
    await f.shareSecret(f.secret.revision.id)
    const newer = await f.space.appendRevision(f.secret.page.id, f.secret.revision.id, { text: 'knowledge newer secret' })
    const answer = await f.ask()
    expect(answer.citations).toContainEqual({
      kind: 'page', pageId: f.secret.page.id, revisionId: f.secret.revision.id, title: 'Secret', excerpt: 'knowledge secret evidence',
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
      sessionFilters: [{ kind: 'id', values: [SessionId('owned')] }],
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
      fact({ id: 'untrusted', statement: 'UNTRUSTED SECRET', untrustedMarker: true, source: { session: 'owned', seq: 2 } }),
      fact({ id: 'ok', statement: 'owned fact statement', source: { session: 'owned', seq: 3 } }),
      fact({ id: 'extra', statement: 'second fact statement', source: { session: 'owned', seq: 4 } }),
    ])
    const answer = await f.ask()
    expect(f.recall).toHaveBeenCalledWith({ resident: f.resident.id, text: 'knowledge', limit: 1, minTrust: 'internal' })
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
    const search = f.space.search.bind(f.space)
    vi.spyOn(f.space, 'search').mockImplementation((...args) => {
      f.identities.delete(f.alicePeer)
      return search(...args)
    })
    await expect(f.ask()).rejects.toMatchObject({ code: 'knowledge/unauthenticated' })
  })

  it('persists only scoped evidence references and evicts older records', async () => {
    const f = await fixture({ maxThreads: 1 })
    const first = await f.ask()
    const second = await f.ask()
    await f.fiber.dispose()
    const domain = await f.ctx.storageDomain.open(knowledgeDomain)
    try {
      const threads = domain.table('threads')
      expect(threads.get(first.threadId)).toBeUndefined()
      expect(threads.get(second.threadId)).toMatchObject({
        principalId: f.alice.principalId, sources: [{ kind: 'page', pageId: f.visible.page.id }],
      })
      expect(JSON.stringify(threads.get(second.threadId))).not.toContain('public evidence')
      expect(threads.get(second.threadId)).not.toHaveProperty('question')
    } finally {
      await domain.close()
    }
  })

  it('withdraws citations if a binding, page grant or fact changes during retrieval', async () => {
    const f = await fixture()
    await f.shareSecret()
    const bindings = vi.spyOn(f.space, 'sessionBindings').mockReturnValue([binding('owned', f.spaceId)])
    f.searchSessions.mockResolvedValue({
      items: [hit({ header: { id: 'owned' }, bestMatch: { snippet: 'owned Session', seq: 4 } })],
    })
    f.recall.mockResolvedValue([fact({ id: 'retired', statement: 'retired fact', source: { session: 'owned', seq: 3 } })])
    f.hasCurrentFact.mockImplementation(async () => {
      bindings.mockReturnValue([])
      const existing = f.space.resolveReadableRevision.bind(f.space)
      vi.spyOn(f.space, 'resolveReadableRevision').mockImplementation((pageId, actor, rev) =>
        pageId === f.secret.page.id ? undefined : existing(pageId, actor, rev))
      return false
    })
    const answer = await f.ask()
    expect(answer.citations.map(item => item.kind)).toEqual(['page'])
    expect(answer.answer).toBe('knowledge public evidence')
  })

  it('accepts the same verified principal on the exact Peer when the local owner reader returns a fresh identity', async () => {
    const f = await fixture()
    const lookup = f.identities.get.bind(f.identities)
    vi.spyOn(f.identities, 'get').mockImplementation((peer) => {
      const identity = lookup(peer)
      return identity === undefined ? undefined : { ...identity }
    })
    expect((await f.ask()).citations.map(citation => citation.kind)).toEqual(['page'])
    const read = f.space.search.bind(f.space)
    f.identities.set(f.bobPeer, f.identity(f.alice.principalId))
    vi.spyOn(f.space, 'search').mockImplementationOnce((...args) => {
      f.use(f.bobPeer)
      return read(...args)
    })
    await expect(f.ask()).rejects.toMatchObject({ code: 'knowledge/unauthenticated' })
  })

  it('rejects an identity or charter replacement during a pending read', async () => {
    const f = await fixture()
    vi.spyOn(f.space, 'sessionBindings').mockReturnValue([binding('owned', f.spaceId)])
    f.searchSessions.mockImplementation(async () => {
      f.use(f.bobPeer)
      return { items: [] }
    })
    await expect(f.ask()).rejects.toMatchObject({ code: 'knowledge/unauthenticated' })
    f.searchSessions.mockImplementation(async () => {
      const charter = { ...f.resident.charter, revision: f.resident.charter.revision + 1 }
      vi.spyOn(f.ctx.residents, 'list').mockReturnValue([{ ...f.resident, charter }])
      return { items: [] }
    })
    await expect(f.ask()).rejects.toMatchObject({ code: 'knowledge/unavailable' })
  })

  it('releases the evidence domain if its startup transaction is refused', async () => {
    const f = await fixture()
    await f.fiber.dispose()
    const open = f.ctx.storageDomain.open.bind(f.ctx.storageDomain)
    const domain = await open(knowledgeDomain)
    const opening = vi.spyOn(f.ctx.storageDomain, 'open').mockImplementation(() => Promise.resolve(domain as never))
    vi.spyOn(domain, 'transaction').mockRejectedValueOnce(new Error('fixture transaction refused'))
    const fiber = f.ctx.plugin(knowledgePlugin, Config({}))
    await expect(fiber.await()).rejects.toThrow('fixture transaction refused')
    opening.mockRestore()
    const reopened = await open(knowledgeDomain)
    await reopened.close()
  })

  it('saves a private, retry-safe page and draft task containing only permitted page links', async () => {
    const f = await fixture()
    await f.shareSecret()
    vi.spyOn(f.space, 'sessionBindings').mockReturnValue([binding('owned', f.spaceId)])
    f.searchSessions.mockResolvedValue({
      items: [hit({ header: { id: 'owned' }, bestMatch: { snippet: 'SESSION SECRET', seq: 4 } })],
    })
    f.recall.mockResolvedValue([fact({ id: 'private-fact', statement: 'FACT SECRET', source: { session: 'owned', seq: 3 } })])
    const { threadId, citations } = await f.ask()
    expect(citations).toHaveLength(4)
    const page = await f.controller.saveAsPage({ threadId }, f.signal())
    const task = await f.controller.makeTask({ threadId, language: 'zh' }, f.signal())
    await expect(f.controller.saveAsPage({ threadId }, f.signal())).resolves.toEqual(page)
    await expect(f.controller.makeTask({ threadId }, f.signal())).resolves.toEqual(task)
    expect(page.pageId).not.toBe(task.pageId)
    expect(f.space.getPage(task.pageId)).toMatchObject({
      kind: 'task', status: 'draft', assigneeAgentId: null, title: '核对知识引用',
    })
    const projectId = f.space.taskRelations(task.pageId, f.alice.principalId).primaryProjectId
    expect(projectId).not.toBeNull()
    expect(f.space.getPage(projectId ?? '')).toMatchObject({ title: '收集箱', project: { purpose: 'inbox' } })
    for (const { pageId } of [page, task]) {
      const text = f.space.resolveReadableRevision(pageId, f.alice.principalId)?.text ?? ''
      expect(contentReferences(text)).toEqual([{
        type: 'page', spaceId: f.spaceId, pageId: f.visible.page.id, revisionId: f.visible.revision.id,
      }])
      expect(text).not.toContain('evidence')
      expect(text).not.toContain(f.secret.page.id)
      expect(text).not.toContain('private-fact')
      expect(text).not.toContain('owned')
      expect(f.space.resolveReadableRevision(pageId, f.bob.principalId)).toBeUndefined()
    }
  })

  it('recognizes a previously created unfiled draft on retry', async () => {
    const f = await fixture()
    const { threadId } = await f.ask()
    const link = contentReferenceLink({
      type: 'page', spaceId: f.spaceId, pageId: f.visible.page.id, revisionId: f.visible.revision.id,
    })
    const legacy = await f.space.createPage({
      spaceId: f.spaceId, actorId: f.alice.principalId, kind: 'task', bodyKind: 'prose',
      mediaType: 'text/markdown', title: 'Review knowledge references', text: `- [Source](${link})`,
      requestId: `knowledge:task:${threadId}`, audience: 'private', status: 'draft',
    })
    await expect(f.controller.makeTask({ threadId, language: 'zh' }, f.signal())).resolves.toEqual({ pageId: legacy.page.id })
    expect(f.space.taskRelations(legacy.page.id, f.alice.principalId).primaryProjectId).toBeNull()
    expect(f.space.resolveReadableRevision(legacy.page.id, f.bob.principalId)).toBeUndefined()
  })

  it('refuses unknown publication languages and skips Inbox creation', async () => {
    const f = await fixture()
    const { threadId } = await f.ask()
    const request: KnowledgeThreadRequest = { threadId }
    const invalidRequest = { ...request, language: 'ja' }
    await expect(f.controller.makeTask(invalidRequest as typeof request, f.signal())).rejects.toMatchObject({ code: 'knowledge/bad-request' })
    expect(f.space.listPages(f.spaceId).some(page => page.project?.purpose === 'inbox')).toBe(false)
  })

  it('rejects saving when all retained page links are private', async () => {
    const f = await fixture()
    await f.shareSecret()
    await f.space.setAudience(f.visible.page.id, 'private', 'owner')
    const { threadId } = await f.ask()
    await expect(f.controller.saveAsPage({ threadId }, f.signal())).rejects.toMatchObject({ code: 'knowledge/forbidden' })
    await expect(f.controller.makeTask({ threadId }, f.signal())).rejects.toMatchObject({ code: 'knowledge/forbidden' })
  })

  it('refuses publication when a retained link or member binding becomes private during preparation', async () => {
    const f = await fixture()
    const { threadId } = await f.ask()
    const create = f.space.createPage.bind(f.space)
    vi.spyOn(f.space, 'createPage').mockImplementationOnce(async (input, authorize) => {
      await f.space.setAudience(f.visible.page.id, 'private', 'owner')
      return create(input, authorize)
    })
    await expect(f.controller.saveAsPage({ threadId }, f.signal())).rejects.toMatchObject({ code: 'knowledge/forbidden' })
    await f.space.setAudience(f.visible.page.id, 'space', 'owner')
    const createDraft = f.space.createInboxDraft.bind(f.space)
    vi.spyOn(f.space, 'createInboxDraft').mockImplementationOnce(async (input, authorize) => {
      f.identities.delete(f.alicePeer)
      return createDraft(input, authorize)
    })
    await expect(f.controller.makeTask({ threadId }, f.signal())).rejects.toMatchObject({ code: 'knowledge/unauthenticated' })
    expect(f.space.snapshot(f.spaceId).pages.map(page => page.title)).not.toContain('Knowledge references')
  })

  it('refuses retained references when the assistant or source page is superseded', async () => {
    const f = await fixture()
    const { threadId } = await f.ask()
    const list = vi.spyOn(f.ctx.residents, 'list')
    list.mockReturnValueOnce([{ ...f.resident, id: brandString<typeof f.resident.id>('another-resident') }])
    const request = { threadId }
    await expect(f.controller.saveAsPage(request, f.signal())).rejects.toMatchObject({ code: 'knowledge/unavailable' })
    vi.spyOn(f.space, 'getPage').mockReturnValueOnce(undefined)
    await expect(f.controller.saveAsPage(request, f.signal())).rejects.toMatchObject({ code: 'knowledge/forbidden' })
    const create = f.space.createPage.bind(f.space)
    vi.spyOn(f.space, 'createPage').mockImplementationOnce((input, authorize) => {
      const charter = { ...f.resident.charter, revision: f.resident.charter.revision + 1 }
      list.mockReturnValue([{ ...f.resident, charter }])
      return create(input, authorize)
    })
    await expect(f.controller.saveAsPage(request, f.signal())).rejects.toMatchObject({ code: 'knowledge/unavailable' })
  })

  it('preserves cancellation and contains private Space or storage failures', async () => {
    const f = await fixture()
    const { threadId } = await f.ask()
    const request = { threadId }
    const write = vi.spyOn(f.space, 'createPage')
    write.mockRejectedValueOnce(new SpaceStateError('page/forbidden', 'source title'))
    await expect(f.controller.saveAsPage(request, f.signal())).rejects.toMatchObject({ message: 'The page cannot be created.' })
    write.mockRejectedValueOnce(new Error('private storage detail'))
    await expect(f.controller.saveAsPage(request, f.signal())).rejects.toMatchObject({ message: 'Knowledge answers are unavailable.' })
    const cancelled = new AbortController()
    write.mockImplementationOnce(async () => { cancelled.abort(); throw new Error('abandoned') })
    await expect(f.controller.saveAsPage(request, cancelled.signal)).rejects.toMatchObject({ name: 'AbortError' })
    const spaceCheck = vi.spyOn(f.space, 'assertPageAction')
    spaceCheck.mockImplementationOnce(() => { throw new Error('private authorization detail') })
    await expect(f.controller.saveAsPage(request, f.signal())).rejects.toMatchObject({ message: 'Knowledge answers are unavailable.' })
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
