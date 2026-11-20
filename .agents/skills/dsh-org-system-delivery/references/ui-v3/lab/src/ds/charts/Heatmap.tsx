/** Heatmap: calendar contribution grid with a 5-step scale, month and weekday labels, tooltip and arrow-key navigation. */
import { useState, type KeyboardEvent } from 'react'
import { locale, useFormat, useLang, useT } from '../../i18n/index.ts'
import { ChartShell } from './Frame.tsx'
import { seriesColor } from './palette.ts'
import type { ChartCommon, ValueFormat } from './types.ts'
import css from './charts.module.css'

/** One day of activity; `date` is `YYYY-MM-DD`. */
export interface HeatDatum { date: string; value: number }

/** Props of {@link Heatmap}. */
export interface HeatmapProps extends ChartCommon {
  data: readonly HeatDatum[]
  /** Last day shown (`YYYY-MM-DD`); defaults to the latest date in `data`. */
  endDate?: string | undefined
  /** Weeks to show at most (fewer are shown when the width is small). */
  weeks?: number | undefined
  color?: string | undefined
  /** Tooltip value format; the default is "N contributions". */
  format?: ValueFormat | undefined
  /** Hide the Less/More key. */
  hideKey?: boolean | undefined
}

const DAY = 864e5
const key = (d: Date): string => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const parse = (s: string): Date => new Date(`${s}T00:00:00`)
const GAP = 3
const LEFT = 30
const TOP = 18

/** Calendar heatmap (Sunday-first columns). Cell size adapts to the width; the oldest weeks drop off when space runs out. */
export function Heatmap({ data, endDate, weeks = 26, color, format, hideKey = false, ariaLabel, className, loading, emptyLabel }: HeatmapProps) {
  const t = useT()
  const f = useFormat()
  const lang = useLang()
  const [active, setActive] = useState<string | null>(null)
  const c = seriesColor(0, color)
  const map = new Map(data.map((d) => [d.date, d.value]))
  const last = endDate ?? [...map.keys()].sort().at(-1) ?? key(new Date())
  const end = parse(last)
  const max = Math.max(0, ...data.map((d) => d.value))
  const level = (v: number): number => (v <= 0 || max === 0 ? 0 : Math.min(4, Math.max(1, Math.ceil((v / max) * 4))))
  const fmt = format ?? ((v: number) => t('charts.activity', { n: f.num(v) }))
  const total = data.reduce((a, d) => a + d.value, 0)
  const summary = ariaLabel ?? t('charts.summary', { kind: t('charts.kind.heatmap'), points: data.length, series: fmt(total) })
  const wd = (i: number): string => new Intl.DateTimeFormat(locale(lang), { weekday: 'short' }).format(new Date(2024, 0, 7 + i))

  const layout = (W: number) => {
    const fit = Math.max(8, Math.min(weeks, Math.floor((W - LEFT) / 11)))
    const cell = Math.max(8, Math.min(18, Math.floor((W - LEFT) / fit - GAP)))
    const cols = Math.max(1, Math.min(fit, Math.floor((W - LEFT) / (cell + GAP))))
    const endCol = new Date(end.getTime() - end.getDay() * DAY)
    const start = new Date(endCol.getTime() - (cols - 1) * 7 * DAY)
    return { cell, cols, start }
  }

  const move = (delta: number): void => {
    const base = active === null ? end : parse(active)
    const next = new Date(base.getTime() + delta * DAY)
    setActive(key(next > end ? end : next))
  }
  const onKey = (e: KeyboardEvent<HTMLDivElement>): void => {
    const map2: Record<string, number> = { ArrowRight: 7, ArrowLeft: -7, ArrowDown: 1, ArrowUp: -1 }
    const d = map2[e.key]
    if (d !== undefined) { e.preventDefault(); move(d) } else if (e.key === 'Escape') setActive(null)
  }

  return (
    <ChartShell height="auto" ariaLabel={summary} loading={loading} empty={data.length === 0} emptyLabel={emptyLabel} className={className} legend={hideKey ? undefined : <HeatmapKey color={color} />}
      onKey={onKey} onFocusPlot={() => { setActive(key(end)) }} onBlurPlot={() => { setActive(null) }} onLeave={() => { setActive(null) }}
      live={active === null ? undefined : `${f.date(active, 'long')}: ${fmt(map.get(active) ?? 0)}`}
      tip={(W) => {
        if (active === null) return null
        const L = layout(W)
        const dt = parse(active)
        const col = Math.floor((dt.getTime() - L.start.getTime()) / (7 * DAY))
        if (col < 0) return null
        return { x: LEFT + col * (L.cell + GAP) + L.cell / 2, y: TOP + dt.getDay() * (L.cell + GAP) + L.cell / 2, title: f.date(active, 'long'), rows: [{ label: '', value: fmt(map.get(active) ?? 0), color: c }] }
      }}
      table={{ caption: summary, head: [t('charts.category'), t('charts.value')], rows: data.map((d) => [d.date, fmt(d.value)]) }}>
      {(W) => {
        const L = layout(W)
        const cells: React.ReactNode[] = []
        const months: React.ReactNode[] = []
        let lastMonth = -1
        let lastLabelCol = -9
        for (let col = 0; col < L.cols; col++) {
          const colStart = new Date(L.start.getTime() + col * 7 * DAY)
          const mo = colStart.getMonth()
          if (mo !== lastMonth) {
            if (col - lastLabelCol >= 3) { months.push(<text key={col} x={LEFT + col * (L.cell + GAP)} y={10}>{new Intl.DateTimeFormat(locale(lang), { month: 'short' }).format(colStart)}</text>); lastLabelCol = col }
            lastMonth = mo
          }
          for (let row = 0; row < 7; row++) {
            const d = new Date(colStart.getTime() + row * DAY)
            if (d > end) continue
            const k = key(d)
            const v = map.get(k) ?? 0
            cells.push(<rect key={k} className={css.cell} data-l={level(v)} data-on={active === k || undefined} x={LEFT + col * (L.cell + GAP)} y={TOP + row * (L.cell + GAP)} width={L.cell} height={L.cell} rx={3}
              style={{ '--i': Math.min(col, 30) } as React.CSSProperties} onPointerEnter={() => { setActive(k) }} />)
          }
        }
        const h = TOP + 7 * (L.cell + GAP)
        return (
          <svg className={css.svg} width={W} height={h} viewBox={`0 0 ${W} ${h}`} aria-hidden="true" style={{ '--c': c } as React.CSSProperties}>
            <g className={css.axis}>{months}{[1, 3, 5].map((r) => <text key={r} x={0} y={TOP + r * (L.cell + GAP) + L.cell / 2} dominantBaseline="central">{wd(r)}</text>)}</g>
            {cells}
          </svg>
        )
      }}
    </ChartShell>
  )
}

/** Less/More colour key matching {@link Heatmap}. */
export function HeatmapKey({ color }: { color?: string | undefined }) {
  const t = useT()
  return (
    <div className={`${css.root} ${css.heatKey}`} style={{ '--c': seriesColor(0, color) } as React.CSSProperties}>
      <span>{t('charts.less')}</span>{[0, 1, 2, 3, 4].map((l) => <i key={l} className={css.cell} data-l={l} />)}<span>{t('charts.more')}</span>
    </div>
  )
}
