/** Canonical styled range slider with filled accent track, circular thumb, and optional tabular output. */
import type { CSSProperties } from 'react'
import { cx } from './cx.ts'
import css from './lab.module.css'

/** Props of {@link Slider}. */
export interface SliderProps {
  /** Current numeric value. */
  value: number
  /** Minimum value. */
  min: number
  /** Maximum value. */
  max: number
  /** Increment step between values. */
  step?: number | undefined
  /** Called with the new numeric value whenever the slider moves. */
  onChange: (value: number) => void
  /** Localized accessible label for the slider input. */
  ariaLabel: string
  /** Optional localized unit appended after the numeric value in the readout. */
  unit?: string | undefined
  /** Optional custom formatter for the right-aligned readout; overrides `unit`. */
  formatValue?: ((v: number) => string) | undefined
  /** Disables interaction when true. */
  disabled?: boolean | undefined
  /** Optional explicit width for the slider container. */
  width?: number | string | undefined
  /** Optional extra class name on the outer wrapper. */
  className?: string | undefined
}

/**
 * Render a range slider with an accent-filled progress track, circular thumb, and optional right-aligned output.
 * @param props - Range bounds, value, change handler, accessible label, and optional readout formatting.
 * @returns The slider wrapper element.
 */
export function Slider(props: SliderProps) {
  const { value, min, max, step, onChange, ariaLabel, unit, formatValue, disabled, width, className } = props
  const span = max - min
  const ratio = span > 0 ? Math.min(1, Math.max(0, (value - min) / span)) : 0
  const trackStyle = { '--slider-pct': `${(ratio * 100).toFixed(2)}%` } as CSSProperties
  const wrapStyle: CSSProperties | undefined = width === undefined ? undefined : { width }
  const readout = formatValue !== undefined
    ? formatValue(value)
    : unit !== undefined
      ? (unit === '' ? String(value) : `${value} ${unit}`)
      : undefined
  return (
    <span className={cx(css.slider, className)} style={wrapStyle}>
      <input
        type="range"
        className={css.sliderInput}
        style={trackStyle}
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        aria-label={ariaLabel}
        onChange={(event) => { onChange(Number(event.target.value)) }}
      />
      {readout !== undefined && <output className={css.sliderVal}>{readout}</output>}
    </span>
  )
}
