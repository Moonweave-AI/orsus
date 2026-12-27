/**
 * Month calendar grid: multi-day project phase and milestone bands across days, events and due tasks filling
 * each measured day cell with an inline "N more" button directly below, one quiet agent-runs line with a face,
 * lower rows for weeks without entries, and a compact responsive day-picker + active-day agenda below 720px.
 */

import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { Plus } from 'lucide-react'
import { IconButton, hueStyle, kit, type CategoryHue } from '@moonweaveai/orsus-client-ui-primitives'
import { weekStartOf } from '../model.ts'
import { projectIcon, Who } from '../projects/parts.tsx'
import {
  displayBlockTitle, useFmtDate, useL, useName, usePersonOf, useT, useWork,
  type Block, type Id, type Task,
} from '../projects/model.tsx'
import { LAYER_HUE, projectBandsForRange, type PlannedScheduleRun } from './schedules.ts'
import { blockOccursOn, fmtHour, isEditableBlock, weekdayAt } from './slots.ts'
import type { PopoverSelection } from './TimeGridView.tsx'
import css from './calendar.module.css'

const DAY_MS = 86_400_000
const FALLBACK_LINES_NO_BAND = 3
/** Vertical padding (12px) + top date row (22px) inside `.monthCell`. */
const CELL_HEADER_PX = 34
/** Height of one entry line, band row, overflow button, or agent-runs line (20px) plus flex gap (2px). */
const CELL_ROW_STEP_PX = 22

/**
 * Compute how many event lines genuinely fit inside a measured month cell before showing the inline "N more" button.
 * @param cellHeight - measured height of the week row in CSS pixels (`0` before layout).
 * @param bandRows - spanning milestone or phase rows occupying the top of this cell.
 * @param hasRuns - whether the cell also renders the quiet agent-runs line.
 * @param totalLines - total own-event and due-task lines on this day.
 * @returns count of lines to render before the overflow button.
 */
export function fitMonthCellLines(cellHeight: number, bandRows: number, hasRuns: boolean, totalLines: number): number {
  if (totalLines <= 0) return 0
  if (cellHeight <= 0) return Math.min(totalLines, Math.max(1, FALLBACK_LINES_NO_BAND - Math.min(1, bandRows)))
  const bandPx = bandRows > 0 ? bandRows * CELL_ROW_STEP_PX + 2 : 0
  const runsPx = hasRuns ? CELL_ROW_STEP_PX : 0
  const budget = cellHeight - CELL_HEADER_PX - bandPx - runsPx
  const maxAll = Math.max(1, Math.floor(budget / CELL_ROW_STEP_PX))
  if (totalLines <= maxAll) return totalLines
  return Math.max(1, Math.floor((budget - CELL_ROW_STEP_PX) / CELL_ROW_STEP_PX))
}

/** Props of {@link MonthGridView}. */
export interface MonthGridViewProps {
  readonly cursor: number
  readonly onSelectDay: (offset: number) => void
  readonly onOpenDayView: (offset: number) => void
  /** Starts a new block on the given day. */
  readonly onAddOnDay: (offset: number) => void
  readonly blocks: readonly Block[]
  readonly schedules: readonly PlannedScheduleRun[]
  readonly tasks: readonly Task[]
  readonly peekId: string | null
  readonly showMilestones: boolean
  readonly showDue: boolean
  readonly showRuns: boolean
  readonly projectFilter: (projectId: Id) => boolean
  readonly onSelectItem: (selection: PopoverSelection) => void
  readonly onMoveTaskDue: (taskId: Id, dayOff: number) => void
  readonly onMoveBlockDay: (blockId: Id, dayOff: number) => void
}

interface CellLineItem {
  readonly key: string
  readonly title: string
  readonly hue: CategoryHue
  readonly done?: boolean | undefined
  readonly peeked?: boolean | undefined
  readonly draggableTask?: Id | undefined
  readonly draggableBlock?: Id | undefined
  readonly onActivate: (anchor: HTMLElement) => void
}

interface DayCellModel {
  readonly off: number
  readonly lines: readonly CellLineItem[]
  readonly runBlocks: readonly Block[]
  readonly daySchedules: readonly PlannedScheduleRun[]
  readonly agents: readonly Id[]
  readonly runCount: number
  readonly dayMsCount: number
}

/**
 * Render the Month view and its responsive compact agenda.
 * @param props - active month cursor, filtered blocks/tasks/schedules, and interaction handlers.
 * @returns the month view element.
 */
export function MonthGridView({
  cursor, onSelectDay, onOpenDayView, onAddOnDay, blocks, schedules, tasks, peekId,
  showMilestones, showDue, showRuns, projectFilter, onSelectItem,
  onMoveTaskDue, onMoveBlockDay,
}: MonthGridViewProps) {
  const t = useT(); const l = useL(); const work = useWork(); const fmtDate = useFmtDate()
  const nm = useName(); const personOf = usePersonOf()
  const [dropDay, setDropDay] = useState<number | null>(null)
  const rowsRef = useRef<HTMLDivElement>(null)
  const [rowHeights, setRowHeights] = useState<Readonly<Record<number, number>>>({})

  const sunday = work.weekStartsOnSunday === true
  const curDate = new Date((work.today + cursor) * DAY_MS)
  const year = curDate.getUTCFullYear()
  const month = curDate.getUTCMonth()
  const firstOff = Math.floor(Date.UTC(year, month, 1) / DAY_MS) - work.today
  const lastOff = Math.floor(Date.UTC(year, month + 1, 1) / DAY_MS) - 1 - work.today
  const startOff = weekStartOf(work.today + firstOff, sunday) - work.today
  const weekCount = Math.max(4, Math.ceil((lastOff - startOff + 1) / 7))
  const zhLocale = work.locale.startsWith('zh')
  const weekdayLabels = Array.from({ length: 7 }, (_, i) =>
    fmtDate(weekStartOf(work.today, sunday) - work.today + i, { weekday: zhLocale ? 'narrow' : 'short' }))

  const weeks = useMemo(() => Array.from({ length: weekCount }, (_, weekIdx) => {
    const rowStart = startOff + weekIdx * 7
    const bands = showMilestones
      ? projectBandsForRange({
        projects: work.projects, tasks, milestones: work.milestones,
        startOff: rowStart, endOff: rowStart + 6, maxRows: 2, projectFilter,
      })
      : []

    const days: DayCellModel[] = Array.from({ length: 7 }, (__, colIdx) => {
      const off = rowStart + colIdx
      const dayBlocks = blocks.filter(b => blockOccursOn(b, off, work.today))
      const ownBlocks = dayBlocks.filter(b => b.kind !== 'run')
      const runBlocks = showRuns ? dayBlocks.filter(b => b.kind === 'run') : []
      const daySchedules = showRuns ? schedules.filter(s => s.day === off) : []
      const dueTasks = showDue ? tasks.filter(task => task.due === off && task.status !== 'canceled') : []

      const lines: CellLineItem[] = []
      for (const b of ownBlocks) {
        const editable = !work.readOnly && isEditableBlock(b) && b.repeat === undefined
        lines.push({
          key: `b:${b.id}`, title: displayBlockTitle(b), hue: LAYER_HUE[b.kind === 'run' ? 'run' : 'own'],
          ...(editable ? { draggableBlock: b.id } : {}),
          onActivate: (anchor) => { onSelectItem({ kind: 'block', block: b, dayOff: off, anchor }) },
        })
      }
      for (const task of dueTasks) {
        lines.push({
          key: `t:${task.id}`, title: l(task.title), hue: LAYER_HUE.due,
          done: task.status === 'done', peeked: peekId === task.id,
          ...(!work.readOnly ? { draggableTask: task.id } : {}),
          onActivate: (anchor) => { onSelectItem({ kind: 'task', task, anchor }) },
        })
      }
      const agentSet = new Set<Id>()
      for (const r of runBlocks) if (r.who !== null) agentSet.add(r.who)
      for (const s of daySchedules) if (s.owner !== '') agentSet.add(s.owner)
      const dayMsCount = showMilestones
        ? work.milestones.filter(m => m.at === off && projectFilter(m.project)).length
        : 0
      return {
        off,
        lines,
        runBlocks,
        daySchedules,
        agents: [...agentSet],
        runCount: runBlocks.length + daySchedules.length,
        dayMsCount,
      }
    })

    const maxItems = days.reduce((max, d, colIdx) => {
      const bandRows = bands.reduce(
        (rm, b) => (colIdx >= b.startCol && colIdx < b.startCol + b.spanCols ? Math.max(rm, b.row + 1) : rm), 0,
      )
      return Math.max(max, bandRows + d.lines.length + (d.runCount > 0 ? 1 : 0))
    }, 0)
    const emptyWeek = bands.length === 0 && maxItems === 0
    const track = emptyWeek ? 'minmax(60px, 0.5fr)' : maxItems <= 2 ? 'minmax(92px, 1fr)' : 'minmax(112px, 1.55fr)'
    return { rowStart, bands, days, emptyWeek, track }
  }), [
    weekCount, startOff, showMilestones, work.projects, work.milestones, work.today, work.readOnly,
    tasks, blocks, schedules, showRuns, showDue, peekId, projectFilter, l, onSelectItem,
  ])

  useLayoutEffect(() => {
    const root = rowsRef.current
    if (root === null) return
    const measure = (): void => {
      const next: Record<number, number> = {}
      let changed = false
      for (const el of root.querySelectorAll<HTMLElement>('[data-week-start]')) {
        const key = Number(el.dataset['weekStart'])
        const h = el.clientHeight
        if (Number.isFinite(key) && h > 0) {
          next[key] = h
          if (rowHeights[key] !== h) changed = true
        }
      }
      if (changed || Object.keys(next).length !== Object.keys(rowHeights).length) {
        if (Object.keys(next).length > 0) setRowHeights(next)
      }
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(root)
    for (const el of root.querySelectorAll<HTMLElement>('[data-week-start]')) observer.observe(el)
    return () => { observer.disconnect() }
  }, [weeks, rowHeights])

  const activeMilestones = showMilestones ? work.milestones.filter(m => m.at === cursor && projectFilter(m.project)) : []
  const activeBlocks = blocks.filter(b => blockOccursOn(b, cursor, work.today))
  const activeSchedules = showRuns ? schedules.filter(s => s.day === cursor) : []
  const activeDue = showDue ? tasks.filter(task => task.due === cursor && task.status !== 'canceled') : []
  const totalActiveAgenda = activeMilestones.length + activeBlocks.length + activeSchedules.length + activeDue.length
  const rowTracks = weeks.map(w => w.track).join(' ')

  return (
    <div className={css['monthWrap']}>
      <div className={css['monthDayHead']} data-testid="cal-month-head">
        {weekdayLabels.map((wd, idx) => <span key={idx}>{wd}</span>)}
      </div>

      <div
        ref={rowsRef}
        className={css['monthRows']}
        style={{ '--month-weeks': weekCount, '--month-row-tracks': rowTracks } as CSSProperties}
      >
        {weeks.map(({ rowStart, bands, days, emptyWeek }) => {
          const measuredH = rowHeights[rowStart] ?? 0
          return (
            <div
              key={rowStart}
              className={css['monthWeekRow']}
              data-week-start={rowStart}
              data-empty={emptyWeek || undefined}
            >
              {bands.length > 0 && (
                <div className={css['monthBandOverlay']}>
                  {bands.map(band => (
                    <button
                      key={band.id}
                      type="button"
                      className={css['monthBandBtn']}
                      style={{
                        ...hueStyle(band.hue),
                        gridColumn: `${String(band.startCol + 1)} / span ${String(band.spanCols)}`,
                        gridRow: band.row + 1,
                      }}
                      onClick={(e) => { e.stopPropagation(); onSelectItem({ kind: 'milestone', projectId: band.projectId, title: band.title, at: band.milestone?.at, anchor: e.currentTarget }) }}
                    >
                      <kit.I icon={projectIcon(band.projectId)} size={12} />
                      <span className={css['trunc']}>{band.title}</span>
                    </button>
                  ))}
                </div>
              )}

              {days.map((dayModel, colIdx) => {
                const { off, lines, runBlocks, daySchedules, agents, runCount, dayMsCount } = dayModel
                const cellDate = new Date((work.today + off) * DAY_MS)
                const wd = weekdayAt(work.today, off)
                const cellBandRows = bands.reduce(
                  (max, b) => (colIdx >= b.startCol && colIdx < b.startCol + b.spanCols ? Math.max(max, b.row + 1) : max), 0,
                )
                const markers = new Set(lines.map(line => line.hue))
                if (dayMsCount > 0) markers.add(LAYER_HUE.milestone)
                if (runCount > 0) markers.add(LAYER_HUE.run)
                const maxVisible = fitMonthCellLines(measuredH, cellBandRows, runCount > 0, lines.length)
                const visibleLines = lines.slice(0, maxVisible)
                const overflowCount = lines.length - visibleLines.length
                const runText = runCount > 0
                  ? t(runCount === 1 ? 'cal.agentRunsCount.one' : 'cal.agentRunsCount', { p1: runCount })
                  : ''
                const agentNames = agents.map(aid => nm(personOf(aid))).filter(Boolean)

                return (
                  <div
                    key={off}
                    className={css['monthCell']}
                    data-out={cellDate.getUTCMonth() !== month || undefined}
                    data-today={off === 0 || undefined}
                    data-weekend={(wd === 0 || wd === 6) || undefined}
                    data-selected={cursor === off || undefined}
                    data-drop={dropDay === off || undefined}
                    onClick={() => { onSelectDay(off) }}
                    onDragOver={(e) => { e.preventDefault(); setDropDay(off) }}
                    onDragLeave={() => { setDropDay(prev => (prev === off ? null : prev)) }}
                    onDrop={(e) => {
                      e.preventDefault(); setDropDay(null)
                      const blockId = e.dataTransfer.getData('text/block')
                      if (blockId !== '') { onMoveBlockDay(blockId, off); return }
                      const taskId = e.dataTransfer.getData('text/plain')
                      if (taskId !== '') onMoveTaskDue(taskId, off)
                    }}
                  >
                    <div className={css['monthCellTop']}>
                      <button
                        type="button"
                        className={css['monthDayBtn']}
                        aria-pressed={cursor === off}
                        aria-label={`${fmtDate(off, { month: 'long', day: 'numeric' })} · ${t('cal.dayItems', { p1: lines.length + dayMsCount + runCount })}`}
                        onClick={(e) => { e.stopPropagation(); onSelectDay(off) }}
                      >
                        {cellDate.getUTCDate()}
                      </button>
                      {!work.readOnly && (
                        <span className={css['monthAdd']}>
                          <IconButton icon={Plus} size="xs" label={t('cal.addOnThisDay')} onClick={() => { onAddOnDay(off) }} />
                        </span>
                      )}
                    </div>

                    <span className={css['monthMarkers']} aria-hidden="true">
                      {Array.from(markers, hue => <i key={hue} style={hueStyle(hue)} />)}
                    </span>

                    {cellBandRows > 0 && <div className={css['bandSpacer']} style={{ height: cellBandRows * CELL_ROW_STEP_PX, flex: 'none' }} />}

                    {visibleLines.map(item => (
                      <button
                        key={item.key}
                        type="button"
                        className={css['monthEventBtn']}
                        style={hueStyle(item.hue)}
                        data-done={item.done || undefined}
                        data-peek={item.peeked || undefined}
                        draggable={item.draggableTask !== undefined || item.draggableBlock !== undefined}
                        onDragStart={(e) => {
                          if (item.draggableBlock !== undefined) e.dataTransfer.setData('text/block', item.draggableBlock)
                          else if (item.draggableTask !== undefined) e.dataTransfer.setData('text/plain', item.draggableTask)
                        }}
                        onClick={(e) => { e.stopPropagation(); item.onActivate(e.currentTarget) }}
                      >
                        <span className={css['monthEventBar']} aria-hidden="true"><i /></span>
                        <span className={css['trunc']}>{item.title}</span>
                      </button>
                    ))}

                    {overflowCount > 0 && (
                      <button
                        type="button"
                        className={css['monthMoreBtn']}
                        onClick={(e) => { e.stopPropagation(); onOpenDayView(off) }}
                      >
                        {t('cal.more', { p1: overflowCount })}
                      </button>
                    )}

                    {runCount > 0 && (
                      <button
                        type="button"
                        className={css['monthRunsBtn']} style={hueStyle(LAYER_HUE.run)}
                        aria-label={agentNames.length > 0 ? `${runText} · ${agentNames.join(', ')}` : runText}
                        onClick={(e) => {
                          e.stopPropagation()
                          const extraRunsCount = runCount > 1 ? runCount : undefined
                          const soleRun = runBlocks[0]
                          if (soleRun !== undefined) {
                            onSelectItem({
                              kind: 'block', block: soleRun, dayOff: off, anchor: e.currentTarget,
                              ...(extraRunsCount === undefined ? {} : { extraRunsCount }),
                            })
                            return
                          }
                          const soleSched = daySchedules[0]
                          if (soleSched !== undefined) {
                            onSelectItem({
                              kind: 'schedule', schedule: soleSched, anchor: e.currentTarget,
                              ...(extraRunsCount === undefined ? {} : { extraRunsCount }),
                            })
                            return
                          }
                          onOpenDayView(off)
                        }}
                      >
                        <Who id={agents[0] ?? null} size={16} />
                        <span className={css['trunc']}>{runText}</span>
                      </button>
                    )}
                  </div>
                )
              })}
            </div>
          )
        })}
      </div>

      <div className={css['agenda']} aria-live="polite">
        <h3>{fmtDate(cursor, { month: 'long', day: 'numeric', weekday: 'long' })}</h3>
        {totalActiveAgenda === 0 ? (
          <span className={css['planHint']}>{t('cal.noItemsOnDay')}</span>
        ) : (
          <>
            {activeMilestones.map(ms => (
              <button
                key={ms.id} type="button" className={css['monthEventBtn']}
                style={hueStyle(LAYER_HUE.milestone)}
                onClick={(e) => { onSelectItem({ kind: 'milestone', projectId: ms.project, title: l(ms.title), at: ms.at, anchor: e.currentTarget }) }}
              >
                <span className={css['monthEventBar']} aria-hidden="true"><i /></span><span className={css['trunc']}>{l(ms.title)}</span>
              </button>
            ))}
            {activeBlocks.map(b => (
              <button
                key={b.id} type="button" className={css['monthEventBtn']}
                style={hueStyle(LAYER_HUE[b.kind === 'run' ? 'run' : 'own'])}
                onClick={(e) => { onSelectItem({ kind: 'block', block: b, dayOff: cursor, anchor: e.currentTarget }) }}
              >
                <span className={css['monthEventBar']} aria-hidden="true"><i /></span>
                <span className={css['tnum']} style={{ color: 'var(--dsw-text-3)' }}>{fmtHour(b.from)}</span>
                <span className={css['trunc']}>{displayBlockTitle(b)}</span>
              </button>
            ))}
            {activeSchedules.map(s => (
              <button
                key={s.id} type="button" className={css['monthEventBtn']} style={hueStyle(LAYER_HUE.run)}
                onClick={(e) => { onSelectItem({ kind: 'schedule', schedule: s, anchor: e.currentTarget }) }}
              >
                <span className={css['monthEventBar']} aria-hidden="true"><i /></span>
                <Who id={s.owner} size={16} />
                <span className={css['tnum']} style={{ color: 'var(--dsw-text-3)' }}>{fmtHour(s.from)}</span>
                <span className={css['trunc']}>{s.title}</span>
              </button>
            ))}
            {activeDue.map(task => (
              <button
                key={task.id} type="button" className={css['monthEventBtn']}
                style={hueStyle(LAYER_HUE.due)}
                data-done={task.status === 'done' || undefined} onClick={(e) => { onSelectItem({ kind: 'task', task, anchor: e.currentTarget }) }}
              >
                <span className={css['monthEventBar']} aria-hidden="true"><i /></span><span className={css['trunc']}>{l(task.title)}</span>
              </button>
            ))}
          </>
        )}
      </div>
    </div>
  )
}
