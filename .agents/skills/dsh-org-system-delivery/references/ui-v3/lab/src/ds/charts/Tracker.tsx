/** Tracker: row of status bars (uptime, run results) with tooltip and arrow-key navigation. */
import { useState, type KeyboardEvent } from 'react'
import { useT } from '../../i18n/index.ts'
import { ChartShell } from './Frame.tsx'
import type { ChartCommon } from './types.ts'
import css from './charts.module.css'

/** Status of one bar. */
export type TrackerStatus = 'ok' | 'warn' | 'down' | 'none'
/** One bar: `label` is the tooltip heading (a date), `detail` an optional second line value. */
export interface TrackerItem { status: TrackerStatus; label: string; detail?: string | undefined }

/** Props of {@link Tracker}. */
export interface TrackerProps extends ChartCommon {
  items: readonly TrackerItem[]
  /** Override the tooltip status names. */
  statusLabels?: Partial<Record<TrackerStatus, string>> | undefined
}

/** Status bar strip; the newest item is last. Bars drop from the oldest end when the width is too small. */
export function Tracker({ items, statusLabels, height = 36, ariaLabel, className, loading, emptyLabel }: TrackerProps) {
  const t = useT()
  const [active, setActive] = useState<number | null>(null)
  const name = (s: TrackerStatus): string => statusLabels?.[s] ?? t(`charts.tracker.${s}`)
  const counts = (['ok', 'warn', 'down', 'none'] as const).map((s) => `${name(s)} ${items.filter((i) => i.status === s).length}`).join(', ')
  const summary = ariaLabel ?? t('charts.summary', { kind: t('charts.kind.tracker'), points: items.length, series: counts })
  const layout = (W: number) => {
    const bw = Math.max(4, Math.min(14, Math.floor((W + 2) / Math.max(1, items.length)) - 2))
    const count = Math.min(items.length, Math.floor((W + 2) / (bw + 2)))
    const gap = count > 1 ? Math.min(6, (W - count * bw) / (count - 1)) : 0
    return { bw, count, gap, offset: items.length - count }
  }
  const onKey = (e: KeyboardEvent<HTMLDivElement>): void => {
    if (e.key === 'ArrowRight') { e.preventDefault(); setActive((a) => Math.min(items.length - 1, (a ?? -1) + 1)) }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); setActive((a) => Math.max(0, (a ?? items.length) - 1)) }
    else if (e.key === 'Escape') setActive(null)
  }
  return (
    <ChartShell height={height} ariaLabel={summary} loading={loading} empty={items.length === 0} emptyLabel={emptyLabel} className={className}
      onKey={onKey} onFocusPlot={() => { setActive(items.length - 1) }} onBlurPlot={() => { setActive(null) }} onLeave={() => { setActive(null) }}
      live={active === null ? undefined : `${items[active]?.label ?? ''}: ${name(items[active]?.status ?? 'none')}`}
      tip={(W) => {
        if (active === null) return null
        const L = layout(W)
        const it = items[active]
        if (it === undefined || active < L.offset) return null
        return { x: (active - L.offset) * (L.bw + L.gap) + L.bw / 2, y: height / 2, title: it.label, rows: [{ label: name(it.status), value: it.detail ?? '', color: `var(--ch-st-${it.status})` }] }
      }}
      table={{ caption: summary, head: [t('charts.category'), t('charts.value')], rows: items.map((i) => [i.label, name(i.status)]) }}>
      {(W) => {
        const L = layout(W)
        return (
          <svg className={css.svg} width={W} height={height} viewBox={`0 0 ${W} ${height}`} aria-hidden="true" onPointerLeave={() => { setActive(null) }}>
            {items.slice(L.offset).map((it, i) => (
              <rect key={i + L.offset} className={css.trackBar} data-active={active === i + L.offset || undefined} x={i * (L.bw + L.gap)} y={0} width={L.bw} height={height} rx={Math.min(3, L.bw / 2)} fill={`var(--ch-st-${it.status})`}
                style={{ '--i': Math.min(i, 40) } as React.CSSProperties} onPointerEnter={() => { setActive(i + L.offset) }} />
            ))}
          </svg>
        )
      }}
    </ChartShell>
  )
}
