/** Color picker with a hex text field that commits only valid values. */
import { useEffect, useId, useState } from 'react'
import { isHexColor, type HexColor } from '../theme-spec.ts'
import css from './ThemeBuilder.module.css'

/** Props of {@link ColorField}. */
export interface ColorFieldProps {
  /** Accessible name. */
  label: string
  /** Current color. */
  value: HexColor
  /** Called with each valid color. */
  onChange: (value: HexColor) => void
}

/**
 * Render a native color input beside an editable hex field.
 * @param props - label, value, and change handler.
 * @returns the field.
 */
export function ColorField({ label, value, onChange }: ColorFieldProps) {
  const id = useId()
  const [text, setText] = useState<string>(value)
  useEffect(() => { setText(value) }, [value])
  return (
    <span className={css.colorField}>
      <input id={id} type="color" aria-label={label} value={value} onChange={(event) => { if (isHexColor(event.target.value)) onChange(event.target.value) }} />
      <input type="text" className={css.hex} aria-label={`${label} hex`} value={text} spellCheck={false} maxLength={7}
        aria-invalid={!isHexColor(text) || undefined}
        onChange={(event) => {
          const { value } = event.target
          setText(value)
          if (isHexColor(value)) onChange(value.toLowerCase() as HexColor)
        }}
        onBlur={() => { setText(value) }} />
    </span>
  )
}
