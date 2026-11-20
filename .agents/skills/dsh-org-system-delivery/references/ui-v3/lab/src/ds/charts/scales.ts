/** Pure geometry helpers for the chart kit: scales, nice ticks, monotone cubic paths, arcs and stacking. */

/** A point in SVG user units. */
export type Pt = readonly [number, number]

/**
 * Map a domain interval onto a range interval.
 * @param d0 - domain start. @param d1 - domain end. @param r0 - range start. @param r1 - range end.
 * @returns a function mapping domain values to range values (range midpoint when the domain is empty).
 */
export function linear(d0: number, d1: number, r0: number, r1: number): (v: number) => number {
  const span = d1 - d0
  return (v) => (span === 0 ? (r0 + r1) / 2 : r0 + ((v - d0) / span) * (r1 - r0))
}

function niceStep(raw: number): number {
  const p = 10 ** Math.floor(Math.log10(raw))
  const f = raw / p
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * p
}

/**
 * Round a data extent outward to tick-aligned bounds.
 * @param min - data minimum. @param max - data maximum. @param count - target number of intervals.
 * @returns ticks with the rounded `min` and `max`.
 */
export function niceTicks(min: number, max: number, count = 4): { ticks: number[]; min: number; max: number } {
  if (max === min) { max = min + (min === 0 ? 1 : Math.abs(min) * 0.1) }
  const step = niceStep((max - min) / count)
  const lo = Math.floor(min / step) * step
  const hi = Math.ceil(max / step) * step
  const ticks: number[] = []
  for (let v = lo; v <= hi + step / 2; v += step) ticks.push(Math.round(v / step) * step)
  return { ticks, min: lo, max: hi }
}

const f = (n: number): string => (Math.round(n * 100) / 100).toString()

/**
 * Split a series with gaps into runs of consecutive defined points.
 * @param pts - points where `null` marks a missing value.
 * @returns runs of defined points.
 */
export function runs(pts: readonly (Pt | null)[]): Pt[][] {
  const out: Pt[][] = []
  let cur: Pt[] = []
  for (const p of pts) {
    if (p === null) { if (cur.length > 0) out.push(cur); cur = [] } else cur.push(p)
  }
  if (cur.length > 0) out.push(cur)
  return out
}

/**
 * Monotone cubic (Fritsch-Carlson) path through the points; never overshoots the data.
 * @param pts - points sorted by x. @param move - start with `M` (true) or continue the path with `L`.
 * @returns SVG path data.
 */
export function monotonePath(pts: readonly Pt[], move = true): string {
  const n = pts.length
  if (n === 0) return ''
  const first = pts[0] as Pt
  let d = `${move ? 'M' : 'L'}${f(first[0])} ${f(first[1])}`
  if (n === 1) return d
  const dx: number[] = []
  const m: number[] = []
  for (let i = 0; i < n - 1; i++) {
    const a = pts[i] as Pt
    const b = pts[i + 1] as Pt
    dx.push(b[0] - a[0])
    m.push(b[0] === a[0] ? 0 : (b[1] - a[1]) / (b[0] - a[0]))
  }
  const t: number[] = new Array<number>(n).fill(0)
  t[0] = m[0] as number
  t[n - 1] = m[n - 2] as number
  for (let i = 1; i < n - 1; i++) {
    const a = m[i - 1] as number
    const b = m[i] as number
    t[i] = a * b <= 0 ? 0 : (a + b) / 2
  }
  for (let i = 0; i < n - 1; i++) {
    const mi = m[i] as number
    if (mi === 0) { t[i] = 0; t[i + 1] = 0; continue }
    const a = (t[i] as number) / mi
    const b = (t[i + 1] as number) / mi
    const s = a * a + b * b
    if (s > 9) { const tau = 3 / Math.sqrt(s); t[i] = tau * a * mi; t[i + 1] = tau * b * mi }
  }
  for (let i = 0; i < n - 1; i++) {
    const a = pts[i] as Pt
    const b = pts[i + 1] as Pt
    const h = (dx[i] as number) / 3
    d += `C${f(a[0] + h)} ${f(a[1] + (t[i] as number) * h)} ${f(b[0] - h)} ${f(b[1] - (t[i + 1] as number) * h)} ${f(b[0])} ${f(b[1])}`
  }
  return d
}

/**
 * Straight-segment path (used for the `linear` curve option).
 * @param pts - points. @param move - start with `M` or `L`.
 * @returns SVG path data.
 */
export function linearPath(pts: readonly Pt[], move = true): string {
  return pts.map((p, i) => `${i === 0 && move ? 'M' : 'L'}${f(p[0])} ${f(p[1])}`).join('')
}

/** Curve interpolation choices shared by the series charts. */
export type Curve = 'monotone' | 'linear'

/**
 * Path for the chosen curve type.
 * @param pts - points. @param curve - interpolation. @param move - start with `M` or continue with `L`.
 * @returns SVG path data.
 */
export function curvePath(pts: readonly Pt[], curve: Curve, move = true): string {
  return curve === 'linear' ? linearPath(pts, move) : monotonePath(pts, move)
}

/**
 * Closed band path between an upper and a lower edge.
 * @param upper - upper edge points. @param lower - lower edge points, same x order. @param curve - interpolation.
 * @returns SVG path data.
 */
export function bandPath(upper: readonly Pt[], lower: readonly Pt[], curve: Curve): string {
  return `${curvePath(upper, curve)}${curvePath([...lower].reverse(), curve, false)}Z`
}

/**
 * Point on a circle; angle 0 points up and grows clockwise.
 * @param cx - centre x. @param cy - centre y. @param r - radius. @param a - angle in radians.
 * @returns the point.
 */
export function polar(cx: number, cy: number, r: number, a: number): Pt {
  return [cx + r * Math.sin(a), cy - r * Math.cos(a)]
}

/**
 * Circular arc path (stroke it; do not fill).
 * @param cx - centre x. @param cy - centre y. @param r - radius. @param a0 - start angle. @param a1 - end angle (radians, clockwise from top).
 * @returns SVG path data.
 */
export function arcPath(cx: number, cy: number, r: number, a0: number, a1: number): string {
  const s = polar(cx, cy, r, a0)
  const e = polar(cx, cy, r, a1)
  const large = Math.abs(a1 - a0) > Math.PI ? 1 : 0
  return `M${f(s[0])} ${f(s[1])}A${f(r)} ${f(r)} 0 ${large} ${a1 >= a0 ? 1 : 0} ${f(e[0])} ${f(e[1])}`
}

/**
 * Cumulative stacks: for every category, each series spans `[y0, y1]` above the previous ones. `null` counts as 0.
 * @param rows - one array of values per series, equal length.
 * @returns per series, per category `[y0, y1]`.
 */
export function stack(rows: readonly (readonly (number | null)[])[]): (readonly [number, number])[][] {
  const n = rows[0]?.length ?? 0
  const acc: number[] = new Array<number>(n).fill(0)
  return rows.map((row) => row.map((v, i) => { const y0 = acc[i] as number; const y1 = y0 + (v ?? 0); acc[i] = y1; return [y0, y1] as const }))
}

/**
 * Rectangle path with only the top corners rounded (bar tops).
 * @param x - left. @param y - top. @param w - width. @param h - height. @param r - radius (clamped to half the width and the height).
 * @param edge - which edge is rounded: `top` for vertical bars, `right` for horizontal bars.
 * @returns SVG path data.
 */
export function roundedBar(x: number, y: number, w: number, h: number, r: number, edge: 'top' | 'right' = 'top'): string {
  if (w <= 0 || h <= 0) return ''
  if (edge === 'top') {
    const rr = Math.min(r, w / 2, h)
    return `M${f(x)} ${f(y + h)}V${f(y + rr)}Q${f(x)} ${f(y)} ${f(x + rr)} ${f(y)}H${f(x + w - rr)}Q${f(x + w)} ${f(y)} ${f(x + w)} ${f(y + rr)}V${f(y + h)}Z`
  }
  const rr = Math.min(r, h / 2, w)
  return `M${f(x)} ${f(y)}H${f(x + w - rr)}Q${f(x + w)} ${f(y)} ${f(x + w)} ${f(y + rr)}V${f(y + h - rr)}Q${f(x + w)} ${f(y + h)} ${f(x + w - rr)} ${f(y + h)}H${f(x)}Z`
}

/**
 * Clip a label to a pixel budget with an ellipsis (about 6.2px per Latin glyph, 11px per CJK glyph at 11px type).
 * @param s - label. @param px - available width.
 * @returns the label or a shortened copy.
 */
export function fit(s: string, px: number): string {
  let w = 0
  let out = ''
  for (const ch of s) {
    const cw = /[⺀-鿿＀-￯]/.test(ch) ? 11 : 6.2
    if (w + cw > px - 8) return out + '…'
    w += cw
    out += ch
  }
  return s
}

/**
 * Estimated pixel width of a label at 11px type.
 * @param s - label.
 * @returns width in pixels.
 */
export function textWidth(s: string): number {
  let w = 0
  for (const ch of s) w += /[⺀-鿿＀-￯]/.test(ch) ? 11 : 6.2
  return w
}
