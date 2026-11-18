import { createContext, useCallback, useContext, useEffect, useRef, useState, useMemo, type CSSProperties, type DragEvent, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react'
import {
  Button, IconChevronLeftOutlineRegular, IconChevronRightOutlineRegular, IconRefreshOutlineRegular,
  IconPlusOutlineRegular, IconPlanOutlineRegular, Tooltip,
} from '@moonweaveai/dsh-client-ui-primitives'
import { budgetBar, formatAmount } from '../home/model.ts'
import css from './Planner.module.css'
import { PageSkeleton } from '../client/PageSkeleton.tsx'
import {
  dayBlocks, isPlaced, failureMessage, formatClock, formatDayTitle, formatWeekday, formatWeekTitle,
  shiftAnchor, unscheduled, visibleRange, type FailureMessage, type PlannerTranslate,
} from './model.ts'
import type { PlannerPort } from './port.ts'
import { HOURS, weekDays } from './schedule.ts'
import type { PlannerBudget, PlannerLane, PlannerTask, PlannerView } from './types.ts'

/** Port supplied by the registration owner. */
export interface PlannerInjected {
  /** The `planner` Remote namespace. */
  readonly port: PlannerPort
  /** Open a new task draft in the current workspace editor. */
  readonly newTask?: (() => Promise<boolean>) | undefined
}

/** Props of the Planner page: the injected port and the translator. */
export interface PlannerProps extends PlannerInjected {
  /** Current verified Space access, when the page belongs to the Web profile. */
  readonly accessSignal?: AbortSignal
  /** Translate in the Planner namespace. */
  readonly t: PlannerTranslate
}

type Mode = 'day' | 'week'

/** Arm buttons by task id, so focus can return to the moved task after a placement. */
const ArmButtons = createContext<Map<string, HTMLButtonElement>>(new Map())

type Ready = {
  readonly status: 'ready'
  readonly view: PlannerView
  readonly refreshing: boolean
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
export function Planner({ port, t, accessSignal, newTask }: PlannerProps): ReactNode {
  const [load, setLoad] = useState<Load>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const [anchor, setAnchor] = useState(() => new Date())
  const [mode, setMode] = useState<Mode>('week')
  const [placing, setPlacing] = useState(false)
  const [notice, setNotice] = useState<FailureMessage | undefined>(undefined)
  const [armedId, setArmedId] = useState<string | undefined>(undefined)
  const armButtons = useRef(new Map<string, HTMLButtonElement>())
  const refocus = useRef<string | undefined>(undefined)
  const dragging = useRef<string | undefined>(undefined)
  const placingRef = useRef(false)
  const tasksRef = useRef<readonly PlannerTask[]>([])
  const placeAbort = useRef<AbortController | undefined>(undefined)
  const reload = useCallback(() => { setAttempt(value => value + 1) }, [])
  tasksRef.current = load.status === 'ready' ? load.view.tasks : tasksRef.current

  useEffect(() => () => { placeAbort.current?.abort() }, [])

  useEffect(() => {
    const controller = new AbortController()
    const signal = accessSignal === undefined ? controller.signal : AbortSignal.any([accessSignal, controller.signal])
    if (signal.aborted) return
    setLoad((current) => {
      if (current.status === 'ready') return { status: 'ready', view: current.view, refreshing: true }
      if (current.status === 'failed') return { status: 'failed', message: current.message, refreshing: true }
      return current
    })
    const fail = (message: FailureMessage): void => {
      setLoad(current => current.status === 'ready'
        ? { status: 'ready', view: current.view, refreshing: false, failure: message }
        : { status: 'failed', message, refreshing: false })
    }
    void port.getView(signal).then((result) => {
      if (signal.aborted) return
      if (result.ok) {
        setNotice(undefined)
        setLoad({ status: 'ready', view: result.value, refreshing: false })
      } else fail(failureMessage(result.error))
    }, () => {
      if (signal.aborted) return
      fail({ key: 'error.generic' })
    })
    return () => { controller.abort() }
  }, [port, attempt, accessSignal])

  const place = useCallback((task: PlannerTask, start: number, end: number): void => {
    if (placingRef.current || end <= start) return
    const controller = new AbortController()
    const signal = accessSignal === undefined ? controller.signal : AbortSignal.any([accessSignal, controller.signal])
    if (signal.aborted) return
    placeAbort.current = controller
    placingRef.current = true
    setPlacing(true)
    void port.place({
      pageId: task.id,
      start: new Date(start).toISOString(),
      end: new Date(end).toISOString(),
      expectedStart: task.startText,
      expectedEnd: task.endText,
    }, signal).then((result) => {
      if (signal.aborted) return
      if (!result.ok) {
        setNotice(failureMessage(result.error))
        return
      }
      setNotice(undefined)
      setAttempt(value => value + 1)
    }, () => {
      if (signal.aborted) return
      setNotice({ key: 'error.generic' })
    }).finally(() => {
      placingRef.current = false
      if (!signal.aborted) setPlacing(false)
    })
  }, [port, accessSignal])

  const moveTask = (task: PlannerTask, day: Date, minute: number): void => {
    const start = new Date(day)
    start.setHours(0, minute, 0, 0)
    const duration = isPlaced(task) ? task.end - task.start : 60 * 60 * 1000
    place(task, start.getTime(), start.getTime() + duration)
  }

  const resizeTask = (task: PlannerTask, change: number): void => {
    if (!isPlaced(task) || change === 0) return
    place(task, task.start, Math.max(task.start + 15 * 60 * 1000, task.end + change * 60 * 1000))
  }

  const offsetTask = (task: PlannerTask, key: 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight'): void => {
    if (!isPlaced(task)) return
    const start = new Date(task.start)
    if (key === 'ArrowLeft' || key === 'ArrowRight') start.setDate(start.getDate() + (key === 'ArrowLeft' ? -1 : 1))
    else start.setMinutes(start.getMinutes() + (key === 'ArrowUp' ? -15 : 15))
    refocus.current = task.id
    place(task, start.getTime(), start.getTime() + task.end - task.start)
  }

  const placeArmed = (task: PlannerTask, day: Date, hour: number): void => {
    setArmedId(undefined)
    refocus.current = task.id
    moveTask(task, day, hour * 60)
  }
  const beginDrag = (event: DragEvent<HTMLElement>, id: string): void => {
    dragging.current = id
    event.dataTransfer?.setData('text/plain', id)
  }
  const endDrag = (): void => { dragging.current = undefined }
  const allowDrop = (event: DragEvent<HTMLElement>): void => {
    if (dragging.current === undefined || placingRef.current) return
    event.preventDefault()
  }
  const dropOn = (event: DragEvent<HTMLElement>, day: Date, minute: number): void => {
    event.preventDefault()
    const id = dragging.current ?? event.dataTransfer?.getData('text/plain') ?? ''
    dragging.current = undefined
    if (id === '' || placingRef.current) return
    const task = tasksRef.current.find(item => item.id === id)
    if (task === undefined) return
    moveTask(task, day, minute)
  }

  useEffect(() => {
    if (refocus.current === undefined || placing || load.status !== 'ready' || load.refreshing) return
    armButtons.current.get(refocus.current)?.focus()
    refocus.current = undefined
  }, [load, placing])

  if (load.status === 'loading') {
    return (
      <div className={css.column}>
        <div className={css.loading} role="status" aria-label={t('page.loading')}>
          <PageSkeleton variant="calendar" />
        </div>
      </div>
    )
  }
  if (load.status === 'failed') {
    return (
      <article className={css.column}>
        <div className={css.loading}>
          <div className={css.failureBlock}>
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
        newTask={newTask}
        selectDay={setAnchor}
        t={t}
        anchor={anchor}
        mode={mode}
        placing={placing}
        reload={reload}
        onMode={setMode}
        onShift={(direction) => { setAnchor(current => shiftAnchor(current, mode, direction)) }}
        beginDrag={beginDrag}
        endDrag={endDrag}
        allowDrop={allowDrop}
        dropOn={dropOn}
        notice={notice}
        armedId={placing ? undefined : armedId}
        onArm={setArmedId}
        placeArmed={placeArmed}
        resizeTask={resizeTask}
        offsetTask={offsetTask}
      />
    </ArmButtons.Provider>
  )
}

function noticeParams(failure: FailureMessage): { readonly message: string } | undefined {
  if (failure.message === undefined) return undefined
  return { message: failure.message }
}

function Loaded({
  load, t, anchor, mode, placing, reload, newTask, selectDay, resizeTask, offsetTask, onMode, onShift,
  beginDrag, endDrag, allowDrop, dropOn, notice, armedId, onArm, placeArmed,
}: {
  readonly selectDay: (day: Date) => void
  readonly newTask?: (() => Promise<boolean>) | undefined
  readonly resizeTask: (task: PlannerTask, change: number) => void
  readonly offsetTask: (task: PlannerTask, key: 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight') => void
  readonly load: Ready
  readonly t: PlannerTranslate
  readonly anchor: Date
  readonly mode: Mode
  readonly placing: boolean
  readonly reload: () => void
  readonly onMode: (mode: Mode) => void
  readonly onShift: (direction: -1 | 1) => void
  readonly beginDrag: (event: DragEvent<HTMLElement>, id: string) => void
  readonly endDrag: () => void
  readonly allowDrop: (event: DragEvent<HTMLElement>) => void
  readonly dropOn: (event: DragEvent<HTMLElement>, day: Date, minute: number) => void
  readonly notice: FailureMessage | undefined
  readonly armedId: string | undefined
  readonly onArm: (id: string | undefined) => void
  readonly placeArmed: (task: PlannerTask, day: Date, hour: number) => void
}): ReactNode {
  const { view } = load
  const range = useMemo(() => visibleRange(anchor, mode), [anchor, mode])
  const loose = unscheduled(view.tasks)
  const title = mode === 'week' ? formatWeekTitle(anchor) : formatDayTitle(range.start)
  const failure = notice ?? load.failure
  const armed = view.tasks.find(task => task.id === armedId)
  const [weekend, setWeekend] = useState(false)
  const [allHours, setAllHours] = useState(false)
  const [creating, setCreating] = useState(false)
  const [createFailed, setCreateFailed] = useState(false)
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 60_000)
    return () => clearInterval(timer)
  }, [])
  const columns = useMemo(() => {
    const days = mode === 'day' ? [range.start] : weekDays(anchor).slice(0, weekend ? 7 : 5)
    return days.map(day => ({ day, blocks: dayBlocks(view.tasks, day) }))
  }, [mode, anchor, weekend, range.start, view.tasks])
  const hours = HOURS.filter(hour => allHours || (hour >= 8 && hour < 20)
    || columns.some(({ blocks }) => blocks.some(block => hour * 60 < block.endMinute && (hour + 1) * 60 > block.startMinute)))
  const firstHour = hours[0] ?? 8
  const lastHour = hours.at(-1) ?? 19
  const visibleHours = HOURS.slice(firstHour, lastHour + 1)
  const clock = (hour: number) => String(hour).padStart(2, '0') + ':00'
  const nowMinute = now.getHours() * 60 + now.getMinutes()
  const create = async () => {
    if (!newTask || creating) return
    setCreating(true)
    setCreateFailed(false)
    try { setCreateFailed(!await newTask()) }
    catch { setCreateFailed(true) }
    finally { setCreating(false) }
  }
  return (
    <article className={css.column} aria-labelledby="planner-heading" onKeyDown={(event) => {
      if (event.key === 'Escape' && armed) { event.preventDefault(); onArm(undefined) }
    }}>
      <header className={css.heading}>
        <h1 id="planner-heading">{t('panel')}</h1>
        {newTask && <Button size="sm" variant="primary" disabled={creating} onClick={() => { void create() }}>
          <IconPlusOutlineRegular size={14} />{t('page.new')}
        </Button>}
      </header>
      {createFailed && <p className={css.failure} role="alert">{t('error.create')}</p>}
      {failure && <div className={css.notice}>
        <p className={css.failure} role="alert">{t(failure.key, noticeParams(failure))}</p>
        <Button variant="outline" size="sm" onClick={reload} disabled={load.refreshing || placing}>{t('page.retry')}</Button>
      </div>}
      <div className={css.calendarLayout}>
        <aside className={css.tray} aria-labelledby="planner-unscheduled">
          <h2 id="planner-unscheduled"><IconPlanOutlineRegular size={16} />{t('unscheduled.title')}
            <span className={css.count} aria-hidden="true">{loose.length}</span>
          </h2>
          <p className={css.hint}>{t('tray.hint')}</p>
          {loose.length === 0 ? <p className={css.trayEmpty}>{t('unscheduled.empty')}</p> :
            <ul className={css.list}>{loose.map(task =>
              <li key={task.id} className={css.row} draggable onDragStart={event => beginDrag(event, task.id)} onDragEnd={endDrag}>
                <span className={css.dot} /><ArmButton task={task} armed={armed} t={t} onArm={onArm} />
              </li>)}</ul>}
        </aside>
        <section className={css.calendar} aria-labelledby="planner-range">
          <div className={css.controls} role="group" aria-label={t('mode.group')}>
            <Button variant="ghost" size="sm" className={css.iconButton} aria-label={t('page.previous')} onClick={() => onShift(-1)}><IconChevronLeftOutlineRegular size={16} /></Button>
            <Button variant="ghost" size="sm" className={css.iconButton} aria-label={t('page.next')} onClick={() => onShift(1)}><IconChevronRightOutlineRegular size={16} /></Button>
            <h2 id="planner-range">{title}</h2>
            <Button variant="outline" size="sm" onClick={() => {
              const today = new Date()
              if (mode === 'week' && [0, 6].includes(today.getDay())) setWeekend(true)
              selectDay(today)
            }}>{t('page.today')}</Button>
            <div className={css.segment}>{(['week', 'day'] as const).map(value =>
              <button key={value} type="button" aria-pressed={mode === value} onClick={() => onMode(value)}>{t(value === 'week' ? 'mode.week' : 'mode.day')}</button>)}</div>
            {mode === 'week' && <label className={css.toggle}><input type="checkbox" role="switch" checked={weekend} onChange={event => setWeekend(event.target.checked)} />{t('mode.weekend')}</label>}
            <Tooltip label={t('page.refresh')} side="bottom"><Button variant="ghost" size="sm" className={css.refresh} aria-label={t('page.refresh')} onClick={reload} disabled={load.refreshing || placing}><IconRefreshOutlineRegular size={16} /></Button></Tooltip>
          </div>
          <div className={css.legend}>
            <label className={css.toggle}><input type="checkbox" checked={allHours} onChange={event => setAllHours(event.target.checked)} />{t('mode.fullDay')}</label>
            <span><i className={css.taskKey} />{t('legend.task')}</span>
            <span><i className={css.timeKey} />{t('page.now')}</span>
          </div>
          <div className={css.schedule} data-mode={mode}>
            <div className={css.grid} style={{ '--days': columns.length } as CSSProperties}>
              <div className={css.corner} />
              {columns.map(({ day, blocks }) => {
                const minutes = blocks.reduce((sum, block) => sum + block.endMinute - block.startMinute, 0)
                return <div className={css.dayHead} key={day.getTime()}>
                  <button type="button" aria-label={formatDayTitle(day)} aria-current={day.toDateString() === now.toDateString() ? 'date' : undefined}
                    onClick={() => { selectDay(day); onMode('day') }}>
                    {day.toLocaleDateString(undefined, { weekday: 'short' })}<b>{day.getDate()}</b>
                  </button>
                  <div className={css.capacity}><span>{t('schedule.hours', { hours: Math.round(minutes / 6) / 10 })}</span>
                    <span className={css.bar}><i style={{ width: Math.min(100, minutes / 420 * 100) + '%' }} /></span>
                  </div>
                </div>
              })}
              <div className={css.axis} aria-hidden="true">{visibleHours.map(hour =>
                <div key={hour}>{hour > firstHour && <span>{clock(hour)}</span>}</div>)}</div>
              {columns.map(({ day, blocks }) =>
                <div className={css.dayColumn} key={day.getTime()} aria-label={formatWeekday(day)}>
                  {visibleHours.map((hour) => {
                    const target = formatWeekday(day) + ' ' + clock(hour)
                    return <div key={hour} className={css.hour} data-hour={hour} aria-label={target}
                      onDragOver={allowDrop} onDrop={(event) => {
                        const bounds = event.currentTarget.getBoundingClientRect()
                        const offset = quarterHour((event.clientY - bounds.top) / bounds.height * 60)
                        dropOn(event, day, hour * 60 + Math.min(45, Math.max(0, offset)))
                      }}>
                      {armed && <button type="button" className={css.placeHere} aria-label={t('place.here', { title: armed.title, time: target })} onClick={() => placeArmed(armed, day, hour)}>{t('place.slot')}</button>}
                    </div>
                  })}
                  {blocks.map(({ task, startMinute, endMinute, lane, laneCount }) =>
                    <div className={css.chip} key={task.id} draggable onDragStart={event => beginDrag(event, task.id)} onDragEnd={endDrag}
                      onDragOver={allowDrop} onDrop={(event) => {
                        const bounds = event.currentTarget.getBoundingClientRect()
                        const fraction = Math.max(0, Math.min(0.999, (event.clientY - bounds.top) / (bounds.height || 1)))
                        dropOn(event, day, Math.min(1439, quarterHour(startMinute + fraction * (endMinute - startMinute))))
                      }}
                      data-conflict={laneCount > 1 ? 'true' : undefined}
                      style={{ top: 'calc(var(--hour) * ' + (startMinute / 60 - firstHour) + ' + 1px)', height: 'calc(var(--hour) * ' + (endMinute - startMinute) / 60 + ' - 2px + var(--drag-height, 0px))',
                        left: 'calc(' + lane / laneCount * 100 + '% + 2px)', width: 'calc(' + 100 / laneCount + '% - 4px)' }}>
                      <ArmButton task={task} armed={armed} t={t} onArm={onArm} onKeyDown={(event) => {
                        if (placing || event.altKey || event.metaKey || event.ctrlKey || event.defaultPrevented) return
                        const key = event.key
                        if (key !== 'ArrowUp' && key !== 'ArrowDown' && key !== 'ArrowLeft' && key !== 'ArrowRight') return
                        event.preventDefault()
                        if (event.shiftKey) {
                          if (key === 'ArrowUp' || key === 'ArrowDown') resizeTask(task, key === 'ArrowUp' ? -15 : 15)
                        } else offsetTask(task, key)
                      }} />
                      {task.end <= new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1).getTime() &&
                        <ResizeGrip label={t('task.resize', { title: task.title })} disabled={placing}
                          onResize={change => resizeTask(task, change)} />}
                      <span>{t('task.time', { start: formatClock(task.start), end: formatClock(task.end) })}</span>
                    </div>)}
                  {day.toDateString() === now.toDateString() && nowMinute >= firstHour * 60 && nowMinute < (lastHour + 1) * 60 &&
                    <div className={css.now} aria-label={t('page.now')} style={{ top: 'calc(var(--hour) * ' + (nowMinute / 60 - firstHour) + ')' }} />}
                </div>)}
            </div>
          </div>
          <footer className={css.footer}>
            <span role={armed ? 'status' : undefined}>{armed ? t('place.armed', { title: armed.title }) : !view.propertiesConfigured ? t('properties.missing') :
              columns.every(col => !col.blocks.length) ? t('schedule.empty') : t('schedule.shortcuts')}</span>
          </footer>
          <details className={css.lanes}><summary>{t('lanes.title')}</summary>
            {view.lanes.length ? <ul className={css.list}>{view.lanes.map(lane => <Lane key={lane.id} lane={lane} t={t} />)}</ul> : <p>{t('lanes.empty')}</p>}
          </details>
        </section>
      </div>
    </article>
  )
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
        if (block === null || block === undefined || !hour?.offsetHeight) return
        event.stopPropagation()
        event.preventDefault()
        event.currentTarget.focus()
        start.current = { y: event.clientY, hourHeight: hour.offsetHeight, block }
        event.currentTarget.setPointerCapture(event.pointerId)
      }}
      onPointerMove={(event) => {
        const drag = start.current
        if (drag !== undefined) drag.block.style.setProperty('--drag-height', (event.clientY - drag.y) + 'px')
      }}
      onPointerUp={event => finish(event, true)}
      onPointerCancel={event => finish(event, false)}
      onLostPointerCapture={event => finish(event, false)}
      onKeyDown={(event) => {
        if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
        event.preventDefault()
        onResize(event.key === 'ArrowUp' ? -15 : 15)
      }}
      onDragStart={event => event.preventDefault()}
    />
  )
}

function Lane({ lane, t }: { readonly lane: PlannerLane; readonly t: PlannerTranslate }): ReactNode {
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
      <LaneBudget budget={lane.budget} t={t} />
    </li>
  )
}

function LaneBudget({ budget, t }: { readonly budget: PlannerBudget; readonly t: PlannerTranslate }): ReactNode {
  const bar = budgetBar(budget)
  const spent = formatAmount(budget.spentUsd)
  if (bar.kind === 'tokens') return <span className={css.amount}>{t('budget.tokens', { limit: formatAmount(bar.limit) })}</span>
  if (bar.kind !== 'limited') return <span className={css.amount}>{t('budget.usedOnly', { spent })}</span>
  const used = t('budget.used', { spent, limit: formatAmount(bar.limit) })
  return (
    <span className={css.budget}>
      <span
        className={css.track}
        role="progressbar"
        aria-label={t('budget.label')}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={bar.percent}
        aria-valuetext={used}
      >
        <span
          className={css.fill}
          data-over={bar.over ? 'true' : undefined}
          style={{ '--planner-budget': `${bar.percent}%` } as CSSProperties}
        />
      </span>
      <span className={css.amount}>{used}</span>
    </span>
  )
}

function ArmButton({ task, armed, t, onArm, onKeyDown }: {
  readonly task: PlannerTask
  readonly armed: PlannerTask | undefined
  readonly t: PlannerTranslate
  readonly onKeyDown?: (event: KeyboardEvent<HTMLButtonElement>) => void
  readonly onArm: (id: string | undefined) => void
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
      onClick={() => { onArm(on ? undefined : task.id) }}
    >{task.title}</Button>
  )
}
