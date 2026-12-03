/** Lab Button and IconButton: the design lab's control markup, data attributes and class names. */
import { forwardRef, type ButtonHTMLAttributes } from 'react'
import { Tooltip, type TooltipSide } from '../Tooltip.tsx'
import { cx } from './cx.ts'
import { I } from './Icon.tsx'
import { Spin } from './Spin.tsx'
import type { LabForcedState, LabIcon } from './types.ts'
import css from './lab.module.css'

/** Props of {@link Button}. */
export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** Visual family. `danger-text` is a borderless danger-colored text; `danger-solid` belongs inside confirmation dialogs. */
  v?: 'primary' | 'secondary' | 'ghost' | 'danger' | 'danger-solid' | 'danger-text' | undefined
  /** Control height step. */
  size?: 'xs' | 'sm' | 'md' | 'lg' | undefined
  /** Leading icon. */
  icon?: LabIcon | undefined
  /** Forced state; `loading` swaps the icon for a spinner and blocks input. */
  s?: LabForcedState | undefined
  /** Shortcut hint after the label. */
  kbd?: string | undefined
}

/**
 * Render a button.
 * @param props - variant, size, icon, forced state, shortcut hint and native button attributes.
 * @param ref - native button for focus management.
 * @returns the button element.
 */
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button({
  v = 'secondary', size = 'md', icon: Icon, s, kbd, className, children, ...rest
}, ref) {
  return (
    <button ref={ref} type="button" className={cx(css.btn, className)} data-v={v} data-size={size} data-s={s}
      disabled={s === 'disabled' || rest.disabled} {...rest}>
      {s === 'loading' ? <Spin /> : Icon === undefined ? null : <I icon={Icon} size={size === 'xs' ? 14 : 16} />}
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
  size?: 'xs' | 'md' | undefined
  /** Forced state. */
  s?: LabForcedState | undefined
  /** Toggle state exposed as `aria-pressed`. */
  pressed?: boolean | undefined
  /** Activation handler. */
  onClick?: (() => void) | undefined
  /** Shortcut hint shown in the tooltip. */
  kbd?: string | undefined
  /** Whether the control is inert. */
  disabled?: boolean | undefined
  /** Disclosure state of a menu this button opens. */
  'aria-expanded'?: boolean | undefined
  /** Preferred tooltip placement relative to the button (default 'bottom'). */
  side?: TooltipSide | undefined
  /** Tooltip edge alignment for top/bottom placements (default 'center'). */
  align?: 'center' | 'end' | undefined
}

/**
 * Render a tooltip-labelled icon-only button.
 * @param props - glyph, accessible name, size, state and handlers.
 * @param ref - native button for anchoring overlays.
 * @returns the icon button wrapped in its tooltip.
 */
export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton({
  icon: Icon, label, size, s, pressed, onClick, kbd, disabled, side = 'bottom', align, ...rest
}, ref) {
  return (
    <Tooltip
      label={label} side={side} delayMs={500} portal
      {...(align === undefined ? {} : { align })}
      {...(kbd === undefined ? {} : { shortcutKeys: [kbd] })}
    >
      <button ref={ref} type="button" className={css.ibtn} data-size={size} data-s={s} aria-label={label}
        aria-pressed={pressed} disabled={disabled} onClick={onClick} {...rest}>
        <I icon={Icon} size={16} />
      </button>
    </Tooltip>
  )
})
