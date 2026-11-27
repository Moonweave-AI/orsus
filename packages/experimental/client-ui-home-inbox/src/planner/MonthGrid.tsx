/** The month view: one cell per day with its scheduled blocks, milestones and due tasks. */
import type { DragEvent, KeyboardEvent, ReactNode } from 'react'
import { IconPlusOutlineRegular, Tooltip } from '@moonweaveai/dsh-client-ui-primitives'
import css from './Planner.module.css'
import {
  dayBlocks, formatClock, formatDayTitle, formatWeekday, monthDays, type DayMarkers, type PlannerTranslate,
} from './model.ts'
import type { WeekStart } from './schedule.ts'
import type { PlannerDueTask, PlannerMilestone, PlannerTask } from './types.ts'

/** Most entries a month cell lists before it links to the day view. */
const CELL_ENTRIES = 3

/** Arrow keys that move a scheduled block between month cells. */
export type MoveKey = 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight'

/** Days a month-cell arrow key moves a block: sideways by a day, vertically by a week. */
export const MONTH_STEP: Readonly<Record<MoveKey, number>> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }

/** Data and commands of the month view. */
export interface MonthGridProps<T extends PlannerTask> {
  readonly anchor: Date
  readonly weekStart: WeekStart
  readonly now: Date
  readonly locale: string | undefined
  readonly t: PlannerTranslate
  /** Scheduled items, which a cell lists by start time. */
  readonly items: readonly T[]
  /** Due tasks and milestones of a day. */
  readonly markers: (day: Date) => DayMarkers
  /** The item chosen for keyboard or click placement, and the command that places it on a day. */
  readonly armed: { readonly title: string; readonly place: (day: Date) => void } | undefined
  /** Receives focus when placement starts from the keyboard. */
  readonly placementStart: (node: HTMLButtonElement | null) => void
  readonly onSelectDay: (day: Date) => void
  readonly onNewBlock: ((day: Date) => void) | undefined
  /** Open a scheduled item; absent when it has nothing to open. */
  readonly openItem: (item: T) => (() => void) | undefined
  readonly onOpenTask: ((task: PlannerDueTask) => void) | undefined
  readonly onOpenMilestone: ((milestone: PlannerMilestone) => void) | undefined
  readonly onMoveKey: (item: T, key: MoveKey) => void
  readonly buttonRef: (id: string, node: HTMLButtonElement | null) => void
  readonly beginDrag: (event: DragEvent<HTMLElement>, id: string) => void
  readonly endDrag: () => void
  readonly allowDrop: (event: DragEvent<HTMLElement>) => void
  readonly dropOnDay: (event: DragEvent<HTMLElement>, day: Date) => void
}

/**
 * Draw the month as whole weeks.
 * @param props - the month's data and commands.
 * @returns the grid.
 */
export function MonthGrid<T extends PlannerTask>(props: MonthGridProps<T>): ReactNode {
  const { anchor, weekStart, now, locale, t, items, markers, armed } = props
  const days = monthDays(anchor, weekStart)
  return (
    <div className={css.month} data-mode="month" role="group" aria-label={t('schedule.grid')}>
      <div className={css.monthHeads} aria-hidden="true">
        {days.slice(0, 7).map(day => <span key={day.getDay()}>{day.toLocaleDateString(locale, { weekday: 'short' })}</span>)}
      </div>
      <div className={css.monthGrid}>
        {days.map((day, index) => {
          const marked = markers(day)
          const blocks = dayBlocks(items, day)
          const entries: ReactNode[] = [
            ...blocks.map(({ task }) => {
              const open = props.openItem(task)
              return (
                <button type="button" key={`block:${task.id}`} className={css.monthPill} data-kind="block" draggable
                  ref={(node) => { props.buttonRef(task.id, node) }}
                  aria-label={t('month.block', { title: task.title, time: formatClock(task.start, locale) })}
                  onDragStart={(event) => { props.beginDrag(event, task.id) }} onDragEnd={props.endDrag}
                  onClick={open} onKeyDown={(event: KeyboardEvent<HTMLButtonElement>) => {
                    const key = event.key
                    if (event.altKey || event.metaKey || event.ctrlKey) return
                    if (key !== 'ArrowUp' && key !== 'ArrowDown' && key !== 'ArrowLeft' && key !== 'ArrowRight') return
                    event.preventDefault()
                    props.onMoveKey(task, key)
                  }}>
                  <time>{formatClock(task.start, locale)}</time><span>{task.title}</span>
                </button>
              )
            }),
            ...marked.milestones.map(milestone => (
              <MilestonePill key={`milestone:${milestone.projectId}:${milestone.id}`} milestone={milestone} t={t}
                onOpen={props.onOpenMilestone} />
            )),
            ...marked.due.map(task => <DuePill key={`due:${task.id}`} task={task} t={t} onOpen={props.onOpenTask} />),
          ]
          const hidden = entries.length - CELL_ENTRIES
          const today = day.toDateString() === now.toDateString()
          return (
            <div key={day.getTime()} className={css.monthCell} role="group" aria-label={formatWeekday(day, locale)}
              data-outside={day.getMonth() !== anchor.getMonth() || undefined} data-today={today || undefined}
              onDragOver={props.allowDrop} onDrop={(event) => { props.dropOnDay(event, day) }}>
              <div className={css.monthCellHead}>
                <button type="button" className={css.monthDay} aria-label={formatDayTitle(day, locale)}
                  aria-current={today ? 'date' : undefined} onClick={() => { props.onSelectDay(day) }}>{day.getDate()}</button>
                {props.onNewBlock !== undefined && armed === undefined && (
                  <Tooltip label={t('block.new')} portal>
                    <button type="button" className={css.monthAdd}
                      aria-label={t('month.add', { date: formatDayTitle(day, locale) })}
                      onClick={() => { props.onNewBlock?.(day) }}><IconPlusOutlineRegular size={12} /></button>
                  </Tooltip>
                )}
              </div>
              {armed !== undefined && (
                <button type="button" className={css.monthPlace}
                  ref={index === Math.max(0, days.findIndex(value => value.toDateString() === anchor.toDateString()))
                    ? props.placementStart : undefined}
                  aria-label={t('place.here', { title: armed.title, time: formatDayTitle(day, locale) })}
                  onClick={() => { armed.place(day) }}>{t('place.slot')}</button>
              )}
              {entries.slice(0, CELL_ENTRIES)}
              {hidden > 0 && <button type="button" className={css.monthMore} onClick={() => { props.onSelectDay(day) }}>
                {t('month.more', { count: hidden })}
              </button>}
            </div>
          )
        })}
      </div>
    </div>
  )
}

/**
 * One task due on a day.
 * @param props - the task, copy, and the preview command.
 * @returns a pill that previews the task.
 */
export function DuePill({ task, t, onOpen }: {
  readonly task: PlannerDueTask
  readonly t: PlannerTranslate
  readonly onOpen: ((task: PlannerDueTask) => void) | undefined
}): ReactNode {
  return (
    <button type="button" className={css.monthPill} data-kind="due" data-done={task.status === 'done' || undefined}
      aria-label={t(task.status === 'done' ? 'due.done' : 'due.open', { title: task.title })}
      disabled={onOpen === undefined} onClick={() => { onOpen?.(task) }}>
      <span>{task.title}</span>
    </button>
  )
}

/**
 * One milestone on a day.
 * @param props - the milestone, copy, and the preview command.
 * @returns a pill that previews the milestone.
 */
export function MilestonePill({ milestone, t, onOpen }: {
  readonly milestone: PlannerMilestone
  readonly t: PlannerTranslate
  readonly onOpen: ((milestone: PlannerMilestone) => void) | undefined
}): ReactNode {
  return (
    <button type="button" className={css.monthPill} data-kind="milestone"
      aria-label={t('milestone.open', { title: milestone.title, project: milestone.projectTitle })}
      disabled={onOpen === undefined} onClick={() => { onOpen?.(milestone) }}>
      <span aria-hidden="true">◆</span><span>{milestone.title}</span>
    </button>
  )
}
