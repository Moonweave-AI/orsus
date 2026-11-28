/** One metric: label, value, and optional change; a sparkline appears only when real series data is passed. */
import type { ReactNode } from 'react'
import clsx from 'clsx'
import css from './StatTile.module.css'

/** Change relative to a prior period. */
export interface StatDelta {
  /** Caller-localized, caller-formatted change text, such as "+12%". */
  text: string
  /** Direction of the change. */
  trend: 'up' | 'down' | 'flat'
  /** Whether the change is good, bad, or neutral for the reader; colors the text. */
  sentiment?: 'positive' | 'negative' | 'neutral'
  /** Caller-localized accessible description, such as "up 12 percent versus last week". */
  ariaLabel?: string
}

/** Props for {@link StatTile}. */
export interface StatTileProps {
  /** Caller-localized metric name. */
  label: string
  /** Caller-formatted value. */
  value: ReactNode
  /** Change versus a prior period; omit when no baseline exists. */
  delta?: StatDelta | undefined
  /** Recorded samples, oldest first. A sparkline is drawn from two or more finite samples; nothing is drawn otherwise. */
  series?: readonly number[] | undefined
  /** Extra class on the root. */
  className?: string | undefined
}

const SPARK_W = 96
const SPARK_H = 28

/**
 * Convert samples to an SVG polyline point list scaled to the sparkline box.
 * @param series - Finite samples, oldest first; at least two.
 * @returns Space-separated `x,y` pairs.
 */
function sparkPoints(series: readonly number[]): string {
  const min = Math.min(...series)
  const span = Math.max(...series) - min
  return series.map((sample, i) => {
    const x = (i / (series.length - 1)) * SPARK_W
    const y = span === 0 ? SPARK_H / 2 : SPARK_H - ((sample - min) / span) * SPARK_H
    return `${x.toFixed(1)},${y.toFixed(1)}`
  }).join(' ')
}

const TREND_GLYPH = { up: '↑', down: '↓', flat: '→' } as const

/**
 * Render a metric tile with a bordered surface. It draws no chart unless `series` holds at
 * least two finite samples, so a tile without history shows only its number.
 * @param props - Label, value, optional delta and series, and class name.
 * @returns The tile.
 */
export function StatTile({ label, value, delta, series, className }: StatTileProps) {
  const spark = series !== undefined && series.length >= 2 && series.every(Number.isFinite)
  return (
    <div className={clsx(css.root, className)}>
      <div className={css.label}>{label}</div>
      <div className={css.row}>
        <div className={css.value}>{value}</div>
        {delta !== undefined && (
          <div className={css.delta} data-sentiment={delta.sentiment ?? 'neutral'} aria-label={delta.ariaLabel}>
            <span aria-hidden="true">{TREND_GLYPH[delta.trend]}</span> {delta.text}
          </div>
        )}
      </div>
      {spark && (
        <svg className={css.spark} viewBox={`0 0 ${SPARK_W} ${SPARK_H}`} preserveAspectRatio="none" aria-hidden="true">
          <polyline points={sparkPoints(series)} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
        </svg>
      )}
    </div>
  )
}
