/** Tooltip-labelled icon-only button atom. */
import { forwardRef, type ReactNode } from 'react'
import { keyHint } from './ShortcutKeys.tsx'
import { Tooltip, type TooltipSide } from './Tooltip.tsx'
import css from './IconButton.module.css'

/** Icon component accepted by {@link IconButton}. */
export type IconButtonGlyph = (props: { size?: number; strokeWidth?: number; 'aria-hidden'?: boolean | 'true' | 'false' }) => ReactNode

/** Props of {@link IconButton}. */
export interface IconButtonProps {
  /** Glyph component. */
  icon: IconButtonGlyph
  /** Accessible name and tooltip text. */
  label: string
  /** 24px (`xs`), 28px (default) or 32px (`md`). */
  size?: 'xs' | 'md' | undefined
  /** Forced visual state. */
  s?: 'hover' | 'active' | 'focus' | 'disabled' | 'loading' | undefined
  /** Toggle state exposed as `aria-pressed`. */
  pressed?: boolean | undefined
  /** Activation handler. */
  onClick?: (() => void) | undefined
  /** Shortcut hint shown in the tooltip, in macOS symbols; see {@link keyHint}. */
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
      {...(kbd === undefined ? {} : { shortcutKeys: [keyHint(kbd)] })}
    >
      <button ref={ref} type="button" className={css.ibtn} data-size={size} data-s={s} aria-label={label}
        aria-pressed={pressed} disabled={disabled} onClick={onClick} {...rest}>
        <Icon size={16} strokeWidth={1.5} aria-hidden="true" />
      </button>
    </Tooltip>
  )
})
