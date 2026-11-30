/** Allowance kind and revoke action. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EntityId } from '@moonweaveai/dsh-experimental-workspace-domain'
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
  const base = { scope: 'session', createdAt: 1, expiresAt: 2, grantedBy: host.owner, approvalRef: 'item-1', uses: 0 }
  host.allowances.set('al-1', { ...base, id: 'al-1', residentId: 'ask', toolName: 'bash', matcher: { kind: 'operation', field: 'operation', value: 'git push' }, sessionId: 's-1' } as never)
  host.allowances.set('al-2', { ...base, id: 'al-2', residentId: 'full', toolName: 'web_fetch', matcher: { kind: 'any' }, uses: 2, expiredAt: 3 } as never)
  return host
}

describe('allowances', () => {
  it('lists the allowances of the Space and filters by agent', async () => {
    const { domain, human, owner, registry } = await fixture()
    const all = domain.query('allowance', {}, human(owner))
    expect(all.items.map(row => row.id)).toEqual(['al-1', 'al-2'])
    expect(domain.get('allowance', EntityId('al-1'), human(owner))).toMatchObject({
      agent: 'ask', capability: 'bash: git push', scope: 'session', status: 'active', session: 's-1', rev: 1,
    })
    expect(domain.get('allowance', EntityId('al-2'), human(owner))).toMatchObject({ capability: 'web_fetch', rev: 4 })
    expect(domain.query('allowance', { where: { agent: 'full' } }, human(owner)).items.map(row => row.id)).toEqual(['al-2'])
    const other = await registry.createSpace('Other')
    expect(domain.get('allowance', EntityId('al-1'), { kind: 'human', id: owner, spaceId: other.id })).toBeUndefined()
    expect(domain.get('allowance', EntityId('missing'), human(owner))).toBeUndefined()
  })

  it('maps a used allowance to ended', async () => {
    const { domain, human, owner, allowances, ctx } = await fixture()
    ctx.autonomyAllowances.statusOf = () => 'used'
    expect(allowances.size).toBe(2)
    expect(domain.get('allowance', EntityId('al-1'), human(owner))).toMatchObject({ status: 'ended' })
  })

  it('revokes an allowance as a member and refuses agents and strangers', async () => {
    const { act, domain, human, owner, agent, changes } = await fixture()
    const revoked = await act('revokeAllowance', { id: 'al-1' }, human(owner))
    expect(revoked.ok).toBe(true)
    expect(changes.at(-1)?.patches[0]).toMatchObject({ kind: 'allowance', id: 'al-1', op: 'put' })
    expect(domain.get('allowance', EntityId('al-1'), human(owner))).toMatchObject({ status: 'revoked' })
    await expect(act('revokeAllowance', { id: 'missing' }, human(owner))).resolves.toMatchObject({ reason: { key: 'allowance.not-found' } })
    await expect(act('revokeAllowance', { id: 'al-2' }, agent('full'))).resolves.toMatchObject({ reason: { key: 'people.human-only' } })
  })
})
