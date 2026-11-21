/** RadarChart: scorecards on 3 or more axes, multi-series, dashed rings, axis hover and arrow-key navigation. */
import { useState, type KeyboardEvent } from 'react'
import { useFormat, useT } from '../../i18n/index.ts'
import { ChartShell } from './Frame.tsx'
import { useHidden } from './hooks.ts'
import { Legend } from './Legend.tsx'
import { seriesColor } from './palette.ts'
import { fit, polar } from './scales.ts'
import type { ChartCommon, ValueFormat } from './types.ts'
import css from './charts.module.css'

/** One radar axis. */
export interface RadarAxis { id: string; label: string; /** Axis maximum; defaults to the chart `max`. */ max?: number | undefined }
/** One radar series with a value per axis, in axis order. */
export interface RadarSeries { id: string; label: string; values: readonly number[]; color?: string | undefined; dashed?: boolean | undefined }

/** Props of {@link RadarChart}. */
export interface RadarChartProps extends ChartCommon {
  axes: readonly RadarAxis[]
  series: readonly RadarSeries[]
  /** Default axis maximum. */
  max?: number | undefined
  rings?: number | undefined
  format?: ValueFormat | undefined
  legend?: boolean | undefined
  hiddenIds?: readonly string[] | undefined
  onHiddenChange?: ((next: string[]) => void) | undefined
}

const CJK = /[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef]/
const textW = (v: string): number => [...v].reduce((n, ch) => n + (CJK.test(ch) ? 12 : 6.4), 0)

/** Split an axis label into at most two lines that fit `room` px; the second line is ellipsized when still too long. */
function wrapLabel(label: string, room: number): string[] {
  if (textW(label) <= room) return [label]
  const chars = [...label]
  const words = label.split(' ')
  let first = ''
  if (words.length > 1) {
    for (const w of words) { const next = first === '' ? w : `${first} ${w}`; if (first !== '' && textW(next) > room) break; first = next }
  } else {
    for (const ch of chars) { if (textW(first + ch) > room) break; first += ch }
  }
  if (first === '') first = chars[0] ?? ''
  return [first, fit(label.slice(first.length).trim(), room)]
}

/** Radar (spider) chart. */
export function RadarChart({ axes, series, max = 5, rings = 4, format, legend = true, hiddenIds, onHiddenChange, height = 300, ariaLabel, className, loading, emptyLabel }: RadarChartProps) {
  const t = useT()
  const f = useFormat()
  const fmt = format ?? ((v: number) => f.num(v, { maximumFractionDigits: 1 }))
  const { hidden, toggle } = useHidden(series.map((s) => s.id), hiddenIds, onHiddenChange)
  const [active, setActive] = useState<number | null>(null)
  const all = series.map((s, i) => ({ ...s, color: seriesColor(i, s.color) }))
  const visible = all.filter((s) => !hidden.has(s.id))
  const n = axes.length
  const summary = ariaLabel ?? t('charts.summary', { kind: t('charts.kind.radar'), points: n, series: all.map((s) => `${s.label}: ${axes.map((a, i) => `${a.label} ${fmt(s.values[i] ?? 0)}`).join(', ')}`).join('; ') })
  const onKey = (e: KeyboardEvent<HTMLDivElement>): void => {
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => ((a ?? -1) + 1) % n) }
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => ((a ?? 0) - 1 + n) % n) }
    else if (e.key === 'Escape') setActive(null)
  }
  const geo = (W: number) => {
    const labelPad = Math.min(84, W * 0.22)
    const r = Math.max(20, Math.min(W / 2 - labelPad, height / 2 - 26))
    return { r, cx: W / 2, cy: height / 2, labelPad }
  }
  const ang = (i: number): number => (i / n) * Math.PI * 2
  const val = (s: { values: readonly number[] }, i: number): number => Math.max(0, Math.min(1, (s.values[i] ?? 0) / ((axes[i] as RadarAxis).max ?? max)))
  return (
    <ChartShell height={height} ariaLabel={summary} loading={loading} empty={n < 3 || series.length === 0} emptyLabel={emptyLabel} className={className}
      onKey={onKey} onFocusPlot={() => { setActive(0) }} onBlurPlot={() => { setActive(null) }} onLeave={() => { setActive(null) }}
      live={active === null ? undefined : `${axes[active]?.label ?? ''}: ${visible.map((s) => `${s.label} ${fmt(s.values[active] ?? 0)}`).join(', ')}`}
      tip={(W) => {
        if (active === null) return null
        const g = geo(W)
        const p = polar(g.cx, g.cy, g.r, ang(active))
        return { x: p[0], y: p[1], title: (axes[active] as RadarAxis).label, rows: visible.map((s) => ({ label: s.label, value: fmt(s.values[active] ?? 0), color: s.color, dashed: s.dashed })) }
      }}
      legend={legend && all.length > 1 ? <Legend items={all.map((s) => ({ id: s.id, label: s.label, color: s.color, dashed: s.dashed }))} hidden={hidden} onToggle={toggle} align="center" /> : undefined}
      table={{ caption: summary, head: [t('charts.category'), ...all.map((s) => s.label)], rows: axes.map((a, i) => [a.label, ...all.map((s) => fmt(s.values[i] ?? 0))]) }}>
      {(W) => {
        const g = geo(W)
        const poly = (k: number): string => axes.map((_, i) => polar(g.cx, g.cy, g.r * k, ang(i)).map((v) => v.toFixed(1)).join(',')).join(' ')
        return (
          <svg className={css.svg} width={W} height={height} viewBox={`0 0 ${W} ${height}`} aria-hidden="true"
            onPointerMove={(e) => {
              const rc = e.currentTarget.getBoundingClientRect()
              const a = Math.atan2(e.clientX - rc.left - g.cx, -(e.clientY - rc.top - g.cy))
              const norm = (a + Math.PI * 2) % (Math.PI * 2)
              setActive(Math.round(norm / (Math.PI * 2) * n) % n)
            }}>
            <g className={css.grid}>
              {Array.from({ length: rings }, (_, k) => <polygon key={k} points={poly((k + 1) / rings)} fill="none" className={k === rings - 1 ? css.base : undefined} />)}
              {axes.map((_, i) => { const p = polar(g.cx, g.cy, g.r, ang(i)); return <line key={i} x1={g.cx} y1={g.cy} x2={p[0]} y2={p[1]} className={active === i ? css.spokeOn : undefined} /> })}
            </g>
            <g className={css.axis}>
              {axes.map((a, i) => {
                const p = polar(g.cx, g.cy, g.r + 14, ang(i))
                const s = Math.sin(ang(i))
                const narrow = W < 300
                const mid = Math.abs(s) < 0.2 || (narrow && Math.abs(s) < 0.9)
                const low = narrow && Math.abs(s) >= 0.2 && p[1] > g.cy ? 6 : 0
                const room = Math.max(24, mid ? Math.min(p[0], W - p[0]) * 2 - 4 : (s > 0 ? W - p[0] : p[0]) - 2)
                const lines = wrapLabel(a.label, room)
                return (
                  <text key={a.id} x={p[0]} y={p[1] + low - (lines.length - 1) * 6.5} textAnchor={mid ? 'middle' : s > 0 ? 'start' : 'end'} dominantBaseline="central" className={active === i ? css.axisOn : undefined}>
                    {lines.map((l, k) => <tspan key={k} x={p[0]} dy={k === 0 ? 0 : 13}>{l}</tspan>)}
                  </text>
                )
              })}
            </g>
            {visible.map((s, si) => {
              const pts = axes.map((_, i) => polar(g.cx, g.cy, g.r * val(s, i), ang(i)))
              return (
                <g key={s.id} className={css.fadeIn} style={{ '--i': si } as React.CSSProperties}>
                  <polygon points={pts.map((p) => p.map((v) => v.toFixed(1)).join(',')).join(' ')} fill={s.color} fillOpacity={s.dashed === true ? 0 : 0.16} stroke={s.color} strokeWidth={s.dashed === true ? 1.5 : 2} strokeDasharray={s.dashed === true ? '5 4' : undefined} strokeLinejoin="round" />
                  {pts.map((p, i) => <circle key={i} className={css.dot} cx={p[0]} cy={p[1]} r={active === i ? 4.5 : 3} stroke={s.color} />)}
                </g>
              )
            })}
          </svg>
        )
      }}
    </ChartShell>
  )
}
