/** Sparkline: smooth monotone trend line with gradient fill, end dot and optional hover tooltip. */
import { useId, useState } from 'react'
import { useFormat } from '../../i18n/index.ts'
import { cx } from '../cx.ts'
import { FloatingTooltip } from './Frame.tsx'
import { useSize } from './hooks.ts'
import { seriesColor } from './palette.ts'
import { curvePath, linear, bandPath, type Pt } from './scales.ts'
import type { ValueFormat } from './types.ts'
import css from './charts.module.css'

/** Props of {@link Sparkline}. */
export interface SparklineProps {
  data: readonly number[]
  /** Pixel width; omit to fill the parent. */
  width?: number | undefined
  height?: number | undefined
  /** Compatible with `ds/Stats` Sparkline: `accent` indigo, `good` emerald, `bad` rose, `neutral` slate. */
  tone?: 'accent' | 'good' | 'bad' | 'neutral' | undefined
  /** Categorical name or CSS colour; overrides `tone`. */
  color?: string | undefined
  /** Point labels; when given, hovering shows a tooltip. */
  labels?: readonly string[] | undefined
  format?: ValueFormat | undefined
  /** Hide the fill gradient. */
  bare?: boolean | undefined
  className?: string | undefined
  /** Accessible summary; decorative (hidden) when omitted. */
  ariaLabel?: string | undefined
}

const TONES = { accent: 'indigo', good: 'emerald', bad: 'rose', neutral: 'slate' } as const

/** Compact trend line for KPI cards and table cells. */
export function Sparkline({ data, width, height = 32, tone = 'accent', color, labels, format, bare = false, className, ariaLabel }: SparklineProps) {
  const gid = useId().replace(/:/g, '')
  const f = useFormat()
  const { ref, width: measured } = useSize<HTMLSpanElement>()
  const [active, setActive] = useState<number | null>(null)
  const W = width ?? measured
  const c = seriesColor(0, color ?? TONES[tone])
  const fmt = format ?? ((v: number) => f.num(v, { maximumFractionDigits: 2 }))
  const pad = 4
  let body = null
  let tip = null
  if (W > 0 && data.length > 1) {
    const lo = Math.min(...data)
    const hi = Math.max(...data)
    const x = linear(0, data.length - 1, pad, W - pad)
    const y = linear(lo, hi === lo ? lo + 1 : hi, height - pad, pad)
    const pts: Pt[] = data.map((v, i) => [x(i), y(v)] as const)
    const end = pts.at(-1) as Pt
    const shown = active === null ? end : (pts[active] as Pt)
    body = (
      <svg className={css.svg} width={W} height={height} viewBox={`0 0 ${W} ${height}`} aria-hidden="true"
        onPointerMove={labels === undefined ? undefined : (e) => { setActive(Math.max(0, Math.min(data.length - 1, Math.round((e.clientX - e.currentTarget.getBoundingClientRect().left - pad) / ((W - pad * 2) / (data.length - 1)))))) }}
        onPointerLeave={() => { setActive(null) }}>
        <defs><linearGradient id={gid} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor={c} stopOpacity="0.28" /><stop offset="1" stopColor={c} stopOpacity="0" /></linearGradient></defs>
        {!bare && <path className={css.fadeIn} d={bandPath(pts, pts.map((p) => [p[0], height] as const), 'monotone')} fill={`url(#${gid})`} />}
        <path className={css.draw} pathLength={1} d={curvePath(pts, 'monotone')} fill="none" stroke={c} strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
        <circle className={css.dot} cx={shown[0]} cy={shown[1]} r={active === null ? 2.75 : 3.5} stroke={c} />
      </svg>
    )
    if (active !== null && labels !== undefined) tip = <FloatingTooltip data={{ x: (pts[active] as Pt)[0], y: (pts[active] as Pt)[1], title: labels[active], rows: [{ label: '', value: fmt(data[active] as number), color: c }] }} width={W} height={height} />
  }
  return <span ref={ref} className={cx(css.root, css.spark, className)} style={width === undefined ? undefined : { width }} role={ariaLabel === undefined ? undefined : 'img'} aria-label={ariaLabel} aria-hidden={ariaLabel === undefined || undefined}>{body}{tip}</span>
}
