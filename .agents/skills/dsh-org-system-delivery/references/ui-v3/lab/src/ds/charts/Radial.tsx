/** DonutChart, RadialProgress and Gauge: stroked arcs with rounded caps. */
import { useId, useState, type KeyboardEvent, type ReactNode } from 'react'
import { useFormat, useT } from '../../i18n/index.ts'
import { cx } from '../cx.ts'
import { ChartShell } from './Frame.tsx'
import { useHidden } from './hooks.ts'
import { Legend } from './Legend.tsx'
import { seriesColor } from './palette.ts'
import { arcPath } from './scales.ts'
import type { ChartCommon, TooltipData, ValueFormat } from './types.ts'
import css from './charts.module.css'

/** One donut slice. */
export interface DonutDatum { id: string; label: string; value: number; color?: string | undefined }

/** Props of {@link DonutChart}. */
export interface DonutChartProps extends ChartCommon {
  data: readonly DonutDatum[]
  format?: ValueFormat | undefined
  /** Largest diameter in pixels. */
  size?: number | undefined
  thickness?: number | undefined
  /** Gap between slices in pixels. */
  gap?: number | undefined
  /** Caption under the centre value; defaults to "Total". */
  centerLabel?: string | undefined
  /** Replaces the centre value (default: the formatted total). */
  centerValue?: string | undefined
  /** `list` rows with value and share (default), `chips`, or none. */
  legend?: 'list' | 'chips' | false | undefined
  hiddenIds?: readonly string[] | undefined
  onHiddenChange?: ((next: string[]) => void) | undefined
}

const TAU = Math.PI * 2

/** Donut chart with rounded slice caps, a centre total and hover expansion; legend rows toggle slices. */
export function DonutChart({ data, format, size = 200, thickness = 18, gap = 4, centerLabel, centerValue, legend = 'list', hiddenIds, onHiddenChange, ariaLabel, className, loading, emptyLabel }: DonutChartProps) {
  const t = useT()
  const f = useFormat()
  const fmt = format ?? ((v: number) => f.num(v, { maximumFractionDigits: 2 }))
  const { hidden, toggle } = useHidden(data.map((d) => d.id), hiddenIds, onHiddenChange)
  const [active, setActive] = useState<number | null>(null)
  const items = data.map((d, i) => ({ ...d, color: seriesColor(i, d.color) }))
  const shown = items.filter((d) => !hidden.has(d.id) && d.value > 0)
  const total = shown.reduce((a, d) => a + d.value, 0)
  const pct = (v: number): string => f.num(total === 0 ? 0 : v / total, { style: 'percent', maximumFractionDigits: 0 })
  const move = (i: number | null): void => { setActive(i === null ? null : (i + shown.length) % shown.length) }
  const onKey = (e: KeyboardEvent<HTMLDivElement>): void => {
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') { e.preventDefault(); move((active ?? -1) + 1) }
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') { e.preventDefault(); move((active ?? 0) - 1) }
    else if (e.key === 'Escape') move(null)
  }
  const summary = ariaLabel ?? t('charts.summary', { kind: t('charts.kind.donut'), points: shown.length, series: shown.map((d) => `${d.label} ${fmt(d.value)} (${pct(d.value)})`).join('; ') })
  const act = active === null ? undefined : shown[active]
  const D = size
  const geo = (W: number) => {
    const d = Math.min(W, D)
    const r = (d - thickness) / 2 - 2
    return { d, r, cx: W / 2, cy: d / 2 }
  }
  const tipFor = (W: number): TooltipData | null => {
    if (active === null || act === undefined) return null
    const g = geo(W)
    let a0 = 0
    for (let i = 0; i < active; i++) a0 += ((shown[i] as { value: number }).value / total) * TAU
    const mid = a0 + (act.value / total) * TAU / 2
    return { x: g.cx + (g.r + thickness / 2) * Math.sin(mid), y: g.cy - (g.r + thickness / 2) * Math.cos(mid), title: act.label, rows: [{ label: pct(act.value), value: fmt(act.value), color: act.color }] }
  }
  const render = (W: number) => {
    const g = geo(W)
    const inset = (thickness + gap) / g.r
    let a = 0
    return (
      <svg className={css.svg} width={W} height={g.d} viewBox={`0 0 ${W} ${g.d}`} aria-hidden="true" onPointerLeave={() => { move(null) }}>
        <circle cx={g.cx} cy={g.cy} r={g.r} fill="none" className={css.track} strokeWidth={thickness} />
        {shown.map((d, i) => {
          const span = (d.value / total) * TAU
          const a0 = a
          a += span
          const solo = shown.length === 1
          const ins = solo ? 0 : Math.min(inset, span * 0.7)
          const s0 = a0 + ins / 2
          const s1 = a0 + span - ins / 2
          const dim = active !== null && active !== i
          const common = { fill: 'none', stroke: d.color, strokeWidth: active === i ? thickness + 4 : thickness, strokeLinecap: 'round' as const, className: cx(css.draw, css.seg, dim && css.dim), style: { '--i': i } as React.CSSProperties, pathLength: 1, onPointerEnter: () => { setActive(i) } }
          return solo
            ? <circle key={d.id} cx={g.cx} cy={g.cy} r={g.r} {...common} strokeLinecap="butt" pathLength={1} />
            : <path key={d.id} d={arcPath(g.cx, g.cy, g.r, s0, s1)} {...common} />
        })}
        <text className={css.centerValue} x={g.cx} y={g.cy - 2} textAnchor="middle">{act !== undefined ? fmt(act.value) : (centerValue ?? fmt(total))}</text>
        <text className={css.centerLabel} x={g.cx} y={g.cy + 16} textAnchor="middle">{act !== undefined ? act.label : (centerLabel ?? t('charts.total'))}</text>
      </svg>
    )
  }
  const legendNode = legend === false ? undefined : legend === 'chips'
    ? <Legend items={items.map((d) => ({ id: d.id, label: d.label, color: d.color }))} hidden={hidden} onToggle={toggle} align="center" />
    : (
      <ul className={css.donutList}>
        {items.map((d) => {
          const off = hidden.has(d.id)
          const idx = shown.findIndex((s) => s.id === d.id)
          return (
            <li key={d.id}>
              <button type="button" className={cx(css.donutRow, off && css.chipOff, active !== null && idx === active && css.rowActive)} aria-pressed={!off} onClick={() => { toggle(d.id) }} onPointerEnter={() => { if (idx >= 0) setActive(idx) }} onPointerLeave={() => { setActive(null) }}>
                <i className={css.swatch} style={{ '--c': d.color } as React.CSSProperties} />
                <span className={css.rowLabel}>{d.label}</span>
                <b>{fmt(d.value)}</b>
                <span className={css.rowPct}>{off ? '—' : pct(d.value)}</span>
              </button>
            </li>
          )
        })}
      </ul>
    )
  return (
    <ChartShell height={Math.min(D, 400)} ariaLabel={summary} loading={loading} empty={items.length === 0 || total === 0} emptyLabel={emptyLabel} className={cx(css.donut, className)}
      onKey={onKey} onFocusPlot={() => { move(0) }} onBlurPlot={() => { move(null) }} tip={tipFor} live={act === undefined ? undefined : `${act.label}: ${fmt(act.value)}, ${pct(act.value)}`}
      legend={legendNode} legendPosition="bottom"
      table={{ caption: summary, head: [t('charts.category'), t('charts.value'), t('charts.share')], rows: items.map((d) => [d.label, fmt(d.value), pct(d.value)]) }}>
      {render}
    </ChartShell>
  )
}

/** Props of {@link RadialProgress} and {@link Gauge}. */
export interface RadialProps {
  value: number
  max?: number | undefined
  /** Gradient start and end: categorical names or CSS colours. */
  from?: string | undefined
  to?: string | undefined
  size?: number | undefined
  thickness?: number | undefined
  /** Centre text; defaults to the percentage. */
  label?: ReactNode
  caption?: ReactNode
  format?: ValueFormat | undefined
  className?: string | undefined
  ariaLabel?: string | undefined
}

function Arc({ value, max = 100, from = 'indigo', to = 'violet', size = 120, thickness = 10, label, caption, format, className, ariaLabel, sweep, kind }: RadialProps & { sweep: number; kind: 'radial' | 'gauge' }) {
  const gid = useId().replace(/:/g, '')
  const t = useT()
  const f = useFormat()
  const ratio = Math.max(0, Math.min(1, max === 0 ? 0 : value / max))
  const r = (size - thickness) / 2 - 1
  const a0 = -sweep / 2
  const a1 = sweep / 2
  const cy = size / 2
  const h = kind === 'gauge' ? cy + r * 0.5 + thickness : size
  const text = format?.(value) ?? f.num(ratio, { style: 'percent', maximumFractionDigits: 0 })
  const aria = ariaLabel ?? `${t(`charts.kind.${kind}`)}: ${text}`
  return (
    <div className={cx(css.root, css.radial, className)} style={{ width: size }} role="meter" aria-valuenow={value} aria-valuemin={0} aria-valuemax={max} aria-label={aria}>
      <svg className={css.svg} width={size} height={h} viewBox={`0 0 ${size} ${h}`} aria-hidden="true">
        <defs><linearGradient id={gid} gradientUnits="userSpaceOnUse" x1="0" y1="0" x2={size} y2="0"><stop offset="0" stopColor={seriesColor(0, from)} /><stop offset="1" stopColor={seriesColor(1, to)} /></linearGradient></defs>
        <path d={arcPath(size / 2, cy, r, a0, a1)} fill="none" className={css.track} strokeWidth={thickness} strokeLinecap="round" />
        {ratio > 0 && <path className={css.draw} pathLength={1} d={arcPath(size / 2, cy, r, a0, a0 + (a1 - a0) * ratio)} fill="none" stroke={`url(#${gid})`} strokeWidth={thickness} strokeLinecap="round" />}
        <text className={css.centerValue} x={size / 2} y={kind === 'gauge' ? cy - 2 : caption === undefined ? cy + 8 : cy - 1} textAnchor="middle">{label ?? text}</text>
        {caption !== undefined && <text className={css.centerLabel} x={size / 2} y={kind === 'gauge' ? cy + 16 : cy + 17} textAnchor="middle">{caption}</text>}
      </svg>
    </div>
  )
}

/** Full-circle progress ring with a gradient arc and rounded caps. */
export function RadialProgress(props: RadialProps) { return <Arc {...props} sweep={TAU - 0.0001} kind="radial" /> }

/** Gauge: 240 degree gradient arc with the value in the middle. */
export function Gauge(props: RadialProps) { return <Arc {...props} sweep={(TAU * 2) / 3} kind="gauge" /> }
