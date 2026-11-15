import { createContext, useCallback, useContext, useEffect, useRef, useState, type CSSProperties, type DragEvent, type ReactNode } from 'react'
import {
  Button, IconChevronLeftOutlineRegular, IconChevronRightOutlineRegular, IconRefreshOutlineRegular, StateDot, Tooltip,
} from '@moonweaveai/dsh-client-ui-primitives'
import { budgetBar, formatAmount } from '../home/model.ts'
import css from './Planner.module.css'
import {
  failureMessage, formatClock, formatDayTitle, formatHour, formatWeekday, formatWeekTitle, hasBlock,
  shiftAnchor, tasksInHour, unscheduled, visibleRange, type FailureMessage, type PlannerTranslate,
} from './model.ts'
import type { PlannerPort } from './port.ts'
import { HOURS, slotRange, weekDays } from './schedule.ts'
import type { PlannerBudget, PlannerLane, PlannerTask, PlannerView } from './types.ts'

/** Port supplied by the registration owner. */
export interface PlannerInjected {
  /** The `planner` Remote namespace. */
  readonly port: PlannerPort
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
 * Show the member's day or week and the resident capacity lanes. Dragging a task onto an hour writes that hour
 * as the task's start and end date properties. The first load centers a spinner. A later failure keeps the column.
 * @param props - the Remote port and the translator.
 * @returns the column, a centered spinner, or the same column with a retry.
 */
export function Planner({ port, t, accessSignal }: PlannerProps): ReactNode {
  const [load, setLoad] = useState<Load>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const [anchor, setAnchor] = useState(() => new Date())
  const [mode, setMode] = useState<Mode>('day')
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

  const place = useCallback((task: PlannerTask, day: Date, hour: number): void => {
    const range = slotRange(day, hour)
    const controller = new AbortController()
    const signal = accessSignal === undefined ? controller.signal : AbortSignal.any([accessSignal, controller.signal])
    if (signal.aborted) return
    placeAbort.current = controller
    placingRef.current = true
    setPlacing(true)
    void port.place({
      pageId: task.id,
      start: range.start,
      end: range.end,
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

  const placeArmed = (task: PlannerTask, day: Date, hour: number): void => {
    setArmedId(undefined)
    refocus.current = task.id
    place(task, day, hour)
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
  const dropOn = (event: DragEvent<HTMLElement>, day: Date, hour: number): void => {
    event.preventDefault()
    const id = dragging.current ?? event.dataTransfer?.getData('text/plain') ?? ''
    dragging.current = undefined
    if (id === '' || placingRef.current) return
    const task = tasksRef.current.find(item => item.id === id)
    if (task === undefined) return
    place(task, day, hour)
  }

  useEffect(() => {
    if (refocus.current === undefined || placing || load.status !== 'ready' || load.refreshing) return
    armButtons.current.get(refocus.current)?.focus()
    refocus.current = undefined
  }, [load, placing])

  if (load.status === 'loading') {
    return (
      <div className={css.column}>
        <div className={`${css.loading} ${css.inset}`} role="status" aria-label={t('page.loading')}>
          <StateDot state="ongoing" />
        </div>
      </div>
    )
  }
  if (load.status === 'failed') {
    return (
      <article className={css.column}>
        <div className={`${css.loading} ${css.inset}`}>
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
      />
    </ArmButtons.Provider>
  )
}

function noticeParams(failure: FailureMessage): { readonly message: string } | undefined {
  if (failure.message === undefined) return undefined
  return { message: failure.message }
}

function Loaded({
  load, t, anchor, mode, placing, reload, onMode, onShift, beginDrag, endDrag, allowDrop, dropOn, notice, armedId, onArm, placeArmed,
}: {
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
  readonly dropOn: (event: DragEvent<HTMLElement>, day: Date, hour: number) => void
  readonly notice: FailureMessage | undefined
  readonly armedId: string | undefined
  readonly onArm: (id: string | undefined) => void
  readonly placeArmed: (task: PlannerTask, day: Date, hour: number) => void
}): ReactNode {
  const { view } = load
  const range = visibleRange(anchor, mode)
  const loose = unscheduled(view.tasks)
  const title = mode === 'week' ? formatWeekTitle(anchor) : formatDayTitle(range.start)
  const failure = notice ?? load.failure
  const armed = view.tasks.find(task => task.id === armedId)
  return (
    <article
      className={css.column}
      aria-labelledby="planner-day"
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || armed === undefined) return
        event.preventDefault()
        onArm(undefined)
      }}
    >
      <header className={`${css.heading} ${css.inset}`}>
        <h1 id="planner-day" className={css.day}>{title}</h1>
        <div className={css.controls} role="group" aria-label={t('mode.group')}>
          <Tooltip label={t('page.previous')} side="bottom">
            <Button variant="ghost" size="sm" className={css.iconButton} aria-label={t('page.previous')} onClick={() => { onShift(-1) }}>
              <IconChevronLeftOutlineRegular size={16} />
            </Button>
          </Tooltip>
          <Tooltip label={t('page.next')} side="bottom">
            <Button variant="ghost" size="sm" className={css.iconButton} aria-label={t('page.next')} onClick={() => { onShift(1) }}>
              <IconChevronRightOutlineRegular size={16} />
            </Button>
          </Tooltip>
          <Button
            variant={mode === 'day' ? 'outline' : 'ghost'}
            size="sm"
            aria-pressed={mode === 'day'}
            onClick={() => { onMode('day') }}
          >{t('mode.day')}</Button>
          <Button
            variant={mode === 'week' ? 'outline' : 'ghost'}
            size="sm"
            aria-pressed={mode === 'week'}
            onClick={() => { onMode('week') }}
          >{t('mode.week')}</Button>
          <Tooltip label={t('page.refresh')} side="bottom">
            <Button
              variant="ghost"
              size="sm"
              className={css.iconButton}
              aria-label={t('page.refresh')}
              onClick={reload}
              disabled={load.refreshing || placing}
            >
              <IconRefreshOutlineRegular size={16} />
            </Button>
          </Tooltip>
        </div>
      </header>
      {failure === undefined ? null : (
        <div className={css.notice}>
          <p className={css.failure} role="alert">{t(failure.key, noticeParams(failure))}</p>
          <Button variant="outline" size="sm" onClick={reload} disabled={load.refreshing || placing}>{t('page.retry')}</Button>
        </div>
      )}
      {armed === undefined ? null : <p className={css.empty} role="status">{t('place.armed', { title: armed.title })}</p>}
      {view.propertiesConfigured ? null : <p className={css.empty}>{t('properties.missing')}</p>}
      <section className={css.block} aria-labelledby="planner-unscheduled">
        <h2 id="planner-unscheduled" className={css.section}>{t('unscheduled.title')}</h2>
        {loose.length === 0 ? <p className={css.empty}>{t('unscheduled.empty')}</p> : (
          <ul className={css.list}>
            {loose.map(task => (
              <li key={task.id}>
                <div className={css.row} draggable onDragStart={(event) => { beginDrag(event, task.id) }} onDragEnd={endDrag}>
                  <p className={css.title} title={task.title}>{task.title}</p>
                  <ArmButton task={task} armed={armed} t={t} onArm={onArm} />
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section className={css.block} aria-labelledby="planner-schedule">
        <h2 id="planner-schedule" className={css.section}>{title}</h2>
        {hasBlock(view.tasks, range.start, range.end) ? null : <p className={css.empty}>{t('schedule.empty')}</p>}
        <div className={css.schedule} data-mode={mode}>
          {mode === 'week'
            ? (
              <div className={css.week}>
                {weekDays(anchor).map(day => (
                  <div key={day.getTime()} className={css.dayColumn}>
                    <p className={css.weekday}>{formatWeekday(day)}</p>
                    <Hours
                      day={day}
                      tasks={view.tasks}
                      t={t}
                      beginDrag={beginDrag}
                      endDrag={endDrag}
                      allowDrop={allowDrop}
                      dropOn={dropOn}
                      armed={armed}
                      onArm={onArm}
                      placeArmed={placeArmed}
                    />
                  </div>
                ))}
              </div>
            )
            : (
              <Hours
                day={range.start}
                tasks={view.tasks}
                t={t}
                beginDrag={beginDrag}
                endDrag={endDrag}
                allowDrop={allowDrop}
                dropOn={dropOn}
                armed={armed}
                onArm={onArm}
                placeArmed={placeArmed}
              />
            )}
        </div>
      </section>
      <section className={css.block} aria-labelledby="planner-lanes">
        <h2 id="planner-lanes" className={css.section}>{t('lanes.title')}</h2>
        {view.lanes.length === 0 ? <p className={css.empty}>{t('lanes.empty')}</p> : (
          <ul className={css.list}>
            {view.lanes.map(lane => <Lane key={lane.id} lane={lane} t={t} />)}
          </ul>
        )}
      </section>
    </article>
  )
}

function Hours({ day, tasks, t, beginDrag, endDrag, allowDrop, dropOn, armed, onArm, placeArmed }: {
  readonly day: Date
  readonly tasks: readonly PlannerTask[]
  readonly t: PlannerTranslate
  readonly beginDrag: (event: DragEvent<HTMLElement>, id: string) => void
  readonly endDrag: () => void
  readonly allowDrop: (event: DragEvent<HTMLElement>) => void
  readonly dropOn: (event: DragEvent<HTMLElement>, day: Date, hour: number) => void
  readonly armed: PlannerTask | undefined
  readonly onArm: (id: string | undefined) => void
  readonly placeArmed: (task: PlannerTask, day: Date, hour: number) => void
}): ReactNode {
  return (
    <ol className={css.hours}>
      {HOURS.map((hour) => {
        const label = formatHour(day, hour)
        const blocks = tasksInHour(tasks, day, hour)
        return (
          <li
            key={hour}
            className={css.hour}
            data-hour={hour}
            aria-label={t('slot.label', { time: label })}
            onDragOver={allowDrop}
            onDrop={(event) => { dropOn(event, day, hour) }}
          >
            <span className={css.hourLabel}>{label}</span>
            <div className={css.slot}>
              {armed === undefined ? null : (
                <button
                  type="button"
                  className={css.placeHere}
                  aria-label={t('place.here', { title: armed.title, time: label })}
                  onClick={() => { placeArmed(armed, day, hour) }}
                >{t('place.slot')}</button>
              )}
              {blocks.map(task => (
                <div
                  key={task.id}
                  className={css.chip}
                  draggable
                  onDragStart={(event) => { beginDrag(event, task.id) }}
                  onDragEnd={endDrag}
                >
                  <p className={css.title} title={task.title}>{task.title}</p>
                  <ArmButton task={task} armed={armed} t={t} onArm={onArm} />
                  <p className={css.sub}>{t('task.time', { start: formatClock(task.start), end: formatClock(task.end) })}</p>
                </div>
              ))}
            </div>
          </li>
        )
      })}
    </ol>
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

function ArmButton({ task, armed, t, onArm }: {
  readonly task: PlannerTask
  readonly armed: PlannerTask | undefined
  readonly t: PlannerTranslate
  readonly onArm: (id: string | undefined) => void
}): ReactNode {
  const on = armed?.id === task.id
  const buttons = useContext(ArmButtons)
  return (
    <Button
      ref={(node) => { if (node === null) buttons.delete(task.id); else buttons.set(task.id, node) }}
      variant="ghost"
      size="sm"
      aria-pressed={on}
      aria-label={t('place.move', { title: task.title })}
      onClick={() => { onArm(on ? undefined : task.id) }}
    >{t('place.pick')}</Button>
  )
}
