/** Specs covering Databases points 1, 3, 4, 5, and 6 across English and Chinese locales. */
// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { DocsController } from '../src/client/controller.ts'
import {
  MAX_DB_FILE_ASSET_BYTES, convertCellForTypeChange, evaluateDbFormula, evaluateDbRollup, planCellTypeConversion,
} from '../src/client/database-helpers.tsx'
import { DatabaseSurface } from '../src/client/DatabaseSurface.tsx'
import { en, zh } from '../src/client/locales.ts'
import type { DbPropertyEntity, DbRowEntity, DbViewEntity, DocEntity, Person } from '../src/client/types.ts'
import { doc, fakeStore } from './store.support.client.ts'

const tEn = makeTranslate(en)
const tZh = makeTranslate(zh)
const people: readonly Person[] = [{ id: 'ana', name: 'Ana', kind: 'human', self: true }]
const peopleSource = { getSnapshot: () => people, subscribe: () => () => undefined }
const NOW = Date.UTC(2026, 11, 15)

afterEach(() => {
  cleanup()
  localStorage.clear()
})

describe('Duplicating a database preserves column format, optionColors, views, and row templates', () => {
  it('forwards column format, optionColors, views config, and row templates to saveDbViews', async () => {
    const views: readonly DbViewEntity[] = [
      {
        id: 'v-table',
        name: 'Custom Table',
        kind: 'table',
        filters: [{ property: 'p-price', op: 'gt', value: 10 }],
        filterLogic: 'or',
        filterGroups: [{ logic: 'and', filters: [{ property: 'p-cat', op: 'eq', value: 'Core' }] }],
        sorts: [{ property: 'p-price', dir: 'desc' }],
        groupBy: 'p-cat',
        hiddenProperties: ['p-total'],
        colWidths: { name: 260, 'p-price': 140 },
        colCalcs: { 'p-price': 'sum' },
      },
      {
        id: 'v-chart',
        name: 'Revenue Chart',
        kind: 'chart_bar',
        chartConfig: { type: 'bar', xProperty: 'p-cat', yProperty: 'p-price', aggregation: 'sum', showLegend: true },
      },
    ]
    const schema: readonly DbPropertyEntity[] = [
      { id: 'name', name: 'Name', type: 'text', show: true, locked: true },
      { id: 'p-price', name: 'Price', type: 'number', show: true, format: 'dollar' },
      { id: 'p-cat', name: 'Category', type: 'select', show: true, options: ['Core', 'UI'], optionColors: { Core: 'emerald', UI: 'violet' } },
      { id: 'p-total', name: 'With Tax', type: 'formula', show: true, format: '{Price} * 1.1' },
    ]
    const sourceDb = doc('db-src', {
      kind: 'db',
      title: 'Pricing',
      body: 'Database description',
      db: {
        views,
        schema,
        rows: [
          {
            id: 'r1',
            title: 'Starter',
            status: 'todo',
            owner: 'ana',
            date: '2026-12-01',
            area: [],
            risk: 'low',
            values: { 'p-price': 100, 'p-cat': 'Core' },
          },
        ],
        templates: [
          {
            id: 'tpl-1',
            name: 'Standard Item',
            title: 'New Item',
            icon: '📦',
            body: '## Checklist\n- [ ] Verify price',
            values: { 'p-price': 50, 'p-cat': 'UI' },
          },
        ],
      },
    })

    const fake = fakeStore([sourceDb])
    fake.store.act.mockImplementation(async (action?: string) => {
      if (action === 'createDoc') return { ok: true, value: { id: 'db-copy' }, id: 'a-create', patches: [] }
      return { ok: true, value: null, id: 'a-op', patches: [] }
    })
    const ctrl = new DocsController(fake.store as never, peopleSource)
    const outcome = await ctrl.duplicate(sourceDb, 'Pricing Copy')
    expect(outcome.ok).toBe(true)

    const saveCall = fake.store.act.mock.calls.find(c => c[0] === 'saveDbViews')
    expect(saveCall).toBeTruthy()
    const payload = saveCall![1] as {
      docId: string
      views: unknown[]
      schema: DbPropertyEntity[]
      templates: unknown[]
    }
    expect(payload.docId).toBe('db-copy')
    expect(payload.schema).toEqual([
      { id: 'name', name: 'Name', type: 'text', show: true, locked: true },
      { id: 'p-price', name: 'Price', type: 'number', show: true, format: 'dollar' },
      { id: 'p-cat', name: 'Category', type: 'select', show: true, options: ['Core', 'UI'], optionColors: { Core: 'emerald', UI: 'violet' } },
      { id: 'p-total', name: 'With Tax', type: 'formula', show: true, format: '{Price} * 1.1' },
    ])
    expect(payload.views).toHaveLength(2)
    expect(payload.views[0]).toMatchObject({
      id: 'v-table',
      filterLogic: 'or',
      colWidths: { name: 260, 'p-price': 140 },
      colCalcs: { 'p-price': 'sum' },
    })
    expect(payload.views[1]).toMatchObject({
      id: 'v-chart',
      chartConfig: { type: 'bar', xProperty: 'p-cat', yProperty: 'p-price', aggregation: 'sum', showLegend: true },
    })
    expect(payload.templates).toEqual([
      {
        id: 'tpl-1',
        name: 'Standard Item',
        title: 'New Item',
        icon: '📦',
        body: '## Checklist\n- [ ] Verify price',
        values: { 'p-price': 50, 'p-cat': 'UI' },
      },
    ])
    ctrl.dispose()
  })
})

describe('Column type conversion, confirmation before data loss, and single-step save', () => {
  it('keeps compatible values across number/text, select/text, one/several choices, and date/text', () => {
    expect(convertCellForTypeChange(42, 'text', { fromType: 'number' })).toBe('42')
    expect(convertCellForTypeChange('1,250.5', 'number', { fromType: 'text' })).toBe(1250.5)
    expect(convertCellForTypeChange('Urgent', 'text', { fromType: 'select' })).toBe('Urgent')
    expect(convertCellForTypeChange('Urgent', 'select', { fromType: 'text' })).toBe('Urgent')
    expect(convertCellForTypeChange('Phase 1, Part A', 'multi_select', { fromType: 'select' })).toEqual(['Phase 1, Part A'])
    expect(planCellTypeConversion(['Core'], 'select', { fromType: 'multi_select' })).toEqual({ value: 'Core', losesData: false })
    expect(planCellTypeConversion(['Core', 'UI'], 'select', { fromType: 'multi_select' })).toEqual({ value: 'Core', losesData: true })
    expect(convertCellForTypeChange('2026-12-05', 'text', { fromType: 'date' })).toBe('2026-12-05')
    expect(convertCellForTypeChange('2026/3/5', 'date', { fromType: 'text' })).toBe('2026-03-05')
    expect(planCellTypeConversion('not-a-date', 'date', { fromType: 'text' })).toEqual({ value: null, losesData: true })
    expect(planCellTypeConversion('2026-02-30', 'date', { fromType: 'text' })).toEqual({ value: null, losesData: true })
  })

  it('asks before incompatible values are lost and commits schema + rowPatches in one single undoable action', async () => {
    const dbDoc = doc('db-conv', {
      kind: 'db',
      title: 'Conversions',
      db: {
        views: [{ id: 'v-table', name: 'Table', kind: 'table' }],
        schema: [
          { id: 'name', name: 'Name', type: 'text', show: true, locked: true },
          { id: 'p-val', name: 'Score', type: 'text', show: true },
        ],
        rows: [
          { id: 'r1', title: 'Valid', status: 'todo', owner: 'ana', date: '2026-12-01', area: [], risk: 'low', values: { 'p-val': '128' } },
          { id: 'r2', title: 'Invalid', status: 'todo', owner: 'ana', date: '2026-12-01', area: [], risk: 'low', values: { 'p-val': 'pending' } },
        ],
      },
    })
    const undoFn = vi.fn(async () => ({ ok: true as const, value: null, id: 'u1', patches: [] as never[] }))
    const fake = fakeStore([dbDoc])
    fake.store.act.mockImplementation(async () => ({
      ok: true,
      value: null,
      id: 'act-1',
      patches: [],
      undo: { id: 'u1', label: { key: 'undo' }, undo: undoFn },
    }))
    const ctrl = new DocsController(fake.store as never, peopleSource)
    render(
      <DatabaseSurface
        t={tEn}
        lang="en"
        now={NOW}
        commands={ctrl}
        doc={dbDoc}
        docs={[dbDoc]}
        people={people}
        onOpenDoc={vi.fn()}
      />,
    )

    // Open column menu -> Change type -> Number
    fireEvent.click(screen.getByRole('button', { name: 'Score' }))
    const changeTypeItem = await screen.findByText(en['db.propChangeType'])
    fireEvent.mouseEnter(changeTypeItem.closest('[role="menuitem"]')!)
    fireEvent.click(changeTypeItem.closest('[role="menuitem"]')!)
    const numberItem = await screen.findByRole('menuitemradio', { name: en['db.propType.number'] })
    fireEvent.click(numberItem)

    // Confirmation question appears BEFORE any save is sent
    const dlg = await screen.findByRole('dialog')
    expect(within(dlg).getByText(tEn('db.typeChange.confirmTitle', { name: 'Score' }))).toBeTruthy()
    expect(within(dlg).getByText(tEn('db.typeChange.confirmBody', { count: 1, type: en['db.propType.number'] }))).toBeTruthy()
    expect(fake.store.act).not.toHaveBeenCalled()

    // Confirm -> ONE atomic saveDbViews call with rowPatches (no separate updateDbRow calls!)
    fireEvent.click(within(dlg).getByRole('button', { name: en['db.typeChange.confirmAction'] }))
    await waitFor(() => { expect(fake.store.act).toHaveBeenCalledTimes(1) })
    expect(fake.store.act.mock.calls[0]![0]).toBe('saveDbViews')
    expect(fake.store.act.mock.calls[0]![1]).toMatchObject({
      docId: 'db-conv',
      schema: [
        { id: 'name', type: 'text' },
        { id: 'p-val', type: 'number' },
      ],
      rowPatches: [
        { rowId: 'r1', values: { 'p-val': 128 } },
        { rowId: 'r2', values: { 'p-val': null } },
      ],
    })

    // Clicking Undo executes the single undo step
    fireEvent.click(screen.getByRole('button', { name: en.undo }))
    await waitFor(() => { expect(undoFn).toHaveBeenCalledTimes(1) })
    ctrl.dispose()
  })
})

describe('Formulas reading formula/rollup with cycle detection, rollup column picker, and Deleted page', () => {
  const ordersDb = doc('db-orders', {
    kind: 'db',
    title: 'Orders',
    db: {
      views: [{ id: 'v1', name: 'Table', kind: 'table' }],
      schema: [
        { id: 'name', name: 'Order', type: 'text', show: true, locked: true },
        { id: 'p-amount', name: 'Amount', type: 'number', show: true },
        { id: 'p-stage', name: 'Stage', type: 'select', show: true },
      ],
      rows: [
        { id: 'ord-1', rowPageId: 'ord-page-1', title: 'Order 1', status: 'done', owner: 'ana', date: '2026-12-01', area: [], risk: 'low', values: { 'p-amount': 40, 'p-stage': 'Paid' } },
        { id: 'ord-2', title: 'Order 2', status: 'todo', owner: 'ana', date: '2026-12-02', area: [], risk: 'low', values: { 'p-amount': 60, 'p-stage': 'Paid' } },
      ],
    },
  })
  const orderPage1 = doc('ord-page-1', { kind: 'page', parent: 'db-orders', title: 'Order 1' })
  const trashedPage = doc('page-trashed', { kind: 'page', title: 'Old Spec', trashed: true })

  it('evaluates formulas referencing other formula and rollup columns and shows clear message on cycles', () => {
    const schema: readonly DbPropertyEntity[] = [
      { id: 'name', name: 'Name', type: 'text', show: true },
      { id: 'p-rel', name: 'Orders', type: 'relation', show: true, format: 'db-orders' },
      { id: 'p-roll', name: 'Order Sum', type: 'rollup', show: true, format: JSON.stringify({ relationCol: 'p-rel', targetProp: 'p-amount', agg: 'sum', targetDb: 'db-orders' }) },
      { id: 'p-tax', name: 'Tax', type: 'formula', show: true, format: '{Order Sum} * 0.1' },
      { id: 'p-grand', name: 'Grand Total', type: 'formula', show: true, format: '{Order Sum} + {Tax}' },
      { id: 'p-cyc-a', name: 'CycleA', type: 'formula', show: true, format: '{CycleB} + 1' },
      { id: 'p-cyc-b', name: 'CycleB', type: 'formula', show: true, format: '{CycleA} + 1' },
      { id: 'p-self', name: 'SelfCycle', type: 'formula', show: true, format: '{SelfCycle}' },
    ]
    const row: DbRowEntity = {
      id: 'c1',
      title: 'Acme',
      status: 'todo',
      owner: 'ana',
      date: '2026-12-01',
      area: [],
      risk: 'low',
      values: { 'p-rel': ['ord-page-1', 'ord-2'] },
    }
    const docs: readonly DocEntity[] = [ordersDb, orderPage1, trashedPage]

    expect(evaluateDbRollup(schema[2]!, row, schema, docs, people)).toBe('100')
    expect(evaluateDbFormula('{Order Sum} + {Tax}', row, schema, people, { docs, selfColId: 'p-grand', cycleText: en['db.formula.cycle'] })).toBe('110')
    expect(evaluateDbFormula('{CycleB} + 1', row, schema, people, { docs, selfColId: 'p-cyc-a', cycleText: en['db.formula.cycle'] })).toBe('Circular reference')
    expect(evaluateDbFormula('{SelfCycle}', row, schema, people, { docs, selfColId: 'p-self', cycleText: zh['db.formula.cycle'] })).toBe('循环引用')
  })

  it('picks rollup target from related database columns and renders Deleted page in English and Chinese, never an id', async () => {
    const schema: readonly DbPropertyEntity[] = [
      { id: 'name', name: 'Customer', type: 'text', show: true, locked: true },
      { id: 'p-rel', name: 'Linked Doc', type: 'relation', show: true },
      { id: 'p-orders', name: 'Orders', type: 'relation', show: true, format: 'db-orders' },
      { id: 'p-roll', name: 'Rollup', type: 'rollup', show: true, format: JSON.stringify({ relationCol: 'p-orders', targetProp: 'p-amount', agg: 'sum', targetDb: 'db-orders' }) },
    ]
    const rows: readonly DbRowEntity[] = [
      { id: 'r-del-1', title: 'Trashed Link', status: 'todo', owner: 'ana', date: '2026-12-01', area: [], risk: 'low', values: { 'p-rel': 'page-trashed', 'p-orders': ['ord-page-1'] } },
      { id: 'r-del-2', title: 'Purged Link', status: 'todo', owner: 'ana', date: '2026-12-01', area: [], risk: 'low', values: { 'p-rel': 'raw-secret-id-999' } },
    ]
    const customersDb = doc('db-cust', {
      kind: 'db',
      title: 'Customers',
      db: { views: [{ id: 'v-table', name: 'Table', kind: 'table' }, { id: 'v-list', name: 'List', kind: 'list' }], schema, rows },
    })
    const allDocs = [customersDb, ordersDb, orderPage1, trashedPage]
    const fake = fakeStore(allDocs)
    const ctrl = new DocsController(fake.store as never, peopleSource)

    const { rerender } = render(
      <DatabaseSurface t={tEn} lang="en" now={NOW} commands={ctrl} doc={customersDb} docs={allDocs} people={people} onOpenDoc={vi.fn()} />,
    )

    // Both trashed and missing relation targets render "Deleted page", never raw ids
    expect(screen.getAllByText('Deleted page').length).toBeGreaterThanOrEqual(2)
    expect(screen.queryByText('raw-secret-id-999')).toBeNull()
    expect(screen.queryByText('page-trashed')).toBeNull()

    // Open Rollup config dialog -> Target property is a SelectMenu button listing related database columns
    // (Order, Amount, Stage), not a text input
    fireEvent.click(screen.getAllByRole('button', { name: 'Rollup' })[1]!)
    const dlg = await screen.findByRole('dialog')
    expect(within(dlg).queryByRole('textbox', { name: en['db.rollup.target'] })).toBeNull()
    const targetPicker = within(dlg).getByRole('button', { name: en['db.rollup.target'] })
    expect(targetPicker.textContent).toContain('Amount')
    fireEvent.click(targetPicker)
    expect(await screen.findByRole('option', { name: 'Stage' })).toBeTruthy()
    fireEvent.click(within(dlg).getByRole('button', { name: en.cancel }))

    // Re-render in Chinese -> shows "已删除页面", never raw ids
    rerender(
      <DatabaseSurface t={tZh} lang="zh" now={NOW} commands={ctrl} doc={customersDb} docs={allDocs} people={people} onOpenDoc={vi.fn()} />,
    )
    expect(screen.getAllByText('已删除页面').length).toBeGreaterThanOrEqual(2)
    expect(screen.queryByText('raw-secret-id-999')).toBeNull()
    ctrl.dispose()
  })
})

describe('Calendar and Timeline without a date column explain and offer to add one', () => {
  it('never places rows on their creation date silently and offers to add a date column in Calendar and Timeline', async () => {
    const datelessDb = doc('db-nodate', {
      kind: 'db',
      title: 'Backlog',
      db: {
        views: [
          { id: 'v-cal', name: 'Calendar', kind: 'calendar' },
          { id: 'v-tl', name: 'Timeline', kind: 'timeline' },
        ],
        schema: [{ id: 'name', name: 'Name', type: 'text', show: true, locked: true }],
        rows: [
          { id: 'r1', title: 'Created Today Row', status: 'todo', owner: 'ana', date: '2026-12-15', area: [], risk: 'low' },
        ],
      },
    })
    const fake = fakeStore([datelessDb])
    const ctrl = new DocsController(fake.store as never, peopleSource)
    render(
      <DatabaseSurface t={tEn} lang="en" now={NOW} commands={ctrl} doc={datelessDb} docs={[datelessDb]} people={people} onOpenDoc={vi.fn()} />,
    )

    // Calendar explains it needs a date column, offers Add date column, and does NOT render "Created Today Row" on 2026-12-15
    expect(screen.getByText(en['db.dateView.needDateTitle'])).toBeTruthy()
    expect(screen.queryByText('Created Today Row')).toBeNull()

    // Timeline also explains it needs a date column, offers Add date column, and places no timeline bar
    fireEvent.click(screen.getByRole('tab', { name: 'Timeline' }))
    expect(screen.getByText(en['db.dateView.needDateTitle'])).toBeTruthy()
    expect(screen.queryByText('Created Today Row')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: en['db.dateView.addDateCol'] }))
    await waitFor(() => {
      expect(fake.store.act).toHaveBeenCalledWith(
        'saveDbViews',
        expect.objectContaining({
          schema: expect.arrayContaining([expect.objectContaining({ type: 'date' })]) as object,
        }),
        expect.anything(),
      )
    })
    ctrl.dispose()
  })
})

describe('Files column real asset upload, open, remove, multi-file, size limit, and legacy names', () => {
  it('displays legacy typed names, uploads multiple files via uploadDocAsset, opens preview, removes items, and rejects >15 MB files', async () => {
    const filesDb = doc('db-files', {
      kind: 'db',
      title: 'Deliverables',
      db: {
        views: [{ id: 'v-table', name: 'Table', kind: 'table' }],
        schema: [
          { id: 'name', name: 'Name', type: 'text', show: true, locked: true },
          { id: 'p-files', name: 'Files', type: 'files', show: true },
        ],
        rows: [
          { id: 'r1', title: 'Release', status: 'todo', owner: 'ana', date: '2026-12-01', area: [], risk: 'low', values: { 'p-files': ['legacy-notes.txt'] } },
        ],
      },
    })
    const fake = fakeStore([filesDb])
    let assetSeq = 0
    fake.store.act.mockImplementation(async (action?: string, args?: unknown) => {
      if (action === 'uploadDocAsset') {
        assetSeq += 1
        const rec = args as { name: string; mediaType: string }
        return {
          ok: true,
          id: `up-${assetSeq}`,
          patches: [],
          value: {
            id: `asset-${assetSeq}`,
            uri: `orsus://doc_asset/asset-${assetSeq}`,
            name: rec.name,
            mediaType: rec.mediaType,
            size: 12,
          },
        }
      }
      if (action === 'getDocAsset') {
        return {
          ok: true,
          id: 'get-1',
          patches: [],
          value: {
            id: 'asset-1',
            uri: 'orsus://doc_asset/asset-1',
            name: 'alpha.txt',
            mediaType: 'text/plain',
            size: 5,
            dataBase64: btoa('hello'),
          },
        }
      }
      return { ok: true, value: null, id: 'act', patches: [] }
    })

    const ctrl = new DocsController(fake.store as never, peopleSource)
    const { rerender } = render(
      <DatabaseSurface t={tEn} lang="en" now={NOW} commands={ctrl} doc={filesDb} docs={[filesDb]} people={people} onOpenDoc={vi.fn()} />,
    )

    // Legacy typed filename stays readable
    const trigger = screen.getByRole('button', { name: /Files · legacy-notes\.txt/u })
    expect(trigger).toBeTruthy()
    fireEvent.click(trigger)

    // Oversized file (> 15 MB) shows clear size-limit message
    const fileInput = document.querySelector<HTMLInputElement>('input[type="file"][multiple]')!
    const hugeFile = new File(['x'], 'huge.bin', { type: 'application/octet-stream' })
    Object.defineProperty(hugeFile, 'size', { value: MAX_DB_FILE_ASSET_BYTES + 1024 })
    fireEvent.change(fileInput, { target: { files: [hugeFile] } })
    expect((await screen.findByRole('alert')).textContent).toBe(en['block.media.uploadFailed'])

    // Upload two valid files together
    const f1 = new File(['hello'], 'alpha.txt', { type: 'text/plain' })
    const f2 = new File(['world'], 'beta.md', { type: 'text/markdown' })
    fireEvent.change(fileInput, { target: { files: [f1, f2] } })
    await waitFor(() => {
      const updateCalls = fake.store.act.mock.calls.filter(c => c[0] === 'updateDbRow')
      expect(updateCalls).toHaveLength(1)
    })
    const patchArg = fake.store.act.mock.calls.find(c => c[0] === 'updateDbRow')![1] as {
      patch: { values: { 'p-files': string[] } }
    }
    const savedEntries = patchArg.patch.values['p-files']
    expect(savedEntries).toHaveLength(3)
    expect(savedEntries[0]).toBe('legacy-notes.txt')
    expect(JSON.parse(savedEntries[1]!)).toMatchObject({ uri: 'orsus://doc_asset/asset-1', name: 'alpha.txt' })
    expect(JSON.parse(savedEntries[2]!)).toMatchObject({ uri: 'orsus://doc_asset/asset-2', name: 'beta.md' })

    // Re-render with updated entries -> open uploaded file and remove legacy entry
    const updatedDb = doc('db-files', {
      ...filesDb,
      rev: 2,
      db: {
        ...filesDb.db!,
        rows: [{ ...filesDb.db!.rows[0]!, values: { 'p-files': savedEntries } }],
      },
    })
    rerender(
      <DatabaseSurface t={tEn} lang="en" now={NOW} commands={ctrl} doc={updatedDb} docs={[updatedDb]} people={people} onOpenDoc={vi.fn()} />,
    )

    fireEvent.click(screen.getByRole('button', { name: tEn('db.files.open', { name: 'alpha.txt' }) }))
    const previewDlg = await screen.findByRole('dialog', { name: 'alpha.txt' })
    expect(within(previewDlg).getByText(en['db.files.download'])).toBeTruthy()
    fireEvent.click(within(previewDlg).getAllByRole('button', { name: en.close })[0]!)

    fireEvent.click(screen.getByRole('button', { name: tEn('db.files.removeName', { name: 'legacy-notes.txt' }) }))
    await waitFor(() => {
      const updateCalls = fake.store.act.mock.calls.filter(c => c[0] === 'updateDbRow')
      expect(updateCalls).toHaveLength(2)
    })
    const afterRemove = (fake.store.act.mock.calls.filter(c => c[0] === 'updateDbRow')[1]![1] as {
      patch: { values: { 'p-files': string[] } }
    }).patch.values['p-files']
    expect(afterRemove).toHaveLength(2)
    ctrl.dispose()
  })
})
