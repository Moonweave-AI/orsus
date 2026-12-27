// @vitest-environment jsdom
/** Deep coverage for ListView and ProjectsPage interactions, keyboard navigation, bulk ops, views, and menus. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { kit, modalSelector } from '@moonweaveai/orsus-client-ui-primitives'
import { ProjectsContainer } from '../src/client/containers.tsx'
import { ListView, type GroupBy } from '../src/client/projects/ListView.tsx'
import { WorkProvider, buildModel, type WorkModel } from '../src/client/projects/model.tsx'
import { containerProps, milestone, project, stateOf, t, task, TODAY } from './support.client.ts'

afterEach(() => { cleanup(); localStorage.clear() })

const ready = <T,>(items: readonly T[]) => ({ items, status: 'ready' as const })
const id = (value: string): never => value as never
const okRes = (value: unknown = 'x1') => ({ ok: true as const, value, id: 'a1', patches: [] })

const PEOPLE = [
  { id: 'alice', kind: 'human' as const, name: 'Alice', status: 'active' as const, self: true },
  { id: 'atlas', kind: 'agent' as const, name: 'Atlas', status: 'active' as const },
]
const LABELS = [
  { id: id('l1'), rev: 1, name: 'Bug', color: 'var(--dsw-cat-rose)' },
  { id: id('l2'), rev: 1, name: 'UI', color: 'var(--dsw-cat-sky)' },
  { id: id('l3'), rev: 1, name: 'API', color: 'var(--dsw-cat-emerald)' },
]

function makeModel(): WorkModel {
  const state = stateOf({
    project: ready([project()]),
    task: ready([
      task({ id: id('CAN-1'), title: 'First', status: 'todo', prio: 1, assignee: 'atlas', by: 'atlas', blocked: true, recurring: true, labels: ['l1', 'l2', 'l3'], due: TODAY }),
      task({ id: id('CAN-2'), title: 'Second', status: 'todo', prio: 2, assignee: null, labels: ['l1', 'missing-lbl'], due: null }),
      task({ id: id('CAN-3'), title: 'Third', status: 'done', prio: 0, assignee: 'alice', labels: [], due: TODAY - 1 }),
    ]),
    label: ready(LABELS),
    milestone: ready([milestone()]),
    view: ready([]),
    person: ready(PEOPLE),
  })
  return buildModel(state, TODAY, vi.fn(async () => okRes()) as never, t, 'en', { activity: vi.fn(async () => ({ ok: true, value: { items: [], nextCursor: null } })) as never, undo: vi.fn() as never })
}

describe('ListView', () => {
  it('supports all groupings, localStorage errors, keyboard navigation, range select, and NewRow', () => {
    const model = makeModel()
    const ops = { patch: vi.fn(), patchMany: vi.fn(), remove: vi.fn(), add: vi.fn(), open: vi.fn(), askCancel: vi.fn() }
    // Corrupt localStorage JSON falls back cleanly
    localStorage.setItem('pj.collapsed.status', '{bad json')
    const setSel = vi.fn(); const setComposing = vi.fn()
    const view = render(
      <WorkProvider model={model}>
        <ListView tasks={model.tasks} by="status" ops={ops} peekId="CAN-1" sel={new Set()} setSel={setSel} composing={null} setComposing={setComposing} total={10} />
      </WorkProvider>,
    )
    expect(screen.getByText(/hidden by filters/i)).toBeTruthy()
    // First focus on a fresh list sets focus to flat[0] (when focus === null), then test j/Shift+j with focus===null on a second mount
    const list = screen.getByRole('listbox', { name: 'Task list' })
    expect(document.querySelector(modalSelector)).toBeNull()
    fireEvent.focus(list)
    fireEvent.keyDown(list, { key: 'Escape' })
    fireEvent.keyDown(list, { key: 'z' })
    fireEvent.keyDown(list, { key: 'j' })
    fireEvent.keyDown(list, { key: 'k' })
    fireEvent.keyDown(list, { key: 'ArrowDown', shiftKey: true })
    expect(setSel).toHaveBeenCalled()
    fireEvent.keyDown(list, { key: 'x' })
    fireEvent.keyDown(list, { key: 'Enter' })
    expect(ops.open).toHaveBeenCalled()
    fireEvent.keyDown(list, { key: 's' })
    fireEvent.keyDown(list, { key: 'a', metaKey: true })
    fireEvent.keyDown(list, { key: 'c' })
    expect(setComposing).toHaveBeenCalledWith('todo')
    // Also test Shift+j when focus === null on a fresh key
    view.rerender(<WorkProvider model={model}><ListView key="unfocused" tasks={model.tasks} by="status" ops={ops} peekId={null} sel={new Set()} setSel={setSel} composing={null} setComposing={setComposing} total={3} /></WorkProvider>)
    fireEvent.keyDown(screen.getByRole('listbox', { name: 'Task list' }), { key: 'j', shiftKey: true })
    // Collapse group with throwing localStorage.setItem, then expand it again, then click + on expanded & collapsed
    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => { throw new Error('quota') })
    fireEvent.click(screen.getAllByRole('button', { name: /Todo/ })[0] as HTMLElement)
    setItemSpy.mockRestore()
    fireEvent.click(screen.getAllByRole('button', { name: /Todo/ })[0] as HTMLElement)
    fireEvent.click(screen.getAllByLabelText('New task in group')[0] as HTMLElement)
    fireEvent.click(screen.getAllByRole('button', { name: /Todo/ })[0] as HTMLElement)
    fireEvent.click(screen.getAllByLabelText('New task in group')[0] as HTMLElement)
    // Click bottom "+ New task" button
    fireEvent.click(screen.getAllByRole('button', { name: /New task/ }).at(-1) as HTMLElement)
    // NewRow: Enter & Escape, and keydown inside input ignored by list onKey
    view.rerender(
      <WorkProvider model={model}>
        <ListView tasks={model.tasks} by="status" ops={ops} peekId={null} sel={new Set()} setSel={setSel} composing="todo" setComposing={setComposing} total={3} />
      </WorkProvider>,
    )
    const newIn = screen.getByLabelText('New task title')
    fireEvent.keyDown(newIn, { key: 'j' })
    fireEvent.change(newIn, { target: { value: 'Quick one' } })
    fireEvent.keyDown(newIn, { key: 'Enter' })
    expect(ops.add).toHaveBeenCalledWith('Quick one', { status: 'todo' })
    fireEvent.keyDown(newIn, { key: 'Escape' })
    expect(setComposing).toHaveBeenCalledWith(null)
    // Shift-click range selection (forward and backward)
    const boxes = screen.getAllByLabelText('Select task')
    fireEvent.click(boxes[0] as HTMLElement)
    fireEvent.click(boxes[2] as HTMLElement, { shiftKey: true })
    fireEvent.click(boxes[2] as HTMLElement)
    fireEvent.click(boxes[0] as HTMLElement, { shiftKey: true })
    // Other groupings: assignee, project, priority (and valid localStorage) + empty tasks with 0 projects
    localStorage.setItem('pj.collapsed.assignee', '[]')
    for (const by of ['assignee', 'project', 'priority'] as GroupBy[]) {
      view.rerender(
        <WorkProvider model={model}>
          <ListView key={by} tasks={model.tasks} by={by} ops={ops} peekId={null} sel={new Set()}
            setSel={setSel} composing={null} setComposing={setComposing} total={3} />
        </WorkProvider>,
      )
    }
    const emptyProjModel = { ...model, projects: [] }
    view.rerender(<WorkProvider model={emptyProjModel}><ListView key="empty-p" tasks={[]} by="project" ops={ops} peekId={null} sel={new Set()} setSel={setSel} composing={null} setComposing={setComposing} total={0} /></WorkProvider>)
    fireEvent.keyDown(screen.getByRole('listbox', { name: 'Task list' }), { key: 'j' })
    // Empty tasks with status grouping (groups[0].key fallback)
    view.rerender(
      <WorkProvider model={model}>
        <ListView key="empty-s" tasks={[]} by="status" ops={ops} peekId={null} sel={new Set()} setSel={setSel} composing={null} setComposing={setComposing} total={0} />
      </WorkProvider>,
    )
  })

  it('covers row inline editors, row actions menu, and bulk bar actions', () => {
    const writeText = vi.fn(async () => undefined)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    const model = makeModel()
    const ops = { patch: vi.fn(), patchMany: vi.fn(), remove: vi.fn(), add: vi.fn(), open: vi.fn(), askCancel: vi.fn() }
    const setSel = vi.fn()
    render(
      <WorkProvider model={model}>
        <ListView tasks={model.tasks} by="status" ops={ops} peekId={null} sel={new Set(['CAN-1', 'CAN-2'])} setSel={setSel} composing={null} setComposing={vi.fn()} total={3} />
      </WorkProvider>,
    )
    // Escape clears non-empty selection
    fireEvent.keyDown(screen.getByRole('listbox', { name: 'Task list' }), { key: 'Escape' })
    expect(setSel).toHaveBeenCalledWith(new Set())
    // Row actions: open in side peek, start run, More menu (copy link, duplicate, delete fallback to ops.remove)
    fireEvent.click(screen.getAllByLabelText('Open in side peek')[0] as HTMLElement)
    expect(ops.open).toHaveBeenCalledWith('CAN-1')
    fireEvent.click(screen.getByLabelText(/Start a run with Atlas/))
    expect(ops.open).toHaveBeenCalledWith('CAN-1', true)
    const row1More = () => document.querySelector('[data-row="CAN-1"] [class*="pj-acts"] > button:last-of-type') as HTMLElement
    fireEvent.click(row1More())
    expect(row1More().getAttribute('aria-expanded')).toBe('true')
    fireEvent.click(screen.getByRole('menuitem', { name: 'Copy link' }))
    expect(row1More().getAttribute('aria-expanded')).toBe('false')
    expect(writeText).toHaveBeenCalledWith('#/projects/CAN-1')
    fireEvent.click(row1More())
    fireEvent.click(screen.getByRole('menuitem', { name: 'Duplicate' }))
    expect(ops.add).toHaveBeenCalled()
    fireEvent.click(row1More())
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete…' }))
    expect(ops.remove).toHaveBeenCalledWith(['CAN-1'])
    // Inline cells on row 1: prio, status, labels, due, assignee
    fireEvent.click(screen.getAllByLabelText(/^Priority:/)[0] as HTMLElement)
    fireEvent.click(screen.getByRole('option', { name: 'High' }))
    fireEvent.click(screen.getAllByLabelText(/^Status:/)[0] as HTMLElement)
    fireEvent.click(screen.getByRole('option', { name: 'In progress' }))
    fireEvent.click(screen.getAllByLabelText(/^Labels:/)[0] as HTMLElement)
    fireEvent.click(screen.getAllByRole('option', { name: /Bug/ }).at(-1) as HTMLElement)
    fireEvent.click(screen.getAllByLabelText(/^Due date:/)[0] as HTMLElement)
    fireEvent.click(screen.getByRole('option', { name: /Tomorrow/ }))
    fireEvent.click(screen.getAllByLabelText(/^Assignee:/)[0] as HTMLElement)
    fireEvent.click(screen.getByRole('option', { name: 'Unassigned' }))
    expect(ops.patch).toHaveBeenCalled()
    // Toggle an already-selected checkbox OFF
    fireEvent.click(screen.getAllByLabelText('Select task')[0] as HTMLElement)
    expect(setSel).toHaveBeenCalledWith(new Set(['CAN-2']))
    // Bulk bar: status, labels (remove common l1, add l2), project, More -> Cancel tasks, Delete (fallback to ops.remove), Clear selection
    const bar = screen.getByRole('toolbar', { name: 'Bulk actions' })
    fireEvent.click(within(bar).getByRole('button', { name: 'Status' }))
    fireEvent.click(screen.getByRole('option', { name: 'In progress' }))
    fireEvent.click(within(bar).getByRole('button', { name: 'Labels' }))
    fireEvent.click(screen.getAllByRole('option', { name: /Bug/ }).at(-1) as HTMLElement)
    fireEvent.click(screen.getAllByRole('option', { name: /UI/ }).at(-1) as HTMLElement)
    fireEvent.click(within(bar).getByRole('button', { name: 'Project' }))
    fireEvent.click(screen.getByRole('option', { name: 'Launch' }))
    expect(ops.patchMany).toHaveBeenCalled()
    fireEvent.click(within(bar).getByLabelText('More bulk actions'))
    fireEvent.click(screen.getByRole('menuitem', { name: /Cancel/ }))
    expect(ops.askCancel).toHaveBeenCalledWith(['CAN-1', 'CAN-2'])
    fireEvent.click(within(bar).getByRole('button', { name: 'Delete' }))
    expect(ops.remove).toHaveBeenCalledWith(['CAN-1', 'CAN-2'])
    fireEvent.click(within(bar).getByLabelText('Clear selection'))
    // Row More -> Delete with ops.askDelete defined
    const askDelete = vi.fn()
    cleanup()
    render(<WorkProvider model={model}><ListView tasks={model.tasks} by="status" ops={{ ...ops, askDelete }} peekId={null} sel={new Set()} setSel={setSel} composing={null} setComposing={vi.fn()} total={3} /></WorkProvider>)
    fireEvent.click(row1More())
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete…' }))
    expect(askDelete).toHaveBeenCalledWith(['CAN-1'])
  })
})

describe('ProjectsPage flows', () => {
  it('covers onCreateRequest, ApprovalBanner, views update/reset/leave/group, search blur, board C shortcut, context menu, and project creation', async () => {
    let createCb: ((kind: 'task' | 'project') => void) | undefined
    const props = containerProps({
      project: ready([project()]),
      task: ready([
        task({ id: id('CAN-1'), title: 'Alpha', status: 'todo', assignee: 'atlas', labels: ['l1'], start: TODAY, due: TODAY + 2 }),
        task({ id: id('CAN-2'), title: 'Beta', status: 'done', assignee: 'alice', labels: [] }),
      ]),
      label: ready(LABELS),
      milestone: ready([milestone()]),
      view: ready([
        { id: id('v1'), rev: 1, name: 'SavedBoard', owner: 'alice', layout: 'board', group: 'status', filters: { status: ['todo'] }, q: '' },
        { id: id('v2'), rev: 1, name: 'SavedTL', owner: 'alice', layout: 'timeline' },
        { id: id('v3'), rev: 1, name: 'SavedList', owner: 'alice' },
      ]),
      person: ready(PEOPLE),
      inbox: ready([{ id: 'ap1', kind: 'approval', status: 'open', agent: '', title: 'Approve deploy', task: 'CAN-1' }]),
    })
    props.act.mockResolvedValue(okRes('new-id'))
    const onCreateRequest = (cb: (kind: 'task' | 'project') => void) => { createCb = cb; return () => { createCb = undefined } }
    render(
      <kit.LabToastContext.Provider value={() => undefined}>
        <ProjectsContainer {...props} onCreateRequest={onCreateRequest} />
      </kit.LabToastContext.Provider>,
    )
    // ApprovalBanner rendered
    expect(screen.getByText('Approve deploy')).toBeTruthy()
    // External create request -> NewTaskDialog -> close
    createCb?.('task')
    expect(await screen.findByRole('dialog')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    // External create request -> NewProjectDialog -> create project -> switches to Projects tab
    createCb?.('project')
    const projDlg = await screen.findByRole('dialog')
    fireEvent.change(within(projDlg).getAllByRole('textbox')[0] as HTMLElement, { target: { value: 'Gamma' } })
    fireEvent.click(within(projDlg).getByRole('button', { name: /^Create project/ }))
    await waitFor(() => { expect(props.act).toHaveBeenCalledWith('createProject', expect.objectContaining({ name: 'Gamma' }), undefined) })
    // Switch back to Tasks tab
    fireEvent.click(screen.getByRole('tab', { name: /Tasks/ }))
    // Search open, type non-matching -> Clear filters, blur empty search
    fireEvent.click(screen.getByLabelText(/Search tasks/))
    const search = screen.getByLabelText(/Search tasks/)
    fireEvent.change(search, { target: { value: 'zzzz' } })
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }))
    fireEvent.blur(screen.getByLabelText(/Search tasks/))
    // Views menu: group by priority, apply saved view (board), 'c' shortcut, modify -> Update/Reset/Leave
    fireEvent.click(screen.getByRole('button', { name: /Views/ }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: /Group by Priority/ }))
    fireEvent.click(screen.getByRole('button', { name: /Views/ }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'SavedBoard' }))
    // Board view global 'c' shortcut
    fireEvent.keyDown(document.body, { key: 'c' })
    expect(screen.getByLabelText('New task title')).toBeTruthy()
    fireEvent.keyDown(screen.getByLabelText('New task title'), { key: 'Escape' })
    // Modify saved view by typing search -> Update, Reset, Leave
    fireEvent.click(screen.getByLabelText(/Search tasks/))
    fireEvent.change(screen.getByLabelText(/Search tasks/), { target: { value: 'Alpha' } })
    fireEvent.click(screen.getByRole('button', { name: /SavedBoard/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: /Update view/ }))
    await waitFor(() => { expect(props.act).toHaveBeenCalledWith('updateView', expect.objectContaining({ id: 'v1' }), undefined) })
    fireEvent.click(screen.getByRole('button', { name: /SavedBoard/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: /Reset to saved view/ }))
    fireEvent.click(screen.getByRole('button', { name: /SavedBoard/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: /Leave view/ }))
    // Switch to Timeline and toggle zoom
    fireEvent.click(screen.getByRole('button', { name: 'Timeline' }))
    fireEvent.click(screen.getByRole('button', { name: 'Months' }))
    // Switch to List, open context menu on done row -> Archive, open context menu on empty area -> New task
    fireEvent.click(screen.getByRole('button', { name: 'List' }))
    fireEvent.contextMenu(document.querySelector('[data-row="CAN-2"]') as HTMLElement)
    fireEvent.click(await screen.findByText('Archive'))
    await waitFor(() => { expect(props.act).toHaveBeenCalledWith('archiveTask', { id: 'CAN-2' }, undefined) })
    // Open context menu on row CAN-1 -> Duplicate, Manage labels, Delete
    fireEvent.contextMenu(document.querySelector('[data-row="CAN-1"]') as HTMLElement)
    fireEvent.click(await screen.findByText('Duplicate'))
    await waitFor(() => { expect(props.act).toHaveBeenCalledWith('createTask', expect.objectContaining({ title: 'Alpha (copy)' }), undefined) })
    // Open peek on CAN-1, then delete CAN-1 via DeleteTaskDialog -> clears peekId
    fireEvent.click(document.querySelector('[data-row="CAN-1"]') as HTMLElement)
    fireEvent.contextMenu(document.querySelector('[data-row="CAN-1"]') as HTMLElement)
    fireEvent.click(await screen.findByText('Delete…'))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete' }))
    await waitFor(() => { expect(props.act).toHaveBeenCalledWith('deleteTask', expect.objectContaining({ id: 'CAN-1' }), undefined) })
    // Context menu on empty body area -> New task
    fireEvent.contextMenu(document.querySelector('[class*="pj-body"]') as HTMLElement)
    fireEvent.click(await screen.findByRole('menuitem', { name: /New task/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    // Apply SavedTL (timeline layout) and SavedList (default list layout)
    fireEvent.click(screen.getByRole('button', { name: /Views/ }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'SavedTL' }))
    fireEvent.click(screen.getByRole('button', { name: /SavedTL/ }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'SavedList' }))
    fireEvent.click(screen.getByRole('button', { name: /SavedList/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: /Leave view/ }))
    // Context menu on CAN-1 -> Status submenu (patch) and Labels submenu -> Manage labels…
    fireEvent.contextMenu(document.querySelector('[data-row="CAN-1"]') as HTMLElement)
    const statusSub = await screen.findByRole('menuitem', { name: 'Status' })
    fireEvent.click(statusSub)
    fireEvent.click(await screen.findByRole('menuitemradio', { name: 'In progress' }))
    fireEvent.contextMenu(document.querySelector('[data-row="CAN-1"]') as HTMLElement)
    const labelsSub = await screen.findByRole('menuitem', { name: 'Labels' })
    fireEvent.click(labelsSub)
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Manage labels…' }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Close' }))
    // Search blur when q !== '' (keeps search open)
    fireEvent.click(screen.getByLabelText(/Search tasks/))
    fireEvent.change(screen.getByLabelText(/Search tasks/), { target: { value: 'Alpha' } })
    fireEvent.blur(screen.getByLabelText(/Search tasks/))
    fireEvent.change(screen.getByLabelText(/Search tasks/), { target: { value: '' } })
    // Context menu on CAN-1 -> Open details (opens Peek), nav next, Peek Manage labels & New milestone, OverlayPanel Escape close
    fireEvent.contextMenu(document.querySelector('[data-row="CAN-1"]') as HTMLElement)
    fireEvent.click(await screen.findByText('Open details'))
    fireEvent.click(screen.getByLabelText(/Next/i))
    fireEvent.click(screen.getByText('Add labels').closest('button') as HTMLElement)
    fireEvent.click(screen.getByRole('button', { name: 'Manage labels…' }))
    // ManageLabelsDialog onShow -> filters by label
    fireEvent.click(screen.getByRole('button', { name: '1 task' }))
    fireEvent.click(screen.getByLabelText('Remove Labels filter'))
    // Peek -> New milestone
    fireEvent.click(screen.getByRole('button', { name: /^Milestone/ }))
    fireEvent.click(screen.getByRole('option', { name: /New milestone/ }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Close' }))
    // Close Peek via Escape
    fireEvent.keyDown(document.body, { key: 'Escape' })
    // Context menu on CAN-1 -> Start agent run
    fireEvent.contextMenu(document.querySelector('[data-row="CAN-1"]') as HTMLElement)
    fireEvent.click(await screen.findByText('Start agent run'))
    fireEvent.keyDown(document.body, { key: 'Escape' })
    // Bulk bar: patchMany + Labels -> Manage labels + More -> Cancel tasks
    fireEvent.click(screen.getAllByLabelText('Select task')[0] as HTMLElement)
    const bar = screen.getByRole('toolbar', { name: 'Bulk actions' })
    fireEvent.click(within(bar).getByRole('button', { name: 'Priority' }))
    fireEvent.click(screen.getByRole('option', { name: 'High' }))
    fireEvent.click(within(bar).getByRole('button', { name: 'Labels' }))
    fireEvent.click(screen.getByRole('button', { name: 'Manage labels…' }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Close' }))
    fireEvent.click(within(bar).getByLabelText('More bulk actions'))
    fireEvent.click(screen.getByRole('menuitem', { name: /Cancel/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    fireEvent.click(within(bar).getByLabelText('Clear selection'))
    // More menu dialogs open & close: ManageViews, Export, Trash
    for (const label of [/Export/, /Trash/]) {
      fireEvent.click(screen.getAllByRole('button', { name: 'More' })[0] as HTMLElement)
      fireEvent.click(screen.getByRole('menuitem', { name: label }))
      fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Close' }))
    }
    fireEvent.click(screen.getByRole('button', { name: /Views/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Manage views…' }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Close' }))
    // Projects tab: row click (onOpen -> full Project page) and Milestones menu item (onMilestones), plus failed createProject
    fireEvent.click(screen.getByRole('tab', { name: /Projects/ }))
    fireEvent.click(screen.getByLabelText('Project actions'))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Milestones' }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Close' }))
    fireEvent.click(screen.getByRole('button', { name: 'Launch' }))
    expect(screen.getByRole('region', { name: 'Launch' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Projects' }))
    // Failed createProject
    props.act.mockResolvedValueOnce({ ok: false, status: 'refused' })
    createCb?.('project')
    const failDlg = await screen.findByRole('dialog')
    fireEvent.change(within(failDlg).getAllByRole('textbox')[0] as HTMLElement, { target: { value: 'Delta' } })
    fireEvent.click(within(failDlg).getByRole('button', { name: /^Create project/ }))
    // Empty state + More -> Milestones with 0 active projects
    cleanup()
    const emptyProps = containerProps({ project: ready([]), task: ready([]), label: ready([]), view: ready([]), milestone: ready([]) })
    render(<kit.LabToastContext.Provider value={() => undefined}><ProjectsContainer {...emptyProps} /></kit.LabToastContext.Provider>)
    fireEvent.click(screen.getAllByRole('button', { name: /New task/ }).at(-1) as HTMLElement)
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    fireEvent.click(screen.getByRole('button', { name: 'More' }))
    fireEvent.click(screen.getByRole('menuitem', { name: /Milestones/ }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Close' }))
  }, 15_000)

  it('isolates task row more-menu trigger and item clicks so they never open the task drawer', () => {
    const model = makeModel()
    const ops = { patch: vi.fn(), patchMany: vi.fn(), remove: vi.fn(), askDelete: vi.fn(), add: vi.fn(), open: vi.fn(), askCancel: vi.fn() }
    render(
      <WorkProvider model={model}>
        <ListView tasks={model.tasks} by="status" ops={ops} peekId={null} sel={new Set()} setSel={vi.fn()} composing={null} setComposing={vi.fn()} total={3} />
      </WorkProvider>,
    )
    const row = document.querySelector('[data-row="CAN-1"]') as HTMLElement
    const moreBtn = within(row).getByRole('button', { name: 'More' })
    fireEvent.click(moreBtn)
    expect(ops.open).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('menuitem', { name: 'Duplicate' }))
    expect(ops.add).toHaveBeenCalledTimes(1)
    expect(ops.open).not.toHaveBeenCalled()

    fireEvent.click(moreBtn)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete…' }))
    expect(ops.askDelete).toHaveBeenCalledWith(['CAN-1'])
    expect(ops.open).not.toHaveBeenCalled()
  })
})

describe('Projects page as a viewer and from its menus', () => {
  const viewer = [{ ...PEOPLE[0]!, spaceRole: 'guest' }, PEOPLE[1]!]
  const data = (person: readonly object[]) => containerProps({
    project: ready([project()]),
    task: ready([task({ id: id('CAN-1'), title: 'Alpha', status: 'todo', assignee: 'atlas', labels: [] })]),
    label: ready(LABELS), milestone: ready([]), view: ready([]), person: ready(person as never),
  })
  const row = (): HTMLElement => document.querySelector('[data-row="CAN-1"]') as HTMLElement

  it('lets a viewer open and link a task but change nothing', async () => {
    const writeText = vi.fn(async () => undefined)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    const props = data(viewer)
    render(<ProjectsContainer {...props} />)
    fireEvent.contextMenu(row())
    expect(screen.getAllByRole('menuitem').map(item => item.textContent)).toEqual(['Open details', 'Copy link'])
    fireEvent.click(screen.getByRole('menuitem', { name: 'Copy link' }))
    expect(writeText).toHaveBeenCalledWith('#/projects/CAN-1')
    fireEvent.contextMenu(row())
    fireEvent.click(screen.getByRole('menuitem', { name: 'Open details' }))
    const drawer = screen.getByRole('complementary', { name: 'Task details' })
    fireEvent.click(within(drawer).getByRole('button', { name: 'Detail options' }))
    expect(screen.queryByRole('menuitem', { name: /Delete/ })).toBeNull()
    fireEvent.keyDown(screen.getAllByRole('menuitem')[0]!, { key: 'Escape' })
    await waitFor(() => { expect(screen.queryByRole('menuitem')).toBeNull() })
    fireEvent.click(within(drawer).getByRole('button', { name: 'Close' }))
    await waitFor(() => { expect(screen.queryByRole('complementary', { name: 'Task details' })).toBeNull() })
    // Away from a row there is nothing to offer.
    fireEvent.contextMenu(screen.getByRole('listbox', { name: 'Task list' }))
    expect(screen.queryByRole('menuitem')).toBeNull()
    // List shortcuts that would change the task do nothing.
    const list = screen.getByRole('listbox', { name: 'Task list' })
    fireEvent.focus(list)
    for (const key of ['x', 'Delete', 'Backspace']) fireEvent.keyDown(list, { key })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(props.act).not.toHaveBeenCalled()
  })

  it('opens the task dialog from C when there is no list to add the row to', () => {
    const nothing = { project: ready([]), task: ready([]), label: ready([]), milestone: ready([]), view: ready([]), person: ready(PEOPLE) }
    render(<ProjectsContainer {...containerProps(nothing)} />)
    fireEvent.keyDown(document.body, { key: 'c' })
    expect(screen.getByRole('dialog')).toBeTruthy()
  })

  it('changes a task from its row menu and opens the label manager there', async () => {
    const props = data(PEOPLE)
    props.act.mockResolvedValue(okRes())
    render(<ProjectsContainer {...props} />)
    fireEvent.contextMenu(row())
    fireEvent.click(screen.getByRole('menuitem', { name: /^Priority/ }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: /Urgent/ }))
    await waitFor(() => { expect(props.act).toHaveBeenCalledWith('updateTask', expect.objectContaining({ patch: { prio: 1 } }), undefined) })
    fireEvent.contextMenu(row())
    fireEvent.click(screen.getByRole('menuitem', { name: /^Labels/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: /Manage labels/ }))
    expect(screen.getByRole('dialog')).toBeTruthy()
  })

  it('closes a task drawer and returns from the full project page via breadcrumb', async () => {
    const props = data(PEOPLE)
    render(<ProjectsContainer {...props} />)
    fireEvent.click(row())
    fireEvent.click(within(screen.getByRole('complementary', { name: 'Task details' })).getByRole('button', { name: 'Close' }))
    await waitFor(() => { expect(screen.queryByRole('complementary', { name: 'Task details' })).toBeNull() })
    fireEvent.click(screen.getByRole('tab', { name: /Projects/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Launch' }))
    expect(screen.getByRole('region', { name: 'Launch' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Projects' }))
    await waitFor(() => { expect(screen.queryByRole('region', { name: 'Launch' })).toBeNull() })
  })

  it('saves a changed goal of a project, offering only goals that are not archived', async () => {
    const props = containerProps({
      project: ready([project({ goalId: 'g-old' })]), task: ready([]), label: ready([]), milestone: ready([]), view: ready([]),
      person: ready(PEOPLE),
      goal: ready([
        { id: 'g-old', rev: 1, title: 'Old goal', archived: true, projects: [] },
        { id: 'g-gone', rev: 1, title: 'Dropped goal', archived: true, projects: [] },
        { id: 'g-new', rev: 1, title: 'New goal', projects: [] },
      ]) as never,
    } as never)
    props.act.mockResolvedValue(okRes())
    render(<ProjectsContainer {...props} />)
    fireEvent.click(screen.getByRole('tab', { name: /Projects/ }))
    fireEvent.click(screen.getAllByRole('button', { name: 'Project actions' })[0] as HTMLElement)
    fireEvent.click(screen.getByRole('menuitem', { name: /Edit/ }))
    const dialog = screen.getByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Linked goal' }))
    expect(screen.queryByRole('option', { name: 'Dropped goal' })).toBeNull()
    expect(screen.getByRole('option', { name: 'Old goal' })).toBeTruthy()
    fireEvent.click(screen.getByRole('option', { name: 'New goal' }))
    fireEvent.click(within(dialog).getByRole('button', { name: /^Save/ }))
    await waitFor(() => { expect(props.act).toHaveBeenCalledWith('updateProject', { id: 'launch', patch: { goalId: 'g-new' } }, undefined) })
    await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
    fireEvent.click(screen.getAllByRole('button', { name: 'Project actions' })[0] as HTMLElement)
    fireEvent.click(screen.getByRole('menuitem', { name: /Edit/ }))
    const again = screen.getByRole('dialog')
    fireEvent.click(within(again).getByRole('button', { name: 'Linked goal' }))
    fireEvent.click(screen.getByRole('option', { name: 'No goal' }))
    fireEvent.click(within(again).getByRole('button', { name: /^Save/ }))
    await waitFor(() => { expect(props.act).toHaveBeenCalledWith('updateProject', { id: 'launch', patch: { goalId: null } }, undefined) })
  })
})

describe('Projects page guards and drawer entries', () => {
  const rows = [
    task({ id: id('CAN-1'), title: 'Alpha', status: 'todo', labels: ['l1'] }),
    task({ id: id('CAN-2'), title: 'Beta', status: 'todo', labels: [] }),
  ]
  const data = (person: readonly object[], projects: readonly object[] = [project()]) => ({ ...containerProps({
    project: ready(projects as never), task: ready(rows), label: ready(LABELS), milestone: ready([]), view: ready([]),
    person: ready(person as never),
  }), openAgentSettings: vi.fn() })

  it('sends nothing for a viewer, also through controls that only styling hides', () => {
    const props = data([{ ...PEOPLE[0]!, spaceRole: 'guest' }, PEOPLE[1]!])
    render(<ProjectsContainer {...props} />)
    for (const check of screen.getAllByRole('button', { name: 'Select task' })) fireEvent.click(check)
    const bulk = within(screen.getByRole('toolbar', { name: 'Bulk actions' }))
    fireEvent.click(bulk.getByRole('button', { name: 'Delete' }))
    for (const check of screen.getAllByRole('button', { name: 'Select task' })) fireEvent.click(check)
    fireEvent.click(within(screen.getByRole('toolbar', { name: 'Bulk actions' })).getByRole('button', { name: /More/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: /Merge/ }))
    fireEvent.click(within(screen.getByRole('toolbar', { name: 'Bulk actions' })).getByRole('button', { name: /More/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: /Cancel/ }))
    fireEvent.click(within(screen.getByRole('toolbar', { name: 'Bulk actions' })).getByRole('button', { name: /Priority/ }))
    fireEvent.click(screen.getByRole('option', { name: /High/ }))
    fireEvent.click(document.querySelector('[data-row="CAN-1"] [data-cell="prio"]') as HTMLElement)
    fireEvent.click(screen.getByRole('option', { name: /High/ }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(props.act).not.toHaveBeenCalled()
  })

  it('removes a label and opens label management from the task drawer', async () => {
    const props = data(PEOPLE)
    props.act.mockResolvedValue(okRes())
    render(<ProjectsContainer {...props} />)
    fireEvent.click(document.querySelector('[data-row="CAN-1"]') as HTMLElement)
    const drawer = screen.getByRole('complementary', { name: 'Task details' })
    const openLabels = () => {
      fireEvent.click(within(drawer).getByRole('button', { name: 'Detail options' }))
      fireEvent.click(screen.getByRole('menuitem', { name: /^Labels/ }))
    }
    openLabels()
    fireEvent.click(screen.getByText('Bug', { selector: '[role^=menuitem] *' }))
    await waitFor(() => { expect(props.act.mock.calls).toEqual([['updateTask', { id: 'CAN-1', patch: { labels: [] } }, undefined]]) })
    openLabels()
    fireEvent.click(screen.getByRole('menuitem', { name: /Manage labels/ }))
    expect(screen.getByRole('dialog')).toBeTruthy()
  })

  it('closes the task drawer and the full project page with Escape', async () => {
    render(<ProjectsContainer {...data(PEOPLE)} />)
    fireEvent.click(document.querySelector('[data-row="CAN-1"]') as HTMLElement)
    fireEvent.keyDown(screen.getByRole('complementary', { name: 'Task details' }), { key: 'Escape' })
    await waitFor(() => { expect(screen.queryByRole('complementary', { name: 'Task details' })).toBeNull() })
    fireEvent.click(screen.getByRole('tab', { name: /Projects/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Launch' }))
    expect(screen.getByRole('region', { name: 'Launch' })).toBeTruthy()
    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() => { expect(screen.queryByRole('region', { name: 'Launch' })).toBeNull() })
  })

  it('opens milestones with no active project to choose', () => {
    render(<ProjectsContainer {...data(PEOPLE, [])} />)
    fireEvent.click(within(screen.getByRole('tablist').closest('[class*="pj-frame"]') as HTMLElement).getAllByRole('button', { name: 'More' })[0]!)
    fireEvent.click(screen.getByRole('menuitem', { name: /Milestones/ }))
    expect(screen.getByRole('dialog')).toBeTruthy()
  })

  it('starts a real agent run from both the task row Play button and the task context-menu Start agent run item', async () => {
    const agentRows = [
      task({ id: id('CAN-1'), title: 'Investigate bug', status: 'todo', assignee: 'atlas', project: 'launch' }),
      task({ id: id('CAN-2'), title: 'Draft changelog', status: 'todo', assignee: 'atlas', project: 'launch' }),
    ]
    const openTaskSession = vi.fn()
    const props = {
      ...containerProps({
        project: ready([project()]),
        task: ready(agentRows),
        label: ready(LABELS),
        milestone: ready([]),
        view: ready([]),
        person: ready(PEOPLE),
      }),
      openTaskSession,
    }
    props.act.mockImplementation(async (action: string) => (
      action === 'startRun'
        ? okRes({ id: 'run-42', session: 'ses-42' })
        : okRes()
    ))
    render(
      <kit.LabToastContext.Provider value={() => undefined}>
        <ProjectsContainer {...props} />
      </kit.LabToastContext.Provider>,
    )

    // 1. Row Play button invokes startRun, patches status to progress, and opens task session.
    const row1 = document.querySelector('[data-row="CAN-1"]') as HTMLElement
    fireEvent.click(within(row1).getByRole('button', { name: 'Start a run with Atlas' }))
    await waitFor(() => {
      expect(props.act).toHaveBeenCalledWith('startRun', {
        agent: 'atlas',
        task: 'CAN-1',
        project: 'launch',
        title: 'Investigate bug',
      }, undefined)
    })
    expect(props.act).toHaveBeenCalledWith('updateTask', { id: 'CAN-1', patch: { status: 'progress' } }, undefined)
    expect(openTaskSession).toHaveBeenCalledWith(expect.objectContaining({
      agent: 'atlas',
      task: 'CAN-1',
      runId: 'run-42',
      sessionId: 'ses-42',
      createIfMissing: true,
    }))

    // 2. Context-menu "Start agent run" on CAN-2 also invokes startRun.
    props.act.mockClear()
    openTaskSession.mockClear()
    const row2 = document.querySelector('[data-row="CAN-2"]') as HTMLElement
    fireEvent.contextMenu(row2, { clientX: 40, clientY: 40 })
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Start agent run' }))
    await waitFor(() => {
      expect(props.act).toHaveBeenCalledWith('startRun', {
        agent: 'atlas',
        task: 'CAN-2',
        project: 'launch',
        title: 'Draft changelog',
      }, undefined)
    })
    expect(openTaskSession).toHaveBeenCalledWith(expect.objectContaining({
      agent: 'atlas',
      task: 'CAN-2',
      runId: 'run-42',
      sessionId: 'ses-42',
      createIfMissing: true,
    }))
  })
})
