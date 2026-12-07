/** Ledger service: import limits, dedupe, documents, findings, and the heartbeat agenda. */

import { describe, expect, it, vi } from 'vitest'
import type { WorkspaceActor } from '@moonweaveai/cantilune-experimental-workspace-domain'
import { ResidentId } from '@moonweaveai/cantilune-experimental-resident/types'
import { LedgerServiceImpl } from '../src/ledger/service.ts'
import { charge, fixture, resolved } from './helpers.ts'
import { MemoryStore } from './memory-store.ts'

const ACTOR: WorkspaceActor = { kind: 'agent', id: 'res-1', spaceId: 'space-1' }

function setup(input: Parameters<typeof resolved>[0] = {}) {
  const store = new MemoryStore()
  const warn = vi.fn()
  return { store, warn, service: new LedgerServiceImpl(store, resolved(input), warn) }
}

describe('importText', () => {
  it('imports a statement once and counts a second import as duplicates', async () => {
    const { service, store } = setup()
    const first = await service.importText(fixture('bank.csv'), 'bank-csv', ACTOR)
    expect(first.imported).toBeGreaterThan(0)
    expect(first.duplicates).toBe(0)
    expect(store.entries).toHaveLength(first.imported)
    const second = await service.importText(fixture('bank.csv'), 'bank-csv', ACTOR, 'usd')
    expect(second).toMatchObject({ imported: 0, duplicates: first.imported })
  })

  it('refuses empty, oversized, and badly typed input', async () => {
    const { service } = setup({ maxImportChars: 30 })
    await expect(service.importText('  ', 'auto', ACTOR)).rejects.toMatchObject({ code: 'LEDGER_INVALID_INPUT' })
    await expect(service.importText('x'.repeat(31), 'auto', ACTOR)).rejects.toMatchObject({ code: 'LEDGER_INVALID_INPUT' })
    await expect(service.importText('abc', 'auto', ACTOR, 'DOLLARS')).rejects.toMatchObject({ code: 'LEDGER_INVALID_INPUT' })
    await expect(service.importText('nothing recognisable', 'auto', ACTOR)).rejects.toMatchObject({ code: 'LEDGER_UNSUPPORTED_FORMAT' })
  })

  it('writes nothing when every entry is already held', async () => {
    const { service, store } = setup()
    await service.importText(fixture('receipt.txt'), 'receipt', ACTOR)
    const add = vi.spyOn(store, 'add')
    await service.importText(fixture('receipt.txt'), 'receipt', ACTOR)
    expect(add).not.toHaveBeenCalled()
  })
})

describe('importDocument', () => {
  it('extracts with the port that serves the media type, then imports', async () => {
    const { service, store } = setup()
    const extractText = vi.fn(() => Promise.resolve(fixture('statement.txt')))
    const dispose = service.registerDocumentText({ mediaTypes: ['application/pdf'], extractText })
    const result = await service.importDocument({ mediaType: 'Application/PDF', data: new Uint8Array([1]) }, 'statement-text', ACTOR, new AbortController().signal)
    expect(extractText).toHaveBeenCalledWith({ mediaType: 'application/pdf', data: new Uint8Array([1]) }, expect.any(AbortSignal))
    expect(result.imported).toBe(store.entries.length)
    dispose()
    await expect(service.importDocument({ mediaType: 'application/pdf', data: new Uint8Array() }, 'auto', ACTOR, new AbortController().signal))
      .rejects.toMatchObject({ code: 'LEDGER_NO_DOCUMENT_PARSER' })
  })
})

describe('findings and agenda', () => {
  const streaming = [charge('Streamflix', '2026-09-10', 999), charge('Streamflix', '2026-10-10', 999), charge('Streamflix', '2026-11-10', 1299)]

  it('lists findings, hides acknowledged ones, caps them, and warns about unreadable rows', async () => {
    const { service, store, warn } = setup({ maxAgendaItems: 1 })
    store.entries.push(...streaming, charge('Other', '2026-12-01', 1, { dueDate: '2026-12-06', paid: false, kind: 'invoice' }))
    store.unreadable = 2
    const found = await service.findings(ACTOR, '2026-12-05')
    expect(found).toHaveLength(1)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('2 rows'))
    const [first] = found
    expect(first).toBeDefined()
    if (first === undefined) return
    expect(await service.acknowledge(ACTOR, first.ref, first.key)).toBe(true)
    const later = await service.findings(ACTOR, '2026-12-05')
    expect(later.some(finding => finding.key === first.key && finding.ref === first.ref)).toBe(false)
  })

  it('maps findings to agenda items for a resident that has an actor', async () => {
    const { service, store } = setup()
    store.entries.push(...streaming, charge('Other', '2026-12-01', 1, { dueDate: '2026-12-06', paid: false, kind: 'invoice' }))
    const provider = service.agenda(resident => resident === ResidentId('r1') ? ACTOR : undefined, () => '2026-12-05')
    expect(provider.name).toBe('bills-ledger')
    const items = await provider.collect(ResidentId('r1'), new Date('2026-12-05T08:00:00Z'))
    expect(items.length).toBeGreaterThan(0)
    expect(items.every(item => item.ref?.startsWith('ledger:') === true)).toBe(true)
    expect(items.some(item => item.dueAt === '2026-12-06T00:00:00.000Z')).toBe(true)
    expect(await provider.collect(ResidentId('r2'), new Date())).toEqual([])
  })
})
