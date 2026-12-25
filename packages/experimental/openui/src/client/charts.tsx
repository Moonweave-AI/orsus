/** Bar, line, area, and share charts drawn with theme colours, a movable marker, and a table for screen readers. */

import { useState } from 'react'
import type { KeyboardEvent, ReactNode } from 'react'
import { LIMITS } from '../schema.ts'
import { useBlock } from './context.ts'
import type { PartProps } from './parts.tsx'
import { list, number, record, text } from './values.ts'
import css from './interface.module.css'

/** `undefined` stands for a point the answer gave no figure for; it is drawn as a gap, never as zero. */
type Figure = number | undefined

interface Series { readonly name: string; readonly values: Figure[] }

interface Data { readonly labels: string[]; readonly series: Series[]; readonly title: string }

function read(props: Record<string, unknown>): Data {
  const labels = list(props.labels, LIMITS.points).items.map(label => text(label))
  const series = list(props.series, LIMITS.series).items.map((entry) => {
    const { name, values } = record(entry)
    return { name: text(name), values: list(values, LIMITS.points).items.map(value => number(value)) }
  })
  return { labels, series, title: text(props.title) }
}

/** Move a marker with the arrow keys, Home, End, and Escape. */
function markerKeys(event: KeyboardEvent, at: number | undefined, count: number, set: (at: number | undefined) => void): void {
  const moves: Record<string, number | undefined> = {
    ArrowLeft: Math.max(0, (at ?? count) - 1),
    ArrowRight: Math.min(count - 1, (at ?? -1) + 1),
    Home: 0,
    End: count - 1,
    Escape: undefined,
  }
  if (!(event.key in moves) || count === 0) return
  event.preventDefault()
  set(moves[event.key])
}

/** Columns toggled off by the legend. The last shown entry cannot be turned off. */
function useHidden(count: number): { hidden: ReadonlySet<number>; toggle: (at: number) => void } {
  const [hidden, setHidden] = useState<ReadonlySet<number>>(new Set())
  return {
    hidden,
    toggle: (at) => {
      const next = new Set(hidden)
      if (!next.delete(at) && next.size < count - 1) next.add(at)
      setHidden(next)
    },
  }
}

/** Figures of a point as text; a dash when there is none. */
const figure = (value: Figure): string => value === undefined ? '–' : value.toLocaleString('en-US')

/** Stretches of points without a gap between them. */
function stretches(
  values: readonly Figure[], place: (value: number, column: number) => readonly [number, number],
): (readonly [number, number])[][] {
  const out: (readonly [number, number])[][] = []
  values.forEach((value, column) => {
    if (value === undefined) return
    if (column === 0 || values[column - 1] === undefined) out.push([])
    out.at(-1)?.push(place(value, column))
  })
  return out
}

/** The next round number at or above a value, so gridlines read easily. */
function ceiling(value: number): number {
  if (!Number.isFinite(value)) return Number.MAX_VALUE
  if (value <= 0) return 1
  const unit = 10 ** Math.floor(Math.log10(value))
  const rounded = ([1, 1.5, 3, 6, 10].find(step => step * unit >= value) ?? 10) * unit
  return Number.isFinite(rounded) ? rounded : value
}

function Chart({ data, kind }: { data: Data; kind: 'bar' | 'line' | 'area' }): ReactNode {
  const { t } = useBlock()
  const [active, setActive] = useState<number>()
  const { hidden, toggle } = useHidden(data.series.length)
  const count = Math.max(data.labels.length, ...data.series.map(entry => entry.values.length))
  const shown = data.series.map((entry, index) => ({ ...entry, index })).filter(entry => !hidden.has(entry.index))
  const all = shown.flatMap(entry => entry.values.filter(value => value !== undefined))
  const floor = Math.min(0, ...all)
  const peak = Math.max(0, ...all)
  const rawSpan = peak - floor
  const top = Number.isFinite(rawSpan) && Number.isFinite(ceiling(rawSpan) + floor)
    ? ceiling(rawSpan) + floor
    : peak
  const fullSpan = top - floor
  const height = (value: number): number => (
    Number.isFinite(fullSpan)
      ? ((value - floor) / (fullSpan || 1)) * 100
      : ((value / 2 - floor / 2) / ((top / 2 - floor / 2) || 1)) * 100
  )
  const tickValue = (step: number): number => (
    Number.isFinite(fullSpan) ? floor + (fullSpan * step) / 3 : floor * (1 - step / 3) + top * (step / 3)
  )
  const zero = height(0)
  const x = (at: number) => ((at + 0.5) / count) * 100
  const at = active !== undefined && active < count ? active : undefined
  // A few categories are all named; a longer axis shows its first, middle, and last label.
  const named = (column: number): boolean => count <= 6 || column === 0 || column === Math.floor((count - 1) / 2) || column === count - 1
  return (
    <figure className={css.chart}>
      {data.title !== '' && <figcaption className={css.meta}>{data.title}</figcaption>}
      <div className={css.graph}>
        <div className={css.ticks} aria-hidden="true">
          {[0, 1.5, 3].map(step => (
            <span key={step} style={{ bottom: `${(step / 3) * 100}%` }}>
              {tickValue(step).toLocaleString('en-US', { maximumFractionDigits: 1 })}
            </span>
          ))}
        </div>
        <div
          className={css.plot}
          role="group"
          tabIndex={0}
          aria-label={t('chart.label', { summary: data.title || data.series.map(entry => entry.name).join(', ') })}
          onPointerMove={(event) => {
            const box = event.currentTarget.getBoundingClientRect()
            if (box.width === 0) return
            setActive(Math.min(count - 1, Math.max(0, Math.floor(((event.clientX - box.left) / box.width) * count))))
          }}
          onPointerLeave={() => { setActive(undefined) }}
          onBlur={() => { setActive(undefined) }}
          onKeyDown={(event) => { markerKeys(event, at, count, setActive) }}
        >
          {[0, 1.5, 3].map(step => <span key={step} className={css.gridline} style={{ bottom: `${(step / 3) * 100}%` }} />)}
          {floor < 0 && <span className={css.gridline} data-zero="" style={{ bottom: `${zero}%` }} />}
          <div className={css.drawn} data-kind={kind}>
            {kind === 'bar'
              ? Array.from({ length: count }, (_, column) => (
                <span key={column} className={css.group}>
                  {shown.map((entry) => {
                    // A bar stands on the zero line or hangs from it.
                    const end = height(entry.values[column] ?? 0)
                    return (
                      <span key={entry.index} className={css.bar} data-series={entry.index} data-below={end < zero || undefined}
                        style={{ bottom: `${Math.min(end, zero)}%`, height: `${Math.abs(end - zero)}%` }} />
                    )
                  })}
                </span>
              ))
              : (
                <svg className={css.lines} viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
                  {shown.map((entry) => {
                    const parts = stretches(entry.values, (value, column) => [x(column), 100 - height(value)])
                    const lineOf = (points: readonly (readonly [number, number])[]): string =>
                      points.map(([px, py], column) => `${column === 0 ? 'M' : 'L'}${px} ${py}`).join('')
                    return (
                      <g key={entry.index} data-series={entry.index}>
                        {kind === 'area' && parts.filter(points => points.length > 1).map(points => (
                          <path key={points[0]?.[0]} className={css.area}
                            d={`${lineOf(points)}L${points.at(-1)?.[0]} ${100 - zero}L${points[0]?.[0]} ${100 - zero}Z`} />
                        ))}
                        {/* A point without neighbours is a line to itself, which the round ends draw as a dot. */}
                        <path className={css.stroke} d={parts.map(points => lineOf(points.length === 1 ? [...points, ...points] : points)).join('')} />
                      </g>
                    )
                  })}
                </svg>
              )}
          </div>
          {at !== undefined && (
            <>
              <span className={css.cursor} style={{ left: `${x(at)}%` }} />
              {kind !== 'bar' && shown.map((entry) => {
                const value = entry.values[at]
                return value !== undefined && (
                  <span key={entry.index} className={css.point} data-series={entry.index}
                    style={{ left: `${x(at)}%`, bottom: `${height(value)}%` }} />
                )
              })}
              {/* Beside the marked column, on the side with more room, so it never covers the marked point. */}
              <span className={css.tip} role="status" data-side={x(at) < 50 ? 'after' : 'before'}
                style={x(at) < 50 ? { left: `${((at + 1) / count) * 100}%` } : { right: `${100 - (at / count) * 100}%` }}>
                <strong>{data.labels[at] ?? at + 1}</strong>
                {shown.map(entry => (
                  <span key={entry.index} className={css.tipRow}>
                    <span className={css.swatch} data-series={entry.index} aria-hidden="true" />
                    {entry.name}
                    <span className={css.tipValue}>{figure(entry.values[at])}</span>
                  </span>
                ))}
              </span>
            </>
          )}
        </div>
        <div className={css.axis} aria-hidden="true">
          {Array.from({ length: count }, (_, column) => <span key={column}>{named(column) ? data.labels[column] : ''}</span>)}
        </div>
      </div>
      {data.series.length > 1 && (
        <ul className={css.legend} aria-label={t('chart.series')}>
          {data.series.map((entry, index) => (
            <li key={index}>
              <button type="button" aria-pressed={!hidden.has(index)} onClick={() => { toggle(index) }}>
                <span className={css.swatch} data-series={index} aria-hidden="true" />{entry.name}
              </button>
            </li>
          ))}
        </ul>
      )}
      <table className={css.hidden}>
        <caption>{data.title}</caption>
        <thead>
          <tr><td />{data.series.map((entry, index) => <th key={index} scope="col">{entry.name}</th>)}</tr>
        </thead>
        <tbody>
          {Array.from({ length: count }, (_, row) => (
            <tr key={row}>
              <th scope="row">{data.labels[row]}</th>
              {data.series.map((entry, index) => <td key={index}>{entry.values[row] ?? '–'}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  )
}

/** Bars by label. */
export function BarChart({ props }: PartProps): ReactNode {
  return <Chart data={read(props)} kind="bar" />
}

/** Lines over ordered labels. */
export function LineChart({ props }: PartProps): ReactNode {
  return <Chart data={read(props)} kind="line" />
}

/** Lines with the space below filled. */
export function AreaChart({ props }: PartProps): ReactNode {
  return <Chart data={read(props)} kind="area" />
}

/** One bar divided by share, with each entry's figure and percentage. */
export function ShareChart({ props }: PartProps): ReactNode {
  const { t } = useBlock()
  const [active, setActive] = useState<number>()
  const entries = list(props.labels).items.map((label, index) => ({
    index, label: text(label), given: number(list(props.values).items[index]),
  })).map(entry => ({ ...entry, value: Math.max(0, entry.given ?? 0) }))
  const { hidden, toggle } = useHidden(entries.length)
  const shown = entries.filter(entry => !hidden.has(entry.index))
  const rawTotal = shown.reduce((sum, entry) => sum + entry.value, 0)
  const scale = Number.isFinite(rawTotal) ? 1 : (shown.length || 1)
  const total = (scale === 1 ? rawTotal : shown.reduce((sum, entry) => sum + entry.value / scale, 0)) || 1
  const shareValue = (value: number): number => (value / scale) / total
  const share = (value: number) => `${Math.round(shareValue(value) * 100)}%`
  const title = text(props.title)
  return (
    <figure className={css.chart}>
      {title !== '' && <figcaption className={css.meta}>{title}</figcaption>}
      <div
        className={css.share}
        role="group"
        tabIndex={0}
        aria-label={t('chart.label', { summary: `${title} ${shown.map(entry => `${entry.label} ${share(entry.value)}`).join(', ')}`.trim() })}
        onPointerLeave={() => { setActive(undefined) }}
        onBlur={() => { setActive(undefined) }}
        onKeyDown={(event) => {
          const at = shown.findIndex(entry => entry.index === active)
          markerKeys(event, at < 0 ? undefined : at, shown.length, (next) => {
            setActive(next === undefined ? undefined : shown[next]?.index)
          })
        }}
      >
        {shown.map(entry => (
          <span key={entry.index} className={css.slice} data-series={entry.index % LIMITS.series}
            data-dim={active !== undefined && active !== entry.index || undefined}
            style={{ flexGrow: shareValue(entry.value) }}
            onPointerEnter={() => { setActive(entry.index) }} />
        ))}
      </div>
      <ul className={`${css.legend} ${css.shares}`} aria-label={t('chart.series')}>
        {entries.map(entry => (
          <li key={entry.index}>
            <button type="button" aria-pressed={!hidden.has(entry.index)} data-active={active === entry.index || undefined}
              onClick={() => { toggle(entry.index) }}>
              <span className={css.swatch} data-series={entry.index % LIMITS.series} aria-hidden="true" />
              <span className={css.shareName}>{entry.label}</span>
              <span>{figure(entry.given)}</span>
              <span className={css.sharePart}>{hidden.has(entry.index) || entry.given === undefined ? '' : share(entry.value)}</span>
            </button>
          </li>
        ))}
      </ul>
    </figure>
  )
}
