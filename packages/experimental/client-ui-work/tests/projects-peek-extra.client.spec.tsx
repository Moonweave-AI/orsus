// @vitest-environment jsdom
/** Deep coverage for Peek, PeekParts (Subtasks, RelationsEditor, TaskRunCard, TaskComments, TaskAttachments), and TimelineView. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { lab } from '@moonweaveai/orsus-client-ui-primitives'
import { NewProjectDialog } from '../src/client/projects/Flows.tsx'
import { Peek } from '../src/client/projects/Peek.tsx'
import { RelationsEditor, Subtasks, TaskAttachments, TaskComments, TaskRunCard } from '../src/client/projects/PeekParts.tsx'
import { TimelineView } from '../src/client/projects/TimelineView.tsx'
import { WorkProvider, buildModel, type WorkModel } from '../src/client/projects/model.tsx'
import { milestone, project, stateOf, t, task, TODAY } from './support.client.ts'

afterEach(cleanup)

const ready = <T,>(items: readonly T[]) => ({ items, status: 'ready' as const })
const id = (value: string): never => value as never
const okRes = (value: unknown = 'CAN-99') => ({ ok: true as const, value, id: 'a1', patches: [] })

function makeModel(extraKinds: Record<string, { items: readonly unknown[]; status: 'ready' }> = {}, run = vi.fn(async () => okRes())): { model: WorkModel; run: typeof run } {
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
    label: ready([{ id: id('bug'), rev: 1, name: 'Bug', color: 'var(--dsx-cat-rose)' }]),
    milestone: ready([milestone({ id: id('m1'), at: TODAY + 3 }), milestone({ id: id('m2'), title: 'Later', at: TODAY + 8 })]),
    person: ready([
      { id: 'alice', kind: 'human', name: 'Alice', status: 'active', self: true },
      { id: 'atlas', kind: 'agent', name: 'Atlas', status: 'active' },
    ]),
    ...extraKinds,
  })
  const model = buildModel(state, TODAY, run as never, t, 'en', { activity: vi.fn() as never, undo: vi.fn() as never })
  return { model, run }
}

describe('Peek & PeekParts', () => {
  it('covers Peek header nav, copy link, properties, milestones, and description', () => {
    const writeText = vi.fn(async () => undefined)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    const { model } = makeModel()
    const onPatch = vi.fn(); const onClose = vi.fn(); const onNav = vi.fn(); const onOpen = vi.fn(); const onMilestones = vi.fn()
    const view = render(
      <lab.LabToastContext.Provider value={() => undefined}>
        <WorkProvider model={model}>
          <Peek task={model.tasks[0]!} all={[...model.tasks]} onPatch={onPatch} onClose={onClose} onNav={onNav} onOpen={onOpen}
            onManageLabels={vi.fn()} onMilestones={onMilestones} menu={[{ id: 'm', label: 'Act', onSelect: vi.fn() }]} />
        </WorkProvider>
      </lab.LabToastContext.Provider>,
    )
    expect(screen.getByText(/dup/)).toBeTruthy()
    // Prev / Next / Copy
    fireEvent.click(screen.getByLabelText(/Previous/i))
    fireEvent.click(screen.getByLabelText(/Next/i))
    expect(onNav).toHaveBeenCalledWith(-1)
    expect(onNav).toHaveBeenCalledWith(1)
    fireEvent.click(screen.getByLabelText(/Copy link/i))
    expect(writeText).toHaveBeenCalledWith('#/projects/CAN-1')
    // Labels picker trigger
    fireEvent.click(screen.getByText('Bug').closest('button') as HTMLElement)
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
      <lab.LabToastContext.Provider value={() => undefined}>
        <WorkProvider model={model}>
          <Peek task={bare} all={[...model.tasks]} onPatch={onPatch} onClose={onClose} onNav={onNav} onOpen={onOpen} />
        </WorkProvider>
      </lab.LabToastContext.Provider>,
    )
    expect(screen.getByText('unknown-proj')).toBeTruthy()
    expect(screen.getByText('Add labels')).toBeTruthy()
    const bareDesc = screen.getByRole('textbox', { name: 'Description' })
    fireEvent.blur(bareDesc)
  })

  it('covers Subtasks add, escape, empty blur, toggle, reorder, convert to task, and delete with undo', async () => {
    const run = vi.fn(async () => okRes('CAN-88'))
    const { model } = makeModel({}, run)
    const toasts: lab.LabToast[] = []
    render(
      <lab.LabToastContext.Provider value={(toast) => { toasts.push(toast) }}>
        <WorkProvider model={model}><Subtasks task={model.tasks[0]!} /></WorkProvider>
      </lab.LabToastContext.Provider>,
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
      <lab.LabToastContext.Provider value={() => undefined}>
        <WorkProvider model={model}>
          <TaskRunCard task={model.tasks[2]!} openDoc={openDoc} />
          <TaskRunCard task={activeAgentTask} openDoc={openDoc} />
          <TaskRunCard task={model.tasks[1]!} openDoc={openDoc} />
          <TaskComments task={model.tasks[0]!} />
          <TaskAttachments task={model.tasks[0]!} />
        </WorkProvider>
      </lab.LabToastContext.Provider>,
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
      const runInput: unknown = expect.objectContaining({ task: 'CAN-1', title: 'CAN-1: Task One' })
      expect(run).toHaveBeenCalledWith(expect.objectContaining({
        action: 'startRun',
        input: runInput,
      }), false)
      expect(run).toHaveBeenCalledWith(expect.objectContaining({ action: 'stopRun' }), false)
    })
    // Comments: menu delete, empty Cmd+Enter, real Cmd+Enter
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
    fireEvent.click(screen.getByLabelText('Add attachment'))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Add link…' }))
    const linkInput = screen.getByLabelText('Link')
    fireEvent.keyDown(linkInput, { key: 'Escape' })
    fireEvent.click(screen.getByLabelText('Add attachment'))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Add link…' }))
    const linkInput2 = screen.getByLabelText('Link')
    fireEvent.change(linkInput2, { target: { value: 'https://example.com/plan.md' } })
    fireEvent.keyDown(linkInput2, { key: 'Enter' })
    await waitFor(() => { expect(run).toHaveBeenCalledWith(expect.objectContaining({ action: 'addAttachment' }), false) })
    // Empty comments & attachments states
    view.rerender(
      <lab.LabToastContext.Provider value={() => undefined}>
        <WorkProvider model={model}>
          <TaskComments task={model.tasks[2]!} />
          <TaskAttachments task={model.tasks[2]!} />
        </WorkProvider>
      </lab.LabToastContext.Provider>,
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
      <lab.LabToastContext.Provider value={() => undefined}>
        <WorkProvider model={baseModel}>
          {tasks.map(task => <TaskRunCard key={task.id} task={task} />)}
        </WorkProvider>
      </lab.LabToastContext.Provider>,
    )
    expect(screen.getByText('CAN-1: Active session')).toBeTruthy()
    expect(screen.getByText(/CAN-2: Review session/)).toBeTruthy()
    expect(screen.getByText('CAN-3: Stopped session')).toBeTruthy()
    expect(screen.getByText('CAN-4: Done session')).toBeTruthy()
    const buttons = screen.getAllByRole('button', { name: 'Open session' })
    expect(buttons).toHaveLength(4)
    for (const button of buttons) fireEvent.click(button)
    expect(openTaskSession).toHaveBeenNthCalledWith(1, expect.objectContaining({ task: 'CAN-1', sessionId: 'ses-run' }))
    expect(openTaskSession).toHaveBeenNthCalledWith(2, expect.objectContaining({ task: 'CAN-2', sessionId: 'ses-rev' }))
    expect(openTaskSession).toHaveBeenNthCalledWith(3, expect.objectContaining({ task: 'CAN-3', sessionId: 'ses-stop' }))
    expect(openTaskSession).toHaveBeenNthCalledWith(4, expect.objectContaining({ task: 'CAN-4', sessionId: 'ses-done' }))

    // NewProjectDialog allows selecting an Org Agent as Project Lead
    const onCreate = vi.fn()
    view.rerender(
      <lab.LabToastContext.Provider value={() => undefined}>
        <WorkProvider model={baseModel}>
          <NewProjectDialog onCreate={onCreate} onClose={vi.fn()} />
        </WorkProvider>
      </lab.LabToastContext.Provider>,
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
    // Month zoom + empty tasks
    view.rerender(<WorkProvider model={model}><TimelineView tasks={model.tasks} ops={ops} peekId={null} zoom="month" /></WorkProvider>)
    view.rerender(<WorkProvider model={model}><TimelineView tasks={[]} ops={ops} peekId={null} zoom="month" /></WorkProvider>)
  })
})

describe('ChangeNotice and EntityRichText in Peek (P1-08 & P1-09)', () => {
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
      <lab.LabToastContext.Provider value={() => undefined}>
        <WorkProvider model={model}>
          <Peek task={taskV1} all={[taskV1]} onPatch={onPatch} onClose={vi.fn()} onNav={vi.fn()} onOpen={vi.fn()} />
        </WorkProvider>
      </lab.LabToastContext.Provider>,
    )

    // 1. Self-edit updates rev 1 -> 2 with lastBy='alice': must NEVER show ChangeNotice or blame historical Atlas edit.
    const titleEl = screen.getByRole('textbox', { name: 'Task title' })
    titleEl.textContent = 'Updated by Alice'
    fireEvent.input(titleEl)
    fireEvent.blur(titleEl)
    await waitFor(() => { expect(onPatch).toHaveBeenCalled() })
    const taskV2Self = { ...taskV1, title: ['Updated by Alice', 'Updated by Alice'] as [string, string], rev: 2, lastBy: 'alice' }
    view.rerender(
      <lab.LabToastContext.Provider value={() => undefined}>
        <WorkProvider model={model}>
          <Peek task={taskV2Self} all={[taskV2Self]} onPatch={onPatch} onClose={vi.fn()} onNav={vi.fn()} onOpen={vi.fn()} />
        </WorkProvider>
      </lab.LabToastContext.Provider>,
    )
    expect(screen.queryByRole('status')).toBeNull()
    expect(activity).not.toHaveBeenCalled()

    // 2. Even if rev bumps to 3 with lastBy='atlas' but items[0] is self, must NEVER skip items[0] to blame historical items[1].
    const taskV3StaleLog = { ...taskV2Self, rev: 3, lastBy: 'atlas' }
    view.rerender(
      <lab.LabToastContext.Provider value={() => undefined}>
        <WorkProvider model={model}>
          <Peek task={taskV3StaleLog} all={[taskV3StaleLog]} onPatch={onPatch} onClose={vi.fn()} onNav={vi.fn()} onOpen={vi.fn()} />
        </WorkProvider>
      </lab.LabToastContext.Provider>,
    )
    await waitFor(() => { expect(activity).toHaveBeenCalled() })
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
      <lab.LabToastContext.Provider value={() => undefined}>
        <WorkProvider model={model}>
          <Peek task={taskV4Agent} all={[taskV4Agent]} onPatch={onPatch} onClose={vi.fn()} onNav={vi.fn()} onOpen={vi.fn()} />
        </WorkProvider>
      </lab.LabToastContext.Provider>,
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
      <lab.LabToastContext.Provider value={() => undefined}>
        <WorkProvider model={model}>
          <Peek task={richTask} all={[richTask]} onPatch={vi.fn()} onClose={vi.fn()} onNav={vi.fn()} onOpen={vi.fn()} />
        </WorkProvider>
      </lab.LabToastContext.Provider>,
    )
    expect(document.body.textContent).not.toContain('orsus://doc/')
    expect(screen.getByText('Architecture')).toBeTruthy()
    expect(screen.getByText('Release Plan')).toBeTruthy()
    expect(screen.getByText('Design Spec')).toBeTruthy()
  })
})
