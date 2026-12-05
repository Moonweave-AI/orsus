/** The model tools: finding references, result metadata, and presentation. */

import { describe, expect, it } from 'vitest'
import { parseFindingRef } from '../src/ledger/tools.ts'
import { boot, textOf } from './host.ts'

describe('parseFindingRef', () => {
  it.each([
    ['ledger:abc:renewal:k:2026-12-01', { entry: 'abc', key: 'renewal:k:2026-12-01' }],
    ['ledger:abc:k', { entry: 'abc', key: 'k' }],
    ['other:abc:k', undefined],
    ['ledger:abc', undefined],
    ['ledger::k', undefined],
    ['ledger:abc:', undefined],
    ['ledger:', undefined],
  ])('%s', (ref, expected) => {
    expect(parseFindingRef(ref)).toEqual(expected)
  })
})

const SHOP = { merchant: 'Shop', item: 'Lamp', total: '1.00' }

describe('tool presentation', () => {
  it('describes calls and results of the three tools', async () => {
    const host = await boot()
    const ok = { isError: false, content: [] }
    const failed = { isError: true, content: [] }
    const import_ = host.ctx.tools.get('ledger_import')
    const review = host.ctx.tools.get('ledger_review')
    const checkout = host.ctx.tools.get('commerce_checkout')
    expect(import_?.presentCall?.({ text: 'x' })).toMatchObject({ title: expect.stringContaining('bills') as string })
    expect(import_?.presentResult?.({ text: 'x' }, ok)).toMatchObject({ title: 'Bills ledger updated' })
    expect(import_?.presentResult?.({ text: 'x' }, failed)).toBeUndefined()
    expect(review?.presentCall?.({ action: 'list' })).toMatchObject({ title: 'Review the bills ledger' })
    expect(review?.presentCall?.({ action: 'acknowledge' })).toMatchObject({ title: 'Acknowledge a ledger finding' })
    expect(review?.presentResult?.({ action: 'list' }, ok)).toMatchObject({ title: 'Bills ledger reviewed' })
    expect(review?.presentResult?.({ action: 'list' }, failed)).toBeUndefined()
    expect(checkout?.presentCall?.(SHOP)).toMatchObject({ title: 'Checkout handoff: Shop' })
    expect(checkout?.presentResult?.(SHOP, ok)).toMatchObject({ title: 'Handed off to the owner: Shop' })
    expect(checkout?.presentResult?.(SHOP, failed)).toBeUndefined()
  })

  it('persists compact metadata with each result', async () => {
    const host = await boot()
    const text = 'Date,Description,Amount\n2026-12-02,SHOP,-5.00\n'
    expect((await host.run('ledger_import', { text, format: 'bank-csv' })).meta).toEqual({ format: 'bank-csv', imported: 1, duplicates: 0 })
    expect((await host.run('ledger_review', { action: 'list' })).meta).toEqual({ findings: 0 })
    expect(textOf(await host.run('ledger_review', { action: 'list' }))).toBe('{"findings":[]}')
  })

  it('rejects an acknowledgement without a reference', async () => {
    const host = await boot()
    expect((await host.run('ledger_review', { action: 'acknowledge' })).isError).toBe(true)
  })

  it('caps the problems an import reports', async () => {
    const host = await boot()
    const rows = Array.from({ length: 15 }, (_row, index) => `bad-date-${String(index)},SHOP,-5.00`).join('\n')
    const result = JSON.parse(textOf(await host.run('ledger_import', { text: `Date,Description,Amount\n${rows}\n`, format: 'bank-csv' }))) as { problems: string[] }
    expect(result.problems.length).toBeLessThanOrEqual(10)
  })

  it('lists a due finding with its date and acknowledges it by reference', async () => {
    const host = await boot()
    const invoice = 'From: Cloud <a@cloud.example>\nSubject: Invoice\nDate: 2000-01-01\nAmount due: $29.00\nDue date: 2000-01-10\nInvoice number: INV-1\n'
    await host.run('ledger_import', { text: invoice, format: 'invoice' })
    const listed = JSON.parse(textOf(await host.run('ledger_review', { action: 'list' }))) as { findings: { ref: string; dueAt?: string; check: string }[] }
    expect(listed.findings[0]).toMatchObject({ check: 'due-date', dueAt: '2000-01-10' })
    const ref = listed.findings[0]?.ref ?? ''
    expect(JSON.parse(textOf(await host.run('ledger_review', { action: 'acknowledge', ref })))).toMatchObject({ acknowledged: true })
    expect(JSON.parse(textOf(await host.run('ledger_review', { action: 'list' })))).toEqual({ findings: [] })
  })
})
