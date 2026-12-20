/* oxlint-disable @stylistic/max-len -- Single-expression ledger calls and entity projections stay on one line for readability. */
/* oxlint-disable typescript/no-unsafe-assignment -- Jest asymmetric matchers are typed any. */
/** Doc kind: projection of ledger pages, every doc action, undo, trash subtrees, sharing, and agent authority. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EntityId } from '@moonweaveai/orsus-experimental-workspace-domain'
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

const readDocDbRows = (domain: Host['domain'], dbId: string, actor: ReturnType<Host['human']>) => {
  const doc = domain.get('doc', EntityId(dbId), actor) as {
    db?: { rows: { id: string; title: string; icon?: string; rowPageId?: string }[] }
  } | undefined
  if (doc?.db === undefined) throw new Error(`expected db payload on doc ${dbId}`)
  return doc.db.rows
}

describe('doc projection', () => {
  it('creates pages, folders, and databases and lists them with order, parent, and favorite fields', async () => {
    const host = await fixture()
    const { domain, owner, human } = host
    const folder = ok<{ id: string }>(await domain.act('createDoc', { title: 'Handbook', kind: 'folder' }, human(owner)))
    const page = ok<{ id: string }>(await domain.act('createDoc', { title: 'Welcome', parent: folder.value.id }, human(owner)))
    const db = ok<{ id: string }>(await domain.act('createDoc', { title: 'Tracker', kind: 'db' }, human(owner)))
    const docs = listDocs(host)
    expect(docs.map(doc => [doc.title, doc.kind, doc.parent])).toEqual(expect.arrayContaining([
      ['Handbook', 'page', null], ['Welcome', 'page', folder.value.id], ['Tracker', 'db', null],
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

  it('never exposes a resident persona page as a user document even when stored as legacy content prose', async () => {
    const host = await fixture()
    const { ctx, domain, owner, human, registry, space } = host
    const { page: personaPage } = await registry.createPage({
      spaceId: space.id, title: '111', actorId: owner,
      kind: 'content', bodyKind: 'prose', mediaType: 'text/markdown', text: '',
    })
    const { page: normalDoc } = await registry.createPage({
      spaceId: space.id, title: 'Real Doc', actorId: owner,
      kind: 'content', bodyKind: 'prose', mediaType: 'text/markdown', text: 'body',
    })
    const resident = {
      id: 'res-111',
      name: '111',
      state: 'active',
      charter: { personaPage: { spaceId: space.id, pageId: personaPage.id } },
    }
    const stubResidents = Reflect.get(ctx, 'residents') as { list?: () => readonly unknown[] }
    stubResidents.list = () => [resident]
    expect(domain.get('doc', EntityId(personaPage.id), human(owner))).toBeUndefined()
    expect(listDocs(host).map(doc => doc.id)).not.toContain(personaPage.id)
    expect(listDocs(host).map(doc => doc.id)).toContain(normalDoc.id)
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

  it('updates and clears doc metadata with legacy status normalization, fav, and undo support', async () => {
    const host = await fixture()
    const { domain, owner, member, human } = host
    const actor = human(owner)
    const id = ok<{ id: string }>(await domain.act('createDoc', { title: 'Meta Doc' }, actor)).value.id
    ok(await domain.act('setDocMeta', { id, status: 'draft', project: 'Launch', owner: member, goal: 'g-1', agent: 'full', fav: true }, actor))
    expect(domain.get('doc', EntityId(id), actor)).toMatchObject({ status: 'todo', project: 'Launch', owner: member, goal: 'g-1', agent: 'full', fav: true })
    ok(await domain.act('setDocMeta', { id, status: 'active' }, actor))
    expect(domain.get('doc', EntityId(id), actor)).toMatchObject({ status: 'progress', project: 'Launch' })
    ok(await domain.act('setDocMeta', { id, status: 'archived' }, actor))
    expect(domain.get('doc', EntityId(id), actor)).toMatchObject({ status: 'done', project: 'Launch' })
    ok(await domain.act('setDocMeta', { id, status: 'progress', project: 'Alpha' }, actor))
    expect(domain.get('doc', EntityId(id), actor)).toMatchObject({ status: 'progress', project: 'Alpha' })
    ok(await domain.act('setDocMeta', { id, project: 'Beta' }, actor))
    expect(domain.get('doc', EntityId(id), actor)).toMatchObject({ status: 'progress', project: 'Beta' })
    ok(await domain.act('setDocMeta', { id, project: 'Alpha' }, actor))
    const cleared = ok(await domain.act('setDocMeta', { id, status: null, project: null, owner: null, goal: null, agent: null, fav: false }, actor))
    const afterClear = domain.get('doc', EntityId(id), actor)
    expect(afterClear?.['status']).toBeUndefined()
    expect(afterClear?.['project']).toBeUndefined()
    expect(afterClear?.['owner']).toBeUndefined()
    expect(afterClear?.['goal']).toBeUndefined()
    expect(afterClear?.['agent']).toBeUndefined()
    expect(afterClear?.['fav']).toBe(false)
    expect((await domain.undo(cleared.id, actor)).ok).toBe(true)
    expect(domain.get('doc', EntityId(id), actor)).toMatchObject({ status: 'progress', project: 'Alpha', owner: member, goal: 'g-1', agent: 'full', fav: true })

    // toggleDocFav flips favorite and supports undo
    const toggledOff = ok(await domain.act('toggleDocFav', { id }, actor))
    expect(domain.get('doc', EntityId(id), actor)).toMatchObject({ fav: false })
    ok(await domain.undo(toggledOff.undo!.id, actor))
    expect(domain.get('doc', EntityId(id), actor)).toMatchObject({ fav: true })
    ok(await domain.act('toggleDocFav', { id, fav: false }, actor))
    expect(domain.get('doc', EntityId(id), actor)).toMatchObject({ fav: false })

    // Undo of initial setDocMeta restores absent fields
    const second = ok<{ id: string }>(await domain.act('createDoc', { title: 'Meta Doc 2' }, actor)).value.id
    const set2 = ok(await domain.act('setDocMeta', { id: second, status: 'done', owner: member, goal: 'g-2', agent: 'full' }, actor))
    expect(domain.get('doc', EntityId(second), actor)).toMatchObject({ status: 'done', owner: member, goal: 'g-2', agent: 'full' })
    expect((await domain.undo(set2.id, actor)).ok).toBe(true)
    expect(domain.get('doc', EntityId(second), actor)?.['status']).toBeUndefined()
    expect(domain.get('doc', EntityId(second), actor)?.['owner']).toBeUndefined()
    expect(domain.get('doc', EntityId(second), actor)?.['goal']).toBeUndefined()
    expect(domain.get('doc', EntityId(second), actor)?.['agent']).toBeUndefined()
  })

  it('never regresses doc patch rev after setDocMeta bumps doc_meta rev', async () => {
    const { domain, owner, human } = await fixture()
    const actor = human(owner)
    const id = ok<{ id: string }>(await domain.act('createDoc', { title: 'Rev Doc' }, actor)).value.id
    const meta = ok(await domain.act('setDocMeta', { id, status: 'todo' }, actor))
    const metaRev = meta.patches[0]!.rev
    // Freeze time so docRev(page) does not surpass metaRev
    const renamed = ok(await domain.act('renameDoc', { id, title: 'Rev Doc 2' }, actor))
    expect(renamed.patches[0]!.rev).toBeGreaterThanOrEqual(metaRev)
    expect(domain.get('doc', EntityId(id), actor)!.rev).toBeGreaterThanOrEqual(metaRev)
  })

  it('classifies narrowing shareDoc as routine for agents and supports sharing with agents', async () => {
    const { domain, owner, member, human, agent, registry } = await fixture()
    const a = ok<{ id: string }>(await domain.act('createDoc', { title: 'Shared' }, human(owner))).value.id
    const preview = await registry.share({ pageId: a, granteePrincipalId: 'ask', actions: ['read', 'comment', 'write', 'share'], expiresAt: null, actorId: owner, previewId: null })
    await registry.share({ pageId: a, granteePrincipalId: 'ask', actions: ['read', 'comment', 'write', 'share'], expiresAt: null, actorId: owner, previewId: preview })
    ok(await domain.act('shareDoc', { doc: a, who: member, role: 'edit' }, human(owner)))
    // Narrowing edit -> view is routine, so even an 'ask' agent succeeds immediately without approval
    const narrowed = ok(await domain.act('shareDoc', { doc: a, who: member, role: 'view' }, agent('ask')))
    expect(narrowed.patches).toHaveLength(1)
    expect(domain.get('doc', EntityId(a), human(owner))).toMatchObject({ shares: expect.arrayContaining([{ who: member, role: 'view' }]) })
    // Widening view -> edit is sensitive, so 'ask' agent becomes pending
    const widened = await domain.act('shareDoc', { doc: a, who: member, role: 'edit' }, agent('ask'))
    expect(widened).toMatchObject({ ok: false, status: 'pending' })
    // Sharing with an agent projects the agent id in shares and revokes cleanly
    ok(await domain.act('shareDoc', { doc: a, who: 'full', role: 'view' }, human(owner)))
    expect(domain.get('doc', EntityId(a), human(owner))).toMatchObject({ shares: expect.arrayContaining([{ who: 'full', role: 'view' }]) })
    ok(await domain.act('unshareDoc', { doc: a, who: 'full' }, human(owner)))
    expect((domain.get('doc', EntityId(a), human(owner))?.['shares'] as { who: string }[]).some(s => s.who === 'full')).toBe(false)
  })

  it('extracts task: links and issue-key task mentions from doc body alongside ledger references', async () => {
    const { domain, owner, human, registry, space } = await fixture()
    const actor = human(owner)
    const docId = ok<{ id: string }>(await domain.act('createDoc', { title: 'Spec' }, actor)).value.id
    const task = await registry.createPage({ spaceId: space.id, title: 'Task', kind: 'task', bodyKind: 'prose', mediaType: 'text/markdown', text: '', actorId: owner })
    vi.spyOn(registry, 'listReferences').mockReturnValue([{ fromPageId: docId, toPageId: task.page.id }] as never)
    ok(await domain.act('writeDoc', { id: docId, text: 'See [Fix](task:t-99), [Login](task:CAN-12), and PROJ-42 plus CAN-12.' }, actor))
    const expected = [task.page.id, 'CAN-12', 'PROJ-42', 't-99'].toSorted()
    expect(domain.get('doc', EntityId(docId), actor)).toMatchObject({ mentions: { tasks: expected } })
    expect(domain.query('doc', {}, actor).items.find(item => item.id === docId)).toMatchObject({ mentions: { tasks: expected } })
  })

  it('trashes full multi-level subtree when deleteDoc is called with force: true', async () => {
    const { domain, owner, human } = await fixture()
    const actor = human(owner)
    const root = ok<{ id: string }>(await domain.act('createDoc', { title: 'Root', kind: 'folder' }, actor)).value.id
    const sub = ok<{ id: string }>(await domain.act('createDoc', { title: 'Sub', kind: 'folder', parent: root }, actor)).value.id
    const leaf = ok<{ id: string }>(await domain.act('createDoc', { title: 'Leaf', parent: sub }, actor)).value.id
    ok(await domain.act('deleteDoc', { id: root, force: true }, actor, { force: true }))
    expect(domain.get('doc', EntityId(root), actor)).toMatchObject({ trashed: true, trashedWith: root })
    expect(domain.get('doc', EntityId(sub), actor)).toMatchObject({ trashed: true, trashedWith: root })
    expect(domain.get('doc', EntityId(leaf), actor)).toMatchObject({ trashed: true, trashedWith: root })
  })

  it('supports database rows, views, CSV import, revisions, cover metadata, and wikilink references', async () => {
    const { domain, owner, human } = await fixture()
    const actor = human(owner)
    const targetId = ok<{ id: string }>(await domain.act('createDoc', { title: 'Roadmap' }, actor)).value.id
    const pageId = ok<{ id: string }>(await domain.act('createDoc', { title: 'Plan' }, actor)).value.id
    ok(await domain.act('setDocMeta', { id: pageId, cover: 'aurora' }, actor))
    ok(await domain.act('writeDoc', { id: pageId, text: 'First draft\n' }, actor))
    ok(await domain.act('writeDoc', { id: pageId, text: 'See [[Roadmap]] for details.\n' }, actor))
    const projected = domain.get('doc', EntityId(pageId), actor)
    expect(projected).toMatchObject({ cover: 'aurora', created: expect.any(Number), mentions: { docs: [targetId] } })

    const listed = ok<{ revisions: readonly { id: string; sequence: number; text: string }[] }>(await domain.act('listDocRevisions', { id: pageId }, actor))
    expect(listed.value.revisions.length).toBeGreaterThanOrEqual(2)
    const firstDraft = listed.value.revisions.find(rev => rev.text === 'First draft\n')!
    ok(await domain.act('restoreDocRevision', { id: pageId, revisionId: firstDraft.id }, actor))
    expect(domain.get('doc', EntityId(pageId), actor)).toMatchObject({ body: 'First draft\n' })

    const dbId = ok<{ id: string }>(await domain.act('createDoc', { title: 'Invoices', kind: 'db' }, actor)).value.id
    const row = ok<{ id: string }>(await domain.act('createDbRow', {
      docId: dbId, title: 'Vendor 1042', status: 'blocked', owner, date: '2026-11-30', area: ['Finance'], risk: 'high', note: 'Missing invoice',
    }, actor))
    ok(await domain.act('updateDbRow', { docId: dbId, rowId: row.value.id, patch: { status: 'review' } }, actor))
    const dup = ok<{ id: string }>(await domain.act('duplicateDbRow', { docId: dbId, rowId: row.value.id }, actor))
    ok(await domain.act('importDbCsv', { docId: dbId, rows: [{ title: 'AWS', status: 'done' }] }, actor))
    ok(await domain.act('saveDbViews', { docId: dbId, views: [{ id: 'v1', name: 'All', kind: 'table' }, { id: 'v2', name: 'Status', kind: 'board' }] }, actor))
    const dbEntity = domain.get('doc', EntityId(dbId), actor) as { db?: { rows: { id: string; status: string }[]; views: { id: string }[] } }
    expect(dbEntity.db?.rows).toHaveLength(3)
    expect(dbEntity.db?.rows[0]?.status).toBe('review')
    expect(dbEntity.db?.views).toHaveLength(2)
    ok(await domain.act('deleteDbRows', { docId: dbId, rowIds: [dup.value.id] }, actor))
    const afterDel = domain.get('doc', EntityId(dbId), actor) as { db?: { rows: { id: string }[] } }
    expect(afterDel.db?.rows).toHaveLength(2)
  })

  it('projects the task, hue, cover, and icon of a database row', async () => {
    const { domain, owner, human } = await fixture()
    const actor = human(owner)
    const dbId = ok<{ id: string }>(await domain.act('createDoc', { title: 'Gallery', kind: 'db' }, actor)).value.id
    ok(await domain.act('createDbRow', { docId: dbId, title: 'Poster', task: 'page-1', hue: 120, cover: 'aurora', icon: 'rocket' }, actor))
    const entity = domain.get('doc', EntityId(dbId), actor) as { db?: { rows: { title: string; task?: string; hue?: number; cover?: string; icon?: string }[] } }
    expect(entity.db?.rows[0]).toMatchObject({ title: 'Poster', task: 'page-1', hue: 120, cover: 'aurora', icon: 'rocket' })
  })

  it('persists custom database property types, options, cell values, null clearing, and exact undo', async () => {
    const { domain, owner, human } = await fixture()
    const actor = human(owner)
    const dbId = ok<{ id: string }>(await domain.act('createDoc', { title: 'CRM', kind: 'db' }, actor)).value.id

    // Save schema with custom url, checkbox, number, select (with options), and multi (with options) columns
    const customSchema = [
      { id: 'name', name: 'Name', type: 'text', show: true, locked: true },
      { id: 'p-url', name: 'Website', type: 'url', show: true },
      { id: 'p-paid', name: 'Paid', type: 'checkbox', show: true },
      { id: 'p-arr', name: 'ARR', type: 'number', show: true },
      { id: 'p-tier', name: 'Tier', type: 'select', show: true, options: ['Starter', 'Enterprise'] },
      { id: 'p-tags', name: 'Tags', type: 'multi', show: true, options: ['SaaS', 'Priority'] },
    ]
    const savedSchema = ok(await domain.act('saveDbViews', { docId: dbId, schema: customSchema }, actor))
    const readDb = () => (domain.get('doc', EntityId(dbId), actor) as {
      db?: {
        schema: { id: string; type: string; options?: string[] }[]
        rows: { id: string; title: string; values?: Record<string, string | number | boolean | string[]> }[]
      }
    }).db!
    expect(readDb().schema.find(c => c.id === 'p-url')?.type).toBe('url')
    expect(readDb().schema.find(c => c.id === 'p-tier')?.options).toEqual(['Starter', 'Enterprise'])

    // Undo and re-apply saveDbViews preserves options
    ok(await domain.undo(savedSchema.undo!.id, actor))
    expect(readDb().schema.some(c => c.id === 'p-tier')).toBe(false)
    ok(await domain.act('saveDbViews', { docId: dbId, schema: customSchema }, actor))

    // Create row with custom values
    const row = ok<{ id: string }>(await domain.act('createDbRow', {
      docId: dbId,
      title: 'Acme',
      values: { 'p-url': 'https://acme.test', 'p-paid': true, 'p-arr': 12000, 'p-tier': 'Enterprise', 'p-tags': ['SaaS'] },
    }, actor))
    expect(readDb().rows[0]?.values).toEqual({
      'p-url': 'https://acme.test', 'p-paid': true, 'p-arr': 12000, 'p-tier': 'Enterprise', 'p-tags': ['SaaS'],
    })

    // Patch values: update existing, add new, and clear with null
    const updated = ok(await domain.act('updateDbRow', {
      docId: dbId,
      rowId: row.value.id,
      patch: { values: { 'p-arr': 25000, 'p-paid': null, 'p-tags': ['SaaS', 'Priority'], 'p-extra': 'new' } },
    }, actor))
    expect(readDb().rows[0]?.values).toEqual({
      'p-url': 'https://acme.test', 'p-arr': 25000, 'p-tier': 'Enterprise', 'p-tags': ['SaaS', 'Priority'], 'p-extra': 'new',
    })

    // Undo updateDbRow restores exact prior values (restores p-paid, removes p-extra, restores p-arr & p-tags)
    ok(await domain.undo(updated.undo!.id, actor))
    expect(readDb().rows[0]?.values).toEqual({
      'p-url': 'https://acme.test', 'p-paid': true, 'p-arr': 12000, 'p-tier': 'Enterprise', 'p-tags': ['SaaS'],
    })

    // Duplicate row clones custom values
    const dup = ok<{ id: string }>(await domain.act('duplicateDbRow', { docId: dbId, rowId: row.value.id }, actor))
    expect(readDb().rows.find(r => r.id === dup.value.id)?.values).toEqual({
      'p-url': 'https://acme.test', 'p-paid': true, 'p-arr': 12000, 'p-tier': 'Enterprise', 'p-tags': ['SaaS'],
    })

    // Delete row and undo preserves custom values
    const deleted = ok(await domain.act('deleteDbRows', { docId: dbId, rowIds: [dup.value.id] }, actor))
    expect(readDb().rows).toHaveLength(1)
    ok(await domain.undo(deleted.undo!.id, actor))
    expect(readDb().rows).toHaveLength(2)
    expect(readDb().rows.find(r => r.id === dup.value.id)?.values).toEqual({
      'p-url': 'https://acme.test', 'p-paid': true, 'p-arr': 12000, 'p-tier': 'Enterprise', 'p-tags': ['SaaS'],
    })

    // Import CSV rows with custom values
    ok(await domain.act('importDbCsv', {
      docId: dbId,
      rows: [{ title: 'Beta', values: { 'p-url': 'https://beta.test', 'p-paid': false } }],
    }, actor))
    expect(readDb().rows.find(r => r.title === 'Beta')?.values).toEqual({ 'p-url': 'https://beta.test', 'p-paid': false })
  })

  it('resolves ResidentId to its Space agent principal ID in shareDoc/unshareDoc and projects ResidentId back', async () => {
    const { ctx, domain, owner, human, registry, space } = await fixture()
    const actor = human(owner)
    const agentPrincipal = (await registry.inviteMember(space.id, owner, 'Scout Agent', 'member', 'password-scout')).principalId
    const persona = await registry.createPage({
      spaceId: space.id, title: 'Scout Persona', kind: 'content', bodyKind: 'prose', mediaType: 'text/markdown', text: '', actorId: owner,
    })
    const realResidents: { get(id: string): unknown } = ctx.residents
    const origGet = realResidents.get.bind(realResidents)
    const scoutView = {
      id: 'res-scout',
      name: 'Scout',
      state: 'active',
      charter: { personaPage: { spaceId: space.id, pageId: persona.page.id }, autonomy: { 'write-domain': 3 } },
    }
    vi.spyOn(realResidents, 'get').mockImplementation(id => id === 'res-scout' ? scoutView : origGet(id))
    Object.assign(realResidents, { list: () => [scoutView] })
    const agentRecord = { id: agentPrincipal, spaceId: space.id, name: 'Scout', pageId: persona.page.id } as never
    vi.spyOn(registry, 'listAgents').mockReturnValue([agentRecord])
    const origGetAgent = registry.getAgent.bind(registry)
    vi.spyOn(registry, 'getAgent').mockImplementation(id => id === agentPrincipal ? agentRecord : origGetAgent(id))

    const docId = ok<{ id: string }>(await domain.act('createDoc', { title: 'Agent Spec' }, actor)).value.id
    ok(await domain.act('shareDoc', { doc: docId, who: 'res-scout', role: 'edit' }, actor))

    // Underlying ledger share is granted to the resolved Space principal ID, not the raw ResidentId.
    const rawGrants = registry.grantsFor(docId)
    expect(rawGrants.some(grant => grant.granteePrincipalId === agentPrincipal)).toBe(true)
    expect(rawGrants.some(grant => grant.granteePrincipalId === 'res-scout')).toBe(false)

    // Projected doc entity maps the Space principal ID back to the ResidentId for UI consumers.
    expect(domain.get('doc', EntityId(docId), actor)).toMatchObject({
      shares: expect.arrayContaining([{ who: 'res-scout', role: 'edit' }]),
    })

    // Unsharing by ResidentId revokes the underlying Space principal grant cleanly.
    ok(await domain.act('unshareDoc', { doc: docId, who: 'res-scout' }, actor))
    expect(registry.grantsFor(docId).some(grant => grant.granteePrincipalId === agentPrincipal)).toBe(false)
    expect(domain.get('doc', EntityId(docId), actor)).toMatchObject({ shares: [] })
  })

  it('persists all 12 database views, extended property types, colored/uploaded icons, and lazily creates full Space pages for DB rows', async () => {
    const { domain, owner, human } = await fixture()
    const actor = human(owner)
    const dbId = ok<{ id: string }>(await domain.act('createDoc', { title: 'Projects DB', kind: 'db' }, actor)).value.id

    // Colored Lucide icon & uploaded data-URL icon
    ok(await domain.act('setDocIcon', { id: dbId, icon: 'icon:lucide:database:purple' }, actor))
    expect(domain.get('doc', EntityId(dbId), actor)).toMatchObject({ icon: 'icon:lucide:database:purple' })
    const dataIcon = `icon:img:data:image/png;base64,${'A'.repeat(120)}`
    ok(await domain.act('setDocIcon', { id: dbId, icon: dataIcon }, actor))
    expect(domain.get('doc', EntityId(dbId), actor)).toMatchObject({ icon: dataIcon })

    // Save all 12 database views and extended property types
    const allViews = [
      'table', 'board', 'gallery', 'list', 'feed', 'dashboard',
      'calendar', 'timeline', 'chart_bar', 'chart_line', 'chart_donut', 'form',
    ].map((kind, i) => ({ id: `v-${i}`, name: kind, kind }))
    ok(await domain.act('saveDbViews', {
      docId: dbId,
      views: allViews,
      schema: [
        { id: 'name', name: 'Name', type: 'text', show: true, locked: true },
        { id: 'p-rel', name: 'Spec', type: 'relation', show: true },
        { id: 'p-ms', name: 'Tags', type: 'multi_select', show: true, options: ['Q4'] },
        { id: 'p-st', name: 'Phase', type: 'status', show: true, options: ['Alpha'] },
      ],
    }, actor))

    const createdRow = ok<{ id: string }>(await domain.act('createDbRow', {
      docId: dbId,
      title: 'Launch Milestone',
      status: 'progress',
      date: '2026-12-10',
      endDate: '2026-12-20',
      note: 'Ship to beta',
    }, actor))

    // Lazily create a full Space page for the DB row, and reuse it on subsequent calls
    const opened1 = ok<{ pageId: string }>(await domain.act('openDbRowPage', { docId: dbId, rowId: createdRow.value.id }, actor))
    const opened2 = ok<{ pageId: string }>(await domain.act('openDbRowPage', { docId: dbId, rowId: createdRow.value.id }, actor))
    expect(opened2.value.pageId).toBe(opened1.value.pageId)

    const rowPage = domain.get('doc', EntityId(opened1.value.pageId), actor)
    expect(rowPage).toMatchObject({ title: 'Launch Milestone', kind: 'page', parent: dbId, body: 'Ship to beta\n' })

    const dbEntity = domain.get('doc', EntityId(dbId), actor) as { db?: { views: unknown[]; rows: { rowPageId?: string }[] } }
    expect(dbEntity.db?.views).toHaveLength(12)
    expect(dbEntity.db?.rows[0]?.rowPageId).toBe(opened1.value.pageId)
  })

  it('synchronizes database rows and linked row pages bidirectionally in real time across rename, icon, meta, delete, restore, create, and purge', async () => {
    const { domain, owner, human } = await fixture()
    const actor = human(owner)
    const dbId = ok<{ id: string }>(await domain.act('createDoc', { title: 'Sync DB', kind: 'db' }, actor)).value.id
    const row = ok<{ id: string }>(await domain.act('createDbRow', { docId: dbId, title: 'Alpha Spec', status: 'todo' }, actor))
    const opened = ok<{ pageId: string }>(await domain.act('openDbRowPage', { docId: dbId, rowId: row.value.id }, actor))
    const pageId = opened.value.pageId

    const readRows = () => (domain.get('doc', EntityId(dbId), actor) as {
      db?: { rows: { id: string; title: string; icon?: string; status: string; owner: string; cover?: string; rowPageId?: string }[] }
    }).db!.rows

    // 1. renameDoc on linked row page updates DB row & emits DB patch
    const renamed = ok(await domain.act('renameDoc', { id: pageId, title: 'Alpha Spec v2' }, actor))
    expect(renamed.patches.some(p => p.id === dbId)).toBe(true)
    expect(readRows().find(r => r.id === row.value.id)?.title).toBe('Alpha Spec v2')

    // 2. setDocIcon & setDocMeta on linked row page update DB row & emit DB patches
    const iconed = ok(await domain.act('setDocIcon', { id: pageId, icon: '🚀' }, actor))
    expect(iconed.patches.some(p => p.id === dbId)).toBe(true)
    expect(readRows().find(r => r.id === row.value.id)?.icon).toBe('🚀')

    const metaRes = ok(await domain.act('setDocMeta', { id: pageId, status: 'done', cover: 'ocean' }, actor))
    expect(metaRes.patches.some(p => p.id === dbId)).toBe(true)
    expect(readRows().find(r => r.id === row.value.id)).toMatchObject({ status: 'done', cover: 'ocean' })

    // 3. updateDbRow updates linked row page title, icon, meta & emits page patch
    const rowUpdated = ok(await domain.act('updateDbRow', {
      docId: dbId,
      rowId: row.value.id,
      patch: { title: 'Alpha Spec v3', icon: '🎯', status: 'progress', cover: 'aurora' },
    }, actor))
    expect(rowUpdated.patches.some(p => p.id === pageId)).toBe(true)
    expect(domain.get('doc', EntityId(pageId), actor)).toMatchObject({
      title: 'Alpha Spec v3',
      icon: '🎯',
      status: 'progress',
      cover: 'aurora',
    })

    // 4. deleteDoc hides DB row and emits DB patch; restoreDoc brings DB row back and emits DB patch
    const trashed = ok(await domain.act('deleteDoc', { id: pageId }, actor))
    expect(trashed.patches.some(p => p.id === dbId)).toBe(true)
    expect(readRows().some(r => r.id === row.value.id)).toBe(false)

    const restored = ok(await domain.act('restoreDoc', { id: pageId }, actor))
    expect(restored.patches.some(p => p.id === dbId)).toBe(true)
    expect(readRows().find(r => r.id === row.value.id)?.title).toBe('Alpha Spec v3')

    // 5. createDoc with parent = dbId appends a linked row & emits DB patch
    const childCreated = ok<{ id: string }>(await domain.act('createDoc', { title: 'Direct Child Doc', parent: dbId }, actor))
    expect(childCreated.patches.some(p => p.id === dbId)).toBe(true)
    const childRow = readRows().find(r => r.rowPageId === childCreated.value.id)
    expect(childRow?.title).toBe('Direct Child Doc')

    // 6. deleteDbRows trashes the linked row page & emits page patch
    const deletedRow = ok(await domain.act('deleteDbRows', { docId: dbId, rowIds: [childRow!.id] }, actor))
    expect(deletedRow.patches.some(p => p.id === childCreated.value.id)).toBe(true)
    expect(domain.get('doc', EntityId(childCreated.value.id), actor)).toMatchObject({ trashed: true })

    // 7. purgeDoc removes the linked row permanently & emits DB patch
    ok(await domain.act('deleteDoc', { id: pageId }, actor))
    const purged = ok(await domain.act('purgeDoc', { id: pageId }, actor, { force: true }))
    expect(purged.patches.some(p => p.id === dbId)).toBe(true)
    expect(readRows().some(r => r.rowPageId === pageId)).toBe(false)
  })

  it('projects orphan database rows from unclaimed active child pages and links them on updateDbRow', async () => {
    const { domain, registry, owner, human } = await fixture()
    const actor = human(owner)
    const dbId = ok<{ id: string }>(await domain.act('createDoc', { title: '嗷嗷 · 数据库', kind: 'db' }, actor)).value.id
    // Create a legacy row without rowPageId whose title matches the child page created directly in SpaceRegistry.
    const orphanRow = ok<{ id: string }>(await domain.act('createDbRow', { docId: dbId, title: 'Synced Child Title', status: 'todo' }, actor))
    // Create an active child page directly in SpaceRegistry (simulating an unlinked child page under the database)
    const child = await registry.createPage({
      spaceId: actor.spaceId,
      title: 'Synced Child Title',
      parentId: dbId,
      actorId: actor.id,
      requestId: 'orphan-child-1',
      kind: 'content',
      bodyKind: 'prose',
      mediaType: 'text/markdown',
      text: 'body\n',
    })
    await registry.updatePage(child.page.id, { icon: '📘' })

    const readRows = () => readDocDbRows(domain, dbId, actor)

    // readDocDb projects live title/icon/rowPageId from the unclaimed child page instead of showing stuck '无标题'
    expect(readRows().find(r => r.id === orphanRow.value.id)).toMatchObject({
      title: 'Synced Child Title',
      icon: '📘',
      rowPageId: child.page.id,
    })

    // updateDbRow lazily links the matched child page and propagates the title update back to it
    ok(await domain.act('updateDbRow', { docId: dbId, rowId: orphanRow.value.id, patch: { title: 'Updated From DB' } }, actor))
    expect(registry.getPage(child.page.id)?.title).toBe('Updated From DB')
  })

  it('reconciles database rows automatically on direct SpaceRegistry page creates and renames', async () => {
    const { domain, registry, owner, human } = await fixture()
    const actor = human(owner)
    const dbId = ok<{ id: string }>(await domain.act('createDoc', { title: 'Live Agent DB', kind: 'db' }, actor)).value.id
    const readRows = () => readDocDbRows(domain, dbId, actor)

    // Direct SpaceRegistry create (as performed by canti_content_edit) under the database reconciles into doc_db.
    const created = await registry.createPage({
      spaceId: actor.spaceId,
      title: 'Agent Created Entry',
      parentId: dbId,
      actorId: 'owner',
      requestId: 'agent-direct-db-child',
      kind: 'content',
      bodyKind: 'prose',
      mediaType: 'text/markdown',
      text: 'Entry content\n',
    })
    await expect.poll(() => readRows().find(row => row.rowPageId === created.page.id)?.title).toBe('Agent Created Entry')

    // Direct SpaceRegistry rename propagates into the stored database row.
    await registry.updatePage(created.page.id, { title: 'Agent Renamed Entry', icon: '⚡' })
    await expect.poll(() => readRows().find(row => row.rowPageId === created.page.id)).toMatchObject({
      title: 'Agent Renamed Entry',
      icon: '⚡',
      rowPageId: created.page.id,
    })
  })

  it('lets an active Org Resident read, create, and edit Space docs even without a registered agent directory', async () => {
    const { domain, owner, human, agent } = await fixture()
    const humanActor = human(owner)
    const seededId = ok<{ id: string }>(await domain.act('createDoc', { title: 'Team Spec', kind: 'page' }, humanActor)).value.id
    ok(await domain.act('writeDoc', { id: seededId, text: 'Initial team spec' }, humanActor))

    const agentActor = agent('full')
    const listed = domain.query('doc', { limit: 50 }, agentActor).items
    expect(listed.some(item => item.id === seededId)).toBe(true)

    const created = ok<{ id: string }>(await domain.act('createDoc', { title: 'Resident Note', kind: 'page' }, agentActor))
    ok(await domain.act('writeDoc', { id: created.value.id, text: 'Written by active Resident' }, agentActor))
    expect(domain.get('doc', EntityId(created.value.id), humanActor)).toMatchObject({
      title: 'Resident Note',
      body: 'Written by active Resident',
    })
  })
})
