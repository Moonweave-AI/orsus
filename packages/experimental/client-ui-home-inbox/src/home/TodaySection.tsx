/**
 * `'Today'` section: horizontal day timeline with own events above, agent runs below, live `now` mark,
 * plus today's due tasks with their completion checkbox and overflow menu, and the `'Later'` disclosure.
 * @module @moonweaveai/orsus-experimental-client-ui-home-inbox/home/TodaySection
 */

import type { ReactNode } from 'react'
import { Button, Skeleton, SkeletonRows, hueStyle, kit } from '@moonweaveai/orsus-client-ui-primitives'
import type { HomeAgendaRow, HomeFields } from './entity.ts'
import { clock, type HomeTranslate } from './model.ts'
import { AgendaItem } from './Rows.tsx'
import type { DayEventBar, DayRunBar } from './workspace-data.ts'
import css from './Home.module.css'

/** Props of {@link TodaySection}. */
export interface TodaySectionProps {
  readonly t: HomeTranslate
  readonly status: 'loading' | 'error' | 'ready'
  readonly home: HomeFields | undefined
  readonly dateLabel: string
  readonly ribbon: {
    readonly startHour: number
    readonly endHour: number
    readonly events: readonly DayEventBar[]
    readonly runs: readonly DayRunBar[]
  }
  readonly locked?: string | undefined
  readonly openCalendar?: (() => void) | undefined
  readonly onRetry?: (() => void) | undefined
  readonly onOpenSession?: ((sessionId: string) => void) | undefined
  readonly onToggleTask: (row: HomeAgendaRow) => void
  readonly taskMenu: (row: HomeAgendaRow, home: HomeFields) => kit.MenuEntry[]
}

/** Narrowest run bar in percent of the day line: the figure and the first words of its title. */
const MIN_RUN_WIDTH = 16
/** Top of the first row of runs, and the distance between rows. */
const RUN_TOP = 84, RUN_STEP = 34

/** Put each run on the first row where it does not cover an earlier one. */
function rowsOf(bars: readonly { readonly left: number; readonly width: number }[]): readonly number[] {
  const ends: number[] = []
  return bars.map(({ left, width }) => {
    const free = ends.findIndex(end => end <= left)
    const row = free === -1 ? ends.length : free
    ends[row] = left + width
    return row
  })
}

/**
 * Render `'Today'` with its horizontal day ribbon and actionable task rows.
 * @param props - today's schedule, ribbon items, and task handlers.
 * @returns the Today section element.
 */
export function TodaySection({
  t, status, home, dateLabel, ribbon, locked, openCalendar, onRetry, onOpenSession, onToggleTask, taskMenu,
}: TodaySectionProps): ReactNode {
  const { startHour, endHour, events, runs } = ribbon
  const span = Math.max(1, endHour - startHour)
  const xPct = (hour: number): number => Math.max(0, Math.min(100, ((hour - startHour) / span) * 100))

  const nowEpoch = home !== undefined && home.now > 0 ? home.now : Date.now()
  const nowDate = new Date(nowEpoch)
  const nowHour = nowDate.getHours() + nowDate.getMinutes() / 60
  const showNow = nowHour >= startHour && nowHour <= endHour
  const nowClock = clock(nowEpoch)

  const bars = runs.map((run) => {
    const width = Math.max(MIN_RUN_WIDTH, xPct(run.toHour) - xPct(run.fromHour))
    return { left: Math.min(xPct(run.fromHour), 100 - width), width }
  })
  const rows = rowsOf(bars)
  const height = RUN_TOP + RUN_STEP * Math.max(1, ...rows.map(row => row + 1)) + 6

  const hours: number[] = []
  for (let h = startHour; h <= endHour; h += 1) hours.push(h)

  const todayTasks = home?.today.filter(row => row.type === 'task') ?? []
  const hasAnyToday = events.length > 0 || runs.length > 0 || todayTasks.length > 0

  const renderTask = (row: HomeAgendaRow, h: HomeFields): ReactNode => (
    <AgendaItem
      key={row.id}
      t={t}
      row={row}
      now={h.now}
      onToggle={row.type === 'task' ? () => { onToggleTask(row) } : undefined}
      locked={locked}
      menu={row.type === 'task' && locked === undefined ? taskMenu(row, h) : undefined}
    />
  )

  return (
    <section className={css.secFull} aria-labelledby="home-today">
      <div className={css.secH}>
        <h2 id="home-today" className={css.heading}>{t('today.title')}</h2>
        {status === 'ready' && <span className={`${css.secSub} ${css.tnum}`}>{dateLabel}</span>}
        <span className={css.grow} />
        {openCalendar !== undefined && (
          <Button variant="ghost" size="sm" onClick={openCalendar}>{t('today.openCalendar')}</Button>
        )}
      </div>

      {status === 'loading' && (
        <div className={css.waitingSkeleton} aria-label={t('loading')}>
          <Skeleton height={124} width="100%" />
          <SkeletonRows rows={2} avatar label={t('loading')} />
        </div>
      )}

      {status === 'error' && (
        <div className={`${css.row} ${css.quiet}`} style={{ flexWrap: 'wrap', gap: 'var(--dsw-space-2)' }}>
          <p className={`${css.uiReg} ${css.c3}`}>{t('today.error')}</p>
          {onRetry !== undefined && <Button variant="ghost" size="xs" onClick={onRetry}>{t('retry')}</Button>}
        </div>
      )}

      {home !== undefined && (
        <>
          <div className={css.dayScroll}>
            <div className={css.dayTrack} style={{ height }}>
              {hours.map((h) => {
                const hideLabel = showNow && Math.abs(nowHour - h) < (xPct(nowHour) > 97 || xPct(nowHour) < 3 ? 1.2 : 0.8)
                return (
                  <span key={h}>
                    {!hideLabel && (
                      <span className={`${css.dayHour} ${css.tnum}`} data-edge={h === startHour ? 'start' : h === endHour ? 'end' : undefined} style={{ left: `${xPct(h)}%` }}>
                        {h}:00
                      </span>
                    )}
                    <span className={css.dayTick} style={{ left: `${xPct(h)}%` }} />
                  </span>
                )
              })}

              {showNow && (
                <span className={`${css.dayNow} ${css.tnum}`} data-t={nowClock} data-edge={xPct(nowHour) > 97 ? 'end' : xPct(nowHour) < 3 ? 'start' : undefined} style={{ left: `${xPct(nowHour)}%` }} />
              )}

              {events.map((ev) => {
                const left = xPct(ev.fromHour)
                const width = Math.max(5, xPct(ev.toHour) - left)
                return (
                  <button
                    key={ev.id}
                    type="button"
                    className={css.dayEvent}
                    style={{ ...hueStyle(ev.hue), left: `${left}%`, width: `calc(${width}% - 3px)` }}
                    disabled={openCalendar === undefined}
                    onClick={openCalendar}
                  >
                    <b>{ev.title}</b>
                    {ev.subtitle !== undefined && <small className={css.tnum}>{ev.subtitle}</small>}
                  </button>
                )
              })}

              {runs.map((run, index) => {
                const { left, width } = bars[index] ?? { left: 0, width: MIN_RUN_WIDTH }
                const handleRunClick = run.sessionId !== undefined && onOpenSession !== undefined
                  ? () => { onOpenSession(run.sessionId as string) }
                  : openCalendar
                return (
                  <button
                    key={run.id}
                    type="button"
                    className={css.dayRun}
                    data-state={run.state}
                    title={`${run.title} · ${t(`today.run.${run.state}`)}`}
                    aria-label={`${run.agentName}: ${run.title}, ${t(`today.run.${run.state}`)}`}
                    style={{ top: RUN_TOP + RUN_STEP * (rows[index] ?? 0), left: `${left}%`, width: `calc(${width}% - 3px)` }}
                    disabled={handleRunClick === undefined}
                    onClick={handleRunClick}
                  >
                    <kit.PersonAvatar id={run.agentId} kind="agent" name={run.agentName} avatar={run.agentAvatar} size={20} />
                    <span className={css.trunc}>{run.title}</span>
                  </button>
                )
              })}
            </div>
          </div>

          {!hasAnyToday && (
            <p className={`${css.uiReg} ${css.c3} ${css.quiet}`}>
              <span>{t('today.empty')}</span> · <span>{t('today.emptyHint')}</span>
            </p>
          )}

          {todayTasks.length > 0 && (
            <div className={css.todayTasks} role="list">
              {todayTasks.map(row => renderTask(row, home))}
            </div>
          )}

          {home.later.length > 0 && (
            <div className={css.later}>
              <kit.CollapsedSummary
                pageKey="home.later"
                label={t('today.later')}
                state={t(home.later.length === 1 ? 'today.laterCount.one' : 'today.laterCount', { count: home.later.length })}
              >
                <div className={css.list} role="list">
                  {home.later.map(row => renderTask(row, home))}
                </div>
              </kit.CollapsedSummary>
            </div>
          )}
        </>
      )}
    </section>
  )
}
