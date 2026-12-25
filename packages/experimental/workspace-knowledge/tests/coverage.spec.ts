/** Projection edge cases: cross-page references, agent assignees, ledger failures, and config validation. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { mountMemoryStorageDomain } from '@moonweaveai/orsus-agent-loop-testkit'
import SpaceRegistry, { DocsStateError, SpaceStateError } from '@moonweaveai/orsus-space'
import { EntityId } from '@moonweaveai/orsus-experimental-workspace-domain'
import { fileReferencesOf, isDoc } from '../src/docs.ts'
import * as plugin from '../src/index.ts'
import { bridgeAccessRequests } from '../src/access-inbox.ts'
import { decodeNumericReferences } from '../src/character-references.ts'
import { extractDocumentPreview } from '../src/office-preview.ts'
import { guard } from '../src/ports.ts'
import { ok, setup, type Host } from './harness.ts'

const hosts: Host[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  for (const host of hosts.splice(0).reverse()) await host.cleanup()
})

const mk = async () => {
  const host = await setup()
  hosts.push(host)
  return host
}

describe('doc references and projection fields', () => {
  it('collects doc and task mentions and skips targets that are gone or not documents', async () => {
    const { domain, owner, human, registry, space } = await mk()
    const a = ok<{ id: string }>(await domain.act('createDoc', { title: 'A' }, human(owner))).value.id
    const b = ok<{ id: string }>(await domain.act('createDoc', { title: 'B' }, human(owner))).value.id
    const trashed = ok<{ id: string }>(await domain.act('createDoc', { title: 'T' }, human(owner))).value.id
    await domain.act('deleteDoc', { id: trashed }, human(owner))
    const task = await registry.createPage({ spaceId: space.id, title: 'Task', kind: 'task', bodyKind: 'prose', mediaType: 'text/markdown', text: '', actorId: owner })
    const other = await registry.createPage({ spaceId: space.id, title: 'Bot', kind: 'organization', bodyKind: 'prose', mediaType: 'text/markdown', text: '', actorId: owner })
    const view = (toPageId: string) => ({ fromPageId: a, toPageId })
    vi.spyOn(registry, 'listReferences').mockReturnValue([view(b), view(b), view(task.page.id), view(trashed), view('missing'), view(other.page.id)] as never)
    expect(domain.get('doc', EntityId(a), human(owner))).toMatchObject({ mentions: { docs: [b, other.page.id].toSorted(), tasks: [task.page.id], files: [] } })
  })

  it('shows agent grants, assignees, and creators, and tolerates a missing trash marker', async () => {
    const { domain, owner, human, registry } = await mk()
    const a = ok<{ id: string }>(await domain.act('createDoc', { title: 'A' }, human(owner))).value.id
    const page = registry.getPage(a)!
    const real = registry.getPage.bind(registry)
    vi.spyOn(registry, 'getPage').mockImplementation(id => id === a ? { ...page, assigneeAgentId: 'bot', createdBy: null, lifecycle: 'trashed', trashedAt: null } : real(id))
    vi.spyOn(registry, 'grantsFor').mockReturnValue([{ granteePrincipalId: '', agentId: 'bot', level: 'edit' }] as never)
    const doc = domain.get('doc', EntityId(a), human(owner))
    expect(doc).toMatchObject({ agent: 'bot', shares: [{ who: 'bot', role: 'edit' }], trashed: true })
    expect(doc).not.toHaveProperty('by')
    expect(doc).not.toHaveProperty('trashedAt')
    expect(doc).not.toHaveProperty('trashedWith')
  })

  it('hides a doc from a Space that does not own it', async () => {
    const { domain, owner, human, bare, bareOwner } = await mk()
    const a = ok<{ id: string }>(await domain.act('createDoc', { title: 'A' }, human(owner))).value.id
    expect(domain.get('doc', EntityId(a), human(bareOwner, bare.id))).toBeUndefined()
  })

  it('inverts an unshare back to the role that was removed', async () => {
    const { domain, owner, member, human } = await mk()
    const a = ok<{ id: string }>(await domain.act('createDoc', { title: 'A' }, human(owner))).value.id
    for (const role of ['view', 'edit'] as const) {
      ok(await domain.act('shareDoc', { doc: a, who: member, role }, human(owner)))
      const removed = ok(await domain.act('unshareDoc', { doc: a, who: member }, human(owner)))
      ok(await domain.undo(removed.undo!.id, human(owner)))
      expect(domain.get('doc', EntityId(a), human(owner))).toMatchObject({ shares: [{ who: member, role }] })
      ok(await domain.act('unshareDoc', { doc: a, who: member }, human(owner)))
    }
  })
})

describe('ledger failures', () => {
  it('passes unexpected errors through canRead, guard, and requireAction', async () => {
    const { domain, owner, human, registry } = await mk()
    const a = ok<{ id: string }>(await domain.act('createDoc', { title: 'A' }, human(owner))).value.id
    vi.spyOn(registry, 'assertPageAction').mockImplementation(() => { throw new Error('boom') })
    expect(() => domain.get('doc', EntityId(a), human(owner))).toThrow('boom')
    await expect(domain.act('writeDoc', { id: a, text: 'x' }, human(owner))).rejects.toThrow('boom')
  })

  it('passes an unexpected ledger error out of apply', async () => {
    const { domain, owner, human, registry } = await mk()
    const a = ok<{ id: string }>(await domain.act('createDoc', { title: 'A' }, human(owner))).value.id
    vi.spyOn(registry, 'updatePage').mockRejectedValue(new Error('disk'))
    await expect(domain.act('renameDoc', { id: a, title: 'B' }, human(owner))).rejects.toThrow('disk')
  })
})

describe('config', () => {
  it('rejects a trash directory that is not one hidden name', async () => {
    const ctx = new Context()
    await mountMemoryStorageDomain(ctx)
    await ctx.plugin(SpaceRegistry)
    await expect(plugin.apply(ctx, plugin.Config({ trashDirectory: 'trash/x' }))).rejects.toThrow('trashDirectory')
    await ctx.fiber.dispose()
  })
})

describe('doc, comment, and guard edge branches', () => {
  it('classifies purged and folder content pages in isDoc and maps revision-conflict state errors in guard', async () => {
    const { domain, owner, human, registry } = await mk()
    const a = ok<{ id: string }>(await domain.act('createDoc', { title: 'A' }, human(owner))).value.id
    const page = registry.getPage(a)!
    expect(isDoc({ ...page, lifecycle: 'purged' })).toBe(false)
    expect(isDoc({ ...page, kind: 'content', bodyKind: 'prose', organizationRole: 'folder' })).toBe(true)
    await expect(guard(() => Promise.reject(new SpaceStateError('page/revision-conflict', 'stale')))).rejects.toMatchObject({ reason: { key: 'knowledge.changed' } })
  })

  it('handles missing head revision, equal sibling orderKeys, missing page in listPages, agent grants, and null share preview', async () => {
    const { domain, owner, member, human, registry } = await mk()
    const a = ok<{ id: string }>(await domain.act('createDoc', { title: 'A' }, human(owner))).value.id
    const b = ok<{ id: string }>(await domain.act('createDoc', { title: 'B' }, human(owner))).value.id
    const pageA = registry.getPage(a)!
    const pageB = registry.getPage(b)!

    // Equal orderKeys fall back to id tie-break; missing head revision falls back to empty text.
    const listSpy = vi.spyOn(registry, 'listPages').mockReturnValue([{ ...pageA, orderKey: 'same' }, { ...pageB, orderKey: 'same' }])
    const revSpy = vi.spyOn(registry, 'listRevisions').mockReturnValue([])
    expect(domain.query('doc', {}, human(owner)).items.map(item => item.id)).toEqual([a, b].sort())
    expect(fileReferencesOf({ space: registry } as never, pageA)).toEqual([])
    revSpy.mockRestore()

    // get() falls back to order 0 when listPages omits the page.
    listSpy.mockReturnValue([])
    expect(domain.get('doc', EntityId(a), human(owner))).toMatchObject({ id: a, order: 0 })
    listSpy.mockRestore()

    // shareDoc with agent grant present (granteePrincipalId === '') and share() returning null (no preview step).
    vi.spyOn(registry, 'grantsFor').mockReturnValue([{ granteePrincipalId: '', agentId: 'bot', level: 'edit' }] as never)
    const shareSpy = vi.spyOn(registry, 'share').mockResolvedValue(null)
    ok(await domain.act('shareDoc', { doc: a, who: member, role: 'view' }, human(owner)))
    expect(shareSpy).toHaveBeenCalledTimes(1)
  })

  it('covers comment reanchor tie-breaking, unanchored comments, legacy goal rows, null resolvedBy, and missing page target', async () => {
    const { knowledge, domain, owner, human, registry, space } = await mk()
    const a = ok<{ id: string }>(await domain.act('createDoc', { title: 'A' }, human(owner))).value.id
    await registry.editBlocks(a, registry.getPage(a)!.headRevisionId, [{ id: 'b1', type: 'quote', text: 'foo bar' }], owner)
    ok(await domain.act('createComment', { on: { kind: 'doc', id: a }, text: 'plain' }, human(owner)))
    const anchored = ok<{ id: string }>(await domain.act('createComment', {
      on: { kind: 'doc', id: a },
      text: 'anchored',
      anchor: { block: 'b1', from: 0, to: 3, quote: 'foo' },
    }, human(owner))).value.id
    // Two occurrences of 'foo': second at 10 is farther from 0 than first at 3.
    ok(await domain.act('reanchorComments', { doc: a, blocks: [{ id: 'b1', text: 'xx foo yy foo' }] }, human(owner)))
    expect(domain.get('comment', EntityId(anchored), human(owner))).toMatchObject({ anchor: { block: 'b1', from: 3, to: 6, quote: 'foo' } })

    // Legacy goal_comment row without `kind` defaults to 'goal' on read and delete+undo.
    await knowledge().transaction((tx) => {
      tx.table('goal_comment').put('gc-legacy', { id: 'gc-legacy', spaceId: space.id, goalId: 'g-1', by: owner, text: 'old', at: 1, rev: 1 })
    })
    expect(domain.get('comment', EntityId('gc-legacy'), human(owner))).toMatchObject({ on: { kind: 'goal', id: 'g-1' } })
    const delLegacy = ok(await domain.act('deleteComment', { id: 'gc-legacy' }, human(owner)))
    ok(await domain.undo(delLegacy.undo!.id, human(owner)))
    expect(domain.get('comment', EntityId('gc-legacy'), human(owner))).toMatchObject({ on: { kind: 'goal', id: 'g-1' }, text: 'old' })

    // Resolved comment with resolvedBy === null renders empty string.
    const realList = registry.listComments.bind(registry)
    vi.spyOn(registry, 'listComments').mockImplementation(pageId => realList(pageId).map(comment => comment.id === anchored
      ? { ...comment, resolvedAt: '2026-01-01T00:00:00.000Z', resolvedBy: null }
      : comment))
    expect(domain.get('comment', EntityId(anchored), human(owner))).toMatchObject({ resolved: true, resolvedBy: '' })

    // editComment when getPage returns undefined falls back to empty label.
    const realGetPage = registry.getPage.bind(registry)
    vi.spyOn(registry, 'getPage').mockImplementation(id => id === a ? undefined : realGetPage(id))
    ok(await domain.act('editComment', { id: anchored, text: 'edited' }, human(owner)))
  })
})

describe('text previews and markup references', () => {
  it('previews Markdown, JSON, and plain text up to the preview limit, and nothing for other files', () => {
    const preview = (name: string, type: string, body: string) => extractDocumentPreview(name, type, Buffer.from(body))
    const long = 'x'.repeat(120_001)
    expect(preview('a.md', '', '# A')).toEqual({ format: 'markdown', kind: 'markdown', text: '# A', truncated: false })
    expect(preview('a', 'text/markdown', long)).toMatchObject({ text: long.slice(0, 120_000), truncated: true })
    expect(preview('a.json', '', '{"a":1}')).toMatchObject({ kind: 'json', text: '{\n  "a": 1\n}', truncated: false })
    expect(preview('a.log', '', '<b>')).toMatchObject({ format: 'text', html: '<pre>&lt;b&gt;</pre>', truncated: false })
    expect(preview('a', 'text/x-notes', long)).toMatchObject({ text: long.slice(0, 120_000), truncated: true })
    expect(preview('a.bin', 'application/octet-stream', 'x')).toEqual({ format: 'unsupported', kind: 'unsupported', truncated: false })
  })

  it('reads numeric character references and drops a code point outside Unicode', () => {
    expect(decodeNumericReferences('&#65;&#x42;&amp;&#0;&#x110000;&#99999999999;')).toBe('AB&amp;')
  })

  it('lists synced blocks and uploaded assets of the Space, none before any is made', async () => {
    const { domain, owner, human } = await mk()
    expect(domain.query('synced_block', {}, human(owner)).items).toEqual([])
    expect(domain.query('doc_asset', {}, human(owner)).items).toEqual([])
  })

  it('offers an access request only for a file a viewer could open', async () => {
    const { domain, registry, space, owner, guest, human } = await mk()
    const folder = ok<{ id: string }>(await domain.act('createFile', { name: 'dir', folder: true }, human(owner))).value.id
    await expect(registry.requestPageAccess({ spaceId: space.id, kind: 'file', pageId: folder, requesterId: guest, level: 'write' }))
      .rejects.toThrow()
  })
})

describe('mirroring access requests into the Inbox', () => {
  interface Row { id: string; state: string; requesterId: string; kind?: string; note?: string; decidedBy?: string | null; pageId?: string }
  const KINDS: Record<string, string> = { olive: 'account', adam: 'local-user', rita: 'account', nora: 'account', bot: 'agent' }

  async function bridge(rows: Row[], items: { section: string; state?: string; trigger?: string }[] = [], alone = false) {
    const ctx = new Context()
    const posted: { title: string; body: string; to: string[] }[] = []
    let listener: (event: { item: unknown }) => void = () => undefined
    const space = {
      getPrincipal: (id: string) => KINDS[id] === undefined ? undefined
        : { kind: KINDS[id], ...id === 'nora' ? {} : { displayName: id.toUpperCase() } },
      listSpaces: () => [{ id: 's', deleted: false }, { id: 'gone', deleted: true }],
      listMembers: () => alone ? [{ principalId: 'olive', role: 'owner', status: 'active' }] : [
        { principalId: 'olive', role: 'owner', status: 'active' }, { principalId: 'adam', role: 'admin', status: 'active' },
        { principalId: 'bot', role: 'admin', status: 'active' }, { principalId: 'rita', role: 'member', status: 'active' },
        { principalId: 'left', role: 'owner', status: 'removed' },
      ],
      accessRequests: vi.fn(() => rows.map(row => ({ spaceId: 's', kind: 'file', note: '', decidedBy: null, pageId: row.id, ...row }))),
      accessTargetTitle: (_space: string, _kind: string, pageId: string, reader: string) =>
        pageId.startsWith('gone') ? undefined : `${pageId} for ${reader}`,
      decideAccessRequest: vi.fn(async (_input: unknown) => undefined),
    }
    const inbox = {
      list: (_recipient: string, section: string) => ({ items: items.filter(item => item.section === section)
        .map(item => ({ state: item.state ?? 'open', basis: item.trigger === undefined ? {} : { trigger: item.trigger } })) }),
      post: vi.fn(async (item: typeof posted[number]) => { posted.push(item) }),
      expireRetiredRequests: vi.fn(async () => undefined),
      onChange: (next: typeof listener) => { listener = next; return () => undefined },
    }
    bridgeAccessRequests(ctx, space as never, inbox as never)
    const settle = () => new Promise<void>(resolve => setTimeout(resolve, 0))
    return { ctx, space, inbox, posted, settle, decide: (item: unknown) => { listener({ item }) } }
  }

  it('asks the deciding people once about each open request a person made', async () => {
    const host = await bridge([
      { id: 'plan', state: 'open', requesterId: 'rita', note: 'Please' },
      { id: 'talk', state: 'open', requesterId: 'nora', kind: 'session' },
      { id: 'seen', state: 'open', requesterId: 'rita' },
      { id: 'agent', state: 'open', requesterId: 'bot' },
      { id: 'gone', state: 'open', requesterId: 'rita' },
    ], [{ section: 'access-requests', trigger: 'access-request:seen' }, { section: 'access-requests' }])
    await host.settle()
    expect(host.posted.map(({ title, body, to }) => ({ title, body, to }))).toEqual([
      { title: 'RITA asks for access to plan for olive', body: 'Please', to: ['olive', 'adam'] },
      { title: 'nora asks for access to talk for nora', body: 'nora asks for access to talk for nora.', to: ['olive', 'adam'] },
    ])
    await host.ctx.fiber.dispose()
  })

  it('posts nothing when the only person who could decide is the one asking', async () => {
    const host = await bridge([{ id: 'own', state: 'open', requesterId: 'olive' }], [], true)
    await host.settle()
    expect(host.posted).toEqual([])
    await host.ctx.fiber.dispose()
  })

  it('closes the Inbox copy of a decided request and tells the person who asked, once', async () => {
    const mirrored = ['approved', 'denied', 'undecided', 'withdrawn', 'machine', 'told', 'gone']
      .map(id => ({ section: 'access-requests', trigger: `access-request:${id}`, state: id === 'denied' ? 'expired' : 'open' }))
    const host = await bridge([
      { id: 'unmirrored', state: 'approved', requesterId: 'rita', decidedBy: 'olive' },
      { id: 'approved', state: 'approved', requesterId: 'rita', decidedBy: 'olive' },
      { id: 'denied', state: 'denied', requesterId: 'rita', decidedBy: 'adam' },
      { id: 'undecided', state: 'approved', requesterId: 'rita' },
      { id: 'withdrawn', state: 'withdrawn', requesterId: 'rita', decidedBy: 'olive' },
      { id: 'machine', state: 'denied', requesterId: 'bot', decidedBy: 'olive' },
      { id: 'told', state: 'approved', requesterId: 'rita', decidedBy: 'olive' },
      { id: 'gone', state: 'approved', requesterId: 'rita', decidedBy: 'olive' },
    ], [...mirrored, { section: 'access-outcomes', trigger: 'access-outcome:told' }])
    await host.settle()
    expect(host.posted.map(item => item.title)).toEqual([
      'OLIVE approved your request for access to approved for olive',
      'ADAM declined your request for access to denied for adam',
    ])
    expect(host.inbox.expireRetiredRequests).toHaveBeenCalledTimes(6)
    await host.ctx.fiber.dispose()
  })

  it('records only a person deciding a mirrored item, and keeps a refusal of the ledger quiet', async () => {
    const host = await bridge([])
    const warn = vi.spyOn(host.ctx.logger, 'warn')
    await host.settle()
    const by = { kind: 'human', principal: 'olive' }
    const item = (state: string, trigger?: string, decider: unknown = by) =>
      ({ state, basis: trigger === undefined ? {} : { trigger }, ...decider === null ? {} : { decision: { by: decider } } })
    for (const ignored of [
      item('approved'), item('approved', 'other:1'), item('approved', 'access-request:1', null),
      item('approved', 'access-request:1', { kind: 'agent' }), item('expired', 'access-request:1'),
    ]) host.decide(ignored)
    host.decide(item('approved', 'access-request:1'))
    host.decide(item('rejected', 'access-request:2'))
    await host.settle()
    expect(host.space.decideAccessRequest.mock.calls.map(([input]) => input)).toEqual([
      { requestId: '1', actorId: 'olive', decision: 'approved' }, { requestId: '2', actorId: 'olive', decision: 'denied' },
    ])
    host.space.decideAccessRequest.mockRejectedValueOnce(new DocsStateError('access-request/closed', 'closed'))
    host.decide(item('approved', 'access-request:3'))
    await host.settle()
    expect(warn).not.toHaveBeenCalled()
    host.space.decideAccessRequest.mockRejectedValueOnce(new Error('disk full'))
    host.decide(item('approved', 'access-request:4'))
    await host.settle()
    expect(warn).toHaveBeenCalledWith('an access request was not mirrored to the Inbox: %o', expect.any(Error))
    await host.ctx.fiber.dispose()
  })

  it('drops a change that was still waiting when it stopped, and ignores changes about other things', async () => {
    const host = await bridge([])
    await host.settle()
    host.space.accessRequests.mockClear()
    host.ctx.emit('space/changed', { spaceId: 's', reason: 'page-changed' } as never)
    await host.settle()
    expect(host.space.accessRequests).not.toHaveBeenCalled()
    const posting = Promise.withResolvers<undefined>()
    host.inbox.post.mockImplementationOnce(() => posting.promise)
    host.space.accessRequests.mockReturnValueOnce(
      [{ id: 'plan', spaceId: 's', kind: 'file', note: '', decidedBy: null, pageId: 'plan', state: 'open', requesterId: 'rita' }])
    host.ctx.emit('space/changed', { spaceId: 's', reason: 'access-requested' } as never)
    host.ctx.emit('space/changed', { spaceId: 's', reason: 'access-decided' } as never)
    await host.settle()
    await host.ctx.fiber.dispose()
    posting.resolve(undefined)
    await host.settle()
    expect(host.space.accessRequests).toHaveBeenCalledOnce()
  })
})
