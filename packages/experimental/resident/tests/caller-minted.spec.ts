/** Caller-minted ids, fenced provisioning, and one-revision renames used by direct agent creation and update. */

import { describe, expect, it } from 'vitest'
import { brandString } from '@moonweaveai/cantilune-brand'
import { CharterRevisionConflict, ResidentId, type OffboardingFenceOwner } from '../src/index.ts'
import { approval, boot, charterDraft, makeRoot, provisionRequest } from './harness.ts'

const owner = brandString<OffboardingFenceOwner>('resident-create:request-1')

describe('caller-minted provisioning', () => {
  it('creates the resident under the supplied id and refuses to create it twice', async () => {
    const { ctx } = await boot(await makeRoot())
    const id = ResidentId('minted-1')
    const created = await ctx.residents.provision(provisionRequest('Ada', { id }), approval)
    expect(created.id).toBe(id)
    await expect(ctx.residents.provision(provisionRequest('Bob', { id }), approval))
      .rejects.toMatchObject({ code: 'input-invalid' })
    expect(ctx.residents.get(id)?.name).toBe('Ada')
  })

  it('commits the admission fence with the resident, so it is never admissible before release', async () => {
    const root = await makeRoot()
    const first = await boot(root)
    const id = ResidentId('minted-2')
    await first.ctx.residents.provision(provisionRequest('Ada', { id, fence: owner }), approval)
    expect(first.ctx.residentControls.isResidentFrozen(id)).toBe(true)
    await first.ctx.fiber.dispose()
    const second = await boot(root)
    expect(second.ctx.residentControls.isResidentFrozen(id)).toBe(true)
    await second.ctx.residentControls.releaseOffboardingFence(id, owner)
    expect(second.ctx.residentControls.isResidentFrozen(id)).toBe(false)
  })

  it('stores no fence when provisioning is refused', async () => {
    const { ctx } = await boot(await makeRoot(), { maxResidents: 1 })
    await ctx.residents.provision(provisionRequest('Ada'), approval)
    const id = ResidentId('minted-3')
    await expect(ctx.residents.provision(provisionRequest('Bob', { id, fence: owner }), approval))
      .rejects.toMatchObject({ code: 'limit-reached' })
    expect(ctx.residentControls.isResidentFrozen(id)).toBe(false)
  })
})

describe('amending the name with the charter', () => {
  it('changes both in one revision and refuses a stale writer', async () => {
    const { ctx } = await boot(await makeRoot())
    const created = await ctx.residents.provision(provisionRequest('Ada'), approval)
    const updated = await ctx.residents.rename(created.id, '  Grace ', 1, approval, { purpose: 'New purpose' })
    expect(updated).toMatchObject({ name: 'Grace', charterRevision: 2 })
    expect(updated.charter.purpose).toBe('New purpose')
    await expect(ctx.residents.rename(created.id, 'Late', 1, approval, {}))
      .rejects.toBeInstanceOf(CharterRevisionConflict)
    await expect(ctx.residents.rename(created.id, '  ', 2, approval, { purpose: charterDraft().purpose }))
      .rejects.toMatchObject({ code: 'input-invalid' })
    expect(ctx.residents.get(created.id)).toMatchObject({ name: 'Grace', charterRevision: 2 })
  })
})
