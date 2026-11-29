/** Agent creation for the Space's accountable owner, reached from a Space conversation through the Space agent directory. */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { ResidentId, pluginPermission } from '@moonweaveai/dsh-experimental-resident'
import { makeDisk } from '../../resident/tests/threads-fixtures.ts'
import { boot, TODO } from './lifecycle-harness.ts'

vi.setConfig({ testTimeout: 30_000 })
afterEach(() => { vi.restoreAllMocks() })

const request = (overrides: Record<string, unknown> = {}) => ({
  requestId: 'owner-1', name: 'Scout', model: 'mock/mock', systemPrompt: 'Watch the backlog.', permissionPreset: 'balanced', ...overrides,
})

describe('owner creation', () => {
  it('creates an agent inside the Space with the preset permissions and lists it as a Space directory agent', async () => {
    const host = await boot(await makeDisk())
    const { spaceId } = host.identity
    const created = await host.ctx.agentLifecycle.createForOwner(spaceId, request())
    const resident = host.ctx.residents.get(ResidentId(created.residentId))
    expect(resident?.name).toBe('Scout')
    expect(pluginPermission(resident?.charter.capabilities, TODO)).toBe('ask')
    expect(host.ctx.spaceRegistry.directoryAgents(spaceId, host.identity.owner.principalId))
      .toEqual([expect.objectContaining({ id: created.residentId, name: 'Scout', status: 'active' })])
    expect(await host.ctx.agentLifecycle.createForOwner(spaceId, request())).toEqual(created)
  })

  it('creates through the registered Space directory and reports its identity and anchor page', async () => {
    const host = await boot(await makeDisk())
    const created = await host.ctx.spaceRegistry.createDirectoryAgent(host.identity.spaceId, request({ requestId: 'owner-2', name: 'Atlas' }))
    expect(host.ctx.residents.get(ResidentId(created.id))?.charter.personaPage.pageId).toBe(created.pageId)
    expect(created.revision).toBe(1)
  })

  it('refuses an unknown preset, unexpected fields, and a Space without an accountable owner', async () => {
    const host = await boot(await makeDisk())
    const { spaceId } = host.identity
    await expect(host.ctx.agentLifecycle.createForOwner(spaceId, request({ permissionPreset: 'reckless' })))
      .rejects.toMatchObject({ code: 'gateway/bad-request' })
    await expect(host.ctx.agentLifecycle.createForOwner(spaceId, request({ roleId: 'role-1' })))
      .rejects.toMatchObject({ code: 'gateway/bad-request' })
    await expect(host.ctx.agentLifecycle.createForOwner(spaceId, request({ name: '' })))
      .rejects.toMatchObject({ code: 'gateway/bad-request' })
    const empty = await host.ctx.spaceRegistry.createSpace('Ownerless')
    await expect(host.ctx.agentLifecycle.createForOwner(empty.id, request({ requestId: 'owner-3' })))
      .rejects.toMatchObject({ code: 'resident-profile/forbidden' })
    expect(host.ctx.residents.list()).toHaveLength(0)
  })

  it('refuses when the owner stops being an active human member before the charter is approved', async () => {
    const host = await boot(await makeDisk())
    const { spaceId, owner } = host.identity
    vi.spyOn(host.ctx.spaceRegistry, 'getPrincipal').mockReturnValue(undefined)
    await expect(host.ctx.agentLifecycle.createForOwner(spaceId, request({ requestId: 'owner-4' })))
      .rejects.toMatchObject({ code: 'resident-profile/forbidden' })
    expect(owner.principalId).toBeDefined()
  })

  it('refuses when the accountable owner changes between authorization and the recheck', async () => {
    const host = await boot(await makeDisk())
    const { spaceId, owner } = host.identity
    const readOwner = vi.fn()
      .mockReturnValueOnce({ spaceId, principalId: owner.principalId })
      .mockReturnValue({ spaceId, principalId: 'someone-else' })
    host.ctx.provide('localOrganizationSpace', { readOwner } as never)
    await expect(host.ctx.agentLifecycle.createForOwner(spaceId, request({ requestId: 'owner-5' })))
      .rejects.toMatchObject({ code: 'resident-profile/forbidden', message: expect.stringContaining('accountable owner') as string })
    expect(host.ctx.residents.list()).toHaveLength(0)
  })
})
