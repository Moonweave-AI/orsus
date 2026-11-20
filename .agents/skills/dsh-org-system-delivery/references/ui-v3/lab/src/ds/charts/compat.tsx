/** Adapters with the prop signatures of `domain/client-ui-goals-dashboards/Charts.tsx`, so dashboards migrate by changing the import. */
import { useFormat } from '../../i18n/index.ts'
import { BarChart } from './Bar.tsx'
import { LineChart } from './Cartesian.tsx'
import { DonutChart } from './Radial.tsx'
import { Heatmap } from './Heatmap.tsx'
import type { ChartSeries, ValueFormat } from './types.ts'

const withUnit = (n: string, unit: string): string => (unit === '$' ? `$${n}` : n + unit)

function useUnitFormat(unit: string): ValueFormat {
  const f = useFormat()
  return (v) => withUnit(f.num(v, { maximumFractionDigits: 2 }), unit)
}

function useDayLabels(n: number): string[] {
  const f = useFormat()
  return Array.from({ length: n }, (_, i) => { const d = new Date(); d.setDate(d.getDate() - (n - 1 - i)); return f.date(d, 'monthDay') })
}

/** Replaces the legacy `LineChart({ data, labels, unit, prior })`; `prior` becomes a dashed comparison series. */
export function LegacyLineChart({ data, labels, unit = '', prior, height }: { data: readonly number[]; labels?: readonly string[] | undefined; unit?: string; prior?: readonly number[] | undefined; height?: number | undefined }) {
  const days = useDayLabels(data.length)
  const series: ChartSeries[] = [{ id: 'now', label: '', data, color: 'indigo' }, ...(prior === undefined ? [] : [{ id: 'prior', label: '', data: prior, color: 'slate', dashed: true }])]
  return <LineChart series={series} categories={labels ?? days} format={useUnitFormat(unit)} legend={false} height={height} yMin={0} />
}

/** Replaces the legacy `BarChart({ data, labels, unit })`. */
export function LegacyBarChart({ data, labels, unit = '', height }: { data: readonly number[]; labels?: readonly string[] | undefined; unit?: string; height?: number | undefined }) {
  const days = useDayLabels(data.length)
  return <BarChart series={[{ id: 'v', label: '', data }]} categories={labels ?? days} format={useUnitFormat(unit)} legend={false} height={height} />
}

/** Replaces the legacy `Donut({ data, labels, unit })`. */
export function LegacyDonut({ data, labels, unit = '' }: { data: readonly number[]; labels?: readonly string[] | undefined; unit?: string }) {
  return <DonutChart data={data.map((value, i) => ({ id: String(i), label: labels?.[i] ?? String.fromCharCode(65 + i), value }))} format={useUnitFormat(unit)} />
}

/** Replaces the legacy `Heatmap({ data, unit })`: `data` holds consecutive days, oldest first, ending today. */
export function LegacyHeatmap({ data }: { data: readonly number[]; unit?: string }) {
  const f = useFormat()
  const key = (d: Date): string => f.date(d, 'short') && `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  const items = data.map((value, i) => { const d = new Date(); d.setDate(d.getDate() - (data.length - 1 - i)); return { date: key(d), value } })
  return <Heatmap data={items} weeks={Math.ceil(data.length / 7)} />
}
