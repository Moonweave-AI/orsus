/** AreaChart and LineChart: smooth monotone curves, multi-series, stacking, dashed comparison series, crosshair and keyboard tooltip. */
import { useId, useState, type KeyboardEvent } from 'react'
import { ChartShell } from './Frame.tsx'
import { Legend } from './Legend.tsx'
import { useAxisFormat, useSeriesModel } from './model.ts'
import { bandPath, curvePath, linear, niceTicks, runs, stack, textWidth, type Curve, type Pt } from './scales.ts'
import type { ChartCommon, ChartSeries, TooltipData, ValueFormat } from './types.ts'
import css from './charts.module.css'

/** Props shared by {@link AreaChart} and {@link LineChart}. */
export interface SeriesChartProps extends ChartCommon {
  series: readonly ChartSeries[]
  /** One label per point, already formatted (for example with `useFormat().date`). */
  categories: readonly string[]
  /** Tooltip heading per point; defaults to the category label. */
  tooltipTitle?: ((index: number) => string) | undefined
  format?: ValueFormat | undefined
  axisFormat?: ValueFormat | undefined
  curve?: Curve | undefined
  /** Lower bound of the value axis: a number, or `auto` to fit the data. Area charts default to 0, line charts to `auto`. */
  yMin?: number | 'auto' | undefined
  yMax?: number | undefined
  /** Legend chips that toggle series: `bottom` (default), `top`, or `false`. */
  legend?: 'top' | 'bottom' | false | undefined
  hiddenIds?: readonly string[] | undefined
  onHiddenChange?: ((next: string[]) => void) | undefined
}

/** Area chart props: adds stacking. */
export interface AreaChartProps extends SeriesChartProps {
  /** Stack non-dashed series; dashed comparison series stay as overlay lines. */
  stacked?: boolean | undefined
}

const PAD = { t: 12, b: 26, r: 12 }

function Engine({ mode, stacked = false, series, categories, tooltipTitle, format, axisFormat, curve = 'monotone', yMin, yMax, legend = 'bottom', hiddenIds, onHiddenChange, height = 220, ariaLabel, className, loading, emptyLabel }: SeriesChartProps & { mode: 'area' | 'line'; stacked?: boolean | undefined }) {
  const gid = useId().replace(/:/g, '')
  const m = useSeriesModel({ series, categories, kind: mode, format, ariaLabel, hiddenIds, onHiddenChange })
  const axisFmt = useAxisFormat(axisFormat, format)
  const [active, setActive] = useState<number | null>(null)
  const n = categories.length

  const stackable = stacked ? m.visible.filter((s) => s.dashed !== true) : []
  const stackRows = stacked ? stack(stackable.map((s) => s.data)) : []
  const tops = new Map(stackable.map((s, i) => [s.id, stackRows[i] as readonly (readonly [number, number])[]]))

  let lo = Infinity
  let hi = -Infinity
  for (const s of m.visible) {
    const st = tops.get(s.id)
    s.data.forEach((v, i) => {
      const [a, b] = st !== undefined ? (st[i] as readonly [number, number]) : [v ?? Infinity, v ?? -Infinity]
      if (v === null && st === undefined) return
      lo = Math.min(lo, a); hi = Math.max(hi, b)
    })
  }
  if (!Number.isFinite(lo)) { lo = 0; hi = 1 }
  const floor = yMin ?? (mode === 'area' ? 0 : 'auto')
  const low = floor === 'auto' ? lo - (hi - lo) * 0.08 : Math.min(floor, lo)
  const nice = niceTicks(low, yMax ?? hi, 4)
  const domMin = floor === 'auto' ? nice.min : floor
  const domMax = yMax ?? nice.max
  const ticks = nice.ticks.filter((v) => v >= domMin - 1e-9 && v <= domMax + 1e-9)
  const padL = Math.max(28, Math.max(...ticks.map((v) => textWidth(axisFmt(v)))) + 14)

  const move = (i: number | null): void => { setActive(i === null ? null : Math.max(0, Math.min(n - 1, i))) }
  const onKey = (e: KeyboardEvent<HTMLDivElement>): void => {
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') { e.preventDefault(); move((active ?? -1) + 1) }
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') { e.preventDefault(); move((active ?? n) - 1) }
    else if (e.key === 'Home') { e.preventDefault(); move(0) }
    else if (e.key === 'End') { e.preventDefault(); move(n - 1) }
    else if (e.key === 'Escape') move(null)
  }

  const plotH = height - PAD.t - PAD.b
  const ys = (v: number): number => linear(domMin, domMax, PAD.t + plotH, PAD.t)(v)

  const geo = (W: number) => {
    const plotW = W - padL - PAD.r
    const x = (i: number): number => (n === 1 ? padL + plotW / 2 : padL + (i / (n - 1)) * plotW)
    const colW = n > 1 ? plotW / (n - 1) : plotW
    const lineOf = (s: (typeof m.visible)[number]): { pts: (Pt | null)[]; base: (Pt | null)[] } => {
      const st = tops.get(s.id)
      return {
        pts: s.data.map((v, i) => (st !== undefined ? ([x(i), ys((st[i] as readonly [number, number])[1])] as const) : v === null ? null : ([x(i), ys(v)] as const))),
        base: s.data.map((_, i) => (st !== undefined ? ([x(i), ys((st[i] as readonly [number, number])[0])] as const) : ([x(i), ys(domMin)] as const))),
      }
    }
    return { x, colW, lineOf }
  }

  const tipFor = (W: number): TooltipData | null => {
    if (active === null) return null
    const g = geo(W)
    const rows = m.visible.map((s) => ({ label: s.label, value: s.data[active] == null ? '—' : m.fmt(s.data[active] as number), color: s.color, dashed: s.dashed }))
    if (stacked) rows.reverse()
    const ycoords = m.visible.map((s) => g.lineOf(s).pts[active]).filter((p): p is Pt => p != null).map((p) => p[1])
    const out: TooltipData = { x: g.x(active), y: ycoords.length > 0 ? Math.min(...ycoords) : PAD.t, title: (tooltipTitle ?? ((k: number) => categories[k] as string))(active), rows }
    if (stacked && stackable.length > 1) {
      const total = stackable.reduce((a, s) => a + (s.data[active] ?? 0), 0)
      return { ...out, rows: [...rows, { label: m.t('charts.total'), value: m.fmt(total), muted: true }] }
    }
    return out
  }

  const render = (W: number) => {
    const g = geo(W)
    const labelW = Math.max(...categories.map((c) => textWidth(c))) + 16
    const step = Math.max(1, Math.ceil(labelW / g.colW))
    const near = (clientX: number, svg: SVGSVGElement): number => Math.max(0, Math.min(n - 1, Math.round((clientX - svg.getBoundingClientRect().left - padL) / g.colW)))
    return (
      <svg className={css.svg} width={W} height={height} viewBox={`0 0 ${W} ${height}`} onPointerMove={(e) => { move(near(e.clientX, e.currentTarget)) }} aria-hidden="true">
        <defs>
          {m.visible.map((s, i) => (
            <linearGradient key={s.id} id={`${gid}-${i}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor={s.color} stopOpacity={stacked ? 0.55 : 0.24} />
              <stop offset="1" stopColor={s.color} stopOpacity={stacked ? 0.12 : 0} />
            </linearGradient>
          ))}
        </defs>
        <g className={css.grid}>
          {ticks.map((v) => (
            <g key={v}>
              <line className={v === domMin ? css.base : undefined} x1={padL} x2={W - PAD.r} y1={ys(v)} y2={ys(v)} />
              <text x={padL - 8} y={ys(v)} textAnchor="end" dominantBaseline="central">{axisFmt(v)}</text>
            </g>
          ))}
        </g>
        <g className={css.axis}>
          {categories.map((c, i) => {
            if (i % step !== 0) return null
            const xi = g.x(i)
            const w = textWidth(c)
            const anchor = xi - w / 2 < 0 ? 'start' : xi + w / 2 > W ? 'end' : 'middle'
            return <text key={i} x={xi} y={height - 6} textAnchor={anchor}>{c}</text>
          })}
        </g>
        {active !== null && <line className={css.cross} x1={g.x(active)} x2={g.x(active)} y1={PAD.t} y2={PAD.t + plotH} />}
        {m.visible.map((s, si) => {
          const { pts, base } = g.lineOf(s)
          const segs = runs(pts)
          const segBase = runs(pts.map((p, i) => (p === null ? null : (base[i] as Pt))))
          const dashed = s.dashed === true
          return (
            <g key={s.id} style={{ '--i': si } as React.CSSProperties}>
              {mode === 'area' && !dashed && segs.map((seg, k) => <path key={k} className={css.fadeIn} d={bandPath(seg, segBase[k] as Pt[], curve)} fill={`url(#${gid}-${si})`} />)}
              {segs.map((seg, k) => (
                <path key={k} className={dashed ? css.fadeIn : css.draw} pathLength={dashed ? undefined : 1} d={curvePath(seg, curve)} fill="none" stroke={s.color} strokeWidth={dashed ? 1.5 : 2} strokeDasharray={dashed ? '5 4' : undefined} strokeLinecap="round" strokeLinejoin="round" />
              ))}
              {segs.filter((sg) => sg.length === 1).map((sg, k) => <circle key={k} cx={(sg[0] as Pt)[0]} cy={(sg[0] as Pt)[1]} r={3} fill={s.color} />)}
            </g>
          )
        })}
        {active !== null && m.visible.map((s) => {
          const p = g.lineOf(s).pts[active]
          return p == null ? null : <circle key={s.id} className={css.dot} cx={p[0]} cy={p[1]} r={4} stroke={s.color} />
        })}
      </svg>
    )
  }

  const liveText = active === null ? undefined : `${categories[active] ?? ''}: ${m.visible.map((s) => `${s.label} ${s.data[active] == null ? '—' : m.fmt(s.data[active] as number)}`).join(', ')}`

  return (
    <ChartShell
      height={height} ariaLabel={m.summary} loading={loading} empty={m.empty} emptyLabel={emptyLabel} className={className}
      onKey={onKey} onFocusPlot={() => { move(n - 1) }} onBlurPlot={() => { move(null) }} onLeave={() => { move(null) }}
      live={liveText} table={m.table} tip={tipFor}
      legend={legend === false || m.all.length < 2 ? undefined : <Legend items={m.legendItems} hidden={m.hidden} onToggle={m.toggle} />}
      legendPosition={legend === false ? undefined : legend}
    >
      {render}
    </ChartShell>
  )
}

/**
 * Area chart: smooth monotone curves with a 24% to 0 gradient fill, multi-series, optional stacking and dashed comparison series.
 * Hover shows a crosshair and a tooltip for the nearest point; the plot is a keyboard stop (arrow keys, Home, End, Escape).
 */
export function AreaChart(props: AreaChartProps) { return <Engine {...props} mode="area" /> }

/** Line chart: same behaviour as {@link AreaChart} without fills; the value axis fits the data by default. */
export function LineChart(props: SeriesChartProps) { return <Engine {...props} mode="line" /> }
