/** Public data and prop types shared by the chart kit. */
import type { ReactNode } from 'react'

/** Formats a data value for tooltips, labels and summaries. */
export type ValueFormat = (value: number) => string

/** One series of a cartesian chart. `null` marks a missing point. */
export interface ChartSeries {
  id: string
  label: string
  data: readonly (number | null)[]
  /** Categorical name (`indigo`, `emerald`, ...) or any CSS colour. Defaults to the palette in series order. */
  color?: string | undefined
  /** Dashed 1.5px stroke, drawn as a comparison series (for example the previous period). */
  dashed?: boolean | undefined
}

/** Props every chart accepts. */
export interface ChartCommon {
  /** Screen-reader summary; generated from the data when omitted. */
  ariaLabel?: string | undefined
  className?: string | undefined
  /** Plot height in pixels. */
  height?: number | undefined
  /** Shows a skeleton and sets `aria-busy`. */
  loading?: boolean | undefined
  /** Replaces the default empty-state text. */
  emptyLabel?: ReactNode
}

/** A row in a chart tooltip. */
export interface TooltipRow { label: string; value: string; color?: string | undefined; dashed?: boolean | undefined; muted?: boolean | undefined }

/** Tooltip content and anchor (plot-relative pixels). */
export interface TooltipData { x: number; y: number; title?: string | undefined; rows: readonly TooltipRow[]; footer?: ReactNode }
