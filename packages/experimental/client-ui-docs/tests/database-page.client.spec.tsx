/** Row placement, persisted open mode, and CSV import of the database page. */
// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DocsController } from '../src/client/controller.ts'
import { DatabaseSurface } from '../src/client/DatabaseSurface.tsx'
import { DbPage } from '../src/client/DbPage.tsx'
import { DatabaseEmbed } from '../src/client/DatabaseEmbed.tsx'
import { DatabaseImportDialog } from '../src/client/DatabaseImportDialog.tsx'
import { ChartDbView, DashboardDbView, ListDbView, TimelineDbView } from '../src/client/DatabaseViews.tsx'
import { CATEGORY_HUES } from '@moonweaveai/orsus-client-ui-primitives'
import { RowExtras } from '../src/client/RowExtras.tsx'
import { en } from '../src/client/locales.ts'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { doc, fakeStore } from './store.support.client.ts'

const t = makeTranslate(en)
const people = [{ id: 'ana', name: 'Ana', kind: 'human' as const, self: true }]
const peopleSource = { getSnapshot: () => people, subscribe: () => () => undefined }
const NOW = Date.UTC(2026, 11, 2, 12, 0, 0)

afterEach(() => { cleanup(); localStorage.clear() })

function mount(readOnly = false) {
  const dbDoc = doc('db-open', {
    kind: 'db',
    title: 'Tracker',
    db: {
      views: [{ id: 'v-table', name: 'Table', kind: 'table' }],
      schema: [{ id: 'name', name: 'Name', type: 'text', show: true, locked: true }],
      rows: [{ id: 'r1', title: 'Alpha', status: 'todo', owner: '', date: '', area: [], risk: 'low' }],
    },
  })
  const fake = fakeStore([dbDoc])
  const commands = new DocsController(fake.store as never, peopleSource)
  const view = render(
    <DatabaseSurface t={t} lang="en" now={NOW} commands={commands} doc={dbDoc} docs={[dbDoc]} people={people} onOpenDoc={vi.fn()} readOnly={readOnly} />,
  )
  return { fake, view, dbDoc, commands }
}

describe('database page', () => {
  it('opens a row in the chosen place and remembers the choice', async () => {
    const first = mount()
    fireEvent.click(screen.getAllByRole('row')[1]!)
    expect(screen.getByRole('complementary', { name: 'Alpha' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['db.peek.toCenter'] }))
    expect(await screen.findByRole('dialog', { name: 'Alpha' })).toBeTruthy()
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: en.close }))
    first.view.unmount()
    mount()
    fireEvent.click(screen.getAllByRole('row')[1]!)
    expect(await screen.findByRole('dialog', { name: 'Alpha' })).toBeTruthy()
  })

  it('imports pasted CSV once it has a title column and a data line', async () => {
    const { fake } = mount()
    fireEvent.click(screen.getByRole('button', { name: en['db.more'] }))
    fireEvent.click(await screen.findByText(en['db.importCsv']))
    const content = screen.getByLabelText(en['db.csvContent'])
    fireEvent.change(content, { target: { value: 'status\ndone' } })
    expect(screen.getByRole('button', { name: en['db.csvImportAction'] }).hasAttribute('disabled')).toBe(true)
    expect(screen.getByText(en['db.csvInvalid'])).toBeTruthy()
    fireEvent.change(content, { target: { value: 'title,status\nBeta,done' } })
    fireEvent.click(screen.getByRole('button', { name: en['db.csvImportCount'].replace('{count}', '1') }))
    await waitFor(() => { expect(fake.store.act).toHaveBeenCalledWith('importDbCsv', expect.objectContaining({ docId: 'db-open' }), {}) })
  })

  it('imports values that hold commas, quotes and line breaks as the export writes them', async () => {
    const { fake } = mount()
    fireEvent.click(screen.getByRole('button', { name: en['db.more'] }))
    fireEvent.click(await screen.findByText(en['db.importCsv']))
    fireEvent.change(screen.getByLabelText(en['db.csvContent']), { target: { value: 'Name,Note\n"Ship, ""v2""","first\nsecond, third"\n' } })
    fireEvent.click(screen.getByRole('button', { name: en['db.csvImportCount'].replace('{count}', '1') }))
    await waitFor(() => { expect(fake.store.act).toHaveBeenCalledWith('importDbCsv', expect.anything(), {}) })
    const [, input] = fake.store.act.mock.calls.find(call => call[0] === 'importDbCsv')!
    expect(input).toMatchObject({ rows: [{ title: 'Ship, "v2"', note: 'first\nsecond, third' }] })
  })

  it('offers a reader no control that writes', () => {
    const { fake } = mount(true)
    expect(screen.queryByRole('button', { name: en['db.new'] })).toBeNull()
    expect(screen.queryByRole('button', { name: en['db.newRow'] })).toBeNull()
    expect(screen.queryByRole('button', { name: en['db.addView'] })).toBeNull()
    fireEvent.keyDown(window, { key: 'n' })
    fireEvent.click(screen.getAllByRole('row')[1]!)
    const title = screen.getByRole('textbox', { name: en['db.rowTitle'] })
    expect(title.getAttribute('contenteditable')).toBe('false')
    expect(fake.store.act).not.toHaveBeenCalled()
  })

  it('puts the stored title back when the Host refuses a rename', async () => {
    const { fake, view, dbDoc, commands } = mount()
    view.unmount()
    fake.store.act.mockResolvedValue({ ok: false, reason: { key: 'doc.forbidden' } } as never)
    const report = vi.fn()
    render(<DbPage t={t} lang="en" now={NOW} commands={commands} doc={dbDoc} docs={[dbDoc]} people={people} report={report} onOpenDoc={vi.fn()} />)
    const title = screen.getByRole('textbox', { name: en['title.label'] })
    fireEvent.focus(title)
    title.textContent = 'Renamed'
    fireEvent.input(title)
    fireEvent.blur(title)
    await waitFor(() => { expect(report).toHaveBeenCalled() })
    await waitFor(() => { expect(title.textContent).toBe('Tracker') })
  })

  it("lists a row's own activity, not that of another row with its title", async () => {
    const { fake, view, commands } = mount()
    view.unmount()
    const entry = (id: string, params: Record<string, string>) =>
      ({ id, at: NOW, result: 'applied', actor: { id: 'ana', kind: 'human' }, text: { key: 'doc.db-row-updated', params } })
    fake.store.activity.mockResolvedValue({ ok: true, value: { items: [
      entry('mine', { rowId: 'r1', title: 'Old name' }),
      entry('twin', { rowId: 'r2', title: 'Alpha' }),
      entry('earlier', { title: 'Alpha' }),
    ] } } as never)
    const row = { id: 'r1', title: 'Alpha', status: 'todo' as const, owner: '', date: '', area: [], risk: 'low' as const }
    const { container } = render(<RowExtras t={t} lang="en" now={NOW} commands={commands} docId="db-open" rev={1} row={row} people={people} report={vi.fn()} />)
    await waitFor(() => { expect(container.textContent).toContain('Ana') })
    expect(container.textContent.split(en['db.act.updated'].replace('{name}', 'Ana'))).toHaveLength(3)
  })

  it('filters by several statuses from the menu and saves one condition', async () => {
    const { fake } = mount()
    fireEvent.click(screen.getByRole('button', { name: en['db.filter'] }))
    fireEvent.click(await screen.findByRole('menuitemcheckbox', { name: en['db.status.blocked'] }))
    if (screen.queryByRole('menu') === null) fireEvent.click(screen.getByRole('button', { name: en['db.filter'] }))
    fireEvent.click(await screen.findByRole('menuitemcheckbox', { name: en['db.status.review'] }))
    await waitFor(() => { expect(fake.store.act).toHaveBeenCalledTimes(2) })
    expect(fake.store.act.mock.calls[1]![1]).toMatchObject({ views: [{ filters: [{ property: 'status', op: 'in', value: ['blocked', 'review'] }] }] })
    expect(screen.getByText(en['db.noMatchTitle'])).toBeTruthy()
  })

  it('keeps an embedded database read-only until its own access is known, and while it is view only', async () => {
    const { view, dbDoc, commands, fake } = mount()
    view.unmount()
    fake.store.read.mockResolvedValue({ ok: true, value: { ...dbDoc, access: 'view' } } as never)
    render(<DatabaseSurface t={t} lang="en" now={NOW} commands={commands} doc={dbDoc} docs={[dbDoc]} people={people} onOpenDoc={vi.fn()} embedded />)
    expect(screen.queryByRole('button', { name: en['db.new'] })).toBeNull()
    await waitFor(() => { expect(fake.store.read).toHaveBeenCalledWith('doc', 'db-open') })
    expect(screen.queryByRole('button', { name: en['db.new'] })).toBeNull()
  })

  it('shows a row of an embedded database beside its page, and in the middle of that page panel on request', async () => {
    const { view, dbDoc, commands } = mount()
    view.unmount()
    commands.toggleComments()
    render(
      <main>
        <div data-doc-page="" data-testid="page">
          <DatabaseSurface t={t} lang="en" now={NOW} commands={commands} doc={dbDoc} docs={[dbDoc]} people={people} onOpenDoc={vi.fn()} embedded readOnly />
        </div>
      </main>,
    )
    const title = dbDoc.db?.rows[0]?.title ?? ''
    fireEvent.click(screen.getByText(title))
    const beside = await screen.findByRole('complementary', { name: title })
    expect(beside.parentElement).toBe(screen.getByTestId('page'))
    expect(commands.ui.getSnapshot().commentsOpen).toBe(false)
    fireEvent.click(within(beside).getByRole('button', { name: en['db.peek.toCenter'] }))
    const middle = await screen.findByRole('dialog', { name: title })
    expect(screen.getByRole('main').contains(middle)).toBe(true)
    fireEvent.click(within(middle).getByRole('button', { name: en['db.peek.toSide'] }))
    expect(await screen.findByRole('complementary', { name: title })).toBeTruthy()
    expect(screen.queryByRole('dialog', { name: title })).toBeNull()
  })

  it('opens a routed row from its hash id and copies #/docs/<db>/row/<row> without creating a page', async () => {
    const dbDoc = doc('db-routed', {
      kind: 'db',
      title: 'Tracker',
      db: {
        views: [{ id: 'v-table', name: 'Table', kind: 'table' }],
        schema: [{ id: 'name', name: 'Name', type: 'text', show: true, locked: true }],
        rows: [{ id: 'r1', title: 'Alpha', status: 'todo', owner: '', date: '', area: [], risk: 'low' }],
      },
    })
    const fake = fakeStore([dbDoc])
    const commands = new DocsController(fake.store as never, peopleSource)
    commands.openOrQueue('db-routed', 'r1')
    const writeText = vi.fn(() => Promise.resolve())
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    render(
      <DatabaseSurface t={t} lang="en" now={NOW} commands={commands} doc={dbDoc} docs={[dbDoc]} people={people}
        onOpenDoc={vi.fn()} routedRowId="r1" />,
    )
    expect(await screen.findByRole('complementary', { name: 'Alpha' })).toBeTruthy()
    expect(commands.ui.getSnapshot().pendingRow).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Detail options' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Copy link' }))
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith(`${window.location.origin}${window.location.pathname}#/docs/db-routed/row/r1`)
    })
    expect(fake.store.act).not.toHaveBeenCalledWith('openDbRowPage', expect.anything(), expect.anything())
  })

  it('says so when the address names a row the database does not have', () => {
    const dbDoc = doc('db-gone', { kind: 'db', title: 'Tracker', db: { views: [], schema: [], rows: [] } })
    const fake = fakeStore([dbDoc])
    const report = vi.fn()
    render(
      <DatabaseSurface t={t} lang="en" now={NOW} commands={new DocsController(fake.store as never, peopleSource)} doc={dbDoc}
        docs={[dbDoc]} people={people} report={report} onOpenDoc={vi.fn()} routedRowId="nope" />,
    )
    expect(report).toHaveBeenCalledWith({ ok: false, key: 'reason.doc.not-found' })
    expect(screen.queryByRole('complementary')).toBeNull()
  })
})

describe('CSV import dialog', () => {
  const chooser = () => screen.getByLabelText<HTMLInputElement>(en['db.csvFile'], { selector: 'input' })

  it('reads a chosen file into the text, and says when it cannot be read', async () => {
    const onImport = vi.fn()
    render(<DatabaseImportDialog t={t} parse={text => text.split('\n').slice(1)} onImport={onImport} onClose={vi.fn()} />)
    expect(document.activeElement).toBe(screen.getByRole('button', { name: en['db.csvFile'] }))
    const opened = vi.spyOn(chooser(), 'click')
    fireEvent.click(screen.getByRole('button', { name: en['db.csvFile'] }))
    expect(opened).toHaveBeenCalled()
    fireEvent.change(chooser(), { target: { files: [] } })
    fireEvent.change(chooser(), { target: { files: [
      Object.assign(new File(['x'], 'gone.csv'), { text: () => Promise.reject(new Error('gone')) }),
    ] } })
    expect(await screen.findByText(en['db.csvUnreadable'])).toBeTruthy()
    fireEvent.change(chooser(), { target: { files: [new File(['Name\nBeta'], 'rows.csv')] } })
    fireEvent.click(await screen.findByRole('button', { name: en['db.csvImportCount'].replace('{count}', '1') }))
    expect(onImport).toHaveBeenCalledWith(['Beta'])
  })
})

describe('embedded database card', () => {
  it('lists finished rows too while a filter is set, without saying that it hides them', () => {
    const rows = [{ id: 'r1', title: 'Shipped', status: 'done' as const, owner: '', date: '', area: [], risk: 'low' as const }]
    const card = (filtered: boolean) => (
      <DatabaseEmbed t={t} title="Tracker" rows={rows} filtered={filtered} views={[]} view="table" viewName={() => ''}
        personOf={() => undefined} statusBadge={status => status} formatDate={iso => iso}
        onView={vi.fn()} onRow={vi.fn()} onOpen={vi.fn()} />
    )
    const view = render(card(true))
    expect(screen.getByText('Shipped')).toBeTruthy()
    expect(screen.queryByText(en['db.embed.notDone'])).toBeNull()
    view.rerender(card(false))
    expect(screen.queryByText('Shipped')).toBeNull()
  })
})

describe('list view', () => {
  it('adds a row from the line under the list', async () => {
    const run = vi.fn()
    render(<ListDbView t={t} lang="en" now={NOW} rows={[]} schema={[]} people={[]} renderStatusBadge={() => null}
      onSelectRow={vi.fn()} onOpenRowPage={vi.fn()} onAddRow={run} />)
    fireEvent.click(screen.getByRole('button', { name: en['db.newRow'] }))
    expect(run).toHaveBeenCalledOnce()
  })
})

describe('a row menu opened while the page loads', () => {
  it('gains the writing entries when the page finishes loading', async () => {
    const { view, dbDoc, commands } = mount(true)
    fireEvent.click(screen.getByRole('button', { name: en['db.rowActions'] }))
    expect(screen.queryByRole('menuitem', { name: en['db.delRow'] })).toBeNull()
    view.rerender(<DatabaseSurface t={t} lang="en" now={NOW} commands={commands} doc={dbDoc} docs={[dbDoc]} people={people} onOpenDoc={vi.fn()} readOnly={false} />)
    expect(await screen.findByRole('menuitem', { name: en['db.delRow'] })).toBeTruthy()
  })
})

describe('dashboard, chart hues, and true-length timeline bars', () => {
  const rows = [
    { id: 'r1', title: 'One-day task', status: 'done' as const, owner: 'ana', date: '2026-12-02', endDate: '2026-12-02', area: ['UI'], risk: 'low' as const },
    { id: 'r2', title: 'Week sprint', status: 'progress' as const, owner: 'ana', date: '2026-12-03', endDate: '2026-12-09', area: ['Core'], risk: 'high' as const },
    { id: 'r3', title: 'Far future', status: 'todo' as const, owner: '', date: '2027-06-15', endDate: '2027-06-20', area: ['Ops'], risk: 'medium' as const },
  ]
  const schema = [
    { id: 'name', name: 'Name', type: 'text' as const, show: true, locked: true },
    { id: 'status', name: 'Status', type: 'select' as const, show: true },
    { id: 'owner', name: 'Owner', type: 'person' as const, show: true },
    { id: 'date', name: 'Date', type: 'date' as const, show: true },
  ]

  const shared = {
    t,
    lang: 'en',
    now: NOW,
    rows,
    schema,
    people,
    renderStatusBadge: (status: string) => status,
    onSelectRow: vi.fn(),
    onOpenRowPage: vi.fn(),
    onAddRow: vi.fn(),
  }

  it('renders dashboard StatCard, SplitBar, RankBars, ProgressTrack, and TrendChart with percent shown once', () => {
    const { container } = render(<DashboardDbView {...shared} />)
    expect(screen.getByText(en['db.dash.total'])).toBeTruthy()
    expect(screen.getByText('1 of 3 done')).toBeTruthy()
    expect(screen.getByRole('figure', { name: en['db.dash.breakdown'] })).toBeTruthy()
    expect(screen.getByRole('list', { name: en['db.dash.byOwner'] })).toBeTruthy()
    expect(screen.getByRole('img', { name: en['db.dash.timeline'] })).toBeTruthy()
    const breakdownCard = screen.getByRole('figure', { name: en['db.dash.breakdown'] })
    const matches = (breakdownCard.textContent ?? '').match(/33%/g) ?? []
    expect(matches).toHaveLength(3)
    expect(container.querySelector('[role="progressbar"]')?.getAttribute('aria-valuetext')).toBe('1 of 3 done')
  })

  it('uses CATEGORY_HUES in fixed order on multi-group donut charts without duplicate percent labels', () => {
    const { container } = render(
      <ChartDbView
        {...shared}
        kind="chart_donut"
        chartConfig={{ type: 'donut', xProperty: 'status', aggregation: 'count' }}
        onChartConfigChange={vi.fn()}
      />,
    )
    const arcs = Array.from(container.querySelectorAll('svg circle[stroke]')).slice(1)
    expect(arcs).toHaveLength(3)
    expect(arcs[0]?.getAttribute('stroke')).toBe(`var(--dsw-cat-${CATEGORY_HUES[0]})`)
    expect(arcs[1]?.getAttribute('stroke')).toBe(`var(--dsw-cat-${CATEGORY_HUES[1]})`)
    expect(arcs[2]?.getAttribute('stroke')).toBe(`var(--dsw-cat-${CATEGORY_HUES[2]})`)
  })

  it('draws timeline bars at true proportional width and omits out-of-window bars until scrolled into view', () => {
    const { container } = render(<TimelineDbView {...shared} />)
    const bar1 = container.querySelector<HTMLElement>('[data-timeline-bar="r1"]')
    const bar2 = container.querySelector<HTMLElement>('[data-timeline-bar="r2"]')
    const bar3 = container.querySelector<HTMLElement>('[data-timeline-bar="r3"]')
    expect(bar1).toBeTruthy()
    expect(bar2).toBeTruthy()
    expect(bar3).toBeNull()

    const oneDayPct = (1 / 35) * 100
    const sevenDayPct = (7 / 35) * 100
    expect(Math.abs(Number.parseFloat(bar1!.style.width) - oneDayPct)).toBeLessThan(0.2)
    expect(Math.abs(Number.parseFloat(bar2!.style.width) - sevenDayPct)).toBeLessThan(0.2)
  })

  it('moves a timeline bar by calendar days across the autumn clock change', () => {
    vi.stubEnv('TZ', 'Europe/Berlin')
    try {
      // Without a clock change inside the drag the dates below would not depend on calendar arithmetic.
      expect(new Date(2026, 9, 24, 12).getTimezoneOffset()).not.toBe(new Date(2026, 9, 26, 12).getTimezoneOffset())
      const onPatchRow = vi.fn()
      const { container } = render(
        <TimelineDbView
          {...shared}
          now={new Date(2026, 9, 20, 12).getTime()}
          rows={[{ ...rows[0]!, date: '2026-10-20', endDate: '2026-10-21' }]}
          onPatchRow={onPatchRow}
        />,
      )
      const track = container.querySelector<HTMLElement>('[data-timeline-track]')!
      // Ten pixels per day of the 35-day window.
      vi.spyOn(track, 'getBoundingClientRect').mockReturnValue({ width: 350 } as DOMRect)
      fireEvent.pointerDown(container.querySelector('[data-timeline-bar]')!, { clientX: 0 })
      fireEvent(window, new MouseEvent('pointermove', { clientX: 100 }))
      fireEvent(window, new MouseEvent('pointerup'))
      expect(onPatchRow).toHaveBeenCalledWith(rows[0]!.id, { date: '2026-10-30', endDate: '2026-10-31' })
    } finally {
      vi.unstubAllEnvs()
    }
  })
})
