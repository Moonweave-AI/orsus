import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, useMemo, useSyncExternalStore, type CSSProperties, type DragEvent, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react'
import {
  Avatar, Button, ConflictNotice, Sheet, EmptyState, Illustration,
  IconChevronLeftOutlineRegular, IconChevronRightOutlineRegular, IconEditOutlineRegular, IconRefreshOutlineRegular,
  IconPlusOutlineRegular, IconSparkleRegular, IconWarningTriangleOutlineRegular, IconFullscreenOutlineRegular, Tooltip,
} from '@moonweaveai/dsh-client-ui-primitives'
import { useFormatLocale, type FormatLocale } from '../client/format-locale.ts'
import { BudgetMeter } from '../client/BudgetMeter.tsx'
import { budgetBar, formatAmount } from '../home/format.ts'
import css from './Planner.module.css'
import { PageSkeleton } from '../client/PageSkeleton.tsx'
import {
  dayBlocks, isPlaced, failureMessage, firstFreeStart, formatClock, formatDayTitle, formatMonthTitle, formatWeekday,
  formatWeekTitle, markersByDay, milestoneKey, shiftAnchor, trayTasks, visibleRange, type FailureMessage, type PlannerMode,
  type PlannerTranslate,
} from './model.ts'
import { DuePill, MilestonePill, MonthGrid, MONTH_STEP } from './MonthGrid.tsx'
import type { PlannerPort } from './port.ts'
import type { HostObservable } from '@moonweaveai/dsh-client-ui-slots'
import { HOURS, weekDays, type WeekStart } from './schedule.ts'
import { blockEndDate, blockLocalFields, resolveBlockInterval, type BlockTimeFields } from './block-time.ts'
import type { PlannerBlock, PlannerBudget, PlannerLane, PlannerMilestone, PlannerTask, PlannerView } from './types.ts'
import { scheduleOutcome, type ScheduleCheck, type ScheduleOutcome } from './outcome.ts'
import type { RemoteResult } from '@moonweaveai/dsh-typert-protocol'

/** Port supplied by the registration owner. */
export interface PlannerInjected {
  /** The `planner` Remote namespace. */
  readonly port: PlannerPort
  /** Active UI locale for dates and times. */
  readonly formatLocale?: FormatLocale | undefined
  /** Live preference for the first weekday. */
  readonly weekStart?: HostObservable<WeekStart> | undefined
  /** Open a new task draft in the current workspace editor. */
  readonly newTask?: (() => Promise<boolean>) | undefined
  /** Preview a task page in the side peek. */
  readonly openTaskPeek?: ((pageId: string) => void) | undefined
  /** Preview a project milestone in the side peek. */
  readonly openMilestonePeek?: ((key: string) => void) | undefined
  /**
   * Draw the calendar inside another page: no page title, no page padding, and no page scroll of its own.
   * The host page supplies the heading and the height.
   */
  readonly embedded?: boolean | undefined
  /** Calendar mode shown first. Defaults to `week`, or `day` on a narrow window. */
  readonly initialMode?: PlannerMode | undefined
}

/** Props of the Planner page: the injected port and the translator. */
export interface PlannerProps extends PlannerInjected {
  /** Current verified Space access, when the page belongs to the Web profile. */
  readonly accessSignal?: AbortSignal
  /** Translate in the Planner namespace. */
  readonly t: PlannerTranslate
}

const defaultWeekStart: HostObservable<WeekStart> = {
  getSnapshot: () => 'monday',
  subscribe: () => () => {},
}

type Confirmation = 'block.saved' | 'block.accepted' | 'schedule.resolved'

/** `refused` wrote nothing; `unknown` may have written; `skipped` sent nothing because the page was busy or access ended. */
type WriteResult = 'saved' | 'refused' | 'unknown' | 'skipped'
/** A write answer, or the stored block that refused an update based on an older revision. */
type SaveResult = WriteResult | { readonly current: PlannerBlock }

/** Answers the Host gives before it writes anything. */
const REFUSED_CODES: readonly string[] = ['planner/invalid-request', 'planner/unauthenticated', 'planner/not-found']

type BoardItem = PlannerTask & { readonly block?: PlannerBlock }
/** A move shown on the grid while its write is pending. */
type PendingMove = { readonly id: string; readonly start: number; readonly end: number }
type Peeks = Pick<PlannerInjected, 'openTaskPeek' | 'openMilestonePeek'>
type BlockDraft = { readonly start: number; readonly end: number; readonly block?: PlannerBlock }
type BlockChange = {
  readonly id?: string
  readonly title: string
  readonly start: number
  readonly end: number
  readonly write: (start: number, end: number) => void
}
const QUARTER_MS = 15 * 60 * 1000
const HOUR_MS = QUARTER_MS * 4

function calendarItem(block: PlannerBlock): BoardItem {
  return { id: block.id, title: block.title, startText: block.start, endText: block.end,
    start: Date.parse(block.start), end: Date.parse(block.end), block }
}

/** Arm buttons by task id, so focus can return to the moved task after a placement. */
const ArmButtons = createContext<Map<string, HTMLButtonElement>>(new Map())

type Ready = {
  readonly status: 'ready'
  readonly view: PlannerView
  readonly refreshing: boolean
  readonly blocks: readonly PlannerBlock[]
  readonly failure?: FailureMessage
}

type Load =
  | { readonly status: 'loading' }
  | { readonly status: 'failed'; readonly message: FailureMessage; readonly refreshing: boolean }
  | Ready

/**
 * Show the member’s day or week and resident capacity. Moving or resizing a block writes its start and end
 * date properties. A refresh failure leaves the last successful view accessible.
 * @param props - the Remote port and the translator.
 * @returns the planner, a loading skeleton, or a retryable first-load error.
 */
export function Planner({
  port, t, accessSignal, newTask, formatLocale, weekStart: source = defaultWeekStart, openTaskPeek, openMilestonePeek,
  embedded = false, initialMode,
}: PlannerProps): ReactNode {
  const locale = useFormatLocale(formatLocale)
  const subscribeWeekStart = useCallback((listener: () => void) => source.subscribe(listener), [source])
  const weekStart = useSyncExternalStore(subscribeWeekStart, () => source.getSnapshot())
  const [load, setLoad] = useState<Load>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const [anchor, setAnchor] = useState(() => new Date())
  const [mode, setMode] = useState<PlannerMode>(() => initialMode ??
    (typeof window.matchMedia === 'function' && window.matchMedia('(max-width: 760px)').matches ? 'day' : 'week'))
  const [placing, setPlacing] = useState(false)
  const [notice, setNotice] = useState<FailureMessage | undefined>(undefined)
  const [confirmation, setConfirmation] = useState<Confirmation>()
  const [move, setMove] = useState<PendingMove>()
  const [outcome, setOutcome] = useState<ScheduleOutcome>()
  /** Set after an interrupted write: the next successful load keeps its notice and compares the stored times. */
  const interrupted = useRef<{ readonly check: ScheduleCheck | undefined } | undefined>(undefined)
  const [armedId, setArmedId] = useState<string | undefined>(undefined)
  const armButtons = useRef(new Map<string, HTMLButtonElement>())
  const refocus = useRef<string | undefined>(undefined)
  const dragging = useRef<string | undefined>(undefined)
  const placingRef = useRef(false)
  const tasksRef = useRef<readonly BoardItem[]>([])
  const [draft, setDraft] = useState<BlockDraft>()
  const [conflict, setConflict] = useState<BlockChange>()
  const placeAbort = useRef<AbortController | undefined>(undefined)
  const reload = useCallback(() => { setAttempt(value => value + 1) }, [])
  const tasks = load.status === 'ready' ? load.view.tasks : undefined
  const blocks = load.status === 'ready' ? load.blocks : undefined
  const items = useMemo(() => {
    const scheduled = (blocks ?? []).filter(block => block.kind !== 'proposal')
    const linked = new Set(scheduled.flatMap(block => block.taskId === undefined ? [] : [block.taskId]))
    const stored: BoardItem[] = [...(tasks ?? []).filter(task => !linked.has(task.id)), ...scheduled.map(calendarItem)]
    return move === undefined ? stored
      : stored.map(item => item.id === move.id ? { ...item, start: move.start, end: move.end } : item)
  }, [tasks, blocks, move])
  tasksRef.current = items

  useEffect(() => () => { placeAbort.current?.abort() }, [])

  useEffect(() => {
    const controller = new AbortController()
    const signal = accessSignal === undefined ? controller.signal : AbortSignal.any([accessSignal, controller.signal])
    if (signal.aborted) return
    setLoad((current) => {
      if (current.status === 'ready') return { ...current, refreshing: true }
      if (current.status === 'failed') return { status: 'failed', message: current.message, refreshing: true }
      return current
    })
    const fail = (message: FailureMessage): void => {
      if (interrupted.current?.check !== undefined) setOutcome('schedule.unconfirmed')
      setLoad(current => current.status === 'ready'
        ? { ...current, refreshing: false, failure: message }
        : { status: 'failed', message, refreshing: false })
    }
    void Promise.all([port.getView(signal), port.listBlocks?.(signal)]).then(([result, blocks]) => {
      if (signal.aborted) return
      if (blocks?.ok === false) { fail(failureMessage(blocks.error)); return }
      if (result.ok) {
        const after = interrupted.current
        interrupted.current = undefined
        if (after === undefined) setNotice(undefined)
        setOutcome(after?.check === undefined ? undefined : scheduleOutcome(after.check, result.value, blocks?.value ?? []))
        setMove(undefined)
        setLoad({ status: 'ready', view: result.value, blocks: blocks?.value ?? [], refreshing: false })
      } else fail(failureMessage(result.error))
    }, () => {
      if (signal.aborted) return
      fail({ key: 'error.generic' })
    })
    return () => { controller.abort() }
  }, [port, attempt, accessSignal])

  /** Show why a write did not complete, then reload before saying what is stored. */
  const interrupt = useCallback((notice: FailureMessage | undefined, check?: ScheduleCheck): void => {
    interrupted.current = { check }
    if (notice !== undefined) setNotice(notice)
    setOutcome(undefined)
    setMove(undefined)
    setAttempt(value => value + 1)
  }, [])

  const place = useCallback((task: PlannerTask, start: number, end: number, confirmed?: Confirmation): void => {
    if (placingRef.current || end <= start) return
    const controller = new AbortController()
    const signal = accessSignal === undefined ? controller.signal : AbortSignal.any([accessSignal, controller.signal])
    if (signal.aborted) return
    placeAbort.current = controller
    placingRef.current = true
    setPlacing(true)
    setConfirmation(undefined)
    setOutcome(undefined)
    setMove({ id: task.id, start, end })
    const check: ScheduleCheck = {
      target: 'task', id: task.id, before: { start: task.startText, end: task.endText }, wanted: { start, end },
    }
    void port.place({
      pageId: task.id,
      start: new Date(start).toISOString(),
      end: new Date(end).toISOString(),
      expectedStart: task.startText,
      expectedEnd: task.endText,
    }, signal).then((result) => {
      if (signal.aborted) return
      if (!result.ok) {
        const message = failureMessage(result.error)
        interrupt(message.key === 'error.generic' ? { key: 'error.interrupted' } : message, check)
        return
      }
      setNotice(undefined)
      setConfirmation(confirmed)
      setAttempt(value => value + 1)
    }, () => {
      if (signal.aborted) return
      interrupt({ key: 'error.interrupted' }, check)
    }).finally(() => {
      placingRef.current = false
      if (!signal.aborted) setPlacing(false)
    })
  }, [port, accessSignal, interrupt])

  const mutate = async (
    write: (signal: AbortSignal) => Promise<RemoteResult<unknown>>, report = true, confirmed?: Confirmation, check?: ScheduleCheck,
  ): Promise<SaveResult> => {
    if (placingRef.current) return 'skipped'
    const controller = new AbortController()
    const signal = accessSignal === undefined ? controller.signal : AbortSignal.any([accessSignal, controller.signal])
    if (signal.aborted) return 'skipped'
    placeAbort.current = controller
    placingRef.current = true
    setPlacing(true)
    setConfirmation(undefined)
    setOutcome(undefined)
    let written: WriteResult
    let current: PlannerBlock | undefined
    try {
      const result = await write(signal)
      if (!result.ok && result.error.code === 'planner/block-conflict') current = result.error.details.current
      written = result.ok ? 'saved'
        : current !== undefined || REFUSED_CODES.includes(result.error.code) ? 'refused' : 'unknown'
    } catch (_error: unknown) {
      // No answer arrived, so the write may or may not be stored; the reload below shows which.
      written = 'unknown'
    } finally {
      placingRef.current = false
      // oxlint-disable-next-line typescript/no-unnecessary-condition -- the signal can abort while the request is awaited.
      if (!signal.aborted) setPlacing(false)
    }
    // The signal can abort while the write is awaited.
    if (controller.signal.aborted || accessSignal?.aborted === true) return 'skipped'
    if (written === 'saved') {
      setNotice(undefined)
      setConfirmation(confirmed)
      reload()
    } else if (report) {
      interrupt({ key: current !== undefined ? 'error.blockChanged' : written === 'refused' ? 'error.block' : 'error.interrupted' }, check)
    } else if (written === 'unknown') {
      interrupt(undefined)
    } else if (current !== undefined) {
      // The open editor keeps its fields while the calendar behind it shows the stored block.
      reload()
    }
    return current === undefined ? written : { current }
  }

  /** Base the next update on the stored revision even before the reload answers. */
  const adopt = (result: Awaited<ReturnType<NonNullable<PlannerPort['updateBlock']>>>): typeof result => {
    if (result.ok) {
      const { id, revision } = result.value
      /* v8 ignore next -- Writes start only from a loaded calendar, and a loaded calendar never leaves that state. */
      setLoad(state => state.status !== 'ready' ? state
        : { ...state, blocks: state.blocks.map(block => block.id === id ? { ...block, revision } : block) })
    }
    return result
  }

  const overlapping = (id: string | undefined, start: number, end: number) =>
    tasksRef.current.filter((item): item is BoardItem & { start: number; end: number } =>
      item.id !== id && isPlaced(item) && item.start < end && item.end > start)

  const nextSlot = (id: string | undefined, start: number, end: number): number => {
    const duration = end - start
    let next = start
    for (let collisions = overlapping(id, next, next + duration); collisions.length > 0;
      collisions = overlapping(id, next, next + duration)) {
      next = Math.ceil(Math.max(...collisions.map(item => item.end)) / QUARTER_MS) * QUARTER_MS
    }
    return next
  }

  const changeBlock = (
    block: PlannerBlock, start: number, end: number, kind: PlannerBlock['kind'] = block.kind, confirmed?: Confirmation,
  ) => {
    const update = port.updateBlock
    if (kind === 'proposal' || update === undefined || (start === Date.parse(block.start) && end === Date.parse(block.end) && kind === block.kind)) return
    const write = (nextStart: number, nextEnd: number): void => {
      if (placingRef.current) return
      refocus.current = block.id
      setMove({ id: block.id, start: nextStart, end: nextEnd })
      const moved = nextStart !== Date.parse(block.start) || nextEnd !== Date.parse(block.end)
      void mutate(signal => update({
        id: block.id, expectedRevision: block.revision,
        start: new Date(nextStart).toISOString(), end: new Date(nextEnd).toISOString(), kind,
      }, signal).then(adopt), true, confirmed, moved ? {
        target: 'block', id: block.id, before: { start: block.start, end: block.end },
        wanted: { start: nextStart, end: nextEnd },
      } : undefined)
    }
    if (overlapping(block.id, start, end).length) setConflict({ id: block.id, title: block.title, start, end, write })
    else write(start, end)
  }

  const removeBlock = async (block: PlannerBlock, report = true): Promise<SaveResult> => {
    const remove = port.deleteBlock
    /* v8 ignore next -- Every removal control exists only when the port can delete. */
    return remove === undefined ? 'skipped' : await mutate(signal => remove({ id: block.id }, signal), report)
  }

  const saveBlock = async (
    title: string, kind: 'event' | 'focus', start: number, end: number, expectedRevision?: number,
  ): Promise<SaveResult> => {
    const block = draft?.block
    if (block !== undefined && port.updateBlock !== undefined) {
      const update = port.updateBlock
      return await mutate(signal => update({
        id: block.id, expectedRevision: expectedRevision ?? block.revision, title, kind: block.kind === 'task' ? 'task' : kind,
        start: new Date(start).toISOString(), end: new Date(end).toISOString(),
      }, signal).then(adopt), false, 'block.saved')
    }
    const create = port.createBlock
    /* v8 ignore next -- A draft without a block opens only when the port can create. */
    if (create === undefined) return 'skipped'
    return await mutate(signal => create({
      title, kind, start: new Date(start).toISOString(), end: new Date(end).toISOString(),
    }, signal), false, 'block.saved')
  }

  const placeItem = (task: BoardItem, start: number, end: number, confirmed?: Confirmation) => {
    if (task.block === undefined) place(task, start, end, confirmed)
    else changeBlock(task.block, start, end, task.block.kind, confirmed)
  }

  const moveTask = (task: BoardItem, day: Date, minute: number): void => {
    const start = new Date(day)
    start.setHours(0, minute, 0, 0)
    const duration = isPlaced(task) ? task.end - task.start : 60 * 60 * 1000
    placeItem(task, start.getTime(), start.getTime() + duration)
  }

  const resizeTask = (task: BoardItem, change: number): void => {
    if (!isPlaced(task) || change === 0) return
    placeItem(task, task.start, Math.max(task.start + 15 * 60 * 1000, task.end + change * 60 * 1000))
  }

  const offsetTask = (task: BoardItem, key: 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight'): void => {
    /* v8 ignore next -- Move keys are bound only to blocks drawn on the calendar. */
    if (!isPlaced(task)) return
    const start = new Date(task.start)
    if (mode === 'month') start.setDate(start.getDate() + MONTH_STEP[key])
    else if (key === 'ArrowLeft' || key === 'ArrowRight') start.setDate(start.getDate() + (key === 'ArrowLeft' ? -1 : 1))
    // Elapsed time, so a step keeps its size across a daylight-saving change.
    else start.setTime(start.getTime() + (key === 'ArrowUp' ? -QUARTER_MS : QUARTER_MS))
    refocus.current = task.id
    placeItem(task, start.getTime(), start.getTime() + task.end - task.start)
  }

  const placeArmed = (task: BoardItem, day: Date, hour: number): void => {
    setArmedId(undefined)
    refocus.current = task.id
    moveTask(task, day, hour * 60)
  }
  const beginDrag = (event: DragEvent<HTMLElement>, id: string): void => {
    dragging.current = id
    event.nativeEvent.dataTransfer?.setData('text/plain', id)
  }
  const endDrag = (): void => { dragging.current = undefined }
  const allowDrop = (event: DragEvent<HTMLElement>): void => {
    if (dragging.current === undefined || placingRef.current) return
    event.preventDefault()
  }
  const dropped = (event: DragEvent<HTMLElement>): BoardItem | undefined => {
    event.preventDefault()
    const id = dragging.current ?? event.nativeEvent.dataTransfer?.getData('text/plain') ?? ''
    dragging.current = undefined
    return id === '' || placingRef.current ? undefined : tasksRef.current.find(item => item.id === id)
  }
  const dropOn = (event: DragEvent<HTMLElement>, day: Date, minute: number): void => {
    const task = dropped(event)
    if (task !== undefined) moveTask(task, day, minute)
  }
  /** A month cell has no hours: a placed block keeps its time of day, and a new one takes the first free working hour. */
  const moveToDay = (task: BoardItem, day: Date): void => {
    if (isPlaced(task)) {
      const from = new Date(task.start)
      const start = new Date(day)
      start.setHours(from.getHours(), from.getMinutes(), 0, 0)
      if (start.getTime() !== task.start) placeItem(task, start.getTime(), start.getTime() + task.end - task.start)
    } else {
      const start = firstFreeStart(tasksRef.current, day, HOUR_MS)
      placeItem(task, start, start + HOUR_MS)
    }
  }
  const dropOnDay = (event: DragEvent<HTMLElement>, day: Date): void => {
    const task = dropped(event)
    if (task !== undefined) moveToDay(task, day)
  }

  useEffect(() => {
    const id = refocus.current
    if (id === undefined || placing || load.status !== 'ready' || load.refreshing) return
    // A pending move is still drawn until the stored view arrives or the refresh reports a failure.
    if (move !== undefined && load.failure === undefined) return
    // A task placed on the member's own calendar returns as a block that links it.
    const linked = tasksRef.current.filter(item => item.block?.taskId === id).map(item => item.id)
    ;[id, ...linked].map(key => armButtons.current.get(key)).find(button => button !== undefined)?.focus()
    refocus.current = undefined
  }, [load, placing, move])

  if (load.status === 'loading') {
    return (
      <div className={css.column} data-embedded={embedded || undefined}>
        {!embedded && <header className={css.heading}><p className={css.loadTitle}>{t('panel')}</p></header>}
        <div className={css.loading} role="status" aria-label={t('page.loading')}>
          <PageSkeleton variant="calendar" />
        </div>
      </div>
    )
  }
  if (load.status === 'failed') {
    return (
      <article className={css.column} data-embedded={embedded || undefined}>
        {!embedded && <header className={css.heading}><p className={css.loadTitle}>{t('panel')}</p></header>}
        <div className={css.loading}>
          <div className={css.failureBlock}>
            <Illustration variant="error" size={144} />
            <p className={css.failure} role="alert">{t(load.message.key, noticeParams(load.message))}</p>
            <Button variant="outline" size="sm" onClick={reload} disabled={load.refreshing}>{t('page.retry')}</Button>
          </div>
        </div>
      </article>
    )
  }
  return (
    <ArmButtons.Provider value={armButtons.current}>
      <Loaded
        load={load}
        items={items}
        onEditBlock={port.updateBlock === undefined ? undefined : (block) => { setDraft({
          block, start: Date.parse(block.start), end: Date.parse(block.end),
        }) }}
        onNewBlock={port.createBlock === undefined ? undefined : (start) => { setDraft({ start, end: start + HOUR_MS }) }}
        onRemoveBlock={port.deleteBlock === undefined ? undefined : (block) => { void removeBlock(block) }}
        onAcceptBlock={port.updateBlock === undefined ? undefined : (block) => { changeBlock(
          block, Date.parse(block.start), Date.parse(block.end), block.taskId === undefined ? 'focus' : 'task', 'block.accepted',
        ) }}
        onFixOverlap={(task) => {
          const start = nextSlot(task.id, task.start, task.end)
          placeItem(task, start, start + task.end - task.start, 'schedule.resolved')
        }}
        newTask={newTask}
        selectDay={setAnchor}
        peeks={{ openTaskPeek, openMilestonePeek }}
        outcome={outcome}
        dropOnDay={dropOnDay}
        placeArmedDay={(task, day) => {
          setArmedId(undefined)
          refocus.current = task.id
          moveToDay(task, day)
        }}
        t={t}
        embedded={embedded}
        anchor={anchor}
        mode={mode}
        weekStart={weekStart}
        locale={locale}
        placing={placing}
        reload={reload}
        onMode={setMode}
        onShift={(direction) => { setAnchor(current => shiftAnchor(current, mode, direction)) }}
        beginDrag={beginDrag}
        endDrag={endDrag}
        allowDrop={allowDrop}
        dropOn={dropOn}
        notice={notice}
        confirmation={confirmation}
        armedId={placing ? undefined : armedId}
        onArm={setArmedId}
        placeArmed={placeArmed}
        resizeTask={resizeTask}
        offsetTask={offsetTask}
      />
      {draft !== undefined && <BlockEditor draft={draft} t={t} pending={placing} onClose={() => { setDraft(undefined) }} onSave={saveBlock}
        nextSlot={(start, end) => nextSlot(draft.block?.id, start, end)}
        onDelete={draft.block !== undefined && port.deleteBlock !== undefined ? block => removeBlock(block, false) : undefined}
        onOpenTask={openTaskPeek === undefined ? undefined : (taskId) => {
          setDraft(undefined)
          // The editor closes first, so the side peek is the only surface over the page.
          queueMicrotask(() => { openTaskPeek(taskId) })
        }} />}
      {conflict !== undefined && <Sheet open title={t('block.conflict')} closeLabel={t('block.cancel')} onClose={() => { setConflict(undefined) }}>
        <ConflictNotice title={conflict.title} body={t('block.conflictBody')} reloadLabel={t('block.nextFree')}
          keepLabel={t('block.keep')} onReload={() => {
            const start = nextSlot(conflict.id, conflict.start, conflict.end)
            setConflict(undefined)
            conflict.write(start, start + conflict.end - conflict.start)
          }} onKeepMine={() => {
            setConflict(undefined)
            conflict.write(conflict.start, conflict.end)
          }} />
      </Sheet>}
    </ArmButtons.Provider>
  )
}

function noticeParams(failure: FailureMessage): { readonly message: string } | undefined {
  if (failure.message === undefined) return undefined
  return { message: failure.message }
}

function Loaded({
  load, items, t, locale, anchor, mode, weekStart, placing, reload, newTask, selectDay, resizeTask, offsetTask, onMode, onShift,
  onNewBlock, onEditBlock, onRemoveBlock, onAcceptBlock, onFixOverlap,
  beginDrag, endDrag, allowDrop, dropOn, notice, confirmation, armedId, onArm, placeArmed,
  peeks, outcome, dropOnDay, placeArmedDay, embedded,
}: {
  readonly embedded: boolean
  readonly peeks: Peeks
  readonly outcome: ScheduleOutcome | undefined
  readonly dropOnDay: (event: DragEvent<HTMLElement>, day: Date) => void
  readonly placeArmedDay: (task: BoardItem, day: Date) => void
  readonly items: readonly BoardItem[]
  readonly onNewBlock: ((start: number) => void) | undefined
  readonly onEditBlock: ((block: PlannerBlock) => void) | undefined
  readonly onRemoveBlock: ((block: PlannerBlock) => void) | undefined
  readonly onAcceptBlock: ((block: PlannerBlock) => void) | undefined
  readonly onFixOverlap: (task: BoardItem & { start: number; end: number }) => void
  readonly selectDay: (day: Date) => void
  readonly newTask?: (() => Promise<boolean>) | undefined
  readonly resizeTask: (task: BoardItem, change: number) => void
  readonly offsetTask: (task: BoardItem, key: 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight') => void
  readonly load: Ready
  readonly t: PlannerTranslate
  readonly anchor: Date
  readonly mode: PlannerMode
  readonly weekStart: WeekStart
  readonly locale: string | undefined
  readonly placing: boolean
  readonly reload: () => void
  readonly onMode: (mode: PlannerMode) => void
  readonly onShift: (direction: -1 | 1) => void
  readonly beginDrag: (event: DragEvent<HTMLElement>, id: string) => void
  readonly endDrag: () => void
  readonly allowDrop: (event: DragEvent<HTMLElement>) => void
  readonly dropOn: (event: DragEvent<HTMLElement>, day: Date, minute: number) => void
  readonly notice: FailureMessage | undefined
  readonly confirmation: Confirmation | undefined
  readonly armedId: string | undefined
  readonly onArm: (id: string | undefined) => void
  readonly placeArmed: (task: BoardItem, day: Date, hour: number) => void
}): ReactNode {
  const { view } = load
  const range = useMemo(() => visibleRange(anchor, mode, weekStart), [anchor, mode, weekStart])
  const { loose, due: dueLoose } = useMemo(
    () => trayTasks(items, view.dueTasks, mode === 'month' ? undefined : range), [items, view.dueTasks, mode, range])
  const title = mode === 'month' ? formatMonthTitle(anchor, locale)
    : mode === 'week' ? formatWeekTitle(anchor, weekStart, locale) : formatDayTitle(range.start, locale)
  const markers = useMemo(() => markersByDay(view.dueTasks, view.milestones), [view.dueTasks, view.milestones])
  const { openTaskPeek, openMilestonePeek } = peeks
  const openDue = openTaskPeek === undefined ? undefined : (task: { readonly id: string }) => { openTaskPeek(task.id) }
  const openMilestone = openMilestonePeek === undefined ? undefined
    : (milestone: PlannerMilestone) => { openMilestonePeek(milestoneKey(milestone)) }
  /** A block opens its editor; a task placed through its date properties opens the task preview. */
  const openItem = (item: BoardItem): (() => void) | undefined => {
    const block = item.block
    if (block !== undefined) return onEditBlock === undefined ? undefined : () => { onEditBlock(block) }
    return openTaskPeek === undefined ? undefined : () => { openTaskPeek(item.id) }
  }
  const failure = notice ?? load.failure
  const armed = items.find(task => task.id === armedId)
  const armButtons = useContext(ArmButtons)
  const placementStart = useRef<HTMLButtonElement | null>(null)
  const keyboardPlacement = useRef(false)
  const arm = (id: string | undefined, keyboard: boolean): void => {
    keyboardPlacement.current = id !== undefined && keyboard
    onArm(id)
  }
  /** One tray row: select it to place it, drag it onto the grid, or open its preview. */
  const trayRow = (task: PlannerTask): ReactNode => (
    <li key={task.id} className={css.row} draggable onDragStart={(event) => { beginDrag(event, task.id) }} onDragEnd={endDrag}>
      <ArmButton task={task} armed={armed} t={t} onArm={arm} showSchedule />
      {openDue !== undefined && <Tooltip label={t('task.open')} portal>
        <button type="button" className={css.openTask} aria-label={t('task.openNamed', { title: task.title })}
          onClick={() => { openDue(task) }}><IconFullscreenOutlineRegular size={14} /></button>
      </Tooltip>}
    </li>
  )
  useEffect(() => {
    if (armedId === undefined || !keyboardPlacement.current) return
    keyboardPlacement.current = false
    placementStart.current?.focus()
  }, [armedId])
  const [proposalId, setProposalId] = useState<string>()
  const [allHours, setAllHours] = useState(false)
  const [creating, setCreating] = useState(false)
  const [createFailed, setCreateFailed] = useState(false)
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const timer = setInterval(() => { setNow(new Date()) }, 60_000)
    return () => { clearInterval(timer) }
  }, [])
  const proposals = useMemo(() => load.blocks.filter(block => block.kind === 'proposal'), [load.blocks])
  const proposalTaskTitles = useMemo(() => new Map(view.tasks.map(task => [task.id, task.title])), [view.tasks])
  const proposalItems = useMemo(() => proposals.map(calendarItem), [proposals])
  const proposalDetail = proposals.find(block => block.id === proposalId)
  const columns = useMemo(() => {
    const days = mode === 'week' ? weekDays(anchor, weekStart) : [range.start]
    return days.map(day => ({ day, blocks: dayBlocks(items, day), suggestions: dayBlocks(proposalItems, day) }))
  }, [mode, anchor, weekStart, range.start, items, proposalItems])
  const hours = HOURS.filter(hour => allHours || (hour >= 7 && hour < 21)
    || columns.some(({ blocks, suggestions }) => [...blocks, ...suggestions].some(block =>
      hour * 60 < block.endMinute && (hour + 1) * 60 > block.startMinute)))
  const firstHour = Math.min(...hours)
  const lastHour = Math.max(...hours)
  const visibleHours = HOURS.slice(firstHour, lastHour + 1)
  const placementDay = columns.find(({ day }) => day.toDateString() === anchor.toDateString())?.day ?? columns[0]?.day
  const clock = (hour: number) => String(hour).padStart(2, '0') + ':00'
  const nowMinute = now.getHours() * 60 + now.getMinutes()
  const newBlock = (day: Date, hour: number, minute = 0) => {
    const start = new Date(day)
    start.setHours(hour, minute, 0, 0)
    onNewBlock?.(start.getTime())
  }
  const create = async () => {
    /* v8 ignore next -- The command is rendered only with a handler and is disabled while it runs. */
    if (!newTask || creating) return
    setCreating(true)
    setCreateFailed(false)
    try { setCreateFailed(!await newTask()) }
    catch { setCreateFailed(true) }
    finally { setCreating(false) }
  }
  const visibleItems = [...new Set(columns.flatMap(column => column.blocks.map(block => block.task)))]
    .sort((left, right) => left.start - right.start)
  const overlapIndex = visibleItems.findIndex((task, index) => visibleItems.slice(0, index).some(previous =>
    previous.end > task.start))
  const overlap = overlapIndex < 0 ? undefined : visibleItems[overlapIndex]
  const earlier = overlap === undefined ? undefined : visibleItems.slice(0, overlapIndex).find(task => task.end > overlap.start)
  const canMoveOverlap = overlap?.block === undefined || onEditBlock !== undefined
  const hasMarkers = columns.some(({ day }) => { const found = markers(day); return found.due.length + found.milestones.length > 0 })
  return (
    <article className={css.column} data-embedded={embedded || undefined} aria-labelledby="planner-heading" onKeyDown={(event) => {
      if (event.key === 'Escape' && armed) {
        event.preventDefault()
        onArm(undefined)
        armButtons.get(armed.id)?.focus()
      }
    }}>
      <header className={css.heading}>
        <div>
          {embedded ? <h2 id="planner-heading" className={css.srOnly}>{t('panel')}</h2> : <h1 id="planner-heading">{t('panel')}</h1>}
          <h2 id="planner-range" className={embedded ? css.rangeTitle : undefined}>{title}</h2>
        </div>
        <div className={css.controls} role="group" aria-label={t('mode.group')}>
          <div className={css.segment}>{(['month', 'week', 'day'] as const).map(value =>
            <button key={value} type="button" aria-pressed={mode === value} onClick={() => { onMode(value) }}>{t(`mode.${value}`)}</button>)}</div>
          <Tooltip label={t('page.previous')}><Button variant="ghost" size="sm" className={css.iconButton} aria-label={t('page.previous')} onClick={() => { onShift(-1) }}><IconChevronLeftOutlineRegular size={16} /></Button></Tooltip>
          <Button variant="ghost" size="sm" onClick={() => { selectDay(new Date()) }}>{t('page.today')}</Button>
          <Tooltip label={t('page.next')}><Button variant="ghost" size="sm" className={css.iconButton} aria-label={t('page.next')} onClick={() => { onShift(1) }}><IconChevronRightOutlineRegular size={16} /></Button></Tooltip>
          {onNewBlock && <Button size="md" variant="accent" disabled={placing} onClick={() => {
            const today = columns.find(({ day }) => day.toDateString() === now.toDateString())?.day
            /* v8 ignore next -- Every calendar mode has at least one day column. */
            newBlock(today ?? columns[0]?.day ?? anchor, 9)
          }}>
            <IconPlusOutlineRegular size={14} />{t('block.new')}
          </Button>}
        </div>
      </header>
      {createFailed && <p className={css.failure} role="alert">{t('error.create')}</p>}
      {confirmation !== undefined && <p className={css.confirmation} role="status">{t(confirmation)}</p>}
      {failure && <div className={css.notice}>
        <p className={css.failure} role="alert">{t(failure.key, noticeParams(failure))}</p>
        {outcome !== undefined && <p className={css.failure} role="status">{t(outcome)}</p>}
        <Button variant="outline" size="sm" onClick={reload} disabled={load.refreshing || placing}>{t('page.retry')}</Button>
      </div>}
      {mode !== 'month' && overlap !== undefined && earlier !== undefined && <div className={css.overlap} role="alert">
        <IconWarningTriangleOutlineRegular size={16} />
        <div>
          <strong>{t('schedule.overlap')}</strong>
          <p>{t('schedule.overlapDetail', { first: earlier.title, second: overlap.title, date: formatDayTitle(new Date(overlap.start), locale) })}</p>
        </div>
        {canMoveOverlap && <Button size="sm" disabled={placing || load.refreshing} onClick={() => { onFixOverlap(overlap) }}>
          {t('schedule.resolve', { title: overlap.title })}
        </Button>}
      </div>}
      <div className={css.calendarLayout}>
        <section className={css.calendar} aria-labelledby="planner-range">
          {mode === 'month' ? <MonthGrid anchor={anchor} weekStart={weekStart} now={now} locale={locale} t={t}
            items={items} markers={markers}
            armed={armed && { title: armed.title, place: (day) => { placeArmedDay(armed, day) } }}
            placementStart={(node) => { placementStart.current = node }}
            onSelectDay={(day) => { selectDay(day); onMode('day') }}
            onNewBlock={onNewBlock === undefined || placing ? undefined : (day) => { newBlock(day, 9) }}
            openItem={openItem} onOpenTask={openDue} onOpenMilestone={openMilestone}
            onMoveKey={(item, key) => { if (!placing) offsetTask(item, key) }}
            buttonRef={(id, node) => { if (node === null) armButtons.delete(id); else armButtons.set(id, node) }}
            beginDrag={beginDrag} endDrag={endDrag} allowDrop={allowDrop} dropOnDay={dropOnDay}
          /> : <div className={css.schedule} data-mode={mode} role="group" aria-label={t('schedule.grid')}>
            <div className={css.grid} style={{ '--days': columns.length } as CSSProperties}>
              <div className={css.corner} />
              {columns.map(({ day }) =>
                <div className={css.dayHead} key={day.getTime()}>
                  <button type="button" aria-label={formatDayTitle(day, locale)} aria-current={day.toDateString() === now.toDateString() ? 'date' : undefined}
                    onClick={() => { selectDay(day); onMode('day') }}>
                    {day.toLocaleDateString(locale, { weekday: 'short' })}<b>{day.getDate()}</b>
                  </button>
                </div>)}
              {hasMarkers && <>
                <div className={css.allDayLabel} />
                {columns.map(({ day }) => {
                  const found = markers(day)
                  return <div className={css.allDay} key={day.getTime()} role="group"
                    aria-label={`${formatWeekday(day, locale)} ${t('schedule.allDay')}`}>
                    {found.milestones.map(milestone =>
                      <MilestonePill key={milestoneKey(milestone)} milestone={milestone} t={t} onOpen={openMilestone} />)}
                    {found.due.map(task => <DuePill key={task.id} task={task} t={t} onOpen={openDue} />)}
                  </div>
                })}
              </>}
              <div className={css.axis} aria-hidden="true">{visibleHours.map(hour =>
                <div key={hour}>{hour > firstHour && <span>{clock(hour)}</span>}</div>)}</div>
              {columns.map(({ day, blocks, suggestions }) =>
                <div
                  className={css.dayColumn}
                  data-today={day.toDateString() === now.toDateString() || undefined}
                  key={day.getTime()}
                  aria-label={formatWeekday(day, locale)}
                >
                  {visibleHours.map((hour) => {
                    const target = formatWeekday(day, locale) + ' ' + clock(hour)
                    return <div key={hour} className={css.hour} data-hour={hour} aria-label={target}
                      onClick={(event) => {
                        if (event.target !== event.currentTarget || armed !== undefined) return
                        newBlock(day, hour, slotOffset(event.currentTarget, event.clientY))
                      }}
                      onDragOver={allowDrop} onDrop={(event) => {
                        dropOn(event, day, hour * 60 + slotOffset(event.currentTarget, event.clientY))
                      }}>
                      {armed && <button type="button" className={css.placeHere}
                        ref={day === placementDay && hour === firstHour ? placementStart : undefined}
                        aria-label={t('place.here', { title: armed.title, time: target })} onClick={() => { placeArmed(armed, day, hour) }}>{t('place.slot')}</button>}
                    </div>
                  })}
                  {blocks.map(({ task, startMinute, endMinute, lane, laneCount }) =>
                    <div className={css.chip} data-kind={task.block?.kind ?? 'task'} data-compact={endMinute - startMinute < 30 || undefined}
                      key={task.id} draggable onDragStart={(event) => { beginDrag(event, task.id) }} onDragEnd={endDrag}
                      onDragOver={allowDrop} onDrop={(event) => {
                        const bounds = event.currentTarget.getBoundingClientRect()
                        const fraction = Math.max(0, Math.min(0.999, (event.clientY - bounds.top) / (bounds.height || 1)))
                        dropOn(event, day, Math.min(1439, quarterHour(startMinute + fraction * (endMinute - startMinute))))
                      }}
                      data-conflict={laneCount > 1 ? 'true' : undefined}
                      style={{ top: 'calc(var(--hour) * ' + String(startMinute / 60 - firstHour) + ' + 1px)',
                        height: 'calc(var(--hour) * ' + String((endMinute - startMinute) / 60) + ' - 2px + var(--drag-height, 0px))',
                        left: 'calc(' + String(lane / laneCount * 100) + '% + 2px)', width: 'calc(' + String(100 / laneCount) + '% - 4px)' }}>
                      <ArmButton task={task} armed={armed} t={t} onArm={arm} onKeyDown={(event) => {
                        if (placing || event.altKey || event.metaKey || event.ctrlKey || event.defaultPrevented) return
                        const key = event.key
                        if ((key === 'Delete' || key === 'Backspace') && task.block !== undefined) {
                          event.preventDefault()
                          onRemoveBlock?.(task.block)
                          return
                        }
                        if (key !== 'ArrowUp' && key !== 'ArrowDown' && key !== 'ArrowLeft' && key !== 'ArrowRight') return
                        event.preventDefault()
                        if (event.shiftKey) {
                          if (key === 'ArrowUp' || key === 'ArrowDown') resizeTask(task, key === 'ArrowUp' ? -15 : 15)
                        } else offsetTask(task, key)
                      }} />
                      {task.end <= new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1).getTime() &&
                        <ResizeGrip label={t('task.resize', { title: task.title })} disabled={placing}
                          onResize={(change) => { resizeTask(task, change) }} />}
                      {task.block !== undefined && onEditBlock !== undefined && <Tooltip label={t('block.edit')} portal>
                        <button className={css.editBlock} type="button" aria-label={t('block.editNamed', { title: task.title })}
                          onClick={onEditBlock.bind(undefined, task.block)}><IconEditOutlineRegular size={14} /></button>
                      </Tooltip>}
                      {task.block === undefined && openDue !== undefined && <Tooltip label={t('task.open')} portal>
                        <button className={css.editBlock} type="button" aria-label={t('task.openNamed', { title: task.title })}
                          onClick={() => { openDue(task) }}><IconFullscreenOutlineRegular size={14} /></button>
                      </Tooltip>}
                      <span className={css.blockRange}>{t('task.time', { start: formatClock(task.start, locale), end: formatClock(task.end, locale) })}</span>
                    </div>)}
                  {suggestions.map(({ task, startMinute, endMinute, lane, laneCount }) =>
                    <button type="button" className={css.chip} key={task.id} data-kind="proposal"
                      onClick={() => { setProposalId(task.id) }}
                      style={{ top: `calc(var(--hour) * ${startMinute / 60 - firstHour} + 1px)`,
                        height: `calc(var(--hour) * ${(endMinute - startMinute) / 60} - 2px)`,
                        left: `calc(${lane / laneCount * 100}% + 2px)`, width: `calc(${100 / laneCount}% - 4px)` }}>
                      <strong className={css.proposalTitle}><IconSparkleRegular size={11} />{task.title}</strong>
                      <span>{t('task.time', { start: formatClock(task.start, locale), end: formatClock(task.end, locale) })}</span>
                    </button>)}
                  {day.toDateString() === now.toDateString() && nowMinute >= firstHour * 60 && nowMinute < (lastHour + 1) * 60 &&
                    <div className={css.now} aria-label={t('page.now')} style={{ top: 'calc(var(--hour) * ' + String(nowMinute / 60 - firstHour) + ')' }}><span>{formatClock(now.getTime(), locale)}</span></div>}
                </div>)}
            </div>
          </div>}
          <footer className={css.footer}>
            <span role={armed ? 'status' : undefined}>{armed ? t('place.armed', { title: armed.title }) : !view.propertiesConfigured && view.personalTaskBlocks !== true ? t('properties.missing') :
              mode === 'month' ? t('schedule.monthShortcuts') :
                columns.every(col => !col.blocks.length) ? t('schedule.empty') : t('schedule.shortcuts')}</span>
            <div className={css.legend}>
              {mode !== 'month' && <label className={css.toggle}><input type="checkbox" checked={allHours} onChange={(event) => { setAllHours(event.target.checked) }} />{t('mode.fullDay')}</label>}
              <Tooltip label={t('page.refresh')}><Button variant="ghost" size="sm" className={css.iconButton} aria-label={t('page.refresh')} onClick={reload} disabled={load.refreshing || placing}><IconRefreshOutlineRegular size={16} /></Button></Tooltip>
            </div>
          </footer>
          <details className={css.lanes}><summary>{t('lanes.title')}</summary>
            {view.lanes.length ? <ul className={css.list}>{view.lanes.map(lane => <Lane key={lane.id} lane={lane} t={t} locale={locale} />)}</ul> : <p>{t('lanes.empty')}</p>}
          </details>
        </section>
        <aside className={css.tray} aria-labelledby="planner-unscheduled">
          {proposals.length > 0 && <section className={css.sideSection} aria-labelledby="planner-proposals">
            <h2 id="planner-proposals"><IconSparkleRegular size={16} />{t('block.proposals')}<span className={css.count}>{proposals.length}</span></h2>
            <ul className={css.list}>{proposals.map((block) => {
              const taskTitle = block.taskId === undefined ? undefined : proposalTaskTitles.get(block.taskId)
              return <li className={css.proposal} key={block.id}>
                <span className={css.proposer}>
                  {block.proposedByName && <Avatar kind="agent" name={block.proposedByName} size={20} />}
                  {block.proposedByName ? t('block.suggestedBy', { name: block.proposedByName }) : t('block.suggested')}
                </span>
                <strong>{block.title}</strong>
                <span>
                  {formatDayTitle(new Date(block.start), locale)} · {formatClock(Date.parse(block.start), locale)}
                  {'–'}{formatClock(Date.parse(block.end), locale)}
                </span>
                {taskTitle !== undefined && taskTitle !== block.title && <span>{t('block.linkedTask', { title: taskTitle })}</span>}
                <div>{onAcceptBlock && <Button size="sm" disabled={placing} onClick={() => { onAcceptBlock(block) }}>{t('block.accept')}</Button>}
                  {onRemoveBlock && <Button size="sm" variant="ghost" disabled={placing} onClick={() => { onRemoveBlock(block) }}>{t('block.ignore')}</Button>}</div>
              </li>
            })}</ul>
          </section>}
          {mode !== 'month' && <section className={css.sideSection} aria-labelledby="planner-due">
            <h2 id="planner-due">{t(mode === 'day' ? 'tray.dueDay' : 'tray.dueWeek')}<span className={css.count}>{dueLoose.length}</span></h2>
            {dueLoose.length === 0 ? <p className={css.hint}>{t('tray.dueEmpty')}</p>
              : <ul className={css.list}>{dueLoose.map(trayRow)}</ul>}
          </section>}
          <section className={css.sideSection}>
            <h2 id="planner-unscheduled">{t('unscheduled.title')}<span className={css.count}>{loose.length}</span></h2>
            <p className={css.hint}>{t('tray.hint')}</p>
            {loose.length === 0 ? <EmptyState compact illustration="tasks" title={t('unscheduled.empty')} /> :
              <ul className={css.list}>{loose.map(trayRow)}</ul>}
            {newTask && <Button className={css.newTask} size="sm" variant="ghost" disabled={creating} onClick={() => { void create() }}>
              <IconPlusOutlineRegular size={14} />{t('page.new')}
            </Button>}
          </section>
        </aside>
      </div>
      {proposalDetail !== undefined && <Sheet open title={proposalDetail.title} closeLabel={t('block.cancel')} onClose={() => { setProposalId(undefined) }}>
        <p>
          {formatDayTitle(new Date(proposalDetail.start), locale)} · {formatClock(Date.parse(proposalDetail.start), locale)}
          {'–'}{formatClock(Date.parse(proposalDetail.end), locale)}
        </p>
        <div className={css.proposalActions}>
          {onAcceptBlock && <Button variant="accent" disabled={placing} onClick={() => { setProposalId(undefined); onAcceptBlock(proposalDetail) }}>{t('block.accept')}</Button>}
          {onRemoveBlock && <Button variant="ghost" disabled={placing} onClick={() => { setProposalId(undefined); onRemoveBlock(proposalDetail) }}>{t('block.ignore')}</Button>}
        </div>
      </Sheet>}
    </article>
  )
}

function BlockEditor({ draft, t, pending, onClose, onSave, nextSlot, onDelete, onOpenTask }: {
  readonly onOpenTask: ((taskId: string) => void) | undefined
  readonly draft: BlockDraft
  readonly t: PlannerTranslate
  readonly pending: boolean
  readonly onClose: () => void
  readonly nextSlot: (start: number, end: number) => number
  readonly onDelete: ((block: PlannerBlock) => Promise<SaveResult>) | undefined
  readonly onSave: (
    title: string, kind: 'event' | 'focus', start: number, end: number, expectedRevision?: number,
  ) => Promise<SaveResult>
}): ReactNode {
  const formId = useId()
  const edited = draft.block
  const linkedTask = edited?.taskId
  const [title, setTitle] = useState(draft.block?.title ?? '')
  const [kind, setKind] = useState<'event' | 'focus'>(draft.block?.kind === 'event' ? 'event' : 'focus')
  const [fields, setFields] = useState<BlockTimeFields>(() => {
    const start = blockLocalFields(draft.start)
    const end = blockLocalFields(draft.end)
    return { date: start.date, start: start.time, end: end.time, endDate: start.date === end.date ? undefined : end.date }
  })
  const [failed, setFailed] = useState<'error.block' | 'error.blockUnknown'>()
  const [conflicted, setConflicted] = useState(false)
  /** The stored block that refused this draft; the typed fields stay until the person chooses. */
  const [stale, setStale] = useState<PlannerBlock>()
  /** The revision the draft is based on after the person has seen a newer one. */
  const [base, setBase] = useState<number>()
  const interval = resolveBlockInterval(fields, draft)
  const valid = title.trim() !== '' && interval !== undefined
  const dateInvalid = interval === undefined && fields.date !== '' && fields.start !== '' && fields.end !== '' && fields.endDate !== ''
  const changeTimes = (patch: Partial<BlockTimeFields>) => {
    setFields(current => ({ ...current, ...patch }))
    setConflicted(false)
  }
  const save = (starts: number, ends: number, expectedRevision = base): void => {
    setConflicted(false)
    setFailed(undefined)
    setStale(undefined)
    void onSave(title.trim(), kind, starts, ends, expectedRevision).then(finish)
  }
  const finish = (written: SaveResult): void => {
    if (typeof written === 'object') setStale(written.current)
    else if (written === 'saved') onClose()
    else setFailed(written === 'unknown' ? 'error.blockUnknown' : 'error.block')
  }
  const useLatest = (latest: PlannerBlock): void => {
    const start = blockLocalFields(Date.parse(latest.start))
    const end = blockLocalFields(Date.parse(latest.end))
    setTitle(latest.title)
    setKind(latest.kind === 'event' ? 'event' : 'focus')
    setFields({ date: start.date, start: start.time, end: end.time, endDate: start.date === end.date ? undefined : end.date })
    setBase(latest.revision)
    setStale(undefined)
  }
  const close = () => { if (!pending) onClose() }
  return <Sheet open title={t(draft.block ? 'block.edit' : 'block.new')} closeLabel={t('block.cancel')} onClose={close}
    footer={<div className={css.editorActions}>
      {edited !== undefined && onDelete !== undefined && <Button type="button" className={css.deleteBlock}
        disabled={pending} onClick={() => { void onDelete(edited).then(finish) }}>{t('block.delete')}</Button>}
      {linkedTask !== undefined && onOpenTask !== undefined && <Button type="button" variant="ghost" disabled={pending}
        onClick={() => { onOpenTask(linkedTask) }}>{t('task.open')}</Button>}
      <Button type="button" className={css.cancelBlock} variant="ghost" disabled={pending} onClick={close}>{t('block.cancelAction')}</Button>
      {!conflicted && stale === undefined && <Button form={formId} type="submit" variant="accent" disabled={!valid || pending}>
        {t(pending ? 'block.saving' : draft.block === undefined ? 'block.create' : 'block.save')}
      </Button>}
    </div>}>
    <form id={formId} className={css.blockForm} onSubmit={(event) => {
      event.preventDefault()
      if (!valid || pending) return
      const { start: starts, end: ends } = interval
      if ((starts !== draft.start || ends !== draft.end || draft.block === undefined) && nextSlot(starts, ends) !== starts) {
        setConflicted(true)
      } else save(starts, ends)
    }}>
      <label>{t('block.title')}<input value={title} disabled={pending} onChange={(event) => { setTitle(event.target.value) }} required data-modal-autofocus /></label>
      {draft.block?.kind !== 'task' && <label>{t('block.kind')}<select value={kind} disabled={pending} onChange={(event) => { setKind(event.target.value === 'event' ? 'event' : 'focus') }}>
        <option value="focus">{t('block.focus')}</option><option value="event">{t('block.event')}</option>
      </select></label>}
      <label>{t('block.date')}
        <input type="date" value={fields.date} disabled={pending} onChange={(event) => {
          changeTimes({ date: event.target.value })
        }} required />
      </label>
      <div className={css.blockTimes}>
        <label>{t('block.start')}
          <input type="time" value={fields.start} disabled={pending} onChange={(event) => {
            changeTimes({ start: event.target.value })
          }} required />
        </label>
        <label>{t('block.end')}
          <input type="time" value={fields.end} disabled={pending} onChange={(event) => {
            changeTimes({ end: event.target.value })
          }} required />
        </label>
      </div>
      {fields.endDate === undefined && fields.date !== '' && fields.start !== '' && fields.end !== '' && fields.end < fields.start
        && <p className={css.blockTimeHint}>{t('block.nextDay')}</p>}
      <label className={css.blockEndDateToggle}>
        <input type="checkbox" checked={fields.endDate !== undefined} disabled={pending}
          onChange={(event) => { changeTimes({ endDate: event.target.checked ? blockEndDate(fields) : undefined }) }} />
        {t('block.explicitEndDate')}
      </label>
      {fields.endDate !== undefined && <label>{t('block.endDate')}
        <input type="date" value={fields.endDate} min={fields.date} disabled={pending}
          onChange={(event) => { changeTimes({ endDate: event.target.value }) }} required />
      </label>}
      {dateInvalid && <p className={css.failure} role="alert">{t('block.invalidTime')}</p>}
      {failed !== undefined && <p className={css.failure} role="alert">{t(failed)}</p>}
      {stale === undefined ? null : <ConflictNotice title={t('block.stale')}
        body={t('block.staleBody', { title: stale.title, start: blockStamp(stale.start), end: blockStamp(stale.end) })}
        reloadLabel={t('block.useLatest')} keepLabel={t('block.saveMine')} onReload={() => { if (!pending) useLatest(stale) }}
        onKeepMine={() => {
          if (!valid || pending) return
          setBase(stale.revision)
          save(interval.start, interval.end, stale.revision)
        }} />}
      {conflicted ? <ConflictNotice title={t('block.conflict')} body={t('block.conflictBody')}
        reloadLabel={t('block.nextFree')} keepLabel={t('block.keep')} onReload={() => {
          if (!valid || pending) return
          const starts = nextSlot(interval.start, interval.end)
          save(starts, starts + interval.end - interval.start)
        }} onKeepMine={() => { if (valid && !pending) save(interval.start, interval.end) }} /> : null}
    </form>
  </Sheet>
}

function blockStamp(instant: string): string {
  const { date, time } = blockLocalFields(Date.parse(instant))
  return `${date} ${time}`
}

function slotOffset(cell: HTMLElement, clientY: number): number {
  const { top, height } = cell.getBoundingClientRect()
  const offset = quarterHour((clientY - top) / height * 60)
  return Math.min(45, Math.max(0, offset))
}

function quarterHour(minutes: number): number {
  return Number.isFinite(minutes) ? Math.round(minutes / 15) * 15 : 0
}

function ResizeGrip({ label, disabled, onResize }: {
  readonly label: string
  readonly disabled: boolean
  readonly onResize: (minutes: number) => void
}): ReactNode {
  const start = useRef<{ y: number; hourHeight: number; block: HTMLElement }>()
  function finish(event: PointerEvent<HTMLButtonElement>, apply: boolean): void {
    const drag = start.current
    start.current = undefined
    if (drag === undefined) return
    drag.block.style.removeProperty('--drag-height')
    if (apply) onResize(quarterHour((event.clientY - drag.y) / drag.hourHeight * 60))
  }
  return (
    <button type="button" className={css.resize} disabled={disabled} aria-label={label} title={label}
      onPointerDown={(event) => {
        if (event.button !== 0) return
        const block = event.currentTarget.parentElement
        const hour = block?.parentElement?.querySelector<HTMLElement>('[data-hour]')
        if (block === null || !hour?.offsetHeight) return
        event.stopPropagation()
        event.preventDefault()
        event.currentTarget.focus()
        start.current = { y: event.clientY, hourHeight: hour.offsetHeight, block }
        event.currentTarget.setPointerCapture(event.pointerId)
      }}
      onPointerMove={(event) => {
        const drag = start.current
        if (drag !== undefined) drag.block.style.setProperty('--drag-height', String(event.clientY - drag.y) + 'px')
      }}
      onPointerUp={(event) => { finish(event, true) }}
      onPointerCancel={(event) => { finish(event, false) }}
      onLostPointerCapture={(event) => { finish(event, false) }}
      onKeyDown={(event) => {
        if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
        event.preventDefault()
        onResize(event.key === 'ArrowUp' ? -15 : 15)
      }}
      onDragStart={(event) => { event.preventDefault() }}
    />
  )
}

function Lane({ lane, t, locale }: {
  readonly lane: PlannerLane
  readonly t: PlannerTranslate
  readonly locale: string | undefined
}): ReactNode {
  const threads = lane.concurrencyLimit === undefined
    ? t('lanes.threadsOpen', { open: lane.openThreads })
    : t('lanes.threads', { open: lane.openThreads, limit: lane.concurrencyLimit })
  return (
    <li className={css.person}>
      <p className={css.name}>
        <span>{lane.name}</span>
        <span className={css.role}>{lane.role}</span>
      </p>
      <span className={css.amount}>{threads}</span>
      <LaneBudget budget={lane.budget} t={t} locale={locale} />
    </li>
  )
}

function LaneBudget({ budget, t, locale }: {
  readonly budget: PlannerBudget
  readonly t: PlannerTranslate
  readonly locale: string | undefined
}): ReactNode {
  const bar = budgetBar(budget)
  const spent = formatAmount(budget.spentUsd, locale)
  if (bar.kind === 'tokens') return <span className={css.amount}>{t('budget.tokens', { limit: formatAmount(bar.limit, locale) })}</span>
  if (bar.kind !== 'limited') return <span className={css.amount}>{t('budget.usedOnly', { spent })}</span>
  const used = t('budget.used', { spent, limit: formatAmount(bar.limit, locale) })
  return <BudgetMeter percent={bar.percent} over={bar.over} label={t('budget.label')} text={used} classes={css} fillProperty="--planner-budget" />
}

function ArmButton({ task, armed, t, onArm, onKeyDown, showSchedule = false }: {
  readonly task: PlannerTask
  readonly armed: PlannerTask | undefined
  readonly t: PlannerTranslate
  readonly onKeyDown?: (event: KeyboardEvent<HTMLButtonElement>) => void
  readonly onArm: (id: string | undefined, keyboard: boolean) => void
  readonly showSchedule?: boolean
}): ReactNode {
  const on = armed?.id === task.id
  const buttons = useContext(ArmButtons)
  return (
    <Button
      ref={(node) => { if (node === null) buttons.delete(task.id); else buttons.set(task.id, node) }}
      variant="ghost"
      size="sm"
      className={css.taskButton}
      onKeyDown={onKeyDown}
      aria-pressed={on}
      aria-label={t('place.move', { title: task.title })}
      onClick={(event) => { onArm(on ? undefined : task.id, event.detail === 0) }}
    >
      <span>{task.title}</span>
      {task.estimate !== undefined && <span className={css.estimate}>{t('task.estimate', { count: task.estimate })}</span>}
      {showSchedule && <span className={css.scheduleAction}>{t('place.schedule')}</span>}
    </Button>
  )
}
