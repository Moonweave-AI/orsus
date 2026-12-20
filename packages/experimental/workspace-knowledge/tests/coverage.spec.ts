/** Projection edge cases: cross-page references, agent assignees, ledger failures, and config validation. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { mountMemoryStorageDomain } from '@moonweaveai/orsus-agent-loop-testkit'
import SpaceRegistry, { SpaceStateError } from '@moonweaveai/orsus-space'
import { EntityId } from '@moonweaveai/orsus-experimental-workspace-domain'
import { fileReferencesOf, isDoc } from '../src/docs.ts'
import * as plugin from '../src/index.ts'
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
