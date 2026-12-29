// @vitest-environment jsdom
/** The paged task board against the real Host board kind: large columns, failures, slow answers, and live changes. */
import { useSyncExternalStore } from 'react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { Context } from '@moonweaveai/cordis'
import { kit } from '@moonweaveai/orsus-client-ui-primitives'
import type {
  EntityFilter, EntityId, EntityPage, KindAdapter, WorkspaceActor, WorkspaceChange, WorkspaceEntity, WorkspaceQueryRequest,
} from '@moonweaveai/orsus-experimental-workspace-domain/types'
import { apply as hostApply } from '../src/index.ts'
import { ProjectsContainer, type ContainerProps } from '../src/client/containers.tsx'
import type { BoardPager } from '../src/client/types.ts'
import { containerProps, project, stateOf, task } from './support.client.ts'

const id = (value: string): EntityId => value as EntityId
const ready = <T,>(items: readonly T[]) => ({ items, status: 'ready' as const })
const actor: WorkspaceActor = { kind: 'human', id: 'alice', spaceId: 'sp-1' }

beforeEach(() => { localStorage.setItem('orsus.work.taskView', 'board') })
afterEach(() => {
  cleanup()
  localStorage.clear()
})

/** A task as the Host serves it: plain JSON. */
const row = (key: string, patch: Parameters<typeof task>[0] = {}): WorkspaceEntity => (
  JSON.parse(JSON.stringify(task({ id: id(key), title: `Job ${key}`, ...patch }))) as WorkspaceEntity
)

const rowsOf = (status: 'todo' | 'progress' | 'done', count: number, prefix: string): WorkspaceEntity[] => (
  Array.from({ length: count }, (_, i) => row(`${prefix}-${String(i + 1)}`, { status }))
)

async function mountHost(rows: WorkspaceEntity[], options: { readonly withTasks?: boolean } = {}) {
  const kinds = new Map<string, KindAdapter>()
  const watchers = new Set<(change: WorkspaceChange) => void>()
  const announced: unknown[] = []
  if (options.withTasks !== false) {
    kinds.set('task', {
      list: (): EntityPage => ({ items: [...rows], nextCursor: null }),
      get: target => rows.find(item => item.id === target),
    })
  }
  const domain = {
    registerKind(kind: string, adapter: KindAdapter): () => void {
      kinds.set(kind, adapter)
      return () => { kinds.delete(kind) }
    },
    query(kind: string, filter: EntityFilter, viewer: WorkspaceActor): EntityPage {
      const adapter = kinds.get(kind)
      if (adapter === undefined) throw new Error(`no owner registered the workspace kind '${kind}'`)
      return adapter.list(filter, viewer)
    },
    watch(listener: (change: WorkspaceChange) => void): () => void {
      watchers.add(listener)
      return () => { watchers.delete(listener) }
    },
    announce(_spaceId: string, patches: unknown): void { announced.push(patches) },
  }
  const ctx = new Context()
  ctx.provide('workspaceDomain' as never, domain as never)
  await ctx.plugin({ apply: hostApply }).await()
  return { domain, kinds, watchers, announced, ctx }
}

/** The board page over a store whose kinds the test changes, and a query the test can hold back or fail. */
async function mountBoard(rows: WorkspaceEntity[]) {
  const host = await mountHost(rows)
  const requests: WorkspaceQueryRequest[] = []
  const gate = { hold: false, fail: (_: WorkspaceQueryRequest): boolean => false, waiting: [] as (() => void)[] }
  const query: BoardPager['query'] = async (request) => {
    requests.push(request)
    if (gate.hold) await new Promise<void>((resolve) => { gate.waiting.push(resolve) })
    if (gate.fail(request)) return { ok: false, error: { code: 'gateway/internal', message: 'down' } }
    return { ok: true, value: host.domain.query(request.kind, request.filter ?? {}, actor) }
  }
  const listeners = new Set<() => void>()
  const kinds: Parameters<typeof stateOf>[0] = {
    project: ready([project()]),
    label: ready([]),
    view: ready([]),
    milestone: ready([]),
    person: ready([{ id: 'alice', rev: 1, name: 'Alice', kind: 'human', status: 'active', self: true }]),
  }
  let state = stateOf(kinds)
  const change = (next: Parameters<typeof stateOf>[0]): void => {
    Object.assign(kinds, next)
    state = stateOf(kinds)
    for (const listener of listeners) listener()
  }
  const base = containerProps({})
  const loadTasks = { finish: (): void => { change({ task: ready(rows) }) } }
  base.load.mockImplementation((kind: string) => {
    if (kind === 'task' && kinds.task === undefined) queueMicrotask(() => { act(() => { change({ task: { items: [], status: 'loading' } }) }) })
  })
  const useSnapshot = ((select: (value: unknown) => unknown) => useSyncExternalStore(
    (listener) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    () => select(state),
  )) as ContainerProps['useSnapshot']
  const props = { ...base, useSnapshot, boardPager: { query } }
  const view = render(
    <kit.LabToastContext.Provider value={() => undefined}>
      <ProjectsContainer {...props} />
    </kit.LabToastContext.Provider>,
  )
  return {
    ...host, props, requests, gate, view,
    release: async (): Promise<void> => {
      await act(async () => {
        gate.hold = false
        for (const resolve of gate.waiting.splice(0)) resolve()
      })
    },
    /** The Host announced a change of tasks. */
    changed: (rev: number): void => { act(() => { change({ work_task_board: ready([{ id: 'counts', rev }]) } as never) }) },
    finishTasks: (): void => { act(loadTasks.finish) },
  }
}

const count = (status: string): string => screen.getByTestId(`board-count-${status}`).textContent ?? ''
const column = (name: string): HTMLElement => screen.getByRole('group', { name })
const card = (key: string): HTMLElement | null => document.querySelector<HTMLElement>(`[data-row="${key}"]`)
const pages = (requests: readonly WorkspaceQueryRequest[], status: string) => (
  requests.filter(request => request.filter?.where?.['column'] === status)
)

function dragTo(source: HTMLElement, target: HTMLElement): void {
  fireEvent.dragStart(source, { dataTransfer: { effectAllowed: '' } })
  fireEvent.dragOver(target)
  fireEvent.drop(target)
}

describe('Host board kind', () => {
  it('counts and pages with one filter rule, in creation order', async () => {
    const rows = [
      row('CAN-10', { createdAt: 2, labels: ['bug'] }),
      row('CAN-2', { createdAt: 1, labels: ['bug'] }),
      row('CAN-3', { createdAt: 3, labels: ['ui'] }),
      row('CAN-4', { createdAt: 4, labels: ['bug'], trashed: true }),
      row('CAN-5', { createdAt: 5, labels: ['bug'], status: 'done', archived: true }),
    ]
    const { domain, ctx } = await mountHost(rows)
    const where = { label: ['bug'], project: ['launch', 'other'] }
    expect(domain.query('work_task_board', { where }, actor).items[0]).toMatchObject({ total: 2, counts: { todo: 2, done: 0 } })
    const first = domain.query('work_task_board', { where: { ...where, column: 'todo' }, limit: 1 }, actor)
    expect(first.items.map(item => item.id)).toEqual(['CAN-2'])
    // The row the cursor names may be gone by the next request.
    rows.splice(1, 1)
    const next = domain.query('work_task_board', { where: { ...where, column: 'todo' }, limit: 1, cursor: first.nextCursor! }, actor)
    expect(next).toMatchObject({ items: [{ id: 'CAN-10' }], nextCursor: null })
    await ctx.fiber.dispose()
  })

  it('changes the stamp of the changed column only and announces task changes', async () => {
    const rows = [row('CAN-1'), row('CAN-2', { status: 'done' })]
    const { domain, watchers, announced } = await mountHost(rows)
    const stamps = () => domain.query('work_task_board', {}, actor).items[0]!['stamps'] as Record<string, number>
    const before = stamps()
    rows[0] = { ...rows[0]!, rev: 2 }
    expect(stamps()['todo']).not.toBe(before['todo'])
    expect(stamps()['done']).toBe(before['done'])
    for (const listener of watchers) listener({ spaceId: 'sp-1', epoch: 'e', seq: 1, patches: [{ kind: 'task', id: id('CAN-1'), rev: 2, op: 'put' }] })
    expect(announced).toEqual([[{ kind: 'work_task_board', id: 'counts', rev: 2, op: 'put' }]])
  })

  it('passes a failed task read on instead of answering zero tasks', async () => {
    const { domain } = await mountHost([], { withTasks: false })
    expect(() => domain.query('work_task_board', {}, actor)).toThrow('task')
  })
})

describe('paged board', () => {
  it('draws 5,000 cards per column from one page each, and exports all of them after reading the list', async () => {
    const rows = [...rowsOf('todo', 5_000, 'T'), ...rowsOf('done', 5_000, 'D')]
    const board = await mountBoard(rows)
    await waitFor(() => { expect(card('T-1')).not.toBeNull() })
    expect([count('todo'), count('done')]).toEqual(['5000', '5000'])
    expect(document.querySelectorAll('[data-row]').length).toBeLessThan(60)
    expect(pages(board.requests, 'todo')).toHaveLength(1)
    expect(pages(board.requests, 'done')).toHaveLength(0)
    expect(board.props.load).not.toHaveBeenCalledWith('task')

    fireEvent.click(screen.getByRole('button', { name: 'More' }))
    fireEvent.click(screen.getByRole('menuitem', { name: /Export/ }))
    const waiting = await screen.findByRole('dialog', { name: 'All tasks' })
    await waitFor(() => { expect(within(waiting).getByRole('status').textContent).toBe('Reading all tasks…') })
    expect(board.props.load).toHaveBeenCalledWith('task')
    board.finishTasks()
    const dialog = await screen.findByRole('dialog', { name: /Export/ })
    expect(dialog.textContent).toContain('10000')
    // The board stayed on screen.
    expect(card('T-1')).not.toBeNull()
  })

  it('keeps the cards of a column whose next page fails and asks again only on Retry', async () => {
    const board = await mountBoard(rowsOf('todo', 120, 'T'))
    await waitFor(() => { expect(card('T-1')).not.toBeNull() })
    board.gate.fail = request => request.filter?.cursor !== undefined
    const scroller = document.querySelector<HTMLElement>('[data-board-scroll="todo"]')!
    fireEvent.scroll(scroller)
    const alert = await within(column('Todo')).findByRole('alert')
    expect(alert.textContent).toContain('This column did not load.')
    fireEvent.scroll(scroller)
    expect(pages(board.requests, 'todo')).toHaveLength(2)
    expect(card('T-1')).not.toBeNull()
    board.gate.fail = () => false
    fireEvent.click(within(alert).getByRole('button', { name: 'Retry' }))
    await waitFor(() => { expect(within(column('Todo')).queryByRole('alert')).toBeNull() })
    expect(pages(board.requests, 'todo')).toHaveLength(3)
  })

  it('shows a failed first page inside its column', async () => {
    localStorage.setItem('orsus.work.boardFolded', JSON.stringify({ 'alice::all': { done: false } }))
    const rows = [row('T-1'), row('D-1', { status: 'done' })]
    const board = await mountBoard(rows)
    board.gate.fail = request => request.filter?.where?.['column'] === 'done'
    await waitFor(() => { expect(card('T-1')).not.toBeNull() })
    expect((await within(column('Done')).findByRole('alert')).textContent).toContain('This column did not load.')
    expect(pages(board.requests, 'done')).toHaveLength(1)
  })

  it('merges changes that arrive together and does not restart a slow refresh', async () => {
    const rows = [row('T-1'), row('P-1', { status: 'progress' })]
    const board = await mountBoard(rows)
    await waitFor(() => { expect(card('P-1')).not.toBeNull() })
    const before = board.requests.length
    board.gate.hold = true
    board.changed(2)
    board.changed(3)
    board.changed(4)
    await waitFor(() => { expect(board.requests.length).toBe(before + 1) })
    // Changes during the slow answer wait for it.
    rows[0] = { ...rows[0]!, rev: 2, title: 'Renamed' }
    board.changed(5)
    await new Promise(resolve => setTimeout(resolve, 300))
    expect(board.requests.length).toBe(before + 1)
    expect(card('T-1')).not.toBeNull()
    await board.release()
    await waitFor(() => { expect(card('T-1')?.textContent).toContain('Renamed') })
    // Only the column that changed was read again.
    expect(pages(board.requests.slice(before), 'progress')).toHaveLength(0)
  })

  it('moves a card at once and takes it back when the Host refuses', async () => {
    const board = await mountBoard([row('T-1'), row('P-1', { status: 'progress' })])
    await waitFor(() => { expect(card('P-1')).not.toBeNull() })
    let answer = (_: unknown): void => {}
    board.props.act.mockImplementation(() => new Promise((resolve) => { answer = resolve }))
    dragTo(card('T-1')!, column('In progress'))
    expect(within(column('In progress')).queryByText('Job T-1')).not.toBeNull()
    expect([count('todo'), count('progress')]).toEqual(['0', '2'])
    await act(async () => { answer({ ok: false, status: 'forbidden', reason: { key: 'act.viewer' } }) })
    expect(within(column('Todo')).queryByText('Job T-1')).not.toBeNull()
    expect([count('todo'), count('progress')]).toEqual(['1', '1'])
  })

  it('keeps keyboard focus on a card another person moves', async () => {
    const rows = [row('T-1'), row('P-1', { status: 'progress' })]
    const board = await mountBoard(rows)
    await waitFor(() => { expect(card('T-1')).not.toBeNull() })
    card('T-1')!.focus()
    rows[0] = { ...rows[0]!, rev: 2, status: 'progress' }
    board.changed(2)
    await waitFor(() => { expect(count('progress')).toBe('2') })
    expect(document.activeElement).toBe(card('T-1'))
  })

  it('does not fold an open Done column that grows past the limit', async () => {
    const rows = rowsOf('done', 19, 'D')
    const board = await mountBoard(rows)
    await waitFor(() => { expect(card('D-1')).not.toBeNull() })
    rows.push(...rowsOf('done', 10, 'E'))
    board.changed(2)
    await waitFor(() => { expect(count('done')).toBe('29') })
    expect(column('Done').dataset['folded']).toBeUndefined()
  })

  it('says when every match of a search is in a folded column', async () => {
    await mountBoard([...rowsOf('done', 25, 'D'), row('T-1')])
    await waitFor(() => { expect(card('T-1')).not.toBeNull() })
    fireEvent.click(screen.getByRole('button', { name: 'Search tasks' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Search tasks' }), { target: { value: 'Job D-' } })
    const note = await screen.findByText('Every matching task (25) is in a folded column.')
    fireEvent.click(within(note.parentElement!).getByRole('button', { name: 'Unfold those columns' }))
    await waitFor(() => { expect(card('D-1')).not.toBeNull() })
  })

  it('reads the list for a drawer and names a blocking task outside the loaded pages', async () => {
    const rows = [...rowsOf('todo', 80, 'T'), row('D-1', { status: 'done' })]
    rows[0] = { ...rows[0]!, blockedBy: ['T-80'] }
    const board = await mountBoard(rows)
    await waitFor(() => { expect(card('T-1')).not.toBeNull() })
    fireEvent.click(card('T-1')!)
    const drawer = screen.getByRole('complementary', { name: 'Task details' })
    await waitFor(() => { expect(drawer.textContent).toContain('Reading all tasks…') })
    board.finishTasks()
    await waitFor(() => { expect(drawer.textContent).toContain('Job T-80') })
  })
})
