// @vitest-environment jsdom
/** Board renderer: columns, swimlanes, WIP limits, drag-drop column change, member assignment, windowing, and slot registration. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { LocaleRuntime } from '@moonweaveai/orsus-client-locale/client'
import { SlotTestRuntime, makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import type { SpaceViewOwnerProps, SpaceViewRow } from '@moonweaveai/orsus-client-ui-space/client'
import { databaseSystemFields, type SpaceMemberRef, type SpaceResidentId } from '@moonweaveai/orsus-space/types'
import { registerViews as applyHost } from '../src/client/views.ts'
import { BoardView, type BoardViewProps } from '../src/board/BoardView.tsx'
import css from '../src/board/BoardView.module.css'
import { en, zh } from '../src/board/locales.ts'
import { BOARD_VIEW_KIND } from '../src/board/mount.ts'
import type { BoardMemberOption } from '../src/board/model.ts'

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
    id: 'v1', spaceId: 's', databasePageId: 'db', name: 'Board', kind: 'board', config: null,
    titleName: null, titleIcon: null, showAssignee: false, chartType: 'bar', chartPropertyId: null,
    filterPropertyId: null, filterEquals: null, sortPropertyId: null, groupPropertyId: null, ...patch,
  }
}

function makeRow(id: string, patch: Partial<Omit<SpaceViewRow, 'status'>> & { readonly status?: string | null } = {}): SpaceViewRow {
  return {
    id, spaceId: 's', parentId: 'db', title: `Task ${id}`, status: null, assigneeAgentId: null, createdBy: null,
    createdAt: '', updatedAt: '', lifecycle: 'active', ...patch,
  } as SpaceViewRow
}

const properties: SpaceViewOwnerProps['properties'] = [
  { id: 'stage', name: 'Stage', type: 'status' },
  { id: 'lead', name: 'Lead', type: 'member' },
  { id: 'notes', name: 'Notes', type: 'text' },
]

const humanRef: SpaceMemberRef = { kind: 'human', principal: 'user-1' }
const agentRef: SpaceMemberRef = { kind: 'agent', resident: 'agent-1' as SpaceResidentId }
const testMembers: readonly BoardMemberOption[] = [
  { ref: humanRef, name: 'Alice' },
  { ref: agentRef, name: 'Bob Agent' },
]

function make(patch: Partial<BoardViewProps> = {}): BoardViewProps {
  return {
    view: makeView(),
    properties,
    rows: [
      makeRow('a', { title: 'First Task', status: 'done' }),
      makeRow('b', { title: 'Second Task', status: 'queued' }),
      makeRow('c', { title: 'Third Task', status: 'running' }),
    ],
    values: [
      { id: '1', pageId: 'a', propertyId: 'stage', text: 'Done' },
      { id: '2', pageId: 'b', propertyId: 'stage', text: 'Doing' },
      { id: '3', pageId: 'c', propertyId: 'stage', text: 'Doing' },
    ] as SpaceViewOwnerProps['values'],
    members: testMembers,
    onOpen: () => {},
    t: makeTranslate(en),
    ...patch,
  }
}

const EMPTY_FILE_LIST: FileList = {
  length: 0,
  item: () => null,
  [Symbol.iterator]: () => [][Symbol.iterator](),
}

const EMPTY_ITEM_LIST: DataTransferItemList = {
  length: 0,
  add: () => null,
  clear: () => {},
  remove: () => {},
  [Symbol.iterator]: () => [][Symbol.iterator](),
}

function createDataTransfer(data: Record<string, string> = {}): DataTransfer {
  const store = new Map(Object.entries(data))
  return {
    dropEffect: 'none',
    effectAllowed: 'all',
    items: EMPTY_ITEM_LIST,
    types: [...store.keys()],
    files: EMPTY_FILE_LIST,
    clearData: vi.fn(),
    getData: vi.fn((format: string) => store.get(format) ?? ''),
    setData: vi.fn((format: string, dataStr: string) => { store.set(format, dataStr) }),
    setDragImage: vi.fn(),
  }
}

describe('BoardView', () => {
  it('renders columns derived from status property and displays cards', () => {
    render(<BoardView {...make()} />)
    expect(screen.getByRole('region', { name: 'Board view' })).toBeTruthy()
    expect(screen.getByText('First Task')).toBeTruthy()
    expect(screen.getByText('Second Task')).toBeTruthy()
    expect(screen.getByText('Third Task')).toBeTruthy()
  })

  it('renders columns derived from $status system field', () => {
    const view = makeView({
      config: {
        columnBy: databaseSystemFields.status,
        wipLimits: {},
        filter: [],
      },
    })
    render(<BoardView {...make({ view })} />)
    expect(screen.getAllByText('Draft').length).toBeGreaterThanOrEqual(1)
    expect(screen.getAllByText('Queued').length).toBeGreaterThanOrEqual(1)
    expect(screen.getAllByText('Running').length).toBeGreaterThanOrEqual(1)

    // Scroll canvas to reveal virtualized trailing columns
    const canvas = screen.getByRole('region', { name: 'Board view' }).querySelector(`.${css.canvas}`)!
    fireEvent.scroll(canvas, { target: { scrollLeft: 800 } })
    expect(screen.getAllByText('Done').length).toBeGreaterThanOrEqual(1)
  })

  it('shows empty state when there are no rows', () => {
    render(<BoardView {...make({ rows: [], values: [] })} />)
    expect(screen.getByRole('status').textContent).toBe('No records in this viewRecords of the database that match this view show here as cards, grouped into columns.')
  })

  it('opens row page on card title click', () => {
    const onOpen = vi.fn()
    render(<BoardView {...make({ onOpen })} />)
    fireEvent.click(screen.getByRole('button', { name: 'First Task' }))
    expect(onOpen).toHaveBeenCalledWith('a')
  })

  it('supports swimlane grouping and collapse toggle', () => {
    const view = makeView({
      config: {
        columnBy: 'stage',
        swimlaneBy: databaseSystemFields.assignee,
        wipLimits: {},
        filter: [],
      },
    })
    const rows = [
      makeRow('a', { title: 'First Task', assigneeAgentId: 'agent-1' }),
      makeRow('b', { title: 'Second Task', assigneeAgentId: null }),
    ]
    render(<BoardView {...make({ view, rows })} />)

    const toggle = screen.getByRole('button', { name: /Bob Agent, 1 records/ })
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByText('First Task')).toBeTruthy()

    // Collapse swimlane
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByText('First Task')).toBeNull()

    // Expand swimlane
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByText('First Task')).toBeTruthy()
  })

  it('displays WIP limits and indicates visual overflow when exceeded', () => {
    const view = makeView({
      config: {
        columnBy: 'stage',
        wipLimits: { Doing: 1 }, // Doing has 2 items ('b' and 'c'), exceeding limit of 1
        filter: [],
      },
    })
    render(<BoardView {...make({ view })} />)

    const doingCol = screen.getByRole('region', { name: 'Board view' })
      .querySelector('[data-column-key="Doing"]')
    expect(doingCol).toBeTruthy()

    const header = doingCol?.querySelector('[data-column-header="true"]')
    expect(header?.getAttribute('data-overflow')).toBe('true')
    expect(within(header as HTMLElement).getByRole('alert')).toBeTruthy()
  })

  it('drags card to change column via onCell prop', async () => {
    let resolve: (v: boolean) => void = () => {}
    const onCell = vi.fn(() => new Promise<boolean>((done) => { resolve = done }))

    render(<BoardView {...make({ onCell })} />)
    const card = screen.getByText('Second Task').closest('[role="article"]')!
    const dataTransfer = createDataTransfer({
      'application/x-orsus-card': 'b',
      'text/plain': 'b',
    })

    // Start drag
    fireEvent.dragStart(card, { dataTransfer })
    expect(card.getAttribute('data-dragging')).toBe('true')

    // Find target column Done
    const doneCol = screen.getByRole('region', { name: 'Board view' })
      .querySelector('[data-column-key="Done"] [data-card-list="true"]')
    expect(doneCol).toBeTruthy()

    fireEvent.dragOver(doneCol!, { dataTransfer })
    fireEvent.dragEnter(doneCol!, { dataTransfer })
    fireEvent.dragLeave(doneCol!, { relatedTarget: document.body })
    fireEvent.dragEnter(doneCol!, { dataTransfer })
    fireEvent.drop(doneCol!, { dataTransfer })
    fireEvent.dragEnd(card)

    expect(onCell).toHaveBeenCalledWith('b', 'stage', 'Done', 'Doing')

    // Resolve saver
    await act(async () => { resolve(true) })
  })

  it('displays in-place error notice when cell save fails and dismisses notice', async () => {
    const onCell = vi.fn(async () => false)
    render(<BoardView {...make({ onCell })} />)

    const dataTransfer = createDataTransfer({ 'application/x-orsus-card': 'b' })

    const doneCol = screen.getByRole('region', { name: 'Board view' })
      .querySelector('[data-column-key="Done"] [data-card-list="true"]')
    expect(doneCol).toBeTruthy()

    await act(async () => {
      fireEvent.drop(doneCol!, { dataTransfer })
    })

    expect(screen.getByRole('alert').textContent).toContain('The change was not saved. The previous value is kept.')

    // Dismiss
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss error' }))
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('drags card onto member avatar to assign member without starting execution', async () => {
    const onCell = vi.fn(async () => true)
    render(<BoardView {...make({ onCell })} />)

    const dataTransfer = createDataTransfer({ 'application/x-orsus-card': 'a' })

    // Drag onto human Alice
    const humanTarget = screen.getByRole('button', { name: 'Assigned to Alice' })
    fireEvent.dragOver(humanTarget, { dataTransfer })
    fireEvent.dragEnter(humanTarget, { dataTransfer })
    fireEvent.dragLeave(humanTarget)
    fireEvent.dragEnter(humanTarget, { dataTransfer })
    await act(async () => {
      fireEvent.drop(humanTarget, { dataTransfer })
    })

    expect(onCell).toHaveBeenCalledWith('a', 'lead', JSON.stringify([humanRef]), null)
    expect(screen.getByRole('status').textContent).toContain('Assigned to Alice')

    // Drag onto resident agent Bob
    const agentTarget = screen.getByRole('button', { name: 'Assigned to Bob Agent' })
    await act(async () => {
      fireEvent.drop(agentTarget, { dataTransfer })
    })

    expect(onCell).toHaveBeenCalledWith('a', 'lead', JSON.stringify([agentRef]), null)
    // Execution confirmation notice is displayed; execution is NOT started
    expect(screen.getByRole('status').textContent).toContain('Assigned to agent. Awaiting confirmation before execution.')
  })

  it('shows awaiting confirmation indicator on cards assigned to an agent and avatar for human', () => {
    const rows = [
      makeRow('a', { status: 'custom_stage' }),
      makeRow('b', { status: 'done' }),
    ]
    const values: SpaceViewOwnerProps['values'] = [
      { id: '1', pageId: 'a', propertyId: 'lead', text: JSON.stringify([agentRef]) },
      { id: '2', pageId: 'b', propertyId: 'lead', text: JSON.stringify([humanRef]) },
    ] as SpaceViewOwnerProps['values']

    render(<BoardView {...make({ rows, values })} />)
    expect(screen.getByText('Awaiting confirmation')).toBeTruthy()
    expect(screen.getByText('custom_stage')).toBeTruthy()
  })

  it('renders bottom spacer when column has many cards', () => {
    const manyRows = Array.from({ length: 15 }, (_, i) => makeRow(`row-${i}`, { status: 'done' }))
    render(<BoardView {...make({ rows: manyRows, values: [] })} />)
    expect(screen.getByText('Task row-0')).toBeTruthy()
  })

  it('supports horizontal column and vertical card windowing', () => {
    render(<BoardView {...make()} />)
    const canvas = screen.getByRole('region', { name: 'Board view' }).querySelector(`.${css.canvas}`)
    expect(canvas).toBeTruthy()

    // Scroll canvas horizontally
    fireEvent.scroll(canvas!, { target: { scrollLeft: 300 } })

    // Scroll card list vertically
    const cardList = canvas!.querySelector(`.${css.cardList}`)!
    fireEvent.scroll(cardList, { target: { scrollTop: 100 } })
  })

  it('switches columnBy and swimlaneBy from controls', () => {
    render(<BoardView {...make()} />)

    choose(/Column by/, 'Status')

    expect(screen.getByRole('button', { name: /Column by/ }).textContent).toContain('Status')

    choose(/Swimlane by/, 'Lead')
    expect(screen.getByRole('button', { name: /Swimlane by/ }).textContent).toContain('Lead')
    choose(/Swimlane by/, en['board.swimlaneNone'])
    expect(screen.getByRole('button', { name: /Swimlane by/ }).textContent).toContain(en['board.swimlaneNone'])
  })

  it('supports drag to change column on select property', async () => {
    const onCell = vi.fn(async () => true)
    const selectProps: SpaceViewOwnerProps['properties'] = [
      { id: 'cat', name: 'Category', type: 'select' },
    ]
    const selectRows = [
      makeRow('x', { status: 'active' }),
      makeRow('y', { status: 'active' }),
      makeRow('z', { status: 'active' }),
    ]
    const selectValues: SpaceViewOwnerProps['values'] = [
      { id: '1', pageId: 'x', propertyId: 'cat', text: 'Frontend' },
      { id: '2', pageId: 'y', propertyId: 'cat', text: 'Backend' },
    ]

    render(<BoardView {...make({ properties: selectProps, rows: selectRows, values: selectValues, onCell })} />)
    const backendCol = screen.getByRole('region', { name: 'Board view' })
      .querySelector('[data-column-key="Backend"] [data-card-list="true"]')!

    const dataTransfer = createDataTransfer({ 'application/x-orsus-card': 'x' })
    await act(async () => {
      fireEvent.drop(backendCol, { dataTransfer })
    })
    expect(onCell).toHaveBeenCalledWith('x', 'cat', 'Backend', 'Frontend')

    // Drop card z with no existing cell value (prev is null)
    const dataTransferZ = createDataTransfer({ 'application/x-orsus-card': 'z' })
    await act(async () => {
      fireEvent.drop(backendCol, { dataTransfer: dataTransferZ })
    })
    expect(onCell).toHaveBeenCalledWith('z', 'cat', 'Backend', null)
  })

  it('prevents column drop when columnBy is read-only system status', async () => {
    const onCell = vi.fn(async () => true)
    render(<BoardView {...make({ onCell })} />)
    choose(/Column by/, 'Status')

    const dropTarget = screen.getByRole('region', { name: 'Board view' }).querySelector('[data-card-list="true"]')!
    const dataTransfer = createDataTransfer({ 'application/x-orsus-card': 'a' })
    await act(async () => {
      fireEvent.drop(dropTarget, { dataTransfer })
    })
    expect(onCell).not.toHaveBeenCalled()
  })

  it('handles drag leave and scrolling spacers', () => {
    const manyRows = Array.from({ length: 25 }, (_, i) => makeRow(`row-${i}`, { status: `extra_${i}` }))
    render(<BoardView {...make({
      rows: manyRows,
      properties: [],
      values: [],
      view: makeView({ config: { columnBy: databaseSystemFields.status } }),
    })} />)
    const canvas = screen.getByRole('region', { name: 'Board view' }).querySelector(`.${css.canvas}`)!
    // scrollLeft 1000 gives start = 1 > 0, so leftColSpacer > 0
    fireEvent.scroll(canvas, { target: { scrollLeft: 1000 } })

    const cardList = canvas.querySelector('[data-card-list="true"]')!
    fireEvent.scroll(cardList, { target: { scrollTop: 1200 } })

    fireEvent.dragEnter(cardList)
    fireEvent.dragLeave(cardList)
  })

  it('renders noValue label for empty column and empty swimlane value', () => {
    const row = makeRow('empty-row', { status: 'custom' })
    const props: SpaceViewOwnerProps['properties'] = [
      { id: 'cat', name: 'Category', type: 'select' },
    ]
    const vals: SpaceViewOwnerProps['values'] = [
      { id: 'v1', pageId: 'empty-row', propertyId: 'cat', text: '' },
    ]
    render(<BoardView {...make({
      rows: [row],
      properties: props,
      values: vals,
      view: makeView({ config: { columnBy: 'cat', swimlaneBy: 'cat' } }),
    })} />)
    expect(screen.getAllByText('No value').length).toBeGreaterThan(0)
  })

  it('handles onCell throwing an error and displays alert', async () => {
    const onCell = vi.fn().mockRejectedValue(new Error('Network error'))
    render(<BoardView {...make({ onCell })} />)

    const dataTransfer = createDataTransfer({ 'application/x-orsus-card': 'b' })
    const doneCol = screen.getByRole('region', { name: 'Board view' })
      .querySelector('[data-column-key="Done"] [data-card-list="true"]')!
    await act(async () => {
      fireEvent.drop(doneCol, { dataTransfer })
    })

    expect(screen.getByRole('alert')).toBeTruthy()
  })

  it('handles member inputs with plain string ids for both humans and agents', async () => {
    const mixedMembers = [
      { id: 'agent:custom-agent', name: 'Custom Agent' },
      { id: 'r-resident', name: 'Resident Agent' },
      { id: 'plain-human', name: 'Plain Human' },
    ]
    const onCell = vi.fn(async () => true)
    render(<BoardView {...make({ members: mixedMembers, onCell })} />)

    expect(screen.getByText('Custom Agent')).toBeTruthy()
    expect(screen.getByText('Resident Agent')).toBeTruthy()
    expect(screen.getByText('Plain Human')).toBeTruthy()

    const humanBtn = screen.getByRole('button', { name: 'Assigned to Plain Human' })
    const dataTransfer = createDataTransfer({ 'application/x-orsus-card': 'a' })
    await act(async () => {
      fireEvent.drop(humanBtn, { dataTransfer })
    })
    expect(onCell).toHaveBeenCalledWith('a', 'lead', expect.stringContaining('plain-human'), null)
  })

  it('handles assignment when database has person property or only system assignee', async () => {
    const onCell = vi.fn(async () => true)

    // With person property
    const personProps: SpaceViewOwnerProps['properties'] = [{ id: 'person_id', name: 'Person', type: 'person' }]
    const { unmount } = render(<BoardView {...make({ properties: personProps, onCell })} />)

    const humanBtn = screen.getByRole('button', { name: 'Assigned to Alice' })
    const dataTransfer = createDataTransfer({ 'application/x-orsus-card': 'a' })
    await act(async () => {
      fireEvent.drop(humanBtn, { dataTransfer })
    })
    expect(onCell).toHaveBeenCalledWith('a', 'person_id', 'user-1', null)

    const agentBtnOnPerson = screen.getByRole('button', { name: 'Assigned to Bob Agent' })
    await act(async () => {
      fireEvent.drop(agentBtnOnPerson, { dataTransfer })
    })
    expect(onCell).toHaveBeenCalledWith('a', 'person_id', 'agent-1', null)
    unmount()

    // With only system assignee
    render(<BoardView {...make({ properties: [], onCell })} />)
    const agentBtn = screen.getByRole('button', { name: 'Assigned to Bob Agent' })
    await act(async () => {
      fireEvent.drop(agentBtn, { dataTransfer })
    })
    expect(onCell).toHaveBeenCalledWith('a', databaseSystemFields.assignee, 'agent-1', null)

    const humanBtnOnSystem = screen.getByRole('button', { name: 'Assigned to Alice' })
    await act(async () => {
      fireEvent.drop(humanBtnOnSystem, { dataTransfer })
    })
    expect(onCell).toHaveBeenCalledWith('a', databaseSystemFields.assignee, 'user-1', null)
  })

  it('ignores drops with missing cardId or onto same column', async () => {
    const onCell = vi.fn(async () => true)
    render(<BoardView {...make({ onCell })} />)

    const doneCol = screen.getByRole('region', { name: 'Board view' })
      .querySelector('[data-column-key="Done"] [data-card-list="true"]')!

    // Empty dataTransfer on column
    const emptyTransfer = createDataTransfer({})
    await act(async () => {
      fireEvent.drop(doneCol, { dataTransfer: emptyTransfer })
    })
    expect(onCell).not.toHaveBeenCalled()

    // Empty dataTransfer on member button
    const humanBtn = screen.getByRole('button', { name: 'Assigned to Alice' })
    await act(async () => {
      fireEvent.drop(humanBtn, { dataTransfer: emptyTransfer })
    })
    expect(onCell).not.toHaveBeenCalled()

    // Dropping card 'a' (already Done) onto Done column
    const sameTransfer = createDataTransfer({ 'application/x-orsus-card': 'a' })
    await act(async () => {
      fireEvent.drop(doneCol, { dataTransfer: sameTransfer })
    })
    expect(onCell).not.toHaveBeenCalled()
  })

  it('displays untitled card fallback and dismisses success notice', async () => {
    const onCell = vi.fn(async () => true)
    const emptyTitleRows = [makeRow('x', { title: '' })]
    render(<BoardView {...make({ rows: emptyTitleRows, onCell })} />)

    expect(screen.getByText('Untitled')).toBeTruthy()

    // Assign and dismiss notice
    const humanBtn = screen.getByRole('button', { name: 'Assigned to Alice' })
    const dataTransfer = createDataTransfer({ 'application/x-orsus-card': 'x' })
    await act(async () => {
      fireEvent.drop(humanBtn, { dataTransfer })
    })

    const notice = screen.getByRole('status')
    expect(notice.textContent).toContain('Assigned to Alice')
    const dismiss = within(notice).getByRole('button', { name: 'Dismiss' })
    fireEvent.click(dismiss)
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('handles ResizeObserver absence gracefully', () => {
    vi.stubGlobal('ResizeObserver', undefined)
    render(<BoardView {...make()} />)
    expect(screen.getByText('First Task')).toBeTruthy()
  })

  it('works with the Chinese dictionary', () => {
    render(<BoardView {...make({ t: makeTranslate(zh) })} />)
    expect(screen.getByRole('region', { name: '看板视图' })).toBeTruthy()
    expect(screen.getByText('列依据')).toBeTruthy()
  })
})

describe('registerBoardView', () => {
  it('registers the board view in slot space.view', async () => {
    const runtime = await SlotTestRuntime.create()
    runtimes.push(runtime)
    const locale = new LocaleRuntime(runtime.ctx)
    runtime.ctx.provide('locale', locale)
    runtime.slots.installLocale(locale)
    locale.setLocale('en')
    await runtime.declare({ 'space.database.view': { kind: 'single', scope: 'root' } })
    const handle = await runtime.mount({ inject: ['slots', 'locale'], apply: applyHost })
    const entries = () => runtime.slots.entries('space.view')
    expect(entries().some(entry => entry.options.key === BOARD_VIEW_KIND)).toBe(true)
    await handle.dispose()
    expect(entries().some(entry => entry.options.key === BOARD_VIEW_KIND)).toBe(false)
  })
})
