/** Row window, day scale, and dependency curves for the Gantt chart. */

/** Height in pixels of one Gantt row, matching a two-line Home row. */
export const GANTT_ROW_HEIGHT = 56
/** Width in pixels of the sticky title column. */
export const GANTT_LABEL_WIDTH = 148
/** Height in pixels of the date header. */
export const GANTT_HEADER_HEIGHT = 36
/** Top offset in pixels of a bar inside its row. */
export const GANTT_BAR_TOP = 18
/** Height in pixels of a bar. */
export const GANTT_BAR_HEIGHT = 20
/** Viewport height assumed until the schedule reports a size. */
export const GANTT_DEFAULT_VIEWPORT = 600
/** Rows rendered beyond each edge of the viewport. */
export const GANTT_OVERSCAN = 6
/** Day widths the zoom controls step through, in pixels. */
export const GANTT_DAY_WIDTHS = [12, 20, 28, 40] as const
/** Day width used before the viewer changes the zoom. */
export const GANTT_DEFAULT_DAY_WIDTH = 28

/** Half-open index range of the rows to render. */
export interface GanttWindow {
  readonly start: number
  readonly end: number
}

/** Horizontal placement of one bar inside the schedule. */
export interface GanttBarFrame {
  readonly x: number
  readonly width: number
}

/** One dependency curve in schedule coordinates. */
export interface GanttLinkPath {
  readonly fromId: string
  readonly toId: string
  readonly d: string
  readonly critical: boolean
}

/** A dated bar the curve layer can place. */
export interface GanttSpan {
  readonly index: number
  readonly id: string
  readonly start: number
  readonly due: number
  readonly critical: boolean
}

/**
 * Select the next day width in the zoom sequence.
 * A width outside the sequence is treated as the default width, then moved.
 * Moving past either end keeps the current width.
 * @param current - day width in pixels.
 * @param direction - `-1` to zoom out and `1` to zoom in.
 * @returns the day width after one step.
 */
export function nextDayWidth(current: number, direction: -1 | 1): number {
  let at: number
  if (current === 12) at = 0
  else if (current === 20) at = 1
  else if (current === 28) at = 2
  else if (current === 40) at = 3
  else at = 2
  const next = at + direction
  if (next === 0) return 12
  if (next === 1) return 20
  if (next === 2) return 28
  if (next === 3) return 40
  return current
}

/**
 * Day shift for a keyboard nudge.
 * @param key - key from the keyboard event.
 * @returns `-1` for ArrowLeft, `1` for ArrowRight, and `0` for every other key.
 */
export function keyDelta(key: string): number {
  if (key === 'ArrowLeft') return -1
  if (key === 'ArrowRight') return 1
  return 0
}

/**
 * Convert a horizontal drag into whole days.
 * @param dx - pointer movement in pixels. Positive moves later.
 * @param dayWidth - day width in pixels. Zero or negative yields no movement.
 * @returns whole days, rounded to the nearest day.
 */
export function dragDays(dx: number, dayWidth: number): number {
  if (dayWidth <= 0) return 0
  return Math.round(dx / dayWidth)
}

/**
 * Select the rows intersecting the viewport plus the overscan.
 * @param count - number of rows.
 * @param scrollTop - scroll offset of the schedule in pixels.
 * @param viewport - visible height in pixels. Zero uses {@link GANTT_DEFAULT_VIEWPORT}.
 * @returns the index range to render, clamped to the row list.
 */
export function ganttWindow(count: number, scrollTop: number, viewport: number): GanttWindow {
  if (count <= 0) return { start: 0, end: 0 }
  const height = viewport > 0 ? viewport : GANTT_DEFAULT_VIEWPORT
  const bodyTop = Math.max(0, scrollTop - GANTT_HEADER_HEIGHT)
  const bodyBottom = bodyTop + height
  const first = Math.floor(bodyTop / GANTT_ROW_HEIGHT)
  const last = Math.ceil(bodyBottom / GANTT_ROW_HEIGHT)
  return {
    start: Math.max(0, first - GANTT_OVERSCAN),
    end: Math.min(count, last + GANTT_OVERSCAN),
  }
}

/**
 * Choose header dates far enough apart to stay readable.
 * @param rangeStart - first day shown.
 * @param rangeEnd - last day shown.
 * @param dayWidth - day width in pixels. Zero or negative uses one pixel.
 * @returns the days to label, including both ends when the step misses the last day.
 */
export function dayTicks(rangeStart: number, rangeEnd: number, dayWidth: number): number[] {
  if (rangeEnd < rangeStart) return []
  const step = Math.max(1, Math.ceil(64 / Math.max(dayWidth, 1)))
  const ticks: number[] = []
  let last = rangeStart - 1
  for (let day = rangeStart; day <= rangeEnd; day += step) {
    ticks.push(day)
    last = day
  }
  if (last !== rangeEnd) ticks.push(rangeEnd)
  return ticks
}

/**
 * Place a bar on the day scale. A reversed interval still draws one day.
 * @param start - first inclusive day.
 * @param due - last inclusive day.
 * @param rangeStart - first day of the scale.
 * @param dayWidth - day width in pixels.
 * @returns the bar's x offset from the scale origin and its width.
 */
export function barFrame(start: number, due: number, rangeStart: number, dayWidth: number): GanttBarFrame {
  const span = Math.max(1, due - start + 1)
  return { x: (start - rangeStart) * dayWidth, width: span * dayWidth }
}

/**
 * Vertical center of a row in the schedule.
 * @param index - zero-based row index.
 * @returns the center in pixels from the top of the canvas.
 */
export function rowCenter(index: number): number {
  return GANTT_HEADER_HEIGHT + index * GANTT_ROW_HEIGHT + GANTT_ROW_HEIGHT / 2
}

/**
 * Scroll a schedule so the today marker sits near the horizontal center.
 * @param node - schedule element, or null before it is mounted.
 * @param today - today day number.
 * @param rangeStart - first day of the scale.
 * @param dayWidth - day width in pixels.
 */
export function todayScroll(node: HTMLElement | null, today: number, rangeStart: number, dayWidth: number): void {
  if (node === null) return
  const x = GANTT_LABEL_WIDTH + (today - rangeStart) * dayWidth
  node.scrollLeft = Math.max(0, x - node.clientWidth / 2)
}

/**
 * Build a clean curve from middle-right of the blocker bar to middle-left of the blocked bar.
 * Forward links bend in the horizontal gap between bars; backward links route through the inter-row lane
 * so lines never cut diagonally through task bars.
 * @param x1 - blocker end x.
 * @param y1 - blocker center y.
 * @param x2 - blocked start x.
 * @param y2 - blocked center y.
 * @returns an SVG path.
 */
export function linkCurve(x1: number, y1: number, x2: number, y2: number): string {
  if (x2 >= x1) {
    const bend = Math.max(12, (x2 - x1) / 2)
    return `M ${x1} ${y1} C ${x1 + bend} ${y1}, ${x2 - bend} ${y2}, ${x2} ${y2}`
  }
  const dir = y2 >= y1 ? 1 : -1
  const laneY = y1 + dir * (GANTT_ROW_HEIGHT / 2)
  const outX = x1 + 12
  const inX = x2 - 12
  return [
    `M ${x1} ${y1}`,
    `C ${outX} ${y1}, ${outX} ${laneY}, ${x1} ${laneY}`,
    `L ${x2} ${laneY}`,
    `C ${inX} ${laneY}, ${inX} ${y2}, ${x2} ${y2}`,
  ].join(' ')
}

const spanIndexes = new WeakMap<readonly GanttSpan[], ReadonlyMap<string, GanttSpan>>()

/**
 * Look up spans by id, building the lookup once per span list so a scroll tick does not rebuild it.
 * @param spans - dated bars; the list must not change after the first call.
 * @returns a map from bar id to span.
 */
function spanIndex(spans: readonly GanttSpan[]): ReadonlyMap<string, GanttSpan> {
  const cached = spanIndexes.get(spans)
  if (cached !== undefined) return cached
  const built = new Map(spans.map(span => [span.id, span]))
  spanIndexes.set(spans, built)
  return built
}

/**
 * Dependency curves that cross the rendered row range.
 * A missing end is omitted. A link whose two bars sit entirely above or below the range is omitted.
 * A link that crosses the range is kept so the visible segment stays on the full-height canvas.
 * @param spans - dated bars with their row indexes.
 * @param links - finish-to-start links, blocker then blocked.
 * @param range - rendered row index range.
 * @param rangeStart - first day of the scale.
 * @param dayWidth - day width in pixels.
 * @returns one path per link that intersects the range. Both ends critical marks the curve critical.
 */
export function linkPaths(
  spans: readonly GanttSpan[],
  links: readonly { readonly fromId: string; readonly toId: string }[],
  range: GanttWindow,
  rangeStart: number,
  dayWidth: number,
): GanttLinkPath[] {
  const byId = spanIndex(spans)
  const paths: GanttLinkPath[] = []
  const top = GANTT_HEADER_HEIGHT + range.start * GANTT_ROW_HEIGHT
  const bottom = GANTT_HEADER_HEIGHT + range.end * GANTT_ROW_HEIGHT
  const clipY = (y: number): number => {
    if (y < top) return top
    if (y > bottom) return bottom
    return y
  }
  for (const link of links) {
    const from = byId.get(link.fromId)
    const to = byId.get(link.toId)
    if (from === undefined || to === undefined) continue
    const first = Math.min(from.index, to.index)
    const last = Math.max(from.index, to.index)
    if (last < range.start || first >= range.end) continue
    const fromFrame = barFrame(from.start, from.due, rangeStart, dayWidth)
    const toFrame = barFrame(to.start, to.due, rangeStart, dayWidth)
    paths.push({
      fromId: from.id,
      toId: to.id,
      critical: from.critical && to.critical,
      d: linkCurve(
        GANTT_LABEL_WIDTH + fromFrame.x + fromFrame.width,
        clipY(rowCenter(from.index)),
        GANTT_LABEL_WIDTH + toFrame.x,
        clipY(rowCenter(to.index)),
      ),
    })
  }
  return paths
}
