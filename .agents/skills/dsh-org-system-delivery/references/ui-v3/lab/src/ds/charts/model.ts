/** Shared derivation for series charts: formats, visibility, colours, summary, table and legend items. */
import { useMemo } from 'react'
import { formatNumber, useFormat, useT } from '../../i18n/index.ts'
import { extent, useHidden } from './hooks.ts'
import type { LegendItem } from './Legend.tsx'
import { seriesColor } from './palette.ts'
import type { ChartSeries, ValueFormat } from './types.ts'

/** Default value format: locale-aware, at most 2 fraction digits. */
export function useValueFormat(format?: ValueFormat | undefined): ValueFormat {
  const f = useFormat()
  return format ?? ((n) => f.num(n, { maximumFractionDigits: 2 }))
}

/** Default axis format: compact notation (1.2K / 1.2万), or the caller's format. */
export function useAxisFormat(axisFormat?: ValueFormat | undefined, format?: ValueFormat | undefined): ValueFormat {
  const f = useFormat()
  return axisFormat ?? format ?? ((n) => formatNumber(n, { notation: 'compact', maximumFractionDigits: 1 }, f.lang))
}

/** Props the model hook reads. */
export interface ModelInput {
  series: readonly ChartSeries[]
  categories: readonly string[]
  kind: 'area' | 'line' | 'bar'
  format?: ValueFormat | undefined
  ariaLabel?: string | undefined
  hiddenIds?: readonly string[] | undefined
  onHiddenChange?: ((next: string[]) => void) | undefined
}

/**
 * Derive everything a series chart needs besides geometry.
 * @returns visible series with resolved colours, the legend items, the data table and the accessible summary.
 */
export function useSeriesModel({ series, categories, kind, format, ariaLabel, hiddenIds, onHiddenChange }: ModelInput) {
  const t = useT()
  const fmt = useValueFormat(format)
  const ids = useMemo(() => series.map((s) => s.id), [series])
  const { hidden, toggle } = useHidden(ids, hiddenIds, onHiddenChange)
  const all = useMemo(() => series.map((s, i) => ({ ...s, color: seriesColor(i, s.color) })), [series])
  const visible = all.filter((s) => !hidden.has(s.id))
  const legendItems: LegendItem[] = all.map((s) => ({ id: s.id, label: s.label, color: s.color, dashed: s.dashed }))
  const summary = ariaLabel ?? t('charts.summary', {
    kind: t(`charts.kind.${kind}`),
    points: categories.length,
    series: all.map((s) => { const e = extent(s.data); return t('charts.seriesSummary', { label: s.label, min: fmt(e.min), max: fmt(e.max), last: fmt(e.last) }) }).join('; '),
  })
  const table = {
    caption: summary,
    head: [t('charts.category'), ...all.map((s) => s.label)],
    rows: categories.map((c, i) => [c, ...all.map((s) => { const v = s.data[i]; return v == null ? '' : fmt(v) })]),
  }
  const empty = series.length === 0 || categories.length === 0 || series.every((s) => s.data.every((v) => v === null))
  return { t, fmt, hidden, toggle, all, visible, legendItems, summary, table, empty }
}
