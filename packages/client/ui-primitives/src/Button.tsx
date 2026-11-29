// Button: token-styled button atom. Variants map to the --dsw-alias-button-*
// fill families; no framework imports, all behavior via props.

import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react'
import clsx from 'clsx'
import css from './Button.module.css'

/** Visual variant, each backed by its --dsw-alias-button-* token family. */
export type ButtonVariant = 'primary' | 'accent' | 'ghost' | 'outline' | 'toolbar' | 'danger-solid' | 'danger-text'

type ButtonProps = {
  variant?: ButtonVariant
  size?: 'md' | 'sm' | 'lg'
  icon?: ReactNode
  /** Keyboard hint shown after the label, such as the submit shortcut. */
  kbd?: string
  className?: string | undefined
  children?: ReactNode
} & ButtonHTMLAttributes<HTMLButtonElement>

/**
 * Render a button.
 * @param props.variant - visual family (default 'ghost').
 * @param props.size - control height following the selected density (28, 32 or 40 px at default density).
 * @param props.icon - optional leading 16px icon node.
 * @param props.kbd - optional muted shortcut hint after the label.
 * @param ref - native button for focus management and overlay anchors.
 * @returns the button element; native button attributes pass through.
 */
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button({
  variant = 'ghost', size = 'md', icon, kbd, className, children, ...rest
}, ref) {
  return (
    <button ref={ref} type="button" className={clsx(css.button, css[variant], css[size], className)} {...rest}>
      {icon != null && <span className={css.icon}>{icon}</span>}
      {children}
      {kbd !== undefined && <span className={css.kbd} aria-hidden="true">{kbd}</span>}
    </button>
  )
})
