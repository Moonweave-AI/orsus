// @vitest-environment jsdom
/** Dialogs reached from the More menu and project cards: labels, milestones, trash, merge, cancel, settings, import, export, activity. */
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { kit } from '@moonweaveai/orsus-client-ui-primitives'
import { ProjectsContainer } from '../src/client/containers.tsx'
import { containerProps, milestone, project, task } from './support.client.ts'

afterEach(() => { cleanup(); localStorage.clear() })

const ready = <T,>(items: readonly T[]) => ({ items, status: 'ready' as const })
const applied = (value: unknown = null) => ({ ok: true, value, id: 'a1', patches: [] })
const id = (value: string): never => value as never

const tasks = [
  task({ id: id('CAN-1'), title: 'Write copy', status: 'todo', labels: ['bug'], assignee: 'atlas', milestone: 'm1' }),
  task({ id: id('CAN-2'), title: 'Ship release', status: 'progress', labels: ['bug'] }),
  task({ id: id('CAN-5'), title: 'Gone', status: 'todo', trashed: true }),
]
const labels = [{ id: id('bug'), rev: 1, name: 'Bug', color: 'var(--c-danger-dot)' }, { id: id('ui'), rev: 1, name: 'UI', color: 'var(--c-info-dot)' }]
const views = [{ id: id('v1'), rev: 1, name: 'Mine', owner: 'chika', layout: 'list' as const, filters: { label: ['bug'] }, q: '' }]

function mount() {
  const props = containerProps({
    project: ready([project(), project({ id: id('kb'), name: 'Knowledge' })]), task: ready(tasks), label: ready(labels), view: ready(views), milestone: ready([milestone()]),
  })
  props.act.mockResolvedValue(applied('x'))
  props.activity.mockResolvedValue({ ok: true, value: { items: [
    { id: 'e1', at: 0, actor: { kind: 'agent', id: 'atlas' }, op: 'updateTask', kind: 'routine', result: 'applied', target: { kind: 'task', id: 'CAN-1', label: 'x' }, text: { key: 'task.updated', params: { id: 'CAN-1', fields: 'status' } }, undoable: true },
    { id: 'e2', at: 0, actor: { kind: 'human', id: 'chika' }, op: 'x', kind: 'routine', result: 'undone', target: { kind: 'label', id: 'bug', label: 'x' }, text: { key: 'unknown.key' }, undoable: false },
    { id: 'e3', at: 0, actor: { kind: 'human', id: 'chika' }, op: 'x', kind: 'routine', result: 'pending', target: { kind: 'doc', id: 'd', label: 'x' }, text: { key: 'task.updated' }, undoable: false },
  ], nextCursor: null } })
  props.undo.mockResolvedValue({ ok: true, value: null })
  render(<kit.LabToastContext.Provider value={() => undefined}><ProjectsContainer {...props} /></kit.LabToastContext.Provider>)
  return props
}
const more = (item: RegExp): void => {
  // The page's own menu comes before the rows' menus of the same name.
  fireEvent.click(screen.getAllByRole('button', { name: 'More' })[0]!)
  fireEvent.click(screen.getByRole('menuitem', { name: item }))
}
const called = (props: ReturnType<typeof mount>, action: string) => (
  props.act.mock.calls.filter(call => call[0] === action).map(call => call[1] as Record<string, unknown>)
)

describe('More menu dialogs', () => {
  it('manages labels: create, recolor, rename, merge, delete', async () => {
    const props = mount()
    more(/Manage labels/)
    const dialog = screen.getByRole('dialog', { name: 'Manage labels' })
    fireEvent.change(within(dialog).getByLabelText('New label name'), { target: { value: 'Docs' } })
    fireEvent.click(within(dialog).getByText('Create'))
    await waitFor(() => { expect(called(props, 'label.create')[0]).toMatchObject({ name: 'Docs' }) })
    fireEvent.click(within(dialog).getAllByLabelText('Change color')[0] as HTMLElement)
    fireEvent.click(screen.getAllByRole('radio', { name: 'Color 1' }).at(-1) as HTMLElement)
    await waitFor(() => { expect(called(props, 'label.recolor')[0]).toMatchObject({ id: 'bug' }) })
    const name = within(dialog).getAllByLabelText('Label name')[0] as HTMLElement
    fireEvent.change(name, { target: { value: 'Defect' } })
    fireEvent.blur(name)
    await waitFor(() => { expect(called(props, 'label.rename')[0]).toEqual({ id: 'bug', name: 'Defect' }) })
    fireEvent.click(within(dialog).getAllByLabelText('Merge into another label')[0] as HTMLElement)
    fireEvent.click(within(dialog).getByRole('button', { name: 'UI' }))
    await waitFor(() => { expect(called(props, 'label.delete')[0]).toEqual({ id: 'bug' }) })
    expect(called(props, 'updateTask')).toHaveLength(2)
    expect(called(props, 'updateView')[0]).toMatchObject({ id: 'v1' })
    fireEvent.click(within(dialog).getAllByLabelText('Delete label')[1] as HTMLElement)
    fireEvent.click(screen.getAllByRole('button', { name: 'Delete label' }).at(-1) as HTMLElement)
    await waitFor(() => { expect(called(props, 'label.delete')).toHaveLength(2) })
  })

  it('lists, renames, and removes milestones', async () => {
    const props = mount()
    more(/Milestones/)
    const dialog = screen.getByRole('dialog', { name: 'Milestones' })
    fireEvent.change(within(dialog).getByLabelText('New milestone name'), { target: { value: 'GA' } })
    fireEvent.click(within(dialog).getByText('Add'))
    await waitFor(() => { expect(called(props, 'createMilestone')[0]).toMatchObject({ project: 'launch', title: 'GA' }) })
    const field = within(dialog).getByLabelText('Milestone name')
    fireEvent.change(field, { target: { value: 'Public beta' } })
    fireEvent.blur(field)
    await waitFor(() => { expect(called(props, 'updateMilestone')[0]).toMatchObject({ id: 'm1', patch: { title: 'Public beta' } }) })
    fireEvent.change(within(dialog).getAllByLabelText('Date')[1] as HTMLElement, { target: { value: '2026-12-11' } })
    fireEvent.click(within(dialog).getByLabelText('Delete milestone'))
    await waitFor(() => { expect(called(props, 'deleteMilestone')[0]).toEqual({ id: 'm1' }) })
  })

  it.each([
    [/Milestones/, 'Milestones', 'New milestone name', 'createMilestone'],
    [/Manage labels/, 'Manage labels', 'New label name', 'label.create'],
  ])('sends one new record when Enter is pressed again in %s', (item, title, label, action) => {
    const props = mount()
    more(item)
    props.act.mockReturnValue(new Promise(() => undefined))
    const field = within(screen.getByRole('dialog', { name: title })).getByLabelText(label)
    fireEvent.change(field, { target: { value: 'GA' } })
    fireEvent.keyDown(field, { key: 'Enter' })
    fireEvent.keyDown(field, { key: 'Enter' })
    expect(called(props, action)).toHaveLength(1)
  })

  it('restores and purges trashed tasks', async () => {
    const props = mount()
    more(/Trash/)
    fireEvent.click(screen.getByText('Restore'))
    await waitFor(() => { expect(called(props, 'restoreTask')[0]).toEqual({ id: 'CAN-5' }) })
    fireEvent.click(screen.getByText('Empty trash…'))
    fireEvent.click(screen.getAllByRole('button', { name: 'Delete forever' }).at(-1) as HTMLElement)
    await waitFor(() => { expect(called(props, 'purgeTask')[0]).toEqual({ id: 'CAN-5' }) })
  })

  it('exports the shown tasks as CSV or JSON', () => {
    mount()
    more(/Export/)
    const dialog = screen.getByRole('dialog', { name: 'Export tasks' })
    expect(within(dialog).getByLabelText('Preview').textContent).toContain('CAN-1,Write copy,todo')
    fireEvent.click(within(dialog).getByRole('button', { name: 'JSON' }))
    expect(within(dialog).getByLabelText('Preview').textContent).toContain('"title": "Write copy"')
    for (const column of ['ID', 'Title', 'Status', 'Priority', 'Assignee', 'Project', 'Labels', 'Due date']) fireEvent.click(within(dialog).getByRole('button', { name: column }))
    expect(within(dialog).getByText('Pick at least one column.')).toBeTruthy()
  })

  it('imports valid rows, reports bad rows, and creates missing labels', async () => {
    const props = mount()
    more(/Import CSV/)
    const dialog = screen.getByRole('dialog', { name: 'Import tasks' })
    const area = within(dialog).getByLabelText('CSV content')
    fireEvent.change(area, { target: { value: 'name\nx' } })
    expect(within(dialog).getByText('The first row needs a "title" column.')).toBeTruthy()
    fireEvent.change(area, { target: { value: 'title,status,priority,assignee,project,labels,due\nNew one,todo,2,atlas,Launch,Fresh;Bug,2026-12-10\nWrite copy,,,,,,\n,done,9,nobody,nowhere,,12/10\n"Quoted, title",,,,,,' } })
    expect(within(dialog).getByText(/Row 4:/).textContent).toContain('Empty title')
    fireEvent.click(within(dialog).getByRole('button', { name: /Import 2 tasks/ }))
    await waitFor(() => { expect(called(props, 'createTask')).toHaveLength(2) })
    expect(called(props, 'label.create')[0]).toEqual({ name: 'Fresh' })
    expect(called(props, 'createTask')[0]).toMatchObject({ title: 'New one', status: 'todo', prio: 2, assignee: 'atlas' })
  })

  it('shows the activity log, filters it, undoes an entry, and opens a task', async () => {
    const props = mount()
    more(/Activity/)
    await screen.findByText(/changed CAN-1 \(status\)/)
    expect(screen.getByText('unknown.key', { exact: false })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Agents' }))
    expect(screen.queryByText('unknown.key', { exact: false })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    await waitFor(() => { expect(props.undo).toHaveBeenCalledWith('e1') })
    fireEvent.click(screen.getByRole('button', { name: 'Review' }))
  })

  it('renders orsus:// links in activity log entries via EntityRichText (P1-09)', async () => {
    const props = mount()
    props.activity.mockResolvedValueOnce({
      ok: true,
      value: {
        items: [
          {
            id: 'e-rich',
            at: Date.now() - 1_000,
            actor: { kind: 'agent', id: 'atlas' },
            target: { kind: 'task', id: 'CAN-1' },
            action: 'updateTask',
            result: 'applied',
            undoable: false,
            text: { key: 'task.created', params: { title: 'See [Release Spec](orsus://doc/doc-1)' } },
          },
        ],
        nextCursor: null,
      },
    })
    more(/Activity/)
    const dialog = await screen.findByRole('dialog', { name: 'Activity' })
    await waitFor(() => { expect(within(dialog).getByText('Release Spec')).toBeTruthy() })
    expect(dialog.textContent).not.toContain('orsus://doc/')
  })

  it('edits project settings, archives, and deletes with a destination for its tasks', async () => {
    const props = mount()
    fireEvent.click(screen.getByRole('tab', { name: /Projects/ }))
    fireEvent.click(screen.getAllByRole('button', { name: 'Project actions' })[0] as HTMLElement)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Edit project…' }))
    const dialog = screen.getByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText('Project name'), { target: { value: 'Launch 2' } })
    fireEvent.change(within(dialog).getByLabelText('Description'), { target: { value: 'About' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'At risk' }))
    fireEvent.change(within(dialog).getByLabelText('Due date'), { target: { value: '2026-12-16' } })
    fireEvent.click(within(dialog).getByText('Save'))
    await waitFor(() => { expect(called(props, 'updateProject')[0]).toMatchObject({ id: 'launch', patch: { health: 'risk', description: 'About' } }) })
    expect(called(props, 'renameProject')[0]).toEqual({ id: 'launch', name: 'Launch 2' })
    fireEvent.click(screen.getAllByRole('button', { name: 'Project actions' })[0] as HTMLElement)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Edit project…' }))
    fireEvent.click(screen.getByText('Archive'))
    await waitFor(() => { expect(called(props, 'archiveProject')[0]).toEqual({ id: 'launch' }) })
    fireEvent.click(screen.getAllByRole('button', { name: 'Project actions' })[0] as HTMLElement)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Edit project…' }))
    fireEvent.click(screen.getByText('Delete…'))
    fireEvent.click(screen.getByRole('button', { name: 'Delete project', hidden: false }))
    await waitFor(() => { expect(called(props, 'deleteProject')[0]).toEqual({ id: 'launch' }) })
  })

  it('moves tasks to another project before deleting the project', async () => {
    const props = mount()
    fireEvent.click(screen.getByRole('tab', { name: /Projects/ }))
    fireEvent.click(screen.getAllByRole('button', { name: 'Project actions' })[0] as HTMLElement)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Edit project…' }))
    fireEvent.click(screen.getByText('Delete…'))
    fireEvent.click(screen.getByRole('button', { name: 'Where tasks go' }))
    fireEvent.click(screen.getByRole('option', { name: /Move to "Knowledge"/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Delete project' }))
    await waitFor(() => { expect(called(props, 'deleteProject')).toHaveLength(1) })
    expect(called(props, 'moveTask').map(input => input['project'])).toEqual(['kb', 'kb'])
  })

  it('saves, renames, duplicates, and deletes views', async () => {
    const props = mount()
    fireEvent.click(screen.getByRole('button', { name: /Views/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Manage views…' }))
    const dialog = screen.getByRole('dialog', { name: 'Manage views' })
    const field = within(dialog).getByLabelText('View name')
    fireEvent.change(field, { target: { value: '' } })
    fireEvent.blur(field)
    expect(within(dialog).getByText('Name is empty.')).toBeTruthy()
    fireEvent.change(field, { target: { value: 'Renamed' } })
    fireEvent.blur(field)
    await waitFor(() => { expect(called(props, 'renameView')[0]).toEqual({ id: 'v1', name: 'Renamed' }) })
    fireEvent.click(within(dialog).getByLabelText('Duplicate view'))
    await waitFor(() => { expect(called(props, 'createView')[0]).toMatchObject({ name: 'Mine (copy)' }) })
    fireEvent.click(within(dialog).getByLabelText('Delete view'))
    await waitFor(() => { expect(called(props, 'deleteView')[0]).toEqual({ id: 'v1' }) })
  })

  it('cancels a task with a reason and merges two selected tasks', async () => {
    const props = mount()
    fireEvent.contextMenu(document.querySelector('[data-row="CAN-1"]') as HTMLElement)
    fireEvent.click(await screen.findByText('Cancel task…'))
    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'dup' } })
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel task' }))
    await waitFor(() => { expect(called(props, 'cancelTask')[0]).toMatchObject({ id: 'CAN-1', reason: 'dup' }) })
    for (const box of screen.getAllByLabelText('Select task')) fireEvent.click(box)
    fireEvent.click(screen.getByRole('button', { name: 'More bulk actions' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Merge these two…' }))
    const dialog = screen.getByRole('dialog', { name: 'Merge tasks' })
    fireEvent.click(within(dialog).getAllByRole('radio')[1] as HTMLElement)
    fireEvent.click(within(dialog).getByRole('button', { name: 'Merge' }))
    await waitFor(() => { expect(called(props, 'mergeTasks')).toHaveLength(1) })
  })
})

describe('a dialog of the page', () => {
  it('closes when an address change shows another tab', () => {
    const props = containerProps({ project: ready([project()]), task: ready(tasks), label: ready(labels) })
    const page = (tab: 'tasks' | 'projects') => (
      <kit.LabToastContext.Provider value={() => undefined}>
        <ProjectsContainer {...props} useWorkTab={select => select(tab)} />
      </kit.LabToastContext.Provider>
    )
    const { rerender } = render(page('tasks'))
    more(/Manage labels/)
    expect(screen.getByRole('dialog', { name: 'Manage labels' })).toBeDefined()
    rerender(page('projects'))
    expect(screen.queryByRole('dialog', { name: 'Manage labels' })).toBeNull()
  })
})

describe('a label name closed without a blur', () => {
  it('is stored', async () => {
    const props = mount()
    more(/Manage labels/)
    const dialog = screen.getByRole('dialog', { name: 'Manage labels' })
    fireEvent.change(within(dialog).getAllByLabelText('Label name')[0] as HTMLElement, { target: { value: 'Defect' } })
    cleanup()
    await waitFor(() => { expect(called(props, 'label.rename')[0]).toEqual({ id: 'bug', name: 'Defect' }) })
  })
})
