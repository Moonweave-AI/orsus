/** ProgressBar (gradient, segmented) and BarList (ranked horizontal bars with labels and values). */
import type { ReactNode } from 'react'
import { useFormat, useT } from '../../i18n/index.ts'
import { cx } from '../cx.ts'
import { seriesColor } from './palette.ts'
import type { ValueFormat } from './types.ts'
import css from './charts.module.css'

/** Props of {@link ProgressBar}. */
export interface ProgressBarProps {
  value: number
  max?: number | undefined
  /** Gradient start (and solid colour when `to` is omitted): categorical name or CSS colour. */
  color?: string | undefined
  to?: string | undefined
  /** Split the bar into this many segments (for example steps or budget slots). */
  segments?: number | undefined
  size?: 'sm' | 'md' | 'lg' | undefined
  label?: ReactNode
  /** Show the percentage at the right of the label row. */
  showValue?: boolean | undefined
  format?: ValueFormat | undefined
  className?: string | undefined
  ariaLabel?: string | undefined
}

/** Progress bar with an animated gradient fill; `segments` renders discrete pills with partial fill. */
export function ProgressBar({ value, max = 100, color = 'indigo', to, segments, size = 'md', label, showValue = false, format, className, ariaLabel }: ProgressBarProps) {
  const t = useT()
  const f = useFormat()
  const ratio = Math.max(0, Math.min(1, max === 0 ? 0 : value / max))
  const text = format?.(value) ?? f.num(ratio, { style: 'percent', maximumFractionDigits: 0 })
  const from = seriesColor(0, color)
  const end = to === undefined ? from : seriesColor(1, to)
  const bg = `linear-gradient(90deg, ${from}, ${end})`
  return (
    <div className={cx(css.root, css.progress, css[`pg_${size}`], className)}>
      {(label !== undefined || showValue) && <div className={css.pgHead}><span>{label}</span>{showValue && <b>{text}</b>}</div>}
      <div className={css.pgTrack} role="progressbar" aria-valuenow={value} aria-valuemin={0} aria-valuemax={max} aria-label={ariaLabel ?? (typeof label === 'string' ? label : t('charts.kind.progress'))}>
        {segments === undefined ? (
          <i className={css.pgFill} style={{ '--p': ratio, background: bg } as React.CSSProperties} />
        ) : (
          <div className={css.pgSegs}>
            {Array.from({ length: segments }, (_, i) => {
              const part = Math.max(0, Math.min(1, ratio * segments - i))
              return <span key={i} className={css.pgSeg}><i style={{ '--p': part, '--i': i, background: bg } as React.CSSProperties} /></span>
            })}
          </div>
        )}
      </div>
    </div>
  )
}

/** One BarList row. */
export interface BarListItem { id: string; label: string; value: number; /** Secondary text under the label. */ hint?: string | undefined; color?: string | undefined; leading?: ReactNode }

/** Props of {@link BarList}. */
export interface BarListProps {
  items: readonly BarListItem[]
  format?: ValueFormat | undefined
  /** Sort descending by value (default true). */
  sort?: boolean | undefined
  /** Maximum rows. */
  limit?: number | undefined
  color?: string | undefined
  onItemClick?: ((item: BarListItem) => void) | undefined
  className?: string | undefined
  emptyLabel?: ReactNode
}

/** Ranked horizontal bars; each bar is a tinted track behind the label and the value sits at the right (Tremor style). */
export function BarList({ items, format, sort = true, limit, color, onItemClick, className, emptyLabel }: BarListProps) {
  const t = useT()
  const f = useFormat()
  const fmt = format ?? ((v: number) => f.num(v, { maximumFractionDigits: 2 }))
  const rows = (sort ? [...items].sort((a, b) => b.value - a.value) : [...items]).slice(0, limit)
  const max = Math.max(1, ...rows.map((r) => r.value))
  if (rows.length === 0) return <div className={cx(css.root, css.empty, className)}><span>{emptyLabel ?? t('charts.empty')}</span></div>
  return (
    <ul className={cx(css.root, css.barlist, className)} aria-label={t('charts.kind.barlist')}>
      {rows.map((r, i) => {
        const inner = (
          <>
            <i className={css.blBar} style={{ '--p': r.value / max, '--i': i, '--c': seriesColor(i, r.color ?? color ?? 'indigo') } as React.CSSProperties} />
            <span className={css.blText}>
              {r.leading}
              <span className={css.blLabel}>{r.label}{r.hint !== undefined && <small>{r.hint}</small>}</span>
              <b>{fmt(r.value)}</b>
            </span>
          </>
        )
        return <li key={r.id}>{onItemClick === undefined ? <div className={css.blRow}>{inner}</div> : <button type="button" className={cx(css.blRow, css.blBtn)} onClick={() => { onItemClick(r) }}>{inner}</button>}</li>
      })}
    </ul>
  )
}
