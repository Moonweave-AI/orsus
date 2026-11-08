import type { IconProps } from './icons/props.ts'
import { CantiluneMark } from './CantiluneMark.tsx'
import css from './BrandWordmark.module.css'

/** Display options for the official brand wordmark. */
export interface BrandWordmarkProps extends IconProps {
  /** Localized name displayed in the wordmark. */
  label: string
  /** Whether to include the leading Cantilune mark; defaults to true. */
  includeMark?: boolean | undefined
}

/**
 * Render the Cantilune wordmark.
 * @param props.label - localized text displayed beside the mark.
 * @param props.size - height in px (default 24).
 * @param props.className - extra class for layout placement.
 * @param props.includeMark - whether to include the leading mark.
 * @returns the wordmark (aria-hidden decorative brand art).
 */
export function BrandWordmark({ label, size = 24, className, includeMark = true }: BrandWordmarkProps) {
  return (
    <span
      className={[css.wordmark, className].filter(Boolean).join(' ')}
      style={{ height: size, fontSize: size }}
      aria-hidden="true"
    >
      {includeMark ? <CantiluneMark size={size} /> : null}
      <span className={css.name}>{label}</span>
    </span>
  )
}
