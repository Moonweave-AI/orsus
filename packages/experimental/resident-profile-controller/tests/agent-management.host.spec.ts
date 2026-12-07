/**
 * Agent lifecycle for a managing member named by the workspace domain, composed like the Remote requests.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { ResidentId } from '@moonweaveai/cantilune-experimental-resident'
import { makeDisk } from '../../resident/tests/threads-fixtures.ts'
import { boot } from './lifecycle-harness.ts'

// Each case boots the whole organization composition.
vi.setConfig({ testTimeout: 30_000 })
afterEach(() => { vi.restoreAllMocks() })

describe('agent management for a member', () => {
  it('creates, renames, archives, and restores an agent as the organization owner', async () => {
    const host = await boot(await makeDisk())
    const manager = { principalId: host.identity.owner.principalId, spaceId: host.identity.spaceId }
    const created = await host.ctx.agentManagement.create(manager, { ...host.creation(), roleId: (await host.vacantRole()).roleId })
    expect(host.ctx.residents.get(ResidentId(created.residentId))).toMatchObject({ name: 'Nova', state: 'active' })
    const renamed = await host.ctx.agentManagement.update(manager, { residentId: created.residentId, expectedRevision: created.revision, name: ' Vega ' })
    expect(host.ctx.residents.get(ResidentId(created.residentId))).toMatchObject({ name: 'Vega', charterRevision: renamed.revision })
    await host.ctx.agentManagement.update(manager, { residentId: created.residentId, expectedRevision: renamed.revision, model: 'mock/mock' })
    await host.tick()
    await expect(host.ctx.agentManagement.archive(manager, created.residentId)).resolves.toMatchObject({ status: 'archived' })
    await host.tick()
    await expect(host.ctx.agentManagement.restore(manager, created.residentId)).resolves.toMatchObject({ residentId: created.residentId })
    expect(host.ctx.residents.get(ResidentId(created.residentId))?.state).toBe('active')
  })

  it('refuses a member who may not manage agents and an agent of another Space', async () => {
    const host = await boot(await makeDisk())
    const member = { principalId: host.identity.member.principalId, spaceId: host.identity.spaceId }
    await expect(host.ctx.agentManagement.create(member, host.creation())).rejects.toMatchObject({ code: 'resident-profile/forbidden' })
    const owner = { principalId: host.identity.owner.principalId, spaceId: host.identity.spaceId }
    await expect(host.ctx.agentManagement.archive(owner, 'missing')).rejects.toMatchObject({ code: 'resident-profile/not-found' })
  })
})
