/* oxlint-disable @stylistic/max-len -- Single-expression ledger calls and entity projections stay on one line for readability. */
/* oxlint-disable typescript/no-unsafe-assignment -- Jest asymmetric matchers are typed any. */
/** Doc kind: projection of ledger pages, every doc action, undo, trash subtrees, sharing, and agent authority. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EntityId } from '@moonweaveai/dsh-experimental-workspace-domain'
import { ok, setup, type Host } from './harness.ts'

const hosts: Host[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  for (const host of hosts.splice(0).reverse()) await host.cleanup()
})

async function fixture() {
  const host = await setup()
  hosts.push(host)
  return host
}

const listDocs = (host: Host, principal = host.owner) => host.domain.query('doc', {}, host.human(principal)).items

describe('doc projection', () => {
  it('creates pages, folders, and databases and lists them with order, parent, and favorite fields', async () => {
    const host = await fixture()
    const { domain, owner, human } = host
    const folder = ok<{ id: string }>(await domain.act('createDoc', { title: 'Handbook', kind: 'folder' }, human(owner)))
    const page = ok<{ id: string }>(await domain.act('createDoc', { title: 'Welcome', parent: folder.value.id }, human(owner)))
    const db = ok<{ id: string }>(await domain.act('createDoc', { title: 'Tracker', kind: 'db' }, human(owner)))
    const docs = listDocs(host)
    expect(docs.map(doc => [doc.title, doc.kind, doc.parent])).toEqual(expect.arrayContaining([
      ['Handbook', 'folder', null], ['Welcome', 'page', folder.value.id], ['Tracker', 'db', null],
    ]))
    expect(docs.find(doc => doc.id === db.value.id)).toMatchObject({ fav: false, order: expect.any(Number), shares: [], mentions: { tasks: [], files: [], docs: [] } })
    const full = domain.get('doc', EntityId(page.value.id), human(owner))
    expect(full).toMatchObject({ title: 'Welcome', by: owner, body: '' })
    expect(domain.query('doc', { limit: 1 }, human(owner)).nextCursor).not.toBeNull()
    const second = domain.query('doc', { limit: 1 }, human(owner))
    expect(domain.query('doc', { limit: 5, cursor: second.nextCursor! }, human(owner)).items.length).toBeGreaterThan(0)
  })

  it('refuses an unknown parent and keeps other Spaces out', async () => {
    const { domain, owner, human, bareOwner, bare } = await fixture()
    expect(await domain.act('createDoc', { title: 'X', parent: 'missing' }, human(owner))).toMatchObject({ status: 'invalid', reason: { key: 'doc.not-found' } })
    const made = ok<{ id: string }>(await domain.act('createDoc', { title: 'Mine' }, human(owner)))
    expect(domain.get('doc', EntityId(made.value.id), human(bareOwner, bare.id))).toBeUndefined()
    expect(domain.query('doc', {}, human(bareOwner, bare.id)).items).toEqual([])
  })
})

describe('doc edits and undo', () => {
  it('renames, sets an icon, and moves a doc, and undoes each', async () => {
    const { domain, owner, human } = await fixture()
    const a = ok<{ id: string }>(await domain.act('createDoc', { title: 'A' }, human(owner))).value.id
    const b = ok<{ id: string }>(await domain.act('createDoc', { title: 'B' }, human(owner))).value.id
    const renamed = ok(await domain.act('renameDoc', { id: a, title: 'Alpha' }, human(owner)))
    expect(domain.get('doc', EntityId(a), human(owner))).toMatchObject({ title: 'Alpha' })
    ok(await domain.undo(renamed.undo!.id, human(owner)))
    expect(domain.get('doc', EntityId(a), human(owner))).toMatchObject({ title: 'A' })
    const iconed = ok(await domain.act('setDocIcon', { id: a, icon: 'rocket' }, human(owner)))
    expect(domain.get('doc', EntityId(a), human(owner))).toMatchObject({ icon: 'rocket' })
    ok(await domain.undo(iconed.undo!.id, human(owner)))
    expect(domain.get('doc', EntityId(a), human(owner))).not.toHaveProperty('icon')
    const moved = ok(await domain.act('moveDoc', { id: a, parent: b }, human(owner)))
    expect(domain.get('doc', EntityId(a), human(owner))).toMatchObject({ parent: b })
    ok(await domain.undo(moved.undo!.id, human(owner)))
    expect(domain.get('doc', EntityId(a), human(owner))).toMatchObject({ parent: null })
    expect(await domain.act('moveDoc', { id: b, parent: a }, human(owner))).toMatchObject({ ok: true })
    expect(await domain.act('moveDoc', { id: a, parent: b }, human(owner))).toMatchObject({ ok: false, status: 'invalid' })
  })

  it('refuses an undo when the doc changed after the action', async () => {
    const { domain, owner, human } = await fixture()
    const a = ok<{ id: string }>(await domain.act('createDoc', { title: 'A' }, human(owner))).value.id
    const renamed = ok(await domain.act('renameDoc', { id: a, title: 'B' }, human(owner)))
    ok(await domain.act('setDocIcon', { id: a, icon: 'x' }, human(owner)))
    expect(await domain.undo(renamed.undo!.id, human(owner))).toMatchObject({ ok: false, status: 'refused', reason: { key: 'undo.changed-since' } })
  })

  it('undoes a create by trashing the page', async () => {
    const { domain, owner, human } = await fixture()
    const made = ok<{ id: string }>(await domain.act('createDoc', { title: 'Oops' }, human(owner)))
    ok(await domain.undo(made.undo!.id, human(owner)))
    expect(domain.get('doc', EntityId(made.value.id), human(owner))).toMatchObject({ trashed: true })
  })

  it('writes a doc body with a head check and restores the prior text on undo', async () => {
    const { domain, owner, human, registry } = await fixture()
    const a = ok<{ id: string }>(await domain.act('createDoc', { title: 'A' }, human(owner))).value.id
    const first = ok<{ headRevisionId: string }>(await domain.act('writeDoc', { id: a, text: 'one' }, human(owner)))
    expect(domain.get('doc', EntityId(a), human(owner))).toMatchObject({ body: 'one', headRevisionId: first.value.headRevisionId })
    const second = ok(await domain.act('writeDoc', { id: a, text: 'two' }, human(owner)))
    expect(domain.get('doc', EntityId(a), human(owner))).toMatchObject({ body: 'two' })
    expect(await domain.act('writeDoc', { id: a, text: 'x', expectedHeadId: 'stale' }, human(owner))).toMatchObject({ status: 'invalid', reason: { key: 'knowledge.changed' } })
    ok(await domain.undo(second.undo!.id, human(owner)))
    expect(domain.get('doc', EntityId(a), human(owner))).toMatchObject({ body: 'one' })
    expect(registry.getPage(a)).toBeDefined()
  })

  it('has no undo for a body with no prior text', async () => {
    const { domain, owner, human, registry } = await fixture()
    const a = ok<{ id: string }>(await domain.act('createDoc', { title: 'A' }, human(owner))).value.id
    const page = registry.getPage(a)!
    vi.spyOn(registry, 'listRevisions').mockReturnValue([{ id: page.headRevisionId, text: null } as never])
    const written = ok(await domain.act('writeDoc', { id: a, text: 'one' }, human(owner)))
    expect(written.undo).toBeUndefined()
  })
})

describe('doc trash', () => {
  it('trashes a subtree with its root marker and restores it together', async () => {
    const { domain, owner, member, human } = await fixture()
    const root = ok<{ id: string }>(await domain.act('createDoc', { title: 'Root', kind: 'folder' }, human(owner))).value.id
    const kid = ok<{ id: string }>(await domain.act('createDoc', { title: 'Kid', parent: root }, human(owner))).value.id
    const other = ok<{ id: string }>(await domain.act('createDoc', { title: 'Other' }, human(owner))).value.id
    const deleted = ok(await domain.act('deleteDoc', { id: root }, human(owner)))
    expect(domain.get('doc', EntityId(kid), human(owner))).toMatchObject({ trashed: true, trashedWith: root, trashedBy: owner })
    expect(domain.get('doc', EntityId(other), human(owner))).not.toHaveProperty('trashed')
    expect(await domain.act('deleteDoc', { id: root }, human(owner))).toMatchObject({ status: 'invalid', reason: { key: 'doc.already-trashed' } })
    ok(await domain.undo(deleted.undo!.id, human(owner)))
    expect(domain.get('doc', EntityId(kid), human(owner))).not.toHaveProperty('trashed')
    ok(await domain.act('deleteDoc', { id: root }, human(owner)))
    const restored = ok(await domain.act('restoreDoc', { id: root }, human(owner)))
    expect(domain.get('doc', EntityId(root), human(owner))).not.toHaveProperty('trashed')
    ok(await domain.undo(restored.undo!.id, human(owner)))
    expect(domain.get('doc', EntityId(kid), human(owner))).toMatchObject({ trashed: true })
    expect(await domain.act('restoreDoc', { id: other }, human(owner))).toMatchObject({ status: 'invalid', reason: { key: 'doc.not-trashed' } })
    expect(member).toBeDefined()
  })

  it('purges a trashed subtree and refuses a live page', async () => {
    const { domain, owner, human } = await fixture()
    const root = ok<{ id: string }>(await domain.act('createDoc', { title: 'Root' }, human(owner))).value.id
    const kid = ok<{ id: string }>(await domain.act('createDoc', { title: 'Kid', parent: root }, human(owner))).value.id
    expect(await domain.act('purgeDoc', { id: root }, human(owner))).toMatchObject({ status: 'invalid', reason: { key: 'doc.not-trashed' } })
    ok(await domain.act('deleteDoc', { id: root }, human(owner)))
    const purged = ok(await domain.act('purgeDoc', { id: root }, human(owner)))
    expect(purged.patches.map(patch => patch.op)).toEqual(['drop', 'drop'])
    expect(domain.get('doc', EntityId(kid), human(owner))).toBeUndefined()
    expect(purged.undo).toBeUndefined()
  })
})

describe('doc sharing and access', () => {
  it('shares with a role, lists the share, widens it, and revokes it, with undo', async () => {
    const { domain, owner, member, human } = await fixture()
    const a = ok<{ id: string }>(await domain.act('createDoc', { title: 'A' }, human(owner))).value.id
    const shared = ok(await domain.act('shareDoc', { doc: a, who: member, role: 'view' }, human(owner)))
    expect(domain.get('doc', EntityId(a), human(owner))).toMatchObject({ shares: [{ who: member, role: 'view' }] })
    const widened = ok(await domain.act('shareDoc', { doc: a, who: member, role: 'edit' }, human(owner)))
    expect(domain.get('doc', EntityId(a), human(owner))).toMatchObject({ shares: [{ who: member, role: 'edit' }] })
    ok(await domain.undo(widened.undo!.id, human(owner)))
    expect(domain.get('doc', EntityId(a), human(owner))).toMatchObject({ shares: [{ who: member, role: 'view' }] })
    const removed = ok(await domain.act('unshareDoc', { doc: a, who: member }, human(owner)))
    expect(domain.get('doc', EntityId(a), human(owner))).toMatchObject({ shares: [] })
    ok(await domain.undo(removed.undo!.id, human(owner)))
    ok(await domain.undo(shared.undo!.id, human(owner)))
    expect(await domain.act('unshareDoc', { doc: a, who: member }, human(owner))).toMatchObject({ status: 'invalid', reason: { key: 'doc.not-shared' } })
  })

  it('refuses write actions for a member without access and hides what a member may not read', async () => {
    const host = await fixture()
    const { domain, owner, member, human, registry } = host
    const a = ok<{ id: string }>(await domain.act('createDoc', { title: 'Secret' }, human(owner))).value.id
    await registry.updatePage(a, { aclMode: 'restrict' })
    expect(domain.get('doc', EntityId(a), human(member))).toBeUndefined()
    expect(listDocs(host, member).some(doc => doc.id === a)).toBe(false)
    expect(await domain.act('renameDoc', { id: a, title: 'X' }, human(member))).toMatchObject({ status: 'invalid', reason: { key: 'knowledge.page/forbidden' } })
  })

  it('asks for approval when an agent that is not Full shares, and runs it for a Full agent', async () => {
    const host = await fixture()
    const { domain, owner, member, human, agent, inbox, registry } = host
    const a = ok<{ id: string }>(await domain.act('createDoc', { title: 'A' }, human(owner))).value.id
    for (const id of ['ask', 'full']) {
      const preview = await registry.share({ pageId: a, granteePrincipalId: id, actions: ['read', 'comment', 'write', 'share'], expiresAt: null, actorId: owner, previewId: null })
      await registry.share({ pageId: a, granteePrincipalId: id, actions: ['read', 'comment', 'write', 'share'], expiresAt: null, actorId: owner, previewId: preview })
    }
    const full = ok(await domain.act('shareDoc', { doc: a, who: member, role: 'view' }, agent('full')))
    expect(full.patches).toHaveLength(1)
    const pending = await domain.act('shareDoc', { doc: a, who: owner, role: 'edit' }, agent('ask'))
    expect(pending).toMatchObject({ ok: false, status: 'pending' })
    inbox.settle(0, 'approved', owner)
    await domain.flush()
    expect(domain.get('doc', EntityId(a), human(owner))).toMatchObject({ shares: expect.arrayContaining([{ who: owner, role: 'edit' }]) })
  })

  it('updates and clears doc status and project metadata with undo support', async () => {
    const host = await fixture()
    const { domain, owner, human } = host
    const actor = human(owner)
    const id = ok<{ id: string }>(await domain.act('createDoc', { title: 'Meta Doc' }, actor)).value.id
    ok(await domain.act('setDocMeta', { id, status: 'draft', project: 'Launch' }, actor))
    expect(domain.get('doc', EntityId(id), actor)).toMatchObject({ status: 'draft', project: 'Launch' })
    ok(await domain.act('setDocMeta', { id, status: 'active' }, actor))
    expect(domain.get('doc', EntityId(id), actor)).toMatchObject({ status: 'active', project: 'Launch' })
    ok(await domain.act('setDocMeta', { id, project: 'Alpha' }, actor))
    expect(domain.get('doc', EntityId(id), actor)).toMatchObject({ status: 'active', project: 'Alpha' })
    const cleared = ok(await domain.act('setDocMeta', { id, status: null, project: null }, actor))
    const afterClear = domain.get('doc', EntityId(id), actor)
    expect(afterClear?.['status']).toBeUndefined()
    expect(afterClear?.['project']).toBeUndefined()
    expect((await domain.undo(cleared.id, actor)).ok).toBe(true)
    expect(domain.get('doc', EntityId(id), actor)).toMatchObject({ status: 'active', project: 'Alpha' })
    const second = ok<{ id: string }>(await domain.act('createDoc', { title: 'Meta Doc 2' }, actor)).value.id
    const set2 = ok(await domain.act('setDocMeta', { id: second, status: 'draft' }, actor))
    expect((await domain.undo(set2.id, actor)).ok).toBe(true)
    expect(domain.get('doc', EntityId(second), actor)?.['status']).toBeUndefined()
  })
})
