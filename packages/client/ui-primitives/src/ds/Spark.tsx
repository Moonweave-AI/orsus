/** A small picture of recorded values over time that stands below or beside one number. */
import { useId } from 'react'
import clsx from 'clsx'
import { usePlotReading } from './plot-reading.ts'
import css from './Spark.module.css'

/** One recorded value. */
export interface SparkPoint {
  /** Recorded value; negative values are drawn from the lowest value upwards. */
  value: number
  /** Caller-localized text with date and value, such as "12 December: 4 runs". */
  text: string
}

/** Props for {@link Spark}. */
export interface SparkProps {
  /** Recorded values, oldest first. Nothing is drawn for fewer than two. */
  points: readonly SparkPoint[]
  /** `columns` for amounts per day, `line` for a level that goes on between the points. */
  form?: 'columns' | 'line' | undefined
  /** Caller-localized text below the left end, such as "11 Dec". */
  from?: string | undefined
  /** Caller-localized text below the right end, such as "Today". */
  to?: string | undefined
  /** Caller-localized sentence that says what the picture shows. */
  label: string
  /** Height of the drawing area in pixels. */
  height?: number | undefined
  /** Extra class for placement. */
  className?: string | undefined
}

const WIDTH = 200

/**
 * Scale the values to the drawn range. Amounts start at zero; a level uses the range it moved in.
 * @param values - Recorded values.
 * @param form - Drawn form.
 * @returns Heights from 0 to 1.
 */
function heights(values: readonly number[], form: 'columns' | 'line'): readonly number[] {
  const low = form === 'columns' ? Math.min(0, ...values) : Math.min(...values)
  const span = Math.max(...values) - low
  return values.map(value => span === 0 ? (form === 'columns' ? 0 : 0.5) : (value - low) / span)
}

/**
 * Render the picture. The value under the pointer, or chosen with the arrow keys, is written above it.
 * @param props - Values, form, dates, accessible text, and height.
 * @returns The picture, or `null` when there is no history to show.
 */
export function Spark({ points, form = 'columns', from, to, label, height = 40, className }: SparkProps) {
  const wash = useId()
  const usable = points.length >= 2 && points.every(point => Number.isFinite(point.value))
  const drawn = usable ? heights(points.map(point => point.value), form) : []
  const place = (index: number): number => form === 'columns' ? (index + 0.5) / drawn.length : index / (drawn.length - 1)
  const reading = usePlotReading(drawn.map((_, index) => place(index)))
  if (!usable) return null
  const line = drawn.map((share, index) => `${(place(index) * WIDTH).toFixed(1)} ${(height - 2 - share * (height - 4)).toFixed(1)}`)
  const read = reading.at === undefined ? undefined : points[reading.at]
  return (
    <figure className={clsx(css.root, className)} aria-label={label}>
      <div className={css.plot} style={{ height }} data-form={form} data-reading={read === undefined ? undefined : ''} tabIndex={0} role="img" aria-label={read?.text ?? label} {...reading.handlers}>
        {form === 'columns'
          ? drawn.map((share, index) => (
            <i
              key={index} className={css.column} data-last={index === drawn.length - 1 || undefined}
              data-read={index === reading.at || undefined}
              data-none={share === 0 || undefined} style={{ height: `${(share * 100).toFixed(1)}%` }}
            />
          ))
          : (
            <svg viewBox={`0 0 ${WIDTH} ${height}`} preserveAspectRatio="none" aria-hidden="true">
              <defs><linearGradient id={wash} x1="0" x2="0" y1="0" y2="1"><stop className={css.washTop} offset="0" /><stop className={css.washEnd} offset="1" /></linearGradient></defs>
              <path d={`M${line.join('L')}L${WIDTH} ${height}L0 ${height}Z`} fill={`url(#${wash})`} />
              <path className={css.line} d={`M${line.join('L')}`} />
            </svg>
          )}
        {read !== undefined && reading.at !== undefined && (
          <span className={css.value} style={{ left: `${(place(reading.at) * 100).toFixed(2)}%` }} data-edge={place(reading.at) < 0.3 ? 'start' : place(reading.at) > 0.7 ? 'end' : undefined}>{read.text}</span>
        )}
      </div>
      {(from !== undefined || to !== undefined) && <figcaption className={css.dates}><span>{from}</span><span>{to}</span></figcaption>}
    </figure>
  )
}
