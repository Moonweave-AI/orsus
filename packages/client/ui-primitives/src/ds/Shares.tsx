/** Pictures of what a whole is made of: one bar in parts, upright strokes, ranked rows, and squares per hour or day. */
import type { CSSProperties, ReactNode } from 'react'
import clsx from 'clsx'
import { hueStyle, type CategoryHue } from './IconTile.tsx'
import css from './Shares.module.css'

/** One part of a whole. */
export interface SharePart {
  /** Stable id of the part. */
  id: string
  /** Caller-localized name. */
  name: string
  /** Recorded amount; zero and negative amounts take no space. */
  value: number
  /** Caller-localized amount, such as "24h 35m". */
  text: string
  /** Caller-localized explanation of the name, shown on hover. */
  hint?: string | undefined
  /** Fixed colour of a real category. Without it the part is a step of the one data colour. */
  hue?: CategoryHue | undefined
}

/**
 * Work out how much of the whole every part takes.
 * @param parts - Parts of one whole.
 * @returns Shares from 0 to 1 in the same order; all 0 when nothing was recorded.
 */
export function sharesOf(parts: readonly Pick<SharePart, 'value'>[]): readonly number[] {
  const amounts = parts.map(part => Number.isFinite(part.value) ? Math.max(0, part.value) : 0)
  const whole = amounts.reduce((sum, amount) => sum + amount, 0)
  return amounts.map(amount => whole === 0 ? 0 : amount / whole)
}

/** Props for {@link SplitBar} and {@link StrokeMeter}. */
export interface SharesProps {
  /** Parts in the order they are drawn. */
  parts: readonly SharePart[]
  /** Caller-localized name of the whole. */
  label: string
  /** Formats a share from 0 to 1 in the caller's language, such as "54%". */
  formatShare: (share: number) => string
  /** Extra class for placement. */
  className?: string | undefined
}

/** Style and marker of one part's colour. */
function colourOf(part: SharePart, index: number): { style: ReturnType<typeof hueStyle> | undefined; 'data-step': number | undefined } {
  return part.hue === undefined ? { style: undefined, 'data-step': Math.min(index, 3) } : { style: hueStyle(part.hue), 'data-step': undefined }
}

/** Name, amount and share of every part. */
function ShareFacts({ parts, shares, formatShare, list, item }: Pick<SharesProps, 'parts' | 'formatShare'> & {
  shares: readonly number[]
  list: string | undefined
  item: string | undefined
}) {
  return (
    <dl className={list}>
      {parts.map((part, index) => (
        <div key={part.id} className={item} title={part.hint}>
          <dt><i className={css.key} {...colourOf(part, index)} aria-hidden="true" />{part.name}</dt>
          <dd>{part.text}<span className={css.share}>{formatShare(shares[index] ?? 0)}</span></dd>
        </div>
      ))}
    </dl>
  )
}

/**
 * Render one bar in parts and, below it, a row with name, amount and share for every part.
 * @param props - Parts, name of the whole, and share format.
 * @returns The bar with its rows.
 */
export function SplitBar({ parts, label, formatShare, className }: SharesProps) {
  const shares = sharesOf(parts)
  return (
    <figure className={clsx(css.root, className)} aria-label={label}>
      <div className={css.split} aria-hidden="true">
        {parts.map((part, index) => {
          const { style, ...step } = colourOf(part, index)
          return shares[index] === 0 ? null : <i key={part.id} {...step} style={{ ...style, flexGrow: shares[index] }} />
        })}
      </div>
      <ShareFacts parts={parts} shares={shares} formatShare={formatShare} list={css.rows} item={css.row} />
    </figure>
  )
}

/** Number of strokes in a {@link StrokeMeter}. */
const STROKES = 48

/**
 * Share out the strokes so that their sum is exact and every recorded part has at least one.
 * @param shares - Shares from 0 to 1.
 * @returns Strokes per part.
 */
export function strokesOf(shares: readonly number[]): readonly number[] {
  const strokes = shares.map(share => share === 0 ? 0 : Math.max(1, Math.floor(share * STROKES)))
  const rest = (index: number): number => (shares[index] ?? 0) * STROKES - (strokes[index] ?? 0)
  const used = (): number => strokes.reduce((sum, count) => sum + count, 0)
  while (used() !== STROKES) {
    const step = used() < STROKES ? 1 : -1
    const order = strokes.map((_, index) => index).filter(index => step === 1 ? strokes[index] !== 0 : (strokes[index] ?? 0) > 1)
    if (order.length === 0) break
    const next = order.reduce((best, index) => step * (rest(index) - rest(best)) > 0 ? index : best)
    strokes[next] = (strokes[next] ?? 0) + step
  }
  return strokes
}

/**
 * Render a whole as upright strokes, with name, amount and share of every part below.
 * @param props - Parts, name of the whole, and share format.
 * @returns The meter.
 */
export function StrokeMeter({ parts, label, formatShare, className }: SharesProps) {
  const shares = sharesOf(parts)
  const strokes = strokesOf(shares)
  return (
    <figure className={clsx(css.root, className)} aria-label={label}>
      <div className={css.strokes} aria-hidden="true">
        {parts.flatMap((part, index) => Array.from({ length: strokes[index] ?? 0 }, (_, stroke) => <i key={`${part.id}:${stroke}`} {...colourOf(part, index)} />))}
      </div>
      <ShareFacts parts={parts} shares={shares} formatShare={formatShare} list={css.columns} item={css.columnFact} />
    </figure>
  )
}

/** One row of {@link RankBars}. */
export interface RankRow {
  /** Stable id of the row. */
  id: string
  /** Mark in front of the name, such as an avatar. */
  mark?: ReactNode
  /** Caller-localized name. */
  name: string
  /** Recorded amount that sets the length of the bar. */
  value: number
  /** Caller-localized amount. */
  text: string
  /** Quiet text after the amount. */
  note?: string | undefined
  /** Open the row. */
  onOpen?: (() => void) | undefined
}

/**
 * Render rows with a bar in the one data colour; the longest bar belongs to the largest amount.
 * @param props - Rows in the order to show, the caller-localized name of the list, and `dense` for rows inside a low card.
 * @returns The list.
 */
export function RankBars({ rows, label, dense = false, className }: {
  rows: readonly RankRow[]
  label: string
  dense?: boolean | undefined
  className?: string | undefined
}) {
  const most = Math.max(0, ...rows.map(row => row.value))
  return (
    <ul
      className={clsx(css.rank, className)} aria-label={label} data-dense={dense || undefined}
      style={{ '--rank-text': Math.max(...rows.map(row => row.text.length), 0) } as CSSProperties}
    >
      {rows.map(row => (
        <li key={row.id} data-open={row.onOpen !== undefined || undefined}>
          {row.mark}
          {row.onOpen === undefined ? <span className={css.rankName}>{row.name}</span> : <button type="button" className={css.rankName} onClick={row.onOpen}>{row.name}</button>}
          <span className={css.rankTrack} aria-hidden="true"><i style={{ width: `${most === 0 ? 0 : Math.max(0, row.value / most) * 100}%` }} /></span>
          <span className={css.rankText}>{row.text}</span>
          {row.note !== undefined && <span className={css.rankNote}>{row.note}</span>}
        </li>
      ))}
    </ul>
  )
}

/** One row of {@link HourGrid}. */
export interface GridRow {
  /** Stable id of the row. */
  id: string
  /** Mark or name in front of the squares. */
  head: ReactNode
  /** Recorded amounts, one per column. */
  cells: readonly { value: number; text: string }[]
}

/**
 * Render squares per hour or day; a stronger square means more. Squares without a record stay empty.
 * @param props - Rows, dates below the squares, caller-localized name, and the column of the present time.
 * @returns The grid.
 */
export function HourGrid({ rows, ticks, label, now, className }: {
  rows: readonly GridRow[]
  ticks: readonly { at: number; label: string }[]
  label: string
  now?: number | undefined
  className?: string | undefined
}) {
  const most = Math.max(0, ...rows.flatMap(row => row.cells.map(cell => cell.value)))
  return (
    <figure className={clsx(css.grid, className)} aria-label={label}>
      {rows.map(row => (
        <div key={row.id} className={css.gridRow}>
          <span className={css.gridHead}>{row.head}</span>
          <span className={css.cells}>
            {row.cells.map((cell, index) => (
              <i
                key={index} title={cell.text} role="img" aria-label={cell.text} data-now={index === now || undefined}
                data-level={cell.value <= 0 ? 0 : Math.max(1, Math.ceil(cell.value / most * 4))}
              />
            ))}
          </span>
        </div>
      ))}
      <div className={css.gridRow} aria-hidden="true">
        <span className={css.gridHead} />
        <span className={css.gridTicks}>{ticks.map(tick => <span key={tick.at} data-edge={tick.at <= 0 ? 'start' : tick.at >= 1 ? 'end' : undefined} style={{ left: `${tick.at * 100}%` }}>{tick.label}</span>)}</span>
      </div>
    </figure>
  )
}
