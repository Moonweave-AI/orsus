/** A quantity of the last seven days: its calculation from recorded events, how it is written, and its card. */
import type { ReactNode } from 'react'
import type { ChangeChipProps, FigurePart } from './Figure.tsx'
import { Spark } from './Spark.tsx'
import { StatCard } from './StatCard.tsx'

/** Days one picture covers. */
const FIGURE_DAYS = 14
/** Days the leading number and the change cover. */
const WEEK_DAYS = 7

/** Amount recorded on one local day. */
export interface DayAmount {
  /** Local midnight in epoch milliseconds. */
  readonly day: number
  /** Recorded amount. */
  readonly value: number
}

/** One quantity of the last seven days with its daily history. */
export interface WeekFigure {
  /** Amount of the last seven days. */
  readonly value: number
  /** Difference to the seven days before; absent when nothing was recorded that long ago. */
  readonly change?: number | undefined
  /** Recorded days, oldest first. */
  readonly days: readonly DayAmount[]
}

/** One recorded event with its amount. */
export interface FigureEntry {
  /** Epoch milliseconds. */
  readonly at: number
  /** Amount the event adds. */
  readonly amount: number
}

/** A duration in the two units that matter for reading. */
export interface DurationParts {
  /** Whole hours. */
  readonly hours: number
  /** Whole minutes after the hours. */
  readonly minutes: number
}

/**
 * Find the local midnights of the days a picture covers.
 * @param now - present instant in epoch milliseconds.
 * @returns fourteen midnights, oldest first; the last one starts today.
 */
export function figureDays(now: number): readonly number[] {
  return Array.from({ length: FIGURE_DAYS }, (_, index) => {
    const date = new Date(now)
    date.setHours(0, 0, 0, 0)
    date.setDate(date.getDate() - (FIGURE_DAYS - 1 - index))
    return date.getTime()
  })
}

/** Middle value, which one very long wait cannot move. */
function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  const upper = sorted[middle] ?? 0
  return sorted.length % 2 === 1 ? upper : (upper + (sorted[middle - 1] ?? 0)) / 2
}

const sum = (values: readonly number[]): number => values.reduce((total, value) => total + value, 0)

/**
 * Group recorded events by local day and compare the last seven days with the seven before.
 * @param entries - recorded events in any order; later ones than `now` are ignored.
 * @param now - present instant in epoch milliseconds.
 * @param join - `sum` adds the amounts, and a day without an event counts as zero; `median` takes the middle amount and
 * leaves such a day out.
 * @returns the figure, or `undefined` when the days covered hold no event.
 */
export function weekFigure(entries: readonly FigureEntry[], now: number, join: 'sum' | 'median'): WeekFigure | undefined {
  const joined = join === 'sum' ? sum : median
  const starts = figureDays(now)
  const from = starts[0] ?? now
  const week = starts[FIGURE_DAYS - WEEK_DAYS] ?? now
  const known = entries.filter(entry => entry.at <= now)
  const recent = known.filter(entry => entry.at >= from)
  if (recent.length === 0) return undefined
  const amounts = (low: number, high: number): number[] => (
    recent.filter(entry => entry.at >= low && entry.at < high).map(entry => entry.amount)
  )
  const first = Math.min(...known.map(entry => entry.at))
  const days = starts.flatMap((day, index) => {
    const end = starts[index + 1] ?? Infinity
    if (end <= first) return []
    const values = amounts(day, end)
    return values.length === 0 && join === 'median' ? [] : [{ day, value: values.length === 0 ? 0 : joined(values) }]
  })
  const present = amounts(week, Infinity)
  const before = amounts(from, week)
  if (present.length === 0 && join === 'median') return undefined
  const value = present.length === 0 ? 0 : joined(present)
  return { value, days, ...(before.length === 0 ? {} : { change: value - joined(before) }) }
}

/**
 * Split a duration into hours and minutes.
 * @param ms - duration in milliseconds; the sign is ignored.
 * @returns whole hours and rounded minutes.
 */
export function durationParts(ms: number): DurationParts {
  const minutes = Math.round(Math.abs(ms) / 60_000)
  return { hours: Math.floor(minutes / 60), minutes: minutes % 60 }
}

/** Caller-localized words of a week figure. */
export interface WeekFigureWords {
  /** Unit after a number of hours. */
  readonly hours: string
  /** Unit after a number of minutes. */
  readonly minutes: string
  /** Name of the present day below the picture. */
  readonly today: string
  /** The change when both weeks are equal. */
  readonly same: string
  /** Spoken change upwards. */
  readonly more: (amount: string) => string
  /** Spoken change downwards. */
  readonly less: (amount: string) => string
  /** Quiet text without a change, naming the period. */
  readonly last: string
  /** Quiet text after a change, naming the earlier period. */
  readonly before: string
  /** Spoken name of the picture. */
  readonly picture: (label: string) => string
}

/** How one quantity is written. */
export interface FigureWriting {
  /** The number with its units, for the large figure. */
  readonly parts: (value: number) => FigurePart[]
  /** The same as one line of text. */
  readonly text: (value: number) => string
}

/**
 * Write a number of things.
 * @param locale - display language.
 * @param one - unit after exactly one.
 * @param many - unit after every other number.
 * @returns how the number is written.
 */
export function countWriting(locale: string | undefined, one: string, many: string): FigureWriting {
  const amount = new Intl.NumberFormat(locale)
  const unit = (value: number): string => value === 1 ? one : many
  return { parts: value => [{ value: amount.format(value), unit: unit(value) }], text: value => `${amount.format(value)} ${unit(value)}` }
}

/**
 * Write a duration in hours and minutes.
 * @param locale - display language.
 * @param words - units.
 * @returns how the duration is written.
 */
export function durationWriting(locale: string | undefined, words: Pick<WeekFigureWords, 'hours' | 'minutes'>): FigureWriting {
  const amount = new Intl.NumberFormat(locale)
  const parts = (value: number): FigurePart[] => {
    const { hours, minutes } = durationParts(value)
    if (hours === 0) return [{ value: minutes === 0 ? '<1' : amount.format(minutes), unit: words.minutes }]
    return [
      { value: amount.format(hours), unit: words.hours },
      ...(minutes === 0 ? [] : [{ value: amount.format(minutes), unit: words.minutes }]),
    ]
  }
  return { parts, text: value => parts(value).map(part => `${part.value} ${part.unit ?? ''}`).join(' ') }
}

/** Props for {@link WeekCard}. */
export interface WeekCardProps {
  /** The quantity; without a record the card is left out. */
  readonly figure: WeekFigure | undefined
  /** Caller-localized name of the quantity. */
  readonly label: string
  /** 16 px icon in front of the label. */
  readonly icon: ReactNode
  /** How the quantity is written. */
  readonly writing: FigureWriting
  /** Caller-localized words. */
  readonly words: WeekFigureWords
  /** Display language. */
  readonly locale: string | undefined
  /** Present instant in epoch milliseconds. */
  readonly now: number
  /** Which direction is good; without one the change stays neutral. */
  readonly better?: 'more' | 'less' | undefined
  /** Picture as columns for amounts per day or as a line for a level. */
  readonly form?: 'columns' | 'line' | undefined
  /** Caller-localized name of the page the card opens. */
  readonly openLabel?: string | undefined
  /** Open the page with the details. */
  readonly onOpen?: (() => void) | undefined
}

function changeOf(figure: WeekFigure, { writing, words, better }: Pick<WeekCardProps, 'writing' | 'words' | 'better'>): ChangeChipProps | undefined {
  if (figure.change === undefined) return undefined
  if (figure.change === 0) return { trend: 'flat', text: words.same, sentiment: 'neutral', label: words.same }
  const rises = figure.change > 0
  const text = writing.text(Math.abs(figure.change))
  return {
    trend: rises ? 'up' : 'down',
    text,
    sentiment: better === undefined ? 'neutral' : rises === (better === 'more') ? 'positive' : 'negative',
    label: rises ? words.more(text) : words.less(text),
  }
}

/**
 * Render one week figure with its change and its days.
 * @param props - Quantity, words, direction, and the page it opens.
 * @returns The card, or nothing without a record.
 */
export function WeekCard(props: WeekCardProps): ReactNode {
  const { figure, label, icon, writing, words, locale, now, form, openLabel, onOpen } = props
  if (figure === undefined) return null
  const date = new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric' })
  const dayLabel = (day: number): string => now - day < 86_400_000 ? words.today : date.format(day)
  const first = figure.days[0]
  const last = figure.days.at(-1)
  const change = changeOf(figure, props)
  return (
    <StatCard
      icon={icon} label={label} parts={writing.parts(figure.value)} change={change}
      note={change === undefined ? words.last : words.before} openLabel={openLabel} onOpen={onOpen}
    >
      {figure.days.length >= 2 && first !== undefined && last !== undefined
        ? (
          <Spark
            form={form} label={words.picture(label)} from={dayLabel(first.day)} to={dayLabel(last.day)}
            points={figure.days.map(day => ({ value: day.value, text: `${dayLabel(day.day)}: ${writing.text(day.value)}` }))}
          />
        )
        : undefined}
    </StatCard>
  )
}
