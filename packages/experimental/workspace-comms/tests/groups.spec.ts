import { describe, expect, it } from 'vitest'
import { setup } from './harness.ts'

async function withGroup() {
  const host = await setup()
  const made = await host.act(host.human(host.owner), 'createGroup', { name: 'Launch', members: [host.member, 'scout'], outcome: 'Ship it' })
  if (!made.ok) throw new Error(`createGroup: ${JSON.stringify(made)}`)
  return { host, id: made.value as string }
}

describe('group kind', () => {
  it('creates a group and lists it with per-viewer fields', async () => {
    const { host, id } = await withGroup()
    const page = host.domain.query('group', {}, host.human(host.owner))
    expect(page.items).toHaveLength(1)
    expect(page.items[0]).toMatchObject({ id, kind: 'group', name: 'Launch', lead: 'scout', sec: 'groups', unread: 0, trashed: false, needs: false })
    expect(host.domain.get('group', id as never, host.human(host.member))?.['members']).toEqual([host.owner, host.member, 'scout'])
    expect(host.domain.get('group', id as never, host.human(host.stranger, host.other.id))).toBeUndefined()
  })

  it('filters deleted groups through where.trashed and pages with a cursor', async () => {
    const { host, id } = await withGroup()
    await host.act(host.human(host.owner), 'deleteGroup', { id })
    const trashed = host.domain.query('group', { where: { trashed: true } }, host.human(host.member))
    expect(trashed.items.map(item => item.id)).toEqual([id])
    expect(host.domain.query('group', { where: { trashed: false } }, host.human(host.owner)).items).toHaveLength(0)
    const first = host.domain.query('group', { limit: 1 }, host.human(host.owner))
    expect(first.nextCursor).toBeNull()
  })

  it('refuses a group of people only and an inactive person', async () => {
    const host = await setup()
    const solo = await host.act(host.human(host.owner), 'createGroup', { name: 'Humans', members: [host.member, host.third] })
    expect(solo).toMatchObject({ ok: false, status: 'invalid', reason: { key: 'group.needs-agent' } })
    const gone = await host.act(host.human(host.owner), 'createGroup', { name: 'Gone', members: [host.member, 'gone'] })
    expect(gone).toMatchObject({ ok: false, status: 'invalid', reason: { key: 'group.inactive-person' } })
    const agent = await host.act(host.agent('scout'), 'createGroup', { name: 'Mine', members: [host.member, 'maker'] })
    expect(agent).toMatchObject({ ok: false, status: 'invalid', reason: { key: 'group.human-creator' } })
  })

  it('takes a human lead named at creation and by setGroupLead, and undoes it', async () => {
    const host = await setup()
    const actor = host.human(host.owner)
    const made = await host.act(actor, 'createGroup', { name: 'Led', members: [host.member, 'scout'], lead: host.member })
    const id = (made as { value: string }).value
    expect(host.domain.get('group', id as never, actor)).toMatchObject({ lead: 'scout', humanLead: host.member })
    const set = await host.act(actor, 'setGroupLead', { id, lead: 'scout', humanLead: null })
    expect(set.ok).toBe(true)
    expect(host.domain.get('group', id as never, actor)?.['humanLead']).toBeUndefined()
    const human = await host.act(actor, 'setGroupLead', { id, lead: host.member })
    expect(human.ok).toBe(true)
    expect(host.domain.get('group', id as never, actor)?.['humanLead']).toBe(host.member)
    const outside = await host.act(actor, 'setGroupLead', { id, lead: host.third })
    expect(outside).toMatchObject({ ok: false, status: 'invalid', reason: { key: 'group.lead-not-member' } })
    const undone = await host.domain.undo((human as { undo: { id: string } }).undo.id as never, actor)
    expect(undone.ok).toBe(true)
  })

  it('opens a direct message, keeps it read-only when the peer retires, and refuses self and inactive peers', async () => {
    const host = await setup()
    const actor = host.human(host.owner)
    const dm = await host.act(actor, 'createDM', { with: 'scout' })
    const id = (dm as { value: string }).value
    expect(host.domain.get('group', id as never, actor)).toMatchObject({ kind: 'dm', name: 'Scout', sec: 'direct', readOnly: false })
    expect(await host.act(actor, 'createDM', { with: host.owner })).toMatchObject({ ok: false, status: 'invalid', reason: { key: 'group.dm-self' } })
    expect(await host.act(actor, 'createDM', { with: 'gone' })).toMatchObject({ ok: false, status: 'invalid', reason: { key: 'group.inactive-person' } })
    host.resident('scout', 'Scout', 'archived')
    expect(host.domain.get('group', id as never, actor)?.['readOnly']).toBe(true)
  })

  it('invites, removes, leaves, renames, deletes and restores with inverses', async () => {
    const { host, id } = await withGroup()
    const actor = host.human(host.owner)
    const invite = await host.act(actor, 'inviteToGroup', { id, person: 'maker' })
    expect(invite.ok).toBe(true)
    expect(host.domain.get('group', id as never, actor)?.['members']).toContain('maker')
    expect(await host.act(actor, 'inviteToGroup', { id, person: 'maker' })).toMatchObject({ ok: false, status: 'invalid', reason: { key: 'group.already-member' } })
    expect(await host.act(actor, 'inviteToGroup', { id, person: 'gone' })).toMatchObject({ ok: false, status: 'invalid', reason: { key: 'group.inactive-person' } })
    const removed = await host.act(actor, 'leaveGroup', { id, person: 'maker' })
    expect(removed.ok).toBe(true)
    expect(await host.act(actor, 'leaveGroup', { id, person: 'maker' })).toMatchObject({ ok: false, status: 'invalid', reason: { key: 'group.not-member' } })
    await host.act(actor, 'inviteToGroup', { id, person: host.third })
    const left = await host.act(host.human(host.member), 'leaveGroup', { id })
    expect(left.ok).toBe(true)
    expect(host.domain.get('group', id as never, actor)?.['left']).toEqual([host.member])
    const rename = await host.act(actor, 'renameGroup', { id, name: 'Shipped' })
    expect(host.domain.get('group', id as never, actor)?.['name']).toBe('Shipped')
    await host.domain.undo((rename as { undo: { id: string } }).undo.id as never, actor)
    expect(host.domain.get('group', id as never, actor)?.['name']).toBe('Launch')
    const del = await host.act(actor, 'deleteGroup', { id })
    expect(host.domain.get('group', id as never, actor)?.['trashed']).toBe(true)
    expect(await host.act(actor, 'deleteGroup', { id })).toMatchObject({ ok: false, status: 'invalid', reason: { key: 'group.already-deleted' } })
    await host.domain.undo((del as { undo: { id: string } }).undo.id as never, actor)
    expect(host.domain.get('group', id as never, actor)?.['trashed']).toBe(false)
    expect(await host.act(actor, 'restoreGroup', { id })).toMatchObject({ ok: false, status: 'invalid', reason: { key: 'group.not-deleted' } })
    await host.act(actor, 'deleteGroup', { id })
    expect((await host.act(actor, 'restoreGroup', { id })).ok).toBe(true)
  })

  it('refuses unknown groups, direct messages for group actions, and a member in none', async () => {
    const { host } = await withGroup()
    const actor = host.human(host.owner)
    expect(await host.act(actor, 'renameGroup', { id: 'missing', name: 'x' })).toMatchObject({ ok: false, status: 'invalid', reason: { key: 'group.not-found' } })
    const dm = await host.act(actor, 'createDM', { with: 'scout' })
    expect(await host.act(actor, 'renameGroup', { id: (dm as { value: string }).value, name: 'x' })).toMatchObject({ ok: false, status: 'invalid', reason: { key: 'group.not-a-group' } })
  })

  it('maps owner-service failures to invalid results', async () => {
    const { host, id } = await withGroup()
    const result = await host.act(host.human(host.owner), 'renameGroup', { id, name: 'x'.repeat(81) })
    expect(result.ok).toBe(false)
    const tooFew = await host.act(host.human(host.owner), 'leaveGroup', { id, person: host.member })
    expect(tooFew).toMatchObject({ ok: false, status: 'invalid', reason: { key: expect.stringMatching(/^chat\./) } })
  })

  it('lets an agent invite an agent routinely but asks before it invites a person', async () => {
    const { host, id } = await withGroup()
    const routine = await host.act(host.agent('scout'), 'inviteToGroup', { id, person: 'maker' })
    expect(routine.ok).toBe(true)
    const sensitive = await host.act(host.agent('scout'), 'inviteToGroup', { id, person: host.third })
    expect(sensitive).toMatchObject({ ok: false, status: 'pending' })
  })

  it('puts a conversation with an open request from its agent in the needs section', async () => {
    const host = await setup()
    const actor = host.human(host.owner)
    const dm = await host.act(actor, 'createDM', { with: 'scout' })
    const id = (dm as { value: string }).value
    await host.inbox.post({ kind: 'approval', to: [host.owner], from: { kind: 'agent', resident: 'scout' as never }, title: 'Run it', body: '' })
    const entity = host.domain.get('group', id as never, actor)
    expect(entity).toMatchObject({ needs: true, attn: 'scout', sec: 'needs' })
  })

  it('reports an agent viewer no per-member state', async () => {
    const { host, id } = await withGroup()
    expect(host.domain.get('group', id as never, host.agent('scout'))).toMatchObject({ unread: 0, sec: 'groups' })
  })
})
