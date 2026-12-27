/** The Space-backed ledger store over a workspace double. */

import { describe, expect, it } from 'vitest'
import type { WorkspaceActor } from '@moonweaveai/orsus-experimental-workspace-domain'
import { SpaceLedgerStore } from '../src/ledger/store.ts'
import { charge } from './helpers.ts'
import { FakeWorkspace } from './workspace-fake.ts'

const ACTOR: WorkspaceActor = { kind: 'agent', id: 'res-1', spaceId: 'space-1' }
const TITLE = 'Bills and Subscriptions'

describe('SpaceLedgerStore', () => {
  it('reads an empty ledger without creating the database', async () => {
    const workspace = new FakeWorkspace()
    const store = new SpaceLedgerStore(workspace.port, TITLE)
    expect(await store.list(ACTOR, 100)).toEqual({ entries: [], acknowledged: new Map(), unreadable: 0 })
    expect(workspace.calls).toEqual([])
  })

  it('creates the database with its columns on the first write and round-trips entries', async () => {
    const workspace = new FakeWorkspace()
    const store = new SpaceLedgerStore(workspace.port, TITLE)
    const first = charge('Streamflix', '2026-11-10', 1299, { recurrence: 'monthly', reference: 'R-1', dueDate: '2026-12-01', trialEnds: '2026-12-02' })
    const second = charge('Yen Shop', '2026-11-11', 1500, { currency: 'JPY', paid: false, kind: 'invoice' })
    await store.add(ACTOR, [first, second])
    await store.add(ACTOR, [charge('Later', '2026-12-01', 100)])
    expect(workspace.calls.map(call => call.name)).toEqual(['createDoc', 'saveDbViews', 'importDbCsv', 'importDbCsv'])
    expect(workspace.calls[0]).toMatchObject({ input: { title: TITLE, kind: 'db' }, actor: ACTOR })
    expect(workspace.docs.size).toBe(1)
    const stored = await store.list(ACTOR, 100)
    expect(stored.entries).toEqual([first, second, expect.objectContaining({ merchant: 'Later' })])
    expect(stored.acknowledged.get(first.id)).toEqual([])
    const doc = [...workspace.docs.values()][0]
    expect(doc?.schema).toEqual(expect.arrayContaining([expect.objectContaining({ id: 'merchant' }), expect.objectContaining({ id: 'name' }), expect.objectContaining({ id: 'date', type: 'date', show: true })]))
    expect(doc?.rows[0]).toMatchObject({ id: first.id, title: 'Streamflix', status: 'done', owner: 'res-1', date: '2026-11-10', area: ['charge'], values: { amount: 12.99, paid: true } })
    expect(doc?.rows[1]).toMatchObject({ status: 'todo', values: { amount: 1500, currency: 'JPY' } })
  })

  it('counts rows it cannot read and rows beyond the limit', async () => {
    const workspace = new FakeWorkspace()
    workspace.seed(TITLE, 'db', [{ id: 'hand-made', title: 'Added by hand', date: '2026-12-01' }])
    const store = new SpaceLedgerStore(workspace.port, TITLE)
    await store.add(ACTOR, [charge('A', '2026-12-01', 100), charge('B', '2026-12-02', 200)])
    expect((await store.list(ACTOR, 100)).unreadable).toBe(1)
    const limited = await store.list(ACTOR, 2)
    expect(limited.entries).toHaveLength(1)
    expect(limited.unreadable).toBe(2)
  })

  it('reads a database whose body is not a row table as empty', async () => {
    const workspace = new FakeWorkspace()
    const store = new SpaceLedgerStore(workspace.port, TITLE)
    workspace.seed(TITLE).db = 'broken'
    expect((await store.list(ACTOR, 10)).entries).toEqual([])
    workspace.docs.clear()
    workspace.seed(TITLE).db = { rows: 'none' }
    expect((await store.list(ACTOR, 10)).entries).toEqual([])
    workspace.docs.clear()
    workspace.seed(TITLE).db = { rows: ['text', null, { id: 'x' }] }
    expect((await store.list(ACTOR, 10)).unreadable).toBe(1)
  })

  it('ignores trashed and differently named docs, and uses an existing database', async () => {
    const workspace = new FakeWorkspace()
    workspace.seed(TITLE, 'db').trashed = true
    workspace.seed('Other', 'db')
    workspace.seed(TITLE, 'page')
    const store = new SpaceLedgerStore(workspace.port, TITLE)
    const entry = charge('A', '2026-12-01', 100)
    await store.add(ACTOR, [entry])
    expect(workspace.calls.map(call => call.name)).toEqual(['createDoc', 'saveDbViews', 'importDbCsv'])
    workspace.calls.length = 0
    await store.add(ACTOR, [charge('B', '2026-12-02', 200)])
    expect(workspace.calls.map(call => call.name)).toEqual(['importDbCsv'])
  })

  it('records an acknowledgement once and keeps a bounded list', async () => {
    const workspace = new FakeWorkspace()
    const store = new SpaceLedgerStore(workspace.port, TITLE)
    const entry = charge('A', '2026-12-01', 100)
    expect(await store.acknowledge(ACTOR, entry.id, 'renewal:a')).toBe(false)
    await store.add(ACTOR, [entry])
    expect(await store.acknowledge(ACTOR, entry.id, 'renewal:a')).toBe(true)
    expect(await store.acknowledge(ACTOR, entry.id, 'renewal:a')).toBe(true)
    expect((await store.list(ACTOR, 100)).acknowledged.get(entry.id)).toEqual(['renewal:a'])
    for (let index = 0; index < 30; index += 1) await store.acknowledge(ACTOR, entry.id, `k${String(index)}`)
    const held = (await store.list(ACTOR, 100)).acknowledged.get(entry.id) ?? []
    expect(held).toHaveLength(24)
    expect(held.at(-1)).toBe('k29')
    expect(await store.acknowledge(ACTOR, charge('Missing', '2026-12-01', 1).id, 'x')).toBe(false)
  })

  it('acknowledges a row whose values are unreadable by starting a new list', async () => {
    const workspace = new FakeWorkspace()
    workspace.seed(TITLE, 'db', [{ id: 'hand-made', title: 'x', date: '2026-12-01' }])
    const store = new SpaceLedgerStore(workspace.port, TITLE)
    expect(await store.acknowledge(ACTOR, 'hand-made' as never, 'k')).toBe(true)
  })

  it('fails with a code, not the Space text, when the Space does not apply a write', async () => {
    const workspace = new FakeWorkspace()
    const store = new SpaceLedgerStore(workspace.port, TITLE)
    for (const [action, status] of [['createDoc', 'pending'], ['saveDbViews', 'refused'], ['importDbCsv', 'forbidden']] as const) {
      workspace.docs.clear()
      workspace.refuse.clear()
      workspace.refuse.set(action, status)
      await expect(store.add(ACTOR, [charge('A', '2026-12-01', 100)])).rejects.toMatchObject({ code: 'LEDGER_STORE_FAILED', message: expect.stringContaining(status) as string })
    }
    workspace.refuse.clear()
    workspace.docs.clear()
    workspace.idless = true
    await expect(store.add(ACTOR, [charge('A', '2026-12-01', 100)])).rejects.toMatchObject({ code: 'LEDGER_STORE_FAILED' })
    workspace.idless = false
    workspace.valueless = true
    await expect(store.add(ACTOR, [charge('A', '2026-12-01', 100)])).rejects.toMatchObject({ code: 'LEDGER_STORE_FAILED' })
    workspace.valueless = false
    workspace.docs.clear()
    await store.add(ACTOR, [charge('A', '2026-12-01', 100)])
    workspace.refuse.set('updateDbRow', 'refused')
    await expect(store.acknowledge(ACTOR, charge('A', '2026-12-01', 100).id, 'k')).rejects.toMatchObject({ code: 'LEDGER_STORE_FAILED' })
  })

  it('names a missing knowledge plugin and passes other failures through', async () => {
    const workspace = new FakeWorkspace()
    const store = new SpaceLedgerStore(workspace.port, TITLE)
    workspace.unmounted = true
    await expect(store.list(ACTOR, 10)).rejects.toMatchObject({ code: 'LEDGER_STORE_FAILED', message: expect.stringContaining('not mounted') as string })
    workspace.unmounted = false
    workspace.broken = true
    await expect(store.list(ACTOR, 10)).rejects.toThrow('storage failed')
  })
})
