// @vitest-environment jsdom
/** Dashboard authoring, sharing, Trash, summary drafting, and list previews through the Remote port. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/dsh-client-test-runtime'
import { RemoteError, type RemoteResult } from '@moonweaveai/dsh-typert-protocol'
import { DashboardCard, Dashboards, type DashboardsProps } from '../src/dashboards/Dashboards.tsx'
import { en } from '../src/dashboards/locales.ts'
import type { DashboardsPort } from '../src/dashboards/port.ts'
import type { DashboardCardView, DashboardPageSummary, DashboardView } from '../src/dashboards/types.ts'
import { port, summary } from './support.client.ts'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const t = makeTranslate(en)
const page: DashboardPageSummary = { ...summary(), shared: false }
const countCard: DashboardCardView = { id: 'count', title: 'Count', kind: 'metric', value: 4, status: 'ok' }
const listCard: DashboardCardView = { id: 'list', title: 'List', kind: 'task-list', tasks: [], truncated: false }
const summaryCard: DashboardCardView = {
  id: 'sum', title: 'Summary', kind: 'agent-summary', body: 'Old words', authorId: 'a',
  generatedAt: '2026-01-02T03:04:05.006Z', sources: [],
}

const detail = (patch: Partial<DashboardView> = {}): DashboardView =>
  ({ page, cards: [countCard, listCard], canEdit: true, ...patch })
const ok = <T,>(value: T): RemoteResult<T> => ({ ok: true, value })
const refused = (code: 'dashboard/conflict' | 'dashboard/forbidden'): RemoteResult<never> =>
  ({ ok: false, error: code === 'dashboard/conflict' ? new RemoteError(code, 'private', {}) : new RemoteError(code, 'private', { reason: 'x' }) })

function editingPort(shown: DashboardView = detail()) {
  const scripted = {
    ...port(),
    edit: vi.fn<NonNullable<DashboardsPort['edit']>>(async () => ok(shown)),
    setTrashed: vi.fn<NonNullable<DashboardsPort['setTrashed']>>(async () => ok({ ...page, headRevisionId: 'stored-head' })),
  }
  scripted.list.mockResolvedValue(ok([page]))
  scripted.get.mockResolvedValue(ok(shown))
  return scripted
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}

async function open(scripted: DashboardsPort, props: Partial<DashboardsProps> = {}) {
  const rendered = render(<Dashboards port={scripted} t={t} {...props} />)
  fireEvent.click(await screen.findByRole('button', { name: /Operations/ }))
  await screen.findByRole('heading', { level: 1, name: 'Operations' })
  return rendered
}

const press = (name: string): void => { fireEvent.click(screen.getByRole('button', { name })) }
const menu = (item: string): void => {
  press(en.more)
  fireEvent.click(screen.getByRole('menuitem', { name: item }))
}
const dialog = (name: string) => within(screen.getByRole('dialog', { name }))
const closeDialog = (name: string, label: string = en.cancel): void => {
  const [close] = dialog(name).getAllByRole('button', { name: label })
  fireEvent.click(close as HTMLElement)
}
const lastEdit = (scripted: ReturnType<typeof editingPort>) => scripted.edit.mock.calls.at(-1)?.[0]

describe('dashboard list', () => {
  it('previews chart values and describes each page', async () => {
    const scripted = port()
    scripted.list.mockResolvedValue(ok([
      { ...summary('bars', 'Bars'), shared: true, summary: 'Weekly view', cardKinds: ['bar', 'bar', 'metric'], preview: { kind: 'bar', values: [1, 2] } },
      { ...summary('pie', 'Shares'), cardKinds: ['pie'], preview: { kind: 'pie', values: [1, 3] } },
      { ...summary('line', 'Trend'), preview: { kind: 'line', values: [2, 4] } },
      { ...summary('dot', 'Dot'), preview: { kind: 'line', values: [2] } },
      { ...summary('none', 'Unfilled'), preview: { kind: 'pie', values: [0] } },
    ]))
    render(<Dashboards port={scripted} t={t} />)
    const tile = await screen.findByRole('button', { name: /Bars/ })
    expect(screen.getByText(en['list.count'].replace('{count}', '5'))).toBeDefined()
    expect(within(tile).getByText(en['share.shared'])).toBeDefined()
    expect(within(tile).getByText('Weekly view')).toBeDefined()
    expect(within(tile).getAllByText(en['kind.bar'])).toHaveLength(1)
    expect(within(tile).getByText(en['list.cards'].replace('{count}', '3'))).toBeDefined()
    expect(tile.querySelectorAll('[style*="height"]')).toHaveLength(2)
    const pie = screen.getByRole('button', { name: /Shares/ })
    expect(within(pie).getByText(en['list.cards.one'])).toBeDefined()
    expect(pie.querySelector('[style*="conic-gradient"]')).not.toBeNull()
    expect(screen.getByRole('button', { name: /Trend/ }).querySelector('polyline')).not.toBeNull()
    expect(screen.getByRole('button', { name: /Dot/ }).querySelector('circle')).not.toBeNull()
    expect(screen.getByRole('button', { name: /Unfilled/ }).querySelector('[style*="conic-gradient"]')).toBeNull()
  })

  it('names the open dashboard in the breadcrumb and lets the breadcrumb close it', async () => {
    const scripted = editingPort()
    const disposed = vi.fn()
    let close: (() => void) | undefined
    const onShowDashboard = vi.fn((crumb: { close: () => void }) => { close = crumb.close; return disposed })
    render(<Dashboards port={scripted} t={t} onShowDashboard={onShowDashboard} returnDashboardId={() => page.id} />)
    await screen.findByRole('heading', { level: 1, name: 'Operations' })
    expect(onShowDashboard).toHaveBeenLastCalledWith(expect.objectContaining({ id: page.id, label: 'Operations' }))
    act(() => { close?.() })
    await screen.findByRole('heading', { level: 1, name: en.panel })
    expect(disposed).toHaveBeenCalled()
  })

  it('keeps the creation dialog while the write is pending and clears it once cancelled', async () => {
    const scripted = editingPort()
    const pending = deferred<RemoteResult<DashboardPageSummary>>()
    scripted.create.mockReturnValueOnce(pending.promise)
    render(<Dashboards port={scripted} t={t} />)
    fireEvent.click(await screen.findByRole('button', { name: en.new }))
    fireEvent.change(dialog(en.new).getByRole('textbox'), { target: { value: 'Next' } })
    press(en.create)
    closeDialog(en.new)
    expect(screen.getByRole('dialog', { name: en.new })).toBeDefined()
    await act(async () => { pending.resolve(refused('dashboard/conflict')) })
    expect(dialog(en.new).getByRole('alert').textContent).toBe(en['error.conflict'])
    closeDialog(en.new)
    expect(screen.queryByRole('dialog', { name: en.new })).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
    press(en.new)
    expect(dialog(en.new).getByRole<HTMLInputElement>('textbox').value).toBe('')
  })
})

describe('card editor', () => {
  const kinds: readonly [string, string | undefined, string | undefined, Record<string, unknown>][] = [
    [en['kind.metric'], 'status', 'running', { kind: 'metric', source: { kind: 'tasks', status: 'running' } }],
    [en['kind.metric'], 'status', '', { kind: 'metric', source: { kind: 'tasks' } }],
    [en['kind.line'], 'source', 'goal-history', { kind: 'line', source: 'goal-history' }],
    [en['kind.line'], 'source', 'objectives', { kind: 'line', source: 'objectives' }],
    [en['kind.bar'], 'source', 'task-status', { kind: 'bar', source: 'task-status' }],
    [en['kind.pie'], 'source', 'objectives', { kind: 'pie', source: 'objectives' }],
    [en['kind.burndown'], undefined, undefined, { kind: 'burndown' }],
    [en['kind.workload'], undefined, undefined, { kind: 'workload' }],
  ]

  it.each(kinds)('adds a %s card with %s=%s', async (label, field, value, card) => {
    const scripted = editingPort()
    await open(scripted)
    press(en['card.add'])
    const editor = dialog(en['card.add'])
    fireEvent.click(editor.getByRole('radio', { name: label }))
    if (field !== undefined) {
      const select = screen.getByRole('dialog').querySelector<HTMLSelectElement>(`select[name="${field}"]`)
      fireEvent.change(select as HTMLSelectElement, { target: { value } })
    }
    fireEvent.change(editor.getByRole('textbox'), { target: { value: '  Named  ' } })
    fireEvent.click(editor.getByRole('button', { name: en['card.add'] }))
    await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
    expect(lastEdit(scripted)).toMatchObject({ pageId: page.id, expectedHeadId: page.headRevisionId, edit: { kind: 'add', card: { ...card, title: 'Named' } } })
  })

  it('ignores a blank title, shows a refusal, and stays open while the write is pending', async () => {
    const scripted = editingPort()
    await open(scripted)
    press(en['card.add'])
    const form = screen.getByRole('dialog').querySelector('form') as HTMLFormElement
    fireEvent.submit(form)
    expect(scripted.edit).not.toHaveBeenCalled()
    const pending = deferred<RemoteResult<DashboardView>>()
    scripted.edit.mockReturnValueOnce(pending.promise)
    fireEvent.change(within(form).getByRole('textbox'), { target: { value: 'Card' } })
    fireEvent.submit(form)
    fireEvent.submit(form)
    closeDialog(en['card.add'])
    expect(screen.getByRole('dialog', { name: en['card.add'] })).toBeDefined()
    expect(scripted.edit).toHaveBeenCalledTimes(1)
    await act(async () => { pending.resolve(refused('dashboard/conflict')) })
    expect(dialog(en['card.add']).getByRole('alert').textContent).toBe(en['error.conflict'])
    closeDialog(en['card.add'])
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('moves and removes cards while arranging', async () => {
    const scripted = editingPort()
    await open(scripted)
    menu(en.arrange)
    const earlier = screen.getAllByRole<HTMLButtonElement>('button', { name: en['card.earlier'] })
    const later = screen.getAllByRole<HTMLButtonElement>('button', { name: en['card.later'] })
    expect([earlier[0]?.disabled, earlier[1]?.disabled, later[0]?.disabled, later[1]?.disabled]).toEqual([true, false, false, true])
    for (const [button, operation] of [
      [earlier[1], { kind: 'move', cardId: 'list', direction: 'earlier' }],
      [later[0], { kind: 'move', cardId: 'count', direction: 'later' }],
      [screen.getAllByRole('button', { name: en['card.remove'] })[0], { kind: 'remove', cardId: 'count' }],
    ] as const) {
      await act(async () => { fireEvent.click(button as HTMLElement) })
      expect(lastEdit(scripted)?.edit).toEqual(operation)
    }
    press(en.more)
    expect(screen.queryByRole('menuitem', { name: en.arrange })).toBeNull()
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
    press(en['arrange.done'])
    expect(screen.queryByRole('button', { name: en['card.earlier'] })).toBeNull()
  })

  it('offers no authoring to a reader and says an empty dashboard has no cards', async () => {
    const scripted = editingPort(detail({ canEdit: false, cards: [] }))
    await open(scripted)
    expect(screen.getByText(en['card.empty'])).toBeDefined()
    expect(screen.getByText(en['summary.empty'])).toBeDefined()
    for (const name of [en['card.add'], en['summary.write'], en.more]) {
      expect(screen.queryByRole('button', { name })).toBeNull()
    }
  })

  it('leaves a shared reference to a reader without a sharing switch', async () => {
    const scripted = editingPort(detail({ canEdit: false, reference: 'dsh://dash' }))
    await open(scripted)
    menu(en.share)
    expect(screen.getByRole('dialog').textContent).toContain(en['share.viewScope'])
    expect(screen.queryByRole('switch')).toBeNull()
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: en['share.reference'] }).value).toBe('dsh://dash')
  })
})

describe('summary editor', () => {
  const body = () => screen.getByRole('dialog').querySelector('textarea') as HTMLTextAreaElement
  const submit = (): void => { fireEvent.submit(body().closest('form') as HTMLFormElement) }

  it('creates the first summary from trimmed text and ignores blank text', async () => {
    const scripted = editingPort()
    await open(scripted)
    press(en['summary.write'])
    fireEvent.change(body(), { target: { value: '   ' } })
    submit()
    expect(scripted.edit).not.toHaveBeenCalled()
    fireEvent.change(body(), { target: { value: '  Stable week  ' } })
    await act(async () => { submit() })
    expect(lastEdit(scripted)?.edit).toMatchObject({ kind: 'create-summary', title: en['summary.body'], body: 'Stable week' })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('rewrites an existing summary, keeping the editor open on a pending or refused write', async () => {
    const scripted = editingPort(detail({ cards: [summaryCard] }))
    await open(scripted)
    press(en['summary.edit'])
    expect(body().value).toBe('Old words')
    const pending = deferred<RemoteResult<DashboardView>>()
    scripted.edit.mockReturnValueOnce(pending.promise)
    fireEvent.change(body(), { target: { value: 'New words' } })
    submit()
    closeDialog(en['summary.edit'])
    expect(screen.getByRole('dialog')).toBeDefined()
    await act(async () => { pending.resolve(refused('dashboard/conflict')) })
    expect(lastEdit(scripted)?.edit).toEqual({ kind: 'rewrite', cardId: 'sum', body: 'New words' })
    expect(dialog(en['summary.edit']).getByRole('alert').textContent).toBe(en['error.conflict'])
    closeDialog(en['summary.edit'])
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('opens a draft prompt that carries the freshly read card facts', async () => {
    const scripted = editingPort()
    const openSummaryDraft = vi.fn(() => true)
    await open(scripted, { openSummaryDraft })
    press(en['summary.write'])
    await act(async () => { press(en['summary.draft']) })
    expect(openSummaryDraft).toHaveBeenCalledWith(page.id, 'Operations', expect.stringContaining('"title":"Count"'))
    expect(dialog(en['summary.write']).queryByRole('alert')).toBeNull()
  })

  it.each([
    ['the head moved', detail({ page: { ...page, headRevisionId: 'newer' } }), true, en['error.conflict']],
    ['edit access was withdrawn', detail({ canEdit: false }), true, en['error.conflict']],
    ['no card has data', detail({ cards: [] }), true, en['summary.noSources']],
    ['the Session cannot open', detail(), false, en['error.transport']],
  ])('refuses a draft when %s', async (_label, fresh, opens, message) => {
    const scripted = editingPort()
    const openSummaryDraft = vi.fn(() => opens)
    await open(scripted, { openSummaryDraft })
    press(en['summary.write'])
    scripted.get.mockResolvedValueOnce(ok(fresh))
    await act(async () => { press(en['summary.draft']) })
    expect(dialog(en['summary.write']).getByRole('alert').textContent).toBe(message)
    expect(openSummaryDraft).toHaveBeenCalledTimes(opens ? 0 : 1)
  })

  it('reports a rejected draft read as a transport failure', async () => {
    const scripted = editingPort()
    await open(scripted, { openSummaryDraft: () => true })
    press(en['summary.write'])
    scripted.get.mockRejectedValueOnce(new Error('socket'))
    await act(async () => { press(en['summary.draft']) })
    expect(dialog(en['summary.write']).getByRole('alert').textContent).toBe(en['error.transport'])
  })
})

describe('moving a dashboard to Trash', () => {
  async function hold(): Promise<void> {
    vi.useFakeTimers()
    fireEvent.keyDown(dialog(en.delete).getByRole('button', { name: en.delete }), { key: 'Enter' })
    await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
    vi.useRealTimers()
  }

  it('trashes at the shown head, then restores from the undo notice', async () => {
    const scripted = editingPort()
    await open(scripted)
    menu(en.delete)
    await hold()
    expect(scripted.setTrashed.mock.calls[0]?.[0]).toEqual({ pageId: page.id, expectedHeadId: page.headRevisionId, trashed: true })
    await screen.findByRole('heading', { level: 1, name: en.panel })
    expect(screen.getByText(en['delete.done'])).toBeDefined()
    await act(async () => { press(en.undo) })
    expect(scripted.setTrashed.mock.calls[1]?.[0]).toEqual({ pageId: page.id, expectedHeadId: 'stored-head', trashed: false })
    await screen.findByRole('heading', { level: 1, name: 'Operations' })
  })

  it('dismisses the undo notice after it expires', async () => {
    const scripted = editingPort()
    await open(scripted)
    menu(en.delete)
    vi.useFakeTimers()
    fireEvent.keyDown(dialog(en.delete).getByRole('button', { name: en.delete }), { key: 'Enter' })
    await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000) })
    expect(screen.queryByText(en['delete.done'])).toBeNull()
  })

  it('leaves the undo notice to an owner that captures the receipt', async () => {
    const scripted = editingPort()
    const onSetTrashed = vi.fn<NonNullable<DashboardsPort['setTrashed']>>(async () => ok(page))
    await open(scripted, { onSetTrashed })
    menu(en.delete)
    await hold()
    expect(onSetTrashed).toHaveBeenCalledOnce()
    expect(scripted.setTrashed).not.toHaveBeenCalled()
    await screen.findByRole('heading', { level: 1, name: en.panel })
    expect(screen.queryByText(en['delete.done'])).toBeNull()
  })

  it('keeps the confirmation open while pending and after a refusal, and can cancel it', async () => {
    const scripted = editingPort()
    const pending = deferred<RemoteResult<DashboardPageSummary>>()
    scripted.setTrashed.mockReturnValueOnce(pending.promise)
    await open(scripted)
    menu(en.delete)
    await hold()
    closeDialog(en.delete)
    expect(screen.getByRole('dialog')).toBeDefined()
    await act(async () => { pending.resolve(refused('dashboard/forbidden')) })
    expect(dialog(en.delete).getByRole('alert').textContent).toBe(en['error.forbidden'])
    closeDialog(en.delete)
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

describe('sharing', () => {
  const reference = 'dsh://dashboard/dash'

  it('changes visibility through the owning share operation and reports the copy outcome', async () => {
    const scripted = editingPort(detail({ canShare: true, reference }))
    const onShareClosed = vi.fn()
    const onSetSharing = vi.fn<NonNullable<DashboardsPort['edit']>>(async () =>
      ok(detail({ page: { ...page, shared: true }, canShare: true, reference })))
    const writeText = vi.fn<(text: string) => Promise<void>>().mockResolvedValueOnce().mockRejectedValueOnce(new Error('denied'))
    vi.stubGlobal('navigator', Object.assign(Object.create(navigator) as Navigator, { clipboard: undefined }))
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    await open(scripted, { onSetSharing, onShareClosed })
    menu(en.share)
    expect(screen.getByRole('dialog').textContent).toContain(en['share.scope'])
    await act(async () => { fireEvent.click(screen.getByRole('switch', { name: en['share.switch'] })) })
    expect(onSetSharing.mock.calls[0]?.[0].edit).toEqual({ kind: 'set-sharing', shared: true, expectedShared: false })
    expect(scripted.edit).not.toHaveBeenCalled()
    expect(screen.getByRole('switch').getAttribute('aria-checked')).toBe('true')
    const input = screen.getByRole<HTMLInputElement>('textbox', { name: en['share.reference'] })
    fireEvent.focus(input)
    expect(input.selectionEnd).toBe(reference.length)
    await act(async () => { press(en['share.copy']) })
    expect(writeText).toHaveBeenCalledWith(reference)
    expect(screen.getByRole('status').textContent).toBe(en['share.copied'])
    await act(async () => { press(en['share.copy']) })
    expect(screen.getByRole('alert').textContent).toBe(en['share.copyFailed'])
    press(en['share.done'])
    expect(onShareClosed).toHaveBeenCalledOnce()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('stays open while the change is pending and shows its refusal', async () => {
    const scripted = editingPort(detail({ canShare: true, page: { ...page, shared: true } }))
    const pending = deferred<RemoteResult<DashboardView>>()
    scripted.edit.mockReturnValueOnce(pending.promise)
    const onShareClosed = vi.fn()
    await open(scripted, { onShareClosed })
    menu(en.share)
    fireEvent.click(screen.getByRole('switch'))
    closeDialog(en['share.title'], en['share.close'])
    expect(onShareClosed).not.toHaveBeenCalled()
    await act(async () => { pending.resolve(refused('dashboard/conflict')) })
    expect(lastEdit(scripted)?.edit).toEqual({ kind: 'set-sharing', shared: false, expectedShared: true })
    expect(dialog(en['share.title']).getByRole('alert').textContent).toBe(en['error.conflict'])
    expect(screen.queryByRole('textbox')).toBeNull()
  })

  it('reopens the dialog for the dashboard an access refresh returns to', async () => {
    const scripted = editingPort(detail({ canShare: true }))
    render(<Dashboards port={scripted} t={t} reopenShare returnDashboardId={() => page.id} />)
    expect(await screen.findByRole('dialog', { name: en['share.title'] })).toBeDefined()
  })
})

describe('writes across access changes', () => {
  it.each(['resolves', 'rejects'] as const)('discards a write that %s after the access signal aborts', async (outcome) => {
    const scripted = editingPort()
    const pending = deferred<RemoteResult<DashboardView>>()
    scripted.edit.mockReturnValueOnce(pending.promise)
    const access = new AbortController()
    await open(scripted, { accessSignal: access.signal })
    menu(en.arrange)
    fireEvent.click(screen.getAllByRole('button', { name: en['card.remove'] })[0] as HTMLElement)
    act(() => { access.abort() })
    await act(async () => {
      if (outcome === 'resolves') pending.resolve(ok(detail({ cards: [] })))
      else pending.reject(new Error('gone'))
    })
    expect(screen.getByText('Count')).toBeDefined()
    expect(screen.queryByRole('alert')).toBeNull()
    await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: en['card.remove'] })[0] as HTMLElement) })
    expect(scripted.edit).toHaveBeenCalledTimes(1)
  })
})

describe('a write that outlives its page', () => {
  it('leaves a withdrawn page withdrawn when the edit lands after access is lost', async () => {
    const other = summary('other', 'Other')
    const scripted = editingPort()
    scripted.list.mockResolvedValue(ok([page, other]))
    const pending = deferred<RemoteResult<DashboardView>>()
    scripted.edit.mockResolvedValueOnce(ok(detail({ page: { ...page, title: 'Renamed' } }))).mockReturnValueOnce(pending.promise)
    let close: (() => void) | undefined
    render(<Dashboards port={scripted} t={t} onShowDashboard={(crumb) => { close = crumb.close; return () => {} }} />)
    fireEvent.click(await screen.findByRole('button', { name: /Operations/ }))
    await screen.findByRole('heading', { level: 1, name: 'Operations' })
    menu(en.arrange)
    const remove = (): HTMLElement => screen.getAllByRole('button', { name: en['card.remove'] })[0] as HTMLElement
    await act(async () => { fireEvent.click(remove()) })
    await screen.findByRole('heading', { level: 1, name: 'Renamed' })
    fireEvent.click(remove())
    scripted.list.mockResolvedValue(refused('dashboard/forbidden'))
    await act(async () => { close?.() })
    await act(async () => { pending.resolve(ok(detail())) })
    expect(screen.getByRole('alert').textContent).toBe(en['error.forbidden'])
    expect(screen.queryByRole('button', { name: /Other/ })).toBeNull()
  })
})

describe('chart cards', () => {
  const history = (points: readonly { label: string; value: number; at?: number }[], truncated = false): DashboardCardView =>
    ({ id: 'history', title: 'History', kind: 'line', source: 'goal-history', status: 'ok', truncated, points })

  it('states that no goal check-in was observed', () => {
    render(<DashboardCard card={history([{ label: 'unmeasured', value: 3 }])} t={t} />)
    expect(screen.getByText(en['chart.historyEmpty'])).toBeDefined()
    expect(screen.queryByRole('img')).toBeNull()
  })

  it('plots one observation as a point and several against elapsed time', () => {
    const first = Date.UTC(2026, 0, 1)
    const rendered = render(<DashboardCard card={history([{ label: 'a', value: 40.4, at: first }])} t={t} />)
    expect(rendered.container.querySelector('circle')?.getAttribute('cx')).toBe('50')
    expect(screen.getByText(en['chart.latestHistory.one'].replace('{percent}', '40'))).toBeDefined()
    rendered.rerender(<DashboardCard t={t} card={history([
      { label: 'a', value: 0, at: first }, { label: 'b', value: 50, at: first + 1000 }, { label: 'c', value: 100, at: first + 4000 },
    ], true)} />)
    expect(rendered.container.querySelector('polyline')?.getAttribute('points')).toBe('0,36 25,20 100,4')
    expect(screen.getByText(en['chart.latestHistory'].replace('{count}', '3').replace('{percent}', '100'))).toBeDefined()
    expect(screen.getByText(en.truncated)).toBeDefined()
  })

  it('draws the creation trend under a metric', () => {
    const rendered = render(<DashboardCard t={t} card={{ ...countCard, recentCreations: [{ label: 'a', value: 1 }, { label: 'b', value: 2 }] }} />)
    expect(screen.getByText(en['metric.creations'].replace('{count}', '3'))).toBeDefined()
    expect(rendered.container.querySelector('polyline')).not.toBeNull()
  })

  it('localizes task-status labels on chart points', () => {
    render(<DashboardCard t={t} card={{
      id: 'bars', title: 'Statuses', kind: 'bar', source: 'task-status', status: 'ok', truncated: false,
      points: [{ label: 'running', value: 1 }],
    }} />)
    expect(screen.queryByText('running')).toBeNull()
  })
})
