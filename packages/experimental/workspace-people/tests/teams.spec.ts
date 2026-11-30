/** Team, role, and assignment actions and the kinds they change. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RoleId, OrgRoleNotFound } from '@moonweaveai/dsh-experimental-org'
import { EntityId } from '@moonweaveai/dsh-experimental-workspace-domain'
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
const idOf = (result: { ok: boolean }): string => (result as { value: string }).value

describe('teams', () => {
  it('creates a team with an owner, renames it, and undoes each step', async () => {
    const { act, undo, domain, human, owner, member, changes } = await fixture()
    const created = await act('createTeam', { name: 'Platform', owner: member }, human(owner))
    expect(created.ok).toBe(true)
    const id = idOf(created)
    expect(domain.get('team', EntityId(id), human(owner))).toMatchObject({ name: 'Platform', owner: member })
    expect(changes.at(-1)?.patches.map(patch => patch.kind).toSorted()).toEqual(['person', 'team'])
    const renamed = await act('renameTeam', { id, name: 'Core' }, human(owner))
    expect(renamed.ok).toBe(true)
    expect(domain.get('team', EntityId(id), human(owner))).toMatchObject({ name: 'Core' })
    expect((await undo(renamed, human(owner))).ok).toBe(true)
    expect(domain.get('team', EntityId(id), human(owner))).toMatchObject({ name: 'Platform' })
    expect(domain.query('team', {}, human(owner)).items).toHaveLength(1)
    expect(domain.query('team', { limit: 1 }, human(owner)).nextCursor).toBeNull()
    await expect(act('createTeam', { name: 'platform' }, human(owner))).resolves.toMatchObject({ reason: { key: 'team.name-taken' } })
    await expect(act('createTeam', { name: 'X', owner: 'ghost' }, human(owner))).resolves.toMatchObject({ reason: { key: 'person.not-found' } })
    await expect(act('createTeam', { name: 'Y' }, human(member))).resolves.toMatchObject({ reason: { key: 'people.manager-only' } })
    await expect(act('renameTeam', { id: 'none', name: 'Z' }, human(owner))).resolves.toMatchObject({ reason: { key: 'team.not-found' } })
    await expect(act('renameTeam', { id, name: 'PLATFORM' }, human(owner))).resolves.toMatchObject({ ok: true })
    const second = await act('createTeam', { name: 'Support' }, human(owner))
    await expect(act('renameTeam', { id: idOf(second), name: 'platform' }, human(owner))).resolves.toMatchObject({ reason: { key: 'team.name-taken' } })
  })

  it('creating a team is undone by deleting it, and deleting is undone by restoring with its owner', async () => {
    const { act, undo, domain, human, owner, member, changes } = await fixture()
    const created = await act('createTeam', { name: 'Ops' }, human(owner))
    expect((await undo(created, human(owner))).ok).toBe(true)
    expect(domain.query('team', {}, human(owner)).items).toHaveLength(0)
    const second = await act('createTeam', { name: 'Ops', owner: member }, human(owner))
    const id = idOf(second)
    const deleted = await act('deleteTeam', { id }, human(owner))
    expect(deleted.ok).toBe(true)
    expect(changes.at(-1)?.patches[0]).toMatchObject({ kind: 'team', op: 'drop' })
    expect(domain.get('team', EntityId(id), human(owner))).toBeUndefined()
    expect((await undo(deleted, human(owner))).ok).toBe(true)
    expect(domain.get('team', EntityId(id), human(owner))).toMatchObject({ owner: member })
    await expect(act('restoreTeam', { id }, human(owner))).resolves.toMatchObject({ reason: { key: 'team.not-deleted' } })
    await expect(act('deleteTeam', { id, mergeInto: 'x' }, human(owner))).resolves.toMatchObject({ reason: { key: 'team.merge-unsupported' } })
    await act('createRole', { name: 'Lead', team: id }, human(owner))
    await expect(act('deleteTeam', { id }, human(owner))).resolves.toMatchObject({ reason: { key: 'team.has-roles', params: { count: 1 } } })
    const bare = await act('createTeam', { name: 'Bare' }, human(owner))
    const bareDeleted = await act('deleteTeam', { id: idOf(bare) }, human(owner))
    expect(bareDeleted.ok).toBe(true)
    expect((await undo(bareDeleted, human(owner))).ok).toBe(true)
  })

  it('sets and clears the team owner with undo', async () => {
    const { act, undo, domain, human, owner, member, admin } = await fixture()
    const id = idOf(await act('createTeam', { name: 'Ops' }, human(owner)))
    const set = await act('setTeamOwner', { id, owner: member }, human(owner))
    expect(set.ok).toBe(true)
    expect(domain.get('team', EntityId(id), human(owner))).toMatchObject({ owner: member })
    const handoff = await act('setTeamOwner', { id, owner: 'ask' }, human(owner))
    expect(handoff.ok).toBe(true)
    expect(domain.get('team', EntityId(id), human(owner))).toMatchObject({ owner: 'ask' })
    expect((await undo(handoff, human(owner))).ok).toBe(true)
    expect(domain.get('team', EntityId(id), human(owner))).toMatchObject({ owner: member })
    const cleared = await act('setTeamOwner', { id, owner: null }, human(owner))
    expect(cleared.ok).toBe(true)
    expect(domain.get('team', EntityId(id), human(owner))).not.toHaveProperty('owner')
    await expect(act('setTeamOwner', { id, owner: admin }, human(owner))).resolves.toMatchObject({ ok: true })
    await expect(act('setTeamOwner', { id, owner: 'ghost' }, human(owner))).resolves.toMatchObject({ reason: { key: 'person.not-found' } })
  })

  it('refuses to hand a retired agent a role', async () => {
    const { act, human, owner, residents } = await fixture()
    residents.get('ask')!.state = 'archived'
    const id = idOf(await act('createTeam', { name: 'Ops' }, human(owner)))
    await expect(act('setTeamOwner', { id, owner: 'ask' }, human(owner))).resolves.toMatchObject({ reason: { key: 'person.not-found' } })
    residents.get('ask')!.charter.personaPage.spaceId = 'elsewhere'
    residents.get('full')!.charter.personaPage.spaceId = 'elsewhere'
    await expect(act('setTeamOwner', { id, owner: 'full' }, human(owner))).resolves.toMatchObject({ reason: { key: 'person.not-found' } })
  })
})

describe('roles', () => {
  it('creates, updates, assigns, and lists roles without the coordinator role', async () => {
    const { act, undo, domain, human, owner, member, changes } = await fixture()
    const team = idOf(await act('createTeam', { name: 'Ops', owner: member }, human(owner)))
    const created = await act('createRole', { name: 'Analyst', team, holder: owner, desc: 'Analyzes' }, human(owner))
    expect(created.ok).toBe(true)
    const role = idOf(created)
    expect(domain.get('role', EntityId(role), human(owner))).toMatchObject({ name: 'Analyst', team, desc: 'Analyzes', holder: owner })
    expect(domain.get('person', EntityId(owner), human(owner))).toMatchObject({ roleId: role })
    expect(domain.query('role', {}, human(owner)).items.map(item => item.id)).toEqual([role])
    expect(domain.query('role', { limit: 1 }, human(owner)).nextCursor).toBeNull()
    expect(changes.at(-1)?.patches.map(patch => patch.kind).toSorted()).toEqual(['person', 'role'])
    const coordinator = domain.get('team', EntityId(team), human(owner))!['coordinatorRole'] as string
    expect(domain.get('role', EntityId(coordinator), human(owner))).toBeUndefined()
    expect(domain.get('role', EntityId('missing'), human(owner))).toBeUndefined()
    await expect(act('updateRole', { id: coordinator, patch: { name: 'X' } }, human(owner))).resolves.toMatchObject({ reason: { key: 'role.not-found' } })

    const updated = await act('updateRole', { id: role, patch: { name: 'Senior', desc: '' } }, human(owner))
    expect(updated.ok).toBe(true)
    expect(domain.get('role', EntityId(role), human(owner))).toMatchObject({ name: 'Senior', desc: 'Senior' })
    expect((await undo(updated, human(owner))).ok).toBe(true)
    expect(domain.get('role', EntityId(role), human(owner))).toMatchObject({ name: 'Analyst', desc: 'Analyzes' })
    await expect(act('updateRole', { id: role, patch: { team: 'other' } }, human(owner))).resolves.toMatchObject({ reason: { key: 'role.move-unsupported' } })
    await expect(act('updateRole', { id: role, patch: { team } }, human(owner))).resolves.toMatchObject({ ok: true })
    await expect(act('updateRole', { id: role, patch: {} }, human(owner))).resolves.toMatchObject({ ok: true })

    const assigned = await act('assignRole', { role, holder: member }, human(owner))
    expect(assigned.ok).toBe(true)
    expect(domain.get('role', EntityId(role), human(owner))).toMatchObject({ holder: member })
    expect(domain.get('person', EntityId(owner), human(owner))).not.toHaveProperty('roleId')
    expect((await undo(assigned, human(owner))).ok).toBe(true)
    expect(domain.get('role', EntityId(role), human(owner))).toMatchObject({ holder: owner })
    const vacated = await act('assignRole', { role, holder: null }, human(owner))
    expect(vacated.ok).toBe(true)
    expect(domain.get('role', EntityId(role), human(owner))).not.toHaveProperty('holder')
    await expect(act('assignRole', { role, holder: null }, human(owner))).resolves.toMatchObject({ ok: true })
    await expect(act('createRole', { name: 'X', team: 'none' }, human(owner))).resolves.toMatchObject({ reason: { key: 'team.not-found' } })
    await expect(act('createRole', { name: 'X', team, holder: 'ghost' }, human(owner))).resolves.toMatchObject({ reason: { key: 'person.not-found' } })
    await expect(act('createRole', { name: 'Plain', team }, human(owner))).resolves.toMatchObject({ ok: true })
  })

  it('clears the owner of a team that has none', async () => {
    const { act, human, owner } = await fixture()
    const id = idOf(await act('createTeam', { name: 'Ops' }, human(owner)))
    await expect(act('setTeamOwner', { id, owner: null }, human(owner))).resolves.toMatchObject({ ok: true })
  })

  it('reports an organization refusal as an invalid result', async () => {
    const { act, ctx, human, owner } = await fixture()
    const id = idOf(await act('createTeam', { name: 'Ops' }, human(owner)))
    vi.spyOn(ctx.org, 'updateCircle').mockRejectedValue(new OrgRoleNotFound(RoleId('gone')))
    await expect(act('renameTeam', { id, name: 'Platform' }, human(owner))).resolves.toMatchObject({
      status: 'invalid', reason: { key: 'error.org.role-not-found' },
    })
  })

  it('serves a nested team with its parent', async () => {
    const { ctx, domain, human, owner, act } = await fixture()
    const parent = idOf(await act('createTeam', { name: 'Ops' }, human(owner)))
    const child = await ctx.org.createCircle({ name: 'Night', purpose: 'Night shift', domains: [], parent: ctx.org.circles().find(row => row.id === parent)!.id })
    expect(domain.get('team', EntityId(child.id), human(owner))).toMatchObject({ parent })
  })
})
