/** Lab Button and IconButton: the design lab's control markup, data attributes and class names. */
import { forwardRef, type ButtonHTMLAttributes } from 'react'
import { Tooltip } from '../Tooltip.tsx'
import { Spin } from './Spin.tsx'
import type { LabForcedState, LabIcon } from './types.ts'
import css from './lab.module.css'

/** Props of {@link Button}. */
export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** Visual family. `danger-text` is a borderless danger-colored text; `danger-solid` belongs inside confirmation dialogs. */
  v?: 'primary' | 'secondary' | 'ghost' | 'danger' | 'danger-solid' | 'danger-text'
  /** Control height step. */
  size?: 'xs' | 'sm' | 'md' | 'lg'
  /** Leading icon. */
  icon?: LabIcon
  /** Forced state; `loading` swaps the icon for a spinner and blocks input. */
  s?: LabForcedState
  /** Shortcut hint after the label. */
  kbd?: string
}

/**
 * Render a button.
 * @param props - variant, size, icon, forced state, shortcut hint and native button attributes.
 * @param ref - native button for focus management.
 * @returns the button element.
 */
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button({
  v = 'secondary', size = 'md', icon: Icon, s, kbd, children, ...rest
}, ref) {
  return (
    <button ref={ref} type="button" className={css.btn} data-v={v} data-size={size} data-s={s}
      disabled={s === 'disabled' || rest.disabled} {...rest}>
      {s === 'loading' ? <Spin /> : Icon === undefined ? null : <Icon size={size === 'xs' ? 14 : 16} />}
      {children}
      {kbd !== undefined && <span className={css.kbd}>{kbd}</span>}
    </button>
  )
})

/** Props of {@link IconButton}. */
export interface IconButtonProps {
  /** Glyph. */
  icon: LabIcon
  /** Accessible name and tooltip text. */
  label: string
  /** 24px (`xs`), 28px (default) or 32px (`md`). */
  size?: 'xs' | 'md'
  /** Forced state. */
  s?: LabForcedState
  /** Toggle state exposed as `aria-pressed`. */
  pressed?: boolean
  /** Activation handler. */
  onClick?: () => void
  /** Shortcut hint shown in the tooltip. */
  kbd?: string
  /** Whether the control is inert. */
  disabled?: boolean
  /** Disclosure state of a menu this button opens. */
  'aria-expanded'?: boolean
}

/**
 * Render a tooltip-labelled icon-only button.
 * @param props - glyph, accessible name, size, state and handlers.
 * @param ref - native button for anchoring overlays.
 * @returns the icon button wrapped in its tooltip.
 */
export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton({
  icon: Icon, label, size, s, pressed, onClick, kbd, disabled, ...rest
}, ref) {
  return (
    <Tooltip label={label} {...(kbd === undefined ? {} : { shortcutKeys: [kbd] })} delayMs={500} portal>
      <button ref={ref} type="button" className={css.ibtn} data-size={size} data-s={s} aria-label={label}
        aria-pressed={pressed} disabled={disabled} onClick={onClick} {...rest}>
        <Icon size={16} />
      </button>
    </Tooltip>
  )
})
