/** Spend-against-limit bar shared by the Home and Planner pages. */

import type { CSSProperties, ReactNode } from 'react'

/**
 * Render a limited budget as a labelled progress bar followed by its text.
 * @param props - bar state, accessible name, value text, page class names, and the page's fill custom property.
 * @returns the meter.
 */
export function BudgetMeter({ percent, over, label, text, classes, fillProperty }: {
  readonly percent: number
  readonly over: boolean
  readonly label: string
  readonly text: string
  readonly classes: Readonly<Record<string, string | undefined>>
  readonly fillProperty: `--${string}`
}): ReactNode {
  return (
    <span className={classes.budget}>
      <span
        className={classes.track}
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        aria-valuetext={text}
      >
        <span className={classes.fill} data-over={over ? 'true' : undefined} style={{ [fillProperty]: `${percent}%` } as CSSProperties} />
      </span>
      <span className={classes.amount}>{text}</span>
    </span>
  )
}
