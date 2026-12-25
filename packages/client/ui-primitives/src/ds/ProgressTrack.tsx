/** A thin progress bar that can also mark where the work should be by now. */
import clsx from 'clsx'
import { hueStyle, type CategoryHue } from './IconTile.tsx'
import css from './ProgressTrack.module.css'

/** Props for {@link ProgressTrack}. */
export interface ProgressTrackProps {
  /** Done share from 0 to 1; values outside are clamped. */
  value: number
  /** Share expected by now, drawn as a small mark; omit it when there is no plan. */
  expected?: number | undefined
  /** Colour of the filled part: a status, or the hue of the entity. */
  tone?: 'data' | 'success' | 'warning' | 'danger' | CategoryHue | undefined
  /** Caller-localized accessible name, such as "Progress of v2.0 launch". */
  label: string
  /** Caller-localized value text, such as "54 percent, 66 expected". */
  valueText?: string | undefined
  /** Extra class for placement. */
  className?: string | undefined
}

const STATUS_TONES: ReadonlySet<string> = new Set(['data', 'success', 'warning', 'danger'])

/**
 * Tell a status tone from a category hue.
 * @param tone - Tone of the filled part.
 * @returns Whether the tone is a category hue.
 */
function isHue(tone: NonNullable<ProgressTrackProps['tone']>): tone is CategoryHue {
  return !STATUS_TONES.has(tone)
}

/**
 * Limit a share to the drawn range.
 * @param share - Any number; not-a-number counts as 0.
 * @returns A percentage from 0 to 100.
 */
function percent(share: number): number {
  return Number.isFinite(share) ? Math.min(100, Math.max(0, share * 100)) : 0
}

/**
 * Render the bar.
 * @param props - Value, expected value, tone, and accessible text.
 * @returns The progress bar.
 */
export function ProgressTrack({ value, expected, tone = 'data', label, valueText, className }: ProgressTrackProps) {
  const hue = isHue(tone) ? tone : undefined
  const done = percent(value)
  return (
    <div
      className={clsx(css.track, className)} style={hue === undefined ? undefined : hueStyle(hue)} data-tone={hue === undefined ? tone : 'hue'}
      role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(done)} aria-valuetext={valueText}
    >
      <i className={css.done} style={{ width: `${done}%` }} />
      {expected !== undefined && <i className={css.expected} style={{ left: `${percent(expected)}%` }} />}
    </div>
  )
}
