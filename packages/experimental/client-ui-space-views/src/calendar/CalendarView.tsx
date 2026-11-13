/** Saved calendar view: dated rows and ritual occurrences in a month or week grid, with an agenda list in narrow containers. */

import { useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import type { PropsLocale } from '@moonweaveai/dsh-client-ui-slots'
import type { SpaceViewOwnerProps } from '@moonweaveai/dsh-client-ui-space/client'
import { formatDay } from '../gantt/model.ts'
import { CALENDAR_NS } from './locales.ts'
import {
  CALENDAR_DAY_LIST_CAP, CALENDAR_MONTH_CELL_ITEMS, CALENDAR_WEEK_CELL_ITEMS,
  bucketItems, buildCalendar, buildGrid, calendarSettings, clampDay, dayDate, navigationTarget, shiftMonth, viewerZone,
  type CalendarBuckets, type CalendarDay, type CalendarEntry, type CalendarMode, type CalendarModel, type CalendarOccurrence,
} from './model.ts'
import css from './CalendarView.module.css'

export type { CalendarOccurrence, CalendarRitualKind } from './model.ts'

/** Containers narrower than this many pixels draw the agenda list instead of the grid. */
export const CALENDAR_COMPACT_WIDTH = 520

/** Props of the calendar renderer. */
export type CalendarViewProps = SpaceViewOwnerProps & PropsLocale<typeof CALENDAR_NS> & {
  /**
   * Ritual occurrences to draw, such as the ones `ctx.rituals` schedules. Drawn only when the saved view sets
   * `includeRituals`. The database page does not pass this yet, so no ritual appears until the host supplies it.
   */
  readonly occurrences?: readonly CalendarOccurrence[] | undefined
  /** IANA time zone that places instants on days and decides today. Defaults to the viewer's zone. An unknown zone shows a notice. */
  readonly timeZone?: string | undefined
  /** First column of the week as an ISO weekday, 1 for Monday to 7 for Sunday. Defaults to 1. Any other value shows a notice. */
  readonly weekStart?: number | undefined
  /** Current instant in epoch milliseconds, for today. Defaults to the time the view was mounted. */
  readonly now?: number | undefined
  /** True while the host loads the rows or occurrences. */
  readonly loading?: boolean | undefined
  /** True when the host failed to load them. */
  readonly error?: boolean | undefined
  /** Reloads the data. The error notice shows its retry button only when this is passed. */
  readonly onRetry?: (() => void) | undefined
}

type Translate = CalendarViewProps['t']

const NO_OCCURRENCES: readonly CalendarOccurrence[] = []
const EMPTY_DAY: CalendarDay = { entries: [], rows: 0, rituals: 0 }

/**
 * Draw a saved `calendar` view. Rows use the saved date property, or the saved start and end pair, and span every day
 * between them. Ritual occurrences come from the host and appear with a "Ritual" label.
 * @param props - slot owner props, translator, host occurrences, time zone, week start, and load state.
 * @returns the calendar. Its focus and range reset when another view is selected.
 */
export function CalendarView(props: CalendarViewProps): ReactNode {
  return <CalendarBody key={props.view.id} {...props} />
}

function problemText(model: CalendarModel, zone: string, t: Translate): string | null {
  switch (model.problem) {
    case 'invalid': return t('calendar.invalid')
    case 'missing-dates': return t('calendar.missingDates')
    case 'time-zone': return t('calendar.invalidZone', { zone })
    case 'week-start': return t('calendar.invalidWeekStart')
    case null: return null
  }
}

function ritualLabel(kind: string, t: Translate): string {
  switch (kind) {
    case 'standup': return t('calendar.ritual.standup')
    case 'weekly-review': return t('calendar.ritual.weekly-review')
    case 'monthly-objectives': return t('calendar.ritual.monthly-objectives')
    case 'sprint-planning': return t('calendar.ritual.sprint-planning')
    case 'sprint-review': return t('calendar.ritual.sprint-review')
    case 'incident': return t('calendar.ritual.incident')
    case 'retro': return t('calendar.ritual.retro')
    default: return t('calendar.ritual.other')
  }
}

function CalendarBody({
  view, properties, rows, values, onOpen, occurrences = NO_OCCURRENCES, timeZone, weekStart = 1, now,
  loading = false, error = false, onRetry, t,
}: CalendarViewProps): ReactNode {
  const settings = useMemo(() => calendarSettings(view), [view])
  const zoneName = timeZone ?? viewerZone()
  const [mountedAt] = useState(() => Date.now())
  const instant = now ?? mountedAt
  const model = useMemo(
    () => buildCalendar({ settings, properties, rows, values, occurrences, timeZone: zoneName, weekStart, now: instant }),
    [settings, properties, rows, values, occurrences, zoneName, weekStart, instant],
  )
  const [mode, setMode] = useState<CalendarMode>('month')
  const [focusDay, setFocusDay] = useState(() => clampDay(model.today))
  const [selectedDay, setSelectedDay] = useState<number | null>(null)
  const [width, setWidth] = useState(0)
  const [root, setRoot] = useState<HTMLElement | null>(null)
  const refocusDay = useRef(false)
  const focusPanel = useRef(false)
  const headingId = useId()
  const hintId = useId()
  const panelId = useId()

  useLayoutEffect(() => {
    if (root === null) return undefined
    const measure = (): void => { setWidth(root.clientWidth) }
    measure()
    if (typeof ResizeObserver === 'undefined') return undefined
    const observer = new ResizeObserver(measure)
    observer.observe(root)
    return () => { observer.disconnect() }
  }, [root])

  useLayoutEffect(() => {
    if (root === null) return
    let selector: string | null = null
    if (focusPanel.current) selector = '[data-panel-title]'
    else if (refocusDay.current) selector = `[data-day="${String(focusDay)}"]`
    focusPanel.current = false
    refocusDay.current = false
    if (selector === null) return
    for (const target of root.querySelectorAll<HTMLElement>(selector)) target.focus()
  })

  const ready = model.problem === null && !error && !loading
  const compact = width > 0 && width < CALENDAR_COMPACT_WIDTH
  useLayoutEffect(() => {
    if (!compact || selectedDay === null || root === null) return
    // The agenda replaces the grid and its day list, so focus moves to the period heading instead of being lost.
    setSelectedDay(null)
    for (const heading of root.querySelectorAll<HTMLElement>('[data-period-heading]')) heading.focus()
  }, [compact, selectedDay, root])
  const grid = useMemo(() => buildGrid(focusDay, mode, weekStart >= 1 && weekStart <= 7 ? weekStart : 1), [focusDay, mode, weekStart])
  const periodFirst = mode === 'month' ? grid.monthFirst : grid.first
  const periodLast = mode === 'month' ? grid.monthLast : grid.last
  const period = useMemo(
    () => (ready ? bucketItems(model.items, periodFirst, periodLast) : null),
    [ready, model.items, periodFirst, periodLast],
  )
  const cells = useMemo(
    () => (ready && !compact ? bucketItems(model.items, grid.first, grid.last) : null),
    [ready, compact, model.items, grid.first, grid.last],
  )
  const locale = t('calendar.intlLocale')
  const formats = useMemo(() => {
    const utc = { timeZone: 'UTC' } as const
    return {
      month: new Intl.DateTimeFormat(locale, { ...utc, month: 'long', year: 'numeric' }),
      full: new Intl.DateTimeFormat(locale, { ...utc, weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' }),
      short: new Intl.DateTimeFormat(locale, { ...utc, year: 'numeric', month: 'short', day: 'numeric' }),
      weekdayShort: new Intl.DateTimeFormat(locale, { ...utc, weekday: 'short' }),
      weekdayLong: new Intl.DateTimeFormat(locale, { ...utc, weekday: 'long' }),
      dayNumber: new Intl.DateTimeFormat(locale, { ...utc, day: 'numeric' }),
    }
  }, [locale])
  const periodLabel = mode === 'month'
    ? formats.month.format(dayDate(focusDay))
    : t('calendar.weekOf', { start: formats.short.format(dayDate(grid.first)), end: formats.short.format(dayDate(grid.last)) })
  const blocked = problemText(model, zoneName, t)
  let status = ''
  if (blocked !== null) status = blocked
  else if (loading && !error) status = t('calendar.loading')
  else if (period !== null) status = t('calendar.summary', { period: periodLabel, rows: period.rows, rituals: period.rituals })

  const move = (next: number): void => {
    setFocusDay(next)
    setSelectedDay(null)
  }
  const step = (direction: 1 | -1): void => { move(mode === 'month' ? shiftMonth(focusDay, direction) : clampDay(focusDay + 7 * direction)) }
  const choose = (next: CalendarMode): void => {
    setMode(next)
    setSelectedDay(null)
  }
  const closePanel = (): void => {
    setSelectedDay(null)
    refocusDay.current = true
  }
  const onDayKey = (event: KeyboardEvent<HTMLButtonElement>, day: number): void => {
    if (event.altKey || event.ctrlKey || event.metaKey) return
    const next = navigationTarget(event.key, day, mode, weekStart)
    if (next === null) return
    event.preventDefault()
    setFocusDay(next)
    setSelectedDay(null)
    refocusDay.current = true
  }
  const openDay = (day: number): void => {
    setFocusDay(day)
    setSelectedDay(day)
    focusPanel.current = true
  }
  const dayText = (day: number): string => formats.full.format(dayDate(day))

  return (
    <section ref={setRoot} className={css.calendar} aria-label={t('calendar.label')} aria-busy={loading && !error && model.problem === null} data-compact={compact}>
      <div className={css.toolbar}>
        <p className={css.status} role="status">{status}</p>
        {ready
          ? (
            <div className={css.controls}>
              <button type="button" className={css.iconButton} aria-label={t(`calendar.previous.${mode}`)} onClick={() => { step(-1) }}>
                <IconChevron direction="previous" />
              </button>
              <button type="button" className={css.iconButton} aria-label={t(`calendar.next.${mode}`)} onClick={() => { step(1) }}>
                <IconChevron direction="next" />
              </button>
              <button type="button" className={css.textButton} aria-label={t('calendar.jumpToday')} onClick={() => { move(clampDay(model.today)) }}>
                {t('calendar.today')}
              </button>
              <div className={css.modes} role="group" aria-label={t('calendar.modeGroup')}>
                <button type="button" className={css.textButton} aria-pressed={mode === 'month'} onClick={() => { choose('month') }}>{t('calendar.mode.month')}</button>
                <button type="button" className={css.textButton} aria-pressed={mode === 'week'} onClick={() => { choose('week') }}>{t('calendar.mode.week')}</button>
              </div>
            </div>
          )
          : null}
      </div>
      {error && model.problem === null
        ? (
          <div className={css.notice} role="alert">
            <span className={css.noticeText}>{t('calendar.error')}</span>
            {onRetry === undefined ? null : <button type="button" className={css.textButton} onClick={onRetry}>{t('calendar.retry')}</button>}
          </div>
        )
        : null}
      {ready && period !== null
        ? (
          <>
            <div className={css.notes}>
              <p className={css.meta}>
                <span>{t('calendar.zone', { zone: zoneName })}</span>
                <span>{t('calendar.weekStart', { day: formats.weekdayLong.format(dayDate(grid.first)) })}</span>
              </p>
              {model.items.length === 0 ? <p className={css.note}>{t('calendar.empty')}</p> : null}
              {model.undated > 0 ? <p className={css.note}>{t('calendar.undated', { count: model.undated })}</p> : null}
              {model.skipped > 0 ? <p className={css.note}>{t('calendar.skipped', { count: model.skipped })}</p> : null}
              {model.missingEnd ? <p className={css.note}>{t('calendar.missingEnd')}</p> : null}
              {model.dropped > 0 ? <p className={css.note}>{t('calendar.truncated', { shown: model.items.length, total: model.items.length + model.dropped })}</p> : null}
            </div>
            <h3 id={headingId} className={css.heading} tabIndex={-1} data-period-heading="">{periodLabel}</h3>
            {cells === null
              ? <Agenda buckets={period} today={model.today} dayText={dayText} onOpen={onOpen} t={t} />
              : (
                <>
                  <p id={hintId} className={css.hint}>{t('calendar.gridHint')}</p>
                  <div role="grid" className={css.grid} aria-labelledby={headingId} aria-describedby={hintId} data-mode={mode}>
                    <div role="row" className={css.row}>
                      {grid.columns.map(day => (
                        <div key={day} role="columnheader" className={css.columnHeader} aria-label={formats.weekdayLong.format(dayDate(day))}>
                          {formats.weekdayShort.format(dayDate(day))}
                        </div>
                      ))}
                    </div>
                    {grid.weeks.map(week => (
                      <div key={week[0]} role="row" className={css.row}>
                        {week.map((day) => {
                          const bucket = cells.days.get(day) ?? EMPTY_DAY
                          const isToday = day === model.today
                          const limit = mode === 'month' ? CALENDAR_MONTH_CELL_ITEMS : CALENDAR_WEEK_CELL_ITEMS
                          const total = bucket.rows + bucket.rituals
                          const summary = total === 0 ? '' : t('calendar.daySummary', { rows: bucket.rows, rituals: bucket.rituals })
                          return (
                            <div
                              key={day}
                              role="gridcell"
                              className={css.cell}
                              aria-selected={selectedDay === day}
                              data-outside={mode === 'month' && (day < grid.monthFirst || day > grid.monthLast)}
                              data-today={isToday}
                            >
                              <button
                                type="button"
                                className={css.day}
                                data-day={day}
                                tabIndex={day === focusDay ? 0 : -1}
                                aria-label={t('calendar.dayLabel', { date: dayText(day), today: isToday ? t('calendar.dayToday') : '', summary })}
                                aria-current={isToday ? 'date' : undefined}
                                aria-controls={selectedDay === day ? panelId : undefined}
                                onClick={() => { openDay(day) }}
                                onKeyDown={(event) => { onDayKey(event, day) }}
                              >
                                <span className={css.dayHead}>
                                  <span className={css.dayNumber}>{formats.dayNumber.format(dayDate(day))}</span>
                                  {isToday ? <span className={css.todayTag}>{t('calendar.today')}</span> : null}
                                </span>
                                {bucket.entries.slice(0, limit).map(entry => <CellEntry key={entry.item.key} entry={entry} t={t} />)}
                                {total > limit ? <span className={css.more}>{t('calendar.more', { count: total - limit })}</span> : null}
                              </button>
                            </div>
                          )
                        })}
                      </div>
                    ))}
                  </div>
                  {selectedDay === null
                    ? null
                    : (
                      <section
                        id={panelId}
                        className={css.panel}
                        aria-labelledby={`${panelId}-title`}
                        onKeyDown={(event) => {
                          if (event.key !== 'Escape') return
                          event.stopPropagation()
                          closePanel()
                        }}
                      >
                        <div className={css.panelHead}>
                          <h4 id={`${panelId}-title`} data-panel-title="" className={css.panelTitle} tabIndex={-1}>{dayText(selectedDay)}</h4>
                          <button type="button" className={css.textButton} onClick={closePanel}>{t('calendar.dayClose')}</button>
                        </div>
                        <DayList day={cells.days.get(selectedDay) ?? EMPTY_DAY} onOpen={onOpen} t={t} />
                      </section>
                    )}
                </>
              )}
          </>
        )
        : null}
    </section>
  )
}

function CellEntry({ entry, t }: { readonly entry: CalendarEntry; readonly t: Translate }): ReactNode {
  const { item } = entry
  const title = item.title === '' ? t('calendar.untitled') : item.title
  return (
    <span className={css.entry} data-kind={item.kind}>
      {item.kind === 'ritual' ? <span className={css.tag}>{t('calendar.ritualTag')}</span> : null}
      <span className={css.entryText}>{item.kind === 'ritual' ? t('calendar.timed', { time: item.time, title }) : title}</span>
      {entry.continued ? <span className={css.continued}>{t('calendar.continued')}</span> : null}
    </span>
  )
}

function DayList({ day, onOpen, t }: {
  readonly day: CalendarDay
  readonly onOpen: (pageId: string) => void
  readonly t: Translate
}): ReactNode {
  if (day.entries.length === 0) return <p className={css.empty}>{t('calendar.dayEmpty')}</p>
  const total = day.rows + day.rituals
  return (
    <>
      <ul className={css.list}>{day.entries.map(entry => <ListEntry key={entry.item.key} entry={entry} onOpen={onOpen} t={t} />)}</ul>
      {total > CALENDAR_DAY_LIST_CAP ? <p className={css.note}>{t('calendar.dayCapped', { shown: day.entries.length, total })}</p> : null}
    </>
  )
}

function ListEntry({ entry, onOpen, t }: {
  readonly entry: CalendarEntry
  readonly onOpen: (pageId: string) => void
  readonly t: Translate
}): ReactNode {
  const { item } = entry
  const title = item.title === '' ? t('calendar.untitled') : item.title
  return (
    <li className={css.item} data-kind={item.kind}>
      <span className={css.tag}>{item.kind === 'row' ? t('calendar.rowTag') : t('calendar.ritualTag')}</span>
      {item.ritualKind === null ? null : <span className={css.kind}>{ritualLabel(item.ritualKind, t)}</span>}
      {item.kind === 'row'
        ? <button type="button" className={css.link} aria-label={t('calendar.open', { name: title })} onClick={() => { onOpen(item.id) }}>{title}</button>
        : <span className={css.itemTitle}>{t('calendar.timed', { time: item.time, title })}</span>}
      {item.endDay > item.startDay
        ? <span className={css.meta}>{t('calendar.span', { start: formatDay(item.startDay), end: formatDay(item.endDay) })}</span>
        : null}
      {entry.continued ? <span className={css.continued}>{t('calendar.continued')}</span> : null}
      {item.label === null ? null : <span className={css.meta}>{item.label}</span>}
    </li>
  )
}

function Agenda({ buckets, today, dayText, onOpen, t }: {
  readonly buckets: CalendarBuckets
  readonly today: number
  readonly dayText: (day: number) => string
  readonly onOpen: (pageId: string) => void
  readonly t: Translate
}): ReactNode {
  const days = [...buckets.days].sort((left, right) => left[0] - right[0])
  return (
    <section className={css.agenda} aria-label={t('calendar.agenda')}>
      {days.length === 0 ? <p className={css.empty}>{t('calendar.agendaEmpty')}</p> : null}
      {days.map(([day, bucket]) => (
        <div key={day} className={css.agendaDay} data-today={day === today}>
          <h4 className={css.panelTitle}>
            {dayText(day)}
            {day === today ? <span className={css.todayTag}>{t('calendar.today')}</span> : null}
          </h4>
          <DayList day={bucket} onOpen={onOpen} t={t} />
        </div>
      ))}
    </section>
  )
}

function IconChevron({ direction }: { readonly direction: 'previous' | 'next' }): ReactNode {
  return (
    <svg className={css.icon} viewBox="0 0 16 16" aria-hidden="true">
      <path d={direction === 'previous' ? 'M10 3 5 8l5 5' : 'm6 3 5 5-5 5'} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}
