/** Lab text input and select trigger. */
import type { InputHTMLAttributes, ReactNode } from 'react'
import { Glyph } from './glyphs.tsx'
import { I } from './Icon.tsx'
import { cx } from './cx.ts'
import type { LabForcedState, LabIcon } from './types.ts'
import css from './lab.module.css'

/** Props of {@link Input}. */
export interface InputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'size'> {
  /** Leading glyph. */
  icon?: LabIcon | undefined
  /** Forced state. */
  s?: LabForcedState | undefined
  /** Shortcut hint after the text. */
  kbd?: string | undefined
  size?: 'sm' | undefined
}

/**
 * Render a single-line text field with optional icon and shortcut hint.
 * @param props - icon, forced state, hint, size and native input attributes.
 * @returns the field wrapper around a native input.
 */
export function Input({ icon: Icon, s, kbd, size, ...rest }: InputProps) {
  return (
    <div className={css.input} data-s={s} data-size={size}>
      {Icon !== undefined && <I icon={Icon} size={16} />}
      <input disabled={s === 'disabled' || rest.disabled} {...rest} />
      {kbd !== undefined && <span className={css.kbd}>{kbd}</span>}
    </div>
  )
}

/** Props of {@link Select}. */
export interface SelectProps {
  /** Selected label; the placeholder shows when absent. */
  value?: string | undefined
  placeholder?: string | undefined
  s?: LabForcedState | undefined
  /** Whether the option list is open; the caller renders the options as `children`. */
  open?: boolean | undefined
  /** Opens or closes the list. */
  onToggle?: (() => void) | undefined
  /** Accessible name of the trigger. */
  label?: string | undefined
  /** Option list content, normally {@link MenuItem} rows with `role="option"`. */
  children?: ReactNode | undefined
}

/**
 * Render a select trigger with an inline option list.
 * @param props - value, placeholder, open state and the option list.
 * @returns the trigger and, while open, its listbox.
 */
export function Select({ value, placeholder, s, open, onToggle, label, children }: SelectProps) {
  return (
    <div style={{ position: 'relative' }}>
      <button type="button" className={cx(css.input, css.selectTrigger)} data-s={open === true ? 'focus' : s} aria-haspopup="listbox" aria-expanded={open === true} aria-label={label} onClick={onToggle}
        style={{ color: value === undefined ? 'var(--dsw-text-3)' : 'var(--dsw-text-1)' }}>
        <span className={cx(css.grow, css.trunc, css.tUiReg)} style={{ textAlign: 'left' }}>{value ?? placeholder}</span>
        <Glyph.chevronDown size={14} />
      </button>
      {open === true && <div className={css.pop} role="listbox" style={{ position: 'absolute', top: 36, left: 0, right: 0, zIndex: 10 }}>{children}</div>}
    </div>
  )
}
