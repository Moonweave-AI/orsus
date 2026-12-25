// @vitest-environment jsdom
/** Focused tests for work view model, Activity, ProjectCards, Filters, cells, and BoardView. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { kit } from '@moonweaveai/orsus-client-ui-primitives'
import { ActivityDialog, entryText, useAgo } from '../src/client/projects/Activity.tsx'
import { BoardView } from '../src/client/projects/BoardView.tsx'
import { FieldPop, dueTone, fieldSpec, useDueText } from '../src/client/projects/cells.tsx'
import { FilterChips, applyFilters, emptyFilters } from '../src/client/projects/Filters.tsx'
import { ProjectCards } from '../src/client/projects/ProjectCards.tsx'
import { WorkProvider, buildModel, toHostInput, useDo, useWork, type WorkModel } from '../src/client/projects/model.tsx'
import { block, milestone, project, stateOf, t, task, TODAY } from './support.client.ts'

afterEach(cleanup)

const ready = <T,>(items: readonly T[]) => ({ items, status: 'ready' as const })
const id = (value: string): never => value as never
const okRes = (extra: Record<string, unknown> = {}) => ({ ok: true as const, value: 'v1', id: 'a1', patches: [], ...extra })

function makeModel(
  extraKinds: Parameters<typeof stateOf>[0] & Record<string, { items: readonly unknown[]; status: 'ready' }> = {},
  overrides: Partial<WorkModel> = {},
): WorkModel {
  const state = stateOf({
    project: ready([project({ lead: 'alice', members: ['alice', 'bob'] })]),
    task: ready([
      task({
        id: id('CAN-1'), assignee: 'alice', by: 'bob', labels: ['bug'],
        blockedBy: ['CAN-2'], relates: ['CAN-3'], desc: 'Details',
        subs: [{ title: 'Sub 1', done: false }], start: TODAY - 1, due: TODAY,
      }),
      task({ id: id('CAN-2'), title: 'Two', status: 'progress', prio: 2, assignee: null, due: null, start: null }),
    ]),
    label: ready([{ id: id('bug'), rev: 1, name: 'Bug' }]),
    milestone: ready([milestone({ id: id('m1'), at: TODAY + 5 }), milestone({ id: id('m2'), title: 'Alpha', at: TODAY + 1 })]),
    view: ready([{ id: id('v1'), rev: 1, name: 'V1', owner: 'alice', layout: 'board', group: 'status', filters: { status: ['todo'] }, q: 'abc' }]),
    block: ready([block()]),
    ...extraKinds,
  })
  return {
    ...buildModel(state, TODAY, vi.fn(async () => okRes()) as never, t, 'en', {
      activity: vi.fn(async () => ({ ok: true as const, value: { items: [], next: null } })) as never,
      undo: vi.fn(async () => okRes()) as never,
    }),
    ...overrides,
  }
}

describe('projects model & useDo', () => {
  it('converts host inputs including nested arrays and null/undefined', () => {
    expect(toHostInput({ due: 2, title: ['Hi', 'Hi'], tags: ['a', 'b'], drop: undefined, nil: null }, TODAY)).toEqual({
      due: TODAY + 2, title: 'Hi', tags: ['a', 'b'], nil: null,
    })
  })

  it('builds model from rich store kinds and falls back actor to you', () => {
    const rich = makeModel({
      person: ready([
        { id: 'alice', kind: 'human', name: 'Alice', status: 'active', self: true },
        { id: 'bot', kind: 'agent', name: 'Bot', status: 'retired' },
        { id: 'inv', kind: 'human', name: 'Inv', status: 'invited' },
        { id: 'rem', kind: 'human', name: 'Rem', status: 'removed' },
        { id: 123, name: null },
      ]),
      comment: ready([
        { id: 'c1', on: { kind: 'task', id: 'CAN-1' }, by: 'alice', text: 'Hi', at: 100, resolved: true },
        { id: 'c2', on: { kind: 'doc', id: 'd1' }, by: 'alice', text: 'Ok', at: 200, resolved: { by: 'alice' } },
        { id: 'c3', on: null, by: 'alice', text: 'Bad', at: 300 },
        { id: 'c4', on: [], by: 'alice', text: 'Bad', at: 300 },
      ]),
      inbox: ready([
        { id: 'i1', kind: 'approval', status: 'open', agent: 'bot', title: 'Approve', task: 'CAN-1' },
        { id: 'i2', kind: 'approval', status: 'open', agent: 'bot', title: 'Approve 2' },
        { id: 'i3', kind: 'approval', status: 'closed', agent: 'bot', title: 'Closed' },
      ]),
      run: ready([{ id: 'r1', agent: 'bot', title: 'Run 1', status: 'done', startedAt: 100 }]),
      attachment: ready([{ id: 'att1', on: { kind: 'task', id: 'CAN-1' }, name: 'a.txt', size: 10, by: 'alice', at: 100 }]),
    })
    expect(rich.actor).toBe('alice')
    expect(rich.comments).toHaveLength(2)
    expect(rich.approvals).toHaveLength(2)
    expect(rich.runs).toHaveLength(1)
    expect(rich.attachments).toHaveLength(1)
    const empty = buildModel(stateOf({}), TODAY, vi.fn() as never, t, 'en', { activity: vi.fn(async () => ({ ok: true, value: { items: [], nextCursor: null } })) as never, undo: vi.fn() as never })
    expect(empty.actor).toBe('you')
  })

  it('throws when useWork is called outside WorkProvider', () => {
    const Bad = () => { useWork(); return null }
    expect(() => render(<Bad />)).toThrow('work model is not provided')
  })

  it('exercises useDo patch, patchMany, create, remove, undo toasts, pending/refused/in-use', async () => {
    const undoFn = vi.fn(async () => ({ ok: true }))
    const run = vi.fn(async () => okRes({ undo: { undo: undoFn } }))
    const model = makeModel({ project: ready([]) }, { run: run as never })
    const toasts: kit.LabToast[] = []
    let opsRef!: ReturnType<typeof useDo>
    const Harness = () => { opsRef = useDo(); return <>{opsRef.node}</> }
    render(
      <kit.LabToastContext.Provider value={(toast) => { toasts.push(toast) }}>
        <WorkProvider model={model}><Harness /></WorkProvider>
      </kit.LabToastContext.Provider>,
    )
    // moveTask & cancelTask & patchMany
    await opsRef.patch('CAN-1', { project: 'p2' })
    expect(run).toHaveBeenCalledWith({ action: 'moveTask', input: { id: 'CAN-1', project: 'p2' } }, false)
    await opsRef.patch('CAN-1', { status: 'canceled' })
    expect(run).toHaveBeenCalledWith({ action: 'cancelTask', input: { id: 'CAN-1' } }, false)
    opsRef.patchMany(['CAN-1', 'CAN-2'], { prio: 3 })
    await waitFor(() => { expect(run).toHaveBeenCalledWith({ action: 'updateTask', input: { id: 'CAN-2', patch: { prio: 3 } } }, false) })
    // create with no active project and non-string value, plus toast undo action
    run.mockResolvedValueOnce(okRes({ value: 42, undo: { undo: undoFn } }))
    await opsRef.create('New one', {})
    toasts.at(-1)?.onAction?.()
    expect(undoFn).toHaveBeenCalledTimes(1)
    // pending and refused responses
    run.mockResolvedValueOnce({ ok: false, status: 'pending' } as never)
    await opsRef.act(() => ({ action: 'x', input: {} }))
    expect(toasts.at(-1)?.v).toBe('info')
    run.mockResolvedValueOnce({ ok: false, status: 'refused' } as never)
    await opsRef.act(() => ({ action: 'x', input: {} }))
    expect(toasts.at(-1)?.v).toBe('error')
    // remove with direct ok -> undo toast
    run.mockResolvedValueOnce(okRes({ undo: { undo: undoFn } }))
    await opsRef.remove(['CAN-1'])
    toasts.at(-1)?.onAction?.()
    expect(undoFn).toHaveBeenCalledTimes(2)
    // remove with in-use -> cancel dialog, then in-use -> confirm -> onForced undo toast
    run.mockResolvedValueOnce({ ok: false, status: 'in-use', bindings: [{ why: 'blocked by run' }] } as never)
    void opsRef.remove(['CAN-1'])
    const cancelBtn = await screen.findByRole('button', { name: 'Cancel' })
    fireEvent.click(cancelBtn)
    run.mockResolvedValueOnce({ ok: false, status: 'in-use', bindings: [{ why: 'blocked by run' }] } as never)
    run.mockResolvedValueOnce(okRes({ undo: { undo: undoFn } }))
    void opsRef.remove(['CAN-1'])
    const confirmBtn = await screen.findByRole('button', { name: 'Stop and delete' })
    fireEvent.click(confirmBtn)
    await waitFor(() => { expect(toasts.some(x => x.action === 'Undo')).toBe(true) })
    toasts.at(-1)?.onAction?.()
    expect(undoFn).toHaveBeenCalledTimes(3)
  })
})

describe('ActivityDialog & helpers', () => {
  it('formats ages, falls back on unknown activity keys, and renders pending/agent/failed-undo rows', async () => {
    const throwingT = (() => { throw new Error('missing') }) as never
    expect(entryText(throwingT, { id: id('e0'), at: 0, actor: { id: 'a', kind: 'human' }, target: { kind: 'task', id: 'CAN-1' }, result: 'applied', undoable: false, text: { key: 'unknown.key.xyz' } } as never)).toBe('unknown.key.xyz')
    const now = Date.now()
    const items = [
      { id: id('e1'), at: now, actor: { id: 'alice', kind: 'human' }, target: { kind: 'task', id: 'CAN-1' }, result: 'pending', undoable: false, text: { key: 'task.created', params: { title: 'A' } } },
      { id: id('e2'), at: now - 5 * 60_000, actor: { id: 'bot', kind: 'agent' }, target: { kind: 'task', id: 'CAN-1' }, result: 'applied', undoable: true, text: { key: 'task.created', params: { title: 'B' } } },
      { id: id('e3'), at: now - 180 * 60_000, actor: { id: undefined as never, kind: 'human' }, target: { kind: 'project', id: 'launch' }, result: 'undone', undoable: false, text: { key: 'task.created', params: { title: 'C' } } },
      { id: id('e4'), at: now - 2880 * 60_000, actor: { id: 'alice', kind: 'human' }, target: { kind: 'task', id: 'CAN-1' }, result: 'refused', undoable: false, text: { key: 'task.created', params: { title: 'D' } } },
    ]
    const undo = vi.fn(async () => ({ ok: false as const, status: 'refused' as const }))
    const activity = vi.fn()
      .mockResolvedValueOnce({ ok: false as const, status: 'error' as const })
      .mockResolvedValueOnce({ ok: true as const, value: { items, next: null } })
    const model = makeModel({}, { activity: activity as never, undo: undo as never })
    let agoFn!: (m: number) => string
    const Probe = () => { agoFn = useAgo(); return null }
    const view = render(<WorkProvider model={model}><Probe /><ActivityDialog onClose={vi.fn()} onOpenTask={vi.fn()} /></WorkProvider>)
    expect(agoFn(0)).toBe('just now')
    expect(agoFn(10)).toContain('10')
    expect(agoFn(120)).toContain('2')
    expect(agoFn(2880)).toContain('2')
    await waitFor(() => { expect(activity).toHaveBeenCalledTimes(1) })
    const model2 = makeModel({}, { activity: activity as never, undo: undo as never })
    view.rerender(<WorkProvider model={model2}><ActivityDialog onClose={vi.fn()} onOpenTask={vi.fn()} /></WorkProvider>)
    expect(await screen.findByText('Waiting')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Review' })).toBeTruthy()
    expect(screen.getAllByRole('button', { name: 'Open' }).length).toBeGreaterThan(0)
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    await waitFor(() => { expect(undo).toHaveBeenCalledWith('e2') })
  })

  it('tells a failed read, a filter without matches and an empty history apart', async () => {
    const byAgent = { id: id('e2'), at: Date.now(), actor: { id: 'bot', kind: 'agent' }, target: { kind: 'task', id: 'CAN-1' }, result: 'applied',
      undoable: false, text: { key: 'task.created', params: { title: 'B' } } }
    const activity = vi.fn()
      .mockResolvedValueOnce({ ok: false as const, status: 'error' as const })
      .mockResolvedValueOnce({ ok: true as const, value: { items: [byAgent], next: null } })
      .mockResolvedValue({ ok: true as const, value: { items: [], next: null } })
    const dialog = (model: ReturnType<typeof makeModel>) =>
      <WorkProvider model={model}><ActivityDialog onClose={vi.fn()} onOpenTask={vi.fn()} /></WorkProvider>
    const view = render(dialog(makeModel({}, { activity: activity as never })))
    expect(screen.getByRole('status', { name: 'Loading activity' })).toBeTruthy()
    expect(await screen.findByRole('heading', { name: 'Could not load the activity' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => { expect(activity).toHaveBeenCalledTimes(2) })
    fireEvent.click(await screen.findByRole('button', { name: 'Members' }))
    expect(screen.getByRole('heading', { name: 'Nothing matches this filter' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Show all activity' }))
    expect(screen.queryByRole('heading', { name: 'Nothing matches this filter' })).toBeNull()
    view.unmount()
    render(dialog(makeModel({}, { activity: activity as never })))
    expect(await screen.findByRole('heading', { name: 'No activity yet' })).toBeTruthy()
  })

  it('says why a change in the history could not be undone', async () => {
    const push = vi.fn()
    const item = {
      id: id('e2'), at: Date.now(), actor: { id: 'bot', kind: 'agent' }, target: { kind: 'task', id: 'CAN-1' }, result: 'applied', undoable: true,
      text: { key: 'task.created', params: { title: 'B' } },
    }
    const model = makeModel({}, {
      activity: vi.fn(async () => ({ ok: true as const, value: { items: [item], next: null } })) as never,
      undo: vi.fn(async () => ({
        ok: false as const, status: 'refused' as const,
        reason: { key: 'undo.blocked', params: { message: 'The file changed on disk' } },
      })),
    })
    render(
      <kit.LabToastContext.Provider value={push}>
        <WorkProvider model={model}><ActivityDialog onClose={vi.fn()} onOpenTask={vi.fn()} /></WorkProvider>
      </kit.LabToastContext.Provider>,
    )
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }))
    await waitFor(() => { expect(push).toHaveBeenCalledWith({ v: 'error', title: 'The file changed on disk' }) })
  })
})

describe('ProjectCards, Filters, cells, and BoardView', () => {
  it('renders ProjectCards with goals, sorted milestones, and menu actions', () => {
    const model = makeModel()
    const proj = { ...model.projects[0]!, goal: ['Ship v1', 'Ship v1'] as [string, string], goalId: 'g 1' }
    const onOpen = vi.fn(); const onEdit = vi.fn(); const onMilestones = vi.fn()
    render(
      <WorkProvider model={{ ...model, projects: [proj] }}>
        <ProjectCards tasks={model.tasks} onOpen={onOpen} onEdit={onEdit} onMilestones={onMilestones} />
      </WorkProvider>,
    )
    expect(screen.getByRole('link', { name: 'Ship v1' }).getAttribute('href')).toBe('#/projects/goals/g%201')
    fireEvent.click(screen.getByRole('button', { name: 'Launch' }))
    expect(onOpen).toHaveBeenCalledWith(proj)
    fireEvent.click(screen.getByLabelText('Project actions'))
    fireEvent.click(screen.getByRole('menuitem', { name: 'View tasks' }))
    expect(onOpen).toHaveBeenCalledTimes(2)
    fireEvent.click(screen.getByLabelText('Project actions'))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Milestones' }))
    expect(onMilestones).toHaveBeenCalledWith(proj)
  })

  it('edits and removes FilterChips including >2 selections', () => {
    const model = makeModel()
    const setFilters = vi.fn()
    const filters = { ...emptyFilters(), status: new Set(['backlog', 'todo', 'progress']) }
    expect(applyFilters(model.tasks, filters, 'CAN-1')).toHaveLength(1)
    expect(applyFilters(model.tasks, { ...emptyFilters(), assignee: new Set(['none']), prio: new Set(['2']), project: new Set(['launch']), label: new Set(['bug']) }, '')).toHaveLength(0)
    expect(applyFilters(model.tasks, { ...emptyFilters(), assignee: new Set(['alice']), prio: new Set(['1']), project: new Set(['launch']), label: new Set(['bug']) }, '')).toHaveLength(1)
    render(<WorkProvider model={model}><FilterChips tasks={model.tasks} filters={filters} setFilters={setFilters} /></WorkProvider>)
    expect(screen.getByText('3 selected')).toBeTruthy()
    fireEvent.click(screen.getByText('3 selected').closest('button') as HTMLElement)
    fireEvent.click(screen.getByRole('option', { name: /Backlog/ }))
    expect(setFilters).toHaveBeenCalled()
    fireEvent.click(screen.getByLabelText('Remove Status filter'))
    expect(setFilters).toHaveBeenCalledTimes(2)
    fireEvent.click(screen.getByTestId('pj-filter-add'))
    fireEvent.click(screen.getByRole('option', { name: /Bug/ }))
    expect(setFilters).toHaveBeenCalledTimes(3)
  })

  it('lets a person finish and reopen their own task, and reviews the work of an agent first', () => {
    const model = makeModel({
      person: ready([
        { id: 'alice', rev: 1, name: 'Alice', kind: 'human', status: 'active', self: true },
        { id: 'atlas', rev: 1, name: 'Atlas', kind: 'agent', status: 'active', self: false },
      ]),
    })
    const ctx = { t, fmt: (off: number) => `D${off}`, people: model.people, projects: model.projects, name: (p?: { name: [string, string] }) => p?.name[0] ?? '' }
    const person = model.people.find(each => each.kind === 'human')!.id
    const agent = model.people.find(each => each.kind === 'agent')!.id
    const offers = (status: 'todo' | 'progress' | 'review' | 'done', assignee: string) =>
      fieldSpec('status', { ...model.tasks[0]!, status, assignee }, vi.fn(), ctx).options.map(option => option.id)
    expect(offers('todo', person)).toContain('done')
    expect(offers('progress', person)).toContain('done')
    expect(offers('done', person)).toContain('progress')
    expect(offers('progress', agent)).not.toContain('done')
    expect(offers('review', agent)).toContain('done')
  })

  it('covers fieldSpec, FieldPop, dueTone, and useDueText for all field kinds', () => {
    const model = makeModel()
    const onPatch = vi.fn()
    const ctx = { t, fmt: (off: number) => `D${off}`, people: model.people, projects: model.projects, name: (p?: { name: [string, string] }) => p?.name[0] ?? '' }
    for (const kind of ['status', 'prio', 'assignee', 'project', 'due'] as const) {
      const bulk = fieldSpec(kind, undefined, onPatch, ctx)
      bulk.set(bulk.options[0]!.id)
      const single = fieldSpec(kind, { ...model.tasks[0]!, due: 3 }, onPatch, ctx)
      single.set(single.options.at(-1)!.id)
    }
    expect(onPatch).toHaveBeenCalled()
    expect(dueTone(-1, 'todo')).toBe('late')
    expect(dueTone(0, 'todo')).toBe('today')
    expect(dueTone(2, 'todo')).toBe('')
    expect(dueTone(0, 'done')).toBe('')
    let dueFn!: (d: number | null) => string
    const Probe = () => {
      dueFn = useDueText()
      return <FieldPop kind="assignee" task={model.tasks[0]!} onPatch={onPatch} render={({ ref, toggle }) => <button ref={ref} type="button" onClick={toggle}>Pick</button>} />
    }
    render(<WorkProvider model={model}><Probe /></WorkProvider>)
    expect(dueFn(null)).toBe('')
    expect(dueFn(0)).toBe('Today')
    expect(dueFn(1)).toBe('Tomorrow')
    expect(dueFn(-1)).toBe('Yesterday')
    expect(dueFn(5)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Pick' }))
    fireEvent.click(screen.getByRole('option', { name: 'Unassigned' }))
    expect(onPatch).toHaveBeenCalledWith({ assignee: null })
  })

  it('covers BoardView compose, Escape, drag/drop legal & illegal, and blocked/selected states', () => {
    const model = makeModel()
    const tasks = [
      { ...model.tasks[0]!, status: 'todo' as const, blocked: true },
      { ...model.tasks[1]!, status: 'progress' as const },
    ]
    const ops = { patch: vi.fn(), patchMany: vi.fn(), remove: vi.fn(), add: vi.fn(), open: vi.fn(), askDelete: vi.fn() }
    const setComposing = vi.fn()
    const view = render(<WorkProvider model={model}><BoardView tasks={tasks} ops={ops} peekId="CAN-2" composing={null} setComposing={setComposing} /></WorkProvider>)
    // Click + on Todo column
    fireEvent.click(screen.getAllByLabelText('New task')[1] as HTMLElement)
    expect(setComposing).toHaveBeenCalledWith('todo')
    // Render with composing='todo'
    view.rerender(<WorkProvider model={model}><BoardView tasks={tasks} ops={ops} peekId="CAN-2" composing="todo" setComposing={setComposing} /></WorkProvider>)
    const box = screen.getByLabelText('New task title')
    fireEvent.change(box, { target: { value: 'Board task' } })
    fireEvent.keyDown(box, { key: 'Enter', shiftKey: true })
    expect(ops.add).not.toHaveBeenCalled()
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(ops.add).toHaveBeenCalledWith('Board task', { status: 'todo' })
    fireEvent.keyDown(box, { key: 'Escape' })
    expect(setComposing).toHaveBeenCalledWith(null)
    // Click card -> ops.open, drag card over legal & illegal columns, dragLeave & dragEnd
    const card = screen.getByText('Write copy').closest('button') as HTMLElement
    fireEvent.click(card)
    expect(ops.open).toHaveBeenCalledWith('CAN-1')
    const dt = { effectAllowed: 'none' }
    fireEvent.dragStart(card, { dataTransfer: dt })
    const doneCol = screen.getByRole('group', { name: 'Done' })
    const progressCol = screen.getByRole('group', { name: 'In progress' })
    fireEvent.dragOver(doneCol)
    fireEvent.dragOver(progressCol)
    fireEvent.dragLeave(doneCol)
    fireEvent.dragLeave(progressCol)
    fireEvent.dragEnd(card)
  })
})

describe('ActivityDialog settings link', () => {
  it('closes the dialog and opens the agents settings, and shows no link without an opener', () => {
    const onClose = vi.fn(); const openAgentSettings = vi.fn()
    const model = makeModel()
    const view = render(<WorkProvider model={model}><ActivityDialog onClose={onClose} onOpenTask={vi.fn()} /></WorkProvider>)
    expect(screen.queryByRole('button', { name: 'Open Settings' })).toBeNull()
    view.rerender(
      <WorkProvider model={{ ...model, openAgentSettings }}><ActivityDialog onClose={onClose} onOpenTask={vi.fn()} /></WorkProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Open Settings' }))
    expect(onClose).toHaveBeenCalledOnce()
    expect(openAgentSettings).toHaveBeenCalledOnce()
  })
})
