/**
 * Data of the task board: server counts, one page per request for each open column, changes shown before the Host
 * confirms them, and merged refreshes. It never loads the whole task list.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { WorkspaceQueryRequest } from '@moonweaveai/orsus-experimental-workspace-domain/types'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import type { BoardPager, TaskEntity, WorkTaskCountsEntity } from '../types.ts'
import { applyFilters, type Filters } from './Filters.tsx'
import { projectTaskEntity, type Status, type Task } from './model.tsx'

/** Number of tasks requested per page on an open board column. */
export const BOARD_PAGE_SIZE = 50

/** Changes that arrive within this time share one refresh. */
export const BOARD_REFRESH_QUIET_MS = 200

const ALL_STATUSES: readonly Status[] = ['backlog', 'todo', 'progress', 'review', 'done', 'canceled']

type ByStatus<T> = Readonly<Record<Status, T>>

const byStatus = <T>(value: (status: Status) => T): Record<Status, T> => ({
  backlog: value('backlog'),
  todo: value('todo'),
  progress: value('progress'),
  review: value('review'),
  done: value('done'),
  canceled: value('canceled'),
})

/** Loaded part of one board column. */
export interface BoardColumnSlice {
  readonly items: readonly Task[]
  readonly nextCursor: string | null
  /** A first or further page is on its way. */
  readonly loading: boolean
  /** The first page arrived. */
  readonly loaded: boolean
  /** The request that failed and waits for a person to retry it. */
  readonly failed: 'reload' | 'more' | null
  /** Column stamp of the counts the loaded cards match. */
  readonly stamp: number | null
}

const EMPTY_SLICE: BoardColumnSlice = { items: [], nextCursor: null, loading: false, loaded: false, failed: null, stamp: null }

interface Snapshot {
  readonly phase: 'loading' | 'error' | 'ready'
  /** The latest refresh of the counts failed; the shown cards are older than the workspace. */
  readonly stale: boolean
  readonly counts: ByStatus<number> | null
  readonly stamps: ByStatus<number>
  readonly unfilteredTotal: number
  readonly filteredTotal: number
  readonly columns: ByStatus<BoardColumnSlice>
}

const INITIAL: Snapshot = {
  phase: 'loading',
  stale: false,
  counts: null,
  stamps: byStatus(() => 0),
  unfilteredTotal: 0,
  filteredTotal: 0,
  columns: byStatus(() => EMPTY_SLICE),
}

/** One change a person made that the board shows before the Host's answer is in the loaded pages. */
interface Edit {
  readonly token: number
  readonly task: Task
  readonly changes: Partial<Task>
  readonly confirmed: boolean
}

/** What {@link useBoardPager} returns; the object stays the same while nothing in it changes. */
export interface BoardPagerController {
  readonly active: boolean
  readonly phase: Snapshot['phase']
  readonly stale: boolean
  readonly counts: ByStatus<number> | null
  readonly unfilteredTotal: number
  readonly filteredTotal: number
  readonly columns: ByStatus<BoardColumnSlice>
  readonly loadedTasks: readonly Task[]
  /** Lay unconfirmed changes over tasks read elsewhere. */
  readonly overlay: (tasks: readonly Task[]) => readonly Task[]
  readonly loadMore: (status: Status) => void
  readonly retryColumn: (status: Status) => void
  readonly retry: () => void
  /**
   * Show a change at once.
   * @returns the function to call with the Host's answer; false takes the change back.
   */
  readonly begin: (task: Task, changes: Partial<Task>) => (ok: boolean) => void
  /** Keep refreshes from replacing cards while a card is dragged. */
  readonly hold: (held: boolean) => void
}

type Where = Readonly<Record<string, JsonValue>>

function buildWhere(filters: Filters, q: string): Where {
  const where: Record<string, JsonValue> = {}
  for (const key of ['status', 'project', 'assignee', 'prio', 'label'] as const) {
    if (filters[key].size > 0) where[key] = [...filters[key]].sort()
  }
  if (q.trim() !== '') where['q'] = q.trim()
  return where
}

const orderTasks = (a: Task, b: Task): number =>
  (a.createdAt ?? 0) - (b.createdAt ?? 0) || a.created - b.created || a.id.localeCompare(b.id, 'en', { numeric: true })

/** Changed tasks by id, each with its changes applied, and the column the loaded pages still count it in. */
function merged(edits: readonly Edit[]): Map<string, { readonly task: Task; readonly from: Status }> {
  const out = new Map<string, { readonly task: Task; readonly from: Status }>()
  for (const edit of edits) {
    const before = out.get(edit.task.id)
    out.set(edit.task.id, { task: { ...(before?.task ?? edit.task), ...edit.changes }, from: before?.from ?? edit.task.status })
  }
  return out
}

/** The counts row of a counts answer. */
function countsOf(items: readonly object[]): WorkTaskCountsEntity {
  return items[0] as WorkTaskCountsEntity
}

/** One query that resolves with a failure instead of rejecting. */
async function ask(
  pager: BoardPager, request: WorkspaceQueryRequest, signal: AbortSignal,
): Promise<Awaited<ReturnType<BoardPager['query']>>> {
  try {
    return await pager.query(request, signal)
  } catch (error) {
    // A transport that throws is the same failed read to the board, which shows it with a Retry.
    return { ok: false, error: { code: 'workspace/unavailable', message: String(error) } }
  }
}

/**
 * Coordinate the board's counts, column pages, unconfirmed changes, and refreshes.
 * @param options - board query service, filters, day, fold predicate, and a number that grows when tasks changed.
 * @returns the board data and its commands.
 */
export function useBoardPager(options: {
  readonly enabled: boolean
  readonly boardPager: BoardPager | undefined
  readonly filters: Filters
  readonly q: string
  readonly today: number
  readonly isFolded: (status: Status, count: number) => boolean
  readonly refreshToken: number
}): BoardPagerController {
  const { boardPager, filters, q, today, isFolded, refreshToken } = options
  const enabled = options.enabled && boardPager !== undefined
  const [snapshot, setSnapshot] = useState<Snapshot>(INITIAL)
  const [edits, setEdits] = useState<readonly Edit[]>([])

  const where = useMemo(() => buildWhere(filters, q), [filters, q])
  const whereKey = JSON.stringify(where)

  // The latest render's inputs and the request bookkeeping, read by callbacks that outlive a render.
  const live = useRef({ boardPager, enabled, where, filters, q, today, isFolded, snapshot, edits })
  live.current = { boardPager, enabled, where, filters, q, today, isFolded, snapshot, edits }
  const flow = useRef({
    /** Grows when filters or day change; answers of an earlier view are dropped. */
    view: 0,
    /** Grows when a change begins or ends; a refresh that started before is dropped. */
    edit: 0,
    token: 0,
    running: false,
    dirty: false,
    dragging: false,
    timer: undefined as ReturnType<typeof setTimeout> | undefined,
    abort: new AbortController(),
    busy: new Set<Status>(),
    wanted: new Set<Status>(),
  })

  const update = useCallback((change: (prev: Snapshot) => Snapshot): void => {
    live.current.snapshot = change(live.current.snapshot)
    setSnapshot(live.current.snapshot)
  }, [])

  const setColumn = useCallback((status: Status, change: Partial<BoardColumnSlice>): void => {
    update(prev => ({ ...prev, columns: { ...prev.columns, [status]: { ...prev.columns[status], ...change } } }))
  }, [update])

  /** Keep the object of a task whose revision did not change, so its card is not redrawn. */
  const project = useCallback((raws: readonly object[], known: readonly Task[], day: number): Task[] => {
    const old = new Map(known.map(task => [task.id, task as Task & { readonly rev?: number }]))
    return raws.map((raw) => {
      const entity = raw as TaskEntity
      const same = old.get(entity.id)
      // Days are relative, so an object of an earlier day is projected again.
      return same?.rev === entity.rev && same.created === entity.created - day ? same : projectTaskEntity(entity, day)
    })
  }, [])

  const pageRequest = useCallback((status: Status, limit: number, cursor: string | null): WorkspaceQueryRequest => ({
    kind: 'work_task_board',
    filter: { where: { ...live.current.where, column: status }, limit, ...(cursor === null ? {} : { cursor }) },
  }), [])

  /** Load a column's cards again from the start, or its next page. */
  const loadColumn = useCallback(async (status: Status, mode: 'reload' | 'more'): Promise<void> => {
    const { boardPager: pager, snapshot: before, today: day } = live.current
    const slice = before.columns[status]
    if (pager === undefined || flow.current.busy.has(status)) return
    const view = flow.current.view
    const stamp = before.stamps[status]
    flow.current.busy.add(status)
    setColumn(status, { loading: true, failed: null })
    const limit = mode === 'more' ? BOARD_PAGE_SIZE : Math.max(BOARD_PAGE_SIZE, slice.items.length)
    const res = await ask(pager, pageRequest(status, limit, mode === 'more' ? slice.nextCursor : null), flow.current.abort.signal)
    if (flow.current.view !== view) return
    flow.current.busy.delete(status)
    if (!res.ok) {
      flow.current.wanted.delete(status)
      setColumn(status, { loading: false, failed: mode })
      return
    }
    const current = live.current.snapshot.columns[status].items
    const next = project(res.value.items, current, day)
    const seen = new Set(current.map(task => task.id))
    setColumn(status, {
      items: mode === 'more' ? [...current, ...next.filter(task => !seen.has(task.id))] : next,
      nextCursor: res.value.nextCursor,
      loading: false,
      loaded: true,
      stamp: mode === 'more' ? slice.stamp : stamp,
    })
    if (flow.current.wanted.delete(status) && res.value.nextCursor !== null) void loadColumn(status, 'more')
  }, [pageRequest, project, setColumn])

  const schedule = useCallback((delay: number): void => {
    if (flow.current.timer !== undefined) return
    flow.current.timer = setTimeout(() => {
      flow.current.timer = undefined
      void refreshRef.current()
    }, delay)
  }, [])

  const requestRefresh = useCallback((): void => {
    if (flow.current.running) flow.current.dirty = true
    else schedule(BOARD_REFRESH_QUIET_MS)
  }, [schedule])

  const held = useCallback((): boolean => (
    flow.current.dragging || live.current.edits.some(edit => !edit.confirmed)
  ), [])

  /** Read the counts, then every open column whose stamp changed, and show all of it at once. */
  const refresh = useCallback(async (): Promise<void> => {
    const { boardPager: pager, enabled: on, where: viewWhere, today: day } = live.current
    if (pager === undefined || !on) return
    if (held()) { flow.current.dirty = true; return }
    const { view, edit, abort } = flow.current
    const outdated = (): boolean => flow.current.view !== view || flow.current.edit !== edit || flow.current.dragging
    flow.current.running = true
    flow.current.dirty = false
    const finish = (): void => {
      if (flow.current.view !== view) return
      flow.current.running = false
      if (flow.current.dirty) schedule(BOARD_REFRESH_QUIET_MS)
    }
    const filtered = Object.keys(viewWhere).length > 0
    const [countsRes, allRes] = await Promise.all([
      ask(pager, { kind: 'work_task_board', filter: filtered ? { where: viewWhere } : {} }, abort.signal),
      filtered ? ask(pager, { kind: 'work_task_board', filter: {} }, abort.signal) : null,
    ])
    if (outdated()) { flow.current.dirty = true; finish(); return }
    if (!countsRes.ok || (allRes !== null && !allRes.ok)) {
      update(prev => (prev.counts === null ? { ...prev, phase: 'error' } : { ...prev, stale: true }))
      finish()
      return
    }
    const entity = countsOf(countsRes.value.items)
    const total = allRes === null ? entity.total : countsOf(allRes.value.items).total
    const before = live.current.snapshot.columns
    const changed = ALL_STATUSES.filter(status => entity.counts[status] > 0 && !live.current.isFolded(status, entity.counts[status])
      && !flow.current.busy.has(status) && before[status].stamp !== entity.stamps[status])
    for (const status of changed) flow.current.busy.add(status)
    const fetched = await Promise.all(changed.map(async (status) => {
      const limit = Math.max(BOARD_PAGE_SIZE, before[status].items.length)
      return [status, await ask(pager, pageRequest(status, limit, null), abort.signal)] as const
    }))
    if (flow.current.view === view) for (const status of changed) flow.current.busy.delete(status)
    if (outdated()) { flow.current.dirty = true; finish(); return }
    update((prev) => {
      const columns = byStatus((status) => {
        const slice = prev.columns[status]
        const res = fetched.find(entry => entry[0] === status)?.[1]
        if (res?.ok === true) {
          return {
            items: project(res.value.items, slice.items, day), nextCursor: res.value.nextCursor,
            loading: false, loaded: true, failed: null, stamp: entity.stamps[status],
          }
        }
        if (res !== undefined) return { ...slice, failed: 'reload' as const }
        if (entity.counts[status] === 0) return { ...EMPTY_SLICE, loaded: true, stamp: entity.stamps[status] }
        // A folded column whose cards changed is read again when it opens.
        if (slice.stamp !== entity.stamps[status] && live.current.isFolded(status, entity.counts[status])) return EMPTY_SLICE
        return slice
      })
      return {
        phase: 'ready', stale: false, counts: entity.counts, stamps: entity.stamps,
        unfilteredTotal: total, filteredTotal: entity.total, columns,
      }
    })
    setEdits(prev => (prev.some(one => one.confirmed) ? prev.filter(one => !one.confirmed) : prev))
    finish()
    // A scroll that asked for more while its column was being read again.
    for (const status of changed) if (flow.current.wanted.delete(status)) void loadColumn(status, 'more')
  }, [held, loadColumn, pageRequest, project, schedule, update])
  const refreshRef = useRef(refresh)
  refreshRef.current = refresh

  /** Drop every running request and what belongs to it. */
  const restart = useCallback((): void => {
    const state = flow.current
    state.view += 1
    state.abort.abort()
    state.abort = new AbortController()
    clearTimeout(state.timer)
    state.timer = undefined
    state.running = false
    state.busy.clear()
    state.wanted.clear()
  }, [])

  useEffect(() => () => { restart() }, [restart])

  // A new filter or day: every column is read again. The first read starts at once, later ones after typing pauses.
  useEffect(() => {
    if (!enabled) return
    restart()
    update(prev => ({
      ...prev,
      phase: prev.counts === null ? 'loading' : prev.phase,
      columns: byStatus(status => ({ ...prev.columns[status], stamp: null, loading: false, failed: null })),
    }))
    if (live.current.snapshot.counts === null) void refreshRef.current()
    else schedule(BOARD_REFRESH_QUIET_MS)
  }, [enabled, whereKey, today, restart, schedule, update])

  const seenToken = useRef(refreshToken)
  useEffect(() => {
    if (seenToken.current === refreshToken) return
    seenToken.current = refreshToken
    if (enabled) requestRefresh()
  }, [enabled, refreshToken, requestRefresh])

  // An opened column without cards gets its first page. A failed one waits for Retry.
  useEffect(() => {
    if (!enabled || snapshot.counts === null) return
    for (const status of ALL_STATUSES) {
      const slice = snapshot.columns[status]
      const count = snapshot.counts[status]
      if (count > 0 && !slice.loaded && !slice.loading && slice.failed === null && !isFolded(status, count)) {
        void loadColumn(status, 'reload')
      }
    }
  }, [enabled, snapshot, isFolded, loadColumn])

  const loadMore = useCallback((status: Status): void => {
    const slice = live.current.snapshot.columns[status]
    if (!live.current.enabled || !slice.loaded || slice.failed !== null || slice.nextCursor === null) return
    if (flow.current.busy.has(status)) flow.current.wanted.add(status)
    else void loadColumn(status, 'more')
  }, [loadColumn])

  const retryColumn = useCallback((status: Status): void => {
    const failed = live.current.snapshot.columns[status].failed
    if (failed !== null) void loadColumn(status, failed)
  }, [loadColumn])

  const retry = useCallback((): void => {
    update(prev => (prev.counts === null ? { ...prev, phase: 'loading' } : prev))
    restart()
    void refreshRef.current()
  }, [restart, update])

  const hold = useCallback((dragging: boolean): void => {
    flow.current.dragging = dragging
    if (!dragging && flow.current.dirty && !flow.current.running) schedule(BOARD_REFRESH_QUIET_MS)
  }, [schedule])

  const begin = useCallback((task: Task, changes: Partial<Task>): ((ok: boolean) => void) => {
    flow.current.token += 1
    flow.current.edit += 1
    const token = flow.current.token
    live.current.edits = [...live.current.edits, { token, task, changes, confirmed: false }]
    setEdits(live.current.edits)
    return (ok) => {
      flow.current.edit += 1
      // Without a board to refresh, the store already holds the Host's answer.
      const keep = ok && live.current.enabled
      live.current.edits = keep
        ? live.current.edits.map(edit => (edit.token === token ? { ...edit, confirmed: true } : edit))
        : live.current.edits.filter(edit => edit.token !== token)
      setEdits(live.current.edits)
      if (live.current.enabled) requestRefresh()
    }
  }, [requestRefresh])

  const shown = useMemo(() => {
    const changed = merged(edits)
    if (changed.size === 0 || snapshot.counts === null) {
      return { counts: snapshot.counts, columns: snapshot.columns, total: snapshot.filteredTotal }
    }
    const counts = { ...snapshot.counts }
    let total = snapshot.filteredTotal
    const columns = byStatus((status) => {
      const slice = snapshot.columns[status]
      return { ...slice, items: slice.items.filter(task => !changed.has(task.id)) }
    })
    for (const { task, from } of changed.values()) {
      counts[from] = Math.max(0, counts[from] - 1)
      if (applyFilters([task], filters, q).length === 0) { total -= 1; continue }
      counts[task.status] += 1
      columns[task.status] = { ...columns[task.status], items: [...columns[task.status].items, task].sort(orderTasks) }
    }
    return { counts, columns, total }
  }, [edits, snapshot, filters, q])

  const loadedTasks = useMemo(() => (enabled ? ALL_STATUSES.flatMap(status => shown.columns[status].items) : []), [enabled, shown])

  const overlay = useCallback((tasks: readonly Task[]): readonly Task[] => {
    const changed = merged(edits)
    return changed.size === 0 ? tasks : tasks.map(task => changed.get(task.id)?.task ?? task)
  }, [edits])

  return useMemo(() => ({
    active: enabled,
    phase: snapshot.phase,
    stale: snapshot.stale,
    counts: shown.counts,
    unfilteredTotal: snapshot.unfilteredTotal,
    filteredTotal: shown.total,
    columns: shown.columns,
    loadedTasks,
    overlay,
    loadMore,
    retryColumn,
    retry,
    begin,
    hold,
  }), [
    enabled, snapshot.phase, snapshot.stale, snapshot.unfilteredTotal, shown, loadedTasks,
    overlay, loadMore, retryColumn, retry, begin, hold,
  ])
}
