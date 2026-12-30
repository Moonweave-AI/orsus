/** A02 workspace-people lifecycle tests: copyAgent isolation, pause guards, role escalation block, and owner protection. */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { EntityId } from '@moonweaveai/orsus-experimental-workspace-domain'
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

describe('A02 copyAgent lifecycle', () => {
  it('clones non-secret agent configuration into a fresh identity without credentials, scopes, memory, allowances, role seats, or paused state', async () => {
    const host = await fixture()
    const { act, domain, human, owner, residents, lifecycle, allowances, ctx } = host
    const source = residents.get('ask')!
    source.charter.capabilities = {
      model: 'mock/pro',
      systemPrompt: 'Summarize carefully',
      skills: ['summarize'],
      mcpServers: ['srv-private'],
      plugins: ['todo', 'web'],
      pluginPermissions: { todo: 'write', web: 'read' },
    }
    const team = (await act('createTeam', { name: 'Ops', owner: 'ask' }, human(owner)) as { value: string }).value
    const role = (await act('createRole', { name: 'Analyst', team, holder: 'ask' }, human(owner)) as { value: string }).value
    allowances.set('allow-ask', { id: 'allow-ask', residentId: 'ask' } as never)
    ctx.provide('duties', {
      isPaused: (id: string) => id === 'ask',
      pause: vi.fn(async () => undefined),
      resume: vi.fn(async () => undefined),
    } as never)
    await act('updateAgent', {
      id: 'ask',
      patch: { about: 'Research helper', title: 'Analyst', avatar: 'bot-a', paused: true },
    }, human(owner))

    const copied = await act('copyAgent', { sourceId: 'ask', name: 'Ask Clone' }, human(owner))
    expect(copied.ok).toBe(true)
    const cloneId = copied.ok ? copied.value as string : ''
    expect(cloneId).not.toBe('ask')
    expect(lifecycle.create).toHaveBeenCalledWith(expect.objectContaining({
      name: 'Ask Clone',
      model: 'mock/pro',
      systemPrompt: 'Summarize carefully',
      pluginPermissions: { todo: 'write', web: 'read' },
    }))
    const createdArgs = lifecycle.create.mock.calls.at(-1)?.[0] as Record<string, unknown>
    expect(createdArgs).not.toHaveProperty('roleId')
    expect(createdArgs).not.toHaveProperty('scopes')
    expect(createdArgs).not.toHaveProperty('credentials')
    expect(createdArgs).not.toHaveProperty('credentialGrants')
    expect(createdArgs).not.toHaveProperty('memory')

    const cloneEntity = domain.get('person', EntityId(cloneId), human(owner))!
    expect(cloneEntity).toMatchObject({
      kind: 'agent',
      name: 'Ask Clone',
      status: 'active',
      about: 'Research helper',
      title: 'Analyst',
      avatar: 'bot-a',
      createdBy: owner,
    })
    expect(cloneEntity).not.toHaveProperty('roleId')
    expect(cloneEntity['paused']).not.toBe(true)
    expect(domain.get('role', EntityId(role), human(owner))).toMatchObject({ holder: 'ask' })
    expect([...allowances.values()].filter(entry => entry.residentId === cloneId)).toHaveLength(0)

    // Duplicate name conflict and retired source must be refused.
    await expect(act('copyAgent', { sourceId: 'ask', name: 'Ask Clone' }, human(owner)))
      .resolves.toMatchObject({ status: 'invalid', reason: { key: 'agent.name-taken' } })
    await act('retireAgent', { id: 'ask' }, human(owner), true)
    await expect(act('copyAgent', { sourceId: 'ask', name: 'Ask Clone 2' }, human(owner)))
      .resolves.toMatchObject({ status: 'invalid', reason: { key: 'agent.already-retired' } })
  })

  it('refuses cross-space copies and blocks an agent creator from cloning permissions above its own ceiling', async () => {
    const { act, human, agent, owner, residents, registry } = await fixture()
    const full = residents.get('full')!
    full.charter.capabilities = {
      model: 'mock/pro',
      systemPrompt: 'High privilege',
      skills: [],
      mcpServers: [],
      plugins: ['web'],
      pluginPermissions: { web: 'write' },
    }
    await expect(act('copyAgent', { sourceId: 'full', name: 'Escalated' }, agent('ask')))
      .resolves.toMatchObject({ status: 'forbidden', reason: { key: 'access.exceed-creator' } })

    const otherSpace = await registry.createSpace('Other')
    full.charter.personaPage.spaceId = otherSpace.id
    await expect(act('copyAgent', { sourceId: 'full', name: 'Cross Space' }, human(owner)))
      .resolves.toMatchObject({ status: 'invalid', reason: { key: 'person.not-found' } })
  })
})

describe('A02 member privilege, owner protection, and retired pause guards', () => {
  it('blocks agents from changing human member Space roles through updateMember and keeps the last Space owner', async () => {
    const { act, human, agent, owner, admin, member, space, registry } = await fixture()
    await expect(act('updateMember', { id: member, patch: { role: 'admin' } }, agent('full')))
      .resolves.toMatchObject({ status: 'forbidden', reason: { key: 'settings.agent-change' } })

    // Last owner cannot be removed or demoted directly or through updateMember.
    await expect(act('updateMember', { id: owner, patch: { role: 'viewer' } }, human(owner)))
      .resolves.toMatchObject({ status: 'invalid', reason: { key: 'error.space.forbidden' } })
    await expect(act('removeMember', { id: owner }, human(owner)))
      .resolves.toMatchObject({ status: 'invalid', reason: { key: 'person.cannot-remove-self' } })
    await expect(act('removeMember', { id: owner }, human(admin)))
      .resolves.toMatchObject({ status: 'invalid', reason: { key: 'error.space.forbidden' } })
    expect(registry.listMembers(space.id).some(row => row.principalId === owner && row.role === 'owner')).toBe(true)
  })

  it('refuses pausing or resuming a retired agent through updateAgent and saveAgentProfile', async () => {
    const { act, human, owner } = await fixture()
    expect((await act('retireAgent', { id: 'ask' }, human(owner))).ok).toBe(true)
    await expect(act('updateAgent', { id: 'ask', patch: { paused: false } }, human(owner)))
      .resolves.toMatchObject({ status: 'invalid', reason: { key: 'agent.already-retired' } })
    await expect(act('saveAgentProfile', { id: 'ask', paused: false }, human(owner)))
      .resolves.toMatchObject({ status: 'invalid', reason: { key: 'agent.already-retired' } })
  })
})
