/** BarChart: vertical or horizontal, grouped or stacked, rounded 4px tops, optional value labels, band highlight and keyboard tooltip. */
import { useState, type KeyboardEvent } from 'react'
import { ChartShell } from './Frame.tsx'
import { Legend } from './Legend.tsx'
import { useAxisFormat, useSeriesModel } from './model.ts'
import { fit, linear, niceTicks, roundedBar, stack, textWidth } from './scales.ts'
import type { ChartCommon, ChartSeries, TooltipData, ValueFormat } from './types.ts'
import css from './charts.module.css'

/** Props of {@link BarChart}. */
export interface BarChartProps extends ChartCommon {
  series: readonly ChartSeries[]
  categories: readonly string[]
  tooltipTitle?: ((index: number) => string) | undefined
  orientation?: 'vertical' | 'horizontal' | undefined
  /** Stack series into one bar per category (default: grouped side by side). */
  stacked?: boolean | undefined
  /** Print the value on each bar when there is room (stacked: the total). */
  valueLabels?: boolean | undefined
  format?: ValueFormat | undefined
  axisFormat?: ValueFormat | undefined
  yMax?: number | undefined
  legend?: 'top' | 'bottom' | false | undefined
  hiddenIds?: readonly string[] | undefined
  onHiddenChange?: ((next: string[]) => void) | undefined
}

const RADIUS = 4

/** Bar chart. Value axes start at 0; negative values are not supported. */
export function BarChart({ series, categories, tooltipTitle, orientation = 'vertical', stacked = false, valueLabels = false, format, axisFormat, yMax, legend = 'bottom', hiddenIds, onHiddenChange, height, ariaLabel, className, loading, emptyLabel }: BarChartProps) {
  const m = useSeriesModel({ series, categories, kind: 'bar', format, ariaLabel, hiddenIds, onHiddenChange })
  const axisFmt = useAxisFormat(axisFormat, format)
  const [active, setActive] = useState<number | null>(null)
  const n = categories.length
  const horiz = orientation === 'horizontal'
  const k = stacked ? 1 : Math.max(1, m.visible.length)
  const h = height ?? (horiz ? 36 + n * (stacked ? 34 : 12 + k * 16) : 240)

  const rows = stacked ? stack(m.visible.map((s) => s.data)) : []
  const totals = categories.map((_, i) => m.visible.reduce((a, s) => a + (s.data[i] ?? 0), 0))
  const maxVal = stacked ? Math.max(...totals, 0) : Math.max(...m.visible.flatMap((s) => s.data.map((v) => v ?? 0)), 0)
  const nice = niceTicks(0, yMax ?? (maxVal || 1), 4)
  const domMax = yMax ?? nice.max
  const ticks = nice.ticks.filter((v) => v <= domMax + 1e-9)

  const move = (i: number | null): void => { setActive(i === null ? null : Math.max(0, Math.min(n - 1, i))) }
  const onKey = (e: KeyboardEvent<HTMLDivElement>): void => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowRight') { e.preventDefault(); move((active ?? -1) + 1) }
    else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') { e.preventDefault(); move((active ?? n) - 1) }
    else if (e.key === 'Home') { e.preventDefault(); move(0) }
    else if (e.key === 'End') { e.preventDefault(); move(n - 1) }
    else if (e.key === 'Escape') move(null)
  }

  const padT = 14
  const padB = horiz ? 22 : 26
  const padR = horiz ? 44 : 8
  const catLabelW = horiz ? Math.min(150, Math.max(...categories.map((c) => textWidth(c)), 20) + 22) : 0
  const padL = horiz ? catLabelW : Math.max(28, Math.max(...ticks.map((v) => textWidth(axisFmt(v)))) + 14)

  const geo = (W: number) => {
    const plotW = W - padL - padR
    const plotH = h - padT - padB
    const band = (horiz ? plotH : plotW) / Math.max(1, n)
    const inner = band * 0.62
    const bw = stacked ? Math.min(inner, 44) : Math.min((inner - (k - 1) * 3) / k, 36)
    const val = horiz ? linear(0, domMax, padL, padL + plotW) : linear(0, domMax, padT + plotH, padT)
    const bandStart = (i: number): number => (horiz ? padT : padL) + i * band
    return { plotW, plotH, band, bw, val, bandStart }
  }

  const tipFor = (W: number): TooltipData | null => {
    if (active === null) return null
    const g = geo(W)
    const rowsOut = m.visible.map((s) => ({ label: s.label, value: s.data[active] == null ? '—' : m.fmt(s.data[active] as number), color: s.color }))
    if (stacked) rowsOut.reverse()
    const mid = g.bandStart(active) + g.band / 2
    const top = g.val(stacked ? (totals[active] as number) : Math.max(...m.visible.map((s) => s.data[active] ?? 0), 0))
    const out: TooltipData = { x: horiz ? top : mid, y: horiz ? mid : top, title: (tooltipTitle ?? ((i: number) => categories[i] as string))(active), rows: rowsOut }
    return stacked && m.visible.length > 1 ? { ...out, rows: [...rowsOut, { label: m.t('charts.total'), value: m.fmt(totals[active] as number), muted: true }] } : out
  }

  const render = (W: number) => {
    const g = geo(W)
    const step = horiz ? 1 : Math.max(1, Math.ceil((Math.max(...categories.map((c) => textWidth(c))) + 12) / g.band))
    const near = (e: React.PointerEvent<SVGSVGElement>): number => {
      const r = e.currentTarget.getBoundingClientRect()
      const p = horiz ? e.clientY - r.top - padT : e.clientX - r.left - padL
      return Math.max(0, Math.min(n - 1, Math.floor(p / g.band)))
    }
    return (
      <svg className={css.svg} width={W} height={h} viewBox={`0 0 ${W} ${h}`} onPointerMove={(e) => { move(near(e)) }} aria-hidden="true">
        <g className={css.grid}>
          {ticks.map((v) => horiz ? (
            <g key={v}>
              <line className={v === 0 ? css.base : undefined} x1={g.val(v)} x2={g.val(v)} y1={padT} y2={h - padB} />
              <text x={g.val(v)} y={h - 6} textAnchor="middle">{axisFmt(v)}</text>
            </g>
          ) : (
            <g key={v}>
              <line className={v === 0 ? css.base : undefined} x1={padL} x2={W - padR} y1={g.val(v)} y2={g.val(v)} />
              <text x={padL - 8} y={g.val(v)} textAnchor="end" dominantBaseline="central">{axisFmt(v)}</text>
            </g>
          ))}
        </g>
        {active !== null && (horiz
          ? <rect className={css.band} x={padL} y={g.bandStart(active)} width={g.plotW} height={g.band} rx={6} />
          : <rect className={css.band} x={g.bandStart(active)} y={padT} width={g.band} height={g.plotH} rx={6} />)}
        <g className={css.axis}>
          {categories.map((c, i) => {
            const mid = g.bandStart(i) + g.band / 2
            if (horiz) return <text key={i} x={padL - 10} y={mid} textAnchor="end" dominantBaseline="central">{fit(c, catLabelW - 2)}</text>
            return i % step === 0 ? <text key={i} x={mid} y={h - 6} textAnchor="middle">{c}</text> : null
          })}
        </g>
        {categories.map((_, ci) => {
          const mid = g.bandStart(ci) + g.band / 2
          const lastIdx = (() => { for (let j = m.visible.length - 1; j >= 0; j--) if (((m.visible[j] as { data: readonly (number | null)[] }).data[ci] ?? 0) > 0) return j; return -1 })()
          return (
            <g key={ci} className={css.grow} data-horiz={horiz || undefined} style={{ '--i': Math.min(ci, 14) } as React.CSSProperties}>
              {m.visible.map((s, si) => {
                const v = s.data[ci] ?? 0
                if (v <= 0) return null
                if (stacked) {
                  const [y0, y1] = (rows[si] as readonly (readonly [number, number])[])[ci] as readonly [number, number]
                  const isTop = si === lastIdx
                  if (horiz) {
                    const x0 = g.val(y0) + (y0 > 0 ? 1 : 0)
                    const w = g.val(y1) - x0
                    return <path key={s.id} d={isTop ? roundedBar(x0, mid - g.bw / 2, w, g.bw, RADIUS, 'right') : `M${x0} ${mid - g.bw / 2}h${w}v${g.bw}h${-w}Z`} fill={s.color} />
                  }
                  const yTop = g.val(y1)
                  const hh = g.val(y0) - yTop - (y0 > 0 ? 1 : 0)
                  return <path key={s.id} d={isTop ? roundedBar(mid - g.bw / 2, yTop, g.bw, hh, RADIUS) : `M${mid - g.bw / 2} ${yTop}h${g.bw}v${hh}h${-g.bw}Z`} fill={s.color} />
                }
                const off = (si - (k - 1) / 2) * (g.bw + 3)
                if (horiz) return <path key={s.id} d={roundedBar(padL, mid + off - g.bw / 2, g.val(v) - padL, g.bw, RADIUS, 'right')} fill={s.color} />
                const yTop = g.val(v)
                return <path key={s.id} d={roundedBar(mid + off - g.bw / 2, yTop, g.bw, g.val(0) - yTop, RADIUS)} fill={s.color} />
              })}
            </g>
          )
        })}
        {valueLabels && (
          <g className={css.valueLabels}>
            {categories.map((_, ci) => m.visible.map((s, si) => {
              if (stacked && si !== m.visible.length - 1) return null
              const v = stacked ? (totals[ci] as number) : (s.data[ci] ?? 0)
              if (v <= 0) return null
              const label = m.fmt(v)
              const mid = g.bandStart(ci) + g.band / 2
              const off = stacked ? 0 : (si - (k - 1) / 2) * (g.bw + 3)
              if (!horiz && textWidth(label) > (stacked ? g.band : g.bw + 3) + 6) return null
              return horiz
                ? <text key={`${ci}-${si}`} x={g.val(v) + 6} y={mid + off} dominantBaseline="central">{label}</text>
                : <text key={`${ci}-${si}`} x={mid + off} y={g.val(v) - 6} textAnchor="middle">{label}</text>
            }))}
          </g>
        )}
      </svg>
    )
  }

  const liveText = active === null ? undefined : `${categories[active] ?? ''}: ${m.visible.map((s) => `${s.label} ${s.data[active] == null ? '—' : m.fmt(s.data[active] as number)}`).join(', ')}`
  return (
    <ChartShell
      height={h} ariaLabel={m.summary} loading={loading} empty={m.empty} emptyLabel={emptyLabel} className={className}
      onKey={onKey} onFocusPlot={() => { move(0) }} onBlurPlot={() => { move(null) }} onLeave={() => { move(null) }}
      live={liveText} table={m.table} tip={tipFor}
      legend={legend === false || m.all.length < 2 ? undefined : <Legend items={m.legendItems} hidden={m.hidden} onToggle={m.toggle} />}
      legendPosition={legend === false ? undefined : legend}
    >
      {render}
    </ChartShell>
  )
}
