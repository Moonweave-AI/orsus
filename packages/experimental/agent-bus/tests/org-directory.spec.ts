import { describe, expect, it, vi } from 'vitest'
import { CircleId, RoleId, type OrgService } from '@moonweaveai/cantilune-experimental-org'
import { ResidentId } from '@moonweaveai/cantilune-experimental-resident/types'
import { orgBusDirectory } from '../src/org-directory.ts'
import { setup } from './harness.ts'

describe('organization bus directory', () => {
  it('lists each open assignee of the circle once and names no coordinator or owner', async () => {
    const ada = { kind: 'agent', resident: ResidentId('ada') } as const
    const olive = { kind: 'human', principal: 'olive' } as const
    const gone = { kind: 'agent', resident: ResidentId('gone') } as const
    const org = {
      roles: () => [{ id: RoleId('lead') }, { id: RoleId('analyst') }],
      assignments: (role: RoleId) => role === RoleId('lead')
        ? [{ member: ada }, { member: gone, until: 5 }]
        : [{ member: olive }, { member: ada }],
    } as never as Pick<OrgService, 'roles' | 'assignments'>
    const directory = orgBusDirectory(org)
    await expect(directory.members(CircleId('circle'))).resolves.toEqual([ada, olive])
    await expect(directory.coordinatorOf(ada)).resolves.toBeUndefined()
    await expect(directory.owner()).resolves.toBeUndefined()
  })

  it('registers the directory when an organization mounts after the bus', async () => {
    const h = await setup({ directory: false })
    const register = vi.spyOn(h.ctx.agentBus, 'registerDirectory')
    h.ctx.provide('org', { roles: () => [], assignments: () => [] } as never)
    await vi.waitFor(() => { expect(register).toHaveBeenCalledOnce() })
    await h.ctx.fiber.dispose()
  })
})
