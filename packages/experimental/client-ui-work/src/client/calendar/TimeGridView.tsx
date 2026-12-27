/**
 * Week and Day time-grid view: coloured own-event blocks on the left of each day, a separate narrow agent-run
 * lane on the right (`AgentLaneColumn`), multi-day project phase/milestone bands, due tasks, working-hour window
 * without waste, pointer/keyboard block resizing, and a week-wide now line.
 */

import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { CircleDashed, Repeat } from 'lucide-react'
import { hueStyle, kit } from '@moonweaveai/orsus-client-ui-primitives'
import { projectIcon, Who } from '../projects/parts.tsx'
import {
  displayBlockTitle, useFmtDate, useL, useName, usePersonOf, useT, useWork,
  type Block, type Id, type Task,
} from '../projects/model.tsx'
import { AgentLaneColumn } from './AgentLaneColumn.tsx'
import { LAYER_HUE, projectBandsForRange, type PlannedScheduleRun } from './schedules.ts'
import {
  AGENT_STRIP_WIDTH, blockOccursOn, findOwnerConflicts, fmtHour, groupProposals,
  isEditableBlock, layoutTimeLanes, layoutWeekDay, weekdayAt, type SlotProposal,
} from './slots.ts'
import css from './calendar.module.css'

const DAY_MS = 86_400_000
const DEFAULT_START_HOUR = 8
const DEFAULT_END_HOUR = 19
const HOUR_MIN_PX = 48

/** Where a dragged block is shown until the drop is saved. */
interface MoveDraft {
  readonly id: Id
  readonly origDay: number
  readonly day: number
  readonly from: number
  readonly to: number
}

/** Item selected on the grid to open the anchored EventPopover. */
export type PopoverSelection =
  | { readonly kind: 'milestone'; readonly projectId: Id; readonly title: string; readonly at?: number | undefined; readonly anchor: HTMLElement }
  | { readonly kind: 'task'; readonly task: Task; readonly anchor: HTMLElement }
  | {
    readonly kind: 'block'
    readonly block: Block
    readonly dayOff: number
    readonly anchor: HTMLElement
    readonly extraRunsCount?: number | undefined
  }
  | {
    readonly kind: 'schedule'
    readonly schedule: PlannedScheduleRun
    readonly anchor: HTMLElement
    readonly extraRunsCount?: number | undefined
  }

/** Props of {@link TimeGridView}. */
export interface TimeGridViewProps {
  readonly mode: 'week' | 'day'
  readonly cursor?: number | undefined
  readonly dayOffsets: readonly number[]
  readonly blocks: readonly Block[]
  readonly allBlocks: readonly Block[]
  readonly tasks: readonly Task[]
  readonly schedules: readonly PlannedScheduleRun[]
  readonly proposals: readonly SlotProposal[]
  readonly showMilestones: boolean
  readonly showDue: boolean
  readonly showRuns: boolean
  readonly projectFilter: (projectId: Id) => boolean
  readonly nowHour: number
  readonly timeZoneShort: string
  readonly selectedKey: string | null
  readonly onSelectDayHeader: (offset: number, openDay?: boolean) => void
  readonly onCreateAtSlot: (dayOff: number, fromHour: number) => void
  readonly onMoveBlock: (blockId: Id, dayOff: number, from: number, to: number, resized?: boolean) => void
  readonly onDropTaskOnSlot: (taskId: Id, dayOff: number, fromHour: number) => void
  readonly onAcceptProposal: (proposal: SlotProposal) => void
  readonly onSelectItem: (selection: PopoverSelection) => void
  readonly onEditBlock: (block: Block, day: number) => void
}

/**
 * Render the 7-day Week or 1-day Day view in the shared visual language.
 * @param props - visible day columns, filtered items, clock position, and action handlers.
 * @returns the time-grid element.
 */
export function TimeGridView({
  mode, cursor, dayOffsets, blocks, allBlocks, tasks, schedules, proposals, showMilestones, showDue, showRuns,
  projectFilter, nowHour, timeZoneShort, selectedKey, onSelectDayHeader, onCreateAtSlot, onMoveBlock,
  onDropTaskOnSlot, onAcceptProposal, onSelectItem, onEditBlock,
}: TimeGridViewProps) {
  const t = useT(); const l = useL(); const work = useWork(); const fmtDate = useFmtDate()
  const nm = useName(); const personOf = usePersonOf()
  const gridRef = useRef<HTMLDivElement>(null)
  const suppressClickRef = useRef(false)
  const dragCleanupRef = useRef<(() => void) | null>(null)
  useEffect(() => () => { dragCleanupRef.current?.() }, [])
  const [dropSlot, setDropSlot] = useState<string | null>(null)
  const [resizeDraft, setResizeDraft] = useState<{ readonly id: Id; readonly day: number; readonly to: number } | null>(null)
  const [moveDraft, setMoveDraft] = useState<MoveDraft | null>(null)

  const startOff = dayOffsets[0] ?? 0
  const endOff = dayOffsets[dayOffsets.length - 1] ?? startOff
  let minHour = DEFAULT_START_HOUR
  let maxHour = DEFAULT_END_HOUR
  for (const off of dayOffsets) {
    for (const b of blocks) {
      if (!blockOccursOn(b, off, work.today)) continue
      minHour = Math.min(minHour, Math.floor(b.from))
      maxHour = Math.max(maxHour, Math.ceil(b.to))
    }
    for (const s of schedules) {
      if (s.day !== off) continue
      minHour = Math.min(minHour, Math.floor(s.from))
      maxHour = Math.max(maxHour, Math.ceil(s.to))
    }
  }
  minHour = Math.max(0, minHour)
  maxHour = Math.min(24, Math.max(minHour + 1, maxHour))
  const spanHours = maxHour - minHour
  const hours = Array.from({ length: spanHours }, (_, idx) => minHour + idx)
  const yPct = (hour: number): string => `${((hour - minHour) / spanHours) * 100}%`
  const hPct = (dur: number): string => `${(dur / spanHours) * 100}%`

  const bands = showMilestones
    ? projectBandsForRange({
      projects: work.projects, tasks, milestones: work.milestones, startOff, endOff, maxRows: 3, projectFilter,
    })
    : []

  const dueByOffset = new Map<number, readonly Task[]>()
  let hasAnyDue = false
  if (showDue) {
    for (const off of dayOffsets) {
      const due = tasks.filter(task => task.due === off && task.status !== 'canceled')
      if (due.length > 0) hasAnyDue = true
      dueByOffset.set(off, due)
    }
  }
  const hasAllDay = bands.length > 0 || hasAnyDue
  const bandRows = bands.reduce((max, b) => Math.max(max, b.row + 1), 0)
  const showNowLine = nowHour >= minHour && nowHour <= maxHour && dayOffsets.some(off => off === 0)

  /** Follow one drag until it ends; a second drag or leaving the page ends the first. */
  const followPointer = (onMove: (ev: PointerEvent) => void, onUp: (ev: PointerEvent) => void): void => {
    dragCleanupRef.current?.()
    const detach = (): void => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
      if (dragCleanupRef.current === detach) dragCleanupRef.current = null
    }
    dragCleanupRef.current = detach
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
  }

  const beginResize = (e: React.PointerEvent<HTMLButtonElement>, block: Block, dayOff: number): void => {
    e.stopPropagation(); e.preventDefault()
    if (e.button !== 0) return
    const rect = gridRef.current?.getBoundingClientRect()
    if (rect === undefined || rect.height <= 0) return
    const startY = e.clientY
    const origTo = block.to
    let latestTo = origTo
    setResizeDraft({ id: block.id, day: dayOff, to: origTo })
    const onMove = (ev: PointerEvent): void => {
      const delta = ((ev.clientY - startY) / rect.height) * spanHours
      // Snap the distance, not the end: an end off the half hour stays put until the pointer really moves.
      latestTo = Math.max(block.from + 0.5, Math.min(24, origTo + Math.round(delta * 2) / 2))
      setResizeDraft({ id: block.id, day: dayOff, to: latestTo })
    }
    const onUp = (ev: PointerEvent): void => {
      dragCleanupRef.current?.()
      setResizeDraft(null)
      // A cancelled pointer (touch scroll, pen loss) saves nothing.
      if (ev.type !== 'pointercancel' && latestTo !== origTo) onMoveBlock(block.id, dayOff, block.from, latestTo, true)
    }
    followPointer(onMove, onUp)
  }

  const beginMove = (e: React.PointerEvent<HTMLButtonElement>, block: Block, dayOff: number): void => {
    if (e.button !== 0 || work.readOnly || !isEditableBlock(block) || block.repeat !== undefined) return
    const grid = gridRef.current
    const rect = grid?.getBoundingClientRect()
    if (grid === null || rect === undefined || rect.height <= 0) return
    const startX = e.clientX
    const startY = e.clientY
    const dur = block.to - block.from
    let active = false
    let latestDay = dayOff
    let latestFrom = block.from
    let latestTo = block.to

    const resolveTargetDay = (clientX: number): number => {
      const cols = grid.querySelectorAll<HTMLElement>('[data-cal-day]')
      for (const col of cols) {
        const cr = col.getBoundingClientRect()
        if (clientX >= cr.left && clientX <= cr.right) {
          const parsed = Number(col.dataset['calDay'])
          if (Number.isFinite(parsed)) return parsed
        }
      }
      return latestDay
    }

    const onMove = (ev: PointerEvent): void => {
      if (!active) {
        if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < 5) return
        active = true
        suppressClickRef.current = true
      }
      const liveRect = grid.getBoundingClientRect()
      const deltaHours = liveRect.height > 0 ? ((ev.clientY - startY) / liveRect.height) * spanHours : 0
      const snappedFrom = Math.max(0, Math.min(24 - dur, block.from + Math.round(deltaHours * 2) / 2))
      latestDay = resolveTargetDay(ev.clientX)
      latestFrom = snappedFrom
      latestTo = Math.min(24, snappedFrom + dur)
      setMoveDraft({ id: block.id, origDay: dayOff, day: latestDay, from: latestFrom, to: latestTo })
    }

    const onUp = (ev: PointerEvent): void => {
      dragCleanupRef.current?.()
      setMoveDraft(null)
      if (active) {
        window.setTimeout(() => { suppressClickRef.current = false }, 0)
        if (ev.type !== 'pointercancel' && (latestDay !== dayOff || latestFrom !== block.from || latestTo !== block.to)) {
          onMoveBlock(block.id, latestDay, latestFrom, latestTo, false)
        }
      }
    }

    followPointer(onMove, onUp)
  }

  return (
    <div className={css['timeScrollX']}>
      <div
        className={css['timePane']}
        data-mode={mode}
        style={{ '--cal-cols': dayOffsets.length, '--cal-min-h': `${String(spanHours * HOUR_MIN_PX)}px` } as CSSProperties}
      >
        <div className={css['dayHeaderGrid']} data-testid="cal-week-head">
          <span className={css['gutterCorner']}>{timeZoneShort}</span>
          {dayOffsets.map(off => (
            <button
              key={off}
              type="button"
              className={css['dayHeadCell']}
              data-today={off === 0 || undefined}
              data-selected={(cursor !== undefined && off === cursor) || undefined}
              aria-pressed={cursor !== undefined ? off === cursor : undefined}
              onClick={() => { onSelectDayHeader(off, false) }}
              onDoubleClick={() => { onSelectDayHeader(off, true) }}
            >
              <span>{fmtDate(off, { weekday: 'short' })}</span>
              <span className={css['dayHeadNum']}>{new Date((work.today + off) * DAY_MS).getUTCDate()}</span>
            </button>
          ))}
        </div>

        {hasAllDay && (
          <div className={css['allDaySection']}>
            <span className={css['allDayLabel']} style={{ gridColumn: 1, gridRow: 1 }}>{t('cal.allDay')}</span>
            {bands.map(band => (
              <button
                key={band.id}
                type="button"
                className={css['bandBtn']}
                style={{
                  ...hueStyle(band.hue),
                  gridColumn: `${String(band.startCol + 2)} / span ${String(band.spanCols)}`,
                  gridRow: band.row + 1,
                }}
                onClick={(e) => { onSelectItem({ kind: 'milestone', projectId: band.projectId, title: band.title, at: band.milestone?.at, anchor: e.currentTarget }) }}
              >
                <kit.I icon={projectIcon(band.projectId)} size={14} />
                <span className={css['trunc']}>{band.title}</span>
              </button>
            ))}
            {hasAnyDue && dayOffsets.map((off, idx) => {
              const due = dueByOffset.get(off) ?? []
              if (due.length === 0) return null
              const cap = mode === 'day' ? 8 : 2
              const shown = due.slice(0, cap)
              const extra = due.length - shown.length
              return (
                <div key={`due-${String(off)}`} className={css['dueCellList']} style={{ gridColumn: idx + 2, gridRow: bandRows + 1 }}>
                  {shown.map(task => (
                    <button
                      key={task.id}
                      type="button"
                      className={css['dueChip']} style={hueStyle(LAYER_HUE.due)}
                      data-done={task.status === 'done' || undefined}
                      onClick={(e) => { onSelectItem({ kind: 'task', task, anchor: e.currentTarget }) }}
                    >
                      <CircleDashed size={12} />
                      <span className={css['trunc']}>{l(task.title)}</span>
                    </button>
                  ))}
                  {extra > 0 && (
                    <button type="button" className={css['dueChip']} data-more="true" onClick={() => { onSelectDayHeader(off, true) }}>
                      {t('cal.dueCount', { p1: due.length })}
                    </button>
                  )}
                </div>
              )
            })}
          </div>
        )}

        <div className={css['timeScrollY']}>
          <div ref={gridRef} className={css['timeGrid']}>
            <div className={css['hourGutter']}>
              {hours.map(h => (h === minHour ? null : <span key={h} className={css['hourLabel']} style={{ top: yPct(h) }}>{fmtHour(h)}</span>))}
            </div>
            {hours.map(h => <span key={`line-${String(h)}`} className={css['hourLine']} style={{ top: yPct(h) }} />)}

            {dayOffsets.map((off) => {
              const wd = weekdayAt(work.today, off)
              const dayBlocks = blocks.flatMap((b) => {
                if (moveDraft?.id === b.id) {
                  return moveDraft.day === off ? [{ ...b, day: off, from: moveDraft.from, to: moveDraft.to }] : []
                }
                return blockOccursOn(b, off, work.today) ? [b] : []
              })
              const ownBlocks = dayBlocks.filter(b => b.kind !== 'run')
              const runBlocks = showRuns ? dayBlocks.filter(b => b.kind === 'run') : []
              const daySchedules = showRuns ? schedules.filter(s => s.day === off) : []
              const dayProposals = proposals.filter(p => p.day === off)
              const ghosts = groupProposals(dayProposals)
              const agentSpans = [
                ...runBlocks.map(b => ({ id: `run:${b.id}`, from: b.from, to: b.to })),
                ...daySchedules.map(s => ({ id: s.id, from: s.from, to: s.to })),
              ]
              const dayPlaces = mode === 'week' ? layoutWeekDay([...ownBlocks, ...ghosts], agentSpans) : undefined
              const dayLanes = layoutTimeLanes([...ownBlocks, ...agentSpans, ...ghosts])
              const isStrip = (id: string) => dayPlaces?.get(id)?.strip === true
              const laneStyle = (id: string) => {
                const place = dayPlaces?.get(id) ?? { ...(dayLanes.get(id) ?? { lane: 0, n: 1 }), strip: false, reserve: 0 }
                if (place.strip) {
                  return { left: `calc(100% - ${String(3 + AGENT_STRIP_WIDTH * (place.n - place.lane))}px)`, width: `${String(AGENT_STRIP_WIDTH - 2)}px` }
                }
                const areaW = `calc(100% - ${String(6 + place.reserve)}px)`
                return {
                  left: `calc(3px + (${areaW}) * ${String(place.lane / place.n)})`,
                  width: `calc((${areaW}) / ${String(place.n)} - 2px)`,
                }
              }

              return (
                <div
                  key={off}
                  className={css['dayCol']}
                  data-cal-day={off}
                  data-today={off === 0 || undefined}
                  data-selected={(cursor !== undefined && off === cursor) || undefined}
                  data-weekend={(wd === 0 || wd === 6) || undefined}
                >
                  {hours.map((h) => {
                    const slotKey = `${String(off)}-${String(h)}`
                    return (
                      <button
                        key={h}
                        type="button"
                        className={css['slotBtn']}
                        style={{ top: yPct(h), height: hPct(1) }}
                        data-drop={dropSlot === slotKey || undefined}
                        aria-label={`${fmtHour(h)} ${t('cal.newTimeBlock2')}`}
                        onClick={() => { if (!work.readOnly) onCreateAtSlot(off, h) }}
                        onDragOver={(e) => { e.preventDefault(); setDropSlot(slotKey) }}
                        onDragLeave={() => { setDropSlot(prev => (prev === slotKey ? null : prev)) }}
                        onDrop={(e) => {
                          e.preventDefault(); setDropSlot(null)
                          const slotRect = e.currentTarget.getBoundingClientRect()
                          const halfOffset = slotRect.height > 0 && (e.clientY - slotRect.top) >= slotRect.height / 2 ? 0.5 : 0
                          const dropHour = Math.min(23.5, h + halfOffset)
                          const blockId = e.dataTransfer.getData('text/block')
                          if (blockId !== '') {
                            const moved = allBlocks.find(item => item.id === blockId)
                            if (moved !== undefined) {
                              // Dropped near midnight it starts earlier rather than losing length.
                              const length = moved.to - moved.from
                              const from = Math.min(dropHour, 24 - length)
                              onMoveBlock(blockId, off, from, from + length)
                            }
                            return
                          }
                          const taskId = e.dataTransfer.getData('text/plain')
                          if (taskId !== '') onDropTaskOnSlot(taskId, off, dropHour)
                        }}
                      />
                    )
                  })}

                  {ownBlocks.map((b) => {
                    const effTo = resizeDraft?.id === b.id && resizeDraft.day === off ? resizeDraft.to : b.to
                    const dur = Math.max(0.25, effTo - b.from)
                    const hue = LAYER_HUE[b.kind === 'run' ? 'run' : 'own']
                    const label = displayBlockTitle(b)
                    const editable = !work.readOnly && isEditableBlock(b)
                    const conflicts = findOwnerConflicts({ ...b, to: effTo }, allBlocks, off, work.today)
                    const authorFor = b.forMember
                    const added = b.byAgent === true
                      ? ` · ${t('cal.addedBy')}${t('agent')}${authorFor !== undefined ? ` (${t('forMember', { name: nm(personOf(authorFor)) })})` : ''}`
                      : b.by !== undefined && b.by !== work.actor
                        ? ` · ${t('cal.addedBy')}${nm(personOf(b.by))}${authorFor !== undefined ? ` (${t('forMember', { name: nm(personOf(authorFor)) })})` : ''}`
                        : ''
                    const itemKey = `block:${b.id}:${String(off)}`

                    return (
                      <div
                        key={itemKey}
                        className={css['eventWrap']}
                        data-dragging={moveDraft?.id === b.id || undefined}
                        style={{
                          top: yPct(b.from),
                          height: `calc(${hPct(dur)} - 2px)`,
                          ...laneStyle(b.id),
                        }}
                      >
                        <button
                          type="button"
                          className={css['eventBtn']}
                          style={hueStyle(hue)}
                          data-short={dur < 0.85 || undefined}
                          data-tall={dur >= 1.5 || undefined}
                          data-selected={selectedKey === itemKey || undefined}
                          data-conflict={conflicts.length > 0 || undefined}
                          data-editable={(editable && b.repeat === undefined) || undefined}
                          onPointerDown={(e) => { beginMove(e, b, moveDraft?.id === b.id ? moveDraft.origDay : off) }}
                          aria-label={`${label} · ${fmtHour(b.from)}–${fmtHour(effTo)}`}
                          title={`${label} · ${fmtHour(b.from)}–${fmtHour(effTo)}${added}`}
                          onClick={(e) => {
                            if (suppressClickRef.current) return
                            onSelectItem({ kind: 'block', block: b, dayOff: off, anchor: e.currentTarget })
                          }}
                          onDoubleClick={() => { if (!work.readOnly) onEditBlock(b, off) }}
                        >
                          <span className={css['eventTitleRow']}>
                            {conflicts.length > 0 && <span className={css['conflictDot']} aria-hidden="true" />}
                            {b.repeat !== undefined && <Repeat size={12} />}
                            <span className={css['eventTitle']}>{label}</span>
                          </span>
                          {dur >= 0.85 && <span className={css['eventTime']}>{fmtHour(b.from)}–{fmtHour(effTo)}</span>}
                        </button>
                        {editable && b.repeat === undefined && (
                          <button
                            type="button"
                            className={css['resizeGrip']}
                            data-testid={`cal-resize-${b.id}`}
                            aria-label={`${label} · ${t('cal.resizeEnd')}`}
                            onPointerDown={(e) => { beginResize(e, b, off) }}
                            onClick={(e) => { e.stopPropagation() }}
                            onKeyDown={(e) => {
                              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                                e.preventDefault(); e.stopPropagation()
                                const nextTo = Math.max(b.from + 0.5, Math.min(24, b.to + (e.key === 'ArrowDown' ? 0.5 : -0.5)))
                                if (nextTo !== b.to) onMoveBlock(b.id, off, b.from, nextTo, true)
                              }
                            }}
                          />
                        )}
                      </div>
                    )
                  })}

                  <AgentLaneColumn
                    mode={mode}
                    dayOff={off}
                    runBlocks={runBlocks}
                    schedules={daySchedules}
                    tasks={tasks}
                    minHour={minHour}
                    spanHours={spanHours}
                    selectedKey={selectedKey}
                    resizeDraft={resizeDraft}
                    movingBlockId={moveDraft?.id ?? null}
                    suppressClickRef={suppressClickRef}
                    laneStyle={laneStyle}
                    isStrip={isStrip}
                    onSelectItem={onSelectItem}
                    onBeginMove={(e, b) => { beginMove(e, b, moveDraft?.id === b.id ? moveDraft.origDay : off) }}
                    onBeginResize={(e, b) => { beginResize(e, b, off) }}
                    onKeyboardResize={(b, nextTo) => { onMoveBlock(b.id, off, b.from, nextTo, true) }}
                  />

                  {ghosts.map((ghost) => {
                    const place = { top: yPct(ghost.from), height: `calc(${hPct(Math.max(0.5, ghost.to - ghost.from))} - 2px)`, ...laneStyle(ghost.id) }
                    const only = ghost.items.length === 1 ? ghost.items[0] : undefined
                    const task = only === undefined ? undefined : tasks.find(item => item.id === only.taskId)
                    if (only === undefined) {
                      const names = ghost.items.map(item => nm(personOf(item.who)))
                      return (
                        <span
                          key={ghost.id}
                          className={css['proposalGhost']}
                          data-group="true"
                          style={place}
                          title={`${t('cal.suggestionsHere', { count: ghost.items.length })}: ${[...new Set(names)].join(', ')}`}
                        >
                          <span className={css['ghostFigs']}>
                            {[...new Set(ghost.items.map(item => item.who))].slice(0, 3).map(who => <Who key={who ?? 'none'} id={who} size={16} />)}
                          </span>
                          {t('cal.suggestionsHere', { count: ghost.items.length })}
                        </span>
                      )
                    }
                    if (task === undefined) return null
                    const label = `${l(task.title)} · ${fmtHour(only.from)}–${fmtHour(only.to)}`
                    return (
                      <button
                        key={ghost.id}
                        type="button"
                        className={css['proposalGhost']}
                        style={place}
                        title={label}
                        aria-label={`${t('cal.acceptSlot')}: ${label}`}
                        onClick={() => { onAcceptProposal(only) }}
                      >
                        {l(task.title)}
                      </button>
                    )
                  })}

                  {showNowLine && off === 0 && <span className={css['nowLineToday']} style={{ top: yPct(nowHour) }} />}
                </div>
              )
            })}

            {showNowLine && (
              <span className={css['nowLineWeek']} style={{ top: yPct(nowHour) }} aria-label={t('cal.nowLabel', { p1: fmtHour(nowHour) })} />
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
