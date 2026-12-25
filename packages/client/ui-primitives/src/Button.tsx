// Button: token-styled button atom. Variants map to the --dsw-* fill families;
// no framework imports, all behavior via props.

import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react'
import clsx from 'clsx'
import css from './Button.module.css'
import { keyHint } from './ShortcutKeys.tsx'

/** Visual variant, each backed by its --dsw-* token family. */
export type ButtonVariant = 'primary' | 'accent' | 'secondary' | 'ghost' | 'outline' | 'toolbar' | 'danger' | 'danger-solid' | 'danger-text'

/** Props of {@link Button}. */
export type ButtonProps = {
  /** Visual family (default 'ghost'). */
  variant?: ButtonVariant | undefined
  /** Control height following the selected density (24, 28, 32 or 40 px at default density). */
  size?: 'xs' | 'sm' | 'md' | 'lg' | undefined
  /** Optional leading icon node. */
  icon?: ReactNode
  /** When true, swaps the icon for a spinner and blocks interaction. */
  loading?: boolean | undefined
  /** Keyboard hint shown after the label, such as the submit shortcut; it is part of the accessible name. */
  kbd?: string | undefined
  className?: string | undefined
  children?: ReactNode
} & ButtonHTMLAttributes<HTMLButtonElement>

/**
 * Render a button.
 * @param props.variant - visual family (default 'ghost').
 * @param props.size - control height following the selected density (24, 28, 32 or 40 px at default density).
 * @param props.icon - optional leading icon node.
 * @param props.loading - when true, renders a spinner in place of the icon and disables the button.
 * @param props.kbd - optional muted shortcut hint after the label, in macOS symbols; see {@link keyHint}.
 * @param ref - native button for focus management and overlay anchors.
 * @returns the button element; native button attributes pass through.
 */
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button({
  variant = 'ghost', size = 'md', icon, loading = false, kbd, className, children, disabled, ...rest
}, ref) {
  return (
    <button
      ref={ref}
      type="button"
      className={clsx(css.button, css[variant], css[size], className)}
      disabled={loading || disabled}
      aria-busy={loading || undefined}
      {...rest}
    >
      {loading
        ? <span className={css.spinner} aria-hidden="true" />
        : icon != null && <span className={css.icon}>{icon}</span>}
      {children}
      {kbd !== undefined && <span className={css.kbd}>{keyHint(kbd)}</span>}
    </button>
  )
})
