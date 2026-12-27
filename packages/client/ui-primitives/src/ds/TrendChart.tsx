/** Recorded values over time against a plan or an earlier period, with a scale, marked events, and the exact value under the pointer. */
import { useId, useMemo, type ReactNode } from 'react'
import clsx from 'clsx'
import { usePlotReading } from './plot-reading.ts'
import css from './TrendChart.module.css'

/** One position in the chart; both axes run from 0 to 1, with 0 at the left and the bottom. */
export interface TrendPoint {
  /** Position in time. */
  x: number
  /** Value. */
  y: number
  /** Caller-localized text shown when the point is read, such as "12 Dec: 41 percent". Points without a text cannot be read. */
  text?: string | undefined
}

/** A line of the scale on the left. */
export interface TrendScale {
  /** Height from 0 to 1. */
  at: number
  /** Caller-localized value, such as "50%". */
  label: string
}

/** An event drawn on the line. */
export interface TrendMark extends TrendPoint {
  /** Caller-localized short text, such as "Export stuck". */
  label: string
  /** Icon in front of the text. */
  icon?: ReactNode
}

/** A date below the chart. */
export interface TrendTick {
  /** Position from 0 to 1. */
  at: number
  /** Caller-localized date. */
  label: string
  /** Whether this is today. */
  current?: boolean | undefined
}

/** Props for {@link TrendChart}. */
export interface TrendChartProps {
  /** Recorded points, oldest first. With fewer than two, only the plan, the scale and the ticks are drawn. */
  points: readonly TrendPoint[]
  /** First and last point of the plan, drawn as a dashed line. */
  plan?: readonly [TrendPoint, TrendPoint] | undefined
  /** Where the line ends when the work goes on at the same pace. */
  forecast?: TrendPoint | undefined
  /** Events on the line. */
  marks?: readonly TrendMark[] | undefined
  /** Values of an earlier period, drawn as a quiet line behind the recorded points. */
  before?: readonly TrendPoint[] | undefined
  /** Lines of the scale with their values on the left. */
  scale?: readonly TrendScale[] | undefined
  /** Dates below the chart. */
  ticks?: readonly TrendTick[] | undefined
  /** Text at the right end of the plan line. */
  planLabel?: string | undefined
  /** Text at the right end of the forecast. */
  forecastLabel?: string | undefined
  /** Height of the drawing area in pixels. */
  height?: number | undefined
  /** Caller-localized sentence that says what the picture shows. */
  label: string
  /** Extra class for placement. */
  className?: string | undefined
}

const WIDTH = 600

/** Height in pixels one text at the right end needs; closer texts are drawn below each other. */
const SIDE_TEXT_HEIGHT = 16

/**
 * Limit a value to the drawn range.
 * @param value - Any number; not-a-number counts as 0.
 * @returns A number from 0 to 1.
 */
function unit(value: number): number {
  return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0
}

/**
 * Join the points with straight lines, so that the picture claims nothing between two recorded values.
 * @param points - At least one point.
 * @param height - Height of the drawing area.
 * @returns SVG path data.
 */
function line(points: readonly TrendPoint[], height: number): string {
  return `M${points.map(point => `${(unit(point.x) * WIDTH).toFixed(1)} ${(height - unit(point.y) * height).toFixed(1)}`).join('L')}`
}

/**
 * Read the value the drawn line has at a position, so that an event sits on the line between two recorded points.
 * @param points - Recorded points, oldest first.
 * @param x - Position in time from 0 to 1.
 * @returns Value from 0 to 1; before the first and after the last point their value, 0 without points.
 */
export function trendValueAt(points: readonly TrendPoint[], x: number): number {
  const after = points.findIndex(point => point.x >= x)
  const right = points[after === -1 ? points.length - 1 : after]
  const left = points[after - 1]
  if (right === undefined) return 0
  if (left === undefined || right.x === left.x || after === -1) return unit(right.y)
  return unit(left.y + (right.y - left.y) * (x - left.x) / (right.x - left.x))
}

/**
 * Place an HTML element at a chart position.
 * @param point - Chart position.
 * @returns Inline style with percentages.
 */
function place(point: TrendPoint): { left: string; top: string } {
  return { left: `${unit(point.x) * 100}%`, top: `${(1 - unit(point.y)) * 100}%` }
}

/**
 * Tell which side of the chart a text at a position would cross.
 * @param point - Chart position.
 * @returns The near side, or `undefined` where a centred text fits.
 */
function edgeOf(point: TrendPoint): 'start' | 'end' | undefined {
  return point.x < 0.12 ? 'start' : point.x > 0.88 ? 'end' : undefined
}

/**
 * Render the chart. It fills the width of its container and keeps line widths while it stretches.
 * @param props - Points, plan, earlier period, forecast, events, scale, ticks, height, and accessible text.
 * @returns The chart.
 */
export function TrendChart({
  points, plan, before, forecast, marks = [], scale = [], ticks = [], planLabel, forecastLabel, height = 68, label, className,
}: TrendChartProps) {
  const wash = useId()
  const readable = useMemo(() => points.filter(point => point.text !== undefined), [points])
  const reading = usePlotReading(readable.map(point => unit(point.x)))
  const path = useMemo(() => points.length < 2 ? undefined : line(points, height), [points, height])
  const last = points.at(-1)
  const first = points[0]
  const near = reading.at === undefined ? undefined : readable[reading.at]
  const activeSpot: TrendPoint | undefined = near === undefined
    ? undefined
    : reading.pointerX !== undefined && first !== undefined && last !== undefined && points.length >= 2
      ? (() => {
        const x = Math.min(unit(last.x), Math.max(unit(first.x), unit(reading.pointerX)))
        return { x, y: trendValueAt(points, x), text: near.text }
      })()
      : near
  const below = planLabel !== undefined && plan !== undefined && forecast !== undefined
    && Math.abs(plan[1].y - forecast.y) * height < SIDE_TEXT_HEIGHT
  return (
    <figure
      className={clsx(css.root, className)} aria-label={label} data-scale={scale.length > 0 || undefined}
      data-side={planLabel !== undefined || forecastLabel !== undefined || undefined}
    >
      <div
        className={css.plot} style={{ height }} role="img" aria-label={near?.text ?? label}
        tabIndex={readable.length > 0 ? 0 : undefined} {...reading.handlers}
      >
        {scale.map(entry => (
          <span key={entry.at} className={css.level} style={{ top: `${(1 - unit(entry.at)) * 100}%` }}><span>{entry.label}</span></span>
        ))}
        <svg className={css.lines} viewBox={`0 0 ${WIDTH} ${height}`} preserveAspectRatio="none" aria-hidden="true">
          <defs>
            <linearGradient id={wash} x1="0" x2="0" y1="0" y2="1">
              <stop className={css.washTop} offset="0" />
              <stop className={css.washEnd} offset="1" />
            </linearGradient>
          </defs>
          {path !== undefined && first !== undefined && last !== undefined && (
            <path d={`${path}L${(unit(last.x) * WIDTH).toFixed(1)} ${height}L${(unit(first.x) * WIDTH).toFixed(1)} ${height}Z`} fill={`url(#${wash})`} />
          )}
          {before !== undefined && before.length > 1 && <path className={css.before} d={line(before, height)} />}
          {plan !== undefined && <path className={css.plan} d={line(plan, height)} />}
          {forecast !== undefined && last !== undefined && <path className={css.forecast} d={line([last, forecast], height)} />}
          {path !== undefined && <path className={css.curve} d={path} pathLength={1} />}
        </svg>
        {activeSpot !== undefined && <span className={css.cursor} style={{ left: place(activeSpot).left }} />}
        {marks.map(mark => (
          <span key={`${mark.label}:${mark.x}`} className={css.mark} style={place(mark)} data-edge={edgeOf(mark)}>
            <span className={css.call} data-quiet={activeSpot !== undefined || undefined}>{mark.icon}{mark.label}</span>
          </span>
        ))}
        {last !== undefined && activeSpot === undefined && <span className={css.last} style={place(last)} />}
        {activeSpot !== undefined && near !== undefined && (
          <span className={css.near} style={place(activeSpot)} data-edge={edgeOf(activeSpot)}>
            <span className={css.value}>{near.text}</span></span>
        )}
        {planLabel !== undefined && plan !== undefined && <span className={css.side} style={{ top: place(plan[1]).top }}>{planLabel}</span>}
        {forecastLabel !== undefined && forecast !== undefined && (
          <span className={css.side} data-forecast="" data-below={below || undefined} style={{ top: place(forecast).top }}>{forecastLabel}</span>
        )}
      </div>
      {ticks.length > 0 && (
        <div className={css.ticks}>
          {ticks.map(tick => (
            <span
              key={`${tick.at}:${tick.label}`} data-current={tick.current || undefined}
              data-edge={tick.at <= 0 ? 'start' : tick.at >= 1 ? 'end' : undefined} style={{ left: `${unit(tick.at) * 100}%` }}
            >
              {tick.label}
            </span>
          ))}
        </div>
      )}
    </figure>
  )
}
