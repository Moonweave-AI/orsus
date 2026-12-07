import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { mountMemoryStorageDomain } from '@moonweaveai/cantilune-agent-loop-testkit'
import { ResidentId } from '@moonweaveai/cantilune-experimental-resident/types'
import {
  CredentialGrantId, ResidentCredentialGrantLedger, credentialGrantDomainSpec,
} from '../src/credential-grants.ts'
import type { ApprovalRef } from '../src/types.ts'

const contexts: Context[] = []
afterEach(async () => { await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose())) })

const resident = ResidentId('resident')
const other = ResidentId('other')
const approval: ApprovalRef = { kind: 'human', principal: 'owner', requestId: 'approval', at: new Date(1000) }

async function ledger(ids?: () => string) {
  const ctx = new Context()
  contexts.push(ctx)
  await mountMemoryStorageDomain(ctx)
  const domain = await ctx.storageDomain.open(credentialGrantDomainSpec)
  ctx.effect(() => () => domain.close())
  const grants = new ResidentCredentialGrantLedger(domain, () => 1000, ids)
  return { ctx, domain, grants }
}

describe('resident credential grants', () => {
  it('permits a name only to a resident holding an active grant, and an open name to every resident', async () => {
    const h = await ledger()
    expect(h.grants.permits(other, 'vault/api')).toBe(false)
    await h.grants.issue(other, 'vault/api', approval)
    expect(h.grants.permits(other, 'vault/api')).toBe(true)
    expect(h.grants.permits(ResidentId('third'), 'vault/api')).toBe(false)
    expect(h.grants.permits(other, 'vault/other')).toBe(false)
    await h.grants.revokeResident(other)
    expect(h.grants.permits(other, 'vault/api')).toBe(false)
    const open = new ResidentCredentialGrantLedger(h.domain, () => 1000, undefined, new Set(['provider/key']))
    expect(open.permits(other, 'provider/key')).toBe(true)
    expect(open.permits(other, 'vault/api')).toBe(false)
  })

  it('issues an active grant and refuses blank names or approvals', async () => {
    const mintedHost = await ledger()
    const minted = new ResidentCredentialGrantLedger(mintedHost.domain, () => 5)
    const id = await minted.issue(resident, 'vault/api', approval)
    expect(id).toMatch(/^[0-9a-f-]{36}$/)
    expect(minted.allows(resident, id)).toBe(true)
    const h = await ledger()
    await expect(h.grants.issue(resident, '  ', approval)).rejects.toMatchObject({
      code: 'credential-grant-invalid', reason: 'a credential name is required',
    })
    await expect(h.grants.issue(resident, 'vault/api', { ...approval, requestId: ' ' })).rejects.toMatchObject({
      code: 'credential-grant-invalid', reason: 'an approval request id is required',
    })
    await expect(h.grants.issue(resident, 'vault/api', { ...approval, principal: '' })).rejects.toMatchObject({
      code: 'credential-grant-invalid', reason: 'an approval principal is required',
    })
    expect(h.grants.grantsFor(resident)).toEqual([])
  })

  it('keeps a revoked id invalid, reissues the same name under a new id, and reopens the domain', async () => {
    const ids = ['same', 'other-grant', 'fresh', 'same']
    const h = await ledger(() => ids.shift() ?? 'extra')
    const oldId = await h.grants.issue(resident, 'vault/api', approval)
    expect(h.grants.allows(other, oldId)).toBe(false)
    expect(h.grants.allows(resident, CredentialGrantId('missing'))).toBe(false)
    const tx = vi.spyOn(h.domain, 'transaction')
    await h.grants.revokeResident(other)
    expect(tx).not.toHaveBeenCalled()
    await h.grants.issue(other, 'other/cred', approval)
    await h.grants.revokeResident(resident)
    expect(h.grants.allows(resident, oldId)).toBe(false)
    tx.mockClear()
    await h.grants.revokeResident(resident)
    expect(tx).not.toHaveBeenCalled()
    const again = await h.grants.issue(resident, 'vault/api', approval)
    expect(again).not.toBe(oldId)
    expect(h.grants.allows(resident, oldId)).toBe(false)
    expect(h.grants.allows(resident, again)).toBe(true)
    await h.grants.revokeResident(resident)
    await expect(h.grants.issue(resident, 'vault/other', approval)).rejects.toMatchObject({
      code: 'credential-grant-invalid', reason: 'a credential grant id is already stored',
    })
    expect(h.grants.allows(resident, CredentialGrantId('same'))).toBe(false)
    await h.domain.close()
    const reopened = await h.ctx.storageDomain.open(credentialGrantDomainSpec)
    const restored = new ResidentCredentialGrantLedger(reopened, () => 5, () => 'unused')
    expect(restored.allows(resident, oldId)).toBe(false)
    expect(restored.grantsFor(resident).some(grant => grant.id === again && grant.state === 'revoked')).toBe(true)
    await reopened.close()
  })

  it('reuses an active grant for the same approval and collapses repeated names', async () => {
    const h = await ledger(() => 'only')
    const first = await h.grants.install(resident, approval, [])
    expect(first).toEqual([])
    const installed = await h.grants.install(resident, approval, ['vault/api', 'vault/api'])
    expect(installed).toEqual([CredentialGrantId('only'), CredentialGrantId('only')])
    expect(await h.grants.install(resident, approval, ['vault/api'])).toEqual([CredentialGrantId('only')])
    await expect(h.grants.issue(resident, 'vault/api', { ...approval, requestId: 'other-approval' })).rejects.toMatchObject({
      code: 'credential-grant-invalid', reason: 'a credential grant id is already stored',
    })
    expect(h.grants.grantsFor(resident)).toHaveLength(1)
    expect(h.grants.grantsFor(other)).toEqual([])
    const kept = h.grants.grantsFor(resident)[0]!
    expect(h.grants.allows(resident, kept.id)).toBe(true)
  })
})
