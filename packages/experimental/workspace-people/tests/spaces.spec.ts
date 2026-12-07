/** Space actions and the space kind. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EntityId } from '@moonweaveai/cantilune-experimental-workspace-domain'
import { setup, type Host } from './harness.ts'

const hosts: Host[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  for (const host of hosts.splice(0).reverse()) await host.ctx.fiber.dispose()
})
async function fixture() {
  const host = await setup()
  hosts.push(host)
  return host
}
const idOf = (result: { ok: boolean; value?: unknown }): string => result.value as string

describe('spaces', () => {
  it('creates a Space the actor owns, renames it, and undoes both', async () => {
    const { act, undo, domain, human, owner, space, registry, guest } = await fixture()
    const created = await act('createSpace', { name: 'Studio' }, human(owner))
    expect(created.ok).toBe(true)
    const id = idOf(created)
    expect(domain.get('space', EntityId(id), human(owner))).toMatchObject({ name: 'Studio', status: 'active', members: 1 })
    expect(domain.get('space', EntityId(id), human(guest))).toBeUndefined()
    expect(domain.query('space', {}, human(owner)).items.map(item => item.id)).toEqual(expect.arrayContaining([space.id, id]))
    const first = domain.query('space', { limit: 1 }, human(owner))
    expect(first.nextCursor).not.toBeNull()
    expect(domain.query('space', { cursor: first.nextCursor! }, human(owner)).items).toHaveLength(1)
    await expect(act('createSpace', { name: 'studio' }, human(owner))).resolves.toMatchObject({ reason: { key: 'space.name-taken' } })
    await expect(act('createSpace', { name: 'Agentic' }, { kind: 'agent', id: 'full', spaceId: space.id })).resolves.toMatchObject({ reason: { key: 'people.human-only' } })

    const renamed = await act('renameSpace', { id, name: 'Atelier' }, human(owner))
    expect(renamed.ok).toBe(true)
    expect(domain.get('space', EntityId(id), human(owner))).toMatchObject({ name: 'Atelier' })
    expect((await undo(renamed, human(owner))).ok).toBe(true)
    expect(domain.get('space', EntityId(id), human(owner))).toMatchObject({ name: 'Studio' })
    await expect(act('renameSpace', { id, name: 'Org' }, human(owner))).resolves.toMatchObject({ reason: { key: 'space.name-taken' } })
    await expect(act('renameSpace', { id: 'none', name: 'X' }, human(owner))).resolves.toMatchObject({ reason: { key: 'space.not-found' } })
    await expect(act('renameSpace', { id: space.id, name: 'Renamed' }, human(guest))).resolves.toMatchObject({ reason: { key: 'people.manager-only' } })
    const fresh = await act('createSpace', { name: 'Scratch' }, human(owner))
    expect((await undo(fresh, human(owner))).ok).toBe(true)
    expect(registry.getSpace(idOf(fresh))?.deleted).not.toBeNull()
    await expect(undo(created, human(owner))).resolves.toMatchObject({ ok: false, status: 'refused', reason: { key: 'undo.changed-since' } })
  })

  it('deletes a Space with an approval for agents and restores it', async () => {
    const { act, undo, domain, human, agent, owner, space, member, registry } = await fixture()
    const id = idOf(await act('createSpace', { name: 'Studio' }, human(owner)))
    await registry.setMember(id, member, 'member')
    await expect(act('renameSpace', { id, name: 'X' }, human(member))).resolves.toMatchObject({ reason: { key: 'people.manager-only' } })
    const deleted = await act('deleteSpace', { id }, human(owner))
    expect(deleted.ok).toBe(true)
    expect(domain.get('space', EntityId(id), human(owner))).toMatchObject({ status: 'trashed' })
    await expect(act('deleteSpace', { id }, human(owner))).resolves.toMatchObject({ reason: { key: 'space.already-deleted' } })
    expect((await undo(deleted, human(owner))).ok).toBe(true)
    expect(domain.get('space', EntityId(id), human(owner))).toMatchObject({ status: 'active' })
    await expect(act('restoreSpace', { id }, human(owner))).resolves.toMatchObject({ reason: { key: 'space.not-deleted' } })
    const trashed = await act('deleteSpace', { id }, human(owner))
    expect(trashed.ok).toBe(true)
    // Deleting the current Space is refused only when no other active Space exists.
    await expect(act('deleteSpace', { id: space.id }, human(owner))).resolves.toMatchObject({ reason: { key: 'space.current' } })
    const restored = await act('restoreSpace', { id }, human(owner))
    expect(restored.ok).toBe(true)
    // Deleting the current Space succeeds when another active Space exists.
    const currentDeleted = await act('deleteSpace', { id: space.id }, human(owner))
    expect(currentDeleted.ok).toBe(true)
    expect((await undo(currentDeleted, human(owner))).ok).toBe(true)
    expect((await undo(restored, human(owner))).ok).toBe(true)
    await registry.setMember(id, 'ask', 'member')
    await act('restoreSpace', { id }, human(owner))
    await expect(act('deleteSpace', { id }, agent('ask'))).resolves.toMatchObject({ ok: false, status: 'pending' })
  })
})
