/** Typed and imported text reaching the right cells, and column commands that keep every row's value. */
// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { DocsController } from '../src/client/controller.ts'
import { cellPatchFromText, parseCsvBundle, type CellLookups } from '../src/client/database-csv.ts'
import { evaluateDbFormula } from '../src/client/database-helpers.tsx'
import { DatabaseSurface, matchesDbFilter } from '../src/client/DatabaseSurface.tsx'
import { en } from '../src/client/locales.ts'
import type { DbPropertyEntity, DbRowEntity, DbViewEntity, Person } from '../src/client/types.ts'
import { doc, fakeStore } from './store.support.client.ts'

const t = makeTranslate(en)
const people: Person[] = [{ id: 'ana', name: 'Ana', kind: 'human', self: true }]
const lookups: CellLookups = { people, statusLabels: { done: '已完成' } }

afterEach(() => { cleanup(); localStorage.clear() })

const col = (id: string, name: string, type: DbPropertyEntity['type']): DbPropertyEntity => ({ id, name, type, show: true })
const nameCol = col('name', 'Name', 'text')
const row: DbRowEntity = { id: 'r1', title: 'Alpha', status: 'progress', owner: 'ana', date: '2026-12-01', area: [], risk: 'low' }

function mount(schema: readonly DbPropertyEntity[], views: readonly DbViewEntity[]) {
  const dbDoc = doc(`repair-${schema.length}-${views[0]!.kind}`, { kind: 'db', title: 'Tracker', db: { views, schema, rows: [row] } })
  const fake = fakeStore([dbDoc])
  const commands = new DocsController(fake.store as never, { getSnapshot: () => people, subscribe: () => () => undefined })
  render(<DatabaseSurface t={t} lang="en" now={Date.UTC(2026, 11, 2)} commands={commands} doc={dbDoc} docs={[dbDoc]} people={people} onOpenDoc={vi.fn()} />)
  return fake
}

describe('typed cell text', () => {
  it('writes built-in columns to the row itself, turning names into ids', () => {
    expect(cellPatchFromText(col('owner', 'Owner', 'person'), 'ana', lookups, row)).toEqual({ owner: 'ana' })
    expect(cellPatchFromText(col('status', 'Status', 'select'), '已完成', lookups, row)).toEqual({ status: 'done' })
    expect(cellPatchFromText(col('date', 'Target', 'date'), '2026/3/5', lookups, row)).toEqual({ date: '2026-03-05' })
    expect(cellPatchFromText(col('p-who', 'Who', 'person'), 'Ana', lookups, row)).toEqual({ values: { 'p-who': 'ana' } })
  })

  it('leaves a cell alone when its column cannot hold the text', () => {
    expect(cellPatchFromText(col('p-day', 'Day', 'date'), 'soon', lookups)).toBeNull()
    expect(cellPatchFromText(col('p-num', 'Points', 'number'), 'many', lookups)).toBeNull()
    expect(cellPatchFromText(col('owner', 'Owner', 'person'), 'Nobody', lookups)).toBeNull()
    expect(cellPatchFromText(col('p-made', 'Made', 'created_time'), '2026-01-01', lookups)).toBeNull()
  })
})

describe('imported CSV', () => {
  it('keeps a status text the fixed statuses cannot hold in a column of its own', () => {
    const { rows, addedColumns } = parseCsvBundle('Name,Status\nA,Shipping\n', [nameCol], 'Untitled', true, lookups)
    expect(addedColumns).toMatchObject([{ name: 'Status', type: 'text' }])
    expect(rows[0]).toMatchObject({ values: { [addedColumns[0]!.id]: 'Shipping' } })
  })

  it('does not store exported text over computed columns, and reads member names back as ids', () => {
    const schema = [nameCol, col('p-made', 'Made', 'created_time'), col('p-who', 'Who', 'person')]
    const { rows } = parseCsvBundle('Name,Made,Who\nA,2026-01-01 10:00,Ana\n', schema, 'Untitled', true, lookups)
    expect((rows[0] as { values: unknown }).values).toEqual({ 'p-who': 'ana' })
  })

  it('does not give a new column the id under which rows still hold a removed one', () => {
    const { addedColumns } = parseCsvBundle('Name,Extra\nA,x\n', [nameCol], 'Untitled', true, lookups, ['p-2'])
    expect(addedColumns[0]!.id).toBe('p-3')
  })
})

describe('column commands and rules', () => {
  it('keeps a formula of plain words as text', () => {
    expect(evaluateDbFormula('TBD', row, [nameCol])).toBe('TBD')
  })

  it('reads an untouched box as unchecked', () => {
    const schema = [nameCol, col('p-box', 'Done', 'checkbox')]
    expect(matchesDbFilter(row, { property: 'p-box', op: 'eq', value: 'false' }, people, schema)).toBe(true)
  })

  it('offers no option editing for the fixed status column', async () => {
    mount([nameCol, col('status', 'Status', 'select')], [{ id: 'v-table', name: 'Table', kind: 'table' }])
    fireEvent.click(screen.getByRole('button', { name: 'Status' }))
    expect(await screen.findByRole('menuitem', { name: en['db.propRename'] })).toBeTruthy()
    expect(screen.queryByRole('menuitem', { name: en['db.opt.manage'] })).toBeNull()
  })

  it('adds a status column to an empty board and groups by it in one save', async () => {
    const fake = mount([nameCol], [{ id: 'v-board', name: 'Board', kind: 'board' }])
    fireEvent.click(within(document.body).getByRole('button', { name: en['db.group.addStatusCol'] }))
    await waitFor(() => { expect(fake.store.act).toHaveBeenCalledTimes(1) })
    const saved = fake.store.act.mock.calls[0]![1] as { schema: { id: string; type: string }[]; views: { groupBy?: string }[] }
    expect(saved.schema).toHaveLength(2)
    expect(saved.views[0]!.groupBy).toBe(saved.schema[1]!.id)
  })
})
