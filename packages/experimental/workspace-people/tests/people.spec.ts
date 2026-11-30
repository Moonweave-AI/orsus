/** Member and agent actions of the people area. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EntityId } from '@moonweaveai/dsh-experimental-workspace-domain'
import { setup, type Host } from './harness.ts'

const hosts: Host[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  for (const host of hosts.splice(0).reverse()) await host.ctx.fiber.dispose()
})
async function fixture(options: { defaultAgentModel?: string } = {}) {
  const host = await setup(options)
  hosts.push(host)
  return host
}

describe('person kind', () => {
  it('lists members and agents of the Space and filters by kind', async () => {
    const { domain, human, owner, member, guest } = await fixture()
    const all = domain.query('person', {}, human(owner))
    expect(all.items.map(item => [item['kind'], item['name']])).toEqual(expect.arrayContaining([['human', 'Ada'], ['human', 'Bo'], ['agent', 'Ask'], ['agent', 'Full']]))
    expect(domain.query('person', { where: { kind: 'agent' } }, human(owner)).items.every(item => item['kind'] === 'agent')).toBe(true)
    expect(domain.query('person', { where: { kind: 'human' } }, human(owner)).items.every(item => item['kind'] === 'human')).toBe(true)
    expect(domain.get('person', EntityId(member), human(owner))).toMatchObject({ name: 'Bo', role: 'member', admin: false })
    expect(domain.get('person', EntityId(guest), human(owner))).toMatchObject({ role: 'viewer' })
    expect(domain.get('person', EntityId(owner), human(owner))).toMatchObject({ role: 'admin', admin: true, spaceRole: 'owner' })
    expect(domain.get('person', EntityId('ask'), human(owner))).toMatchObject({ kind: 'agent', status: 'active', perms: { todo: 'write' }, model: 'mock/mock' })
    expect(domain.get('person', EntityId('nobody'), human(owner))).toBeUndefined()
    const paged = domain.query('person', { limit: 2 }, human(owner))
    expect(paged.items).toHaveLength(2)
    expect(paged.nextCursor).not.toBeNull()
    const rest = domain.query('person', { cursor: paged.nextCursor! }, human(owner))
    expect(rest.items.length).toBeGreaterThan(0)
  })

  it('does not serve a person of another Space', async () => {
    const { domain, human, owner, residents, registry } = await fixture()
    const other = await registry.createSpace('Other')
    residents.get('ask')!.charter.personaPage.spaceId = other.id
    expect(domain.get('person', EntityId('ask'), human(owner))).toBeUndefined()
  })
})

describe('agent waiting', () => {
  it('lists the open answers an agent waits for and ignores acknowledgements and closed items', async () => {
    const { domain, human, owner, member, inbox } = await fixture()
    const post = (kind: string, title: string, to: string[], resident = 'ask') => inbox.post({ kind, title, to, from: { kind: 'agent', resident } } as never)
    await post('approval', 'Run the deploy', [owner, member])
    await post('proposal', 'Ship v2', [owner])
    const decided = await post('question', 'Which region?', [owner])
    await post('brief', 'Daily summary', [owner])
    await post('approval', 'Other agent', [owner], 'full')
    await inbox.decide(decided.id, 'done')
    const waiting = domain.get('person', EntityId('ask'), human(owner))?.['waiting']
    expect(waiting).toEqual([
      { id: 'item-1', title: 'Run the deploy', at: 1 },
      { id: 'item-2', title: 'Ship v2', at: 1 },
    ])
    expect(domain.get('person', EntityId('full'), human(owner))?.['waiting']).toHaveLength(1)
    expect(domain.get('person', EntityId(owner), human(owner))?.['waiting']).toBeUndefined()
  })
})

describe('agent actions', () => {
  it('creates an agent as a manager and undoes it by retiring', async () => {
    const { act, undo, human, owner, lifecycle, residents, changes } = await fixture()
    const result = await act('createAgent', { name: 'Nova', prompt: 'Help', perms: { todo: 'write', web: 'ask', agents: 'read', gone: 'off' } }, human(owner))
    expect(result).toMatchObject({ ok: true, value: 'agent-3' })
    expect(lifecycle.create).toHaveBeenCalledWith(expect.objectContaining({ name: 'Nova', model: 'mock/default', systemPrompt: 'Help', pluginPermissions: { todo: 'write', web: 'ask' } }))
    expect(changes.at(-1)?.patches[0]).toMatchObject({ kind: 'person', id: 'agent-3', op: 'put' })
    expect((await undo(result, human(owner))).ok).toBe(true)
    expect(residents.get('agent-3')?.state).toBe('archived')
  })

  it('refuses invalid creations', async () => {
    const { act, human, owner, member } = await fixture({ defaultAgentModel: '' })
    await expect(act('createAgent', { name: 'Nova' }, human(owner))).resolves.toMatchObject({ status: 'invalid', reason: { key: 'agent.model-required' } })
    await expect(act('createAgent', { name: ' ask ', model: 'm/x' }, human(owner))).resolves.toMatchObject({ status: 'invalid', reason: { key: 'agent.name-taken' } })
    await expect(act('createAgent', { name: 'Nova', model: 'm/x', id: 'nova' }, human(owner))).resolves.toMatchObject({ status: 'invalid', reason: { key: 'person.field-unsupported', params: { fields: 'id' } } })
    await expect(act('createAgent', { name: 'Nova', model: 'm/x' }, human(member))).resolves.toMatchObject({ status: 'invalid', reason: { key: 'people.manager-only' } })
    await expect(act('createAgent', { name: '' }, human(owner))).resolves.toMatchObject({ status: 'invalid' })
  })

  it('renames, updates, and sets access with undo', async () => {
    const { act, undo, human, owner, residents } = await fixture()
    const renamed = await act('renameAgent', { id: 'ask', name: 'Atlas' }, human(owner))
    expect(renamed.ok).toBe(true)
    expect(residents.get('ask')?.name).toBe('Atlas')
    expect((await undo(renamed, human(owner))).ok).toBe(true)
    expect(residents.get('ask')?.name).toBe('Ask')
    await expect(act('renameAgent', { id: 'ask', name: 'full' }, human(owner))).resolves.toMatchObject({ reason: { key: 'agent.name-taken' } })
    await expect(act('renameAgent', { id: 'missing', name: 'x' }, human(owner))).resolves.toMatchObject({ reason: { key: 'person.not-found' } })

    const updated = await act('updateAgent', { id: 'ask', patch: { model: 'm/next', prompt: 'Be brief', name: 'Atlas' } }, human(owner))
    expect(updated.ok).toBe(true)
    expect(residents.get('ask')?.charter.capabilities?.model).toBe('m/next')
    expect((await undo(updated, human(owner))).ok).toBe(true)
    expect(residents.get('ask')?.charter.capabilities?.model).toBe('mock/mock')
    await expect(act('updateAgent', { id: 'ask', patch: { roleId: 'x', paused: true } }, human(owner))).resolves.toMatchObject({ reason: { key: 'person.field-unsupported', params: { fields: 'roleId,paused' } } })
    await expect(act('updateAgent', { id: 'ask', patch: { name: 'Full' } }, human(owner))).resolves.toMatchObject({ reason: { key: 'agent.name-taken' } })
    const noop = await act('updateAgent', { id: 'ask', patch: {} }, human(owner))
    expect(noop.ok).toBe(true)

    const access = await act('setAccess', { agent: 'ask', plugin: 'web', level: 'ask' }, human(owner))
    expect(access.ok).toBe(true)
    expect(residents.get('ask')?.charter.capabilities?.pluginPermissions).toEqual({ todo: 'write', web: 'ask' })
    expect((await undo(access, human(owner))).ok).toBe(true)
    expect(residents.get('ask')?.charter.capabilities?.pluginPermissions).toEqual({ todo: 'write' })
    const off = await act('setAccess', { agent: 'ask', plugin: 'todo', level: 'off' }, human(owner))
    expect(off.ok).toBe(true)
    expect(residents.get('ask')?.charter.capabilities?.pluginPermissions).toEqual({})
    await expect(act('setAccess', { agent: 'ask', plugin: 'agents', level: 'read' }, human(owner))).resolves.toMatchObject({ reason: { key: 'person.field-unsupported' } })
  })

  it('retires and restores agents and refuses repeats', async () => {
    const { act, undo, human, owner, residents } = await fixture()
    const retired = await act('retireAgent', { id: 'ask' }, human(owner))
    expect(retired.ok).toBe(true)
    expect(residents.get('ask')?.state).toBe('archived')
    await expect(act('retireAgent', { id: 'ask' }, human(owner))).resolves.toMatchObject({ reason: { key: 'agent.already-retired' } })
    expect((await undo(retired, human(owner))).ok).toBe(true)
    await expect(act('restoreAgent', { id: 'ask' }, human(owner))).resolves.toMatchObject({ reason: { key: 'agent.not-retired' } })
    const again = await act('retireAgent', { id: 'ask' }, human(owner))
    expect(again.ok).toBe(true)
    const restored = await act('restoreAgent', { id: 'ask' }, human(owner))
    expect(restored.ok).toBe(true)
    expect((await undo(restored, human(owner))).ok).toBe(true)
    expect(residents.get('ask')?.state).toBe('archived')
  })

  it('lets an agent act on its own authority: sensitive actions ask unless the agent is Full', async () => {
    const { act, human, agent, owner, lifecycle, residents } = await fixture()
    const asked = await act('retireAgent', { id: 'full' }, agent('ask'))
    expect(asked).toMatchObject({ ok: false, status: 'pending' })
    const direct = await act('retireAgent', { id: 'ask' }, agent('full'))
    expect(direct.ok).toBe(true)
    expect(lifecycle.archive).toHaveBeenCalledWith('ask')
    residents.get('ask')!.state = 'active'
    const created = await act('createAgent', { name: 'Child', model: 'm/x', roleId: 'ignored' }, agent('ask'))
    expect(created.ok).toBe(true)
    await act('renameAgent', { id: 'full', name: 'Fuller' }, agent('ask'))
    await act('restoreAgent', { id: 'ask' }, human(owner))
  })
})

describe('agent actors and failures', () => {
  it('runs every lifecycle call under an agent that acts without asking', async () => {
    const { act, agent, human, owner, lifecycle, residents } = await fixture()
    const full = agent('full')
    await expect(act('setAccess', { agent: 'full', plugin: 'web', level: 'read' }, human(owner))).resolves.toMatchObject({ ok: true })
    await expect(act('renameAgent', { id: 'ask', name: 'Atlas' }, full)).resolves.toMatchObject({ ok: true })
    await expect(act('updateAgent', { id: 'ask', patch: { model: 'm/x' } }, full)).resolves.toMatchObject({ ok: true })
    await expect(act('setAccess', { agent: 'ask', plugin: 'web', level: 'read' }, full)).resolves.toMatchObject({ ok: true })
    await expect(act('retireAgent', { id: 'ask' }, full)).resolves.toMatchObject({ ok: true })
    await expect(act('restoreAgent', { id: 'ask' }, full)).resolves.toMatchObject({ ok: true })
    await expect(act('createAgent', { name: 'Kid', model: 'm/x', roleId: 'r' }, full)).resolves.toMatchObject({ ok: true })
    expect(lifecycle.create).toHaveBeenCalledWith(expect.not.objectContaining({ roleId: 'r' }))
    expect(residents.get('ask')?.state).toBe('active')
  })

  it('reports lifecycle refusals as invalid results and rethrows other failures', async () => {
    const { act, human, owner, lifecycle } = await fixture()
    lifecycle.archive.mockRejectedValueOnce(Object.assign(new Error('not allowed'), { isDSHRemoteError: true, code: 'resident-profile/forbidden' }))
    await expect(act('retireAgent', { id: 'ask' }, human(owner))).resolves.toMatchObject({ status: 'invalid', reason: { key: 'error.resident-profile/forbidden', params: { detail: 'not allowed' } } })
    lifecycle.archive.mockRejectedValueOnce(Object.assign({ isDSHRemoteError: true, code: 'resident-profile/not-found' }))
    await expect(act('retireAgent', { id: 'ask' }, human(owner))).resolves.toMatchObject({ status: 'invalid', reason: { key: 'error.resident-profile/not-found', params: { detail: 'resident-profile/not-found' } } })
    lifecycle.archive.mockRejectedValueOnce(new Error('disk on fire'))
    await expect(act('retireAgent', { id: 'ask' }, human(owner))).rejects.toThrow('disk on fire')
  })

  it('shows an agent stored without a capability selection', async () => {
    const { residents, domain, human, owner } = await fixture()
    delete residents.get('ask')!.charter.capabilities
    const entity = domain.get('person', EntityId('ask'), human(owner))!
    expect(entity).toMatchObject({ perms: {} })
    expect(entity).not.toHaveProperty('model')
  })
})

describe('member actions', () => {
  it('invites a member with a temporary password and refuses agents', async () => {
    const { act, undo, human, owner, agent, domain, registry, space } = await fixture()
    const invited = await act('inviteMember', { email: 'New@Example.com', name: 'Newt' }, human(owner))
    expect(invited.ok && (invited.value as { tempPassword: string }).tempPassword.length).toBeGreaterThan(8)
    const id = invited.ok ? (invited.value as { id: string }).id : ''
    expect(domain.get('person', EntityId(id), human(owner))).toMatchObject({ name: 'Newt', role: 'member', status: 'invited', email: 'new@example.com' })
    expect((await undo(invited, human(owner))).ok).toBe(true)
    expect(domain.get('person', EntityId(id), human(owner))).toBeUndefined()
    expect(registry.listMembers(space.id).some(row => row.principalId === id)).toBe(false)
    await expect(act('inviteMember', { email: 'not-an-email' }, human(owner))).resolves.toMatchObject({ status: 'invalid' })
    await expect(act('inviteMember', { email: 'newt@example.com', id: 'x' }, human(owner))).resolves.toMatchObject({ reason: { key: 'person.field-unsupported' } })
    const second = await act('inviteMember', { email: 'second@example.com' }, human(owner))
    expect(second).toMatchObject({ ok: true })
    const duplicate = await act('inviteMember', { email: 'second@example.com' }, human(owner))
    expect(duplicate).toMatchObject({ status: 'invalid', reason: { key: 'error.space.not-member' } })
    await expect(act('inviteMember', { email: 'third@example.com' }, agent('full'))).resolves.toMatchObject({ reason: { key: 'people.human-only' } })
    await expect(act('removeMember', { id: owner }, agent('full'))).resolves.toMatchObject({ reason: { key: 'people.human-only' } })
  })

  it('accepts an invitation as the invited member or a manager, once', async () => {
    const { act, human, owner, member, domain, changes, space } = await fixture()
    const invite = async (email: string) => {
      const result = await act('inviteMember', { email }, human(owner))
      return result.ok ? (result.value as { id: string }).id : ''
    }
    const first = await invite('a@example.com')
    const second = await invite('b@example.com')
    await expect(act('acceptInvite', { id: first }, human(member))).resolves.toMatchObject({ reason: { key: 'people.manager-only' } })
    await expect(act('acceptInvite', { id: first }, { kind: 'agent', id: 'full', spaceId: space.id })).resolves.toMatchObject({ reason: { key: 'people.human-only' } })
    await expect(act('acceptInvite', { id: 'ghost' }, human(owner))).resolves.toMatchObject({ reason: { key: 'person.not-found' } })
    await expect(act('acceptInvite', { id: member }, human(owner))).resolves.toMatchObject({ reason: { key: 'invite.not-pending' } })
    const byManager = await act('acceptInvite', { id: first }, human(owner))
    expect(byManager.ok).toBe(true)
    expect(changes.at(-1)?.patches[0]).toMatchObject({ kind: 'person', op: 'put' })
    expect(domain.get('person', EntityId(first), human(owner))).toMatchObject({ status: 'active', email: 'a@example.com' })
    await expect(act('acceptInvite', { id: first }, human(owner))).resolves.toMatchObject({ reason: { key: 'invite.not-pending' } })
    const bySelf = await act('acceptInvite', { id: second }, human(second))
    expect(bySelf.ok).toBe(true)
    const third = await invite('c@example.com')
    await expect(act('removeMember', { id: third }, human(owner))).resolves.toMatchObject({ ok: true })
    expect(domain.get('person', EntityId(third), human(owner))).toBeUndefined()
  })

  it('removes a member, updates a name, and sets a role', async () => {
    const { act, undo, human, owner, member, admin, domain, changes } = await fixture()
    const named = await act('updateMember', { id: member, patch: { name: 'Bobby' } }, human(owner))
    expect(named.ok).toBe(true)
    expect(domain.get('person', EntityId(member), human(owner))).toMatchObject({ name: 'Bobby' })
    expect((await undo(named, human(owner))).ok).toBe(true)
    expect(domain.get('person', EntityId(member), human(owner))).toMatchObject({ name: 'Bo' })
    expect((await act('updateMember', { id: member, patch: {} }, human(owner))).ok).toBe(true)
    await expect(act('updateMember', { id: member, patch: { roleId: 'x' } }, human(owner))).resolves.toMatchObject({ reason: { key: 'person.field-unsupported' } })
    await expect(act('updateMember', { id: 'ghost', patch: {} }, human(owner))).resolves.toMatchObject({ reason: { key: 'person.not-found' } })

    const promoted = await act('setMemberRole', { id: member, role: 'admin' }, human(owner))
    expect(promoted.ok).toBe(true)
    expect(domain.get('person', EntityId(member), human(owner))).toMatchObject({ role: 'admin', spaceRole: 'admin' })
    expect((await undo(promoted, human(owner))).ok).toBe(true)
    expect(domain.get('person', EntityId(member), human(owner))).toMatchObject({ spaceRole: 'member' })
    const demoted = await act('setMemberRole', { id: owner, role: 'viewer' }, human(owner))
    expect(demoted).toMatchObject({ status: 'invalid', reason: { key: 'error.space.forbidden' } })
    await expect(act('setMemberRole', { id: admin, role: 'viewer' }, human(admin))).resolves.toMatchObject({ status: 'invalid' })
    const viewer = await act('setMemberRole', { id: admin, role: 'viewer' }, human(owner))
    expect(viewer.ok).toBe(true)
    expect((await undo(viewer, human(owner))).ok).toBe(true)
    expect(domain.get('person', EntityId(admin), human(owner))).toMatchObject({ spaceRole: 'admin' })
    await expect(act('setMemberRole', { id: member, role: 'admin' }, { kind: 'agent', id: 'full', spaceId: human(owner).spaceId })).resolves.toMatchObject({ status: 'forbidden', reason: { key: 'settings.agent-change' } })

    const removed = await act('removeMember', { id: member }, human(owner))
    expect(removed.ok).toBe(true)
    expect(changes.at(-1)?.patches[0]).toMatchObject({ kind: 'person', id: member, op: 'drop' })
    expect(domain.get('person', EntityId(member), human(owner))).toBeUndefined()
    await expect(act('removeMember', { id: member, reassignTo: 'x' }, human(owner))).resolves.toMatchObject({ reason: { key: 'person.not-found' } })
    await expect(act('removeMember', { id: member }, human(owner))).resolves.toMatchObject({ reason: { key: 'person.not-found' } })
  })
})

describe('person paused and frozen flags', () => {
  it('reads the duty pause and freeze of an agent', async () => {
    const { ctx, domain, human, owner, frozen } = await fixture()
    ctx.provide('duties', { isPaused: (id: string) => id === 'full' } as never)
    frozen.value = true
    expect(domain.get('person', EntityId('full'), human(owner))).toMatchObject({ paused: true, frozen: false })
    expect(domain.get('person', EntityId('ask'), human(owner))).toMatchObject({ paused: false, frozen: true })
  })

  it('shows the role a member or an agent holds', async () => {
    const { act, domain, human, owner, member } = await fixture()
    const team = (await act('createTeam', { name: 'Ops' }, human(owner)) as { value: string }).value
    const human1 = await act('createRole', { name: 'Lead', team, holder: member }, human(owner))
    const agent1 = await act('createRole', { name: 'Scribe', team, holder: 'ask' }, human(owner))
    expect(domain.get('person', EntityId(member), human(owner))).toMatchObject({ roleId: (human1 as { value: string }).value })
    expect(domain.get('person', EntityId('ask'), human(owner))).toMatchObject({ roleId: (agent1 as { value: string }).value })
    expect(domain.get('person', EntityId('full'), human(owner))).not.toHaveProperty('roleId')
    expect(domain.get('person', EntityId(owner), human(owner))).not.toHaveProperty('roleId')
  })

  it('changes access of an agent stored without a capability selection', async () => {
    const { act, residents, human, owner } = await fixture()
    delete residents.get('ask')!.charter.capabilities
    await expect(act('setAccess', { agent: 'ask', plugin: 'web', level: 'ask' }, human(owner))).resolves.toMatchObject({ ok: true })
  })

  it('undoes a demotion of an owner to admin', async () => {
    const { act, undo, registry, space, domain, human, owner, member } = await fixture()
    await registry.setRole(space.id, owner, member, 'owner')
    const demoted = await act('setMemberRole', { id: member, role: 'admin' }, human(owner))
    expect(demoted.ok).toBe(true)
    expect((await undo(demoted, human(owner))).ok).toBe(true)
    expect(domain.get('person', EntityId(member), human(owner))).toMatchObject({ spaceRole: 'admin' })
  })
})

describe('profile fields', () => {
  const duty = { id: 'd-1', text: 'Triage the inbox', cadence: 'daily', on: true }

  it('stores about, avatar, title, and duties of an agent at creation and in updates, with undo', async () => {
    const { act, undo, domain, human, owner, lifecycle } = await fixture()
    const created = await act('createAgent', { name: 'Nova', about: 'Helps', avatar: 'N', title: 'Analyst', duties: [duty] }, human(owner))
    const id = (created as { value: string }).value
    expect(domain.get('person', EntityId(id), human(owner))).toMatchObject({ about: 'Helps', avatar: 'N', title: 'Analyst', duties: [duty] })
    const callsBefore = lifecycle.update.mock.calls.length
    const updated = await act('updateAgent', { id, patch: { about: 'Better', title: '', duties: [] } }, human(owner))
    expect(updated.ok).toBe(true)
    expect(lifecycle.update.mock.calls.length).toBe(callsBefore)
    const after = domain.get('person', EntityId(id), human(owner))!
    expect(after).toMatchObject({ about: 'Better', avatar: 'N' })
    expect(after).not.toHaveProperty('title')
    expect(after).not.toHaveProperty('duties')
    expect((await undo(updated, human(owner))).ok).toBe(true)
    expect(domain.get('person', EntityId(id), human(owner))).toMatchObject({ about: 'Helps', title: 'Analyst', duties: [duty] })
    const cleared = await act('updateAgent', { id, patch: { about: '', avatar: '', title: '', duties: [] } }, human(owner))
    expect(cleared.ok).toBe(true)
    const bare = domain.get('person', EntityId(id), human(owner))!
    for (const field of ['about', 'avatar', 'title', 'duties']) expect(bare).not.toHaveProperty(field)
    await expect(act('updateAgent', { id, patch: { prompt: 'Only the prompt' } }, human(owner))).resolves.toMatchObject({ ok: true })
    await expect(act('updateAgent', { id, patch: { avatar: 'x'.repeat(33) } }, human(owner))).resolves.toMatchObject({ status: 'invalid' })
  })

  it('stores title, avatar, and email of a member, with undo', async () => {
    const { act, undo, domain, human, owner, member } = await fixture()
    const set = await act('updateMember', { id: member, patch: { title: 'Lead', avatar: 'B', email: 'bo@example.com' } }, human(owner))
    expect(set.ok).toBe(true)
    expect(domain.get('person', EntityId(member), human(owner))).toMatchObject({ title: 'Lead', avatar: 'B', email: 'bo@example.com' })
    expect((await undo(set, human(owner))).ok).toBe(true)
    const bare = domain.get('person', EntityId(member), human(owner))!
    for (const field of ['title', 'avatar', 'email']) expect(bare).not.toHaveProperty(field)
    await expect(act('updateMember', { id: member, patch: { email: 'nope' } }, human(owner))).resolves.toMatchObject({ status: 'invalid' })
    await act('updateMember', { id: member, patch: { email: 'bo@example.com' } }, human(owner))
    await expect(act('updateMember', { id: member, patch: { email: '' } }, human(owner))).resolves.toMatchObject({ ok: true })
  })
})

describe('autonomy', () => {
  const FULL = { read: 4, 'write-domain': 4, task: 4, 'message-agent': 4, 'message-human': 4, 'external-send': 2, 'merge-deploy': 2, spend: 0, workforce: 3 }
  const ASK = { ...FULL, 'message-human': 2, workforce: 2 }

  it('sets an agent override to the full or ask vector, clears it to the default, and undoes each step', async () => {
    const { act, undo, domain, human, owner, residents, amendCharter } = await fixture()
    expect(domain.get('person', EntityId('ask'), human(owner))).toMatchObject({ autonomy: null })
    const full = await act('setAutonomy', { agent: 'ask', autonomy: 'full' }, human(owner))
    expect(full.ok).toBe(true)
    expect(residents.get('ask')!.charter.autonomy).toEqual(FULL)
    const auditArg = (amendCharter.mock.calls.at(-1) as readonly unknown[])[3] as { kind: string; principal: string; requestId: string }
    expect(auditArg).toMatchObject({ kind: 'human', principal: owner })
    expect(auditArg.requestId).toMatch(/^item-/)
    expect(domain.get('person', EntityId('ask'), human(owner))).toMatchObject({ autonomy: 'full' })
    expect((await undo(full, human(owner))).ok).toBe(true)
    expect(domain.get('person', EntityId('ask'), human(owner))).toMatchObject({ autonomy: null })
    expect(residents.get('ask')!.charter.autonomy).toEqual(ASK)
    const ask = await act('setAutonomy', { agent: 'ask', autonomy: 'ask' }, human(owner))
    expect(ask.ok).toBe(true)
    const calls = amendCharter.mock.calls.length
    await expect(act('setAutonomy', { agent: 'ask', autonomy: 'ask' }, human(owner))).resolves.toMatchObject({ ok: true })
    expect(amendCharter.mock.calls.length).toBe(calls)
    const inherited = await act('setAutonomy', { agent: 'ask', autonomy: null }, human(owner))
    expect(inherited.ok).toBe(true)
    expect(domain.get('person', EntityId('ask'), human(owner))).toMatchObject({ autonomy: null })
  })

  it('refuses agents, non managers, unknown and retired agents', async () => {
    const { act, human, agent, owner, member, residents } = await fixture()
    await expect(act('setAutonomy', { agent: 'ask', autonomy: 'full' }, agent('full'))).resolves.toMatchObject({ status: 'forbidden', reason: { key: 'settings.agent-change' } })
    await expect(act('setDefaultAutonomy', { autonomy: 'full' }, agent('full'))).resolves.toMatchObject({ status: 'forbidden', reason: { key: 'settings.agent-change' } })
    await expect(act('setAutonomy', { agent: 'ask', autonomy: 'full' }, human(member))).resolves.toMatchObject({ reason: { key: 'people.manager-only' } })
    await expect(act('setDefaultAutonomy', { autonomy: 'full' }, human(member))).resolves.toMatchObject({ reason: { key: 'people.manager-only' } })
    await expect(act('setAutonomy', { agent: 'ghost', autonomy: 'full' }, human(owner))).resolves.toMatchObject({ reason: { key: 'person.not-found' } })
    residents.get('ask')!.state = 'archived'
    await expect(act('setAutonomy', { agent: 'ask', autonomy: 'full' }, human(owner))).resolves.toMatchObject({ reason: { key: 'agent.is-retired' } })
  })

  it('moves every agent without an override when the workspace default changes, and undoes it', async () => {
    const { act, undo, domain, human, owner, residents, changes } = await fixture()
    await act('setAutonomy', { agent: 'full', autonomy: 'ask' }, human(owner))
    const changed = await act('setDefaultAutonomy', { autonomy: 'full' }, human(owner))
    expect(changed.ok).toBe(true)
    expect(residents.get('ask')!.charter.autonomy).toEqual(FULL)
    expect(residents.get('full')!.charter.autonomy).toEqual(ASK)
    expect(changes.at(-1)?.patches.map(patch => patch.id)).toEqual(['ask'])
    expect((await undo(changed, human(owner))).ok).toBe(true)
    expect(residents.get('ask')!.charter.autonomy).toEqual(ASK)
    expect(domain.get('person', EntityId('ask'), human(owner))).toMatchObject({ autonomy: null })
  })

  it('applies the workspace default to a created agent and an explicit choice over it', async () => {
    const { act, domain, human, owner, agent, residents } = await fixture()
    await act('setDefaultAutonomy', { autonomy: 'full' }, human(owner))
    const plain = (await act('createAgent', { name: 'Nova' }, human(owner))) as { value: string }
    expect(residents.get(plain.value)!.charter.autonomy).toEqual(FULL)
    expect(domain.get('person', EntityId(plain.value), human(owner))).toMatchObject({ autonomy: null })
    const chosen = (await act('createAgent', { name: 'Zed', autonomy: 'ask' }, human(owner))) as { value: string }
    expect(residents.get(chosen.value)!.charter.autonomy).toEqual(ASK)
    expect(domain.get('person', EntityId(chosen.value), human(owner))).toMatchObject({ autonomy: 'ask' })
    await expect(act('createAgent', { name: 'Kid', autonomy: 'full' }, agent('full'))).resolves.toMatchObject({ status: 'forbidden', reason: { key: 'access.exceed-creator' } })
    const byAgent = (await act('createAgent', { name: 'Kid' }, agent('full'))) as { value: string }
    expect(residents.get(byAgent.value)!.charter.autonomy).not.toEqual(FULL)
  })
})

describe('purge', () => {
  it('removes a retired agent from the person kind and leaves its journal, and restore brings it back', async () => {
    const { act, human, agent, owner, domain, changes } = await fixture()
    expect(await act('purge', { kind: 'person', id: 'ask' }, human(owner))).toMatchObject({ ok: false, reason: { key: 'purge.not-retired' } })
    await act('retireAgent', { id: 'ask' }, human(owner))
    const purged = await act('purge', { kind: 'person', id: 'ask' }, human(owner))
    expect(purged).toMatchObject({ ok: true, value: 'ask' })
    expect(purged).not.toHaveProperty('undo')
    expect(changes.at(-1)?.patches).toMatchObject([{ kind: 'person', id: 'ask', op: 'drop' }])
    expect(domain.get('person', EntityId('ask'), human(owner))).toBeUndefined()
    expect(domain.query('person', {}, human(owner)).items.map(item => item.id)).not.toContain('ask')
    expect(await act('purge', { kind: 'person', id: 'ask' }, human(owner))).toMatchObject({ reason: { key: 'person.not-found' } })
    expect(await act('restoreAgent', { id: 'ask' }, human(owner))).toMatchObject({ ok: true })
    expect(domain.get('person', EntityId('ask'), human(owner))).toMatchObject({ status: 'active' })
    expect(agent('ask').kind).toBe('agent')
  })

  it('refuses another area\'s kind, an unknown person, and a purge by a plain member, and asks for an agent', async () => {
    const { act, human, agent, owner, member } = await fixture()
    expect(await act('purge', { kind: 'doc', id: 'd' }, human(owner))).toMatchObject({ reason: { key: 'purge.kind-unsupported' } })
    expect(await act('purge', { kind: 'person', id: owner }, human(owner))).toMatchObject({ reason: { key: 'person.not-found' } })
    expect(await act('purge', { kind: 'person', id: 'ask' }, human(member))).toMatchObject({ reason: { key: 'people.manager-only' } })
    await act('retireAgent', { id: 'ask' }, human(owner))
    expect(await act('purge', { kind: 'person', id: 'ask' }, agent('full'))).toMatchObject({ ok: true })
  })

  it('forbids an agent from raising its own access or granting above its own level', async () => {
    const { act, agent, residents } = await fixture()
    await expect(act('setAccess', { agent: 'full', plugin: 'web', level: 'write' }, agent('full')))
      .resolves.toMatchObject({ ok: false, status: 'forbidden', reason: { key: 'access.raise-self' } })
    await expect(act('setAccess', { agent: 'ask', plugin: 'web', level: 'write' }, agent('full')))
      .resolves.toMatchObject({ ok: false, status: 'forbidden', reason: { key: 'access.exceed-creator' } })
    await expect(act('createAgent', { name: 'Over', perms: { web: 'write' } }, agent('full')))
      .resolves.toMatchObject({ ok: false, status: 'forbidden', reason: { key: 'access.exceed-creator' } })
    await expect(act('createAgent', { name: 'Within', perms: { todo: 'read', agents: 'read' } }, agent('full')))
      .resolves.toMatchObject({ ok: true })
    delete residents.get('full')!.charter.capabilities
    await expect(act('createAgent', { name: 'NoCap', perms: { web: 'read' } }, agent('full')))
      .resolves.toMatchObject({ ok: false, status: 'forbidden', reason: { key: 'access.exceed-creator' } })
  })
})
