/** Plugin wiring: services, tools, heartbeat agenda, autonomy classifier, skill, and load-time failures. */

import { describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { ResidentId } from '@moonweaveai/cantilune-experimental-resident/types'
import * as PackLife from '../src/index.ts'
import { boot, textOf } from './host.ts'

describe('pack-life plugin', () => {
  it('provides the services and registers the three tools', async () => {
    const host = await boot()
    expect(host.ctx.billsLedger).toBeDefined()
    expect(host.ctx.commerceGuard).toBeDefined()
    expect(host.ctx.packLife).toBeDefined()
    expect(host.ctx.packLife.roles().map(role => role.id)).toEqual([
      'chief-of-staff', 'research-scout', 'finance-clerk', 'home-travel-ops',
    ])
    expect(host.ctx.packLife.duties()).toHaveLength(9)
    for (const name of ['ledger_import', 'ledger_review', 'commerce_checkout']) expect(host.ctx.tools.get(name)).toBeDefined()
  })

  it('registers a resident role title source that resolves life template titles', async () => {
    const matchedById = await boot({ residentRole: { title: 'custom-name', roleId: 'finance-clerk' } })
    expect(matchedById.roleTitleSources).toHaveLength(1)
    expect(matchedById.roleTitleSources[0]?.(ResidentId('res-1'))).toEqual(['Finance Clerk'])

    const matchedByTitle = await boot({ residentRole: { title: 'chief-of-staff' } })
    expect(matchedByTitle.roleTitleSources[0]?.(ResidentId('res-1'))).toEqual(['Chief of Staff'])

    const unrelated = await boot({ residentRole: { title: 'unregistered-role' } })
    expect(unrelated.roleTitleSources[0]?.(ResidentId('res-1'))).toBeUndefined()

    const noRole = await boot()
    expect(noRole.roleTitleSources[0]?.(ResidentId('res-1'))).toBeUndefined()
  })

  it('imports a document and lists findings through the tools', async () => {
    const host = await boot()
    const text = 'Date,Description,Amount\n2026-10-02,STREAMFLIX*MEMBERSHIP,-9.99\n2026-11-02,STREAMFLIX*MEMBERSHIP,-9.99\n2026-12-02,STREAMFLIX*MEMBERSHIP,-12.99\n'
    const imported = await host.run('ledger_import', { text, format: 'bank-csv' })
    expect(imported.isError).not.toBe(true)
    expect(JSON.parse(textOf(imported))).toMatchObject({ format: 'bank-csv', imported: 3, duplicates: 0 })
    expect(host.workspace.calls.every(call => call.actor.id === 'res-1' && call.actor.spaceId === 'space-1')).toBe(true)
    const again = JSON.parse(textOf(await host.run('ledger_import', { text, format: 'bank-csv' }))) as { duplicates: number }
    expect(again.duplicates).toBe(3)
    const listed = JSON.parse(textOf(await host.run('ledger_review', { action: 'list' }))) as { findings: { ref: string }[] }
    expect(Array.isArray(listed.findings)).toBe(true)
    const bad = await host.run('ledger_review', { action: 'acknowledge', ref: 'nonsense' })
    expect(bad.isError).toBe(true)
    const [first] = listed.findings
    if (first !== undefined) {
      expect(JSON.parse(textOf(await host.run('ledger_review', { action: 'acknowledge', ref: first.ref })))).toMatchObject({ acknowledged: true })
    }
    const missing = await host.run('ledger_review', { action: 'acknowledge', ref: 'ledger:nothing:renewal:x' })
    expect(JSON.parse(textOf(missing))).toMatchObject({ acknowledged: false })
  })

  it('reports an import error without writing', async () => {
    const host = await boot()
    const result = await host.run('ledger_import', { text: '   ' })
    expect(result.isError).toBe(true)
    expect(host.workspace.calls).toEqual([])
  })

  it('registers the agenda with the resident time zone and a fallback', async () => {
    const zoned = await boot({ heartbeat: true, timeZone: 'Asia/Shanghai' })
    const provider = zoned.agendas.get('check')
    expect(provider?.name).toBe('bills-ledger')
    expect(await provider?.collect(ResidentId('res-1'), new Date('2026-12-05T20:00:00Z'))).toEqual([])
    const plain = await boot({ heartbeat: true, config: { timeZone: 'UTC' } })
    expect(await plain.agendas.get('check')?.collect(ResidentId('res-1'), new Date())).toEqual([])
  })

  it('classifies commerce and ledger calls for autonomy', async () => {
    const host = await boot({ autonomy: true })
    const [classify] = host.classifiers
    expect(classify).toBeDefined()
    const call = (toolName: string, input: unknown) => classify?.({ toolName, input } as Parameters<NonNullable<typeof classify>>[0])
    expect(call('commerce_checkout', {})).toEqual({ kind: 'class', actionClass: 'commerce-stage' })
    expect(call('ledger_import', {})).toEqual({ kind: 'class', actionClass: 'write-domain' })
    expect(call('ledger_review', { action: 'acknowledge' })).toEqual({ kind: 'class', actionClass: 'write-domain' })
    expect(call('ledger_review', { action: 'list' })).toEqual({ kind: 'class', actionClass: 'read' })
    expect(call('browser_click', { element: 'Place your order' })).toEqual({ kind: 'class', actionClass: 'purchase-confirm' })
    expect(call('browser_click', { element: 'Add to cart' })).toEqual({ kind: 'class', actionClass: 'commerce-stage' })
    expect(call('browser_click', { element: 'Read more' })).toBeUndefined()
    expect(call('browser_snapshot', {})).toBeUndefined()
  })

  it('uses the Space owner and the configured zone for a call outside a resident', async () => {
    const host = await boot({ human: true, config: { timeZone: 'Asia/Shanghai' } })
    const result = await host.run('ledger_review', { action: 'list' })
    expect(JSON.parse(textOf(result))).toEqual({ findings: [] })
  })

  it('gives a resident without a persona Space no agenda', async () => {
    const host = await boot({ heartbeat: true, noPersonaSpace: true })
    expect(await host.agendas.get('check')?.collect(ResidentId('res-1'), new Date())).toEqual([])
  })

  it('warns about rows that are not ledger entries', async () => {
    const host = await boot()
    host.workspace.seed('Bills and Subscriptions', 'db', [{ id: 'hand-made', title: 'x', date: '2026-12-01' }])
    expect(JSON.parse(textOf(await host.run('ledger_review', { action: 'list' })))).toEqual({ findings: [] })
  })

  it('registers the bundled staging skill', async () => {
    const host = await boot({ skills: true })
    expect(host.skills.map(skill => skill.name)).toEqual(['commerce-staging'])
  })

  it('formats a local day in a time zone', () => {
    expect(PackLife.localDay(new Date('2026-12-05T20:00:00Z'), 'Asia/Shanghai')).toBe('2026-12-06')
    expect(PackLife.localDay(new Date('2026-12-05T20:00:00Z'), 'UTC')).toBe('2026-12-05')
  })

  it('fails at load for an invalid configuration', async () => {
    const ctx = new Context()
    const base = PackLife.Config({})
    const invalid = Object.assign({}, base, { maxImportRows: 0 })
    expect(() => { PackLife.apply(ctx, invalid) }).toThrow(expect.objectContaining({ code: 'PACK_LIFE_CONFIG' }))
    await ctx.fiber.dispose()
  })
})
