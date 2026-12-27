// @vitest-environment jsdom
/** Deep coverage for Peek, PeekParts (Subtasks, RelationsEditor, TaskRunCard, TaskComments, TaskAttachments), and TimelineView. */
import { afterEach, describe, expect, it, vi, type Mock } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { kit } from '@moonweaveai/orsus-client-ui-primitives'
import { NewProjectDialog } from '../src/client/projects/Flows.tsx'
import { Peek } from '../src/client/projects/Peek.tsx'
import { RelationsEditor, Subtasks, TaskAttachments, TaskComments, TaskRunCard } from '../src/client/projects/PeekParts.tsx'
import { TimelineView } from '../src/client/projects/TimelineView.tsx'
import { WorkProvider, buildModel, type WorkModel } from '../src/client/projects/model.tsx'
import { milestone, project, stateOf, t, task, TODAY } from './support.client.ts'
import type { Task } from '../src/client/projects/model.tsx'

afterEach(cleanup)

const ready = <T,>(items: readonly T[]) => ({ items, status: 'ready' as const })
const id = (value: string): never => value as never
const okRes = (value: unknown = 'CAN-99') => ({ ok: true as const, value, id: 'a1', patches: [] })

function makeModel<R = Mock<() => Promise<ReturnType<typeof okRes>>>>(
  extraKinds: Record<string, { items: readonly unknown[]; status: 'ready' }> = {},
  run: R = vi.fn(async () => okRes()) as R,
): { model: WorkModel; run: R } {
  const state = stateOf({
    project: ready([project(), project({ id: id('empty'), name: 'Empty' })]),
    task: ready([
      task({
        id: id('CAN-1'), title: 'Task One', status: 'canceled', canceledReason: 'dup', blocked: true,
        assignee: 'atlas', by: 'alice', labels: ['bug'], milestone: 'm1', desc: 'Old desc',
        start: TODAY - 2, due: TODAY + 10, subs: [{ title: 'Sub A', done: false }, { title: 'Sub B', done: true }],
      }),
      task({ id: id('CAN-2'), title: 'Task Two', status: 'done', assignee: null, labels: [], start: TODAY, due: TODAY + 1, blockedBy: ['CAN-1'] }),
      task({ id: id('CAN-3'), title: 'Undated', status: 'todo', assignee: 'alice', start: null, due: null, blockedBy: ['CAN-2'] }),
    ]),
    label: ready([{ id: id('bug'), rev: 1, name: 'Bug', color: 'var(--dsw-cat-rose)' }]),
    milestone: ready([milestone({ id: id('m1'), at: TODAY + 3 }), milestone({ id: id('m2'), title: 'Later', at: TODAY + 8 })]),
    person: ready([
      { id: 'alice', kind: 'human', name: 'Alice', status: 'active', self: true },
      { id: 'atlas', kind: 'agent', name: 'Atlas', status: 'active' },
    ]),
    ...extraKinds,
  })
  const model = buildModel(state, TODAY, run as never, t, 'en', { activity: vi.fn(async () => ({ ok: true, value: { items: [], nextCursor: null } })) as never, undo: vi.fn() as never })
  return { model, run }
}

describe('Peek & PeekParts', () => {
  it('covers Peek header nav, copy link, properties, milestones, and description', () => {
    const writeText = vi.fn(async () => undefined)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    const { model } = makeModel()
    const onPatch = vi.fn(); const onClose = vi.fn(); const onNav = vi.fn(); const onOpen = vi.fn(); const onMilestones = vi.fn()
    const view = render(
      <kit.LabToastContext.Provider value={() => undefined}>
        <WorkProvider model={model}>
          <Peek task={model.tasks[0]!} all={[...model.tasks]} onPatch={onPatch} onClose={onClose} onNav={onNav} onOpen={onOpen}
            onManageLabels={vi.fn()} onMilestones={onMilestones} />
        </WorkProvider>
      </kit.LabToastContext.Provider>,
    )
    expect(screen.getByText(/dup/)).toBeTruthy()
    // Prev / Next / Copy
    fireEvent.click(screen.getByLabelText(/Previous/i))
    fireEvent.click(screen.getByLabelText(/Next/i))
    expect(onNav).toHaveBeenCalledWith(-1)
    expect(onNav).toHaveBeenCalledWith(1)
    fireEvent.click(screen.getByRole('button', { name: 'Detail options' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Copy link' }))
    expect(writeText).toHaveBeenCalledWith('#/projects/CAN-1')
    // Labels picker trigger
    fireEvent.click(screen.getAllByText('Bug').map(node => node.closest('button')).find(node => node !== null) as HTMLElement)
    fireEvent.click(screen.getByRole('option', { name: /Bug/ }))
    expect(onPatch).toHaveBeenCalledWith({ labels: [] })
    // Milestone select -> New milestone, pick Later (m2), and No milestone
    fireEvent.click(screen.getByRole('button', { name: /Beta/ }))
    fireEvent.click(screen.getByRole('option', { name: /New milestone/ }))
    expect(onMilestones).toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: /Beta/ }))
    fireEvent.click(screen.getByRole('option', { name: /Later/ }))
    expect(onPatch).toHaveBeenCalledWith({ milestone: 'm2' })
    fireEvent.click(screen.getByRole('button', { name: /Beta/ }))
    fireEvent.click(screen.getByRole('option', { name: /No milestone/ }))
    expect(onPatch).toHaveBeenCalledWith({ milestone: null })
    // Assignee InlineProperty onChange
    fireEvent.click(screen.getByRole('button', { name: /Atlas/ }))
    fireEvent.click(screen.getByRole('option', { name: 'Unassigned' }))
    expect(onPatch).toHaveBeenCalledWith({ assignee: null })
    // Due date InlineProperty onChange (clear date & pick a date)
    fireEvent.click(screen.getByRole('button', { name: /Dec 24/ }))
    fireEvent.click(screen.getByRole('button', { name: /Clear/i }))
    expect(onPatch).toHaveBeenCalledWith({ due: null })
    fireEvent.click(screen.getByRole('button', { name: /Dec 24/ }))
    fireEvent.click(screen.getAllByRole('gridcell')[15] as HTMLElement)
    expect(onPatch.mock.calls.some(([p]) => typeof (p as { due?: unknown }).due === 'number')).toBe(true)
    // Estimate InlineProperty onChange
    fireEvent.click(screen.getByRole('button', { name: /Set estimate/i }))
    const numIn = screen.getByLabelText('Estimate')
    numIn.textContent = '5'
    fireEvent.keyDown(numIn, { key: 'Enter' })
    expect(onPatch).toHaveBeenCalledWith({ est: 5 })
    // Title & Description InlineText commit with unchanged text (and bare task with desc===undefined)
    const titleEl = screen.getByRole('textbox', { name: 'Task title' })
    fireEvent.blur(titleEl)
    const descEl = screen.getByRole('textbox', { name: 'Description' })
    fireEvent.blur(descEl)
    // Render minimal task with unknown project, null due, no labels, no menu
    const { desc: _desc, ...t1Base } = model.tasks[1]!
    const bare = { ...t1Base, project: 'unknown-proj', due: null, milestone: null }
    view.rerender(
      <kit.LabToastContext.Provider value={() => undefined}>
        <WorkProvider model={model}>
          <Peek task={bare} all={[...model.tasks]} onPatch={onPatch} onClose={onClose} onNav={onNav} onOpen={onOpen} />
        </WorkProvider>
      </kit.LabToastContext.Provider>,
    )
    expect(screen.getByText('unknown-proj')).toBeTruthy()
    expect(screen.getByText('Add labels')).toBeTruthy()
    const bareDesc = screen.getByRole('textbox', { name: 'Description' })
    fireEvent.blur(bareDesc)
  })

  it('covers Subtasks add, escape, empty blur, toggle, reorder, convert to task, and delete with undo', async () => {
    const run = vi.fn(async () => okRes('CAN-88'))
    const { model } = makeModel({}, run)
    const toasts: kit.LabToast[] = []
    render(
      <kit.LabToastContext.Provider value={(toast) => { toasts.push(toast) }}>
        <WorkProvider model={model}><Subtasks task={model.tasks[0]!} /></WorkProvider>
      </kit.LabToastContext.Provider>,
    )
    // Add: empty Enter closes, Escape closes, empty blur closes, non-empty Enter adds
    fireEvent.click(screen.getByLabelText('Add sub-task'))
    fireEvent.keyDown(screen.getByLabelText('New sub-task'), { key: 'Enter' })
    fireEvent.click(screen.getByLabelText('Add sub-task'))
    fireEvent.keyDown(screen.getByLabelText('New sub-task'), { key: 'Escape' })
    fireEvent.click(screen.getByLabelText('Add sub-task'))
    fireEvent.blur(screen.getByLabelText('New sub-task'))
    fireEvent.click(screen.getByLabelText('Add sub-task'))
    const input = screen.getByLabelText('New sub-task')
    fireEvent.keyDown(input, { key: 'a' })
    fireEvent.change(input, { target: { value: 'Sub C' } })
    fireEvent.blur(input)
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => { expect(run).toHaveBeenCalledWith(expect.objectContaining({ action: 'updateTask' }), false) })
    // Rename sub-task inline (changed and unchanged)
    const [subTitle, subTitle2] = screen.getAllByRole('textbox', { name: 'Sub-task title' })
    if (subTitle !== undefined) {
      subTitle.textContent = 'Sub A renamed'
      fireEvent.input(subTitle)
      fireEvent.blur(subTitle)
    }
    if (subTitle2 !== undefined) fireEvent.blur(subTitle2)
    // Toggle done
    fireEvent.click(screen.getAllByLabelText('Toggle done')[0] as HTMLElement)
    // Reorder down on first, reorder up on second
    fireEvent.click(screen.getAllByLabelText('Sub-task actions')[0] as HTMLElement)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Move down' }))
    fireEvent.click(screen.getAllByLabelText('Sub-task actions')[1] as HTMLElement)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Move up' }))
    // Convert to task
    fireEvent.click(screen.getAllByLabelText('Sub-task actions')[0] as HTMLElement)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Convert to task' }))
    await waitFor(() => { expect(run).toHaveBeenCalledWith(expect.objectContaining({ action: 'createTask' }), false) })
    // Delete with Undo toast
    fireEvent.click(screen.getAllByLabelText('Sub-task actions')[0] as HTMLElement)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete sub-task' }))
    toasts.at(-1)?.onAction?.()
  })

  it('stores a title typed into a sub-task whose row moves or goes away in the newest list', () => {
    const { model } = makeModel()
    const sub = (title: string) => ({ title: [title, title] as [string, string], done: false })
    const onPatch = vi.fn()
    const page = (subs: ReturnType<typeof sub>[]) => (
      <kit.LabToastContext.Provider value={() => undefined}>
        <WorkProvider model={model}><Subtasks task={{ ...model.tasks[0]!, subs }} onPatch={onPatch} /></WorkProvider>
      </kit.LabToastContext.Provider>
    )
    const typeInSecond = (): void => {
      const field = screen.getAllByRole('textbox', { name: 'Sub-task title' })[1]!
      field.textContent = 'Typed'
      fireEvent.input(field)
    }
    const view = render(page([sub('First'), sub('Second')]))
    typeInSecond()
    view.rerender(page([sub('Second')]))
    expect(onPatch).toHaveBeenCalledExactlyOnceWith({ subs: [sub('Typed')] })
    onPatch.mockClear()
    view.rerender(page([sub('First'), sub('Second')]))
    typeInSecond()
    view.rerender(page([sub('First')]))
    expect(onPatch).not.toHaveBeenCalled()
  })

  it('covers RelationsEditor cycle check, relates add/remove, missing link, and onOpen', async () => {
    const { model } = makeModel()
    const t1 = { ...model.tasks[0]!, blockedBy: ['missing-id', 'CAN-4'], relates: ['CAN-3'] }
    const t2 = { ...model.tasks[1]!, blockedBy: ['CAN-1'] }
    const t3 = { ...model.tasks[2]!, blockedBy: ['CAN-5'] }
    const { blockedBy: _bb2, ...t2Base } = model.tasks[2]!
    const t4 = { ...t2Base, id: 'CAN-4', title: ['Task Four', 'Task Four'] as [string, string] }
    const t5 = { ...model.tasks[2]!, id: 'CAN-5', title: ['Task Five', 'Task Five'] as [string, string], blockedBy: ['CAN-3'] }
    const onPatch = vi.fn(); const onOpen = vi.fn()
    render(
      <WorkProvider model={model}>
        <RelationsEditor task={t1} all={[t1, t2, t3, t4, t5]} onPatch={onPatch} onOpen={onOpen} />
      </WorkProvider>,
    )
    // Click existing relates link -> onOpen
    fireEvent.click(screen.getByText('Undated').closest('button') as HTMLElement)
    expect(onOpen).toHaveBeenCalledWith('CAN-3')
    // Remove relates link and blockedBy link
    fireEvent.click(screen.getByLabelText(/Remove link CAN-3/))
    expect(onPatch).toHaveBeenCalledWith({ relates: [] })
    fireEvent.click(screen.getByLabelText(/Remove link CAN-4/))
    expect(onPatch).toHaveBeenCalledWith({ blockedBy: ['missing-id'], blocked: true })
    // Open Add picker -> type search query -> pick CAN-2 (cycle) -> alert!
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))
    fireEvent.change(screen.getByPlaceholderText(/Search tasks/i), { target: { value: 'Task' } })
    fireEvent.click(await screen.findByRole('option', { name: /Task Two/ }))
    expect(screen.getByRole('alert')).toBeTruthy()
    // Pick CAN-5 as blockedBy (cycle CAN-5 <-> CAN-3 without CAN-1 -> exercises seen.has(from) & non-cyclic blockedBy add)
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))
    fireEvent.click(await screen.findByRole('option', { name: /Task Five/ }))
    expect(onPatch).toHaveBeenCalledWith(expect.objectContaining({ blocked: true }))
    // Switch link type to Related (non-blocking) and pick CAN-2 -> succeeds!
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))
    fireEvent.click(screen.getByRole('button', { name: 'Related (non-blocking)' }))
    fireEvent.click(await screen.findByRole('option', { name: /Task Two/ }))
    expect(onPatch).toHaveBeenCalledWith({ relates: ['CAN-3', 'CAN-2'] })
    // Render RelationsEditor with blockedBy: undefined and relates: undefined -> add both
    cleanup()
    const { blockedBy: _bb0, relates: _rel0, ...freshTask } = model.tasks[0]!
    render(
      <WorkProvider model={model}>
        <RelationsEditor task={freshTask} all={[freshTask, t4]} onPatch={onPatch} onOpen={onOpen} />
      </WorkProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))
    fireEvent.click(await screen.findByRole('option', { name: /Task Four/ }))
    expect(onPatch).toHaveBeenCalledWith({ blockedBy: ['CAN-4'], blocked: true })
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))
    fireEvent.click(screen.getByRole('button', { name: 'Related (non-blocking)' }))
    fireEvent.click(await screen.findByRole('option', { name: /Task Four/ }))
    expect(onPatch).toHaveBeenCalledWith({ relates: ['CAN-4'] })
  })

  it('covers TaskRunCard, TaskComments, and TaskAttachments', async () => {
    const run = vi.fn(async () => okRes())
    const { model } = makeModel({
      run: ready([{ id: 'r1', agent: 'atlas', title: 'Running job', task: 'CAN-2', status: 'running', startedAt: Date.now() - 15_000 }]),
      comment: ready([
        { id: 'c1', on: { kind: 'task', id: 'CAN-1' }, by: 'alice', text: 'First', at: Date.now() - 120_000, resolved: false },
        { id: 'c2', on: { kind: 'task', id: 'CAN-1' }, by: 'atlas', text: 'Done', at: Date.now() - 60_000, resolved: true },
      ]),
      attachment: ready([{ id: 'a1', on: { kind: 'task', id: 'CAN-1' }, name: 'doc.pdf', size: 1024, by: 'alice', at: 100 }]),
      doc: ready([
        { id: 'doc-read', title: 'November invoice list', shares: [{ person: 'atlas', role: 'view' }] },
        { id: 'doc-edit', title: 'Month-end close', shares: [{ person: 'atlas', role: 'edit' }] },
      ]),
    }, run)
    const openDoc = vi.fn()
    const activeAgentTask = { ...model.tasks[0]!, status: 'todo' as const }
    const view = render(
      <kit.LabToastContext.Provider value={() => undefined}>
        <WorkProvider model={model}>
          <TaskRunCard task={model.tasks[2]!} openDoc={openDoc} />
          <TaskRunCard task={activeAgentTask} openDoc={openDoc} />
          <TaskRunCard task={model.tasks[1]!} openDoc={openDoc} />
          <TaskComments task={model.tasks[0]!} />
          <TaskAttachments task={model.tasks[0]!} />
        </WorkProvider>
      </kit.LabToastContext.Provider>,
    )
    // Clickable readable and editable doc rows open the document
    fireEvent.click(screen.getByRole('button', { name: /November invoice list/ }))
    fireEvent.click(screen.getByRole('button', { name: /Month-end close/ }))
    expect(openDoc).toHaveBeenNthCalledWith(1, 'doc-read')
    expect(openDoc).toHaveBeenNthCalledWith(2, 'doc-edit')
    // Start run & Stop run
    fireEvent.click(screen.getByRole('button', { name: /^Start run/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }))
    await waitFor(() => {
      const runInput: unknown = expect.objectContaining({ task: 'CAN-1', title: 'Task One' })
      expect(run).toHaveBeenCalledWith(expect.objectContaining({
        action: 'startRun',
        input: runInput,
      }), false)
      expect(run).toHaveBeenCalledWith(expect.objectContaining({ action: 'stopRun' }), false)
    })
    // Comments: menu delete, empty Cmd+Enter, real Cmd+Enter
    // The comment row is named; only named rows ask whether they hold focus or an open menu.
    expect(screen.getAllByLabelText('Comment actions')[0]?.closest('li')?.className).toContain('pj-actitem')
    fireEvent.click(screen.getAllByLabelText('Comment actions')[0] as HTMLElement)
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete comment' }))
    const commentInput = screen.getByLabelText('Comment')
    fireEvent.keyDown(commentInput, { key: 'a' })
    fireEvent.keyDown(commentInput, { key: 'Enter', metaKey: true })
    fireEvent.change(commentInput, { target: { value: 'Nice!' } })
    fireEvent.keyDown(commentInput, { key: 'Enter', ctrlKey: true })
    await waitFor(() => { expect(run).toHaveBeenCalledWith(expect.objectContaining({ action: 'createComment' }), false) })
    // Attachments: remove, add link Escape, add valid link
    fireEvent.click(screen.getByLabelText('Remove attachment doc.pdf'))
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Add link…' }))
    const linkInput = screen.getByLabelText('Link')
    fireEvent.keyDown(linkInput, { key: 'Escape' })
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Add link…' }))
    const linkInput2 = screen.getByLabelText('Link')
    fireEvent.change(linkInput2, { target: { value: 'https://example.com/plan.md' } })
    fireEvent.keyDown(linkInput2, { key: 'Enter' })
    await waitFor(() => { expect(run).toHaveBeenCalledWith(expect.objectContaining({ action: 'addAttachment' }), false) })
    // Empty comments & attachments states
    view.rerender(
      <kit.LabToastContext.Provider value={() => undefined}>
        <WorkProvider model={model}>
          <TaskComments task={model.tasks[2]!} />
          <TaskAttachments task={model.tasks[2]!} />
        </WorkProvider>
      </kit.LabToastContext.Provider>,
    )
    expect(screen.getByText(/No comments yet/i)).toBeTruthy()
    expect(screen.getByText(/Drop files here/i)).toBeTruthy()
  })

  it('renders working Open session button on TaskRunCard across running, review, stopped, and done runs, and allows agents as Project Lead', async () => {
    const openTaskSession = vi.fn()
    const { model } = makeModel()
    const baseModel = {
      ...model,
      openTaskSession,
      runs: [
        { id: 'r-run', agent: 'scout', title: ['Running', 'Running'] as [string, string], task: 'CAN-1', project: 'p1', session: 'ses-run', sessionTitle: 'CAN-1: Active session', status: 'running' as const, startedAt: 200 },
        { id: 'r-rev', agent: 'scout', title: ['Review', 'Review'] as [string, string], task: 'CAN-2', project: 'p1', session: 'ses-rev', sessionTitle: 'CAN-2: Review session', status: 'done' as const, startedAt: 150 },
        { id: 'r-stop', agent: 'scout', title: ['Stopped', 'Stopped'] as [string, string], task: 'CAN-3', project: 'p1', session: 'ses-stop', sessionTitle: 'CAN-3: Stopped session', status: 'stopped' as const, startedAt: 120 },
        { id: 'r-done', agent: 'scout', title: ['Done', 'Done'] as [string, string], task: 'CAN-4', project: 'p1', session: 'ses-done', sessionTitle: 'CAN-4: Done session', status: 'done' as const, startedAt: 100 },
      ],
    }
    const baseTask = model.tasks[0]!
    const tasks = [
      { ...baseTask, id: 'CAN-1', status: 'progress' as const, assignee: 'scout' },
      { ...baseTask, id: 'CAN-2', status: 'review' as const, assignee: 'scout' },
      { ...baseTask, id: 'CAN-3', status: 'todo' as const, assignee: 'scout' },
      { ...baseTask, id: 'CAN-4', status: 'done' as const, assignee: 'scout' },
    ]
    const view = render(
      <kit.LabToastContext.Provider value={() => undefined}>
        <WorkProvider model={baseModel}>
          {tasks.map(task => <TaskRunCard key={task.id} task={task} />)}
        </WorkProvider>
      </kit.LabToastContext.Provider>,
    )
    expect(screen.getByText('CAN-1: Active session')).toBeTruthy()
    expect(screen.getByText('Scout finished and is waiting for your review')).toBeTruthy()
    expect(screen.getByText('CAN-3: Stopped session')).toBeTruthy()
    expect(screen.getByText('CAN-4: Done session')).toBeTruthy()
    const buttons = screen.getAllByRole('button', { name: 'Open session' })
    expect(buttons).toHaveLength(3)
    fireEvent.click(buttons[0]!)
    fireEvent.click(screen.getByRole('button', { name: 'View session' }))
    for (const button of buttons.slice(1)) fireEvent.click(button)
    expect(openTaskSession).toHaveBeenNthCalledWith(1, expect.objectContaining({ task: 'CAN-1', sessionId: 'ses-run' }))
    expect(openTaskSession).toHaveBeenNthCalledWith(2, expect.objectContaining({ task: 'CAN-2', sessionId: 'ses-rev' }))
    expect(openTaskSession).toHaveBeenNthCalledWith(3, expect.objectContaining({ task: 'CAN-3', sessionId: 'ses-stop' }))
    expect(openTaskSession).toHaveBeenNthCalledWith(4, expect.objectContaining({ task: 'CAN-4', sessionId: 'ses-done' }))

    // NewProjectDialog allows selecting an Org Agent as Project Lead
    const onCreate = vi.fn()
    view.rerender(
      <kit.LabToastContext.Provider value={() => undefined}>
        <WorkProvider model={baseModel}>
          <NewProjectDialog onCreate={onCreate} onClose={vi.fn()} />
        </WorkProvider>
      </kit.LabToastContext.Provider>,
    )
    fireEvent.click(screen.getByRole('button', { name: /^Lead/ }))
    const atlasOpt = await screen.findByRole('option', { name: /Atlas/ })
    fireEvent.click(atlasOpt)
    fireEvent.change(screen.getAllByRole('textbox')[0] as HTMLElement, { target: { value: 'Agent Led Project' } })
    fireEvent.click(screen.getByRole('button', { name: /^Create project/ }))
    expect(onCreate).toHaveBeenCalledWith(expect.objectContaining({ name: 'Agent Led Project', lead: 'atlas' }))
  })
})

describe('TimelineView', () => {
  it('renders week and month zoom, collapses projects, hovers dependency arrows, and opens tasks', () => {
    const { model } = makeModel()
    const ops = { patch: vi.fn(), patchMany: vi.fn(), remove: vi.fn(), add: vi.fn(), open: vi.fn(), askDelete: vi.fn() }
    const view = render(<WorkProvider model={model}><TimelineView tasks={model.tasks} ops={ops} peekId="CAN-1" zoom="week" /></WorkProvider>)
    // Hover task label and task bar -> renders dependency path
    const labelBtn = screen.getAllByRole('button', { name: /Task One/ })[0] as HTMLElement
    fireEvent.mouseEnter(labelBtn)
    expect(document.querySelectorAll('svg path').length).toBeGreaterThan(0)
    fireEvent.mouseLeave(labelBtn)
    fireEvent.click(labelBtn)
    expect(ops.open).toHaveBeenCalledWith('CAN-1')
    // Click task bar and hover task row
    const barBtn = screen.getByRole('button', { name: /^Task One,/ })
    fireEvent.mouseEnter(barBtn.parentElement as HTMLElement)
    fireEvent.mouseLeave(barBtn.parentElement as HTMLElement)
    fireEvent.click(barBtn)
    expect(ops.open).toHaveBeenCalledTimes(2)
    // Collapse and expand project row
    const projBtn = screen.getByRole('button', { name: /Launch/ })
    fireEvent.click(projBtn)
    expect(projBtn.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(projBtn)
    expect(projBtn.getAttribute('aria-expanded')).toBe('true')
    // Month zoom + undated tasks empty state action + empty tasks
    const onShowList = vi.fn()
    view.rerender(<WorkProvider model={model}><TimelineView tasks={model.tasks} ops={ops} peekId={null} zoom="month" /></WorkProvider>)
    view.rerender(
      <WorkProvider model={model}>
        <TimelineView tasks={[model.tasks[2]!]} ops={ops} peekId={null} zoom="month" onShowList={onShowList} />
      </WorkProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Show list' }))
    expect(onShowList).toHaveBeenCalledTimes(1)
    view.rerender(<WorkProvider model={model}><TimelineView tasks={[]} ops={ops} peekId={null} zoom="month" /></WorkProvider>)
  })

  it('places due-only tasks as 1-day point marks, counts strictly undated tasks, and drags undated pills onto timeline days', () => {
    const { model } = makeModel()
    const ops = { patch: vi.fn(), patchMany: vi.fn(), remove: vi.fn(), add: vi.fn(), open: vi.fn(), askDelete: vi.fn() }
    const draw = (tasks: typeof model.tasks) => <WorkProvider model={model}><TimelineView tasks={tasks} ops={ops} peekId={null} zoom="week" /></WorkProvider>
    const undated = model.tasks[2]!
    const dueOnly = { ...model.tasks[0]!, id: id('CAN-DUE'), title: ['Due Only Task', 'Due Only Task'] as [string, string], start: null, due: 3 }
    const startOnly = { ...model.tasks[0]!, id: id('CAN-START'), title: ['Start Only Task', 'Start Only Task'] as [string, string], start: 5, due: null }

    const view = render(draw([undated, dueOnly, startOnly]))
    // Both due-only and start-only tasks sit on the timeline; due-only carries the 1-day point mark.
    const dueBtn = screen.getByRole('button', { name: /^Due Only Task,/ })
    expect(dueBtn.getAttribute('data-point')).toBe('true')
    expect(screen.getByRole('button', { name: /^Start Only Task,/ })).toBeTruthy()
    // Strictly the 1 undated task is counted in "without a date" and rendered as a draggable pill.
    const tray = screen.getByTestId('pj-tl-undated')
    expect(tray.textContent).toContain('1 task has no dates')
    const pill = screen.getByTestId(`tl-undated-${undated.id}`)
    expect(pill.getAttribute('draggable')).toBe('true')

    const cols = document.querySelectorAll('[class*="pj-tl-col"]')
    expect(cols.length).toBeGreaterThan(0)
    const dt = {
      getData: (k: string) => (k === 'text/task-id' || k === 'text/plain' ? undated.id : ''),
      setData: vi.fn(),
      effectAllowed: 'move',
    }
    fireEvent.dragStart(pill, { dataTransfer: dt })
    fireEvent.dragOver(cols[2] as HTMLElement, { dataTransfer: dt })
    fireEvent.drop(cols[2] as HTMLElement, { dataTransfer: dt })
    fireEvent.dragEnd(pill)
    expect(ops.patch).toHaveBeenCalledWith(undated.id, {
      due: expect.any(Number) as number,
    })
    const patchedDue = (ops.patch.mock.calls[0]?.[1] as { due: number }).due
    expect(Number.isFinite(patchedDue)).toBe(true)

    // A bar taken hold of two days in moves by the distance dragged, not to the pointer's day.
    const long = { ...dueOnly, id: id('CAN-LONG'), title: ['Long Task', 'Long Task'] as [string, string], start: 0, due: 4 }
    view.rerender(draw([long]))
    ops.patch.mockClear()
    const bar = screen.getByRole('button', { name: /^Long Task,/ })
    const held = { getData: () => long.id, setData: vi.fn(), effectAllowed: 'move' }
    const grab = new MouseEvent('dragstart', { bubbles: true, cancelable: true, clientX: 50 })
    Object.defineProperty(grab, 'dataTransfer', { value: held })
    fireEvent(bar, grab)
    fireEvent.drop(document.querySelector('[data-day-offset="5"]') as HTMLElement, { dataTransfer: held })
    expect(ops.patch).toHaveBeenCalledWith(long.id, { start: 3, due: 7 })

    view.rerender(draw([]))
    expect(screen.getByRole('heading', { name: 'No tasks yet' })).toBeTruthy()
  })
})

describe('ChangeNotice and EntityRichText in Peek (P1-08 & P1-09)', () => {
  it('lists the applied changes of the task under Activity and leaves comment entries to the comments', async () => {
    const entry = (id: string, op: string, result: 'applied' | 'refused', key: string) => ({
      id, op, result, at: Date.UTC(2026, 11, 2), actor: { kind: 'agent', id: 'atlas' }, kind: 'agents',
      target: { kind: 'task', id: 'CAN-1' }, undoable: false, text: { key },
    })
    const activity = vi.fn(async () => ({ ok: true, value: { nextCursor: null, items: [
      entry('a', 'task.write', 'applied', 'change.applied'),
      entry('b', 'comment.write', 'applied', 'change.comment'),
      entry('c', 'task.write', 'refused', 'change.refused'),
    ] } }))
    const { model: baseModel } = makeModel()
    const model: WorkModel = { ...baseModel, activity: activity as never }
    render(
      <kit.LabToastContext.Provider value={() => undefined}>
        <WorkProvider model={model}>
          <Peek task={model.tasks[0]!} all={[model.tasks[0]!]} onPatch={vi.fn()} onClose={vi.fn()} onNav={vi.fn()} onOpen={vi.fn()} />
        </WorkProvider>
      </kit.LabToastContext.Provider>,
    )
    expect(await screen.findByText('change.applied', { exact: false })).not.toBeNull()
    expect(screen.queryByText('change.comment', { exact: false })).toBeNull()
    expect(screen.queryByText('change.refused', { exact: false })).toBeNull()
    expect(activity).toHaveBeenCalledWith({ entityKind: 'task', entityId: 'CAN-1', limit: 20 })
  })

  it('suppresses false self-edit conflict alerts and only shows genuine newest foreign edits', async () => {
    const activity = vi.fn(async () => ({
      ok: true as const,
      value: {
        items: [
          {
            id: 'act-self',
            at: 2000,
            actor: { kind: 'human' as const, id: 'alice' },
            target: { kind: 'task', id: 'CAN-1' },
            action: 'updateTask',
            op: 'task.write',
            result: 'applied' as const,
            undoable: true,
            text: { key: 'task.updated', params: { title: 'Task One' } },
          },
          {
            id: 'act-old-agent',
            at: 1000,
            actor: { kind: 'agent' as const, id: 'atlas' },
            target: { kind: 'task', id: 'CAN-1' },
            action: 'updateTask',
            op: 'task.write',
            result: 'applied' as const,
            undoable: true,
            text: { key: 'task.updated', params: { title: 'Task One' } },
          },
        ],
        nextCursor: null,
      },
    }))
    const { model: baseModel } = makeModel()
    const model: WorkModel = { ...baseModel, activity: activity as never }
    const taskV1 = { ...model.tasks[0]!, rev: 1, lastBy: 'atlas' }
    const onPatch = vi.fn(async () => ({
      ok: true as const,
      value: null,
      id: 'act-self' as never,
      patches: [{ kind: 'task', id: 'CAN-1' as never, rev: 2, op: 'put' as const }],
    }))
    const view = render(
      <kit.LabToastContext.Provider value={() => undefined}>
        <WorkProvider model={model}>
          <Peek task={taskV1} all={[taskV1]} onPatch={onPatch} onClose={vi.fn()} onNav={vi.fn()} onOpen={vi.fn()} />
        </WorkProvider>
      </kit.LabToastContext.Provider>,
    )

    // 1. Self-edit updates rev 1 -> 2 with lastBy='alice': must NEVER show ChangeNotice or blame historical Atlas edit.
    const titleEl = screen.getByRole('textbox', { name: 'Task title' })
    titleEl.textContent = 'Updated by Alice'
    fireEvent.input(titleEl)
    fireEvent.blur(titleEl)
    await waitFor(() => { expect(onPatch).toHaveBeenCalled() })
    const taskV2Self = { ...taskV1, title: ['Updated by Alice', 'Updated by Alice'] as [string, string], rev: 2, lastBy: 'alice' }
    view.rerender(
      <kit.LabToastContext.Provider value={() => undefined}>
        <WorkProvider model={model}>
          <Peek task={taskV2Self} all={[taskV2Self]} onPatch={onPatch} onClose={vi.fn()} onNav={vi.fn()} onOpen={vi.fn()} />
        </WorkProvider>
      </kit.LabToastContext.Provider>,
    )
    expect(screen.queryByRole('status')).toBeNull()
    // The change notice reads the log only for a foreign edit; the Activity list reads it when the panel opens.
    expect(activity).not.toHaveBeenCalledWith(expect.objectContaining({ limit: 10 }))

    // 2. Even if rev bumps to 3 with lastBy='atlas' but items[0] is self, must NEVER skip items[0] to blame historical items[1].
    const taskV3StaleLog = { ...taskV2Self, rev: 3, lastBy: 'atlas' }
    view.rerender(
      <kit.LabToastContext.Provider value={() => undefined}>
        <WorkProvider model={model}>
          <Peek task={taskV3StaleLog} all={[taskV3StaleLog]} onPatch={onPatch} onClose={vi.fn()} onNav={vi.fn()} onOpen={vi.fn()} />
        </WorkProvider>
      </kit.LabToastContext.Provider>,
    )
    await waitFor(() => { expect(activity).toHaveBeenCalledWith(expect.objectContaining({ limit: 10 })) })
    expect(screen.queryByRole('status')).toBeNull()

    // 3. Genuine newest applied edit by Atlas at rev 4 DOES show ChangeNotice and dismisses cleanly.
    activity.mockResolvedValueOnce({
      ok: true as const,
      value: {
        items: [
          {
            id: 'act-new-agent',
            at: 3000,
            actor: { kind: 'agent' as const, id: 'atlas' },
            target: { kind: 'task', id: 'CAN-1' },
            action: 'updateTask',
            op: 'task.write',
            result: 'applied' as const,
            undoable: true,
            text: { key: 'task.updated', params: { title: 'Task One' } },
          },
        ],
        nextCursor: null,
      },
    })
    const taskV4Agent = { ...taskV3StaleLog, rev: 4, lastBy: 'atlas' }
    view.rerender(
      <kit.LabToastContext.Provider value={() => undefined}>
        <WorkProvider model={model}>
          <Peek task={taskV4Agent} all={[taskV4Agent]} onPatch={onPatch} onClose={vi.fn()} onNav={vi.fn()} onOpen={vi.fn()} />
        </WorkProvider>
      </kit.LabToastContext.Provider>,
    )
    const banner = await screen.findByRole('status')
    expect(banner.textContent).toContain('Atlas')
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('renders orsus:// markdown links via EntityRichText in task descriptions and comments', () => {
    const { model } = makeModel({
      comment: ready([
        { id: 'c-agent', on: { kind: 'task', id: 'CAN-1' }, by: 'atlas', text: 'See [Release Plan](orsus://doc/doc-1) for details', at: Date.now() - 10_000 },
        { id: 'c-self', on: { kind: 'task', id: 'CAN-1' }, by: 'alice', text: 'Linked [Design Spec](orsus://doc/doc-2)', at: Date.now() - 5_000 },
      ]),
    })
    const richTask = { ...model.tasks[0]!, desc: ['Review [Architecture](orsus://doc/doc-0) first', 'Review [Architecture](orsus://doc/doc-0) first'] as [string, string] }
    render(
      <kit.LabToastContext.Provider value={() => undefined}>
        <WorkProvider model={model}>
          <Peek task={richTask} all={[richTask]} onPatch={vi.fn()} onClose={vi.fn()} onNav={vi.fn()} onOpen={vi.fn()} />
        </WorkProvider>
      </kit.LabToastContext.Provider>,
    )
    expect(document.body.textContent).not.toContain('orsus://doc/')
    expect(screen.getByText('Architecture')).toBeTruthy()
    expect(screen.getByText('Release Plan')).toBeTruthy()
    expect(screen.getByText('Design Spec')).toBeTruthy()
  })
})

describe('run outcome', () => {
  const result = {
    endedAt: 252_000, summary: 'Matched the invoices.', filesTotal: 2,
    files: [{ path: 'a.csv', added: 3, deleted: 1 }, { path: 'b.md' }],
    tests: { passed: 4, failed: 0, skipped: 0 },
  }
  const reviewed = { id: 'r-1', agent: 'scout', title: ['Run', 'Run'] as [string, string], task: 'CAN-1', session: 'ses-1', status: 'done' as const, startedAt: 0, result }

  it('shows what the run recorded, asks for a rework note, and records the acceptance basis', async () => {
    const run = vi.fn(async () => okRes())
    const onPatch = vi.fn()
    const { model } = makeModel({}, run)
    const base = { ...model, runs: [reviewed] }
    render(
      <kit.LabToastContext.Provider value={() => undefined}>
        <WorkProvider model={base}>
          <TaskRunCard task={{ ...model.tasks[0]!, status: 'review', assignee: 'scout' }} onPatch={onPatch} />
        </WorkProvider>
      </kit.LabToastContext.Provider>,
    )
    expect(screen.getByText('Took 4:12')).toBeTruthy()
    expect(screen.getByText('Matched the invoices.')).toBeTruthy()
    expect(screen.getByText('a.csv')).toBeTruthy()
    expect(screen.getByText('Tests 4/4 passed')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Request rework' }))
    fireEvent.click(screen.getByRole('button', { name: 'Send and rerun' }))
    expect(screen.getByRole('alert').textContent).toBe('Say what should change.')
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Totals checked' } })
    fireEvent.click(screen.getByRole('button', { name: 'Accept' }))
    const accepted: unknown = expect.objectContaining({ action: 'updateRun', input: { id: 'r-1', acceptance: 'Totals checked' } })
    await waitFor(() => {
      expect(run).toHaveBeenCalledWith(accepted, false)
      expect(onPatch).toHaveBeenCalledWith({ status: 'done' })
    })
  })

  it('offers Undo on an accepted outcome', () => {
    const onPatch = vi.fn()
    const { model } = makeModel()
    render(
      <WorkProvider model={{ ...model, runs: [reviewed] }}>
        <TaskRunCard task={{ ...model.tasks[0]!, status: 'done', assignee: 'scout' }} onPatch={onPatch} />
      </WorkProvider>,
    )
    expect(screen.getByText('Accepted. Task marked done')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    expect(onPatch).toHaveBeenCalledWith({ status: 'review' })
  })
})

describe('a run that waits for a person', () => {
  const running = { id: 'r-2', agent: 'scout', title: ['Run', 'Run'] as [string, string], task: 'CAN-1', session: 'ses-2', status: 'running' as const, startedAt: 0 }
  const inbox = ready([
    { id: 'q-1', kind: 'question', status: 'open', agent: 'scout', title: 'Which quarter?', toolCall: { toolName: 'ask_user_question', sessionId: 'ses-2' } },
    { id: 'q-0', kind: 'approval', status: 'allowed', agent: 'scout', title: 'Done', toolCall: { toolName: 'bash', sessionId: 'ses-9' } },
  ])

  it('shows the approval card and opens the request in the Inbox', () => {
    const openInboxItem = vi.fn()
    const { model } = makeModel({ inbox })
    expect([...model.waitingSessions]).toEqual([['ses-2', 'q-1']])
    render(
      <WorkProvider model={{ ...model, runs: [running], openInboxItem }}>
        <TaskRunCard task={{ ...model.tasks[0]!, status: 'progress', assignee: 'scout' }} />
      </WorkProvider>,
    )
    expect(screen.getByText(/needs approval/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Review request' }))
    expect(openInboxItem).toHaveBeenCalledWith('q-1')
  })

  it('keeps the approval card when the run that asked was stopped', () => {
    const { model } = makeModel({ inbox })
    render(
      <WorkProvider model={{ ...model, runs: [{ ...running, status: 'stopped' }], openInboxItem: vi.fn() }}>
        <TaskRunCard task={{ ...model.tasks[0]!, status: 'progress', assignee: 'scout' }} />
      </WorkProvider>,
    )
    expect(screen.getByRole('button', { name: 'Review request' })).toBeTruthy()
  })

  it('opens the Session when the Host has no Inbox to open', () => {
    const openTaskSession = vi.fn()
    const { model } = makeModel({ inbox })
    render(
      <WorkProvider model={{ ...model, runs: [running], openTaskSession }}>
        <TaskRunCard task={{ ...model.tasks[0]!, status: 'progress', assignee: 'scout' }} />
      </WorkProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Review request' }))
    const request: unknown = expect.objectContaining({ sessionId: 'ses-2', createIfMissing: false })
    expect(openTaskSession).toHaveBeenCalledWith(request)
  })

  it('records the accepted basis and reports failed checks', async () => {
    const run = vi.fn(async () => okRes())
    const { model } = makeModel({}, run)
    const openTaskSession = vi.fn()
    const finished = { ...running, status: 'done' as const, result: { endedAt: 1000, files: [{ path: 'report.md' }], tests: { command: 'pnpm test', passed: 1, failed: 1, skipped: 0 } } }
    render(
      <kit.LabToastContext.Provider value={() => undefined}>
        <WorkProvider model={{ ...model, runs: [finished], openTaskSession }}>
          <TaskRunCard task={{ ...model.tasks[0]!, status: 'review', assignee: 'scout' }} onPatch={vi.fn()} />
        </WorkProvider>
      </kit.LabToastContext.Provider>,
    )
    fireEvent.click(screen.getByRole('button', { name: /session/i }))
    expect(openTaskSession).toHaveBeenCalled()
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Totals match' } })
    fireEvent.click(screen.getByRole('button', { name: /Accept/ }))
    const recorded: unknown = expect.objectContaining({ action: 'updateRun', input: { id: 'r-2', acceptance: 'Totals match' } })
    await waitFor(() => { expect(run).toHaveBeenCalledWith(recorded, false) })
  })

  it('keeps the note and the task in review, and claims no acceptance, when the Host refuses', async () => {
    const run = vi.fn(async () => ({ ok: false as const, status: 'invalid' as const, reason: { key: 'run.note-undelivered' } }))
    const onPatch = vi.fn(async () => ({ ok: false as const, status: 'unavailable' as const }))
    const toasts: string[] = []
    const { model } = makeModel({}, run as never)
    const finished = { ...running, status: 'done' as const, result: { endedAt: 1000 } }
    render(
      <kit.LabToastContext.Provider value={(toast) => { toasts.push(toast.title) }}>
        <WorkProvider model={{ ...model, runs: [finished] }}>
          <TaskRunCard task={{ ...model.tasks[0]!, status: 'review', assignee: 'scout' }} onPatch={onPatch as never} />
        </WorkProvider>
      </kit.LabToastContext.Provider>,
    )
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Totals match' } })
    fireEvent.click(screen.getByRole('button', { name: /Accept/ }))
    await waitFor(() => { expect(onPatch).toHaveBeenCalledWith({ status: 'done' }) })
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(run).not.toHaveBeenCalled()
    expect(toasts.join()).not.toMatch(/Accepted/)
    onPatch.mockClear()
    fireEvent.click(screen.getByRole('button', { name: 'Request rework' }))
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Use October' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send and rerun' }))
    await waitFor(() => { expect(toasts.join()).toContain('could not be delivered') })
    expect(onPatch).not.toHaveBeenCalled()
    expect(screen.getByRole<HTMLTextAreaElement>('textbox').value).toBe('Use October')
  })

  it('starts the rework in the same Session with the note', async () => {
    const run = vi.fn(async () => okRes())
    const onPatch = vi.fn()
    const { model } = makeModel({}, run)
    const stopped = { ...running, status: 'done' as const, result: { endedAt: 1000 } }
    render(
      <kit.LabToastContext.Provider value={() => undefined}>
        <WorkProvider model={{ ...model, runs: [stopped] }}>
          <TaskRunCard task={{ ...model.tasks[0]!, status: 'review', assignee: 'scout' }} onPatch={onPatch} />
        </WorkProvider>
      </kit.LabToastContext.Provider>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Request rework' }))
    fireEvent.change(screen.getByRole('textbox'), { target: { value: ' Use October ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send and rerun' }))
    const input: unknown = expect.objectContaining({ note: 'Use October', session: 'ses-2' })
    const started: unknown = expect.objectContaining({ action: 'startRun', input })
    await waitFor(() => { expect(run).toHaveBeenCalledWith(started, false) })
    await waitFor(() => { expect(onPatch).toHaveBeenCalledWith({ status: 'progress' }) })
  })

  it('does not toast accepted when updateRun fails and clears acceptance on Undo', async () => {
    const push = vi.fn()
    const failedRun = vi.fn(async () => ({ ok: false as const, status: 'refused' as const, reason: { key: 'act.never' } }))
    const onPatch = vi.fn()
    const { model } = makeModel({}, failedRun as never)
    const finished = { ...running, status: 'done' as const, result: { endedAt: 1000 } }
    const { rerender } = render(
      <kit.LabToastContext.Provider value={push}>
        <WorkProvider model={{ ...model, runs: [finished] }}>
          <TaskRunCard task={{ ...model.tasks[0]!, status: 'review', assignee: 'scout' }} onPatch={onPatch} />
        </WorkProvider>
      </kit.LabToastContext.Provider>,
    )
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Checked' } })
    fireEvent.click(screen.getByRole('button', { name: /Accept/ }))
    await waitFor(() => { expect(failedRun).toHaveBeenCalled() })
    expect(onPatch).toHaveBeenCalledWith({ status: 'done' })
    expect(push.mock.calls.some(call => (call[0] as { v?: string })?.v === 'success')).toBe(false)

    const okRun = vi.fn(async () => okRes())
    const { model: doneModel } = makeModel({}, okRun)
    const acceptedRun = { ...finished, acceptance: 'Checked' }
    rerender(
      <kit.LabToastContext.Provider value={push}>
        <WorkProvider model={{ ...doneModel, runs: [acceptedRun] }}>
          <TaskRunCard task={{ ...doneModel.tasks[0]!, status: 'done', assignee: 'scout' }} onPatch={onPatch} />
        </WorkProvider>
      </kit.LabToastContext.Provider>,
    )
    fireEvent.click(screen.getByRole('button', { name: /Undo/i }))
    await waitFor(() => {
      expect(onPatch).toHaveBeenCalledWith({ status: 'review' })
      expect(okRun).toHaveBeenCalledWith(expect.objectContaining({ action: 'updateRun', input: { id: 'r-2', acceptance: null } }), false)
    })
  })
})

describe('run card states without a full run record', () => {
  const card = (patch: Partial<Task>, runs: readonly object[], onPatch = vi.fn(), run = vi.fn(async () => okRes())) => {
    const { model } = makeModel({}, run)
    render(
      <kit.LabToastContext.Provider value={() => undefined}>
        <WorkProvider model={{ ...model, runs: runs as never }}>
          <TaskRunCard task={{ ...model.tasks[0]!, ...patch }} onPatch={onPatch as never} />
        </WorkProvider>
      </kit.LabToastContext.Provider>,
    )
    return { run, onPatch }
  }
  const finished = { id: 'r-9', title: ['Sweep', 'Sweep'] as [string, string], task: 'CAN-1', status: 'done' as const, startedAt: 0, result: { endedAt: 1000 } }

  it('reviews a task no run has reported on, with nothing to record or open', async () => {
    const { run, onPatch } = card({ status: 'review', assignee: 'atlas' }, [])
    expect(screen.queryByRole('button', { name: 'View session' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Accept' }))
    await waitFor(() => { expect(onPatch).toHaveBeenCalledWith({ status: 'done' }) })
    expect(run).not.toHaveBeenCalled()
  })

  it('sends rework for a run whose agent left the directory, with no Session to continue', async () => {
    for (const [agent, expected] of [['departed', 'departed'], [undefined, undefined]] as const) {
      const { run } = card({ status: 'review', assignee: null }, [{ ...finished, ...agent === undefined ? {} : { agent } }])
      fireEvent.click(screen.getByRole('button', { name: 'Request rework' }))
      fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Again' } })
      fireEvent.click(screen.getByRole('button', { name: 'Send and rerun' }))
      await waitFor(() => { expect(run).toHaveBeenCalledWith(expect.objectContaining({ action: 'startRun' }), false) })
      const sent = (run.mock.calls[0] as never as [{ input: Record<string, unknown> }])[0].input
      expect(sent['agent']).toBe(expected)
      expect(sent).not.toHaveProperty('session')
      cleanup()
    }
  })

  it('says that a run is starting until the Host has answered, so it cannot be started twice', async () => {
    const answer = Promise.withResolvers<unknown>()
    const { run } = card({ status: 'todo', assignee: 'atlas' }, [])
    run.mockImplementationOnce(() => answer.promise as never)
    fireEvent.click(screen.getByRole('button', { name: /Start run/ }))
    expect(screen.getByRole('button', { name: /Starting…/ }).hasAttribute('disabled')).toBe(true)
    await act(async () => { answer.resolve({ ok: false, status: 'refused', reason: { key: 'run.already-started' } }) })
    expect(screen.getByRole('button', { name: /Start run/ }).hasAttribute('disabled')).toBe(false)
  })

  it('leaves the recorded acceptance when the task cannot go back to review', async () => {
    const onPatch = vi.fn(async () => ({ ok: false }))
    const { run } = card({ status: 'done', assignee: 'atlas' }, [{ ...finished, agent: 'atlas', acceptance: 'Checked' }], onPatch)
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    await waitFor(() => { expect(onPatch).toHaveBeenCalled() })
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(run).not.toHaveBeenCalled()
  })

  it('names the agent for a closed task whose Session no run records', () => {
    card({ status: 'done', assignee: 'atlas', sessionId: 'ses-7' }, [])
    const region = screen.getByRole('region', { name: 'Agent run' })
    expect(region.textContent).toContain('Atlas')
    expect(screen.getByRole('button', { name: 'Open session' })).toBeTruthy()
  })
})

describe('agent access from the run card', () => {
  const card = (patch: Partial<Task>, extra: Partial<WorkModel>, run = vi.fn(async () => okRes())) => {
    const { model } = makeModel({}, run)
    render(
      <kit.LabToastContext.Provider value={() => undefined}>
        <WorkProvider model={{ ...model, runs: [], ...extra }}>
          <TaskRunCard task={{ ...model.tasks[0]!, ...patch }} onPatch={vi.fn() as never} />
        </WorkProvider>
      </kit.LabToastContext.Provider>,
    )
    return run
  }

  it('narrows the pages the agent can edit to view', async () => {
    const run = card({ status: 'progress', assignee: 'atlas', sessionId: 'ses-7' }, {
      docs: [{ id: 'doc-1', title: 'Spec', shares: [{ person: 'atlas', role: 'edit' }] }] as never,
    })
    fireEvent.click(screen.getByRole('button', { name: 'Narrow access' }))
    await waitFor(() => { expect(run).toHaveBeenCalledWith(expect.objectContaining({ action: 'shareDoc', input: { doc: 'doc-1', who: 'atlas', role: 'view' } }), false) })
    await waitFor(() => { expect(screen.queryByRole('button', { name: 'Narrow access' })).toBeNull() })
  })

  it('names the agent for an approval asked by a Session no run records', () => {
    card({ status: 'progress', assignee: 'atlas', sessionId: 'ses-7' }, {
      waitingSessions: new Map([['ses-7', { id: 'ap-1' }]]) as never,
    })
    expect(screen.getByRole('region', { name: 'Agent run' }).textContent).toContain('Atlas')
    expect(screen.getByRole('region', { name: 'Agent run' }).getAttribute('data-state')).toBe('approval')
  })
})

describe('TaskAttachments binary storage and reload download', () => {
  it('enforces the 15 MB limit, uploads file bytes via uploadDocAsset + addAttachment, and downloads stored files after reload', async () => {
    const uploadedPayloads: Record<string, { name: string; mediaType: string; dataBase64: string }> = {}
    const run = vi.fn(async (call: { action: string; input: Record<string, unknown> }) => {
      if (call.action === 'uploadDocAsset') {
        const assetId = 'ast-pdf-1'
        uploadedPayloads[`orsus://doc_asset/${assetId}`] = {
          name: String(call.input['name']),
          mediaType: String(call.input['mediaType']),
          dataBase64: String(call.input['dataBase64']),
        }
        return okRes({ id: assetId, uri: `orsus://doc_asset/${assetId}` })
      }
      if (call.action === 'getDocAsset') {
        const hit = uploadedPayloads[String(call.input['id'])]
        return okRes(hit === undefined ? null : { id: 'ast-pdf-1', ...hit })
      }
      return okRes('att-1')
    })
    const { model } = makeModel({}, run)
    const task = model.tasks[2]!
    const view = render(
      <kit.LabToastContext.Provider value={() => undefined}>
        <WorkProvider model={{ ...model, attachments: [] }}>
          <TaskAttachments task={task} />
        </WorkProvider>
      </kit.LabToastContext.Provider>,
    )
    expect(screen.getByText(/Up to 15 MB each\./)).toBeTruthy()

    const input = document.querySelector('input[type="file"]') as HTMLInputElement
    const oversized = { name: 'huge.bin', size: 16 * 1024 * 1024, type: 'application/octet-stream' } as File
    fireEvent.change(input, { target: { files: [oversized] } })
    expect(screen.getByRole('alert').textContent).toContain('Over the 15 MB limit.')
    expect(run).not.toHaveBeenCalled()

    const bytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37])
    const pdfFile = new File([bytes], 'spec.pdf', { type: 'application/pdf' })
    fireEvent.change(input, { target: { files: [pdfFile] } })

    await waitFor(() => {
      expect(run.mock.calls.some(([call]) => call.action === 'uploadDocAsset' && call.input['name'] === 'spec.pdf' && call.input['mediaType'] === 'application/pdf')).toBe(true)
      expect(run).toHaveBeenCalledWith({
        action: 'addAttachment',
        input: {
          on: { kind: 'task', id: task.id },
          name: 'spec.pdf',
          size: bytes.byteLength,
          content: 'orsus://doc_asset/ast-pdf-1',
          mediaType: 'application/pdf',
        },
      }, false)
    })

    // Simulate page reload projecting stored attachment metadata (content URI + mediaType).
    const downloadedBlobs: Blob[] = []
    const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockImplementation((obj: Blob | MediaSource) => {
      if (obj instanceof Blob) downloadedBlobs.push(obj)
      return 'blob:spec-pdf'
    })
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined)
    try {
      const reloadedModel = {
        ...model,
        attachments: [{
          id: 'att-1',
          on: { kind: 'task' as const, id: task.id },
          name: 'spec.pdf',
          size: bytes.byteLength,
          content: 'orsus://doc_asset/ast-pdf-1',
          mediaType: 'application/pdf',
          by: 'alice',
          at: 100,
        }],
      }
      view.rerender(
        <kit.LabToastContext.Provider value={() => undefined}>
          <WorkProvider model={reloadedModel}>
            <TaskAttachments task={task} />
          </WorkProvider>
        </kit.LabToastContext.Provider>,
      )
      fireEvent.click(screen.getByRole('button', { name: 'Download attachment spec.pdf' }))
      await waitFor(() => {
        expect(run).toHaveBeenCalledWith(expect.objectContaining({
          action: 'getDocAsset',
          input: { id: 'orsus://doc_asset/ast-pdf-1' },
        }), false)
        expect(downloadedBlobs).toHaveLength(1)
      })
      expect(downloadedBlobs[0]?.size).toBe(bytes.byteLength)
      expect(downloadedBlobs[0]?.type).toBe('application/pdf')

      // Failed getDocAsset surfaces an in-place alert right on the attachments section.
      run.mockResolvedValueOnce({ ok: false, status: 'unavailable', reason: { key: 'workspace.unavailable' }, error: { code: 'x', message: 'down' } } as never)
      fireEvent.click(screen.getByRole('button', { name: 'Download attachment spec.pdf' }))
      await waitFor(() => {
        expect(screen.getByRole('alert').textContent).toContain('spec.pdf')
      })
    } finally {
      createObjectURL.mockRestore()
      clickSpy.mockRestore()
    }
  })

  it('sanitizes Windows-refused characters and reserved device names on download and rejects dropped folders', () => {
    const run = vi.fn(async () => okRes('att-1'))
    const { model } = makeModel({}, run)
    const task = model.tasks[2]!
    const downloadedNames: string[] = []
    const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:win-safe')
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      downloadedNames.push(this.download)
    })
    try {
      const withUnsafeNames = {
        ...model,
        attachments: [
          {
            id: 'att-colon',
            on: { kind: 'task' as const, id: task.id },
            name: 'Q4:2026/report?.txt. ',
            size: 5,
            content: 'hello',
            mediaType: 'text/plain',
            by: 'alice',
            at: 100,
          },
          {
            id: 'att-con',
            on: { kind: 'task' as const, id: task.id },
            name: 'CON.txt',
            size: 5,
            content: 'hello',
            mediaType: 'text/plain',
            by: 'alice',
            at: 101,
          },
        ],
      }
      const { container } = render(
        <kit.LabToastContext.Provider value={() => undefined}>
          <WorkProvider model={withUnsafeNames}>
            <TaskAttachments task={task} />
          </WorkProvider>
        </kit.LabToastContext.Provider>,
      )

      fireEvent.click(screen.getByRole('button', { name: 'Download attachment Q4:2026/report?.txt.' }))
      fireEvent.click(screen.getByRole('button', { name: 'Download attachment CON.txt' }))
      expect(downloadedNames).toEqual(['Q4_2026_report_.txt', '_CON.txt'])

      // Dropping a folder from Windows Explorer (webkitGetAsEntry().isDirectory === true, size 0) is rejected with an error.
      const dropZone = container.querySelector('[class*="pj-att"]') as HTMLElement
      const folderFile = new File([], 'WinFolder', { type: '' })
      fireEvent.drop(dropZone, {
        dataTransfer: {
          files: [folderFile],
          items: [{ webkitGetAsEntry: () => ({ isDirectory: true, isFile: false, name: 'WinFolder' }) }],
        },
      })
      expect(screen.getByRole('alert').textContent).toContain('WinFolder: Could not read this file.')
      expect(run).not.toHaveBeenCalled()
    } finally {
      createObjectURL.mockRestore()
      clickSpy.mockRestore()
    }
  })
})
