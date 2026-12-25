// QuietField and QuietArea: borderless filled text fields for dialogs and settings rows.

import { useLayoutEffect, useRef } from 'react'
import type { KeyboardEvent } from 'react'
import clsx from 'clsx'
import css from './QuietField.module.css'

/**
 * Short single-line text field: filled with the field tint, no border at rest, 2px accent ring on focus.
 * @param props.value - controlled text.
 * @param props.onChange - receives the new text.
 * @param props.label - localized accessible name.
 * @param props.size - `sm` is 28px high.
 * @param props.width - fixed width in px or any CSS length.
 * @param props.mono - monospace text for ids and paths.
 * @param props.align - `end` right-aligns text for settings rows.
 * @param props.invalid - mark the value invalid.
 * @returns the input element.
 */
export function QuietField({ value, onChange, placeholder, label, size, width, mono, align, type = 'text', maxLength, autoFocus, invalid, onBlur, disabled }: {
  value: string
  onChange: (value: string) => void
  placeholder?: string
  label: string
  size?: 'sm'
  width?: number | string
  mono?: boolean
  align?: 'end'
  type?: 'text' | 'url' | 'email' | 'password'
  maxLength?: number
  /** Focus the field when it mounts. */
  autoFocus?: boolean
  invalid?: boolean
  onBlur?: () => void
  disabled?: boolean
}) {
  return (
    <input
      className={css.field}
      data-size={size}
      data-mono={mono === true ? true : undefined}
      data-align={align}
      aria-invalid={invalid === true ? true : undefined}
      style={width === undefined ? undefined : { width }}
      type={type}
      value={value}
      placeholder={placeholder}
      aria-label={label}
      maxLength={maxLength}
      autoFocus={autoFocus}
      disabled={disabled}
      onBlur={onBlur}
      onChange={(event) => { onChange(event.target.value) }}
    />
  )
}

/**
 * Auto-growing multi-line field with the QuietField look.
 * @param props.rows - initial rows.
 * @param props.maxRows - growth limit before the field scrolls.
 * @param props.bare - remove the fill (a description under a Create title).
 * @param props.autoFocus - focus the field when it mounts.
 * @returns the textarea element.
 */
export function QuietArea({
  value, onChange, placeholder, label, rows = 2, maxRows = 10, bare, autoFocus, maxLength, onKeyDown, className,
}: {
  value: string
  onChange: (value: string) => void
  placeholder?: string
  label: string
  rows?: number
  maxRows?: number
  bare?: boolean
  autoFocus?: boolean
  maxLength?: number
  onKeyDown?: (event: KeyboardEvent<HTMLTextAreaElement>) => void
  className?: string
}) {
  const area = useRef<HTMLTextAreaElement>(null)
  useLayoutEffect(() => {
    const element = area.current
    /* v8 ignore next -- the ref is attached before any layout effect runs. */
    if (element === null) return
    // An empty field keeps its rows: a placeholder that wraps does not grow it.
    element.style.height = value === '' ? '' : 'auto'
    if (value === '') return
    const line = parseFloat(getComputedStyle(element).lineHeight) || 20
    element.style.height = `${Math.min(element.scrollHeight, line * maxRows + 16)}px`
  }, [value, maxRows])
  return (
    <textarea
      ref={area}
      className={clsx(css.field, css.area, className)}
      data-bare={bare === true ? true : undefined}
      rows={rows}
      value={value}
      placeholder={placeholder}
      aria-label={label}
      autoFocus={autoFocus}
      maxLength={maxLength}
      onKeyDown={onKeyDown}
      onChange={(event) => { onChange(event.target.value) }}
    />
  )
}
