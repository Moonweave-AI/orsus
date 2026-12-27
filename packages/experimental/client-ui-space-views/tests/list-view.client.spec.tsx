// @vitest-environment jsdom
/** List renderer: grouping, subtasks, columns, inline status changes, windowing, and slot registration. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { LocaleRuntime } from '@moonweaveai/orsus-client-locale/client'
import { SlotTestRuntime, makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import type { SpaceViewOwnerProps, SpaceViewRow } from '@moonweaveai/orsus-client-ui-space/client'
import { registerViews as applyHost } from '../src/client/views.ts'
import { ListView, type ListViewProps } from '../src/list/ListView.tsx'
import { en, zh } from '../src/list/locales.ts'
import { LIST_VIEW_KIND } from '../src/list/mount.ts'

// jsdom has no CSS.escape, which the shared Select's listbox calls.
beforeEach(() => {
  if (typeof CSS === 'undefined') vi.stubGlobal('CSS', { escape: (value: string) => value })
})

/** Open the shared Select with this accessible name and pick one option. */
function choose(name: RegExp, option: string): void {
  fireEvent.click(screen.getByRole('button', { name }))
  fireEvent.click(within(screen.getByRole('listbox')).getByRole('option', { name: option }))
}

const runtimes: SlotTestRuntime[] = []

afterEach(async () => {
  cleanup()
  vi.unstubAllGlobals()
  for (const runtime of runtimes.splice(0)) await runtime.dispose()
})

type View = SpaceViewOwnerProps['view']

function makeView(patch: Partial<View> = {}): View {
  return {
    id: 'v1', spaceId: 's', databasePageId: 'db', name: 'List', kind: 'list', config: null,
    titleName: null, titleIcon: null, showAssignee: false, chartType: 'bar', chartPropertyId: null,
    filterPropertyId: null, filterEquals: null, sortPropertyId: null, groupPropertyId: null, ...patch,
  }
}

function makeRow(id: string, patch: Partial<SpaceViewRow> = {}): SpaceViewRow {
  return {
    id, spaceId: 's', parentId: 'db', title: `Task ${id}`, status: null, assigneeAgentId: null, createdBy: null,
    createdAt: '', updatedAt: '', lifecycle: 'active', ...patch,
  } as SpaceViewRow
}

const properties: SpaceViewOwnerProps['properties'] = [
  { id: 'stage', name: 'Stage', type: 'status' },
  { id: 'notes', name: 'Notes', type: 'text' },
]

function make(patch: Partial<ListViewProps> = {}): ListViewProps {
  return {
    view: makeView(),
    properties,
    rows: [
      makeRow('a', { status: 'done' }), makeRow('a1', { parentId: 'a', title: 'Sub one' }),
      makeRow('b', { title: '' }), makeRow('c'),
    ],
    values: [
      { id: '1', pageId: 'a', propertyId: 'stage', text: 'Open' }, { id: '2', pageId: 'b', propertyId: 'stage', text: 'Closed' },
      { id: '3', pageId: 'c', propertyId: 'stage', text: 'Open' }, { id: '4', pageId: 'a', propertyId: 'notes', text: 'first' },
    ] as SpaceViewOwnerProps['values'],
    onOpen: () => {},
    t: makeTranslate(en),
    ...patch,
  }
}

function rowNames(): string[] {
  return screen.getAllByRole('row').slice(1).map(item => item.textContent ?? '')
}

describe('ListView', () => {
  it('lists the database rows with the table columns and a record count', () => {
    render(<ListView {...make()} />)
    expect(screen.getAllByRole('columnheader').map(item => item.textContent)).toEqual(['Title', 'Status', 'Stage', 'Notes'])
    expect(rowNames()).toHaveLength(3)
    expect(screen.getByRole('status').textContent).toBe('3 records')
    expect(screen.getByRole('button', { name: 'Untitled' })).toBeTruthy()
    const dataRow = screen.getAllByRole('row').at(1)
    if (dataRow === undefined) throw new Error('expected a data row')
    expect(within(dataRow).getByText('Done')).toBeTruthy()
  })

  it('shows a list without a resize observer', () => {
    vi.stubGlobal('ResizeObserver', undefined)
    render(<ListView {...make()} />)
    expect(rowNames()).toHaveLength(3)
  })

  it('opens a row from its title', () => {
    const onOpen = vi.fn()
    render(<ListView {...make({ onOpen })} />)
    fireEvent.click(screen.getByRole('button', { name: 'Task a' }))
    expect(onOpen).toHaveBeenCalledWith('a')
  })

  it('groups by a property from the stored configuration and collapses a group', () => {
    const view = makeView({ config: { groupBy: 'stage', columns: ['notes'], expandSubtasks: false, filter: [] } })
    render(<ListView {...make({ view })} />)
    expect(screen.getAllByRole('columnheader').map(item => item.textContent)).toEqual(['Title', 'Notes'])
    const open = screen.getByRole('button', { name: 'Open, 2 records' })
    expect(open.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getAllByRole('row')).toHaveLength(1 + 5)
    fireEvent.click(open)
    expect(open.getAttribute('aria-expanded')).toBe('false')
    expect(screen.getAllByRole('row')).toHaveLength(1 + 3)
    fireEvent.click(open)
    expect(screen.getAllByRole('row')).toHaveLength(1 + 5)
  })

  it('changes the grouping and labels system groups', () => {
    render(<ListView {...make()} />)
    choose(/Group by/, 'Status')
    expect(screen.getByRole('button', { name: 'Done, 1 records' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'No value, 2 records' })).toBeTruthy()
    choose(/Group by/, 'Assignee')
    expect(screen.getByRole('button', { name: 'Unassigned, 3 records' })).toBeTruthy()
    choose(/Group by/, 'No grouping')
    expect(screen.queryByRole('button', { name: /records$/ })).toBeNull()
  })

  it('shows an unrecognized page status as stored and ignores a stale group reference', () => {
    const rows = [makeRow('a', { status: 'odd' as SpaceViewRow['status'] })]
    const view = makeView({ config: { groupBy: 'removed', columns: [], expandSubtasks: false, filter: [] } })
    render(<ListView {...make({ rows, view })} />)
    expect(screen.queryByRole('button', { name: /records$/ })).toBeNull()
    choose(/Group by/, 'Status')
    expect(screen.getByRole('button', { name: 'odd, 1 records' })).toBeTruthy()
  })

  it('expands and collapses subtasks and honors the configured default', () => {
    const { unmount } = render(<ListView {...make()} />)
    const show = screen.getByRole('button', { name: 'Show subtasks of Task a' })
    expect(screen.queryByText('Sub one')).toBeNull()
    fireEvent.click(show)
    expect(screen.getByText('Sub one')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Hide subtasks of Task a' }).getAttribute('aria-expanded')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: 'Hide subtasks of Task a' }))
    expect(screen.queryByText('Sub one')).toBeNull()
    unmount()
    const view = makeView({ config: { groupBy: '', columns: ['stage'], expandSubtasks: true, filter: [] } })
    render(<ListView {...make({ view })} />)
    const sub = screen.getByText('Sub one').closest('[role="row"]') as HTMLElement
    expect(sub.getAttribute('aria-level')).toBe('2')
  })

  it('chooses columns and closes the chooser with Escape', () => {
    render(<ListView {...make()} />)
    const toggle = screen.getByRole('button', { name: 'Columns' })
    expect(screen.queryByRole('group', { name: 'Choose visible columns' })).toBeNull()
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    fireEvent.click(screen.getByRole('checkbox', { name: 'Notes' }))
    expect(screen.getAllByRole('columnheader').map(item => item.textContent)).toEqual(['Title', 'Status', 'Stage'])
    fireEvent.click(screen.getByRole('checkbox', { name: 'Notes' }))
    expect(screen.getAllByRole('columnheader').map(item => item.textContent)).toEqual(['Title', 'Status', 'Stage', 'Notes'])
    fireEvent.click(screen.getByRole('checkbox', { name: 'Assignee' }))
    expect(screen.getAllByRole('columnheader').at(-1)?.textContent).toBe('Assignee')
    const dataRow = screen.getAllByRole('row').at(1)
    if (dataRow === undefined) throw new Error('expected a data row')
    expect(within(dataRow).getByText('Unassigned')).toBeTruthy()
    fireEvent.keyDown(toggle, { key: 'Enter' })
    expect(screen.getByRole('group', { name: 'Choose visible columns' })).toBeTruthy()
    fireEvent.keyDown(toggle, { key: 'Escape' })
    expect(screen.queryByRole('group', { name: 'Choose visible columns' })).toBeNull()
    fireEvent.click(toggle)
    fireEvent.click(toggle)
    expect(screen.queryByRole('group', { name: 'Choose visible columns' })).toBeNull()
  })

  it('keeps status cells read-only without a saver', () => {
    render(<ListView {...make()} />)
    expect(screen.queryByRole('button', { name: /Change Stage/ })).toBeNull()
    expect(screen.getAllByText('Open')).toHaveLength(2)
  })

  it('saves an inline status change from the stored value and shows pending state', async () => {
    let resolve: (saved: boolean) => void = () => {}
    const onCell = vi.fn(() => new Promise<boolean>((done) => { resolve = done }))
    render(<ListView {...make({ onCell })} />)
    const select = screen.getByRole('button', { name: /Change Stage of Task a$/ }) as HTMLButtonElement
    expect(select.textContent).toContain('Open')
    fireEvent.click(select)
    const listbox = screen.getByRole('listbox')
    expect(within(listbox).getAllByRole('option').map(option => option.textContent)).toEqual(['No value', 'Closed', 'Open'])
    fireEvent.click(within(listbox).getByRole('option', { name: 'Closed' }))
    expect(onCell).toHaveBeenCalledWith('a', 'stage', 'Closed', 'Open')
    expect(select.disabled).toBe(true)
    await act(async () => { resolve(true) })
    expect(select.disabled).toBe(false)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('passes a null expected value for an empty cell and reports an unsaved change in place', async () => {
    const onCell = vi.fn(async () => false)
    const rows = [makeRow('x', { title: 'Empty' }), makeRow('y', { title: 'Filled' })]
    const values = [{ id: '1', pageId: 'y', propertyId: 'stage', text: 'Open' }] as SpaceViewOwnerProps['values']
    render(<ListView {...make({ onCell, rows, values })} />)
    choose(/Change Stage of Empty$/, 'Open')
    expect(onCell).toHaveBeenCalledWith('x', 'stage', 'Open', null)
    expect((await screen.findByRole('alert')).textContent).toContain('The change was not saved')
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss error' }))
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('reports a failed save and clears the notice on the next attempt', async () => {
    const onCell = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(true)
    render(<ListView {...make({ onCell })} />)
    choose(/Change Stage of Task a$/, 'Closed')
    await screen.findByRole('alert')
    choose(/Change Stage of Task a$/, 'Closed')
    await waitFor(() => { expect(screen.queryByRole('alert')).toBeNull() })
  })

  it('shows an empty state without rows', () => {
    render(<ListView {...make({ rows: [], values: [] })} />)
    expect(screen.getByRole('heading', { name: 'No records in this view' })).toBeTruthy()
    expect(screen.queryByRole('treegrid')).toBeNull()
  })

  it('names people with the supplied members', () => {
    const owner = { id: 'owner', name: 'Owner', type: 'person' } as const
    const values = [{ id: '1', pageId: 'a', propertyId: 'owner', text: 'm1' }] as SpaceViewOwnerProps['values']
    render(<ListView {...make({ properties: [owner], values, members: [{ id: 'm1', name: 'Mia' }] })} />)
    expect(screen.getByText('Mia')).toBeTruthy()
  })

  it('resets its state when another view is selected', () => {
    const { rerender } = render(<ListView {...make()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Show subtasks of Task a' }))
    expect(screen.getByText('Sub one')).toBeTruthy()
    rerender(<ListView {...make({ view: makeView({ id: 'v2' }) })} />)
    expect(screen.queryByText('Sub one')).toBeNull()
  })

  it('uses the Chinese dictionary', () => {
    render(<ListView {...make({ t: makeTranslate(zh) })} />)
    expect(screen.getByRole('status').textContent).toBe('3 条记录')
    expect(Object.keys(zh).sort()).toEqual(Object.keys(en).sort())
  })
})

describe('ListView windowing', () => {
  const many = Array.from({ length: 2000 }, (_, index) => makeRow(`r${index}`))

  it('renders only the lines near the viewport and follows scrolling', () => {
    render(<ListView {...make({ rows: many, values: [] })} />)
    const first = screen.getAllByRole('row').slice(1)
    expect(first.length).toBeLessThan(40)
    expect(first[0]?.getAttribute('aria-rowindex')).toBe('2')
    expect(screen.getByRole('treegrid').getAttribute('aria-rowcount')).toBe('2001')
    const scroller = screen.getByRole('treegrid').parentElement as HTMLElement
    fireEvent.scroll(scroller, { target: { scrollTop: 40 * 1000 } })
    expect(screen.queryByRole('button', { name: 'Task r0' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Task r1000' })).toBeTruthy()
  })

  it('measures the scroll container and follows its resizes', () => {
    const observers: { callback: () => void; disconnect: () => void }[] = []
    class FakeObserver {
      readonly disconnect = vi.fn()
      constructor(readonly callback: () => void) { observers.push(this) }
      observe(): void {}
    }
    vi.stubGlobal('ResizeObserver', FakeObserver)
    let height = 120
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(() => height)
    const { unmount } = render(<ListView {...make({ rows: many, values: [] })} />)
    const small = screen.getAllByRole('row').length
    height = 800
    act(() => { observers[0]?.callback() })
    expect(screen.getAllByRole('row').length).toBeGreaterThan(small)
    unmount()
    expect(observers[0]?.disconnect).toHaveBeenCalled()
    vi.restoreAllMocks()
  })
})

describe('list view registration', () => {
  it('registers the list renderer under its kind with its dictionary', async () => {
    const runtime = await SlotTestRuntime.create()
    runtimes.push(runtime)
    const locale = new LocaleRuntime(runtime.ctx)
    runtime.ctx.provide('locale', locale)
    runtime.slots.installLocale(locale)
    locale.setLocale('en')
    await runtime.declare({ 'space.database.view': { kind: 'single', scope: 'root' } })
    const handle = await runtime.mount({ inject: ['slots', 'locale'], apply: applyHost })
    const entries = () => runtime.slots.entries('space.view')
    expect(entries().find(entry => entry.options?.key === LIST_VIEW_KIND)).toMatchObject({
      component: ListView,
      locale: 'space-list',
      options: { key: LIST_VIEW_KIND },
    })
    expect(runtime.ctx.locale.bind('space-list')('list.title')).toBe(en['list.title'])
    const { t: _t, ...owner } = make()
    const slot = runtime.renderSlot('space.database.view', owner)
    expect(slot.view.getByRole('treegrid')).toBeTruthy()
    await handle.dispose()
    expect(entries()).toHaveLength(0)
  })
})
