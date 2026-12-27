// @vitest-environment jsdom
/** Typed text, late results, IME keys and unsafe links in special blocks and database surfaces. */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { DocsController } from '../src/client/controller.ts'
import { parseCsvBundle } from '../src/client/database-csv.ts'
import { convertCellForTypeChange, evaluateDbFormula, evaluateDbRollup, formatDbNumberText, formatUniqueId } from '../src/client/database-helpers.tsx'
import { DatabaseSurface, matchesDbFilter } from '../src/client/DatabaseSurface.tsx'
import { normalizeEmbedUrl } from '../src/client/embed-providers.ts'
import { en } from '../src/client/locales.ts'
import type { Block } from '../src/client/markdown.ts'
import { NotionSpecialBlock, getSyncedBlockText, type NotionSpecialBlockProps } from '../src/client/NotionBlocks.tsx'
import type { DbPropertyEntity, DbRowEntity, DocEntity, SyncedBlockEntity } from '../src/client/types.ts'
import { doc, fakeStore } from './store.support.client.ts'

vi.stubGlobal('CSS', { highlights: new Map() })
afterEach(() => { cleanup(); localStorage.clear(); vi.useRealTimers() })

const t = makeTranslate(en)
const people = [{ id: 'ana', name: 'Ana', kind: 'human' as const, self: true }]
const NOW = Date.UTC(2026, 11, 2, 12, 0, 0)

function card(block: Block, over: Partial<NotionSpecialBlockProps> = {}) {
  return (
    <NotionSpecialBlock
      block={block} blocks={[block]} doc={doc('plan')} docs={[]} people={people} t={t} lang="en" now={NOW}
      commands={{} as never} onOpen={vi.fn()} onUpdateBlock={vi.fn()} onInsertAfter={vi.fn()} {...over}
    />
  )
}

const directive = (type: Block['type'], payload: object, id = 'x1'): Block => ({ id, type, text: JSON.stringify(payload) })

function deferred<T>() {
  let resolve: (value: T) => void = () => undefined
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

describe('special blocks', () => {
  it('keeps the toggle title editor open while an input method is composing', () => {
    const onPatch = vi.fn()
    render(card({ id: 'tg', type: 'toggle', text: '' }, { onUpdateBlockFields: onPatch }))
    fireEvent.keyDown(screen.getByLabelText(en['block.toggle.summaryPh']), { key: 'Enter', isComposing: true })
    expect(onPatch).not.toHaveBeenCalled()
  })

  it('does not start the AI run on the Enter that confirms an input method candidate', () => {
    const askAi = vi.fn(async () => ({ ok: true as const, text: 'x' }))
    render(card(directive('ai_block', { prompt: 'ni', output: '' }), { commands: { askAi } as never }))
    fireEvent.keyDown(screen.getByLabelText(en['block.ai.promptPh']), { key: 'Enter', keyCode: 229 })
    expect(askAi).not.toHaveBeenCalled()
  })

  it('opens a filled toggle title from the keyboard', () => {
    render(card({ id: 'tg', type: 'toggle', text: 'Summary' }))
    fireEvent.keyDown(screen.getByText('Summary').closest('[tabindex="0"]') as HTMLElement, { key: 'Enter' })
    expect(screen.getByLabelText(en['block.toggle.summaryPh'])).toBeTruthy()
  })

  it.each([
    ['bookmark', { url: 'javascript:alert(1)', title: 'x', description: '' }],
    ['audio', { url: 'java\nscript:alert(1)', title: 'x', displayMode: 'url' }],
    ['video', { url: 'javascript:alert(1)//youtu.be/abcdef123', caption: 'x', displayMode: 'mention' }],
    ['file', { url: 'javascript:alert(1)', name: 'a', size: '', mime: '', displayMode: 'card' }],
  ] as const)('never links a %s block to a script', (type, payload) => {
    const { container } = render(card(directive(type, payload)))
    const targets = [...container.querySelectorAll('a')].map(a => (a.getAttribute('href') ?? '').replace(/\s/g, ''))
    expect(targets.filter(href => href.startsWith('javascript:'))).toEqual([])
  })

  it('drops an upload that finishes after its block left the page', async () => {
    const upload = deferred<{ readonly id: string; readonly uri: string }>()
    const uploadDocAsset = vi.fn(() => upload.promise)
    const onUpdate = vi.fn()
    const view = render(card(directive('audio', { url: '', title: '' }), { commands: { uploadDocAsset } as never, onUpdateBlock: onUpdate }))
    fireEvent.click(screen.getByRole('tab', { name: en['block.media.tabUpload'] }))
    fireEvent.drop(screen.getByRole('button', { name: en['block.media.dropHint'] }), { dataTransfer: { files: [new File(['a'], 'a.mp3', { type: 'audio/mpeg' })] } })
    await waitFor(() => { expect(uploadDocAsset).toHaveBeenCalled() })
    view.unmount()
    await act(async () => { upload.resolve({ id: 'as1', uri: 'orsus://doc_asset/as1' }); await upload.promise })
    expect(onUpdate).not.toHaveBeenCalled()
  })

  it.each([
    ['is refused by the Host', async () => null],
    ['cannot be sent', async () => { throw new Error('connection lost') }],
  ])('leaves the page text alone and says so when an upload %s', async (_case, uploadDocAsset) => {
    const onUpdate = vi.fn()
    render(card(directive('image', { url: '', caption: '' }), { commands: { uploadDocAsset } as never, onUpdateBlock: onUpdate }))
    fireEvent.click(screen.getByRole('tab', { name: en['block.media.tabUpload'] }))
    fireEvent.drop(screen.getByRole('button', { name: en['block.media.dropHint'] }), { dataTransfer: { files: [new File(['a'], 'a.png', { type: 'image/png' })] } })
    expect((await screen.findByRole('alert')).textContent).toBe(en['block.media.uploadFailed'])
    expect(onUpdate).not.toHaveBeenCalled()
  })

  it('keeps the text of a removed column in the one before it', () => {
    const onUpdate = vi.fn()
    render(card(directive('columns', { cols: ['One', 'Two', 'Three'] }), { onUpdateBlock: onUpdate }))
    fireEvent.click(screen.getByRole('button', { name: en['block.columns.remove'] }))
    expect(JSON.parse(String(onUpdate.mock.lastCall?.[1]))).toEqual({ cols: ['One', 'Two\nThree'] })
  })

  it('keeps the chosen link mode when a preview arrives late', async () => {
    const meta = deferred<object>()
    const onUpdate = vi.fn()
    const commands = { unfurlUrl: vi.fn(() => meta.promise) } as never
    const block = (displayMode: string) => directive('bookmark', { url: 'https://a.test/x', title: 'A', description: '', displayMode })
    const view = render(card(block('bookmark'), { commands, onUpdateBlock: onUpdate }))
    fireEvent.click(screen.getByRole('button', { name: en['block.bookmark.refresh'] }))
    view.rerender(card(block('mention'), { commands, onUpdateBlock: onUpdate }))
    await act(async () => { meta.resolve({ url: 'https://a.test/x', title: 'B', description: '' }); await meta.promise })
    expect(onUpdate).toHaveBeenLastCalledWith('x1', expect.stringContaining('"displayMode":"mention"'))
  })

  it('keeps typed synced text while the Host record is older, and saves it when the block goes away', async () => {
    const upsertSyncedBlock = vi.fn(async () => null)
    const commands = { upsertSyncedBlock } as never
    const record = (content: string): SyncedBlockEntity => ({ id: 'sync-typed', content, referencedBy: [] } as never)
    let block = directive('synced', { syncId: 'sync-typed', text: 'old' })
    const onUpdate = vi.fn((_id: string, text: string) => { block = { ...block, text } })
    const props = { commands, onUpdateBlock: onUpdate, syncedBlocks: [record('old')] }
    const view = render(card(block, props))
    const editor = screen.getByText('old')
    fireEvent.focus(editor)
    editor.textContent = 'old and new'
    fireEvent.input(editor)
    await waitFor(() => { expect(onUpdate).toHaveBeenCalled() })
    view.rerender(card(block, props))
    expect(getSyncedBlockText('sync-typed')).toContain('old and new')
    view.unmount()
    const content: unknown = expect.stringContaining('old and new')
    expect(upsertSyncedBlock).toHaveBeenCalledWith(expect.objectContaining({ content }))
  })

  it('lets a stopped AI run leave the next one running', async () => {
    const first = deferred<{ readonly ok: false; readonly reason: 'aborted' }>()
    const askAi = vi.fn().mockReturnValueOnce(first.promise).mockReturnValue(new Promise(() => undefined))
    render(card(directive('ai_block', { prompt: '', output: '' }), { commands: { askAi } as never }))
    fireEvent.click(screen.getByRole('button', { name: en['block.ai.generate'] }))
    fireEvent.click(screen.getByRole('button', { name: en['block.ai.stop'] }))
    fireEvent.click(screen.getByRole('button', { name: en['block.ai.generate'] }))
    await act(async () => { first.resolve({ ok: false, reason: 'aborted' }); await first.promise })
    expect(screen.getByRole('button', { name: en['block.ai.stop'] })).toBeTruthy()
  })

  it('stays on the active tab when a later tab is removed', () => {
    const onUpdate = vi.fn()
    const tabs = ['a', 'b', 'c'].map(id => ({ id, title: id, body: '' }))
    render(card(directive('tabs', { active: 1, tabs }), { onUpdateBlock: onUpdate }))
    fireEvent.click(screen.getAllByRole('button', { name: en['block.tabs.remove'] })[2]!)
    expect(onUpdate).toHaveBeenLastCalledWith('x1', expect.stringContaining('"active":1'))
  })

  it('adds button blocks before it leaves the page', async () => {
    const order: string[] = []
    render(card(directive('button', { label: 'Go', steps: [{ action: 'open_page', payload: '', targetId: 'p2' }, { action: 'add_block', payload: 'n', targetId: '' }] }), {
      commands: { source: { getSnapshot: () => ({ templates: [] }) } } as never,
      onOpen: () => { order.push('open') },
      onInsertAfter: () => { order.push('insert') },
    }))
    fireEvent.click(screen.getByRole('button', { name: /Go/ }))
    await waitFor(() => { expect(order).toEqual(['insert', 'open']) })
  })
})

const row = (id: string, over: Partial<DbRowEntity> = {}): DbRowEntity =>
  ({ id, title: id, status: 'todo', owner: '', date: '', area: [], risk: 'low', ...over })

const nameCol: DbPropertyEntity = { id: 'name', name: 'Name', type: 'text', show: true, locked: true }

function database(over: Partial<NonNullable<DocEntity['db']>> = {}) {
  const dbDoc = doc('db-defects', {
    kind: 'db',
    title: 'Tracker',
    db: { views: [{ id: 'v-table', name: 'Table', kind: 'table' }], schema: [nameCol], rows: [row('r1'), row('r2')], ...over },
  })
  const fake = fakeStore([dbDoc])
  const commands = new DocsController(fake.store as never, { getSnapshot: () => people, subscribe: () => () => undefined })
  const element = (next: DocEntity, routedRowId?: string) => (
    <DatabaseSurface
      t={t} lang="en" now={NOW} commands={commands} doc={next} docs={[next]} people={people} onOpenDoc={vi.fn()}
      {...(routedRowId === undefined ? {} : { routedRowId })}
    />
  )
  const view = render(element(dbDoc))
  return { fake, view, dbDoc, element }
}

async function importCsv(csv: string) {
  fireEvent.click(screen.getByRole('button', { name: en['db.more'] }))
  fireEvent.click(await screen.findByText(en['db.importCsv']))
  fireEvent.change(screen.getByLabelText(en['db.csvContent']), { target: { value: csv } })
  fireEvent.click(screen.getByRole('button', { name: en['db.csvImportCount'].replace('{count}', '1') }))
}

describe('database surface', () => {
  it('imports grouped numbers and year-first dates', async () => {
    const { fake } = database({ schema: [nameCol, { id: 'date', name: 'Date', type: 'date', show: true }, { id: 'p-cost', name: 'Cost', type: 'number', show: true }] })
    await importCsv('name,cost,date\nA,"1,234.5",2026年3月5日\n')
    await waitFor(() => { expect(fake.store.act).toHaveBeenCalledWith('importDbCsv', expect.anything(), {}) })
    const [, input] = fake.store.act.mock.calls.find(call => call[0] === 'importDbCsv')!
    expect(input).toMatchObject({ rows: [{ date: '2026-03-05', values: { 'p-cost': 1234.5 } }] })
  })

  it('does not rank an empty cell below a number', () => {
    expect(matchesDbFilter(row('r'), { property: 'p-cost', op: 'lt', value: '10' })).toBe(false)
  })

  it('ignores a rule whose column was deleted', () => {
    database({ views: [{ id: 'v-table', name: 'Table', kind: 'table', filters: [{ property: 'p-gone', op: 'eq', value: 'x' }] }] })
    expect(screen.queryByText(en['db.noMatchTitle'])).toBeNull()
  })

  it('keeps typed filter text when the echo of an earlier save arrives', async () => {
    const views = (value: string) => [{ id: 'v-table', name: 'Table', kind: 'table' as const, filters: [{ property: 'name', op: 'contains' as const, value }] }]
    const { fake, view, dbDoc, element } = database({ views: views('') })
    fake.store.act.mockReturnValue(new Promise(() => undefined))
    fireEvent.click(screen.getByRole('button', { name: en['db.filter'] }))
    fireEvent.click(await screen.findByRole('menuitem', { name: en['db.filterAdvanced'] }))
    const field = await screen.findByLabelText<HTMLInputElement>(en['db.filterVal'])
    fireEvent.change(field, { target: { value: 'r' } })
    fireEvent.change(field, { target: { value: 'r1' } })
    view.rerender(element({ ...dbDoc, rev: 2, db: { ...dbDoc.db!, views: views('r') } }))
    expect(screen.getByLabelText<HTMLInputElement>(en['db.filterVal']).value).toBe('r1')
  })

  it('saves a view name on Enter and keeps the default name when it is unchanged', async () => {
    const { fake } = database()
    fireEvent.doubleClick(screen.getByRole('tab', { name: en['db.table'] }))
    fireEvent.keyDown(screen.getByLabelText(en['db.viewName']), { key: 'Enter' })
    expect(screen.queryByLabelText(en['db.viewName'])).toBeNull()
    expect(fake.store.act).not.toHaveBeenCalled()
    fireEvent.doubleClick(screen.getByRole('tab', { name: en['db.table'] }))
    fireEvent.change(screen.getByLabelText(en['db.viewName']), { target: { value: 'Mine' } })
    fireEvent.keyDown(screen.getByLabelText(en['db.viewName']), { key: 'Enter' })
    await waitFor(() => { expect(fake.store.act).toHaveBeenCalledTimes(1) })
  })

  it('writes a number typed with thousands separators', async () => {
    const { fake } = database({ schema: [nameCol, { id: 'p-cost', name: 'Cost', type: 'number', show: true }], rows: [row('r1')] })
    fireEvent.click(screen.getByRole('button', { name: /^Cost ·/ }))
    const editor = screen.getByRole('textbox', { name: 'Cost' })
    editor.textContent = '１，２００'
    fireEvent.blur(editor)
    await waitFor(() => { expect(fake.store.act).toHaveBeenCalledWith('updateDbRow', expect.objectContaining({ patch: { values: { 'p-cost': 1200 } } }), {}) })
  })

  it('never writes a property editor left open into another row', async () => {
    const schema: DbPropertyEntity[] = [nameCol, { id: 'p-memo', name: 'Memo', type: 'text', show: false }]
    const { fake, view, dbDoc, element } = database({ schema })
    view.rerender(element(dbDoc, 'r1'))
    fireEvent.click(await screen.findByRole('button', { name: /^Memo ·/ }))
    screen.getByRole('textbox', { name: 'Memo' }).textContent = 'for r1'
    view.rerender(element(dbDoc, 'r2'))
    const open = screen.queryByRole('textbox', { name: 'Memo' })
    if (open !== null) fireEvent.blur(open)
    expect(fake.store.act).not.toHaveBeenCalledWith('updateDbRow', expect.objectContaining({ rowId: 'r2' }), {})
  })

  it('fills a formula with a title holding dollar signs', () => {
    database({
      schema: [nameCol, { id: 'p-f', name: 'F', type: 'formula', show: true, options: ['<{title}>'] }],
      rows: [row('r1', { title: 'a $$ b' })],
    })
    expect(screen.getByText('<a $$ b>')).toBeTruthy()
  })

  it('normalizes X/Twitter status embeds and Bilibili BV/av embeds with autoplay disabled', () => {
    const tweet = normalizeEmbedUrl('https://x.com/orsus_ai/status/1891234567890')
    expect(tweet).toMatchObject({
      provider: 'twitter',
      embedUrl: 'https://platform.twitter.com/embed/Tweet.html?id=1891234567890&dnt=true',
    })
    const bili = normalizeEmbedUrl('https://www.bilibili.com/video/BV1xx411c7mD')
    expect(bili?.provider).toBe('bilibili')
    expect(bili?.embedUrl).toContain('bvid=BV1xx411c7mD')
    expect(bili?.embedUrl).toContain('autoplay=0')
  })

  it('evaluates Notion formulas, rollups, number formats, unique IDs, type conversions, and auto-column CSV imports', () => {
    const schema: DbPropertyEntity[] = [
      { id: 'name', name: 'Name', type: 'text', show: true },
      { id: 'p-qty', name: 'Qty', type: 'number', show: true },
      { id: 'p-price', name: 'Price', type: 'number', show: true },
      { id: 'p-rel', name: 'Tasks', type: 'relation', show: true },
      { id: 'p-roll', name: 'Total', type: 'rollup', show: true, format: JSON.stringify({ relationCol: 'p-rel', targetProp: 'p-pts', agg: 'sum' }) },
    ]
    const r = row('r-calc', {
      title: 'Order',
      status: 'progress',
      values: { 'p-qty': 3, 'p-price': 12.5, 'p-rel': ['t1', 't2'], '__uid': 7 },
    })
    expect(evaluateDbFormula('{Qty} * {Price}', r, schema, people)).toBe('37.5')
    expect(evaluateDbFormula('if({Qty} > 2, upper({Name}), "small")', r, schema, people)).toBe('ORDER')
    expect(evaluateDbFormula('{Name} - {Qty}', r, schema, people)).toBe('Order - 3')

    const linkedTarget = doc('target-db', {
      kind: 'db',
      title: 'Sprint',
      db: {
        views: [{ id: 'v1', name: 'Table', kind: 'table' }],
        schema: [{ id: 'name', name: 'Name', type: 'text', show: true }, { id: 'p-pts', name: 'Points', type: 'number', show: true }],
        rows: [row('t1', { values: { 'p-pts': 5 } }), row('t2', { values: { 'p-pts': 8 } })],
      },
    })
    expect(evaluateDbRollup(schema[4]!, r, schema, [linkedTarget])).toBe('13')
    expect(formatDbNumberText(1250, 'dollar', 'en')).toBe('$1,250.00')
    expect(formatDbNumberText(45, 'percent', 'en')).toBe('45%')
    expect(formatUniqueId(r, 0, 'BUG')).toBe('BUG-7')
    expect(convertCellForTypeChange('true', 'checkbox')).toBe(true)
    expect(convertCellForTypeChange('a, b', 'multi_select')).toEqual(['a', 'b'])

    const bundle = parseCsvBundle('Name,Amount,Paid,Due\nItem 1,42.5,true,2026-12-25\n', [{ id: 'name', name: 'Name', type: 'text', show: true }], 'Untitled', true)
    expect(bundle.addedColumns.map(c => c.type)).toEqual(['number', 'checkbox', 'date'])
    expect(bundle.rows).toHaveLength(1)
  })

  it('offers all 20 property types from the table + header button and creates rows from templates', async () => {
    const { fake } = database({
      schema: [{ id: 'name', name: 'Name', type: 'text', show: true }, { id: 'p-stage', name: 'Stage', type: 'select', show: true, options: ['Ready'] }],
      templates: [{ id: 'tpl-1', name: 'Release checklist', title: 'Release v1', values: { 'p-stage': 'Ready' } }],
    })
    fireEvent.click(screen.getByRole('button', { name: en['db.propAddCol'] }))
    const items = await screen.findAllByRole('menuitem')
    expect(items).toHaveLength(21)
    fireEvent.click(screen.getByRole('menuitem', { name: en['db.propType.unique_id'] }))
    await waitFor(() => {
      expect(fake.store.act).toHaveBeenCalledWith(
        'saveDbViews',
        expect.objectContaining({
          schema: expect.arrayContaining([expect.objectContaining({ type: 'unique_id' })]) as object,
        }),
        {},
      )
    })

    fireEvent.click(screen.getByRole('button', { name: en['db.tpl.menu'] }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Release checklist' }))
    await waitFor(() => {
      expect(fake.store.act).toHaveBeenCalledWith(
        'createDbRow',
        expect.objectContaining({ title: 'Release v1', values: { 'p-stage': 'Ready' } }),
        {},
      )
    })
  })
})
