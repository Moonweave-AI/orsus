/** Saved Gantt view: date bars, critical path, today, and dependency warnings when a bar is dragged. */

import { useId, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react'
import type { PropsLocale } from '@moonweaveai/orsus-client-ui-slots'
import type { SpaceViewOwnerProps } from '@moonweaveai/orsus-client-ui-space/client'
import { GANTT_NS } from './locales.ts'
import {
  buildGantt, dependencyConflicts, formatDay, ganttSettings, localToday, textId, writeDates,
  type GanttBlocker, type GanttCellSaver, type GanttModel, type GanttRowModel,
} from './model.ts'
import {
  GANTT_BAR_HEIGHT, GANTT_BAR_TOP, GANTT_DEFAULT_DAY_WIDTH, GANTT_HEADER_HEIGHT, GANTT_LABEL_WIDTH,
  GANTT_ROW_HEIGHT, barFrame, dayTicks, dragDays, ganttWindow, keyDelta, linkPaths, nextDayWidth, todayScroll,
  type GanttSpan,
} from './window.ts'
import {
  EmptyState,
  IconButton,
  IconCalendarOutlineRegular,
  IconCloseOutlineRegular,
  IconMinusOutlineRegular,
  IconPlusOutlineRegular,
} from '@moonweaveai/orsus-client-ui-primitives'
import css from './GanttView.module.css'
import { useViewportHeight } from '../client/viewport-height.ts'

export type { GanttCellSaver } from './model.ts'

/** Props of the Gantt renderer. */
export type GanttViewProps = SpaceViewOwnerProps & PropsLocale<typeof GANTT_NS> & {
  /**
   * Pages blocked by other pages. Used when `config.dependencies` is `project-graph`.
   * The database page does not pass project-graph blockers yet, so arrows wait until the host supplies this.
   */
  readonly blockedBy?: readonly GanttBlocker[] | undefined
  /**
   * Saves a dragged start or due date. Without it, a drag shows a warning and leaves the stored dates unchanged.
   * `expectedText` is the stored text the drag started from.
   */
  readonly onCell?: GanttCellSaver | undefined
  /** Calendar day number of the today marker. The viewer's local date is used when omitted. */
  readonly today?: number | undefined
}

type Translate = GanttViewProps['t']

const NO_BLOCKERS: readonly GanttBlocker[] = []

interface DragOrigin {
  readonly id: string
  readonly pointerId: number
  readonly x: number
  readonly start: number
  readonly due: number
  readonly startText: string
  readonly dueText: string
}

interface Draft {
  readonly id: string
  readonly start: number
  readonly due: number
}

/**
 * Capture the pointer for a drag. A failure leaves the bar listening for the same pointer events.
 * @param target - bar receiving the pointer.
 * @param pointerId - pointer to capture.
 */
function capturePointer(target: HTMLElement, pointerId: number): void {
  try {
    target.setPointerCapture(pointerId)
  } catch (_error: unknown) {
    // Capture can fail once the pointer is gone. The bar still receives the pointer events.
    return
  }
}

function displayTitle(title: string, t: Translate): string {
  return title === '' ? t('gantt.untitled') : title
}

function problemText(problem: GanttModel['problem'], t: Translate): string | null {
  if (problem === 'invalid') return t('gantt.invalid')
  if (problem === 'missing-dates') return t('gantt.missingDates')
  return null
}

/**
 * Draw a saved `gantt` view. Bars come from the start and due properties. Finish-to-start links come from
 * project-graph blockers or a dependency property. Only rows near the viewport are rendered. A dependency
 * that crosses the viewport still draws its curve.
 * @param props - slot owner props, translator, optional blockers, saver, and today.
 * @returns the chart for the selected view. Its drag state resets when another view is selected.
 */
export function GanttView(props: GanttViewProps): ReactNode {
  return <GanttBody key={props.view.id} {...props} />
}

function GanttBody({
  view, properties, rows, values, onOpen, blockedBy = NO_BLOCKERS, onCell, today, t,
}: GanttViewProps): ReactNode {
  const settings = useMemo(() => ganttSettings(view), [view])
  const marker = today ?? localToday(new Date())
  const model = useMemo(
    () => buildGantt({ rows, properties, values, settings, blockedBy, today: marker }),
    [rows, properties, values, settings, blockedBy, marker],
  )
  const [dayWidth, setDayWidth] = useState(GANTT_DEFAULT_DAY_WIDTH)
  const [scrollTop, setScrollTop] = useState(0)
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null)
  const viewport = useViewportHeight(scroller)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [warning, setWarning] = useState<string | null>(null)
  const [saveNotice, setSaveNotice] = useState<'failed' | 'partial' | null>(null)
  const [readOnly, setReadOnly] = useState(false)
  const [pendingId, setPendingId] = useState<string | null>(null)
  const [activeId, setActiveId] = useState<string | null>(null)
  const drag = useRef<DragOrigin | null>(null)

  const connectedPath = useMemo(() => {
    if (activeId === null || model.links.length === 0) return null
    const forward = new Map<string, string[]>()
    const backward = new Map<string, string[]>()
    for (const link of model.links) {
      const fwd = forward.get(link.fromId)
      if (fwd === undefined) forward.set(link.fromId, [link.toId])
      else fwd.push(link.toId)
      const bwd = backward.get(link.toId)
      if (bwd === undefined) backward.set(link.toId, [link.fromId])
      else bwd.push(link.fromId)
    }
    const nodes = new Set<string>([activeId])
    const edges = new Set<string>()
    const walk = (adj: ReadonlyMap<string, readonly string[]>, forwardDir: boolean): void => {
      const queue = [activeId]
      for (const cur of queue) {
        for (const next of adj.get(cur) ?? []) {
          edges.add(forwardDir ? `${cur}->${next}` : `${next}->${cur}`)
          if (!nodes.has(next)) {
            nodes.add(next)
            queue.push(next)
          }
        }
      }
    }
    walk(forward, true)
    walk(backward, false)
    return { nodes, edges }
  }, [activeId, model.links])

  const hintId = useId()
  const range = ganttWindow(model.rows.length, scrollTop, viewport)
  const { start: rangeFirst, end: rangeLast } = range
  const visible = model.rows.slice(range.start, range.end)
  const spans = useMemo(() => model.rows.flatMap((row, index): GanttSpan[] => (
    row.dated ? [{ index, id: row.id, start: row.start, due: row.due, critical: row.critical }] : []
  )), [model.rows])
  const paths = useMemo(
    () => linkPaths(spans, model.links, { start: rangeFirst, end: rangeLast }, model.rangeStart, dayWidth),
    [spans, model.links, rangeFirst, rangeLast, model.rangeStart, dayWidth],
  )
  const ticks = useMemo(() => dayTicks(model.rangeStart, model.rangeEnd, dayWidth), [model.rangeStart, model.rangeEnd, dayWidth])
  const dated = model.rows.some(row => row.dated)
  const wider = nextDayWidth(dayWidth, 1)
  const narrower = nextDayWidth(dayWidth, -1)
  const style: CSSProperties & Record<'--gantt-label', string> = { '--gantt-label': `${GANTT_LABEL_WIDTH}px` }
  const notice = saveNotice === 'partial'
    ? t('gantt.savePartial')
    : saveNotice === 'failed'
      ? t('gantt.saveFailed')
      : warning !== null ? warning : readOnly ? t('gantt.readOnly') : null
  const blocked = problemText(model.problem, t)

  const finish = async (origin: DragOrigin, start: number, due: number): Promise<void> => {
    const datedBars = spans.map(span => ({ id: span.id, start: span.start, due: span.due }))
    const conflicts = dependencyConflicts(datedBars, model.links, origin.id, start, due)
    const other = conflicts[0]
    let conflictName = ''
    if (other !== undefined) {
      conflictName = other.otherId
      for (const item of model.rows) if (item.id === other.otherId) conflictName = displayTitle(item.title, t)
    }
    setWarning(other === undefined ? null : t('gantt.dependencyWarning', { name: conflictName }))
    if (onCell === undefined) {
      setDraft(null)
      setReadOnly(true)
      setSaveNotice(null)
      return
    }
    setDraft({ id: origin.id, start, due })
    setReadOnly(false)
    setPendingId(origin.id)
    try {
      const outcome = await writeDates(
        onCell, origin.id, textId(settings.start), textId(settings.due), origin.startText, origin.dueText, formatDay(start), formatDay(due),
      )
      if (outcome === 'saved') setSaveNotice(null)
      else if (outcome === 'partial') setSaveNotice('partial')
      else setSaveNotice('failed')
    } catch (_error: unknown) {
      // The saver reports why through its own surface. Restored dates use the unchanged-dates notice.
      setSaveNotice('failed')
    } finally {
      setDraft(null)
      setPendingId(null)
    }
  }

  const onPointerDown = (event: PointerEvent<HTMLButtonElement>, row: Extract<GanttRowModel, { dated: true }>): void => {
    if (pendingId !== null) return
    capturePointer(event.currentTarget, event.pointerId)
    drag.current = {
      id: row.id, pointerId: event.pointerId, x: event.clientX, start: row.start, due: row.due,
      startText: row.startText, dueText: row.dueText,
    }
  }

  const onPointerMove = (event: PointerEvent<HTMLButtonElement>): void => {
    const origin = drag.current
    if (origin === null || origin.pointerId !== event.pointerId) return
    const delta = dragDays(event.clientX - origin.x, dayWidth)
    if (delta === 0) {
      setDraft(null)
      return
    }
    setDraft({ id: origin.id, start: origin.start + delta, due: origin.due + delta })
  }

  const onPointerAbort = (event: PointerEvent<HTMLButtonElement>): void => {
    const origin = drag.current
    if (origin === null || origin.pointerId !== event.pointerId) return
    drag.current = null
    setDraft(null)
  }

  const onPointerUp = (event: PointerEvent<HTMLButtonElement>): void => {
    const origin = drag.current
    if (origin === null || origin.pointerId !== event.pointerId) return
    drag.current = null
    const delta = dragDays(event.clientX - origin.x, dayWidth)
    if (delta === 0) {
      setDraft(null)
      return
    }
    void finish(origin, origin.start + delta, origin.due + delta)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>, row: Extract<GanttRowModel, { dated: true }>): void => {
    if (pendingId !== null) return
    const delta = keyDelta(event.key)
    if (delta === 0) return
    event.preventDefault()
    void finish(
      { id: row.id, pointerId: -1, x: 0, start: row.start, due: row.due, startText: row.startText, dueText: row.dueText },
      row.start + delta,
      row.due + delta,
    )
  }

  const jumpToday = (): void => { todayScroll(scroller, model.today, model.rangeStart, dayWidth) }

  const span = model.rangeEnd - model.rangeStart + 1
  const canvasWidth = GANTT_LABEL_WIDTH + span * dayWidth
  const canvasHeight = GANTT_HEADER_HEIGHT + model.rows.length * GANTT_ROW_HEIGHT

  return (
    <section className={css.gantt} aria-label={t('gantt.label')} style={style} data-day-width={dayWidth}>
      <div className={css.toolbar}>
        <p className={blocked === null ? css.status : css.srOnly} role="status">
          {blocked !== null
            ? blocked
            : (
              <>
                <span>{t('gantt.count', { count: model.rows.length })}</span>
                {model.cycle ? <span>{t('gantt.cycle')}</span> : null}
                {model.missingDependencies ? <span>{t('gantt.missingDependencies')}</span> : null}
              </>
            )}
        </p>
        {dated
          ? (
            <span className={css.legend}>
              <span className={css.swatch} aria-hidden="true" />
              {t('gantt.critical')}
            </span>
          )
          : null}
        <div className={css.actions}>
          <IconButton icon={IconMinusOutlineRegular} label={t('gantt.zoomOut')} disabled={narrower === dayWidth || blocked !== null} onClick={() => { setDayWidth(narrower) }} />
          <IconButton icon={IconPlusOutlineRegular} label={t('gantt.zoomIn')} disabled={wider === dayWidth || blocked !== null} onClick={() => { setDayWidth(wider) }} />
          <IconButton icon={IconCalendarOutlineRegular} label={t('gantt.jumpToday')} disabled={blocked !== null} onClick={jumpToday} />
        </div>
      </div>
      {notice !== null
        ? (
          <div className={css.notice} role="alert">
            <span className={css.noticeText}>{notice}</span>
            <IconButton size="xs" icon={IconCloseOutlineRegular} label={t('gantt.saveDismiss')} onClick={() => { setWarning(null); setSaveNotice(null); setReadOnly(false) }} />
          </div>
        )
        : null}
      {blocked !== null
        ? <EmptyState compact illustration="missing" title={t('gantt.blockedTitle')} body={blocked} />
        : (
          <div
            ref={setScroller}
            className={css.schedule}
            data-today={model.today}
            onScroll={(event) => { setScrollTop(event.currentTarget.scrollTop) }}
          >
            {model.rows.length === 0
              ? (
                <div role="status">
                  <EmptyState compact illustration="calendar" title={t('gantt.emptyTitle')} body={t('gantt.empty')} />
                </div>
              )
              : (
                <div className={css.canvas} style={{ width: canvasWidth, height: canvasHeight }}>
                  <p id={hintId} className={css.hint}>{t('gantt.keyboardHint')}</p>
                  <div className={css.head} aria-hidden="true">
                    {ticks.map((day) => {
                      const offset = GANTT_LABEL_WIDTH + (day - model.rangeStart) * dayWidth
                      return (
                        <span key={day} className={css.tick} style={{ insetInlineStart: offset }}>
                          {formatDay(day)}
                        </span>
                      )
                    })}
                  </div>
                  <div className={css.today} role="img" aria-label={t('gantt.today')} style={{ insetInlineStart: GANTT_LABEL_WIDTH + (model.today - model.rangeStart) * dayWidth + dayWidth / 2 }} />
                  <svg className={css.links} aria-hidden="true">
                    {paths.map((path) => {
                      const key = `${path.fromId}->${path.toId}`
                      const isActive = connectedPath !== null && connectedPath.edges.has(key)
                      const isDim = connectedPath !== null && !isActive
                      return (
                        <path
                          key={`${path.fromId}-${path.toId}`}
                          d={path.d}
                          data-from={path.fromId}
                          data-to={path.toId}
                          data-critical={path.critical ? 'true' : 'false'}
                          data-active={isActive || undefined}
                          data-dim={isDim || undefined}
                        />
                      )
                    })}
                  </svg>
                  <div className={css.grid} role="grid" aria-label={t('gantt.label')} aria-rowcount={model.rows.length}>
                    {visible.map((row, offset) => {
                      const index = range.start + offset
                      const name = displayTitle(row.title, t)
                      const placed = draft !== null && draft.id === row.id ? draft : null
                      const rowDim = connectedPath !== null && !connectedPath.nodes.has(row.id)
                      return (
                        <div
                          key={row.id}
                          className={css.row}
                          role="row"
                          aria-rowindex={index + 1}
                          data-dim={rowDim || undefined}
                          style={{ top: GANTT_HEADER_HEIGHT + index * GANTT_ROW_HEIGHT }}
                          onMouseEnter={() => { setActiveId(row.id) }}
                          onMouseLeave={() => { setActiveId(cur => (cur === row.id ? null : cur)) }}
                        >
                          <div className={css.label} role="gridcell">
                            <button
                              type="button"
                              className={css.title}
                              onFocus={() => { setActiveId(row.id) }}
                              onBlur={() => { setActiveId(cur => (cur === row.id ? null : cur)) }}
                              onClick={() => { onOpen(row.id) }}
                            >
                              {name}
                            </button>
                            <p className={css.dates}>
                              {row.dated ? t('gantt.span', { start: row.startText, due: row.dueText }) : t('gantt.undated')}
                            </p>
                          </div>
                          {row.dated
                            ? (
                              <div className={css.barCell} role="gridcell" aria-busy={pendingId === row.id}>
                                <Bar
                                  describedBy={hintId}
                                  label={t('gantt.bar', {
                                    name,
                                    start: formatDay(placed === null ? row.start : placed.start),
                                    due: formatDay(placed === null ? row.due : placed.due),
                                  })}
                                  start={placed === null ? row.start : placed.start}
                                  due={placed === null ? row.due : placed.due}
                                  rangeStart={model.rangeStart}
                                  dayWidth={dayWidth}
                                  critical={row.critical}
                                  pending={pendingId === row.id}
                                  onFocus={() => { setActiveId(row.id) }}
                                  onBlur={() => { setActiveId(cur => (cur === row.id ? null : cur)) }}
                                  onPointerDown={(event) => { onPointerDown(event, row) }}
                                  onPointerMove={onPointerMove}
                                  onPointerUp={onPointerUp}
                                  onPointerAbort={onPointerAbort}
                                  onKeyDown={(event) => { onKeyDown(event, row) }}
                                />
                              </div>
                            )
                            : null}
                        </div>
                      )
                    })}
                  </div>
                </div>
              )}
          </div>
        )}
    </section>
  )
}

function Bar({
  label, describedBy, start, due, rangeStart, dayWidth, critical, pending,
  onFocus, onBlur, onPointerDown, onPointerMove, onPointerUp, onPointerAbort, onKeyDown,
}: {
  readonly label: string
  readonly describedBy: string
  readonly start: number
  readonly due: number
  readonly rangeStart: number
  readonly dayWidth: number
  readonly critical: boolean
  readonly pending: boolean
  readonly onFocus: () => void
  readonly onBlur: () => void
  readonly onPointerDown: (event: PointerEvent<HTMLButtonElement>) => void
  readonly onPointerMove: (event: PointerEvent<HTMLButtonElement>) => void
  readonly onPointerUp: (event: PointerEvent<HTMLButtonElement>) => void
  readonly onPointerAbort: (event: PointerEvent<HTMLButtonElement>) => void
  readonly onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => void
}): ReactNode {
  const frame = barFrame(start, due, rangeStart, dayWidth)
  return (
    <button
      type="button"
      className={css.bar}
      aria-label={label}
      data-critical={critical ? 'true' : 'false'}
      data-pending={pending ? 'true' : 'false'}
      aria-describedby={describedBy}
      style={{ insetInlineStart: GANTT_LABEL_WIDTH + frame.x, width: frame.width, top: GANTT_BAR_TOP, height: GANTT_BAR_HEIGHT }}
      onFocus={onFocus}
      onBlur={onBlur}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerAbort}
      onLostPointerCapture={onPointerAbort}
      onKeyDown={onKeyDown}
    />
  )
}
