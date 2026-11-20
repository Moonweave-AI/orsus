/** Chart shell (size, states, focus, tooltip layer, hidden data table) and the tooltip card. */
import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { useT } from '../../i18n/index.ts'
import { cx } from '../cx.ts'
import { useSize } from './hooks.ts'
import type { TooltipData, TooltipRow } from './types.ts'
import css from './charts.module.css'

/**
 * Tooltip card: raised surface, ring, shadow, tabular values and series swatches. Positioned by the caller or by {@link FloatingTooltip}.
 * @param props.title - heading line (category or date). @param props.rows - one row per series. @param props.footer - optional last line.
 */
export function ChartTooltip({ title, rows, footer, className }: { title?: string | undefined; rows: readonly TooltipRow[]; footer?: ReactNode; className?: string | undefined }) {
  return (
    <div className={cx(css.root, css.tip, className)}>
      {title !== undefined && <div className={css.tipTitle}>{title}</div>}
      <ul className={css.tipRows}>
        {rows.map((r, i) => (
          <li key={i} className={cx(css.tipRow, r.muted === true && css.tipMuted)}>
            <i className={cx(css.swatch, r.dashed === true && css.swatchDashed)} style={r.color === undefined ? undefined : ({ '--c': r.color } as React.CSSProperties)} />
            <span className={css.tipLabel}>{r.label}</span>
            <b className={css.tipValue}>{r.value}</b>
          </li>
        ))}
      </ul>
      {footer !== undefined && <div className={css.tipFoot}>{footer}</div>}
    </div>
  )
}

/** Tooltip positioned at a plot-relative anchor, flipped and clamped to stay inside the plot width. */
export function FloatingTooltip({ data, width, height }: { data: TooltipData; width: number; height: number }) {
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null)
  useLayoutEffect(() => {
    const el = ref.current
    if (el === null) return
    const w = el.offsetWidth
    const h = el.offsetHeight
    const gap = 14
    const flip = data.x + gap + w > width
    const x = Math.max(0, flip ? data.x - gap - w : data.x + gap)
    const y = Math.max(0, Math.min(data.y - h / 2, Math.max(0, height - h)))
    setPos((p) => (p !== null && p.x === x && p.y === y ? p : { x, y }))
  })
  return (
    <div ref={ref} className={css.tipLayer} data-ready={pos !== null} style={{ '--tx': `${pos?.x ?? 0}px`, '--ty': `${pos?.y ?? 0}px` } as React.CSSProperties}>
      <ChartTooltip title={data.title} rows={data.rows} footer={data.footer} />
    </div>
  )
}

function TipSlot({ tip, width, height }: { tip: TooltipData | ((w: number) => TooltipData | null); width: number; height: number }) {
  const data = typeof tip === 'function' ? tip(width) : tip
  return data === null ? null : <FloatingTooltip data={data} width={width} height={height} />
}

/** Screen-reader table with the full data of a chart. */
export function DataTable({ caption, head, rows }: { caption: string; head: readonly string[]; rows: readonly (readonly string[])[] }) {
  return (
    <div className={css.sr}><table>
      <caption>{caption}</caption>
      <thead><tr>{head.map((h, i) => <th key={i} scope="col">{h}</th>)}</tr></thead>
      <tbody>{rows.map((r, i) => <tr key={i}>{r.map((c, j) => (j === 0 ? <th key={j} scope="row">{c}</th> : <td key={j}>{c}</td>))}</tr>)}</tbody>
    </table></div>
  )
}

/** Props of {@link ChartShell}. */
export interface ShellProps {
  /** Plot height in pixels, or `auto` to let the SVG decide. */
  height: number | 'auto'
  ariaLabel: string
  loading?: boolean | undefined
  empty?: boolean | undefined
  emptyLabel?: ReactNode
  className?: string | undefined
  /** Renders the SVG given the measured plot width. */
  children: (width: number) => ReactNode
  /** Tooltip content, or a function of the measured width (anchors usually depend on it). */
  tip?: TooltipData | null | ((width: number) => TooltipData | null) | undefined
  /** Makes the plot a keyboard stop; `onKey` receives arrow/Home/End/Escape. */
  onKey?: ((e: KeyboardEvent<HTMLDivElement>) => void) | undefined
  onFocusPlot?: (() => void) | undefined
  onBlurPlot?: (() => void) | undefined
  onLeave?: (() => void) | undefined
  legend?: ReactNode
  legendPosition?: 'top' | 'bottom' | undefined
  table?: { caption: string; head: readonly string[]; rows: readonly (readonly string[])[] } | undefined
  /** Text announced to assistive tech when the active point changes. */
  live?: string | undefined
}

/** Responsive chart container: measures width, renders loading and empty states, tooltip layer, focus ring and the hidden data table. */
export function ChartShell({ height, ariaLabel, loading, empty, emptyLabel, className, children, tip, onKey, onFocusPlot, onBlurPlot, onLeave, legend, legendPosition = 'bottom', table, live }: ShellProps) {
  const t = useT()
  const { ref, width } = useSize<HTMLDivElement>()
  const keyboard = onKey !== undefined
  return (
    <figure className={cx(css.root, css.figure, className)} aria-busy={loading === true || undefined}>
      {legendPosition === 'top' && legend}
      <div
        ref={ref}
        className={cx(css.plot, keyboard && css.focusable)}
        style={height === 'auto' ? undefined : { height }}
        role="img"
        aria-label={ariaLabel}
        aria-describedby={undefined}
        tabIndex={keyboard && loading !== true && empty !== true ? 0 : undefined}
        onKeyDown={onKey}
        onFocus={(e) => { if (e.currentTarget === e.target && e.currentTarget.matches(':focus-visible')) onFocusPlot?.() }}
        onBlur={onBlurPlot}
        onPointerLeave={onLeave}
      >
        {loading === true ? (
          <div className={css.skeleton} aria-label={t('charts.loading')}>{Array.from({ length: 12 }, (_, i) => <i key={i} style={{ '--h': `${30 + ((i * 37) % 55)}%`, '--i': i } as React.CSSProperties} />)}</div>
        ) : empty === true ? (
          <div className={css.empty}><svg width="28" height="28" viewBox="0 0 28 28" fill="none" aria-hidden="true"><path d="M5 22V6M5 22h18" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /><path d="M9 17l4-4 3 3 6-7" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" strokeDasharray="1 3" /></svg><span>{emptyLabel ?? t('charts.empty')}</span></div>
        ) : (
          width > 0 && children(width)
        )}
        {width > 0 && tip != null && <TipSlot tip={tip} width={width} height={typeof height === 'number' ? height : 10000} />}
      </div>
      {live !== undefined && <span className={css.sr} aria-live="polite">{live}</span>}
      {legendPosition === 'bottom' && legend}
      {table !== undefined && loading !== true && empty !== true && <DataTable {...table} />}
    </figure>
  )
}
