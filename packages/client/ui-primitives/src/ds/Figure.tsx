/** One recorded value with its unit, and how it changed against the period before. */
import type { ReactNode } from 'react'
import clsx from 'clsx'
import css from './Figure.module.css'

/** One number with its unit; a duration such as "45h 10m" has two. */
export interface FigurePart {
  /** Caller-formatted number, such as "1,782". */
  value: string
  /** Caller-localized unit or the rest of a comparison, such as "calls" or "of 10,000". */
  unit?: string | undefined
}

/** Props for {@link Figure}. */
export interface FigureProps {
  /** The number with its unit, or several that are read together. */
  parts: readonly FigurePart[]
  /** `lg` leads a page, `md` leads a card, `sm` stands in a row of small facts. */
  size?: 'sm' | 'md' | 'lg' | undefined
  /** Extra class for placement. */
  className?: string | undefined
}

/**
 * Render a number so that it stands out and its unit stays quiet.
 * @param props - Number parts, size, and class name.
 * @returns The figure.
 */
export function Figure({ parts, size = 'md', className }: FigureProps) {
  return (
    <span className={clsx(css.figure, className)} data-size={size}>
      {parts.map((part, index) => (
        // The parts of one figure never change their order, so the position identifies them.
        <span key={index} className={css.part}>
          {part.value}
          {part.unit !== undefined && <span className={css.unit}> {part.unit}</span>}
        </span>
      ))}
    </span>
  )
}

/** Props for {@link ChangeChip}. */
export interface ChangeChipProps {
  /** Direction of the change. */
  trend: 'up' | 'down' | 'flat'
  /** Caller-formatted amount without a sign, such as "12%". */
  text: string
  /** Whether the change is good, bad, or neither for the reader. */
  sentiment?: 'positive' | 'negative' | 'neutral' | undefined
  /** Caller-localized sentence for screen readers, such as "up 12 percent against last week". */
  label: string
}

const ARROW: Readonly<Record<ChangeChipProps['trend'], ReactNode>> = {
  up: <path d="M4 1.5 7 6.5H1z" />,
  down: <path d="M4 6.5 1 1.5h6z" />,
  flat: <path d="M1 3.25h6v1.5H1z" />,
}

/**
 * Render the change as a small tinted chip with an arrow.
 * @param props - Direction, amount, sentiment, and accessible text.
 * @returns The chip.
 */
export function ChangeChip({ trend, text, sentiment = 'neutral', label }: ChangeChipProps) {
  return (
    <span className={css.change} data-sentiment={sentiment} role="img" aria-label={label}>
      <svg viewBox="0 0 8 8" width="8" height="8" aria-hidden="true">{ARROW[trend]}</svg>
      {text}
    </span>
  )
}
