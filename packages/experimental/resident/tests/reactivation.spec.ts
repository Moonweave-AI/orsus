import { describe, expect, it, vi } from 'vitest'
import * as residentPlugin from '../src/index.ts'
import { acceptAllResolver } from './charter-fixtures.ts'
import { ResidentId, ResidentReactivationFailed } from '../src/index.ts'
import { approval, boot, bootStorage, makeRoot, provisionRequest } from './harness.ts'

const request = { approvedBy: { ...approval, requestId: 'rehire-1' }, reason: 'Resume research.' }

describe('resident reactivation', () => {
  it('returns the same identity to active at its latest applied charter and persists retry identity across restart', async () => {
    const root = await makeRoot()
    const { ctx } = await boot(root)
    const original = await ctx.residents.provision(provisionRequest(), approval)
    await ctx.residents.amendCharter(original.id, { purpose: 'Follow the new research plan.' }, 1)
    await ctx.residents.archive(original.id, approval)
    const changes = vi.fn()
    ctx.residents.onChange(changes)
    const restored = await ctx.residents.reactivate(original.id, request)
    expect(restored).toMatchObject({ id: original.id, state: 'active', charterRevision: 2, createdAt: original.createdAt })
    expect(restored.charter.purpose).toBe('Follow the new research plan.')
    expect(restored.archivedAt).toBeUndefined()
    expect(restored.archivedBy).toBeUndefined()
    expect(changes).toHaveBeenCalledExactlyOnceWith({ kind: 'reactivated', resident: restored })
    expect(await ctx.residents.reactivate(original.id, request)).toEqual(restored)
    expect(changes).toHaveBeenCalledTimes(1)
    await ctx.fiber.dispose()
    const again = await boot(root)
    expect(await again.ctx.residents.reactivate(original.id, request)).toEqual(restored)
    await expect(again.ctx.residents.reactivate(original.id, {
      ...request, approvedBy: { ...request.approvedBy, requestId: 'different' },
    })).rejects.toBeInstanceOf(ResidentReactivationFailed)
  })

  it('leaves an archived resident unchanged after invalid input or rejected approval', async () => {
    const { ctx } = await boot(await makeRoot())
    const resident = await ctx.residents.provision(provisionRequest(), approval)
    const archived = await ctx.residents.archive(resident.id, approval)
    await expect(ctx.residents.reactivate(ResidentId('missing'), request)).rejects.toMatchObject({
      code: 'reactivation-failed', cause: { code: 'not-found' },
    })
    await expect(ctx.residents.reactivate(resident.id, { ...request, reason: ' ' })).rejects.toMatchObject({
      code: 'reactivation-failed', cause: { code: 'input-invalid' },
    })
    const reject = ctx.residents.registerCharterResolver({ verifyApproval: () => 'not-an-editor' })
    await expect(ctx.residents.reactivate(resident.id, request)).rejects.toBeInstanceOf(ResidentReactivationFailed)
    reject()
    expect(ctx.residents.get(resident.id)).toEqual(archived)
  })

  it('revalidates all latest charter references before restoring authority', async () => {
    const { ctx } = await bootStorage(await makeRoot())
    await ctx.plugin(residentPlugin, residentPlugin.Config({}))
    let presetExists = true
    ctx.residents.registerCharterResolver({ ...acceptAllResolver, hasPreset: () => presetExists })
    const resident = await ctx.residents.provision(provisionRequest(), approval)
    const archived = await ctx.residents.archive(resident.id, approval)
    presetExists = false
    await expect(ctx.residents.reactivate(resident.id, request)).rejects.toMatchObject({
      code: 'reactivation-failed', cause: { code: 'charter-invalid' },
    })
    expect(ctx.residents.get(resident.id)).toEqual(archived)
  })

  it('requires fresh approval after each archive and refuses to reuse the archive approval', async () => {
    const { ctx } = await boot(await makeRoot())
    const resident = await ctx.residents.provision(provisionRequest(), approval)
    await ctx.residents.archive(resident.id, approval)
    await expect(ctx.residents.reactivate(resident.id, { ...request, approvedBy: approval }))
      .rejects.toMatchObject({ code: 'reactivation-failed', cause: { code: 'input-invalid' } })
    await ctx.residents.reactivate(resident.id, request)
    const archived = await ctx.residents.archive(resident.id, approval)
    await expect(ctx.residents.reactivate(resident.id, request))
      .rejects.toMatchObject({ code: 'reactivation-failed', cause: { code: 'input-invalid' } })
    expect(ctx.residents.get(resident.id)).toEqual(archived)
    await expect(ctx.residents.reactivate(resident.id, {
      ...request, approvedBy: { ...request.approvedBy, requestId: 'rehire-2' },
    })).resolves.toMatchObject({ id: resident.id, state: 'active' })
  })

  it('checks capacity at the restoration transaction and leaves archived state intact on failure', async () => {
    const { ctx } = await boot(await makeRoot(), { maxResidents: 1 })
    const resident = await ctx.residents.provision(provisionRequest(), approval)
    const archived = await ctx.residents.archive(resident.id, approval)
    await ctx.residents.provision(provisionRequest('Other'), approval)
    await expect(ctx.residents.reactivate(resident.id, request)).rejects.toMatchObject({
      code: 'reactivation-failed', cause: { code: 'limit-reached' },
    })
    expect(ctx.residents.get(resident.id)).toEqual(archived)
  })
})
