/**
 * Dashboard card charts (P24) on the chart kit: area, line, bar (grouped and stacked), donut, ranked bars, ring and gauge,
 * funnel, radar, activity heatmap and status tracker, plus the span packing that keeps bento rows full.
 * Lands in `client-ui-goals-dashboards` (Dashboards).
 */
import { useMemo } from 'react'
import { AreaChart, BarChart, BarList, DonutChart, Funnel, Gauge, Heatmap, LineChart, RadarChart, RadialProgress, Sparkline, Tracker, type CatColor, type TrackerStatus } from '../../ds/charts/index.ts'
import { loc, useFormat, useLang } from '../../i18n/index.ts'
import type { DashCard, DashChartKind } from '../../store/index.ts'

/** Kind a card renders as; cards saved before the kit existed carry no `chart` and fall back by id. */
export function chartKind(c: DashCard): DashChartKind {
  return c.chart ?? (c.kind === 'list' ? 'donut' : c.id.endsWith('5') ? 'line' : c.id.endsWith('3') ? 'bar' : 'line')
}

/** Preferred column span of a card on a 4-column grid. */
export function preferredSpan(c: DashCard): 1 | 2 {
  if (c.kind === 'stat') return 1
  const k = chartKind(c)
  return k === 'line' || k === 'area' || k === 'bar' || k === 'stacked' || k === 'heatmap' || k === 'tracker' ? 2 : 1
}

/**
 * Assign final spans so every row of `cols` columns is full: rows are filled in order and any leftover width goes to the
 * widest items of that row, last first. Pass the result to `BentoCell span`.
 * @param prefs - preferred spans in card order.
 * @returns one span per card.
 */
export function packSpans(prefs: readonly number[], cols = 4): number[] {
  const out: number[] = []
  let row: number[] = []
  const flush = (): void => {
    let free = cols - row.reduce((a, b) => a + b, 0)
    for (let guard = 0; free > 0 && guard < 16; guard++) {
      const order = row.map((v, i) => i).sort((a, b) => (row[b] as number) - (row[a] as number) || b - a)
      const i = order[0] as number
      if (row.length === 0) break
      row[i] = (row[i] as number) + 1
      free--
    }
    out.push(...row)
    row = []
  }
  for (const p of prefs) {
    if (row.reduce((a, b) => a + b, 0) + p > cols) flush()
    row.push(p)
  }
  if (row.length > 0) flush()
  return out
}

/** Value formatter for a card's unit: `$` leads, `%` trails, others plain. */
export function useCardFormat(unit: string | undefined): (n: number) => string {
  const f = useFormat()
  return (n) => { const s = f.num(n, { maximumFractionDigits: Math.abs(n) < 10 && !Number.isInteger(n) ? 2 : 1 }); return unit === '$' ? '$' + s : unit === '%' ? s + '%' : s }
}

const iso = (daysAgo: number): string => { const d = new Date(); d.setDate(d.getDate() - daysAgo); return d.toISOString().slice(0, 10) }

/** Chart for one dashboard card. @param props.index - card position, used to vary the series colour. */
export function DashChart({ card, index = 0 }: { card: DashCard; index?: number }) {
  const lang = useLang()
  const f = useFormat()
  const kind = chartKind(card)
  const fmt = useCardFormat(card.unit)
  const n = card.data.length
  const labels = (lang === 'zh' ? card.labelsZh : undefined) ?? card.labels
  const span = Math.max(n, card.series?.[0]?.data.length ?? 0)
  const dayLabels = useMemo<string[]>(() => Array.from({ length: span }, (_, i) => f.date(iso(span - 1 - i), 'monthDay')), [span, f])
  const palette: CatColor[] = ['indigo', 'violet', 'sky', 'teal', 'emerald', 'amber', 'orange', 'rose']
  const color = palette[index % palette.length] as CatColor
  const title = loc(card.title, lang)
  const prior = card.series?.find((s) => s.id === 'prior')
  const cats = labels ?? dayLabels
  switch (kind) {
    case 'area':
    case 'line': {
      const series = card.series !== undefined && card.series.some((s) => s.id !== 'prior')
        ? card.series.map((s) => ({ id: s.id, label: loc(s.label, lang), data: s.data }))
        : [{ id: 'now', label: title, data: card.data, color }, ...(prior ? [{ id: 'prior', label: loc(prior.label, lang), data: prior.data, color: 'slate', dashed: true }] : [])]
      const Chart = kind === 'area' ? AreaChart : LineChart
      const stacked = kind === 'area' && card.series !== undefined && series.length > 1
      return <Chart height={210} categories={dayLabels.slice(-(series[0]?.data.length ?? n))} series={series} format={fmt} ariaLabel={title} {...(kind === 'area' ? { stacked } : {})} />
    }
    case 'bar':
      return <BarChart height={210} categories={cats} series={[{ id: 'v', label: title, data: card.data, color }]} format={fmt} valueLabels ariaLabel={title} legend={false} />
    case 'stacked':
      return <BarChart height={210} stacked categories={cats} series={(card.series ?? []).map((s) => ({ id: s.id, label: loc(s.label, lang), data: s.data }))} format={fmt} ariaLabel={title} />
    case 'donut':
      return <DonutChart size={150} thickness={16} legend="chips" format={fmt} ariaLabel={title} {...(card.unit === '$' ? { centerValue: card.value } : {})} data={card.data.map((v, i) => ({ id: String(i), label: cats[i] ?? String(i + 1), value: v }))} />
    case 'barlist':
      return <BarList color={color} format={fmt} limit={6} items={card.data.map((v, i) => ({ id: String(i), label: cats[i] ?? String(i + 1), value: v }))} />
    case 'radial':
      return <RadialProgress value={card.data[0] ?? 0} size={156} thickness={14} from={color} to={palette[(index + 1) % palette.length] as CatColor} caption={card.caption !== undefined ? loc(card.caption, lang) : undefined} ariaLabel={title} />
    case 'gauge':
      return <Gauge value={card.data[0] ?? 0} size={176} thickness={14} from="emerald" to="amber" caption={card.caption !== undefined ? loc(card.caption, lang) : undefined} ariaLabel={title} />
    case 'funnel':
      return <Funnel height={210} color="indigo" ariaLabel={title} stages={card.data.map((v, i) => ({ id: String(i), label: cats[i] ?? String(i + 1), value: v }))} />
    case 'radar':
      return <RadarChart height={230} max={5} ariaLabel={title} axes={cats.map((l, i) => ({ id: String(i), label: l }))}
        series={[{ id: 'now', label: title, values: card.data, color }, ...(prior ? [{ id: 'prior', label: loc(prior.label, lang), values: prior.data, color: 'slate', dashed: true }] : [])]} />
    case 'heatmap':
      return <Heatmap color={color} ariaLabel={title} data={card.data.map((v, i) => ({ date: iso(card.data.length - 1 - i), value: v }))} />
    case 'tracker': {
      const map: TrackerStatus[] = ['ok', 'warn', 'down']
      return <Tracker height={40} ariaLabel={title} items={card.data.map((v, i) => ({ status: map[v] ?? 'none', label: f.date(iso(card.data.length - 1 - i), 'monthDay') }))} />
    }
  }
}

/** Sparkline for a stat card; trend colour follows what the delta means. */
export function StatSpark({ data, tone }: { data: readonly number[]; tone: 'good' | 'bad' | 'neutral' | 'accent' }) {
  return <Sparkline data={data} height={36} tone={tone} />
}
