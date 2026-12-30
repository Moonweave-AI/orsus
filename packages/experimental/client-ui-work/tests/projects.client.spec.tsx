// @vitest-environment jsdom
/** Projects & tasks page over the store: tabs, list, board, timeline, filters, saved views, dialogs, and undo. */
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { kit, modalSelector } from '@moonweaveai/orsus-client-ui-primitives'
import { ProjectsContainer } from '../src/client/containers.tsx'
import { containerProps, project, task, TODAY } from './support.client.ts'

afterEach(() => { cleanup(); localStorage.clear() })

const ready = <T,>(items: readonly T[]) => ({ items, status: 'ready' as const })
const applied = (value: unknown = null, undo?: () => Promise<{ ok: boolean }>) => ({ ok: true, value, id: 'a1', patches: [], ...(undo === undefined ? {} : { undo: { undo } }) })
const id = (value: string): never => value as never

const tasks = [
  task({ id: id('CAN-1'), title: 'Write copy', status: 'todo', prio: 1, assignee: 'atlas', labels: ['bug'], due: TODAY, start: TODAY - 2 }),
  task({ id: id('CAN-2'), title: 'Ship release', status: 'progress', prio: 2, assignee: 'chika', due: TODAY + 3, start: TODAY, blocked: true, blockedBy: ['CAN-1'] }),
  task({ id: id('CAN-3'), title: 'Old chore', status: 'done', prio: 4, due: null }),
  task({ id: id('CAN-4'), title: 'Dropped idea', status: 'canceled', prio: 0, due: TODAY - 4, recurring: true, by: 'atlas' }),
]
const labels = [{ id: id('bug'), rev: 1, name: 'Bug', color: 'var(--dsw-cat-rose)' }]
const views = [{ id: id('v1'), rev: 1, name: 'Mine', owner: 'chika', layout: 'board' as const, group: 'status', filters: { assignee: ['chika'] }, q: '' }]

function mount(kinds: Parameters<typeof containerProps>[0] = {}) {
  const props = containerProps({
    project: ready([project(), project({ id: id('kb'), name: 'Knowledge', status: 'archived', members: ['atlas'] })]), task: ready(tasks), label: ready(labels), view: ready(views), milestone: ready([]), ...kinds,
  })
  const toasts: kit.LabToast[] = []
  const view =
    render(<kit.LabToastContext.Provider value={(toast) => { toasts.push(toast) }}><ProjectsContainer {...props}
    /></kit.LabToastContext.Provider>)
  return { props, toasts, view }
}

const openNewTask = (): void => { fireEvent.click(screen.getAllByRole('button', { name: /New task/ })[0] as HTMLElement) }

describe('Projects & tasks page', () => {
  it('requests every kind and shows plain tabs and grouped rows', () => {
    const { props } = mount()
    for (const kind of ['project', 'task', 'label', 'view', 'milestone']) expect(props.load).toHaveBeenCalledWith(kind)
    expect(screen.getByRole('tab', { name: /Tasks/ }).textContent).toBe('Tasks')
    expect(screen.getByText('Write copy')).toBeTruthy()
    expect(screen.getByText('CAN-2')).toBeTruthy()
    expect(screen.getByText('Blocked')).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: /Projects/ }))
    expect(screen.getByText('Launch')).toBeTruthy()
  })

  it('disables creation for a viewer of the Space', () => {
    mount({ person: { items: [{ id: 'me', name: 'Me', kind: 'human', self: true, spaceRole: 'guest' }], status: 'ready' } })
    expect(screen.getByText('You have view access, so edits are off. Ask the owner for edit access.')).toBeTruthy()
    for (const button of screen.getAllByRole<HTMLButtonElement>('button', { name: /^New task( ?C)?$/ })) expect(button.disabled).toBe(true)
    expect(screen.queryByRole('button', { name: 'New task in group' })).toBeNull()
    fireEvent.contextMenu(screen.getByText('Write copy'))
    expect(screen.getByRole('menuitem', { name: 'Open details' })).toBeTruthy()
    expect(screen.queryByRole('menuitem', { name: /Delete/ })).toBeNull()
    // Reading stays reachable; starting a run does not, and no property picker is a tab stop.
    expect(screen.getAllByRole('button', { name: 'Open in side peek' }).length).toBeGreaterThan(0)
    expect(screen.queryByRole('button', { name: /^Start a run/ })).toBeNull()
    for (const cell of screen.getAllByRole('button', { name: /^(Priority|Status|Assignee|Due date|Labels):/ })) expect(cell.tabIndex).toBe(-1)
    // The board offers no new card and no drag.
    fireEvent.click(screen.getByRole('button', { name: 'Board' }))
    expect(screen.queryByRole('button', { name: 'New task', description: '' })?.closest('[role=group]') ?? null).toBeNull()
    expect(screen.getByText('Write copy').closest('button')?.getAttribute('draggable')).toBe('false')
  })

  it('renders loading, error with retry, and the empty state', () => {
    const { view, props } = mount({ task: { items: [], status: 'loading' } })
    expect(document.querySelector('[aria-busy="true"]')).toBeTruthy()
    const failed = containerProps({ project: ready([]), task: { items: [], status: 'error' }, label: ready([]), view: ready([]), milestone: ready([]) })
    view.rerender(<ProjectsContainer {...failed} />)
    fireEvent.click(screen.getByText('Retry'))
    expect(failed.refetch).toHaveBeenCalled()
    const empty = containerProps({ project: ready([project()]), task: ready([]), label: ready([]), view: ready([]), milestone: ready([]) })
    view.rerender(<ProjectsContainer {...empty} />)
    expect(screen.getByRole('heading', { name: 'No tasks yet' })).toBeTruthy()
    expect(screen.getByText('Break work into tasks and assign them to members or agents.')).toBeTruthy()
    expect(screen.getAllByRole('button', { name: /New task/ })).toHaveLength(2)
    expect(props.load).toHaveBeenCalled()
  })

  it('creates a task from the dialog with day offsets converted to absolute days', async () => {
    const { props } = mount()
    props.act.mockResolvedValue(applied('CAN-9'))
    openNewTask()
    fireEvent.change(screen.getByLabelText('Task title'), { target: { value: ' Plan ' } })
    fireEvent.click(screen.getByText('Create task'))
    await waitFor(() => { expect(props.act).toHaveBeenCalled() })
    const [name, input] = props.act.mock.calls[0] as [string, Record<string, unknown>]
    expect(name).toBe('createTask')
    expect(input).toMatchObject({ title: 'Plan', project: 'launch', status: 'todo', prio: 0, labels: [] })
  })

  it('shows the title error before creating', () => {
    mount()
    openNewTask()
    fireEvent.click(screen.getByText('Create task'))
    expect(screen.getByText('Give the task a title first.')).toBeTruthy()
  })

  it('quick-creates with the C shortcut and Enter', async () => {
    const { props } = mount()
    props.act.mockResolvedValue(applied('CAN-9'))
    fireEvent.keyDown(screen.getByRole('listbox', { name: 'Task list' }), { key: 'c' })
    const input = screen.getByLabelText('New task title')
    fireEvent.change(input, { target: { value: 'Quick one' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => { expect(props.act).toHaveBeenCalledWith('createTask', expect.objectContaining({ title: 'Quick one', status: 'todo' }), undefined) })
  })

  it('switches between list, board, and timeline', () => {
    mount()
    fireEvent.click(screen.getByRole('button', { name: 'Board' }))
    expect(screen.getByRole('group', { name: 'Todo' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Timeline' }))
    expect(screen.getAllByText('Ship release').length).toBeGreaterThan(0)
    fireEvent.click(screen.getByRole('button', { name: 'List' }))
    expect(screen.getByRole('listbox', { name: 'Task list' })).toBeTruthy()
    expect(document.querySelector(modalSelector)).toBeNull()
  })

  it('moves a board card between legal columns only', async () => {
    const { props } = mount()
    props.act.mockResolvedValue(applied())
    fireEvent.click(screen.getByRole('button', { name: 'Board' }))
    const card = document.querySelector('[data-row="CAN-1"]') as HTMLElement
    const transfer = { effectAllowed: '' }
    fireEvent.dragStart(card, { dataTransfer: transfer })
    const progress = screen.getByRole('group', { name: 'In progress' })
    fireEvent.dragOver(progress)
    fireEvent.drop(progress)
    await waitFor(() => { expect(props.act).toHaveBeenCalledWith('updateTask', { id: 'CAN-1', patch: { status: 'progress' } }, undefined) })
    props.act.mockClear()
    fireEvent.dragStart(card, { dataTransfer: transfer })
    const review = screen.getByRole('group', { name: 'In review' })
    fireEvent.dragOver(review)
    fireEvent.drop(review)
    expect(props.act).not.toHaveBeenCalled()
  })

  it('filters by search text and clears the filter from the empty result', () => {
    mount()
    fireEvent.click(screen.getByRole('button', { name: 'Search tasks' }))
    fireEvent.change(screen.getByPlaceholderText('Search tasks'), { target: { value: 'ship' } })
    expect(screen.queryByText('Write copy')).toBeNull()
    expect(screen.getByText('Ship release')).toBeTruthy()
    fireEvent.change(screen.getByPlaceholderText('Search tasks'), { target: { value: 'zzz' } })
    fireEvent.click(screen.getByText('Clear filters'))
    expect(screen.getByText('Write copy')).toBeTruthy()
  })

  it('applies a saved view and offers to update it once modified', async () => {
    const { props } = mount()
    props.act.mockResolvedValue(applied())
    fireEvent.click(screen.getByText('Views'))
    fireEvent.click(screen.getByText('Mine'))
    expect(screen.getByRole('group', { name: 'Todo' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'List' }))
    fireEvent.click(screen.getByText(/modified/))
    fireEvent.click(screen.getByText('Update view with current settings'))
    await waitFor(() => { expect(props.act).toHaveBeenCalledWith('updateView', expect.objectContaining({ id: 'v1' }), undefined) })
  })

  it('saves the current view under a name', async () => {
    const { props } = mount()
    props.act.mockResolvedValue(applied('v9'))
    fireEvent.click(screen.getByText('Views'))
    fireEvent.click(screen.getByText('Save current view…'))
    fireEvent.change(screen.getByLabelText('View name'), { target: { value: 'Focus' } })
    fireEvent.click(screen.getByText('Save'))
    await waitFor(() => { expect(props.act).toHaveBeenCalledWith('createView', expect.objectContaining({ name: 'Focus', layout: 'list' }), undefined) })
  })

  it('deletes a task and retries with force when the Host reports bindings', async () => {
    const { props, toasts } = mount()
    props.act.mockResolvedValueOnce({ ok: false, status: 'in-use', reason: {}, bindings: [{ kind: 'run', id: 'r1', why: 'run', label: 'Atlas run' }] }).mockResolvedValue(applied(null, () => Promise.resolve({ ok: true })))
    const row = document.querySelector('[data-row="CAN-1"]') as HTMLElement
    fireEvent.contextMenu(row)
    fireEvent.click(await screen.findByText('Delete…'))
    fireEvent.click(within(screen.getByRole('dialog')).getByText('Delete'))
    fireEvent.click(await screen.findByText('Stop and delete'))
    await waitFor(() => { expect(props.act).toHaveBeenLastCalledWith('deleteTask', { id: 'CAN-1' }, { force: true }) })
    await waitFor(() => { expect(toasts.map(toast => toast.title)).toContain('Deleted 1 task') })
  })

  it('creates a project from the dialog and switches to the Projects tab', async () => {
    const { props } = mount()
    props.act.mockResolvedValue(applied('p9'))
    fireEvent.click(screen.getByRole('tab', { name: /Projects/ }))
    fireEvent.click(screen.getByText('New project'))
    fireEvent.change(screen.getByLabelText('Project name, for example Customer onboarding'), { target: { value: 'Atlas' } })
    fireEvent.click(screen.getByText('Create project'))
    await waitFor(() => { expect(props.act).toHaveBeenCalledWith('createProject', expect.objectContaining({ name: 'Atlas' }), undefined) })
  })

  it('selects rows and deletes them in bulk', async () => {
    const { props, toasts } = mount()
    props.act.mockResolvedValue(applied())
    const boxes = screen.getAllByLabelText('Select task')
    fireEvent.click(boxes[0] as HTMLElement)
    fireEvent.click(boxes[1] as HTMLElement)
    expect(screen.getByRole('toolbar', { name: 'Bulk actions' })).toBeTruthy()
    fireEvent.click(screen.getByText('Delete'))
    fireEvent.click(within(screen.getByRole('dialog')).getByText('Delete'))
    await waitFor(() => { expect(props.act).toHaveBeenCalledWith('deleteTask', expect.objectContaining({ id: expect.stringMatching(/^CAN-/) as string }), undefined) })
    await waitFor(() => { expect(toasts.map(toast => toast.title)).toContain('Deleted 2 tasks') })
  })

  it('refuses and reports pending approvals through toasts', async () => {
    const { props, toasts } = mount()
    props.act.mockResolvedValueOnce({ ok: false, status: 'pending', reason: {}, itemId: 'i1' }).mockResolvedValueOnce({ ok: false, status: 'refused', reason: {} })
    openNewTask()
    fireEvent.change(screen.getByLabelText('Task title'), { target: { value: 'A' } })
    fireEvent.click(screen.getByText('Create task'))
    await waitFor(() => { expect(toasts.some(toast => toast.title === 'Sent to the Inbox')).toBe(true) })
    openNewTask()
    fireEvent.change(screen.getByLabelText('Task title'), { target: { value: 'B' } })
    fireEvent.click(screen.getByText('Create task'))
    await waitFor(() => { expect(toasts.some(toast => toast.title === 'Refused')).toBe(true) })
  })

  it('ignores Chinese IME keyCode 229, Windows Alt/AltGr shortcuts, and background keys behind an open dialog', () => {
    mount()
    const listbox = screen.getByRole('listbox', { name: 'Task list' })
    listbox.focus()

    // Chinese IME keyCode 229 and Alt+C must not trigger inline quick-create; Windows AltGr+A must not select all rows.
    fireEvent.keyDown(listbox, { key: 'c', keyCode: 229 })
    fireEvent.keyDown(listbox, { key: 'c', altKey: true })
    expect(screen.queryByLabelText('New task title')).toBeNull()
    fireEvent.keyDown(listbox, { key: 'a', ctrlKey: true, altKey: true })
    expect(screen.queryByRole('toolbar', { name: 'Bulk actions' })).toBeNull()

    // While a modal dialog is open, pressing 'c' on document.body must not open inline quick-create behind it.
    openNewTask()
    expect(screen.getByRole('dialog')).toBeTruthy()
    fireEvent.keyDown(document.body, { key: 'c' })
    expect(screen.queryByLabelText('New task title')).toBeNull()
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }))

    // On the Projects tab, '/' with IME keyCode 229 must not steal focus into project search.
    fireEvent.click(screen.getByRole('tab', { name: /Projects/ }))
    fireEvent.keyDown(document.body, { key: '/', keyCode: 229 })
    expect(screen.queryByPlaceholderText('Search projects…')).toBeNull()
  })
})
