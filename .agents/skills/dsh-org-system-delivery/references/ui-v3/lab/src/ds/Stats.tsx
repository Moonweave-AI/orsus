/** StatStrip, Sparkline, ProgressBar, ProgressRing. */
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { cx } from './cx.ts'
import { IconArrowDown, IconArrowUp } from './icons.tsx'
import { useDsLabels } from './labels.tsx'
import css from './Stats.module.css'

/** Monotone cubic path through points (no overshoot), as an SVG `d` string. */
function smooth(pts: readonly (readonly [number, number])[]): string {
  const n = pts.length
  const dx: number[] = [], m: number[] = [], t: number[] = []
  for (let i = 0; i < n - 1; i++) { dx[i] = pts[i + 1]![0] - pts[i]![0]; m[i] = (pts[i + 1]![1] - pts[i]![1]) / (dx[i] || 1) }
  t[0] = m[0]!; t[n - 1] = m[n - 2]!
  for (let i = 1; i < n - 1; i++) t[i] = m[i - 1]! * m[i]! <= 0 ? 0 : (m[i - 1]! + m[i]!) / 2
  let d = `M${pts[0]![0].toFixed(1)} ${pts[0]![1].toFixed(1)}`
  for (let i = 0; i < n - 1; i++) {
    const h = dx[i]! / 3
    d += ` C${(pts[i]![0] + h).toFixed(1)} ${(pts[i]![1] + t[i]! * h).toFixed(1)} ${(pts[i + 1]![0] - h).toFixed(1)} ${(pts[i + 1]![1] - t[i + 1]! * h).toFixed(1)} ${pts[i + 1]![0].toFixed(1)} ${pts[i + 1]![1].toFixed(1)}`
  }
  return d
}

/** Smooth trend line with a gradient area fill (24% to 0) and an end dot. Decorative: pair with text. */
export function Sparkline({ data, width = 64, height = 24, tone = 'accent', fill = true, className }: { data: readonly number[]; width?: number; height?: number; tone?: 'accent' | 'good' | 'bad' | 'neutral'; fill?: boolean; className?: string | undefined }) {
  const id = useId()
  if (data.length < 2) return null
  const min = Math.min(...data)
  const max = Math.max(...data)
  const span = max - min || 1
  const pad = 3
  const pts = data.map((v, i) => [pad + (i / (data.length - 1)) * (width - pad * 2), pad + (1 - (v - min) / span) * (height - pad * 2)] as const)
  const line = smooth(pts)
  const area = `${line} L${pts.at(-1)?.[0].toFixed(1)} ${height} L${pts[0]?.[0].toFixed(1)} ${height} Z`
  const end = pts.at(-1) as readonly [number, number]
  return (
    <svg className={cx(css.spark, css[`t_${tone}`], className)} width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
      <defs><linearGradient id={id} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="currentColor" stopOpacity="0.24" /><stop offset="1" stopColor="currentColor" stopOpacity="0" /></linearGradient></defs>
      {fill && <path d={area} fill={`url(#${id})`} />}
      <path d={line} fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx={end[0]} cy={end[1]} r="3.4" fill="currentColor" fillOpacity="0.18" />
      <circle cx={end[0]} cy={end[1]} r="2" fill="currentColor" />
    </svg>
  )
}

/** Animate from 0 (or the previous value) to `value` over `ms` with ease-out; reduced motion jumps immediately. */
export function useCountUp(value: number, ms = 600): number {
  const [shown, setShown] = useState(value)
  const from = useRef(0)
  const first = useRef(true)
  useEffect(() => {
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const start = first.current ? 0 : from.current
    first.current = false
    if (reduce || start === value) { setShown(value); from.current = value; return undefined }
    let raf = 0
    const t0 = performance.now()
    const tick = (now: number) => {
      const k = Math.min(1, (now - t0) / ms)
      const e = 1 - (1 - k) ** 3
      const v = start + (value - start) * e
      from.current = v
      setShown(v)
      if (k < 1) raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => { cancelAnimationFrame(raf) }
  }, [value, ms])
  return shown
}

/**
 * Tabular number that counts up to `value` (600ms). Use for KPIs and totals.
 * @param props.format - turns the animated number into text (default: locale grouping, `decimals` places).
 * @param props.hero - 40/44 hero size instead of 30/36.
 */
export function Stat({ value, unit, decimals = 0, format, hero = false, className }: { value: number; unit?: string; decimals?: number; format?: (n: number) => string; hero?: boolean; className?: string }) {
  const n = useCountUp(value)
  const text = format !== undefined ? format(n) : n.toLocaleString(document.documentElement.lang || 'en', { minimumFractionDigits: decimals, maximumFractionDigits: decimals })
  return (
    <span className={cx(css.stat, hero && css.hero, className)}>
      <span className={css.statValue} aria-label={format !== undefined ? format(value) : value.toLocaleString(document.documentElement.lang || 'en', { minimumFractionDigits: decimals, maximumFractionDigits: decimals })}><span aria-hidden="true">{text}</span></span>
      {unit !== undefined && <span className={css.unit}>{unit}</span>}
    </span>
  )
}

/** Delta badge: tone is what the change MEANS (good green / bad rose), direction is the arrow. */
export function Delta({ text, tone = 'neutral', direction }: { text: string; tone?: 'good' | 'bad' | 'neutral'; direction?: 'up' | 'down' }) {
  return (
    <span className={css.delta} data-tone={tone}>
      {direction === 'up' && <IconArrowUp size={12} />}
      {direction === 'down' && <IconArrowDown size={12} />}
      {text}
    </span>
  )
}

/**
 * KPI card shell: label, big tabular value (count-up when numeric), unit, delta, comparison text and a `chart` slot
 * (Sparkline, a bar chart, a ring) at the bottom or trailing edge.
 * @param props.value - number (animated) or node.
 * @param props.chart - chart node rendered under the figures; `chartPlacement="end"` puts it beside them.
 * @param props.icon - optional 28px tile before the label.
 */
export function KpiCard({ label, value, unit, decimals, format, delta, comparison, chart, chartPlacement = 'bottom', icon, hero = false, onClick, className }: {
  label: string
  value: number | ReactNode
  unit?: string
  decimals?: number
  format?: (n: number) => string
  delta?: { text: string; tone: 'good' | 'bad' | 'neutral'; direction?: 'up' | 'down' }
  comparison?: string
  chart?: ReactNode
  chartPlacement?: 'bottom' | 'end'
  icon?: ReactNode
  hero?: boolean
  onClick?: () => void
  className?: string
}) {
  const interactive = onClick !== undefined
  const figures = (
    <div className={css.kpiFigures}>
      <div className={css.kpiValueRow}>
        {typeof value === 'number'
          ? <Stat value={value} {...(unit !== undefined && { unit })} {...(decimals !== undefined && { decimals })} {...(format !== undefined && { format })} hero={hero} />
          : <span className={cx(css.stat, hero && css.hero)}><span className={css.statValue}>{value}</span>{unit !== undefined && <span className={css.unit}>{unit}</span>}</span>}
      </div>
      {(delta !== undefined || comparison !== undefined) && (
        <div className={css.kpiFoot}>
          {delta !== undefined && <Delta {...delta} />}
          {comparison !== undefined && <span className={css.comparison}>{comparison}</span>}
        </div>
      )}
    </div>
  )
  return (
    <div className={cx(css.kpi, interactive && css.kpiClickable, className)} role={interactive ? 'button' : undefined} tabIndex={interactive ? 0 : undefined} onClick={onClick}
      onKeyDown={interactive ? e => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); onClick() } } : undefined}>
      <div className={css.kpiHead}>
        {icon !== undefined && <span className={css.kpiIcon} aria-hidden="true">{icon}</span>}
        <span className={css.kpiLabel}>{label}</span>
      </div>
      {chart !== undefined && chartPlacement === 'end'
        ? <div className={css.kpiSplit}>{figures}<div className={css.kpiChartEnd}>{chart}</div></div>
        : <>{figures}{chart !== undefined && <div className={css.kpiChart}>{chart}</div>}</>}
    </div>
  )
}

/** One StatStrip cell. `delta.tone` is good / bad (what the change means), not up / down. */
export interface StatItem {
  label: string
  value: ReactNode
  unit?: string
  delta?: { text: string; tone: 'good' | 'bad' | 'neutral'; direction?: 'up' | 'down' }
  spark?: readonly number[]
}

/** Plain row of 2 to 4 KPI stats (no boxes): label 12, value 28/32 tabular, optional unit, delta chip and sparkline. */
export function StatStrip({ items, className }: { items: readonly StatItem[]; className?: string }) {
  return (
    <div className={cx(css.strip, className)} role="list">
      {items.map((item, i) => (
        <div className={css.cell} role="listitem" key={i}>
          <div className={css.label}>{item.label}</div>
          <div className={css.valueRow}>
            <span className={css.value}>{item.value}</span>
            {item.unit !== undefined && <span className={css.unit}>{item.unit}</span>}
          </div>
          {(item.delta !== undefined || item.spark !== undefined) && (
            <div className={css.foot}>
              {item.delta !== undefined && (
                <span className={css.delta} data-tone={item.delta.tone}>
                  {item.delta.direction === 'up' && <IconArrowUp size={12} />}
                  {item.delta.direction === 'down' && <IconArrowDown size={12} />}
                  {item.delta.text}
                </span>
              )}
              {item.spark !== undefined && <Sparkline data={item.spark} tone={item.delta?.tone === 'bad' ? 'bad' : item.delta?.tone === 'good' ? 'good' : 'accent'} className={css.sparkEnd} />}
            </div>
          )}
        </div>
      ))}
    </div>
  )
}

/** Horizontal bar (value 0 to 100) on a sunken 6px track. */
export function ProgressBar({ value, tone = 'accent', label, className }: { value: number; tone?: 'accent' | 'success' | 'warn' | 'danger' | 'agent' | 'neutral'; label?: string; className?: string }) {
  const labels = useDsLabels()
  const v = Math.max(0, Math.min(100, value))
  return (
    <div className={cx(css.bar, className)} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(v)} aria-label={label ?? labels.progress} data-tone={tone}>
      <span className={css.barFill} style={{ width: `${v}%` }} />
    </div>
  )
}

/** Circular progress (value 0 to 100); `children` render in the center. */
export function ProgressRing({ value, size = 40, stroke = 4, tone = 'accent', label, children }: { value: number; size?: number; stroke?: number; tone?: 'accent' | 'success' | 'warn' | 'danger' | 'agent'; label?: string; children?: ReactNode }) {
  const labels = useDsLabels()
  const v = Math.max(0, Math.min(100, value))
  const r = (size - stroke) / 2
  const c = 2 * Math.PI * r
  return (
    <span className={css.ring} style={{ width: size, height: size }} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(v)} aria-label={label ?? labels.progress} data-tone={tone}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
        <circle className={css.ringTrack} cx={size / 2} cy={size / 2} r={r} fill="none" strokeWidth={stroke} />
        <circle className={css.ringFill} cx={size / 2} cy={size / 2} r={r} fill="none" strokeWidth={stroke} strokeLinecap="round" strokeDasharray={c} strokeDashoffset={c * (1 - v / 100)} transform={`rotate(-90 ${size / 2} ${size / 2})`} />
      </svg>
      {children !== undefined && <span className={css.ringCenter}>{children}</span>}
    </span>
  )
}
