/** The database surface as a person uses it: cell editors, column menu, bulk actions, views, filters, sorts and row previews. */
// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DocsController } from '../src/client/controller.ts'
import { DatabaseSurface, matchesDbFilter, type DatabaseSurfaceProps } from '../src/client/DatabaseSurface.tsx'
import { en } from '../src/client/locales.ts'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import type { DbPropertyEntity, DbRowEntity, DbViewEntity, DocEntity, Person } from '../src/client/types.ts'
import { doc, fakeStore } from './store.support.client.ts'

const t = makeTranslate(en)
const people: Person[] = [
  { id: 'ana', name: 'Ana', kind: 'human', self: true, avatar: 'bot:a', online: true },
  { id: 'scout', name: 'Scout', kind: 'agent', self: false },
]
const NOW = Date.UTC(2026, 11, 2, 12, 0, 0)

afterEach(() => { cleanup(); localStorage.clear(); vi.restoreAllMocks() })

const col = (id: string, name: string, type: DbPropertyEntity['type'], extra: Partial<DbPropertyEntity> = {}): DbPropertyEntity =>
  ({ id, name, type, show: true, ...extra })

const nameCol = col('name', 'Name', 'text', { locked: true })
// A database names its own columns: status, owner and risk controls exist only with these.
const statusCol = col('status', 'Status', 'select')
const ownerCol = col('owner', 'Owner', 'person')
const riskCol = col('risk', 'Risk', 'select')

const row = (id: string, over: Partial<DbRowEntity> = {}): DbRowEntity =>
  ({ id, title: id, status: 'todo', owner: '', date: '', area: [], risk: 'low', ...over })

interface MountOptions {
  readonly schema?: readonly DbPropertyEntity[]
  readonly rows?: readonly DbRowEntity[]
  readonly views?: readonly DbViewEntity[]
  readonly props?: Partial<DatabaseSurfaceProps>
  readonly extraDocs?: readonly DocEntity[]
}

const tableView: DbViewEntity = { id: 'v-table', name: 'Table', kind: 'table' }

let mounted = 0

function mount({ schema = [nameCol], rows = [row('Alpha'), row('Beta')], views = [tableView], props = {}, extraDocs = [] }: MountOptions = {}) {
  // The open mode is remembered per database, so every mount uses its own.
  mounted += 1
  const dbId = `db-${mounted}`
  const dbDoc = doc(dbId, { kind: 'db', title: 'My Tracker', db: { views, schema, rows } })
  const fake = fakeStore([dbDoc, ...extraDocs])
  const commands = new DocsController(fake.store as never, { getSnapshot: () => people, subscribe: () => () => undefined })
  const report = vi.fn()
  const onOpenDoc = vi.fn()
  const element = (next: DocEntity, over: Partial<DatabaseSurfaceProps> = {}) => (
    <DatabaseSurface t={t} lang="en" now={NOW} commands={commands} doc={next} docs={[next, ...extraDocs]} people={people} report={report}
      onOpenDoc={onOpenDoc} {...props} {...over} />
  )
  const view = render(element(dbDoc))
  return { fake, view, dbDoc, dbId, element, commands, report, onOpenDoc }
}

/** Inputs of every call of one action, in order. */
const calls = (fake: ReturnType<typeof fakeStore>, action: string): unknown[] =>
  fake.store.act.mock.calls.filter(call => call[0] === action).map(call => call[1])
const lastCall = (fake: ReturnType<typeof fakeStore>, action: string): unknown => calls(fake, action).at(-1)
const patched = (fake: ReturnType<typeof fakeStore>): unknown => (lastCall(fake, 'updateDbRow') as { patch: unknown } | undefined)?.patch
const savedView = (fake: ReturnType<typeof fakeStore>): unknown => (lastCall(fake, 'saveDbViews') as { views: unknown[] } | undefined)?.views[0]

const menuItem = async (name: string | RegExp): Promise<HTMLElement> => {
  const found = await waitFor(() => {
    const hits = [
      ...screen.queryAllByRole('menuitem', { name }),
      ...screen.queryAllByRole('menuitemradio', { name }),
      ...screen.queryAllByRole('menuitemcheckbox', { name }),
    ]
    expect(hits.length).toBeGreaterThan(0)
    return hits
  })
  return found.at(-1)!
}
const openMenu = async (button: string, item: string | RegExp): Promise<void> => {
  fireEvent.click(screen.getByRole('button', { name: button }))
  fireEvent.click(await menuItem(item))
}
const commitText = (label: string, text: string): void => {
  const editor = screen.getByRole('textbox', { name: label })
  fireEvent.focus(editor)
  editor.textContent = text
  fireEvent.input(editor)
  fireEvent.blur(editor)
}
const bodyRows = (): HTMLElement[] => screen.getAllByRole('row').slice(1)

const allTypes: readonly DbPropertyEntity[] = [
  nameCol,
  col('status', 'Status', 'select'),
  col('owner', 'Owner', 'person'),
  col('date', 'Target', 'date'),
  col('area', 'Area', 'multi'),
  col('risk', 'Risk', 'select'),
  col('p-text', 'Memo', 'text'),
  col('p-num', 'Points', 'number'),
  col('p-url', 'Link', 'url'),
  col('p-rel', 'Parent', 'relation'),
  col('p-check', 'Verified', 'checkbox'),
  col('p-date', 'Review on', 'date'),
  col('p-person', 'Reviewer', 'person'),
  col('p-files', 'Files', 'files'),
  col('p-roll', 'Linked', 'rollup'),
  col('p-formula', 'Summary', 'formula', { options: ['{title}/{status}/{risk}/{date}/{owner}'] }),
  col('p-created', 'Created', 'created_time'),
  col('p-edited', 'Edited', 'last_edited_time'),
  col('p-pick', 'Stage', 'select', { options: ['alpha', ' '] }),
  col('p-state', 'State', 'status'),
  col('p-tags', 'Tags', 'multi_select'),
]

const filled = row('Alpha', {
  status: 'progress', owner: 'scout', date: '2026-12-05', area: ['web'], risk: 'high',
  values: {
    'p-text': 'hello', 'p-num': 7, 'p-url': 'example.com/page', 'p-rel': 'spec', 'p-check': true, 'p-date': '2026-12-09',
    'p-person': 'ana', 'p-files': ['a.pdf', 'b.pdf'], 'p-roll': 4, 'p-created': 'day one', 'p-pick': 'alpha', 'p-state': 'open',
    'p-tags': ['x', 'y'],
  },
})
const sparse = row('Beta', {
  values: { 'p-url': 'not a link', 'p-rel': 'missing-page', 'p-files': 'solo.txt', 'p-formula': '  ', 'p-tags': ['x'] },
})
const spec = doc('spec', { title: 'Spec page' })

describe('database filter comparisons', () => {
  const sized = row('a', { values: { 'p-n': 10, 'p-t': 'mango' } })
  const holds = (property: string, op: 'gt' | 'gte' | 'lt' | 'lte', value: string | number): boolean =>
    matchesDbFilter(sized, { property, op, value })

  it('compares numbers as numbers, whether the rule holds a number or typed text', () => {
    for (const value of [9, '9', '９']) expect(holds('p-n', 'gt', value)).toBe(true)
    expect(holds('p-n', 'gte', 10)).toBe(true)
    expect(holds('p-n', 'lt', 10)).toBe(false)
    expect(holds('p-n', 'lte', '1,000')).toBe(true)
  })

  it('compares other text alphabetically', () => {
    expect(holds('p-t', 'gt', 'apple')).toBe(true)
    expect(holds('p-t', 'gte', 'mango')).toBe(true)
    expect(holds('p-t', 'lt', 'apple')).toBe(false)
    expect(holds('p-t', 'lte', 'zoo')).toBe(true)
    expect(holds('p-n', 'lt', 'abc')).toBe(true)
  })
})

describe('database cell editors', () => {
  it('shows stored values of every column type and writes what is edited', async () => {
    const { fake } = mount({ schema: allTypes, rows: [filled, sparse], extraDocs: [spec] })
    const [first, second] = bodyRows() as [HTMLElement, HTMLElement]
    expect(first.textContent).toContain('Alpha/progress/high/2026-12-05/Scout')
    expect(within(first).getByRole('link', { name: 'example.com/page' }).getAttribute('href')).toBe('https://example.com/page')
    expect(within(second).queryByRole('link', { name: 'not a link' })).toBeNull()
    expect(first.textContent).toContain('Spec page')
    expect(second.textContent).toContain('Deleted page')
    expect(second.textContent).not.toContain('missing-page')
    expect(second.textContent).toContain('solo.txt')
    expect(first.textContent).toContain('day one')

    fireEvent.click(within(first).getByRole('link', { name: 'example.com/page' }))
    expect(screen.queryByRole('complementary', { name: 'Alpha' })).toBeNull()

    fireEvent.click(within(first).getByRole('button', { name: /^Memo ·/ }))
    commitText('Memo', ' changed ')
    await waitFor(() => { expect(patched(fake)).toEqual({ values: { 'p-text': 'changed' } }) })
    fireEvent.click(within(first).getByRole('button', { name: /^Memo ·/ }))
    commitText('Memo', '')
    await waitFor(() => { expect(patched(fake)).toEqual({ values: { 'p-text': null } }) })

    fireEvent.click(within(first).getByRole('button', { name: /^Points ·/ }))
    commitText('Points', 'many')
    fireEvent.click(within(first).getByRole('button', { name: /^Points ·/ }))
    commitText('Points', '')
    await waitFor(() => { expect(patched(fake)).toEqual({ values: { 'p-num': null } }) })
    expect(calls(fake, 'updateDbRow')).toHaveLength(3)

    fireEvent.click(within(first).getByRole('button', { name: /^Link ·/ }))
    commitText('Link', 'https://orsus.test')
    await waitFor(() => { expect(patched(fake)).toEqual({ values: { 'p-url': 'https://orsus.test' } }) })
    fireEvent.click(within(first).getByRole('button', { name: /^Link ·/ }))
    commitText('Link', '')
    await waitFor(() => { expect(patched(fake)).toEqual({ values: { 'p-url': null } }) })

    fireEvent.click(within(first).getByRole('button', { name: /^Files ·/ }))
    fireEvent.click(await screen.findByRole('button', { name: en['db.files.removeName'].replace('{name}', 'a.pdf') }))
    await waitFor(() => { expect(patched(fake)).toEqual({ values: { 'p-files': ['b.pdf'] } }) })

    // A formula belongs to its column: a cell opens the column's formula, not a per-row text editor.
    const formulaColumn = (): unknown => (lastCall(fake, 'saveDbViews') as { schema: { id: string }[] }).schema.find(item => item.id === 'p-formula')
    const editFormula = (text: string): void => {
      fireEvent.click(within(first).getByRole('button', { name: 'Summary' }))
      const dialog = screen.getByRole('dialog', { name: en['db.formula.title'].replace('{name}', 'Summary') })
      fireEvent.change(within(dialog).getByRole('textbox', { name: 'Summary' }), { target: { value: text } })
      fireEvent.click(within(dialog).getByRole('button', { name: en['db.propSaveAction'] }))
    }
    editFormula('{title}!')
    await waitFor(() => { expect(formulaColumn()).toMatchObject({ format: '{title}!' }) })
    editFormula('')
    await waitFor(() => { expect(formulaColumn()).not.toHaveProperty('format') })

    fireEvent.click(within(first).getByRole('checkbox', { name: 'Verified' }))
    await waitFor(() => { expect(patched(fake)).toEqual({ values: { 'p-check': false } }) })
  })

  it('writes status, risk, owner and dates from their pickers', async () => {
    const { fake } = mount({ schema: allTypes, rows: [filled], extraDocs: [spec] })
    const first = bodyRows()[0]!
    const pick = async (trigger: RegExp, option: string): Promise<void> => {
      fireEvent.click(within(first).getByRole('button', { name: trigger }))
      fireEvent.click(await screen.findByRole('option', { name: new RegExp(option) }))
    }
    await pick(/^Status ·/, en['db.status.done'])
    await waitFor(() => { expect(patched(fake)).toEqual({ status: 'done' }) })
    await pick(/^Risk ·/, en['db.risk.medium'])
    await waitFor(() => { expect(patched(fake)).toEqual({ risk: 'medium' }) })
    await pick(/^Owner ·/, 'Ana')
    await waitFor(() => { expect(patched(fake)).toEqual({ owner: 'ana' }) })
    await pick(/^Owner ·/, en['prop.empty'])
    await waitFor(() => { expect(patched(fake)).toEqual({ owner: '' }) })
    await pick(/^Reviewer ·/, 'Scout')
    await waitFor(() => { expect(patched(fake)).toEqual({ values: { 'p-person': 'scout' } }) })

    fireEvent.click(within(first).getByText('Dec 5, 2026'))
    fireEvent.click(screen.getByRole('gridcell', { name: '17' }))
    await waitFor(() => { expect(patched(fake)).toEqual({ date: '2026-12-17' }) })
    fireEvent.click(within(first).getByText('Dec 5, 2026'))
    fireEvent.click(screen.getByRole('button', { name: 'Clear date' }))
    await waitFor(() => { expect(patched(fake)).toEqual({ date: '' }) })
    fireEvent.click(within(first).getByText('Dec 9, 2026'))
    fireEvent.click(screen.getByRole('gridcell', { name: '18' }))
    await waitFor(() => { expect(patched(fake)).toEqual({ values: { 'p-date': '2026-12-18' } }) })
  })

  it('picks, creates and clears values of choice, tag and relation columns', async () => {
    const { fake } = mount({ schema: allTypes, rows: [filled, sparse], extraDocs: [spec] })
    const first = bodyRows()[0]!
    const close = (): void => {
      const field = screen.queryByRole('textbox', { name: 'Search' })
      if (field !== null) fireEvent.keyDown(field, { key: 'Escape' })
    }
    const open = (name: string | RegExp): void => { close(); fireEvent.click(within(first).getByRole('button', { name })) }
    const search = (text: string): void => {
      fireEvent.change(screen.getByRole('textbox', { name: 'Search' }), { target: { value: text } })
    }
    const create = (text: string): void => {
      search(text)
      fireEvent.click(screen.getByRole('button', { name: en['db.createTag'].replace('{name}', text) }))
    }

    open('Parent')
    fireEvent.click(await screen.findByRole('option', { name: 'Spec page' }))
    await waitFor(() => { expect(patched(fake)).toEqual({ values: { 'p-rel': 'spec' } }) })

    open('Stage')
    fireEvent.click(await screen.findByRole('button', { name: en['db.clearValue'] }))
    await waitFor(() => { expect(patched(fake)).toEqual({ values: { 'p-pick': null } }) })
    open('Stage')
    create('gamma')
    await waitFor(() => { expect(patched(fake)).toEqual({ values: { 'p-pick': 'gamma' } }) })
    expect((lastCall(fake, 'saveDbViews') as { schema: { id: string; options?: string[] }[] }).schema.find(item => item.id === 'p-pick')?.options)
      .toEqual(['alpha', ' ', 'gamma'])
    open('State')
    fireEvent.click(await screen.findByRole('option', { name: 'open' }))
    await waitFor(() => { expect(patched(fake)).toEqual({ values: { 'p-state': 'open' } }) })

    open('Tags · x · y')
    fireEvent.click(await screen.findByRole('option', { name: 'y' }))
    await waitFor(() => { expect(patched(fake)).toEqual({ values: { 'p-tags': ['x'] } }) })
    create('z')
    await waitFor(() => { expect(patched(fake)).toEqual({ values: { 'p-tags': ['x', 'y', 'z'] } }) })
    open('Area · web')
    create('web')
    await waitFor(() => { expect(patched(fake)).toEqual({ area: ['web'] }) })
    open('Area · web')
    fireEvent.click(await screen.findByRole('option', { name: 'web' }))
    await waitFor(() => { expect(patched(fake)).toEqual({ area: [] }) })

    close()
    const second = bodyRows()[1]!
    fireEvent.click(within(second).getByRole('button', { name: 'Tags · x' }))
    fireEvent.click(await screen.findByRole('option', { name: 'x' }))
    await waitFor(() => { expect(patched(fake)).toEqual({ values: { 'p-tags': null } }) })
  })

  it('shows the same values without editors to a reader', () => {
    mount({ schema: allTypes, rows: [filled, sparse], extraDocs: [spec], props: { readOnly: true } })
    const [first, second] = bodyRows() as [HTMLElement, HTMLElement]
    expect(within(first).getByRole('link', { name: 'example.com/page' })).toBeTruthy()
    expect(first.textContent).toContain('Scout')
    expect(first.textContent).toContain('Spec page')
    expect(first.textContent).toContain('Dec 9, 2026')
    expect(within(second).getByLabelText('Owner').textContent).toBe(en['prop.empty'])
    expect(within(second).getByLabelText('Review on').textContent).toBe(en['prop.empty'])
    expect(within(second).getByLabelText('Parent').textContent).toBe('Deleted page')
    expect(within(second).getByLabelText('Memo').textContent).toBe(en['prop.empty'])
    expect(within(first).queryByRole('button', { name: /^Memo ·/ })).toBeNull()
    cleanup()
    mount({ schema: allTypes, rows: [row('Gamma', { values: { 'p-formula': 'for {title}' } })], props: { readOnly: true } })
    expect(within(bodyRows()[0]!).getByLabelText('Summary').textContent).toBe('for Gamma')
  })

  it('renders Empty for unset rollup and row timestamp cells instead of fabricating counts or database timestamps', () => {
    const schema = [
      nameCol, col('p-rel', 'Parent', 'relation'), col('p-roll', 'Linked', 'rollup'),
      col('p-created', 'Created', 'created_time'), col('p-edited', 'Edited', 'last_edited_time'),
    ]
    mount({
      schema,
      rows: [
        row('a', { values: { 'p-rel': 'spec', 'p-roll': 4, 'p-created': '2026-12-01' } }),
        row('b', { area: ['q', 'r', 's'] }),
      ],
      extraDocs: [spec],
    })
    const [a, b] = bodyRows() as [HTMLElement, HTMLElement]
    expect(within(a).getAllByRole('cell')[2]!.textContent).toBe('4')
    expect(within(a).getAllByRole('cell')[3]!.textContent).toBe('2026-12-01')
    expect(within(a).getAllByRole('cell')[4]!.textContent).toBe(en['prop.empty'])
    expect(within(b).getAllByRole('cell')[2]!.textContent).toBe(en['prop.empty'])
    expect(within(b).getAllByRole('cell')[3]!.textContent).toBe(en['prop.empty'])
    expect(within(b).getAllByRole('cell')[4]!.textContent).toBe(en['prop.empty'])
  })

  it('puts the stored text back after the Host refuses a row write', async () => {
    const { fake, report } = mount({ rows: [row('Alpha', { note: 'kept' })] })
    fake.store.act.mockResolvedValue({ ok: false, status: 'refused', reason: { key: 'doc.forbidden' } } as never)
    fireEvent.click(bodyRows()[0]!)
    commitText(en['db.rowTitle'], 'Other')
    await waitFor(() => { expect(report).toHaveBeenCalled() })
    await waitFor(() => { expect(screen.getByRole('textbox', { name: en['db.rowTitle'] }).textContent).toBe('Alpha') })
  })
})

describe('database column menu', () => {
  const schema = [
    nameCol, col('status', 'Status', 'select'), col('p-num', 'Points', 'number'), col('p-check', 'Verified', 'checkbox'),
  ]
  const rows = [
    row('a', { status: 'done', values: { 'p-num': 1, 'p-check': true } }),
    row('b', { values: { 'p-num': 2 } }),
  ]
  const calc = async (column: string, mode: string): Promise<void> => {
    fireEvent.click(screen.getByRole('button', { name: column }))
    fireEvent.click(await menuItem(new RegExp(en['db.calc.label'])))
    fireEvent.click(await menuItem(mode))
  }

  it('summarises a column and takes the summary away when chosen again', async () => {
    const { fake } = mount({ schema, rows })
    await calc('Points', en['db.calc.sum'])
    expect(screen.getByText(`Points · ${en['db.calc.sum']} 3`)).toBeTruthy()
    await waitFor(() => { expect(savedView(fake)).toMatchObject({ colCalcs: { 'p-num': 'sum' } }) })
    await calc('Points', en['db.calc.avg'])
    expect(screen.getByText(`Points · ${en['db.calc.avg']} 1.5`)).toBeTruthy()
    await calc('Points', en['db.calc.avg'])
    expect(screen.queryByText(/^Points ·/)).toBeNull()
    await calc('Verified', en['db.calc.percent_checked'])
    expect(screen.getByText(`Verified · ${en['db.calc.percent_checked']} 50%`)).toBeTruthy()
    await calc('Status', en['db.calc.percent_checked'])
    expect(screen.getByText(`Status · ${en['db.calc.percent_checked']} 50%`)).toBeTruthy()
    await calc('Status', en['db.calc.count'])
    expect(screen.getByText(`Status · ${en['db.calc.count']} 2`)).toBeTruthy()
  })

  it('reports zero for a summary over no rows or no numbers', () => {
    const views: DbViewEntity[] = [{ ...tableView, colCalcs: { 'p-num': 'sum', 'p-check': 'percent_checked' }, filters: [{ property: 'name', op: 'eq', value: 'a' }] }]
    mount({ schema, rows: [row('a')], views })
    expect(screen.getByText(`Points · ${en['db.calc.sum']} 0`)).toBeTruthy()
  })

  it('renames, retypes, hides and deletes a column', async () => {
    const { fake } = mount({ schema, rows })
    await openMenu('Points', en['db.propRename'])
    let dialog = await screen.findByRole('dialog', { name: en['db.propRename'] })
    fireEvent.click(within(dialog).getByRole('button', { name: en.cancel }))
    expect(screen.queryByRole('dialog')).toBeNull()
    await openMenu('Points', en['db.propRename'])
    dialog = await screen.findByRole('dialog', { name: en['db.propRename'] })
    fireEvent.click(within(dialog).getByRole('button', { name: en['db.propSaveAction'] }))
    expect(calls(fake, 'saveDbViews')).toHaveLength(0)
    await openMenu('Status', en['db.propRename'])
    dialog = await screen.findByRole('dialog', { name: en['db.propRename'] })
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: '  ' } })
    expect(within(dialog).getByRole('button', { name: en['db.propSaveAction'] }).hasAttribute('disabled')).toBe(true)
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: ' Phase ' } })
    fireEvent.click(within(dialog).getByRole('button', { name: en['db.propSaveAction'] }))
    await waitFor(() => {
      expect((lastCall(fake, 'saveDbViews') as { schema: unknown[] }).schema[1]).toMatchObject({ id: 'status', name: 'Phase' })
    })
    await openMenu('Points', en['db.propRename'])
    dialog = await screen.findByRole('dialog', { name: en['db.propRename'] })
    fireEvent.click(within(dialog).getByRole('button', { name: en.close }))
    expect(screen.queryByRole('dialog')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Points' }))
    fireEvent.click(await menuItem(new RegExp(en['db.propChangeType'])))
    fireEvent.click(await menuItem(en['db.propType.text']))
    await waitFor(() => {
      expect((lastCall(fake, 'saveDbViews') as { schema: unknown[] }).schema[2]).toMatchObject({ id: 'p-num', type: 'text' })
    })

    await openMenu('Points', en['db.propHide'])
    await waitFor(() => { expect(savedView(fake)).toMatchObject({ hiddenProperties: ['p-num'] }) })

    await openMenu('Verified', en['db.propDelete'])
    await waitFor(() => {
      expect((lastCall(fake, 'saveDbViews') as { schema: { id: string }[] }).schema.map(item => item.id)).not.toContain('p-check')
    })
  })

  it('moves an inline column without changing its identity or row values', async () => {
    const { fake } = mount({ schema, rows, props: { embedded: true, readOnly: false } })
    await openMenu('Points', en['db.moveLeft'])
    await waitFor(() => { expect(lastCall(fake, 'saveDbViews')).toMatchObject({
      schema: [nameCol, schema[2], schema[1], schema[3]],
    }) })
    expect(calls(fake, 'updateDbRow')).toHaveLength(0)
  })

  it('leaves a locked column in view', async () => {
    mount({ schema: [nameCol, col('p-lock', 'Fixed', 'text', { locked: true })] })
    fireEvent.click(screen.getByRole('button', { name: 'Fixed' }))
    expect((await menuItem(en['db.propHide'])).hasAttribute('disabled')).toBe(true)
  })

  it('offers a reader only the summary and hiding, kept in this window', async () => {
    const { fake } = mount({ schema, rows, props: { readOnly: true } })
    fireEvent.click(screen.getByRole('button', { name: 'Points' }))
    expect(screen.queryByRole('menuitem', { name: en['db.propRename'] })).toBeNull()
    fireEvent.click(await menuItem(en['db.propHide']))
    expect(screen.queryByRole('button', { name: 'Points' })).toBeNull()
    expect(fake.store.act).not.toHaveBeenCalled()
  })

  it('drags a column edge to a width within its limits and saves it', async () => {
    const { fake } = mount({ schema, rows })
    const head = screen.getAllByRole('columnheader')
    const drag = (cell: HTMLElement, to: number): void => {
      fireEvent.mouseDown(cell.lastElementChild!, { clientX: 100 })
      fireEvent.mouseMove(window, { clientX: to })
      fireEvent.mouseUp(window)
    }
    drag(head[0]!, 300)
    await waitFor(() => { expect(savedView(fake)).toMatchObject({ colWidths: { name: 200 } }) })
    drag(screen.getAllByRole('columnheader')[0]!, 9000)
    await waitFor(() => { expect(savedView(fake)).toMatchObject({ colWidths: { name: 420 } }) })
    drag(screen.getAllByRole('columnheader')[2]!, 0)
    await waitFor(() => { expect(savedView(fake)).toMatchObject({ colWidths: { name: 420, 'p-num': 76 } }) })
    expect((screen.getAllByRole('row')[0]!).style.gridTemplateColumns).toContain('420px')
  })

  it('names a new property after the first free number', async () => {
    const { fake } = mount({
      schema: [nameCol, col('p-3', 'Three', 'text')],
      rows: [row('Alpha', { values: { 'p-4': 'hidden before deletion' } })],
    })
    fireEvent.click(screen.getByRole('button', { name: en['db.properties'] }))
    fireEvent.click(await screen.findByRole('button', { name: en['db.newProperty'] }))
    fireEvent.click(within(screen.getByRole('group', { name: en['db.newPropertyType'] })).getByRole('button', { name: en['db.propType.url'] }))
    await waitFor(() => {
      expect((lastCall(fake, 'saveDbViews') as { schema: { id: string; type: string }[] }).schema.at(-1)).toMatchObject({ id: 'p-5', type: 'url' })
    })
  })

  it('shows and hides properties from the list, restoring a column the schema keeps off', async () => {
    const { fake } = mount({ schema: [nameCol, col('p-a', 'Alpha col', 'text'), col('p-off', 'Off col', 'text', { show: false })] })
    fireEvent.click(screen.getByRole('button', { name: en['db.properties'] }))
    fireEvent.click(await screen.findByRole('button', { name: `${en['db.propHide']} Alpha col` }))
    await waitFor(() => { expect(savedView(fake)).toMatchObject({ hiddenProperties: ['p-a'] }) })
    fireEvent.click(screen.getByRole('button', { name: `${en['db.propShow']} Alpha col` }))
    await waitFor(() => { expect(savedView(fake)).toMatchObject({ hiddenProperties: [] }) })
    fireEvent.click(screen.getByRole('button', { name: `${en['db.propShow']} Off col` }))
    await waitFor(() => {
      expect((lastCall(fake, 'saveDbViews') as { schema: unknown[] }).schema[2]).toMatchObject({ id: 'p-off', show: true })
    })
  })

  it('renames, retypes and deletes from the property list', async () => {
    const { fake } = mount({ schema: [nameCol, col('p-a', 'Alpha col', 'text')] })
    fireEvent.click(screen.getByRole('button', { name: en['db.properties'] }))
    const rename = (from: string, to: string): void => { commitText(`${en['db.propName']} ${from}`, to) }
    await screen.findByRole('dialog', { name: en['db.properties'] })
    rename('Alpha col', 'Renamed')
    await waitFor(() => {
      expect((lastCall(fake, 'saveDbViews') as { schema: unknown[] }).schema[1]).toMatchObject({ name: 'Renamed' })
    })
    const list = screen.getByRole('dialog', { name: en['db.properties'] })
    fireEvent.click(within(list).getByRole('button', { name: en['db.propType.text'] }))
    fireEvent.click(within(list).getByRole('button', { name: en['db.propType.number'] }))
    await waitFor(() => {
      expect((lastCall(fake, 'saveDbViews') as { schema: unknown[] }).schema[1]).toMatchObject({ type: 'number' })
    })
    fireEvent.click(within(list).getByRole('button', { name: new RegExp(`^${en['db.propDelete']} `) }))
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: en['db.delete'] }))
    await waitFor(() => { expect((lastCall(fake, 'saveDbViews') as { schema: unknown[] }).schema).toHaveLength(1) })
  })
})

describe('database rows', () => {
  const checkRow = (index: number): void => {
    fireEvent.click(within(bodyRows()[index]!).getByRole('button', { name: en['db.selectRow'] }))
  }

  it('sets status and owner of the selected rows, exports them and deletes them after a confirmation', async () => {
    const download = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:x')
    URL.revokeObjectURL = vi.fn()
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined)
    const { fake, report } = mount({ schema: [nameCol, statusCol, ownerCol], rows: [row('Alpha'), row('Beta')] })
    checkRow(0)
    checkRow(1)
    checkRow(1)
    expect(screen.getByText(en['db.selectedCount'].replace('{count}', '1'))).toBeTruthy()
    await openMenu(en['db.setStatus'], en['db.status.done'])
    await waitFor(() => { expect(patched(fake)).toEqual({ status: 'done' }) })
    const toolbar = screen.getByRole('toolbar')
    fireEvent.click(within(toolbar).getByRole('button', { name: en['db.setOwner'] }))
    fireEvent.click(await screen.findByRole('option', { name: /Ana/ }))
    await waitFor(() => { expect(patched(fake)).toEqual({ owner: 'ana' }) })
    fireEvent.click(within(toolbar).getByRole('button', { name: en['db.setOwner'] }))
    fireEvent.click(await screen.findByRole('option', { name: en['prop.empty'] }))
    await waitFor(() => { expect(patched(fake)).toEqual({ owner: '' }) })
    fireEvent.click(within(toolbar).getByRole('button', { name: en['db.exportSelected'] }))
    expect(click).toHaveBeenCalled()
    expect(download).toHaveBeenCalled()
    expect(report).toHaveBeenLastCalledWith({ ok: true, value: null }, en['db.exportedCsv'].replace('{count}', '1'))
    fireEvent.click(within(toolbar).getByRole('button', { name: en['db.delete'] }))
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: en.cancel }))
    expect(calls(fake, 'deleteDbRows')).toHaveLength(0)
    fake.store.act.mockResolvedValueOnce({ ok: false, status: 'refused', reason: { key: 'doc.forbidden' } } as never)
    fireEvent.click(within(toolbar).getByRole('button', { name: en['db.delete'] }))
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: en['db.delete'] }))
    await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
    expect(screen.getByRole('toolbar')).toBeTruthy()
    fireEvent.click(within(screen.getByRole('toolbar')).getByRole('button', { name: en['db.delete'] }))
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: en['db.delete'] }))
    await waitFor(() => { expect(screen.queryByRole('toolbar')).toBeNull() })
    expect(lastCall(fake, 'deleteDbRows')).toMatchObject({ rowIds: ['Alpha'] })
    checkRow(0)
    fireEvent.click(screen.getByRole('button', { name: en['db.clearSelection'] }))
    expect(screen.queryByRole('toolbar')).toBeNull()
  })

  it('duplicates and deletes a row from its menu, closing the preview of a deleted row', async () => {
    const again = mount({ rows: [row('Solo')] })
    fireEvent.click(bodyRows()[0]!)
    expect(screen.getByRole('complementary', { name: 'Solo' })).toBeTruthy()
    await openMenu(en['db.rowActions'], en['db.dupRow'])
    await waitFor(() => { expect(lastCall(again.fake, 'duplicateDbRow')).toMatchObject({ rowId: 'Solo' }) })
    await openMenu(en['db.rowActions'], en['db.delRow'])
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: en['db.delete'] }))
    await waitFor(() => { expect(screen.queryByRole('complementary', { name: 'Solo' })).toBeNull() })
    expect(lastCall(again.fake, 'deleteDbRows')).toMatchObject({ rowIds: ['Solo'] })
  })

  it('opens a row with Enter and steps through the rows the view shows', async () => {
    mount({ rows: [row('Alpha'), row('Beta'), row('Gamma', { status: 'done' })], views: [{ ...tableView, filters: [{ property: 'status', op: 'eq', value: 'todo' }] }] })
    fireEvent.keyDown(bodyRows()[0]!, { key: 'x' })
    expect(screen.queryByRole('complementary')).toBeNull()
    fireEvent.keyDown(bodyRows()[0]!, { key: 'Enter' })
    expect(screen.getByRole('complementary', { name: 'Alpha' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /next/i }))
    expect(await screen.findByRole('complementary', { name: 'Beta' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /next/i }))
    expect(await screen.findByRole('complementary', { name: 'Alpha' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /previous/i }))
    expect(await screen.findByRole('complementary', { name: 'Beta' })).toBeTruthy()
  })

  it('steps through all rows from a row the filter has taken out of view', async () => {
    const { fake, view, dbDoc, element } = mount({
      rows: [row('Alpha'), row('Beta', { status: 'done' })],
      views: [{ ...tableView, filters: [{ property: 'status', op: 'eq', value: 'todo' }] }],
    })
    view.rerender(element(dbDoc, { routedRowId: 'Beta' }))
    expect(await screen.findByRole('complementary', { name: 'Beta' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /next/i }))
    expect(await screen.findByRole('complementary', { name: 'Alpha' })).toBeTruthy()
    expect(fake.store.act).not.toHaveBeenCalled()
  })

  it('adds a row with N and closes the preview with Escape, but not while typing', async () => {
    const { fake } = mount()
    fake.store.act.mockResolvedValue({ ok: true, value: { id: 'Beta' }, id: 'a', patches: [] } as never)
    const input = document.createElement('input')
    document.body.append(input)
    fireEvent.keyDown(input, { key: 'n' })
    fireEvent.keyDown(window, { key: 'n', metaKey: true })
    expect(fake.store.act).not.toHaveBeenCalled()
    input.remove()
    fireEvent.keyDown(window, { key: 'N' })
    await waitFor(() => { expect(lastCall(fake, 'createDbRow')).toMatchObject({ title: en['title.untitled'], status: 'todo' }) })
    expect(await screen.findByRole('complementary', { name: 'Beta' })).toBeTruthy()
    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() => { expect(screen.queryByRole('complementary', { name: 'Beta' })).toBeNull() })
  })

  it('keeps the list when a new row comes back without an id', async () => {
    const { fake } = mount()
    fireEvent.click(screen.getByRole('button', { name: en['db.newRow'] }))
    await waitFor(() => { expect(calls(fake, 'createDbRow')).toHaveLength(1) })
    expect(screen.queryByRole('complementary')).toBeNull()
  })

  it('offers import and a first row on an empty database, and folds an unused search away', async () => {
    const { fake } = mount({ rows: [] })
    fireEvent.click(screen.getByRole('button', { name: en['db.newRow'] }))
    await waitFor(() => { expect(calls(fake, 'createDbRow')).toHaveLength(1) })
    fireEvent.click(screen.getByRole('button', { name: en['db.importCsv'] }))
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: en.cancel }))
    expect(screen.queryByRole('dialog')).toBeNull()
    cleanup()
    const hidden = mount({ views: [{ ...tableView, filters: [{ property: 'name', op: 'eq', value: 'nothing' }] }] })
    fireEvent.click(screen.getByRole('button', { name: en['db.searchOpen'] }))
    const field = screen.getByRole('textbox', { name: en['db.search'] })
    fireEvent.blur(field)
    expect(screen.queryByRole('textbox', { name: en['db.search'] })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: en['db.searchOpen'] }))
    fireEvent.change(screen.getByRole('textbox', { name: en['db.search'] }), { target: { value: 'alp' } })
    fireEvent.blur(screen.getByRole('textbox', { name: en['db.search'] }))
    expect(screen.getByRole('textbox', { name: en['db.search'] })).toBeTruthy()
    expect(hidden.fake.store.act).not.toHaveBeenCalled()
  })

  it('clears the search and the filters from the no-match notice', async () => {
    const { fake } = mount({ views: [{ ...tableView, filters: [{ property: 'name', op: 'eq', value: 'nothing' }] }] })
    fireEvent.click(screen.getByRole('button', { name: en['db.clearFilters'] }))
    await waitFor(() => { expect(savedView(fake)).toMatchObject({ filters: [] }) })
  })

  it('searches titles, notes and cells', () => {
    mount({ schema: allTypes, rows: [filled, row('Beta', { note: 'deploy window' })] })
    fireEvent.click(screen.getByRole('button', { name: en['db.searchOpen'] }))
    const field = (): HTMLElement => screen.getByRole('textbox', { name: en['db.search'] })
    fireEvent.change(field(), { target: { value: 'deploy' } })
    expect(bodyRows().map(item => item.textContent.startsWith('Beta'))).toEqual([true])
    fireEvent.change(field(), { target: { value: 'a.pdf' } })
    expect(bodyRows().map(item => item.textContent.startsWith('Alpha'))).toEqual([true])
    expect(screen.getByText(en['db.rowCountFiltered'].replace('{shown}', '1').replace('{total}', '2'))).toBeTruthy()
  })

  it('writes title, note and end date from the preview', async () => {
    const { fake } = mount({ rows: [row('Alpha', { date: '2026-12-05', endDate: '2026-12-08', note: 'old', rowPageId: 'gone' })] })
    fireEvent.click(bodyRows()[0]!)
    commitText(en['db.rowTitle'], '  ')
    commitText(en['db.rowTitle'], ' Renamed ')
    await waitFor(() => { expect(patched(fake)).toEqual({ title: 'Renamed' }) })
    commitText(en['db.rowNote'], 'new note')
    await waitFor(() => { expect(patched(fake)).toEqual({ note: 'new note' }) })
    fireEvent.click(screen.getByText('December 8, 2026'))
    fireEvent.click(screen.getByRole('gridcell', { name: '20' }))
    await waitFor(() => { expect(patched(fake)).toEqual({ endDate: '2026-12-20' }) })
    fireEvent.click(screen.getByText('December 8, 2026'))
    fireEvent.click(screen.getByRole('button', { name: 'Clear date' }))
    await waitFor(() => { expect(patched(fake)).toEqual({ endDate: '' }) })
  })

  it('sets an end date from the row menu of the preview, on today without a start date', async () => {
    const { fake } = mount({ rows: [row('Alpha')] })
    fireEvent.click(bodyRows()[0]!)
    await openMenu('Detail options', en['db.setEndDate'])
    await waitFor(() => { expect(patched(fake)).toEqual({ endDate: '2026-12-02' }) })
    await openMenu('Detail options', en['db.dupRow'])
    await waitFor(() => { expect(calls(fake, 'duplicateDbRow')).toHaveLength(1) })
    await openMenu('Detail options', en['db.delRow'])
    expect(await screen.findByRole('dialog')).toBeTruthy()
  })

  it('switches the preview between the side, the middle and the full page', async () => {
    mount()
    await openMenu(en['db.openWhen'], en['db.openPage'])
    fireEvent.click(bodyRows()[0]!)
    expect(screen.queryByRole('complementary', { name: 'Alpha' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: en['db.peek.toSide'] }))
    expect(await screen.findByRole('complementary', { name: 'Alpha' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    await waitFor(() => { expect(screen.queryByRole('complementary', { name: 'Alpha' })).toBeNull() })
    await openMenu(en['db.openWhen'], en['db.openCenter'])
    fireEvent.click(bodyRows()[0]!)
    const dialog = await screen.findByRole('dialog', { name: 'Alpha' })
    fireEvent.keyDown(dialog, { key: 'Escape' })
    await waitFor(() => { expect(screen.queryByRole('dialog', { name: 'Alpha' })).toBeNull() })
  })

  it('says when copying a row link fails', async () => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: () => Promise.reject(new Error('denied')) }, configurable: true })
    const { report } = mount()
    fireEvent.click(bodyRows()[0]!)
    await openMenu('Detail options', /copy link/i)
    await waitFor(() => { expect(report).toHaveBeenCalledWith({ ok: false, key: 'reason.generic' }) })
  })

  const openPill = (): void => { fireEvent.click(within(bodyRows()[0]!).getByRole('button', { name: en['db.open'] })) }

  it('opens the existing page of a row', () => {
    const page = doc('page-1', { title: 'Alpha' })
    const { fake, onOpenDoc } = mount({ rows: [row('Alpha', { rowPageId: 'page-1' })], extraDocs: [page] })
    openPill()
    expect(onOpenDoc).toHaveBeenCalledWith('page-1')
    expect(fake.store.act).not.toHaveBeenCalled()
  })

  it('creates a page for a row when the Host opens none, and links it', async () => {
    const { fake, dbId, onOpenDoc } = mount({ rows: [row('Alpha', { rowPageId: 'deleted-page' })] })
    fake.store.act.mockImplementation(async (action?: string) => ({
      ok: true, value: action === 'createDoc' ? { id: 'fresh' } : null, id: 'a', patches: [],
    }))
    openPill()
    await waitFor(() => { expect(onOpenDoc).toHaveBeenCalledWith('fresh') })
    expect(lastCall(fake, 'createDoc')).toMatchObject({ title: 'Alpha', parent: dbId })
    expect(patched(fake)).toEqual({ rowPageId: 'fresh' })
  })

  it('opens nothing when the Host neither opens nor creates a page', async () => {
    const { fake, onOpenDoc } = mount({ rows: [row('')] })
    fake.store.act.mockResolvedValue({ ok: false, status: 'refused', reason: { key: 'doc.forbidden' } } as never)
    openPill()
    await waitFor(() => { expect(lastCall(fake, 'createDoc')).toMatchObject({ title: en['title.untitled'] }) })
    expect(onOpenDoc).not.toHaveBeenCalled()
    fake.store.act.mockImplementation(async () => ({ ok: true, value: null, id: 'a', patches: [] }))
    openPill()
    await waitFor(() => { expect(calls(fake, 'createDoc')).toHaveLength(2) })
    expect(onOpenDoc).not.toHaveBeenCalled()
  })

  it('shows a reader the row itself instead of creating its page', () => {
    const { fake } = mount({ props: { readOnly: true } })
    openPill()
    expect(screen.getByRole('complementary', { name: 'Alpha' })).toBeTruthy()
    expect(fake.store.act).not.toHaveBeenCalled()
  })

  it('duplicates the database and opens the copy', async () => {
    const { fake, onOpenDoc } = mount()
    fake.store.act.mockImplementation(async () => ({ ok: true, value: { id: 'copy' }, id: 'a', patches: [] }))
    await openMenu(en['db.more'], en['db.duplicate'])
    await waitFor(() => { expect(onOpenDoc).toHaveBeenCalledWith('copy') })
    fake.store.act.mockResolvedValue({ ok: false, status: 'refused', reason: { key: 'doc.forbidden' } } as never)
    onOpenDoc.mockClear()
    await openMenu(en['db.more'], en['db.duplicate'])
    await waitFor(() => { expect(calls(fake, 'createDoc')).toHaveLength(2) })
    expect(onOpenDoc).not.toHaveBeenCalled()
  })

  it('exports the whole view as CSV with quoted text', async () => {
    let written: Blob | undefined
    vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => { written = blob as Blob; return 'blob:x' })
    URL.revokeObjectURL = vi.fn()
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined)
    mount({ schema: [nameCol, col('area', 'Area', 'multi')], rows: [row('Say "hi"', { area: ['a', 'b'], note: 'x, y' })] })
    await openMenu(en['db.more'], en['db.exportCsv'])
    expect(await written!.text()).toBe('Name,Area,Note\n"Say ""hi""",a; b,"x, y"\n')
  })
})

describe('database views', () => {
  const viewTab = (name: string): HTMLElement => screen.getByRole('tab', { name })
  const addKind = async (name: string): Promise<void> => { await openMenu(en['db.addView'], name) }

  it('numbers a new view after views of the same name', async () => {
    const { fake } = mount()
    await addKind(en['db.table'])
    await waitFor(() => { expect((lastCall(fake, 'saveDbViews') as { views: unknown[] }).views).toHaveLength(2) })
    expect(viewTab(`${en['db.table']} 2`).getAttribute('aria-selected')).toBe('true')
    await addKind(en['db.table'])
    expect(viewTab(`${en['db.table']} 3`)).toBeTruthy()
  })

  it('duplicates, renames and deletes a view', async () => {
    const { fake } = mount()
    await addKind(en['db.dupView'])
    const copy = `${en['db.table']} ${en['menu.copySuffix']}`
    expect(viewTab(copy).getAttribute('aria-selected')).toBe('true')
    await addKind(en['db.renameView'])
    const field = screen.getByLabelText(en['db.viewName'])
    fireEvent.keyDown(field, { key: 'Enter', isComposing: true })
    fireEvent.keyDown(field, { key: 'Enter', keyCode: 229 })
    expect(screen.getByLabelText(en['db.viewName'])).toBeTruthy()
    fireEvent.keyDown(field, { key: 'a' })
    fireEvent.change(field, { target: { value: 'Temp' } })
    fireEvent.keyDown(field, { key: 'Escape' })
    expect(viewTab(copy)).toBeTruthy()
    fireEvent.doubleClick(viewTab(copy))
    fireEvent.change(screen.getByLabelText(en['db.viewName']), { target: { value: ' Named ' } })
    fireEvent.blur(screen.getByLabelText(en['db.viewName']))
    expect(viewTab('Named')).toBeTruthy()
    await addKind(en['db.delView'])
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: en.cancel }))
    expect(viewTab('Named')).toBeTruthy()
    await addKind(en['db.delView'])
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: en['db.delete'] }))
    await waitFor(() => { expect(screen.queryByRole('tab', { name: 'Named' })).toBeNull() })
    expect(viewTab(en['db.table']).getAttribute('aria-selected')).toBe('true')
    expect((lastCall(fake, 'saveDbViews') as { views: unknown[] }).views).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: en['db.addView'] }))
    expect((await menuItem(en['db.delView'])).hasAttribute('disabled')).toBe(true)
  })

  /** Opens a select menu from its trigger and picks the option; the list is portaled outside the builder panel. */
  const choose = (trigger: HTMLElement, option: string): void => {
    fireEvent.click(trigger)
    fireEvent.click(screen.getByRole('option', { name: option }))
  }

  it('builds several filter conditions and drops them one by one', async () => {
    const { fake } = mount({ schema: allTypes, rows: [filled, sparse] })
    await openMenu(en['db.filter'], en['db.filterAdvanced'])
    const panel = await screen.findByRole('menu', { name: en['db.filter'] })
    const q = within(panel)
    expect(q.getByText(en['db.filterEmpty'])).toBeTruthy()
    fireEvent.click(q.getByRole('button', { name: en['db.addFilter'] }))
    const props = (): HTMLElement[] => q.getAllByRole('button', { name: en['db.filterProp'] })
    const ops = (): HTMLElement[] => q.getAllByRole('button', { name: en['db.filterOp'] })
    const change = (element: HTMLElement, value: string): void => { fireEvent.change(element, { target: { value } }) }
    const value = (): HTMLElement => q.getByLabelText(en['db.filterVal'])
    const filters = (): unknown => (savedView(fake) as { filters: unknown }).filters
    expect(props()[0]!.textContent).toBe('Status')
    choose(value(), en['db.status.done'])
    await waitFor(() => { expect(filters()).toEqual([{ property: 'status', op: 'eq', value: 'done' }]) })
    choose(ops()[0]!, en['db.filterOp.in'])
    fireEvent.click(q.getByRole('checkbox', { name: en['db.status.todo'] }))
    await waitFor(() => { expect(filters()).toEqual([{ property: 'status', op: 'in', value: ['done', 'todo'] }]) })
    choose(props()[0]!, 'Owner')
    await waitFor(() => { expect(filters()).toEqual([{ property: 'owner', op: 'in', value: [] }]) })
    fireEvent.click(q.getByRole('checkbox', { name: 'Ana' }))
    choose(ops()[0]!, en['db.filterOp.eq'])
    await waitFor(() => { expect(filters()).toEqual([{ property: 'owner', op: 'eq', value: 'ana' }]) })
    choose(value(), 'Scout')
    choose(props()[0]!, 'Risk')
    choose(value(), en['db.risk.high'])
    await waitFor(() => { expect(filters()).toEqual([{ property: 'risk', op: 'eq', value: 'high' }]) })
    choose(ops()[0]!, en['db.filterOp.not_in'])
    fireEvent.click(q.getByRole('checkbox', { name: en['db.risk.low'] }))
    await waitFor(() => { expect(filters()).toEqual([{ property: 'risk', op: 'not_in', value: ['high', 'low'] }]) })
    choose(props()[0]!, 'Memo')
    change(value(), 'one,two')
    await waitFor(() => { expect(filters()).toEqual([{ property: 'p-text', op: 'not_in', value: ['one', 'two'] }]) })
    choose(ops()[0]!, en['db.filterOp.contains'])
    change(value(), 'hel')
    await waitFor(() => { expect(filters()).toEqual([{ property: 'p-text', op: 'contains', value: 'hel' }]) })
    choose(ops()[0]!, en['db.filterOp.is_empty'])
    await waitFor(() => { expect(filters()).toEqual([{ property: 'p-text', op: 'is_empty' }]) })
    expect(q.queryByLabelText(en['db.filterVal'])).toBeNull()
    choose(ops()[0]!, en['db.filterOp.in'])
    choose(ops()[0]!, en['db.filterOp.eq'])
    await waitFor(() => { expect(filters()).toEqual([{ property: 'p-text', op: 'eq', value: '' }]) })
    fireEvent.click(q.getByRole('button', { name: en['db.addFilter'] }))
    choose(q.getByRole('button', { name: en['db.filterLogic'] }), en['db.filterLogic.or'])
    await waitFor(() => { expect(savedView(fake)).toMatchObject({ filterLogic: 'or' }) })
    fireEvent.click(q.getAllByRole('button', { name: en['db.removeRule'] })[0]!)
    await waitFor(() => { expect((filters() as unknown[])).toHaveLength(1) })
    choose(value(), en['db.status.blocked'])
    fireEvent.click(q.getByRole('button', { name: en['db.clearFilters'] }))
    await waitFor(() => { expect(filters()).toEqual([]) })
    fireEvent.keyDown(panel, { key: 'Escape' })
    await waitFor(() => { expect(screen.queryByRole('menu', { name: en['db.filter'] })).toBeNull() })
  })

  it('toggles owner and status choices from the filter menu and clears them', async () => {
    const { fake } = mount({ schema: [nameCol, statusCol, ownerCol] })
    await openMenu(en['db.filter'], 'Ana')
    await waitFor(() => { expect(savedView(fake)).toMatchObject({ filters: [{ property: 'owner', op: 'in', value: ['ana'] }] }) })
    if (screen.queryByRole('menu') === null) fireEvent.click(screen.getByRole('button', { name: en['db.filter'] }))
    fireEvent.click(await menuItem('Ana'))
    await waitFor(() => { expect(savedView(fake)).toMatchObject({ filters: [] }) })
    if (screen.queryByRole('menu') === null) fireEvent.click(screen.getByRole('button', { name: en['db.filter'] }))
    fireEvent.click(await menuItem(en['db.status.todo']))
    if (screen.queryByRole('menu') === null) fireEvent.click(screen.getByRole('button', { name: en['db.filter'] }))
    fireEvent.click(await menuItem(en['db.clearFilters']))
    await waitFor(() => { expect(savedView(fake)).toMatchObject({ filters: [] }) })
  })

  it('adds, changes and removes sorts', async () => {
    const { fake } = mount({ schema: [nameCol, col('status', 'Status', 'select')], rows: [row('b'), row('a')] })
    fireEvent.click(screen.getByRole('button', { name: en['db.sort'] }))
    const panel = await screen.findByRole('menu', { name: en['db.sort'] })
    const q = within(panel)
    expect(q.getByText(en['db.sortEmpty'])).toBeTruthy()
    fireEvent.click(q.getByRole('button', { name: en['db.addSort'] }))
    await waitFor(() => { expect(savedView(fake)).toMatchObject({ sorts: [{ property: 'name', dir: 'asc' }] }) })
    expect(bodyRows()[0]!.textContent).toContain('a')
    expect(screen.getByRole('button', { name: en['db.sort'] }).getAttribute('aria-pressed')).toBe('true')
    choose(q.getByRole('button', { name: en['db.sortDir'] }), en['db.sortDesc'])
    await waitFor(() => { expect(savedView(fake)).toMatchObject({ sorts: [{ property: 'name', dir: 'desc' }] }) })
    fireEvent.click(q.getByRole('button', { name: en['db.addSort'] }))
    choose(q.getAllByRole('button', { name: en['db.sortProp'] })[1]!, 'Status')
    await waitFor(() => { expect((savedView(fake) as { sorts: unknown[] }).sorts).toHaveLength(2) })
    fireEvent.click(q.getByRole('button', { name: en['db.addSort'] }))
    fireEvent.click(q.getAllByRole('button', { name: en['db.removeRule'] })[0]!)
    await waitFor(() => { expect((savedView(fake) as { sorts: unknown[] }).sorts).toHaveLength(2) })
    fireEvent.click(q.getByRole('button', { name: en['db.clearSort'] }))
    await waitFor(() => { expect(savedView(fake)).toMatchObject({ sorts: [] }) })
    fireEvent.click(screen.getByRole('button', { name: en['db.sort'] }))
    await waitFor(() => { expect(screen.queryByRole('menu', { name: en['db.sort'] })).toBeNull() })
  })

  const boardView = (groupBy?: string): DbViewEntity => ({ id: 'v-board', name: 'Board', kind: 'board', ...(groupBy === undefined ? {} : { groupBy }) })
  const transfer = () => {
    const data = new Map<string, string>()
    return { setData: (type: string, value: string) => { data.set(type, value) }, getData: (type: string) => data.get(type) ?? '' }
  }
  const card = (title: string): HTMLElement => screen.getByText(title).closest('[draggable]') as HTMLElement

  it('moves board cards between status columns by drag, buttons and drop', async () => {
    const { fake } = mount({ schema: allTypes, rows: [filled, sparse], views: [boardView()] })
    const data = transfer()
    fireEvent.dragStart(card('Alpha'), { dataTransfer: data })
    const columns = Array.from(card('Alpha').parentElement!.parentElement!.children) as HTMLElement[]
    fireEvent.dragOver(columns[4]!)
    fireEvent.drop(columns[4]!, { dataTransfer: data })
    await waitFor(() => { expect(patched(fake)).toEqual({ status: 'done' }) })
    fireEvent.dragEnd(card('Alpha'))
    fireEvent.drop(columns[1]!, { dataTransfer: data })
    await waitFor(() => { expect(patched(fake)).toEqual({ status: 'progress' }) })
    const before = calls(fake, 'updateDbRow').length
    fireEvent.drop(columns[1]!, { dataTransfer: transfer() })
    expect(calls(fake, 'updateDbRow')).toHaveLength(before)
    fireEvent.click(within(card('Alpha')).getByRole('button', { name: en['db.movePrev'] }))
    await waitFor(() => { expect(patched(fake)).toEqual({ status: 'todo' }) })
    fireEvent.click(within(card('Alpha')).getByRole('button', { name: en['db.moveNext'] }))
    await waitFor(() => { expect(patched(fake)).toEqual({ status: 'review' }) })
    fireEvent.click(within(columns[3]!).getByRole('button', { name: en['db.new'] }))
    await waitFor(() => { expect(lastCall(fake, 'createDbRow')).toMatchObject({ status: 'blocked' }) })
    fireEvent.keyDown(card('Alpha'), { key: 'x' })
    fireEvent.keyDown(card('Alpha'), { key: 'Enter' })
    expect(screen.getByRole('complementary', { name: 'Alpha' })).toBeTruthy()
    fireEvent.click(card('Beta'))
    expect(await screen.findByRole('complementary', { name: 'Beta' })).toBeTruthy()
  })

  it('writes each property on a board card', () => {
    mount({ schema: allTypes, rows: [filled, row('Beta', { values: { 'p-check': false } })], views: [boardView('risk')] })
    const text = card('Alpha').textContent
    for (const part of ['web', 'hello', 'Verified', 'Dec 9', 'x', 'y', 'Dec 5', '7']) expect(text).toContain(part)
    expect(card('Beta').textContent).not.toContain('Verified')
  })

  it('groups by risk and owner, and creates a row in the chosen group', async () => {
    const { fake } = mount({ schema: [nameCol, statusCol, ownerCol, riskCol], rows: [filled, row('Beta', { owner: 'gone' })], views: [boardView('risk')] })
    const group = (label: string): HTMLElement => screen.getByText(label, { selector: 'span span, span' }).closest('div')!.parentElement!
    fireEvent.click(within(group(en['db.risk.medium'])).getByRole('button', { name: en['db.new'] }))
    await waitFor(() => { expect(lastCall(fake, 'createDbRow')).toMatchObject({ risk: 'medium' }) })
    fireEvent.click(within(card('Alpha')).getByRole('button', { name: en['db.movePrev'] }))
    await waitFor(() => { expect(patched(fake)).toEqual({ risk: 'medium' }) })
    await openMenu(en['db.more'], new RegExp(en['db.groupBy']))
    fireEvent.click(await menuItem(en['db.col.owner']))
    await waitFor(() => { expect(savedView(fake)).toMatchObject({ groupBy: 'owner' }) })
    const columns = (): HTMLElement[] => Array.from(card('Beta').parentElement!.parentElement!.children) as HTMLElement[]
    expect(columns()).toHaveLength(3)
    fireEvent.click(within(columns()[0]!).getByRole('button', { name: en['db.new'] }))
    await waitFor(() => { expect(lastCall(fake, 'createDbRow')).toMatchObject({ owner: 'ana' }) })
    fireEvent.drop(columns()[1]!, { dataTransfer: { getData: () => 'Beta' } })
    await waitFor(() => { expect(patched(fake)).toEqual({ owner: 'scout' }) })
    fireEvent.drop(columns()[2]!, { dataTransfer: { getData: () => 'Beta' } })
    await waitFor(() => { expect(patched(fake)).toEqual({ owner: '' }) })
    fireEvent.click(within(columns()[2]!).getByRole('button', { name: en['db.new'] }))
    await waitFor(() => { expect(lastCall(fake, 'createDbRow')).toMatchObject({ owner: '' }) })
  })

  it('groups by a custom choice column with a group for empty cells', async () => {
    const schema = [nameCol, col('p-pick', 'Stage', 'select', { options: ['alpha'] })]
    const rows = [row('Alpha', { values: { 'p-pick': 'alpha' } }), row('Beta'), row('Gamma', { values: { 'p-pick': '' } })]
    const { fake } = mount({ schema, rows, views: [boardView('p-pick')] })
    const columns = Array.from(card('Alpha').parentElement!.parentElement!.children) as HTMLElement[]
    expect(columns.map(item => item.querySelectorAll('[draggable]').length)).toEqual([1, 2])
    fireEvent.click(within(columns[0]!).getByRole('button', { name: en['db.new'] }))
    await waitFor(() => { expect(lastCall(fake, 'createDbRow')).toMatchObject({ values: { 'p-pick': 'alpha' } }) })
    fireEvent.click(within(columns[1]!).getByRole('button', { name: en['db.new'] }))
    await waitFor(() => { expect(calls(fake, 'createDbRow')).toHaveLength(2) })
    fireEvent.drop(columns[1]!, { dataTransfer: { getData: () => 'Alpha' } })
    await waitFor(() => { expect(patched(fake)).toEqual({ values: { 'p-pick': '' } }) })
    fireEvent.drop(columns[0]!, { dataTransfer: { getData: () => 'Beta' } })
    await waitFor(() => { expect(patched(fake)).toEqual({ values: { 'p-pick': 'alpha' } }) })
  })

  it('shows gallery cards with their cover, note and owner and opens one', () => {
    const views: DbViewEntity[] = [{ id: 'g', name: 'Gallery', kind: 'gallery' }]
    mount({ rows: [{ ...filled, cover: 'https://img.test/c.png', note: 'a note' }, row('Beta')], views })
    const first = screen.getByRole('button', { name: /Alpha/ })
    expect(first.querySelector<HTMLElement>('span')!.style.backgroundImage).toContain('img.test')
    expect(first.textContent).toContain('a note')
    expect(first.textContent).toContain('web')
    fireEvent.click(first)
    expect(screen.getByRole('complementary', { name: 'Alpha' })).toBeTruthy()
  })

  it('places rows on calendar days, moves them by drag and pages through months', async () => {
    const views: DbViewEntity[] = [{ id: 'c', name: 'Calendar', kind: 'calendar' }]
    const rows = [row('Alpha', { date: '2026-12-05', status: 'done', hue: 40 }), row('Beta', { date: '2026-12-06' })]
    const { fake, view } = mount({ schema: [nameCol, col('date', 'Target', 'date')], rows, views })
    const cell = (iso: string): HTMLElement => view.container.querySelector<HTMLElement>(`[data-cal-date="${iso}"]`)!
    const data = transfer()
    const event = screen.getByRole('button', { name: 'Alpha' })
    fireEvent.dragStart(event, { dataTransfer: data })
    fireEvent.dragOver(cell('2026-12-09'))
    fireEvent.drop(cell('2026-12-09'), { dataTransfer: data })
    await waitFor(() => { expect(patched(fake)).toEqual({ date: '2026-12-09' }) })
    fireEvent.dragEnd(event)
    fireEvent.drop(cell('2026-12-10'), { dataTransfer: data })
    await waitFor(() => { expect(patched(fake)).toEqual({ date: '2026-12-10' }) })
    const before = calls(fake, 'updateDbRow').length
    fireEvent.drop(cell('2026-12-11'), { dataTransfer: transfer() })
    expect(calls(fake, 'updateDbRow')).toHaveLength(before)
    fireEvent.click(screen.getByRole('button', { name: `${en['db.newRow']} 2026-12-12` }))
    await waitFor(() => { expect(lastCall(fake, 'createDbRow')).toMatchObject({ date: '2026-12-12' }) })
    fireEvent.click(screen.getByRole('button', { name: 'Beta' }))
    expect(screen.getByRole('complementary', { name: 'Beta' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['db.nextMonth'] }))
    expect(screen.getByText('January 2027')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['db.prevMonth'] }))
    fireEvent.click(screen.getByRole('button', { name: en['db.prevMonth'] }))
    expect(screen.getByText('November 2026')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['db.today'] }))
    expect(screen.getByText('December 2026')).toBeTruthy()
  })

  it('starts the calendar week on the day the page preference names', async () => {
    const views: DbViewEntity[] = [{ id: 'c', name: 'Calendar', kind: 'calendar' }]
    document.body.dataset.weekStart = 'Sunday'
    try {
      const { view } = mount({ rows: [], views })
      const first = (): string => view.container.querySelector('[data-cal-date]')!.getAttribute('data-cal-date')!
      expect(first()).toBe('2026-11-29')
      document.documentElement.dataset.weekStart = 'saturday'
      await waitFor(() => { expect(first()).toBe('2026-11-28') })
      document.documentElement.dataset.weekStart = 'someday'
      await waitFor(() => { expect(first()).toBe('2026-11-30') })
    } finally {
      delete document.documentElement.dataset.weekStart
      delete document.body.dataset.weekStart
    }
  })

  it('labels weekdays with one character in Chinese', () => {
    mount({ rows: [], views: [{ id: 'c', name: 'Calendar', kind: 'calendar' }], props: { lang: 'zh-CN' } })
    expect(screen.getByText('一')).toBeTruthy()
  })

  it('saves chart settings chosen on a chart view and ignores empty numeric cells in sum aggregation', async () => {
    const { fake } = mount({
      schema: [nameCol, col('p-num', 'Points', 'number')],
      rows: [
        row('HasPoints', { status: 'todo', values: { 'p-num': 10 } }),
        row('EmptyPoints', { status: 'todo', values: {} }),
      ],
      views: [{ id: 'p', name: 'Pie', kind: 'chart_pie', chartConfig: { type: 'donut', xProperty: 'status', yProperty: 'p-num', aggregation: 'sum' } }],
    })
    expect(screen.getByText('10 (100%)')).toBeTruthy()
    expect(screen.queryByText('11 (100%)')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: en['db.chart.groupBy'] }))
    fireEvent.click(screen.getByRole('option', { name: 'Risk' }))
    await waitFor(() => { expect((savedView(fake) as { chartConfig?: unknown }).chartConfig).toBeTruthy() })
  })

  it('skips undated rows on timeline views instead of plotting fabricated 5-day spans', () => {
    const { view } = mount({
      schema: [nameCol, col('date', 'Target', 'date')],
      rows: [
        row('Dated', { date: '2026-12-05' }),
        row('Undated', { date: '' }),
      ],
      views: [{ id: 't', name: 'Line', kind: 'timeline' }],
    })
    expect(view.container.querySelector('[data-timeline-bar="Dated"]')).toBeTruthy()
    expect(view.container.querySelector('[data-timeline-bar="Undated"]')).toBeNull()
  })

  it('stores the typed tags of a form as a list', async () => {
    const { fake } = mount({ schema: [nameCol, col('p-tags', 'Tags', 'multi_select')], views: [{ id: 'f', name: 'Form', kind: 'form' }] })
    fireEvent.change(screen.getByPlaceholderText(en['db.form.titlePh']), { target: { value: 'Gamma' } })
    fireEvent.change(screen.getByLabelText('Tags'), { target: { value: 'alpha, beta,' } })
    fireEvent.click(screen.getByRole('button', { name: en['db.form.submit'] }))
    await waitFor(() => { expect(lastCall(fake, 'createDbRow')).toMatchObject({ title: 'Gamma', values: { 'p-tags': ['alpha', 'beta'] } }) })
  })

  it('keeps a reader out of the form and timeline writes', () => {
    mount({ rows: [filled], views: [{ id: 'f', name: 'Form', kind: 'form' }], props: { readOnly: true } })
    expect(screen.queryByPlaceholderText(en['db.form.titlePh'])).toBeNull()
    cleanup()
    const timeline = mount({ rows: [filled], views: [{ id: 't', name: 'Line', kind: 'timeline' }], props: { readOnly: true } })
    expect(timeline.fake.store.act).not.toHaveBeenCalled()
  })

  it('offers a reader of the table nothing that writes, but the export of selected rows', () => {
    mount({ rows: [filled], props: { readOnly: true } })
    fireEvent.click(within(bodyRows()[0]!).getByRole('button', { name: en['db.selectRow'] }))
    const toolbar = screen.getByRole('toolbar')
    expect(within(toolbar).queryByRole('button', { name: en['db.setStatus'] })).toBeNull()
    expect(within(toolbar).getByRole('button', { name: en['db.exportSelected'] })).toBeTruthy()
    fireEvent.doubleClick(screen.getByRole('tab', { name: en['db.table'] }))
    expect(screen.queryByLabelText(en['db.viewName'])).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: en['db.rowActions'] }))
    expect(screen.queryByRole('menuitem', { name: en['db.dupRow'] })).toBeNull()
  })
})

describe('database page controls', () => {
  it('adds a row from the New button', async () => {
    const { fake } = mount()
    fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${en['db.new']}\\s*N$`) }))
    await waitFor(() => { expect(calls(fake, 'createDbRow')).toHaveLength(1) })
  })

  it('offers a reader the full page from the row preview', async () => {
    const page = doc('page-9', { title: 'Alpha' })
    const { onOpenDoc } = mount({ rows: [row('Alpha', { rowPageId: 'page-9' })], extraDocs: [page], props: { readOnly: true } })
    fireEvent.click(bodyRows()[0]!)
    await openMenu('Detail options', en['db.openFullPage'])
    await waitFor(() => { expect(onOpenDoc).toHaveBeenCalledWith('page-9') })
  })

  it('closes the side preview with Escape from inside it', async () => {
    mount()
    fireEvent.click(bodyRows()[0]!)
    fireEvent.keyDown(screen.getByRole('complementary', { name: 'Alpha' }), { key: 'Escape' })
    await waitFor(() => { expect(screen.queryByRole('complementary', { name: 'Alpha' })).toBeNull() })
  })

  it('heads the title column with its default name when the schema has none', async () => {
    mount({ schema: [col('p-n', 'Points', 'number')] })
    expect(screen.getAllByRole('columnheader')[0]!.textContent).toBe(en['db.col.name'])
  })

  it('brings back a column the schema keeps off, for the current view only', async () => {
    const views: DbViewEntity[] = [tableView, { id: 'v-two', name: 'Two', kind: 'table' }]
    const { fake } = mount({ views, schema: [nameCol, col('p-off', 'Off col', 'text', { show: false })] })
    fireEvent.click(screen.getByRole('button', { name: en['db.properties'] }))
    fireEvent.click(await screen.findByRole('button', { name: `${en['db.propShow']} Off col` }))
    await waitFor(() => { expect(calls(fake, 'saveDbViews')).toHaveLength(1) })
    const saved = lastCall(fake, 'saveDbViews') as { views: { hiddenProperties?: string[] }[]; schema: { show: boolean }[] }
    expect(saved.views.map(view => view.hiddenProperties)).toEqual([[], undefined])
    expect(saved.schema[1]!.show).toBe(true)
  })

  it('ignores its own access answer once it has left the screen', async () => {
    const { fake, view, commands } = mount()
    view.unmount()
    let answer: (writable: boolean) => void = () => undefined
    const asked = vi.spyOn(commands, 'mayWrite').mockReturnValue(new Promise<boolean>((resolve) => { answer = resolve }))
    const dbDoc = doc('db-late', { kind: 'db', title: 'Late', db: { views: [tableView], schema: [nameCol], rows: [] } })
    const late = render(<DatabaseSurface t={t} lang="en" now={NOW} commands={commands} doc={dbDoc} people={people} onOpenDoc={vi.fn()} embedded />)
    await waitFor(() => { expect(asked).toHaveBeenCalledWith('db-late') })
    late.unmount()
    answer(true)
    await Promise.resolve()
    expect(screen.queryByRole('button', { name: en['db.new'] })).toBeNull()
    expect(fake.store.act).not.toHaveBeenCalled()
  })
})

describe('database embedded in a page', () => {
  const views: DbViewEntity[] = [
    { id: 'v-table', name: 'Table', kind: 'table' }, { id: 'v-board', name: 'Board', kind: 'board' }, { id: 'v-list', name: 'List', kind: 'list' },
  ]

  it('switches embedded views, opens the source, adds a row and opens a row beside the table', async () => {
    const onViewKindChange = vi.fn()
    const { fake, dbId, onOpenDoc } = mount({ views, rows: [filled], props: { embedded: true, readOnly: false, onViewKindChange } })
    fireEvent.click(screen.getByRole('tab', { name: en['db.board'] }))
    expect(onViewKindChange).toHaveBeenLastCalledWith('board')
    fireEvent.click(screen.getByRole('tab', { name: en['db.table'] }))
    fireEvent.click(screen.getByRole('button', { name: en['db.openSource'] }))
    expect(onOpenDoc).toHaveBeenCalledWith(dbId)
    fireEvent.click(screen.getByRole('button', { name: en['db.new'] }))
    await waitFor(() => { expect(calls(fake, 'createDbRow')).toHaveLength(1) })
    fireEvent.click(screen.getByText('Alpha'))
    const dialog = await screen.findByRole('dialog', { name: 'Alpha' })
    fireEvent.keyDown(dialog, { key: 'Escape' })
    await waitFor(() => { expect(screen.queryByRole('dialog', { name: 'Alpha' })).toBeNull() })
  })

  it('edits the schema inline and includes finished rows without implicit filters', async () => {
    const { fake } = mount({
      views, schema: [nameCol, col('contact', 'Contact', 'email')],
      rows: [row('Shipped', { status: 'done', values: { contact: 'team@example.org' } })],
      props: { embedded: true, readOnly: false },
    })
    expect(screen.getByText('Shipped')).toBeTruthy()
    expect(screen.getByText('team@example.org').closest('a')?.getAttribute('href')).toBe('mailto:team@example.org')
    fireEvent.click(screen.getByRole('button', { name: en['db.properties'] }))
    fireEvent.click(await screen.findByRole('button', { name: en['db.newProperty'] }))
    fireEvent.click(within(screen.getByRole('group', { name: en['db.newPropertyType'] })).getByRole('button', { name: en['db.propType.phone'] }))
    await waitFor(() => { expect(lastCall(fake, 'saveDbViews')).toMatchObject({
      schema: [{ id: 'name' }, { id: 'contact', type: 'email' }, { type: 'phone' }],
    }) })
  })

  it('shows every row of an embedded board column', () => {
    mount({
      schema: [nameCol, statusCol],
      views, rows: [row('Old', { status: 'progress' }), ...Array.from({ length: 7 }, (_, at) => row(`Task ${at}`, { status: 'todo' }))],
      props: { embedded: true, readOnly: false, initialViewKind: 'board' },
    })
    expect(screen.getByText('Old')).toBeTruthy()
    expect(screen.getByText('7')).toBeTruthy()
    expect(screen.getAllByText(/^Task /).map(card => card.textContent)).toEqual(['Task 0', 'Task 1', 'Task 2', 'Task 3', 'Task 4', 'Task 5', 'Task 6'])
  })

  it('keeps its own view settings and reports them to the block', async () => {
    const onViewConfigChange = vi.fn()
    const onViewKindChange = vi.fn()
    const { fake, view, dbDoc, dbId, element, onOpenDoc } = mount({
      schema: [nameCol, statusCol], views, rows: [filled, sparse],
      props: { embedded: true, readOnly: false, initialViewKind: 'list', onViewConfigChange, onViewKindChange },
    })
    expect(screen.getByRole('tab', { name: 'List' }).getAttribute('aria-selected')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: en['db.openSource'] }))
    expect(onOpenDoc).toHaveBeenCalledWith(dbId)
    await openMenu(en['db.filter'], en['db.status.progress'])
    expect(onViewConfigChange).toHaveBeenLastCalledWith({ filters: [{ property: 'status', op: 'in', value: ['progress'] }] })
    view.rerender(element(dbDoc, { viewConfig: { filters: [{ property: 'status', op: 'eq', value: 'todo' }] } }))
    expect(screen.queryByText('Alpha')).toBeNull()
    expect(screen.getByText('Beta')).toBeTruthy()
    fireEvent.doubleClick(screen.getByRole('tab', { name: 'List' }))
    expect(screen.queryByLabelText(en['db.viewName'])).toBeNull()
    await openMenu(en['db.addView'], en['db.feed'])
    expect(onViewKindChange).toHaveBeenLastCalledWith('feed')
    fireEvent.click(screen.getByRole('tab', { name: 'List' }))
    expect(onViewKindChange).toHaveBeenLastCalledWith('list')
    expect(fake.store.act).toHaveBeenCalledWith('saveDbViews', expect.anything(), {})
  })

  it('opens on the first view when the block names a kind the database has no view of', () => {
    mount({ views, rows: [filled], props: { embedded: true, readOnly: true, initialViewKind: 'timeline' } })
    expect(screen.getByRole('tab', { name: en['db.table'] })).toBeTruthy()
  })

  it('writes once its own access says the reader may', async () => {
    const { fake, dbDoc } = mount({ views, props: { embedded: true } })
    fake.store.read.mockResolvedValue({ ok: true, value: { ...dbDoc, access: 'full', mayShare: true } } as never)
    expect(await screen.findByRole('button', { name: en['db.new'] })).toBeTruthy()
  })
})

describe('CSV export of formula-like text', () => {
  it('writes a title that starts like a formula as text', async () => {
    let exported: Blob | undefined
    URL.createObjectURL = vi.fn((blob: Blob) => { exported = blob; return 'blob:csv' })
    URL.revokeObjectURL = vi.fn()
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined)
    mount({ rows: [row('r', { title: '=1+1', note: '-3' })] })
    await openMenu(en['db.more'], en['db.exportCsv'])
    const text = await new Promise<string>((resolve) => {
      const reader = new FileReader()
      reader.onload = () => { resolve(reader.result as string) }
      reader.readAsText(exported as Blob)
    })
    expect(text).toContain("\n'=1+1,-3\n")
  })
})

describe('a view name closed without a blur', () => {
  it('is stored', async () => {
    const { fake } = mount()
    fireEvent.doubleClick(screen.getByRole('tab', { name: en['db.table'] }))
    fireEvent.change(screen.getByLabelText(en['db.viewName']), { target: { value: 'Board of work' } })
    cleanup()
    await waitFor(() => { expect(JSON.stringify(lastCall(fake, 'saveDbViews'))).toContain('Board of work') })
  })

  it('keeps a view added while the name was being typed', async () => {
    const { fake, view, dbDoc, element } = mount()
    fireEvent.doubleClick(screen.getByRole('tab', { name: en['db.table'] }))
    fireEvent.change(screen.getByLabelText(en['db.viewName']), { target: { value: 'Board of work' } })
    view.rerender(element({ ...dbDoc, db: { ...dbDoc.db!, views: [tableView, { id: 'v-new', name: 'Added', kind: 'board' }] } }))
    cleanup()
    await waitFor(() => { expect(JSON.stringify(lastCall(fake, 'saveDbViews'))).toContain('Added') })
  })
})
