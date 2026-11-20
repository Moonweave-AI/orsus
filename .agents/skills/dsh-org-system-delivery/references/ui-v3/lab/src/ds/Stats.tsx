/** StatStrip, Sparkline, ProgressBar, ProgressRing. */
import { useId, type ReactNode } from 'react'
import { cx } from './cx.ts'
import { IconArrowDown, IconArrowUp } from './icons.tsx'
import { useDsLabels } from './labels.tsx'
import css from './Stats.module.css'

/** Inline trend line with an end dot and a 12% area fill. Decorative: pair with text. */
export function Sparkline({ data, width = 64, height = 24, tone = 'accent', className }: { data: readonly number[]; width?: number; height?: number; tone?: 'accent' | 'good' | 'bad' | 'neutral'; className?: string | undefined }) {
  const id = useId()
  if (data.length < 2) return null
  const min = Math.min(...data)
  const max = Math.max(...data)
  const span = max - min || 1
  const pad = 3
  const pts = data.map((v, i) => [pad + (i / (data.length - 1)) * (width - pad * 2), pad + (1 - (v - min) / span) * (height - pad * 2)] as const)
  const line = pts.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`).join(' ')
  const area = `${line} L${pts.at(-1)?.[0].toFixed(1)} ${height} L${pts[0]?.[0].toFixed(1)} ${height} Z`
  const end = pts.at(-1) as readonly [number, number]
  return (
    <svg className={cx(css.spark, css[`t_${tone}`], className)} width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
      <defs><linearGradient id={id} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="currentColor" stopOpacity="0.14" /><stop offset="1" stopColor="currentColor" stopOpacity="0" /></linearGradient></defs>
      <path d={area} fill={`url(#${id})`} />
      <path d={line} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx={end[0]} cy={end[1]} r="2.2" fill="currentColor" />
    </svg>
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

/** Bordered strip of 2 to 4 KPI cells: label 12, value 28/32 tabular, optional unit, delta chip and sparkline. */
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
