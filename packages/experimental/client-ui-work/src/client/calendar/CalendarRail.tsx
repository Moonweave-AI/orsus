/**
 * Calendar right column: mini-month navigator, layer visibility switches, and the "To plan" task tray
 * with client working-hour "Find times" proposals.
 */

import { useEffect, useState } from 'react'
import { Check, ChevronLeft, ChevronRight, Flag, Hourglass, Plus, Sparkles, X } from 'lucide-react'
import { Button, IconButton, Switch, hueStyle, type CategoryHue } from '@moonweaveai/orsus-client-ui-primitives'
import { monthGrid, shiftMonth, weekStartOf } from '../model.ts'
import { Who } from '../projects/parts.tsx'
import { useFmtDate, useL, useT, useWork, type Id, type Task } from '../projects/model.tsx'
import type { CalendarLayer } from '../projects/Workspace.tsx'
import { fmtDuration, fmtHour, type SlotProposal } from './slots.ts'
import css from './calendar.module.css'

const DAY_MS = 86_400_000

const LAYER_HUE: Readonly<Record<CalendarLayer, CategoryHue>> = {
  own: 'sky',
  run: 'indigo',
  milestone: 'orange',
  due: 'teal',
}

/** Props of {@link CalendarRail}. */
export interface CalendarRailProps {
  readonly cursor: number
  /** Changes on each request to return to today, including one that leaves the cursor unchanged. */
  readonly todayRequests: number
  readonly mode: 'day' | 'week' | 'month'
  readonly onSelectDay: (offset: number) => void
  readonly busyDays: ReadonlySet<number>
  readonly layers: ReadonlySet<CalendarLayer>
  readonly onToggleLayer: (layer: CalendarLayer) => void
  readonly planTasks: readonly Task[]
  readonly totalOpenTasks: number
  readonly proposals: ReadonlyMap<Id, SlotProposal>
  readonly proposalsActive: boolean
  readonly onFindTimes: () => void
  readonly onClearProposals: () => void
  readonly onAcceptProposal: (proposal: SlotProposal) => void
  readonly onAcceptAllProposals: () => void
  readonly onDismissProposal: (taskId: Id) => void
  readonly onOpenTask: (taskId: Id) => void
  readonly onNewTask: () => void
}

/**
 * Render the Calendar right rail: mini-month, layer switches, and "To plan" tray with "Find times".
 * @param props - active date cursor, mode, layer state, unscheduled tasks, and proposal callbacks.
 * @returns the `<aside>` column element.
 */
export function CalendarRail({
  cursor,
  todayRequests,
  mode,
  onSelectDay,
  busyDays,
  layers,
  onToggleLayer,
  planTasks,
  totalOpenTasks,
  proposals,
  proposalsActive,
  onFindTimes,
  onClearProposals,
  onAcceptProposal,
  onAcceptAllProposals,
  onDismissProposal,
  onOpenTask,
  onNewTask,
}: CalendarRailProps) {
  const t = useT()
  const l = useL()
  const work = useWork()
  const fmtDate = useFmtDate()
  const sunday = work.weekStartsOnSunday === true
  const [browseOffset, setBrowseOffset] = useState<number | null>(null)
  useEffect(() => { setBrowseOffset(null) }, [cursor, todayRequests])
  const displayDay = work.today + (browseOffset ?? cursor)
  const displayMonth = new Date(displayDay * DAY_MS).getUTCMonth()
  const gridDays = monthGrid(displayDay, sunday)
  // The sixth week is shown only when it still holds days of the displayed month.
  const sixthWeek = gridDays[35]
  const cellCount = sixthWeek !== undefined && new Date(sixthWeek * DAY_MS).getUTCMonth() === displayMonth ? 42 : 35
  const activeWeekStart = weekStartOf(work.today + cursor, sunday)
  const weekdayInitials = Array.from({ length: 7 }, (_, i) =>
    fmtDate(weekStartOf(work.today, sunday) - work.today + i, { weekday: 'narrow' }))

  const layerOrder: readonly CalendarLayer[] = ['own', 'run', 'milestone', 'due']
  const layerLabels: Readonly<Record<CalendarLayer, string>> = {
    own: t('cal.focusAndEvents'),
    run: t('cal.agentRuns'),
    milestone: t('cal.milestones'),
    due: t('cal.dueTasks'),
  }

  const durationLabels = {
    hours: (h: number) => t('cal.hoursShort', { p1: h }),
    hoursMins: (h: number, m: number) => t('cal.hoursMinsShort', { p1: h, p2: m }),
    mins: (m: number) => t('cal.minsShort', { p1: m }),
  }

  return (
    <aside className={css['rail']} aria-label={t('cal.sideColumn')}>
      <section aria-label={t('cal.miniMonth')}>
        <div className={css['miniHead']}>
          <span className={css['miniTitle']}>{fmtDate(displayDay - work.today, { month: 'long', year: 'numeric' })}</span>
          <span className={css['navGroup']}>
            <IconButton
              icon={ChevronLeft}
              size="xs"
              label={t('cal.prevMonth')}
              onClick={() => { setBrowseOffset(shiftMonth(displayDay, -1) - work.today) }}
            />
            <IconButton
              icon={ChevronRight}
              size="xs"
              label={t('cal.nextMonth')}
              onClick={() => { setBrowseOffset(shiftMonth(displayDay, 1) - work.today) }}
            />
          </span>
        </div>
        <div className={css['miniGrid']}>
          {weekdayInitials.map((wd, idx) => (
            <span key={idx} className={css['miniWd']}>{wd}</span>
          ))}
          {gridDays.slice(0, cellCount).map((epochDay) => {
            const off = epochDay - work.today
            const date = new Date(epochDay * DAY_MS)
            const inWeek = mode === 'week' && epochDay >= activeWeekStart && epochDay <= activeWeekStart + 6
            return (
              <button
                key={epochDay}
                type="button"
                className={css['miniDay']}
                data-out={date.getUTCMonth() !== displayMonth || undefined}
                data-today={off === 0 || undefined}
                data-selected={off === cursor || undefined}
                data-week={inWeek || undefined}
                data-week-start={(inWeek && epochDay === activeWeekStart) || undefined}
                data-week-end={(inWeek && epochDay === activeWeekStart + 6) || undefined}
                aria-label={fmtDate(off, { weekday: 'long', month: 'long', day: 'numeric' })}
                aria-pressed={off === cursor}
                onClick={() => {
                  setBrowseOffset(null)
                  onSelectDay(off)
                }}
              >
                <span className={css['miniDayNum']}>{date.getUTCDate()}</span>
                {busyDays.has(off) && off !== 0 && <span className={css['miniDot']} aria-hidden="true" />}
              </button>
            )
          })}
        </div>
      </section>

      <section aria-label={t('cal.layers')}>
        <div className={css['sectionHead']}>
          <h3 className={css['sectionTitle']}>{t('cal.layers')}</h3>
        </div>
        <div className={css['layerList']}>
          {layerOrder.map(layer => (
            <div key={layer} className={css['layerRow']}>
              <span className={css['layerName']}>
                <span className={css['layerDot']} style={hueStyle(LAYER_HUE[layer])} aria-hidden="true"><i /></span>
                {layerLabels[layer]}
              </span>
              <Switch
                checked={layers.has(layer)}
                onChange={() => { onToggleLayer(layer) }}
                label={layerLabels[layer]}
              />
            </div>
          ))}
        </div>
      </section>

      <section aria-live="polite">
        <div className={css['sectionHead']}>
          <h3 className={css['sectionTitle']}>{t('cal.toPlan')}</h3>
          <span className={css['sectionCount']}>{planTasks.length}</span>
          <span className={css['barSpacer']} />
          {!work.readOnly && planTasks.length > 0 && (
            proposalsActive ? (
              <Button variant="ghost" size="xs" onClick={onClearProposals}>{t('cal.hideProposals')}</Button>
            ) : (
              <Button variant="ghost" size="xs" icon={<Sparkles size={14} />} onClick={onFindTimes}>
                {t('cal.findTimes')}
              </Button>
            )
          )}
        </div>

        {proposalsActive && !work.readOnly && (
          <div className={css['sectionHead']} style={{ marginBottom: 6 }}>
            <span className={css['planHint']}>
              {proposals.size > 0
                ? t('cal.proposalsReady', { p1: proposals.size })
                : t('cal.noFreeSlots')}
            </span>
            {proposals.size > 1 && (
              <>
                <span className={css['barSpacer']} />
                <Button variant="secondary" size="xs" onClick={onAcceptAllProposals}>{t('cal.acceptAll')}</Button>
              </>
            )}
          </div>
        )}

        {planTasks.length === 0 ? (
          <div className={css['planCard']}>
            <p className={css['planHint']}>
              {totalOpenTasks > 0 ? t('cal.allPlanned') : t('cal.noTasksToPlan')}
            </p>
            {!work.readOnly && totalOpenTasks === 0 && (
              <div>
                <Button variant="secondary" size="xs" icon={<Plus size={14} />} onClick={onNewTask}>
                  {t('cal.newTaskCta')}
                </Button>
              </div>
            )}
          </div>
        ) : (
          <>
            <div className={css['planList']}>
              {planTasks.map((task) => {
                const proposal = proposals.get(task.id)
                return (
                  <div
                    key={task.id}
                    className={css['planCard']}
                    draggable={!work.readOnly}
                    onDragStart={(e) => { e.dataTransfer.setData('text/plain', task.id) }}
                  >
                    <button
                      type="button"
                      className={css['planHit']}
                      onClick={() => { onOpenTask(task.id) }}
                    >
                      <span className={css['planTitle']}>{l(task.title)}</span>
                      <span className={css['planMeta']}>
                        <span className={css['planMetaItem']}>
                          <Hourglass size={12} />
                          {fmtDuration(task.est ?? 1, durationLabels)}
                        </span>
                        {task.due !== null && (
                          <span className={css['planMetaItem']}>
                            <Flag size={12} />
                            {fmtDate(task.due, { day: 'numeric', month: 'short' })}
                          </span>
                        )}
                        <span className={css['barSpacer']} />
                        <Who id={task.assignee} size={18} />
                      </span>
                    </button>
                    {proposal !== undefined && !work.readOnly && (
                      <div className={css['planProposal']}>
                        <span className={css['trunc']}>
                          {fmtDate(proposal.day, { weekday: 'short', day: 'numeric', month: 'short' })}
                          {' · '}
                          {fmtHour(proposal.from)}–{fmtHour(proposal.to)}
                        </span>
                        <span className={css['navGroup']}>
                          <Button
                            variant="secondary"
                            size="xs"
                            icon={<Check size={12} />}
                            onClick={() => { onAcceptProposal(proposal) }}
                          >
                            {t('cal.acceptSlot')}
                          </Button>
                          <IconButton
                            icon={X}
                            size="xs"
                            label={t('cal.dismissSlot')}
                            onClick={() => { onDismissProposal(task.id) }}
                          />
                        </span>
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
            <p className={css['planHint']} style={{ marginTop: 8 }}>{t('cal.dragIntoWeekHint')}</p>
          </>
        )}
      </section>
    </aside>
  )
}
