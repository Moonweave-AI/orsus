/** Lab Badge and Count: status labels and attention counts. */
import type { ReactNode } from 'react'
import css from './lab.module.css'

/** Tone shared by badges and dots. */
export type LabTone = 'accent' | 'success' | 'warning' | 'danger' | 'info'

/**
 * Render a small status label.
 * @param props.v - fill tone; `outline` draws a hairline without fill.
 * @param props.dot - leading status dot tone; `neutral` draws the quiet dot.
 * @param props.children - caller-localized label.
 * @returns the badge element.
 */
export function Badge({ v, dot, children }: { v?: LabTone | 'outline' | undefined; dot?: LabTone | 'neutral' | undefined; children: ReactNode }) {
  return (
    <span className={css.badge} data-v={v}>
      {dot !== undefined && <span className={css.dot} data-v={dot === 'neutral' ? undefined : dot} />}
      {children}
    </span>
  )
}

/**
 * Render an attention count pill with tabular numerals.
 * @param props.n - the count to show.
 * @param props.quiet - use the neutral fill instead of the accent fill.
 * @returns the count element.
 */
export function Count({ n, quiet }: { n: number; quiet?: boolean | undefined }) {
  return <span className={css.count} data-v={quiet ? 'quiet' : undefined}>{n}</span>
}
