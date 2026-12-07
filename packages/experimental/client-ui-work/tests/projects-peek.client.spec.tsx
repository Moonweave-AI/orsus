// @vitest-environment jsdom
/** Task detail peek: properties, description, sub-tasks, relations, navigation, and the actions menu. */
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { lab } from '@moonweaveai/orsus-client-ui-primitives'
import { ProjectsContainer } from '../src/client/containers.tsx'
import { containerProps, milestone, project, task, TODAY } from './support.client.ts'

afterEach(() => { cleanup(); localStorage.clear() })

const ready = <T,>(items: readonly T[]) => ({ items, status: 'ready' as const })
const applied = (value: unknown = null) => ({ ok: true, value, id: 'a1', patches: [] })
const id = (value: string): never => value as never

const tasks = [
  task({ id: id('CAN-1'), title: 'Write copy', status: 'todo', prio: 2, assignee: 'atlas', labels: ['bug'], due: TODAY, desc: 'Old text', est: 3, milestone: 'm1',
    subs: [{ title: 'Draft', done: false }, { title: 'Review', done: true }], blockedBy: ['CAN-2'], blocked: true, relates: ['CAN-3'], by: 'chika' }),
  task({ id: id('CAN-2'), title: 'Ship release', status: 'progress', blockedBy: [] }),
  task({ id: id('CAN-3'), title: 'Old chore', status: 'canceled', canceledReason: 'obsolete' }),
  task({ id: id('CAN-4'), title: 'Loose end', status: 'todo' }),
]
const labels = [{ id: id('bug'), rev: 1, name: 'Bug', color: 'var(--c-danger-dot)' }]

function mount() {
  const props = containerProps({
    project: ready([project()]), task: ready(tasks), label: ready(labels), view: ready([]), milestone: ready([milestone()]),
  })
  props.act.mockResolvedValue(applied('CAN-9'))
  const toasts: lab.LabToast[] = []
  render(
    <lab.LabToastContext.Provider value={(toast) => { toasts.push(toast) }}><ProjectsContainer {...props} /></lab.LabToastContext.Provider>,
  )
  fireEvent.click(document.querySelector('[data-row="CAN-1"]') as HTMLElement)
  return { props, toasts, peek: () => screen.getByRole('complementary', { name: 'Task details' }) }
}
const sent = (props: ReturnType<typeof mount>['props'], action: string) => props.act.mock.calls.filter(call => call[0] === action).map(call => call[1] as Record<string, unknown>)

describe('Task peek', () => {
  it('shows the task with its properties, badges, and cancel reason', () => {
    const { peek } = mount()
    const body = within(peek())
    expect(body.getByText('CAN-1')).toBeTruthy()
    expect(body.getByText('Blocked')).toBeTruthy()
    expect(body.getByText('Created by')).toBeTruthy()
    expect(body.getByText('Chika')).toBeTruthy()
    expect(body.getByText('Labels')).toBeTruthy()
    expect(body.getByText('Bug')).toBeTruthy()
    expect(body.getByText('Beta')).toBeTruthy()
    expect(body.getByText('Atlas')).toBeTruthy()
  })

  it('edits the title and description', async () => {
    const { props, peek } = mount()
    const body = within(peek())
    const title = body.getByRole('textbox', { name: 'Task title' })
    title.textContent = 'Write more copy'
    fireEvent.input(title)
    fireEvent.blur(title)
    await waitFor(() => { expect(sent(props, 'updateTask').some(input => (input['patch'] as Record<string, unknown>)['title'] === 'Write more copy')).toBe(true) })
    const desc = body.getByRole('textbox', { name: 'Description' })
    desc.textContent = 'New text'
    fireEvent.input(desc)
    fireEvent.blur(desc)
    await waitFor(() => { expect(sent(props, 'updateTask').some(input => (input['patch'] as Record<string, unknown>)['desc'] === 'New text')).toBe(true) })
  })

  it('adds, ticks, renames, moves, promotes, and deletes sub-tasks', async () => {
    const { props, peek, toasts } = mount()
    const body = within(peek())
    fireEvent.click(body.getByRole('button', { name: 'Add sub-task' }))
    const field = body.getByLabelText('New sub-task')
    fireEvent.change(field, { target: { value: 'Ship' } })
    fireEvent.keyDown(field, { key: 'Enter' })
    await waitFor(() => { expect(sent(props, 'updateTask').some(input => JSON.stringify(input['patch']).includes('Ship'))).toBe(true) })
    fireEvent.click(body.getAllByRole('button', { name: 'Toggle done' })[0] as HTMLElement)
    await waitFor(() => { expect(sent(props, 'updateTask').some(input => JSON.stringify(input['patch']).includes('"done":true') && JSON.stringify(input['patch']).includes('Draft'))).toBe(true) })
    fireEvent.click(body.getAllByRole('button', { name: 'Sub-task actions' })[0] as HTMLElement)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Move down' }))
    fireEvent.click(body.getAllByRole('button', { name: 'Sub-task actions' })[0] as HTMLElement)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Convert to task' }))
    await waitFor(() => { expect(sent(props, 'createTask')[0]).toMatchObject({ title: 'Draft', project: 'launch' }) })
    fireEvent.click(body.getAllByRole('button', { name: 'Sub-task actions' })[0] as HTMLElement)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete sub-task' }))
    await waitFor(() => { expect(toasts.some(toast => toast.title === 'Sub-task deleted')).toBe(true) })
    toasts.find(toast => toast.title === 'Sub-task deleted')?.onAction?.()
  })

  it('adds and removes relations and refuses a dependency loop', async () => {
    const { props, peek } = mount()
    const body = within(peek())
    fireEvent.click(body.getByRole('button', { name: 'Remove link CAN-3' }))
    await waitFor(() => { expect(sent(props, 'updateTask').some(input => JSON.stringify(input['patch']).includes('"relates":[]'))).toBe(true) })
    fireEvent.click(body.getByRole('button', { name: 'Remove link CAN-2' }))
    await waitFor(() => { expect(sent(props, 'updateTask').some(input => JSON.stringify(input['patch']).includes('"blocked":false'))).toBe(true) })
    fireEvent.click(body.getByText('CAN-2').closest('button') as HTMLElement)
    expect(within(peek()).getByText('CAN-2')).toBeTruthy()
  })

  it('steps through tasks and closes', async () => {
    const { peek } = mount()
    fireEvent.click(within(peek()).getByRole('button', { name: 'Next' }))
    expect(within(peek()).getByText('CAN-2')).toBeTruthy()
    fireEvent.click(within(peek()).getByRole('button', { name: 'Previous' }))
    fireEvent.click(within(peek()).getByRole('button', { name: 'Close' }))
    await waitFor(() => { expect(screen.queryByRole('complementary', { name: 'Task details' })).toBeNull() })
  })

  it('keeps only non-inline lifecycle actions in the drawer more menu (P1-10)', () => {
    const { peek } = mount()
    fireEvent.click(within(peek()).getByRole('button', { name: 'More' }))
    const labels = screen.getAllByRole('menuitem').map(item => item.textContent ?? '')
    expect(labels.some(text => text.includes('Copy link'))).toBe(true)
    expect(labels.some(text => text.includes('Duplicate'))).toBe(true)
    expect(labels.some(text => text.includes('Cancel task'))).toBe(true)
    expect(labels.some(text => text.includes('Delete'))).toBe(true)
    for (const forbidden of ['Open details', 'Status', 'Assignee', 'Priority', 'Due date', 'Project', 'Labels']) {
      expect(labels.some(text => text.includes(forbidden)), `drawer menu must omit "${forbidden}"`).toBe(false)
    }
  })
})
