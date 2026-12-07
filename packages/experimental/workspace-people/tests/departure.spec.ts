/** Departure of a retired agent or a removed member: what they hold, the in-use stop, and the hand-over. */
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

interface FakeObjective { id: string; spaceId: string; owner: { kind: string; principal?: string; resident?: string }; archived?: true }

function mountObjectives(host: Host, rows: FakeObjective[]) {
  const updateObjective = vi.fn((id: string, patch: { owner: FakeObjective['owner'] }) => {
    rows.find(row => row.id === id)!.owner = patch.owner
    return Promise.resolve(undefined)
  })
  host.ctx.provide('objectives', { objectives: () => rows, updateObjective } as never)
  return { rows, updateObjective }
}

describe('retireAgent departure', () => {
  it('stops with the bindings an agent still holds, and a forced retire hands over and ends the role', async () => {
    const host = await fixture()
    const { act, human, owner, member, ctx, domain, changes, allowances, space } = host
    const objectives = mountObjectives(host, [
      { id: 'o-1', spaceId: space.id, owner: { kind: 'agent', resident: 'ask' } },
      { id: 'o-2', spaceId: space.id, owner: { kind: 'agent', resident: 'ask' }, archived: true },
      { id: 'o-3', spaceId: space.id, owner: { kind: 'circle' } },
      { id: 'o-4', spaceId: space.id, owner: { kind: 'human', principal: member } },
      { id: 'o-other-space', spaceId: 'space-other', owner: { kind: 'agent', resident: 'ask' } },
    ])
    const listAutomations = vi.fn((scope?: string) => [
      { id: 'a-1', scopePage: space.id, authorizer: 'ask', enabled: true },
      { id: 'a-2', scopePage: space.id, authorizer: 'ask', enabled: false },
      { id: 'a-3', scopePage: space.id, authorizer: 'full', enabled: true },
      { id: 'a-other', scopePage: 'space-other', authorizer: 'ask', enabled: true },
    ].filter(rule => scope === undefined || rule.scopePage === scope))
    ctx.provide('automations', { list: listAutomations } as never)
    allowances.set('al-1', { id: 'al-1', residentId: 'ask' } as never)
    allowances.set('al-2', { id: 'al-2', residentId: 'full' } as never)
    const team = idOf(await act('createTeam', { name: 'Ops', owner: 'ask' }, human(owner)))
    const role = idOf(await act('createRole', { name: 'Analyst', team, holder: 'ask' }, human(owner)))
    const stopped = await act('retireAgent', { id: 'ask' }, human(owner))
    expect(listAutomations).toHaveBeenCalledWith(space.id)
    expect(stopped).toMatchObject({ ok: false, status: 'in-use' })
    expect(!stopped.ok && stopped.status === 'in-use' ? stopped.bindings.map(binding => binding.kind).toSorted() : [])
      .toEqual(['allowance', 'automation', 'objective', 'role', 'team'])
    const done = await act('retireAgent', { id: 'ask', reassignTo: member }, human(owner), true)
    expect(done.ok).toBe(true)
    expect(objectives.updateObjective).toHaveBeenCalledWith('o-1', { owner: { kind: 'human', principal: member } })
    expect(objectives.updateObjective).toHaveBeenCalledTimes(1)
    expect(domain.get('role', EntityId(role), human(owner))).not.toHaveProperty('holder')
    expect(domain.get('team', EntityId(team), human(owner))).not.toHaveProperty('owner')
    expect(changes.at(-1)?.patches.map(patch => patch.kind).toSorted()).toEqual(['person', 'role', 'team'])
  })

  it('does not list objectives as bindings when a recipient takes them, and refuses a self hand-over', async () => {
    const host = await fixture()
    const { act, human, owner, member, space } = host
    mountObjectives(host, [{ id: 'o-1', spaceId: space.id, owner: { kind: 'agent', resident: 'ask' } }])
    await expect(act('retireAgent', { id: 'ask', reassignTo: member }, human(owner))).resolves.toMatchObject({ ok: true })
    const second = await act('retireAgent', { id: 'full', reassignTo: 'full' }, human(owner))
    expect(second).toMatchObject({ reason: { key: 'person.reassign-self' } })
    await expect(act('retireAgent', { id: 'full', reassignTo: null }, human(owner))).resolves.toMatchObject({ ok: true })
  })

  it('works without the optional services mounted', async () => {
    const { act, human, owner } = await fixture()
    await expect(act('retireAgent', { id: 'ask' }, human(owner))).resolves.toMatchObject({ ok: true })
  })
})

describe('removeMember departure', () => {
  it('vacates the member roles, hands objectives to the actor by default, and lists them as bindings', async () => {
    const host = await fixture()
    const { act, human, owner, member, domain, changes, space } = host
    const objectives = mountObjectives(host, [{ id: 'o-1', spaceId: space.id, owner: { kind: 'human', principal: member } }])
    const team = idOf(await act('createTeam', { name: 'Ops', owner: member }, human(owner)))
    const role = idOf(await act('createRole', { name: 'Analyst', team, holder: member }, human(owner)))
    const stopped = await act('removeMember', { id: member }, human(owner))
    expect(stopped).toMatchObject({ ok: false, status: 'in-use' })
    expect(!stopped.ok && stopped.status === 'in-use' ? stopped.bindings.map(binding => binding.kind).toSorted() : []).toEqual(['objective', 'role', 'team'])
    const removed = await act('removeMember', { id: member }, human(owner), true)
    expect(removed.ok).toBe(true)
    expect(objectives.updateObjective).toHaveBeenCalledWith('o-1', { owner: { kind: 'human', principal: owner } })
    expect(domain.get('role', EntityId(role), human(owner))).not.toHaveProperty('holder')
    expect(changes.at(-1)?.patches.map(patch => `${patch.kind}:${patch.op}`).toSorted()).toEqual(['person:put', 'role:put', 'team:put'])
  })

  it('hands off specific holdings and undoes only the exact transferred items', async () => {
    const host = await fixture()
    const { act, undo, human, owner, member, admin, domain } = host
    const teamA = (await act('createTeam', { name: 'Alpha', owner: member }, human(owner))) as { value: string }
    const roleA = (await act('createRole', { name: 'Builder', team: teamA.value, holder: member }, human(owner))) as { value: string }
    const roleB = (await act('createRole', { name: 'Reviewer', team: teamA.value, holder: admin }, human(owner))) as { value: string }
    const handed = await act('handoff', { from: member, to: admin }, human(owner))
    expect(handed.ok).toBe(true)
    expect(domain.get('role', EntityId(roleA.value), human(owner))).toMatchObject({ holder: admin })
    expect(domain.get('role', EntityId(roleB.value), human(owner))).toMatchObject({ holder: admin })
    expect((await undo(handed, human(owner))).ok).toBe(true)
    expect(domain.get('role', EntityId(roleA.value), human(owner))).toMatchObject({ holder: member })
    expect(domain.get('role', EntityId(roleB.value), human(owner))).toMatchObject({ holder: admin })
  })

  it('hands objectives to a named person instead of the actor', async () => {
    const host = await fixture()
    const { act, human, owner, member, admin, space } = host
    const objectives = mountObjectives(host, [{ id: 'o-1', spaceId: space.id, owner: { kind: 'human', principal: member } }])
    await expect(act('removeMember', { id: member, reassignTo: admin }, human(owner))).resolves.toMatchObject({ ok: true })
    expect(objectives.updateObjective).toHaveBeenCalledWith('o-1', { owner: { kind: 'human', principal: admin } })
    await expect(act('removeMember', { id: admin, reassignTo: admin }, human(owner))).resolves.toMatchObject({ reason: { key: 'person.reassign-self' } })
  })

  it('removes a member who holds nothing without the optional services', async () => {
    const { act, human, owner, guest } = await fixture()
    await expect(act('removeMember', { id: guest }, human(owner))).resolves.toMatchObject({ ok: true })
  })
})
