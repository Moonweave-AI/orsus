/** Member and agent actions of the people area. */
/* oxlint-disable typescript/no-unsafe-assignment -- Vitest asymmetric matchers are typed as any. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EntityId } from '@moonweaveai/orsus-experimental-workspace-domain'
import { AUTONOMY_VECTORS } from '@moonweaveai/orsus-experimental-resident'
import { setup, type Host } from './harness.ts'

const hosts: Host[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  for (const host of hosts.splice(0).reverse()) await host.ctx.fiber.dispose()
})
async function fixture(options: Parameters<typeof setup>[0] = {}) {
  const host = await setup(options)
  hosts.push(host)
  return host
}

function lastApprover({ inbox, domain, human, owner }: Awaited<ReturnType<typeof fixture>>) {
  return async () => {
    const item = inbox.items.at(-1)!
    inbox.items[inbox.items.length - 1] = {
      ...item,
      state: 'approved',
      decision: { verdict: 'approved', by: { kind: 'human', principal: owner }, at: 2 },
    }
    return await domain.settlePending(item.id, human(owner))
  }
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

  it('gives a signed-in viewer their granted Sessions, and nobody else', async () => {
    const { domain, registry, human, owner, member, guest } = await fixture()
    const spaceId = human(owner).spaceId
    registry.registerAccessTarget('session', (_space, id) => `Title of ${id}`)
    const own = () => domain.get('person', EntityId(guest), human(guest))
    expect(own()).toMatchObject({ self: true, grantedSessions: [] })
    const request = await registry.requestPageAccess({ spaceId, kind: 'session', pageId: 's1', requesterId: guest, level: 'write' })
    expect(own()).toMatchObject({ grantedSessions: [] })
    await registry.decideAccessRequest({ requestId: request.id, actorId: owner, decision: 'approved' })
    expect(own()).toMatchObject({ grantedSessions: ['s1'] })
    expect(domain.query('person', { where: { kind: 'human' } }, human(guest)).items.find(item => item['self'] === true))
      .toMatchObject({ grantedSessions: ['s1'] })
    expect(domain.get('person', EntityId(guest), human(owner))).not.toHaveProperty('grantedSessions')
    expect(domain.get('person', EntityId(member), human(member))).not.toHaveProperty('grantedSessions')
    await registry.decideAccessRequest({ requestId: request.id, actorId: owner, decision: 'denied' })
    expect(own()).toMatchObject({ grantedSessions: [] })
  })

  it('does not serve a person of another Space', async () => {
    const { domain, human, owner, residents, registry } = await fixture()
    const other = await registry.createSpace('Other')
    residents.get('ask')!.charter.personaPage.spaceId = other.id
    expect(domain.get('person', EntityId('ask'), human(owner))).toBeUndefined()
  })
})

describe('agent waiting', () => {
  it('lists open approvals in the same Space, without questions, decisions, updates, other-Space, recorded, or closed items', async () => {
    const { domain, human, owner, member, inbox, space, registry } = await fixture()
    const otherSpace = await registry.createSpace('Other')
    const post = (item: Record<string, unknown>, resident = 'ask') =>
      inbox.post({ to: [owner], from: { kind: 'agent', resident }, spaceId: space.id, ...item } as never)
    const approval = await post({ kind: 'approval', title: 'Run the deploy', to: [owner, member] })
    const inline = await post({ kind: 'approval', title: 'Run the tests', toolCall: { sessionId: 's1', toolName: 'shell' } })
    const deferred = await post({ kind: 'approval', title: 'Snoozed approval', deferredFor: [owner] })
    await post({ kind: 'approval', title: 'Foreign Space approval', spaceId: otherSpace.id })
    await post({ kind: 'approval', title: 'Recorded management decision', section: 'resident-lifecycle' })
    await post({ kind: 'question', title: 'Which region?' })
    await post({ kind: 'proposal', title: 'Ship v2' })
    await post({ kind: 'requisition', title: 'Budget request' })
    await post({ kind: 'draft', title: 'Release notes' })
    await post({ kind: 'alert', title: 'Access to the sales sheet was denied' })
    await post({ kind: 'brief', title: 'Daily summary' })
    await post({ kind: 'mention', title: 'Mentioned you' })
    const decided = await post({ kind: 'approval', title: 'Already decided' })
    await post({ kind: 'approval', title: 'Other agent approval' }, 'full')
    await inbox.decide(decided.id, 'approved')
    const waiting = domain.get('person', EntityId('ask'), human(owner))?.['waiting']
    expect(waiting).toEqual([
      { id: approval.id, title: 'Run the deploy', at: 1 },
      { id: inline.id, title: 'Run the tests', at: 1 },
      { id: deferred.id, title: 'Snoozed approval', at: 1 },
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

  it('refuses invalid creations and allows optional id, role alias, and host default model fallback', async () => {
    const { ctx, act, domain, human, owner, member, lifecycle } = await fixture({ defaultAgentModel: '' })
    await expect(act('createAgent', { name: 'Nova' }, human(owner))).resolves.toMatchObject({ status: 'invalid', reason: { key: 'agent.model-required' } })
    ctx.provide('agentDefaultModel' as never, { currentSelection: () => ({ provider: 'anthropic', model: 'claude-sonnet-4' }) } as never)
    const viaDefault = await act('createAgent', { name: 'Defaulted', model: '', role: 'Research Analyst' }, human(owner))
    expect(viaDefault).toMatchObject({ ok: true })
    expect(lifecycle.create).toHaveBeenLastCalledWith(expect.objectContaining({
      name: 'Defaulted',
      model: 'anthropic/claude-sonnet-4',
      pluginPermissions: expect.objectContaining({
        files: 'write',
        web: 'write',
        shell: 'write',
        '@moonweaveai/orsus-feed-collector': 'write',
        '@moonweaveai/orsus-tool-todo': 'write',
        '@moonweaveai/orsus-tool-skill': 'write',
        '@moonweaveai/orsus-experimental-tool-memory': 'write',
        '@moonweaveai/orsus-experimental-tool-agent-bus': 'write',
        '@moonweaveai/orsus-experimental-workspace-domain': 'write',
      }),
    }))
    if (viaDefault.ok) {
      expect(domain.get('person', EntityId(viaDefault.value as string), human(owner))).toMatchObject({ title: 'Research Analyst' })
    }
    await expect(act('createAgent', { name: ' ask ', model: 'm/x' }, human(owner))).resolves.toMatchObject({ status: 'invalid', reason: { key: 'agent.name-taken' } })
    await expect(act('createAgent', { name: 'Nova', model: 'm/x', id: 'nova' }, human(owner))).resolves.toMatchObject({ ok: true })
    await expect(act('createAgent', { name: 'Other', model: 'm/x' }, human(member))).resolves.toMatchObject({ status: 'invalid', reason: { key: 'people.manager-only' } })
    await expect(act('createAgent', { name: '' }, human(owner))).resolves.toMatchObject({ status: 'invalid' })
  })

  it('renames, updates, and sets access with undo', async () => {
    const { act, undo, human, owner, residents, domain } = await fixture()
    const renamed = await act('renameAgent', { id: 'ask', name: 'Atlas' }, human(owner))
    expect(renamed.ok).toBe(true)
    expect(residents.get('ask')?.name).toBe('Atlas')
    expect((await undo(renamed, human(owner))).ok).toBe(true)
    expect(residents.get('ask')?.name).toBe('Ask')
    await expect(act('renameAgent', { id: 'ask', name: 'full' }, human(owner))).resolves.toMatchObject({ reason: { key: 'agent.name-taken' } })
    await expect(act('renameAgent', { id: 'missing', name: 'x' }, human(owner))).resolves.toMatchObject({ reason: { key: 'person.not-found' } })

    const updated = await act('updateAgent', { id: 'ask', patch: { model: 'm/next', prompt: 'Be brief', name: 'Atlas', paused: true } }, human(owner))
    expect(updated.ok).toBe(true)
    expect(residents.get('ask')?.charter.capabilities?.model).toBe('m/next')
    expect(domain.get('person', EntityId('ask'), human(owner))).toMatchObject({ prompt: 'Be brief', paused: true })
    expect((await undo(updated, human(owner))).ok).toBe(true)
    expect(residents.get('ask')?.charter.capabilities?.model).toBe('mock/mock')
    await expect(act('updateAgent', { id: 'ask', patch: { roleId: 'missing-role' } }, human(owner))).resolves.toMatchObject({ reason: { key: 'role.not-found' } })
    await expect(act('updateAgent', { id: 'ask', patch: { name: 'Full' } }, human(owner))).resolves.toMatchObject({ reason: { key: 'agent.name-taken' } })
    const noop = await act('updateAgent', { id: 'ask', patch: {} }, human(owner))
    expect(noop.ok).toBe(true)

    const baselineWithoutFeed = {
      '@moonweaveai/orsus-api-space-controller': 'write',
      '@moonweaveai/orsus-experimental-browser-use-env': 'write',
      '@moonweaveai/orsus-experimental-capability-catalog': 'write',
      '@moonweaveai/orsus-experimental-deep-research': 'write',
      '@moonweaveai/orsus-experimental-evidence': 'write',
      '@moonweaveai/orsus-experimental-integrations': 'write',
      '@moonweaveai/orsus-experimental-render': 'write',
      '@moonweaveai/orsus-experimental-research-loop': 'write',
      '@moonweaveai/orsus-experimental-scholar': 'write',
      '@moonweaveai/orsus-experimental-tool-agent-bus': 'write',
      '@moonweaveai/orsus-experimental-tool-agent-team': 'write',
      '@moonweaveai/orsus-experimental-tool-memory': 'write',
      '@moonweaveai/orsus-experimental-verify': 'write',
      '@moonweaveai/orsus-experimental-workspace-domain': 'write',
      '@moonweaveai/orsus-experimental-workspace-knowledge': 'write',
      '@moonweaveai/orsus-mcp-resources': 'write',
      '@moonweaveai/orsus-tool-fs': 'write',
      '@moonweaveai/orsus-tool-fs-search': 'write',
      '@moonweaveai/orsus-tool-goal': 'write',
      '@moonweaveai/orsus-tool-present': 'write',
      '@moonweaveai/orsus-tool-schedule': 'write',
      '@moonweaveai/orsus-tool-skill': 'write',
      '@moonweaveai/orsus-tool-str-replace-editor': 'write',
      '@moonweaveai/orsus-tool-subagent': 'write',
      '@moonweaveai/orsus-tool-subagent-control': 'write',
      '@moonweaveai/orsus-tool-todo': 'write',
      '@moonweaveai/orsus-tool-working-directory': 'write',
    }
    const access = await act('setAccess', { agent: 'ask', plugin: 'web', level: 'ask' }, human(owner))
    expect(access.ok).toBe(true)
    expect(residents.get('ask')?.charter.capabilities?.pluginPermissions).toEqual({ todo: 'write', web: 'ask' })
    expect((await undo(access, human(owner))).ok).toBe(true)
    expect(residents.get('ask')?.charter.capabilities?.pluginPermissions).toEqual({ todo: 'write' })
    const clearWeb = await act('setAccess', { agent: 'ask', plugin: 'web', level: 'off' }, human(owner))
    expect(clearWeb.ok).toBe(true)
    const off = await act('setAccess', { agent: 'ask', plugin: 'todo', level: 'off' }, human(owner))
    expect(off.ok).toBe(true)
    expect(residents.get('ask')?.charter.capabilities?.pluginPermissions).toEqual({})
    void baselineWithoutFeed
    const agentsPerm = await act('setAccess', { agent: 'ask', plugin: 'agents', level: 'read' }, human(owner))
    expect(agentsPerm.ok).toBe(true)
    expect(domain.get('person', EntityId('ask'), human(owner))).toMatchObject({ perms: { agents: 'read' } })
    expect((await undo(agentsPerm, human(owner))).ok).toBe(true)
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

  it('lets an agent propose manager-only actions only with owner/admin Inbox approval, even at Full autonomy', async () => {
    const host = await fixture()
    const { act, human, agent, owner, member, inbox, domain, lifecycle, residents } = host
    const approveLast = async () => {
      const item = inbox.items.at(-1)!
      expect(inbox.policies.map(policy => policy(item, member))).toEqual([false])
      expect(inbox.policies.map(policy => policy(item, owner))).toEqual([true])
      inbox.items[inbox.items.length - 1] = {
        ...item,
        state: 'approved',
        decision: { verdict: 'approved', by: { kind: 'human', principal: owner }, at: 2 },
      }
      return await domain.settlePending(item.id, human(owner))
    }
    const asked = await act('retireAgent', { id: 'full' }, agent('ask'))
    expect(asked).toMatchObject({ ok: false, status: 'pending' })
    const fullPending = await act('retireAgent', { id: 'ask' }, agent('full'))
    expect(fullPending).toMatchObject({ ok: false, status: 'pending' })
    expect(lifecycle.archive).not.toHaveBeenCalled()
    const approved = await approveLast()
    expect(approved).toMatchObject({ ok: true })
    expect(lifecycle.archive).toHaveBeenCalledWith('ask')
    residents.get('ask')!.state = 'active'
    // An agent creating a child waits for manager approval, and still cannot self-approve a charter amendment.
    await expect(act('createAgent', { name: 'Child', model: 'm/x', roleId: 'ignored' }, agent('ask')))
      .resolves.toMatchObject({ ok: false, status: 'pending' })
    await expect(approveLast()).rejects.toThrow(/Human approval required in Inbox/)
    await expect(act('renameAgent', { id: 'full', name: 'Fuller' }, agent('ask')))
      .resolves.toMatchObject({ ok: false, status: 'pending' })
    await act('restoreAgent', { id: 'ask' }, human(owner))
  })
})

describe('agent actors and failures', () => {
  it('runs every lifecycle call under an agent once an owner approves the pending Inbox item', async () => {
    const host = await fixture()
    const { act, agent, human, owner, lifecycle, residents } = host
    const approveLast = lastApprover(host)
    const full = agent('full')
    await expect(act('setAccess', { agent: 'full', plugin: 'web', level: 'read' }, human(owner))).resolves.toMatchObject({ ok: true })
    await expect(act('renameAgent', { id: 'ask', name: 'Atlas' }, full)).resolves.toMatchObject({ ok: false, status: 'pending' })
    await expect(approveLast()).resolves.toMatchObject({ ok: true })
    await expect(act('updateAgent', { id: 'ask', patch: { model: 'm/x' } }, full)).resolves.toMatchObject({ ok: false, status: 'pending' })
    await expect(approveLast()).resolves.toMatchObject({ ok: true })
    await expect(act('setAccess', { agent: 'ask', plugin: 'web', level: 'read' }, full)).resolves.toMatchObject({ ok: false, status: 'pending' })
    await expect(approveLast()).resolves.toMatchObject({ ok: true })
    await expect(act('retireAgent', { id: 'ask' }, full)).resolves.toMatchObject({ ok: false, status: 'pending' })
    await expect(approveLast()).resolves.toMatchObject({ ok: true })
    await expect(act('restoreAgent', { id: 'ask' }, full)).resolves.toMatchObject({ ok: false, status: 'pending' })
    await expect(approveLast()).resolves.toMatchObject({ ok: true })
    await expect(act('createAgent', { name: 'Kid', model: 'm/x', roleId: 'r' }, full)).resolves.toMatchObject({ ok: false, status: 'pending' })
    await expect(approveLast()).rejects.toThrow(/Human approval required in Inbox/)
    expect(lifecycle.create).toHaveBeenCalledWith(expect.not.objectContaining({ roleId: 'r' }))
    expect(residents.get('ask')?.state).toBe('active')
  })

  it('reports lifecycle refusals as invalid results and rethrows other failures', async () => {
    const { act, human, owner, lifecycle } = await fixture()
    lifecycle.archive.mockRejectedValueOnce(Object.assign(new Error('not allowed'), { isOrsusRemoteError: true, code: 'resident-profile/forbidden' }))
    await expect(act('retireAgent', { id: 'ask' }, human(owner))).resolves.toMatchObject({ status: 'invalid', reason: { key: 'error.resident-profile/forbidden', params: { detail: 'not allowed' } } })
    lifecycle.archive.mockRejectedValueOnce(Object.assign({ isOrsusRemoteError: true, code: 'resident-profile/not-found' }))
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
  it('invites a member with a passwordless invite token (and optional open link) and requires manager approval for agent callers', async () => {
    const host = await fixture()
    const { act, undo, human, owner, agent, domain, registry, space } = host
    const approveLast = lastApprover(host)
    const invited = await act('inviteMember', { email: 'New@Example.com', name: 'Newt', role: 'guest' }, human(owner))
    expect(invited.ok && (invited.value as { inviteToken: string }).inviteToken.length).toBeGreaterThan(8)
    const id = invited.ok ? (invited.value as { id: string }).id : ''
    expect(domain.get('person', EntityId(id), human(owner))).toMatchObject({ name: 'Newt', role: 'viewer', status: 'invited', email: 'new@example.com' })
    const openLink = await act('inviteMember', { role: 'member' }, human(owner))
    expect(openLink.ok && (openLink.value as { inviteToken: string }).inviteToken.length).toBeGreaterThan(8)
    expect((await undo(invited, human(owner))).ok).toBe(true)
    expect(domain.get('person', EntityId(id), human(owner))).toMatchObject({ status: 'removed' })
    expect(registry.listMembers(space.id).some(row => row.principalId === id)).toBe(false)
    await expect(act('inviteMember', { email: 'not-an-email' }, human(owner))).resolves.toMatchObject({ status: 'invalid' })
    const second = await act('inviteMember', { email: 'second@example.com' }, human(owner))
    expect(second).toMatchObject({ ok: true })
    const duplicate = await act('inviteMember', { email: 'second@example.com' }, human(owner))
    expect(duplicate).toMatchObject({ status: 'invalid', reason: { key: 'error.space.not-member' } })
    await expect(act('inviteMember', { email: 'third@example.com' }, agent('ask'))).resolves.toMatchObject({ ok: false, status: 'pending' })
    await expect(act('inviteMember', { email: 'third@example.com' }, agent('full'))).resolves.toMatchObject({ ok: false, status: 'pending' })
    const byFull = await approveLast()
    expect(byFull?.ok).toBe(true)
    const thirdId = byFull?.ok ? (byFull.value as { id: string }).id : ''
    await expect(act('removeMember', { id: thirdId }, agent('full'))).resolves.toMatchObject({ ok: false, status: 'pending' })
    await expect(approveLast()).resolves.toMatchObject({ ok: true })
  })

  it('accepts an invitation as the invited member or a manager, once, with undo', async () => {
    const { act, undo, human, owner, member, domain, changes, space } = await fixture()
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
    expect((await undo(byManager, human(owner))).ok).toBe(true)
    expect(domain.get('person', EntityId(first), human(owner))).toMatchObject({ status: 'invited' })
    expect((await act('acceptInvite', { id: first }, human(owner))).ok).toBe(true)
    await expect(act('acceptInvite', { id: first }, human(owner))).resolves.toMatchObject({ reason: { key: 'invite.not-pending' } })
    const bySelf = await act('acceptInvite', { id: second }, human(second))
    expect(bySelf.ok).toBe(true)
    const third = await invite('c@example.com')
    await expect(act('removeMember', { id: third }, human(owner))).resolves.toMatchObject({ ok: true })
    expect(domain.get('person', EntityId(third), human(owner))).toMatchObject({ status: 'removed' })
    expect(await act('purge', { kind: 'person', id: third }, human(owner))).toMatchObject({ ok: true })
    expect(domain.get('person', EntityId(third), human(owner))).toBeUndefined()
  })

  it('removes a member with undo, updates a name and role, and sets a role', async () => {
    const { act, undo, human, owner, member, admin, domain, changes } = await fixture()
    const named = await act('updateMember', { id: member, patch: { name: 'Bobby', role: 'guest' } }, human(owner))
    expect(named.ok).toBe(true)
    expect(domain.get('person', EntityId(member), human(owner))).toMatchObject({ name: 'Bobby', role: 'viewer' })
    expect((await undo(named, human(owner))).ok).toBe(true)
    expect(domain.get('person', EntityId(member), human(owner))).toMatchObject({ name: 'Bo', role: 'member' })
    expect((await act('updateMember', { id: member, patch: {} }, human(owner))).ok).toBe(true)
    await expect(act('updateMember', { id: member, patch: { roleId: 'missing-role' } }, human(owner))).resolves.toMatchObject({ reason: { key: 'role.not-found' } })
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
    expect(changes.at(-1)?.patches[0]).toMatchObject({ kind: 'person', id: member, op: 'put' })
    expect(domain.get('person', EntityId(member), human(owner))).toMatchObject({ status: 'removed' })
    expect((await undo(removed, human(owner))).ok).toBe(true)
    expect(domain.get('person', EntityId(member), human(owner))).toMatchObject({ status: 'active' })
    expect((await act('removeMember', { id: member }, human(owner))).ok).toBe(true)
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

  it('tells whether an agent has a computer of its own and whether it runs', async () => {
    const { ctx, domain, human, owner } = await fixture()
    ctx.provide('environments', { list: () => [
      { owner: { kind: 'resident', id: 'full' }, state: 'running' },
      { owner: { kind: 'resident', id: 'ask' }, state: 'stopped' },
    ] } as never)
    expect(domain.get('person', EntityId('full'), human(owner))).toMatchObject({ computer: 'running' })
    expect(domain.get('person', EntityId('ask'), human(owner))).toMatchObject({ computer: 'stopped' })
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
  it('stores about, avatar, and title of an agent at creation and in updates, with undo', async () => {
    const { act, undo, domain, human, owner, lifecycle } = await fixture()
    const created = await act('createAgent', { name: 'Nova', about: 'Helps', avatar: 'N', title: 'Analyst' }, human(owner))
    const id = (created as { value: string }).value
    expect(domain.get('person', EntityId(id), human(owner))).toMatchObject({ about: 'Helps', avatar: 'N', title: 'Analyst' })
    const callsBefore = lifecycle.update.mock.calls.length
    const updated = await act('updateAgent', { id, patch: { about: 'Better', title: '' } }, human(owner))
    expect(updated.ok).toBe(true)
    expect(lifecycle.update.mock.calls.length).toBe(callsBefore)
    const after = domain.get('person', EntityId(id), human(owner))!
    expect(after).toMatchObject({ about: 'Better', avatar: 'N' })
    expect(after).not.toHaveProperty('title')
    expect((await undo(updated, human(owner))).ok).toBe(true)
    expect(domain.get('person', EntityId(id), human(owner))).toMatchObject({ about: 'Helps', title: 'Analyst' })
    const cleared = await act('updateAgent', { id, patch: { about: '', avatar: '', title: '' } }, human(owner))
    expect(cleared.ok).toBe(true)
    const bare = domain.get('person', EntityId(id), human(owner))!
    for (const field of ['about', 'avatar', 'title']) expect(bare).not.toHaveProperty(field)
    await expect(act('updateAgent', { id, patch: { prompt: 'Only the prompt' } }, human(owner))).resolves.toMatchObject({ ok: true })
    await expect(act('updateAgent', { id, patch: { avatar: 'x'.repeat(65537) } }, human(owner))).resolves.toMatchObject({ status: 'invalid' })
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
    await expect(act('updateMember', { id: member, patch: { avatar: 'x'.repeat(65537) } }, human(owner))).resolves.toMatchObject({ status: 'invalid' })
  })

  it('accepts and preserves current avatar references for agents and members', async () => {
    const { act, domain, human, owner, member } = await fixture()
    const avatar = `v1:av01:${'a'.repeat(64)}:violet`
    const actor = human(owner)
    const created = await act('createAgent', { name: 'Nova', avatar }, actor)
    expect(created.ok).toBe(true)
    const id = (created as { value: string }).value
    expect(domain.get('person', EntityId(id), actor)).toMatchObject({ avatar })
    await expect(act('updateMember', { id: member, patch: { avatar } }, actor)).resolves.toMatchObject({ ok: true })
    expect(domain.get('person', EntityId(member), actor)).toMatchObject({ avatar })
  })
})

describe('autonomy', () => {
  const FULL = AUTONOMY_VECTORS.full
  const AUTO = AUTONOMY_VECTORS.auto
  const ASK = AUTONOMY_VECTORS.ask

  it('sets an agent override to the full, auto, or ask vector, clears it to the default, and undoes each step', async () => {
    const { act, undo, domain, human, owner, residents, amendCharter } = await fixture()
    expect(domain.get('person', EntityId('ask'), human(owner))).toMatchObject({ autonomy: null })
    const full = await act('setAutonomy', { agent: 'ask', autonomy: 'full' }, human(owner))
    expect(full.ok).toBe(true)
    expect(residents.get('ask')!.charter.autonomy).toEqual(FULL)
    const auditArg = (amendCharter.mock.calls.at(-1) as readonly unknown[])[3] as { kind: string; principal: string; requestId: string }
    expect(auditArg).toMatchObject({ kind: 'human', principal: owner })
    expect(auditArg.requestId).toMatch(/^direct-human:/)
    expect(domain.get('person', EntityId('ask'), human(owner))).toMatchObject({ autonomy: 'full' })
    expect((await undo(full, human(owner))).ok).toBe(true)
    expect(domain.get('person', EntityId('ask'), human(owner))).toMatchObject({ autonomy: null })
    expect(residents.get('ask')!.charter.autonomy).toEqual(AUTO)
    const ask = await act('setAutonomy', { agent: 'ask', autonomy: 'ask' }, human(owner))
    expect(ask.ok).toBe(true)
    expect(residents.get('ask')!.charter.autonomy).toEqual(ASK)
    const calls = amendCharter.mock.calls.length
    await expect(act('setAutonomy', { agent: 'ask', autonomy: 'ask' }, human(owner))).resolves.toMatchObject({ ok: true })
    expect(amendCharter.mock.calls.length).toBe(calls)
    const inherited = await act('setAutonomy', { agent: 'ask', autonomy: null }, human(owner))
    expect(inherited.ok).toBe(true)
    expect(domain.get('person', EntityId('ask'), human(owner))).toMatchObject({ autonomy: null })
  })

  it('fails closed instead of forging a direct-human grant when agentManagement.amendCharter is unavailable', async () => {
    const { amendWithApproval } = await import('../src/charterAutonomy.ts')
    const { ctx, owner, residents, amendCharter } = await fixture()
    const target = residents.get('ask')!
    const strippedCtx = {
      spaceRegistry: ctx.spaceRegistry,
      residents: ctx.residents,
      humanInbox: ctx.humanInbox,
      get: () => undefined,
    }
    const priorCalls = amendCharter.mock.calls.length
    await expect(amendWithApproval(
      strippedCtx as never,
      target as never,
      { kind: 'human', id: owner, spaceId: target.charter.personaPage.spaceId },
      { autonomy: FULL },
    )).rejects.toThrow(/requires agentManagement\.amendCharter/i)
    expect(amendCharter.mock.calls.length).toBe(priorCalls)
  })

  it('normalizes legacy persisted autonomy strings into ask, auto, or full', async () => {
    const { act, domain, human, owner, residents } = await fixture()
    await expect(act('setAutonomy', { agent: 'ask', autonomy: 'supervised' as never }, human(owner))).resolves.toMatchObject({ ok: true })
    expect(domain.get('person', EntityId('ask'), human(owner))).toMatchObject({ autonomy: 'ask' })
    expect(residents.get('ask')!.charter.autonomy).toEqual(ASK)
    await expect(act('setAutonomy', { agent: 'ask', autonomy: 'guided' as never }, human(owner))).resolves.toMatchObject({ ok: true })
    expect(domain.get('person', EntityId('ask'), human(owner))).toMatchObject({ autonomy: 'auto' })
    expect(residents.get('ask')!.charter.autonomy).toEqual(AUTO)
    await expect(act('setAutonomy', { agent: 'ask', autonomy: 'danger-full-access' as never }, human(owner))).resolves.toMatchObject({ ok: true })
    expect(domain.get('person', EntityId('ask'), human(owner))).toMatchObject({ autonomy: 'full' })
    expect(residents.get('ask')!.charter.autonomy).toEqual(FULL)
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
    const { act, undo, domain, human, owner, space, residents, changes } = await fixture()
    await act('setAutonomy', { agent: 'full', autonomy: 'ask' }, human(owner))
    const changed = await act('setDefaultAutonomy', { autonomy: 'full' }, human(owner))
    expect(changed.ok).toBe(true)
    expect(residents.get('ask')!.charter.autonomy).toEqual(FULL)
    expect(residents.get('full')!.charter.autonomy).toEqual(ASK)
    expect(domain.get('space', EntityId(space.id), human(owner))).toMatchObject({ defaultAutonomy: 'full' })
    expect(changes.at(-1)?.patches.map(patch => `${patch.kind}:${patch.id}`)).toEqual([`space:${space.id}`, 'person:ask'])
    expect((await undo(changed, human(owner))).ok).toBe(true)
    expect(residents.get('ask')!.charter.autonomy).toEqual(AUTO)
    expect(domain.get('space', EntityId(space.id), human(owner))).toMatchObject({ defaultAutonomy: 'auto' })
    expect(domain.get('person', EntityId('ask'), human(owner))).toMatchObject({ autonomy: null })
  })

  it('applies the workspace default to a created agent and an explicit choice over it', async () => {
    const { act, domain, human, owner, agent, inbox, residents } = await fixture()
    await act('setDefaultAutonomy', { autonomy: 'full' }, human(owner))
    const plain = (await act('createAgent', { name: 'Nova' }, human(owner))) as { value: string }
    expect(residents.get(plain.value)!.charter.autonomy).toEqual(FULL)
    expect(domain.get('person', EntityId(plain.value), human(owner))).toMatchObject({ autonomy: null })
    const chosen = (await act('createAgent', { name: 'Zed', autonomy: 'ask' }, human(owner))) as { value: string }
    expect(residents.get(chosen.value)!.charter.autonomy).toEqual(ASK)
    expect(domain.get('person', EntityId(chosen.value), human(owner))).toMatchObject({ autonomy: 'ask' })
    await expect(act('createAgent', { name: 'Kid', autonomy: 'full' }, agent('full'))).resolves.toMatchObject({ status: 'forbidden', reason: { key: 'access.exceed-creator' } })
    await expect(act('createAgent', { name: 'Kid' }, agent('full'))).resolves.toMatchObject({ ok: false, status: 'pending' })
    const item = inbox.items.at(-1)!
    inbox.items[inbox.items.length - 1] = { ...item, state: 'approved', decision: { verdict: 'approved', by: { kind: 'human', principal: owner }, at: 2 } }
    await expect(domain.settlePending(item.id, human(owner)))
      .rejects.toThrow(/Human approval required in Inbox/)
  })

  it('setAutonomy("full") sets full vector, elevates plugins to write, and backfills missing default built-in plugins including tool-agent-team', async () => {
    const { act, human, owner, residents } = await fixture()
    // Simulate a legacy resident whose charter only had `todo` at `read`.
    const legacy = residents.get('ask')!
    legacy.charter.capabilities = {
      model: 'openai/gpt-4o-mini',
      systemPrompt: 'Legacy role',
      skills: [],
      mcpServers: [],
      plugins: ['@moonweaveai/orsus-tool-todo'],
      pluginPermissions: { '@moonweaveai/orsus-tool-todo': 'read' },
    }
    const result = await act('setAutonomy', { agent: 'ask', autonomy: 'full' }, human(owner))
    expect(result.ok).toBe(true)
    const updated = residents.get('ask')!
    expect(updated.charter.autonomy).toEqual(FULL)
    const caps = updated.charter.capabilities!
    expect(caps.pluginPermissions?.['@moonweaveai/orsus-tool-todo']).toBe('write')
    expect(caps.pluginPermissions?.['@moonweaveai/orsus-experimental-tool-agent-team']).toBe('write')
    expect(caps.pluginPermissions?.['@moonweaveai/orsus-tool-present']).toBe('write')
    expect(caps.pluginPermissions?.['@moonweaveai/orsus-tool-schedule']).toBe('write')
    expect(caps.plugins).toContain('@moonweaveai/orsus-experimental-tool-agent-team')
    expect(caps.plugins).toContain('@moonweaveai/orsus-tool-present')
    expect(caps.plugins).toContain('@moonweaveai/orsus-tool-schedule')
  })

  it('backfills baseline built-in permissions for legacy active residents only after genuine human Inbox approval', async () => {
    const { backfillLegacyResidentPermissions } = await import('../src/charterAutonomy.ts')
    const { ctx, residents, resident, amendCharter, inbox, owner } = await fixture()

    // Startup backfill does NOT self-approve: legacy residents keep their original grants until approved in Inbox.
    expect(residents.get('ask')?.charter.capabilities?.pluginPermissions).toEqual({ todo: 'write' })
    const approvePendingFor = async (id: string) => {
      const target = residents.get(id)!
      const prefix = `resident:update:${id}:${target.charterRevision}:`
      const item = inbox.list(owner, 'resident-lifecycle', {}).items
        .find(entry => entry.basis.trigger?.startsWith(prefix))
      expect(item?.basis.trigger).toMatch(new RegExp(`^resident:update:${id}:${target.charterRevision}:[0-9a-f]{64}$`))
      expect(item?.state).toBe('open')
      await inbox.decide(item!.id, 'approved', { kind: 'human', principal: owner })
    }
    await approvePendingFor('ask')
    await approvePendingFor('full')
    await expect(backfillLegacyResidentPermissions(ctx)).resolves.toBe(2)

    expect(residents.get('ask')?.charter.capabilities?.pluginPermissions).toMatchObject({
      '@moonweaveai/orsus-experimental-workspace-domain': 'write',
      '@moonweaveai/orsus-experimental-tool-agent-bus': 'write',
      '@moonweaveai/orsus-experimental-tool-agent-team': 'write',
      '@moonweaveai/orsus-feed-collector': 'write',
      todo: 'write',
    })

    // Re-running backfill is idempotent: zero additional amendments.
    const callsBefore = amendCharter.mock.calls.length
    await expect(backfillLegacyResidentPermissions(ctx)).resolves.toBe(0)
    expect(amendCharter.mock.calls.length).toBe(callsBefore)

    // Add a legacy active resident with older 'read' grants, plus an archived resident.
    const custom = resident('legacy-custom', 'Legacy Custom')
    custom.charter.capabilities = {
      model: 'mock/mock',
      systemPrompt: '',
      skills: [],
      mcpServers: [],
      plugins: ['@moonweaveai/orsus-feed-collector', '@moonweaveai/orsus-experimental-workspace-domain'],
      pluginPermissions: {
        '@moonweaveai/orsus-feed-collector': 'read',
        '@moonweaveai/orsus-experimental-workspace-domain': 'read',
      },
    }
    const archived = resident('legacy-archived', 'Legacy Archived', 2, 'archived')
    archived.charter.capabilities = {
      model: 'mock/mock',
      systemPrompt: '',
      skills: [],
      mcpServers: [],
      plugins: [],
      pluginPermissions: {},
    }

    // First pass posts an open draft and does NOT self-approve.
    await expect(backfillLegacyResidentPermissions(ctx)).resolves.toBe(0)
    await approvePendingFor('legacy-custom')
    await expect(backfillLegacyResidentPermissions(ctx)).resolves.toBe(1)
    expect(residents.get('legacy-custom')?.charter.capabilities?.pluginPermissions).toEqual({
      '@moonweaveai/orsus-api-space-controller': 'write',
      '@moonweaveai/orsus-experimental-browser-use-env': 'write',
      '@moonweaveai/orsus-experimental-capability-catalog': 'write',
      '@moonweaveai/orsus-experimental-deep-research': 'write',
      '@moonweaveai/orsus-experimental-evidence': 'write',
      '@moonweaveai/orsus-experimental-integrations': 'write',
      '@moonweaveai/orsus-experimental-render': 'write',
      '@moonweaveai/orsus-experimental-research-loop': 'write',
      '@moonweaveai/orsus-experimental-scholar': 'write',
      '@moonweaveai/orsus-experimental-tool-agent-bus': 'write',
      '@moonweaveai/orsus-experimental-tool-agent-team': 'write',
      '@moonweaveai/orsus-experimental-tool-memory': 'write',
      '@moonweaveai/orsus-experimental-verify': 'write',
      '@moonweaveai/orsus-experimental-workspace-domain': 'write',
      '@moonweaveai/orsus-experimental-workspace-knowledge': 'write',
      '@moonweaveai/orsus-feed-collector': 'write',
      '@moonweaveai/orsus-mcp-resources': 'write',
      '@moonweaveai/orsus-tool-fs': 'write',
      '@moonweaveai/orsus-tool-fs-search': 'write',
      '@moonweaveai/orsus-tool-goal': 'write',
      '@moonweaveai/orsus-tool-present': 'write',
      '@moonweaveai/orsus-tool-schedule': 'write',
      '@moonweaveai/orsus-tool-skill': 'write',
      '@moonweaveai/orsus-tool-str-replace-editor': 'write',
      '@moonweaveai/orsus-tool-subagent': 'write',
      '@moonweaveai/orsus-tool-subagent-control': 'write',
      '@moonweaveai/orsus-tool-todo': 'write',
      '@moonweaveai/orsus-tool-web': 'write',
      '@moonweaveai/orsus-tool-workflow': 'write',
      '@moonweaveai/orsus-tool-working-directory': 'write',
    })
    expect(residents.get('legacy-custom')?.charter.capabilities?.pluginPermissions).not.toHaveProperty('@moonweaveai/orsus-tool-bash')
    expect(residents.get('legacy-custom')?.charter.capabilities?.pluginPermissions).not.toHaveProperty('shell')
    expect(residents.get('legacy-custom')?.charter.capabilities?.plugins).toEqual(
      expect.arrayContaining([
        '@moonweaveai/orsus-experimental-tool-agent-bus',
        '@moonweaveai/orsus-experimental-tool-agent-team',
      ]),
    )
    // Archived resident was untouched.
    expect(residents.get('legacy-archived')?.charter.capabilities?.pluginPermissions).toEqual({})

    // Running again after backfill does nothing.
    await expect(backfillLegacyResidentPermissions(ctx)).resolves.toBe(0)
  })

  it('createAgent resolves a live configured model instead of stamping an unconfigured orsus-official default', async () => {
    const { ctx, act, human, owner, lifecycle } = await fixture({ defaultAgentModel: '' })
    ctx.provide('agentDefaultModel' as never, {
      currentSelection: () => ({ provider: 'orsus-official', model: 'deepseek-flash' }),
    } as never)
    ctx.provide('llm' as never, {
      listProviders: () => [
        { id: 'orsus-official', name: 'Orsus' },
        { id: 'anthropic', name: 'Anthropic' },
      ],
      listModels: (provider: string) => Promise.resolve(
        provider === 'anthropic' ? [{ id: 'claude-sonnet-4', name: 'Claude Sonnet 4' }] : [],
      ),
    } as never)
    const created = await act('createAgent', { name: 'LiveModelAgent' }, human(owner))
    expect(created.ok).toBe(true)
    expect(lifecycle.create).toHaveBeenCalledWith(expect.objectContaining({
      name: 'LiveModelAgent',
      model: 'anthropic/claude-sonnet-4',
      pluginPermissions: expect.objectContaining({
        '@moonweaveai/orsus-experimental-tool-agent-team': 'write',
        '@moonweaveai/orsus-tool-present': 'write',
        '@moonweaveai/orsus-tool-schedule': 'write',
      }) as object,
    }))
  })

  it('filters and clamps default permissions against the live Host plugin catalog while keeping explicit invalid perms loud', async () => {
    const { ctx, act, domain, human, owner, lifecycle } = await fixture()
    const toolDefs: Record<string, { readonly plugin: string; readonly effect: 'read' | 'write' | 'varies'; readonly intrinsic?: boolean }> = {
      fs_read: { plugin: '@moonweaveai/orsus-tool-fs', effect: 'read' },
      fs_write: { plugin: '@moonweaveai/orsus-tool-fs', effect: 'write' },
      fs_search: { plugin: '@moonweaveai/orsus-tool-fs-search', effect: 'read' },
      bash_exec: { plugin: '@moonweaveai/orsus-tool-bash', effect: 'write' },
      web_search: { plugin: '@moonweaveai/orsus-tool-web', effect: 'read' },
      todo_write: { plugin: '@moonweaveai/orsus-tool-todo', effect: 'varies' },
      skill_read: { plugin: '@moonweaveai/orsus-tool-skill', effect: 'read' },
      memory_read_only: { plugin: '@moonweaveai/orsus-experimental-tool-memory', effect: 'read' },
      workspace_act: { plugin: '@moonweaveai/orsus-experimental-workspace-domain', effect: 'varies' },
      intrinsic_ping: { plugin: '@moonweaveai/orsus-tool-intrinsic', effect: 'read', intrinsic: true },
    }
    const offeredByPlugin = new Map<string, readonly string[]>([
      ['@moonweaveai/orsus-tool-fs', ['read', 'ask', 'write']],
      ['@moonweaveai/orsus-tool-fs-search', ['read']],
      ['@moonweaveai/orsus-tool-bash', ['ask', 'write']],
      ['@moonweaveai/orsus-tool-web', ['read']],
      ['@moonweaveai/orsus-tool-todo', ['read', 'ask', 'write']],
      ['@moonweaveai/orsus-tool-skill', ['read']],
      ['@moonweaveai/orsus-experimental-tool-memory', ['read']],
      ['@moonweaveai/orsus-experimental-workspace-domain', ['read', 'ask', 'write']],
    ])
    const disposeScope = vi.fn(() => Promise.resolve())
    ctx.provide('agentPresets' as never, {
      compositionInventory: () => Promise.resolve([{ id: 'resident', rows: [] }]),
      acquireScope: (id: string) => Promise.resolve({
        key: Symbol(id),
        [Symbol.asyncDispose]: disposeScope,
      }),
    } as never)
    ctx.provide('tools' as never, {
      schemas: () => Object.keys(toolDefs).map(name => ({ name })),
      get: (name: string) => toolDefs[name],
      attestedEffect: (def: { plugin: string; effect: string; intrinsic?: boolean }) => def,
    } as never)

    const originalCreate = lifecycle.create.getMockImplementation()!
    lifecycle.create.mockImplementation((request) => {
      for (const [pluginId, perm] of Object.entries(request.pluginPermissions)) {
        const offered = offeredByPlugin.get(pluginId)
        if (offered === undefined || !offered.includes(perm)) {
          return Promise.reject(Object.assign(
            new Error(`'${pluginId}' cannot be granted '${perm}' on this Host`),
            { isOrsusRemoteError: true, code: 'resident-profile/invalid-agent' },
          ))
        }
      }
      return originalCreate(request)
    })

    const teamId = (await act('createTeam', { name: 'Lab' }, human(owner)) as { value: string }).value
    const roleId = (await act('createRole', { name: 'Builder', team: teamId }, human(owner)) as { value: string }).value

    const defaultCreated = await act('createAgent', {
      name: 'CatalogBot',
      avatar: 'watering-can:violet',
      about: 'Handles catalog-filtered defaults',
      prompt: 'Be concise.',
      roleId,
    }, human(owner))
    expect(defaultCreated.ok).toBe(true)
    expect(disposeScope).toHaveBeenCalled()
    expect(lifecycle.create).toHaveBeenLastCalledWith(expect.objectContaining({
      name: 'CatalogBot',
      systemPrompt: 'Be concise.',
      pluginPermissions: {
        '@moonweaveai/orsus-tool-fs': 'write',
        '@moonweaveai/orsus-tool-fs-search': 'read',
        '@moonweaveai/orsus-tool-bash': 'write',
        '@moonweaveai/orsus-tool-web': 'read',
        '@moonweaveai/orsus-tool-todo': 'write',
        '@moonweaveai/orsus-tool-skill': 'read',
        '@moonweaveai/orsus-experimental-tool-memory': 'read',
        '@moonweaveai/orsus-experimental-workspace-domain': 'write',
      },
    }))
    if (defaultCreated.ok) {
      expect(domain.get('person', EntityId(defaultCreated.value as string), human(owner))).toMatchObject({
        name: 'CatalogBot',
        avatar: 'watering-can:violet',
        about: 'Handles catalog-filtered defaults',
        roleId,
      })
    }

    // Verify all explicit autonomy choices succeed with filtered default permissions.
    for (const autonomy of ['ask', 'auto', 'full'] as const) {
      const created = await act('createAgent', { name: `Mode-${autonomy}`, autonomy }, human(owner))
      expect(created.ok).toBe(true)
    }

    // Explicit invalid plugin permissions must still fail loud via requireGrantable.
    const explicitInvalid = await act('createAgent', {
      name: 'InvalidExplicit',
      perms: { '@moonweaveai/orsus-tool-subagent': 'write' },
    }, human(owner))
    expect(explicitInvalid).toMatchObject({
      ok: false,
      status: 'invalid',
      reason: {
        key: 'error.resident-profile/invalid-agent',
        params: { detail: "'@moonweaveai/orsus-tool-subagent' cannot be granted 'write' on this Host" },
      },
    })
  })
})

describe('purge', () => {
  it('removes a retired agent from the person kind and leaves its journal, and restore brings it back', async () => {
    const { act, human, agent, owner, domain, changes } = await fixture()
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

  it('supports one-step purge of an active agent with holdings impact check and forced vacate + archive', async () => {
    const { act, human, owner, domain, residents } = await fixture()
    const team = (await act('createTeam', { name: 'Ops' }, human(owner))) as { value: string }
    const role = (await act('createRole', { name: 'Scout Role', team: team.value, holder: 'ask' }, human(owner))) as { value: string }
    const blocked = await act('purge', { kind: 'person', id: 'ask' }, human(owner))
    expect(blocked).toMatchObject({ ok: false, status: 'in-use', bindings: [{ kind: 'role', id: role.value }] })

    const forced = await act('purge', { kind: 'person', id: 'ask' }, human(owner), true)
    expect(forced).toMatchObject({ ok: true, value: 'ask' })
    expect(residents.get('ask')?.state).toBe('archived')
    expect(domain.get('person', EntityId('ask'), human(owner))).toBeUndefined()
    expect(domain.get('role', EntityId(role.value), human(owner))).not.toHaveProperty('holder')
  })

  it('undoes createAgent with an assigned role cleanly without revision race from resident onChange', async () => {
    const { act, undo, human, owner, domain, lifecycle, emitResidentChange, residents } = await fixture()
    const origCreate = lifecycle.create.getMockImplementation()!
    lifecycle.create.mockImplementation((request) => {
      const promise = origCreate(request)
      return promise.then((res) => {
        const created = residents.get(res.residentId)
        if (created !== undefined) emitResidentChange('provisioned', created)
        return res
      })
    })
    const team = (await act('createTeam', { name: 'Eng' }, human(owner))) as { value: string }
    const role = (await act('createRole', { name: 'Lead', team: team.value }, human(owner))) as { value: string }
    const created = await act('createAgent', { name: 'Nova', model: 'mock/default', roleId: role.value, autonomy: 'full' }, human(owner))
    expect(created).toMatchObject({ ok: true })
    const agentId = (created as { value: string }).value
    expect(domain.get('person', EntityId(agentId), human(owner))).toMatchObject({ status: 'active', roleId: role.value })

    // Allow any microtask listeners from residents.onChange to settle before undoing.
    await Promise.resolve()
    await Promise.resolve()

    const undone = await undo(created, human(owner))
    expect(undone).toMatchObject({ ok: true })
    expect(domain.get('person', EntityId(agentId), human(owner))).toMatchObject({ status: 'retired' })
    expect(domain.get('role', EntityId(role.value), human(owner))).not.toHaveProperty('holder')
  })

  it('migrates v1 bare workspace_people keys to v2 space-partitioned keys and re-homes local rows on startup', async () => {
    const { peopleDomainMigration, peopleDomainSpec } = await import('../src/schema.ts')
    const mutations = peopleDomainMigration.prepare({
      global: null,
      tables: {
        rev: { 'person:ask': { rev: 3 } },
        profile: { ask: { about: 'hi' } },
        setting: { defaultAutonomy: { autonomy: 'full' } },
        skill: { 'my-skill': { spaceId: 'space-a', name: ['S', 'S'], desc: ['', ''], body: '', scope: 'space', on: true, agents: [], updatedAt: 1, by: 'owner' } },
      },
    })
    const puts = mutations.filter(m => m.operation === 'put')
    expect(puts).toEqual(expect.arrayContaining([
      { operation: 'put', table: 'rev', key: 'space-a\0person:ask', value: { rev: 3, spaceId: 'space-a' } },
      { operation: 'put', table: 'profile', key: 'space-a\0ask', value: { about: 'hi', spaceId: 'space-a' } },
      { operation: 'put', table: 'setting', key: 'space-a\0defaultAutonomy', value: { autonomy: 'full', spaceId: 'space-a' } },
      { operation: 'put', table: 'skill', key: 'space-a\0my-skill', value: expect.objectContaining({ spaceId: 'space-a' }) },
    ]))

    // When no spaceId exists in v1 rows, migration uses 'local' and startup re-homes them to the first active Space.
    const localHost = await setup({
      seed: async (seededDomain) => {
        await seededDomain.transaction((tx) => {
          tx.table('setting').put('local\0defaultAutonomy', { spaceId: 'local', autonomy: 'full' })
          tx.table('profile').put('local\0ask', { spaceId: 'local', about: 'migrated' })
        })
      },
    })
    hosts.push(localHost)
    expect(peopleDomainSpec.version).toBe(2)
    expect(localHost.domain.get('space', EntityId(localHost.space.id), localHost.human(localHost.owner))).toMatchObject({ defaultAutonomy: 'full' })
    expect(localHost.domain.get('person', EntityId('ask'), localHost.human(localHost.owner))).toMatchObject({ about: 'migrated' })
  })

  it('delegates other areas, refuses active/unknown persons and plain members, and asks for an agent', async () => {
    const { act, human, agent, owner, member, inbox, domain } = await fixture()
    expect(await act('purge', { kind: 'doc', id: 'd' }, human(owner))).toMatchObject({ ok: false, status: 'invalid', reason: { key: 'act.unknown-action' } })
    expect(await act('purge', { kind: 'person', id: owner }, human(owner))).toMatchObject({ reason: { key: 'person.cannot-remove-self' } })
    expect(await act('purge', { kind: 'person', id: member }, human(owner))).toMatchObject({ reason: { key: 'purge.not-retired' } })
    expect(await act('purge', { kind: 'person', id: 'ghost' }, human(owner))).toMatchObject({ reason: { key: 'person.not-found' } })
    expect(await act('purge', { kind: 'person', id: 'ask' }, human(member))).toMatchObject({ reason: { key: 'people.manager-only' } })
    await act('retireAgent', { id: 'ask' }, human(owner))
    expect(await act('purge', { kind: 'person', id: 'ask' }, agent('full'))).toMatchObject({ ok: false, status: 'pending' })
    const item = inbox.items.at(-1)!
    inbox.items[inbox.items.length - 1] = { ...item, state: 'approved', decision: { verdict: 'approved', by: { kind: 'human', principal: owner }, at: 2 } }
    expect(await domain.settlePending(item.id, human(owner))).toMatchObject({ ok: true })
  })

  it('forbids an agent from raising its own access or granting above its own level', async () => {
    const { act, human, owner, agent, inbox, domain, residents } = await fixture()
    await act('setAccess', { agent: 'full', plugin: 'agents', level: 'read' }, human(owner))
    await act('setAccess', { agent: 'full', plugin: 'web', level: 'read' }, human(owner))
    await expect(act('setAccess', { agent: 'full', plugin: 'web', level: 'write' }, agent('full')))
      .resolves.toMatchObject({ ok: false, status: 'forbidden', reason: { key: 'access.raise-self' } })
    await expect(act('setAccess', { agent: 'full', plugin: 'agents', level: 'write' }, agent('full')))
      .resolves.toMatchObject({ ok: false, status: 'forbidden', reason: { key: 'access.raise-self' } })
    await expect(act('setAccess', { agent: 'ask', plugin: 'web', level: 'write' }, agent('full')))
      .resolves.toMatchObject({ ok: false, status: 'forbidden', reason: { key: 'access.exceed-creator' } })
    await expect(act('createAgent', { name: 'Over', perms: { web: 'write' } }, agent('full')))
      .resolves.toMatchObject({ ok: false, status: 'forbidden', reason: { key: 'access.exceed-creator' } })
    await expect(act('createAgent', { name: 'Within', perms: { todo: 'read', agents: 'read' } }, agent('full')))
      .resolves.toMatchObject({ ok: false, status: 'pending' })
    const item = inbox.items.at(-1)!
    inbox.items[inbox.items.length - 1] = { ...item, state: 'approved', decision: { verdict: 'approved', by: { kind: 'human', principal: owner }, at: 2 } }
    await expect(domain.settlePending(item.id, human(owner)))
      .rejects.toThrow(/Human approval required in Inbox/)
    delete residents.get('full')!.charter.capabilities
    await expect(act('createAgent', { name: 'NoCap', perms: { web: 'read' } }, agent('full')))
      .resolves.toMatchObject({ ok: false, status: 'forbidden', reason: { key: 'access.exceed-creator' } })
  })

  it('collapses tool plugin IDs to capability aliases, falls back to ctx.llm model, and assigns roleId via setHeldRole', async () => {
    const { ctx, act, domain, human, owner, residents, lifecycle } = await fixture({ defaultAgentModel: '' })

    // Populate BOTH canonical capability aliases and raw plugin/MCP IDs on person entity, and clear aliases when set off.
    residents.get('ask')!.charter.capabilities!.plugins = ['@moonweaveai/orsus-tool-fs', '@moonweaveai/orsus-tool-bash', 'mcp:github']
    residents.get('ask')!.charter.capabilities!.pluginPermissions = {
      '@moonweaveai/orsus-tool-fs': 'write',
      '@moonweaveai/orsus-tool-bash': 'read',
      'mcp:github': 'ask',
    }
    expect(domain.get('person', EntityId('ask'), human(owner))?.['perms']).toEqual({
      '@moonweaveai/orsus-tool-fs': 'write',
      '@moonweaveai/orsus-tool-bash': 'read',
      'mcp:github': 'ask',
      files: 'write',
      shell: 'read',
      terminal: 'read',
      github: 'ask',
    })
    const cleared = await act('setAccess', { agent: 'ask', plugin: 'files', level: 'off' }, human(owner))
    expect(cleared.ok).toBe(true)
    expect(residents.get('ask')!.charter.capabilities!.pluginPermissions).not.toHaveProperty('@moonweaveai/orsus-tool-fs')
    expect(residents.get('ask')!.charter.capabilities!.pluginPermissions).not.toHaveProperty('files')
    const clearedTerminal = await act('setAccess', { agent: 'ask', plugin: 'terminal', level: 'off' }, human(owner))
    expect(clearedTerminal.ok).toBe(true)
    expect(residents.get('ask')!.charter.capabilities!.pluginPermissions).not.toHaveProperty('@moonweaveai/orsus-tool-bash')
    expect(residents.get('ask')!.charter.capabilities!.pluginPermissions).not.toHaveProperty('shell')
    expect(residents.get('ask')!.charter.capabilities!.pluginPermissions).not.toHaveProperty('terminal')

    // Fall back to Host ctx.llm first configured model when defaultAgentModel is unset.
    ctx.provide('llm' as never, {
      listProviders: () => [{ id: 'deepseek', configured: true }],
      listModels: () => [{ id: 'deepseek-chat', provider: 'deepseek' }],
    } as never)

    const team = (await act('createTeam', { name: 'Core' }, human(owner)) as { value: string }).value
    const roleId = (await act('createRole', { name: 'Researcher', team }, human(owner)) as { value: string }).value

    const created = await act('createAgent', { name: 'FallbackBot', roleId }, human(owner))
    expect(created.ok).toBe(true)
    expect(lifecycle.create).toHaveBeenLastCalledWith(expect.objectContaining({
      name: 'FallbackBot',
      model: 'deepseek/deepseek-chat',
    }))
    // roleId is assigned through setHeldRole instead of being forwarded to agentManagement.create.
    expect(lifecycle.create).toHaveBeenLastCalledWith(expect.not.objectContaining({ roleId }))
    if (created.ok) {
      expect(domain.get('person', EntityId(created.value as string), human(owner))).toMatchObject({ roleId })
    }
  })

  it('broadcasts live person patches on direct residents.amendCharter and resident lifecycle changes', async () => {
    const { domain, human, owner, residents, amendCharter, emitResidentChange, changes } = await fixture()
    const beforeEntity = domain.get('person', EntityId('ask'), human(owner))!
    const beforeCount = changes.length

    const row = residents.get('ask')!
    await amendCharter('ask', {
      capabilities: {
        ...row.charter.capabilities!,
        model: 'anthropic/claude-sonnet-4',
      },
    }, row.charterRevision)

    expect(changes.length).toBeGreaterThan(beforeCount)
    const amendedPatch = changes.at(-1)?.patches.find(patch => patch.kind === 'person' && patch.id === 'ask' && patch.op === 'put')
    expect(amendedPatch).toBeDefined()
    expect(amendedPatch!.rev).toBeGreaterThan(beforeEntity.rev)
    expect(domain.get('person', EntityId('ask'), human(owner))).toMatchObject({ model: 'anthropic/claude-sonnet-4' })

    const revAfterAmend = amendedPatch!.rev
    row.state = 'archived'
    emitResidentChange('archived', row)
    await new Promise(resolve => setTimeout(resolve, 10))
    const archivedPatch = changes.at(-1)?.patches.find(patch => patch.kind === 'person' && patch.id === 'ask' && patch.op === 'put')
    expect(archivedPatch).toBeDefined()
    expect(archivedPatch!.rev).toBeGreaterThan(revAfterAmend)
    expect(domain.get('person', EntityId('ask'), human(owner))).toMatchObject({ status: 'retired' })

    const revAfterArchive = archivedPatch!.rev
    row.state = 'active'
    emitResidentChange('reactivated', row)
    await new Promise(resolve => setTimeout(resolve, 10))
    const reactivatedPatch = changes.at(-1)?.patches.find(patch => patch.kind === 'person' && patch.id === 'ask' && patch.op === 'put')
    expect(reactivatedPatch).toBeDefined()
    expect(reactivatedPatch!.rev).toBeGreaterThan(revAfterArchive)
    expect(domain.get('person', EntityId('ask'), human(owner))).toMatchObject({ status: 'active' })
  })

  it('expands grantable bundles onto attested child modules, projects bundle perms back, and rejects non-tool UI bundles', async () => {
    const toolDefs: Record<string, { readonly name: string; readonly plugin: string; readonly effect: 'read' | 'write' }> = {
      session_search: { name: 'session_search', plugin: '@moonweaveai/orsus-tool-session-query', effect: 'read' },
      team_spawn: { name: 'team_spawn', plugin: '@moonweaveai/orsus-experimental-tool-agent-team', effect: 'write' },
    }
    const { act, domain, human, owner, residents } = await fixture({
      bundles: [
        {
          name: '@moonweaveai/orsus-experimental-session-search',
          installed: true,
          enabled: true,
          official: true,
          removable: true,
          rows: [{ rowId: 'session-query', moduleName: '@moonweaveai/orsus-tool-session-query' }],
          meta: { title: { en: 'Session search', zh: '会话搜索' } },
        },
        {
          name: '@moonweaveai/orsus-experimental-agent-team-profile',
          installed: true,
          enabled: true,
          official: true,
          removable: true,
          rows: [{ rowId: 'tool-team', moduleName: '@moonweaveai/orsus-experimental-tool-agent-team' }],
          meta: { title: { en: 'Agent Teams', zh: '智能体团队' } },
        },
        {
          name: '@moonweaveai/orsus-experimental-cot-translation-bundle',
          installed: true,
          enabled: true,
          official: true,
          removable: true,
          rows: [{ rowId: 'ui-cot', moduleName: '@moonweaveai/orsus-experimental-client-ui-cot-translation' }],
          meta: { title: { en: 'Machine translation of reasoning', zh: '思考过程翻译' } },
        },
      ],
      beforePlugin: (ctx) => {
        const provider = ctx as { provide(key: string, value: unknown): void }
        provider.provide('tools', {
          schemas: () => Object.values(toolDefs).map(item => ({ name: item.name, description: '' })),
          get: (name: string) => toolDefs[name],
          attestedEffect: (def: { readonly plugin: string; readonly effect: 'read' | 'write' }) => ({
            plugin: def.plugin, effect: def.effect, intrinsic: false,
          }),
        })
        provider.provide('agentPresets', {
          compositionInventory: async () => [{ id: 'resident' }],
          acquireScope: async () => ({ key: Symbol('resident'), async [Symbol.asyncDispose]() {} }),
        })
      },
    })

    const sessionSearchRow = domain.get('plugin', EntityId('@moonweaveai/orsus-experimental-session-search'), human(owner))
    expect(sessionSearchRow).toMatchObject({
      grantable: true,
      grantLevels: ['read'],
      grantTargets: ['@moonweaveai/orsus-tool-session-query'],
    })
    const uiBundleRow = domain.get('plugin', EntityId('@moonweaveai/orsus-experimental-cot-translation-bundle'), human(owner))
    expect(uiBundleRow?.['grantable']).toBe(false)

    // Granting a read-only wrapper bundle expands onto its child attested module and clamps write -> read.
    const grantedRead = await act('setAccess', {
      agent: 'ask',
      plugin: '@moonweaveai/orsus-experimental-session-search',
      level: 'write',
    }, human(owner))
    expect(grantedRead.ok).toBe(true)
    expect(residents.get('ask')!.charter.capabilities!.pluginPermissions?.['@moonweaveai/orsus-tool-session-query']).toBe('read')
    expect((domain.get('person', EntityId('ask'), human(owner))?.['perms'] as Record<string, string>)['@moonweaveai/orsus-experimental-session-search']).toBe('read')

    // Revoking the bundle removes its child attested module from the charter.
    const revoked = await act('setAccess', {
      agent: 'ask',
      plugin: '@moonweaveai/orsus-experimental-session-search',
      level: 'off',
    }, human(owner))
    expect(revoked.ok).toBe(true)
    expect(residents.get('ask')!.charter.capabilities!.pluginPermissions?.['@moonweaveai/orsus-tool-session-query']).toBeUndefined()
    expect((domain.get('person', EntityId('ask'), human(owner))?.['perms'] as Record<string, string>)['@moonweaveai/orsus-experimental-session-search']).toBeUndefined()

    // Attempting to grant a non-tool UI bundle fails loudly instead of silently no-oping.
    const rejected = await act('setAccess', {
      agent: 'ask',
      plugin: '@moonweaveai/orsus-experimental-cot-translation-bundle',
      level: 'write',
    }, human(owner))
    expect(rejected).toMatchObject({ ok: false, status: 'invalid', reason: { key: 'agent.access-ungrantable' } })

    // Granting 'read' to a write-only plugin succeeds instead of throwing agent.access-ungrantable.
    const writeOnlyRead = await act('setAccess', {
      agent: 'ask',
      plugin: '@moonweaveai/orsus-experimental-agent-team-profile',
      level: 'read',
    }, human(owner))
    expect(writeOnlyRead.ok).toBe(true)
    expect(residents.get('ask')!.charter.capabilities!.pluginPermissions?.['@moonweaveai/orsus-experimental-tool-agent-team']).toBe('read')
  })
})
