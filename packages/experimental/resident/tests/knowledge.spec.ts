/** Keyless Host questions over the real resident and permission-aware Space registries. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Context } from '@moonweaveai/cordis'
import Space from '@moonweaveai/dsh-space'
import type { PeerScope } from '@moonweaveai/dsh-typert-protocol'
import type { VerifiedSpaceMember } from '@moonweaveai/dsh-experimental-space-peer-auth'
import { FactId } from '@moonweaveai/dsh-experimental-memory'
import { SessionId, SessionSeq } from '@moonweaveai/dsh-session'
import { brandString } from '@moonweaveai/dsh-brand'
import * as residentEntry from '@moonweaveai/dsh-experimental-resident'
import { knowledgeAssistantCharter } from '../src/templates/knowledge.ts'
import {
  createKnowledgeQuestionPlugin, KnowledgeConfig, KnowledgeQuestionError, KnowledgeQuestionProvider,
} from '../src/templates/knowledge-provider.ts'
import { approval, boot, makeRoot } from './harness.ts'

function peer(ctx: Context, id: string): PeerScope {
  const controller = new AbortController()
  return {
    id: brandString<PeerScope['id']>(id), ctx, principal: { kind: 'owner' },
    signal: controller.signal, interactions: 'none',
    async dispose() { controller.abort() },
  }
}

async function fixture() {
  const { ctx } = await boot(await makeRoot())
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
  const charter = knowledgeAssistantCharter({
    presetId: 'default', personaPage: { spaceId, pageId: persona.page.id },
    pages: [visible, secret].map(item => ({ kind: 'space-page', id: item.page.id })),
  })
  const resident = await ctx.residents.provision({ name: 'Knowledge assistant', charter }, approval)
  const identities = new WeakMap<PeerScope, VerifiedSpaceMember>()
  const alicePeer = peer(ctx, 'alice'), bobPeer = peer(ctx, 'bob')
  const identity = (principalId: string): VerifiedSpaceMember => ({
    kind: 'space-member', spaceId: brandString<VerifiedSpaceMember['spaceId']>(spaceId),
    principalId: brandString<VerifiedSpaceMember['principalId']>(principalId),
  })
  identities.set(alicePeer, identity(alice.principalId))
  identities.set(bobPeer, identity(bob.principalId))
  ctx.provide('verifiedSpaceMember', current => identities.get(current))
  const provider = new KnowledgeQuestionProvider(ctx, resident.id)
  const shareSecret = async (pinRevisionId: string | null = null) => {
    const request = {
      pageId: secret.page.id, granteePrincipalId: alice.principalId, actions: ['read' as const],
      expiresAt: null, actorId: 'owner', previewId: null, pinRevisionId,
    }
    const previewId = await space.share(request)
    if (previewId !== null) await space.share({ ...request, previewId })
  }
  return { ctx, space, alice, bob, alicePeer, bobPeer, identities, provider, resident, visible, secret, outsider, charter, shareSecret }
}

afterEach(() => { vi.restoreAllMocks() })

describe('knowledge assistant', () => {
  it('keeps the question provider on its module path', () => {
    expect(residentEntry).not.toHaveProperty('createKnowledgeQuestionPlugin')
    expect(residentEntry).not.toHaveProperty('KnowledgeQuestionProvider')
    expect(residentEntry).not.toHaveProperty('KnowledgeConfig')
    expect(residentEntry).not.toHaveProperty('KnowledgeQuestionError')
    expect(typeof createKnowledgeQuestionPlugin).toBe('function')
  })

  it('composes fresh read-only scopes and L0/L1 autonomy', () => {
    const input = { presetId: 'default', personaPage: { spaceId: 's', pageId: 'p' },
      pages: [{ kind: 'space-page' as const, id: 'readable' }] }
    const draft = knowledgeAssistantCharter(input)
    expect(draft.role.title).toBe('knowledge-assistant')
    expect(draft.scopes).toEqual([{ scope: input.pages[0], access: 'read' }])
    expect(Object.values(draft.autonomy).every(level => level === 0 || level === 1)).toBe(true)
    input.pages[0]!.id = 'changed'
    expect(draft.scopes[0]!.scope.id).toBe('readable')
  })

  it('cites only permitted exact revisions and excludes denied and out-of-charter pages', async () => {
    const f = await fixture()
    const answer = f.provider.ask(f.alicePeer, { question: 'knowledge' })
    expect(answer.citations).toEqual([{
      pageId: f.visible.page.id, revisionId: f.visible.revision.id, excerpt: 'knowledge public evidence',
    }])
    expect(answer.asker.principalId).toBe(f.alice.principalId)
    expect(JSON.stringify(answer)).not.toContain('secret evidence')
    expect(f.provider.ask(f.alicePeer, { question: 'absent' }).citations).toEqual([])
    expect({
      question: answer.question,
      citations: answer.citations.map(item => ({
        page: item.pageId === f.visible.page.id ? 'visible' : 'unexpected',
        revision: item.revisionId === f.visible.revision.id ? 'permitted-revision' : 'unexpected',
        excerpt: item.excerpt,
      })),
    }).toMatchInlineSnapshot(`
      {
        "citations": [
          {
            "excerpt": "knowledge public evidence",
            "page": "visible",
            "revision": "permitted-revision",
          },
        ],
        "question": "knowledge",
      }
    `)
  })

  it('isolates every asker and question without retaining another asker’s excerpts', async () => {
    const f = await fixture()
    await f.shareSecret()
    const alice = f.provider.ask(f.alicePeer, { question: 'knowledge' })
    const bob = f.provider.ask(f.bobPeer, { question: 'knowledge' })
    expect(alice.citations.map(item => item.pageId)).toContain(f.secret.page.id)
    expect(bob.citations.map(item => item.pageId)).not.toContain(f.secret.page.id)
    expect(alice.threadId).not.toBe(bob.threadId)
    expect(f.provider.ask(f.alicePeer, { question: 'knowledge' }).threadId).not.toBe(alice.threadId)
    expect(bob.asker.principalId).toBe(f.bob.principalId)
  })

  it('rechecks revision permission before publishing and on subsequent questions', async () => {
    const f = await fixture()
    const resolve = f.space.resolveReadableRevision.bind(f.space)
    const check = vi.spyOn(f.space, 'resolveReadableRevision').mockImplementation((page, actor, revision) =>
      revision === undefined ? resolve(page, actor) : undefined)
    expect(f.provider.ask(f.alicePeer, { question: 'knowledge' }).citations).toEqual([])
    expect(check).toHaveBeenCalledWith(f.visible.page.id, f.alice.principalId, f.visible.revision.id)
    check.mockRestore()
    await f.space.setAudience(f.visible.page.id, 'private', 'owner')
    expect(f.provider.ask(f.alicePeer, { question: 'knowledge' }).citations).toEqual([])
  })

  it('does not substitute an unreadable head for a pinned readable revision', async () => {
    const f = await fixture()
    await f.shareSecret(f.secret.revision.id)
    const newer = await f.space.appendRevision(f.secret.page.id, f.secret.revision.id, { text: 'knowledge newer secret' })
    const answer = f.provider.ask(f.alicePeer, { question: 'knowledge' })
    expect(answer.citations.find(item => item.pageId === f.secret.page.id)).toEqual({
      pageId: f.secret.page.id, revisionId: f.secret.revision.id, excerpt: 'knowledge secret evidence',
    })
    expect(JSON.stringify(answer)).not.toContain(newer.id)
  })

  it('denies unbound, ended, and revoked Peers without trusting owner transport identity', async () => {
    const f = await fixture()
    expect(() => f.provider.ask(peer(f.ctx, 'unknown'), { question: 'knowledge' }))
      .toThrow(expect.objectContaining({ code: 'knowledge/unauthenticated' }))
    f.identities.delete(f.alicePeer)
    expect(() => f.provider.ask(f.alicePeer, { question: 'knowledge' })).toThrow(KnowledgeQuestionError)
    await f.bobPeer.dispose()
    expect(() => f.provider.ask(f.bobPeer, { question: 'knowledge' })).toThrow(KnowledgeQuestionError)
  })

  it('rechecks live authentication after retrieval', async () => {
    const f = await fixture()
    const search = f.space.search.bind(f.space)
    vi.spyOn(f.space, 'search').mockImplementation((...args) => {
      const hits = search(...args)
      f.identities.delete(f.alicePeer)
      return hits
    })
    expect(() => f.provider.ask(f.alicePeer, { question: 'knowledge' }))
      .toThrow(expect.objectContaining({ code: 'knowledge/unauthenticated' }))
  })

  it.each([null, {}, { question: 3 }, { question: '' }, { question: '  ' }, { question: 'x\0y' },
    { question: 'x'.repeat(4001) }, { question: 'knowledge', principalId: 'owner' },
    { question: 'knowledge', threadId: 'stolen' }])('rejects malformed wire request %j', async (request) => {
    const f = await fixture()
    // The public call remains typed; this invokes it as a hostile wire caller would.
    expect(() => Reflect.apply(f.provider.ask, f.provider, [f.alicePeer, request]))
      .toThrow(expect.objectContaining({ code: 'knowledge/bad-question' }))
  })

  it('validates deployment limits and applies citation/excerpt limits', async () => {
    expect(KnowledgeConfig({})).toEqual({ maxQuestionChars: 4000, maxCitations: 5, excerptChars: 2000 })
    for (const field of ['maxQuestionChars', 'maxCitations', 'excerptChars']) {
      for (const value of [0, -1, 1.5, NaN, Infinity]) expect(() => KnowledgeConfig({ [field]: value })).toThrow()
    }
    const f = await fixture()
    await f.shareSecret()
    expect(f.provider.ask(f.alicePeer, { question: 'knowledge' }).citations).toHaveLength(2)
    const provider = new KnowledgeQuestionProvider(f.ctx, f.resident.id, { maxCitations: 1, excerptChars: 9 })
    expect(provider.ask(f.alicePeer, { question: ' knowledge ' }).citations).toHaveLength(1)
    expect(provider.ask(f.alicePeer, { question: 'knowledge' }).citations[0]!.excerpt).toBe('knowledge')
  })

  it('refuses missing or unsafe residents', async () => {
    const f = await fixture()
    const missing = new KnowledgeQuestionProvider(f.ctx, residentEntry.ResidentId('missing'))
    expect(() => missing.ask(f.alicePeer, { question: 'knowledge' })).toThrow(KnowledgeQuestionError)
    const get = vi.spyOn(f.ctx.residents, 'get')
    for (const change of [
      { state: 'dormant' as const },
      { charter: { ...f.resident.charter, personaPage: { spaceId: 'foreign', pageId: 'p' } } },
      { charter: { ...f.resident.charter, role: { title: 'writer' } } },
      { charter: { ...f.resident.charter, scopes: [{ scope: { kind: 'space-page' as const, id: 'p' }, access: 'write' as const }] } },
      { charter: { ...f.resident.charter, autonomy: { ...f.resident.charter.autonomy, read: 2 as const } } },
    ]) {
      get.mockReturnValue({ ...f.resident, ...change })
      expect(() => f.provider.ask(f.alicePeer, { question: 'knowledge' })).toThrow(KnowledgeQuestionError)
    }
  })

  it('skips stale search hits and excludes other Spaces and nonordinary sources', async () => {
    const f = await fixture()
    const resolve = f.space.resolveReadableRevision.bind(f.space)
    vi.spyOn(f.space, 'resolveReadableRevision').mockImplementation((page, actor, revision) =>
      page === f.visible.page.id ? undefined : resolve(page, actor, revision))
    expect(f.provider.ask(f.alicePeer, { question: 'knowledge' }).citations).toEqual([])
    vi.restoreAllMocks()
    vi.spyOn(f.space, 'search').mockReturnValue([{ pageId: f.secret.page.id, title: 'stale', inTitle: true }])
    vi.spyOn(f.space, 'ordinaryNavigationPageIds').mockReturnValue([f.secret.page.id])
    vi.spyOn(f.space, 'getPage').mockReturnValue(undefined)
    expect(f.provider.ask(f.alicePeer, { question: 'knowledge' }).citations).toEqual([])
  })

  it('omits readable binary revisions that have no text excerpt', async () => {
    const f = await fixture()
    const resolve = f.space.resolveReadableRevision.bind(f.space)
    vi.spyOn(f.space, 'resolveReadableRevision').mockImplementation((...args) => {
      const revision = resolve(...args)
      return revision === undefined ? undefined : { ...revision, text: null }
    })
    expect(f.provider.ask(f.alicePeer, { question: 'Visible' }).citations).toEqual([])
  })

  it('denies Session events and facts by default; an explicit policy grants no retrieval capability', async () => {
    const f = await fixture()
    const sources = [
      { kind: 'memory-fact' as const, fact: FactId('secret') },
      { kind: 'session-event' as const, session: SessionId('secret'), seq: SessionSeq(1) },
    ]
    for (const source of sources) expect(f.provider.allowsProtectedSource(f.alicePeer, source)).toBe(false)
    const allows = vi.fn(() => true)
    const provider = new KnowledgeQuestionProvider(f.ctx, f.resident.id, {}, { allows })
    expect(provider.allowsProtectedSource(f.alicePeer, sources[0]!)).toBe(true)
    expect(allows).toHaveBeenCalledWith(f.identities.get(f.alicePeer), sources[0])
    allows.mockReturnValue(false)
    expect(provider.allowsProtectedSource(f.alicePeer, sources[0]!)).toBe(false)
    f.identities.delete(f.alicePeer)
    expect(provider.allowsProtectedSource(f.alicePeer, sources[0]!)).toBe(false)
    await f.bobPeer.dispose()
    expect(provider.allowsProtectedSource(f.bobPeer, sources[0]!)).toBe(false)
  })

  it('provides the service only for the plugin lifetime', async () => {
    const f = await fixture()
    const scope = f.ctx.plugin(createKnowledgeQuestionPlugin(f.resident.id), KnowledgeConfig({}))
    await scope
    expect(f.ctx.knowledgeQuestions.ask(f.alicePeer, { question: 'knowledge' }).citations).toHaveLength(1)
    await scope.dispose()
    expect(f.ctx.get('knowledgeQuestions')).toBeUndefined()
  })
})
