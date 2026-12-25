import { afterEach, describe, expect, it, vi } from 'vitest'
import { EntityId } from '@moonweaveai/orsus-experimental-workspace-domain'
import { ok, setup, type Host } from './harness.ts'

const hosts: Host[] = []
afterEach(async () => { await Promise.all(hosts.splice(0).map(host => host.cleanup())) })

async function fixture() {
  const host = await setup()
  hosts.push(host)
  return host
}

describe('Space templates', () => {
  it('reaches other members and is changed only by its creator or a Space owner', async () => {
    const { domain, owner, member, human } = await fixture()
    const made = ok<{ id: string }>(await domain.act('saveDocTemplate', {
      title: 'Weekly', body: '## Agenda', meta: { status: 'draft' },
    }, human(owner)))
    expect(domain.get('doc_template', EntityId(made.value.id), human(member)))
      .toMatchObject({ title: 'Weekly', body: '## Agenda', meta: { status: 'draft' }, used: 0 })
    expect((await domain.act('deleteDocTemplate', { id: made.value.id }, human(member))).ok).toBe(false)
    ok(await domain.act('useDocTemplate', { id: made.value.id }, human(member)))
    expect(domain.get('doc_template', EntityId(made.value.id), human(owner))).toMatchObject({ used: 1 })
    ok(await domain.act('deleteDocTemplate', { id: made.value.id }, human(owner)))
    expect(domain.get('doc_template', EntityId(made.value.id), human(owner))).toBeUndefined()
  })

  it('keeps one default, refuses a taken name and a stale revision', async () => {
    const { domain, owner, human } = await fixture()
    const first = ok<{ id: string }>(await domain.act('saveDocTemplate', { title: 'A', body: '', isDefault: true }, human(owner))).value.id
    ok(await domain.act('saveDocTemplate', { title: 'B', body: '', isDefault: true }, human(owner)))
    expect(domain.get('doc_template', EntityId(first), human(owner))).toMatchObject({ isDefault: false })
    expect((await domain.act('saveDocTemplate', { title: 'b', body: '' }, human(owner))).ok).toBe(false)
    expect((await domain.act('saveDocTemplate', { id: first, expectedRev: 1, title: 'A2', body: '' }, human(owner))).ok).toBe(false)
  })
})

describe('undoing a template delete', () => {
  it('restores the stored template above the revision the delete published', async () => {
    const { domain, owner, member, human } = await fixture()
    const id = ok<{ id: string }>(await domain.act('saveDocTemplate', { title: 'Weekly', body: 'x' }, human(member))).value.id
    ok(await domain.act('useDocTemplate', { id }, human(member)))
    const before = domain.get('doc_template', EntityId(id), human(member))!
    ok(await domain.act('deleteDocTemplate', { id }, human(owner)))
    ok(await domain.act('restoreDocTemplate', { id }, human(owner)))
    expect(domain.get('doc_template', EntityId(id), human(member))).toEqual({ ...before, rev: before.rev + 2 })
  })
})

describe('single page reads', () => {
  it('adds the text an agent replaced, and nothing for an owner of a human revision', async () => {
    const { domain, owner, human, registry } = await fixture()
    const id = ok<{ id: string }>(await domain.act('createDoc', { title: 'Plan', text: 'one' }, human(owner))).value.id
    const read = domain.get('doc', EntityId(id), human(owner))
    expect(read?.['agentChange']).toBeUndefined()
    expect(read?.['access']).toBeUndefined()
    await registry.appendRevision(id, registry.getPage(id)!.headRevisionId, { text: 'two' }, { authorPrincipalId: 'full' })
    expect(domain.get('doc', EntityId(id), human(owner))?.['agentChange']).toMatchObject({ by: 'full', before: 'one' })
  })
})

describe('template lists and lookups', () => {
  it('pages through the templates of one Space and finds one by id or name', async () => {
    const { domain, owner, human, bare, bareOwner } = await fixture()
    const ids: string[] = []
    vi.useFakeTimers({ toFake: ['Date'] })
    for (const [minute, title] of ['Alpha', 'Beta', 'Gamma'].entries()) {
      vi.setSystemTime(minute * 60_000)
      ids.push(ok<{ id: string }>(await domain.act('saveDocTemplate', { title, body: '' }, human(owner))).value.id)
    }
    vi.useRealTimers()
    // Oldest first: the order templates are offered in.
    const sorted = ids
    const first = domain.query('doc_template', { limit: 2 }, human(owner))
    expect(first.items.map(item => item.id)).toEqual(sorted.slice(0, 2))
    const second = domain.query('doc_template', { limit: 2, cursor: first.nextCursor! }, human(owner))
    expect([second.items.map(item => item.id), second.nextCursor]).toEqual([sorted.slice(2), null])
    expect(domain.query('doc_template', {}, human(owner)).items).toHaveLength(3)
    const found = { status: 'exact', id: ids[0], summary: { title: 'Alpha', icon: 'doc', href: `orsus://doc_template/${ids[0]}` } }
    expect(domain.resolveEntityRef('doc_template', 'alpha', human(owner))).toEqual(found)
    expect(domain.resolveEntityRef('doc_template', ids[0]!, human(owner))).toEqual(found)
    expect(domain.resolveEntityRef('doc_template', 'Delta', human(owner))).toEqual({ status: 'none' })
    expect(domain.summarizeEntity('doc_template', EntityId(ids[0]!), human(owner))).toEqual(found.summary)
    const elsewhere = human(bareOwner, bare.id)
    expect(domain.get('doc_template', EntityId(ids[0]!), elsewhere)).toBeUndefined()
    expect(domain.get('doc_template', EntityId('missing'), elsewhere)).toBeUndefined()
    expect(await domain.act('saveDocTemplate', { id: ids[0]!, title: 'Taken over', body: '' }, elsewhere))
      .toMatchObject({ ok: false, reason: { key: 'doc.not-found' } })
  })
})

describe('changing a template', () => {
  it('lets its creator and an admin change it, and refuses other members and invalid properties', async () => {
    const { domain, owner, member, human, registry, space } = await fixture()
    const admin = (await registry.inviteMember(space.id, owner, 'Ann', 'admin', 'password-ann')).principalId
    const other = (await registry.inviteMember(space.id, owner, 'Cy', 'member', 'password-cyy')).principalId
    const id = ok<{ id: string }>(await domain.act('saveDocTemplate', { title: 'Mine', body: 'a' }, human(member))).value.id
    ok(await domain.act('saveDocTemplate', { id, expectedRev: 1, title: 'Mine', body: 'b' }, human(member)))
    ok(await domain.act('saveDocTemplate', { id, title: 'Mine', body: 'c' }, human(admin)))
    expect(await domain.act('saveDocTemplate', { id, title: 'Mine', body: 'd' }, human(other)))
      .toMatchObject({ ok: false, reason: { key: 'doc.template-forbidden' } })
    expect(await domain.act('saveDocTemplate', { title: 'Bad', body: '', meta: { status: 5 } }, human(member)))
      .toMatchObject({ ok: false, reason: { key: 'doc.template-invalid' } })
    expect(domain.get('doc_template', EntityId(id), human(member))).toMatchObject({ body: 'c', createdBy: member, rev: 3 })
  })
})

describe('undoing template changes', () => {
  it('removes a created template and gives the default back to the one that had it', async () => {
    const { domain, owner, human } = await fixture()
    const read = (id: string) => domain.get('doc_template', EntityId(id), human(owner))
    const first = ok<{ id: string }>(await domain.act('saveDocTemplate', { title: 'A', body: '', isDefault: true }, human(owner))).value.id
    const made = ok<{ id: string }>(await domain.act('saveDocTemplate', { title: 'B', body: '', isDefault: true }, human(owner)))
    ok(await domain.undo(made.undo!.id, human(owner)))
    expect(read(made.value.id)).toBeUndefined()
    expect(read(first)).toMatchObject({ isDefault: true })
    const second = ok<{ id: string }>(await domain.act('saveDocTemplate', { title: 'C', body: '' }, human(owner))).value.id
    const promoted = ok(await domain.act('saveDocTemplate', { id: second, title: 'C', body: '', isDefault: true }, human(owner)))
    ok(await domain.undo(promoted.undo!.id, human(owner)))
    expect([read(first)?.['isDefault'], read(second)?.['isDefault']]).toEqual([true, false])
  })

  it('removes the page properties and database views a change added', async () => {
    const { domain, owner, human } = await fixture()
    const read = (id: string) => domain.get('doc_template', EntityId(id), human(owner))
    const id = ok<{ id: string }>(await domain.act('saveDocTemplate', { title: 'Plain', body: '' }, human(owner))).value.id
    const changed = ok(await domain.act('saveDocTemplate', {
      id, title: 'Plain', body: '', meta: { status: 'draft' }, db: { views: [], schema: [] },
    }, human(owner)))
    expect(read(id)).toMatchObject({ meta: { status: 'draft' }, db: { views: [], schema: [] } })
    ok(await domain.undo(changed.undo!.id, human(owner)))
    expect(read(id)).not.toHaveProperty('meta')
    expect(read(id)).not.toHaveProperty('db')
  })

  it('brings a deleted template back, unless its name is taken meanwhile', async () => {
    const { domain, owner, human } = await fixture()
    const id = ok<{ id: string }>(await domain.act('saveDocTemplate', { title: 'Weekly', body: '' }, human(owner))).value.id
    const removed = ok(await domain.act('deleteDocTemplate', { id }, human(owner)))
    ok(await domain.undo(removed.undo!.id, human(owner)))
    expect(domain.get('doc_template', EntityId(id), human(owner))).toMatchObject({ title: 'Weekly' })
    const restored = ok(await domain.act('deleteDocTemplate', { id }, human(owner)))
    ok(await domain.act('saveDocTemplate', { title: 'weekly', body: '' }, human(owner)))
    expect(await domain.act('restoreDocTemplate', { id }, human(owner)))
      .toMatchObject({ ok: false, reason: { key: 'doc.template-name-taken' } })
    expect((await domain.undo(restored.undo!.id, human(owner))).ok).toBe(false)
  })

  it('restores a deleted default as the default only while no other template has taken its place', async () => {
    const { domain, owner, human } = await fixture()
    const read = (id: string) => domain.get('doc_template', EntityId(id), human(owner))
    const id = ok<{ id: string }>(await domain.act('saveDocTemplate', { title: 'A', body: '', isDefault: true }, human(owner))).value.id
    ok(await domain.act('deleteDocTemplate', { id }, human(owner)))
    ok(await domain.act('restoreDocTemplate', { id }, human(owner)))
    expect(read(id)).toMatchObject({ isDefault: true })
    ok(await domain.act('deleteDocTemplate', { id }, human(owner)))
    ok(await domain.act('saveDocTemplate', { title: 'B', body: '', isDefault: true }, human(owner)))
    ok(await domain.act('restoreDocTemplate', { id }, human(owner)))
    expect(read(id)).toMatchObject({ isDefault: false })
  })

  it('deletes again what a restore brought back', async () => {
    const { domain, owner, human } = await fixture()
    const id = ok<{ id: string }>(await domain.act('saveDocTemplate', { title: 'Weekly', body: '' }, human(owner))).value.id
    ok(await domain.act('deleteDocTemplate', { id }, human(owner)))
    const back = ok(await domain.act('restoreDocTemplate', { id }, human(owner)))
    ok(await domain.undo(back.undo!.id, human(owner)))
    expect(domain.get('doc_template', EntityId(id), human(owner))).toBeUndefined()
  })
})
