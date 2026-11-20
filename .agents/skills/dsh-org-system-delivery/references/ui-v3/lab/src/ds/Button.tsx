/** Shared Button: wraps the real @prim/Button and adds accent/danger variants, a large size, loading, icon-only and hold-to-confirm. */
import { forwardRef, useEffect, useRef, useState, type ButtonHTMLAttributes, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode } from 'react'
import { Button as PrimButton } from '@prim/Button.tsx'
import { cx } from './cx.ts'
import css from './Button.module.css'

/** Visual family. `secondary` is ghost with a subtle fill; `ghost` (default) is text-only; only `primary` is filled. */
export type DsButtonVariant = 'primary' | 'accent' | 'secondary' | 'ghost' | 'danger' | 'danger-soft' | 'link'

/** Props: native button attributes plus the v3 extensions. */
export interface DsButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> {
  variant?: DsButtonVariant
  /** sm 28, md 32 (density-scaled), lg 40 (onboarding and dialog main actions). */
  size?: 'sm' | 'md' | 'lg'
  icon?: ReactNode
  /** Shows a spinner, sets aria-busy and refuses clicks while keeping the button's width. */
  loading?: boolean
  /** Square icon-only button; pass an aria-label. */
  iconOnly?: boolean
  /** Fully rounded (pill) shape; with `iconOnly` gives a round icon button. */
  round?: boolean
  /** Press and hold (ms, or `true` for 1000) to fire `onConfirm`, or `onClick` when `onConfirm` is absent. */
  holdToConfirm?: boolean | number
  onConfirm?: () => void
  children?: ReactNode
}

const primVariant = { primary: 'primary', accent: 'primary', secondary: 'outline', ghost: 'ghost', danger: 'primary', 'danger-soft': 'ghost', link: 'ghost' } as const
const variantClass = { primary: 'primary', accent: 'accent', secondary: 'secondary', ghost: 'ghost', danger: 'danger', 'danger-soft': 'dangerSoft', link: 'link' } as const

/** Render a button. The ref targets the native button. */
export const Button = forwardRef<HTMLButtonElement, DsButtonProps>(function Button({
  variant = 'ghost', size = 'md', icon, loading = false, iconOnly = false, round = false, holdToConfirm, onConfirm, className,
  children, disabled, style, onClick, onPointerDown, onPointerUp, onPointerLeave, onPointerCancel, onKeyDown, onKeyUp, onBlur, ...rest
}, ref) {
  const hold = holdToConfirm === undefined || holdToConfirm === false ? 0 : holdToConfirm === true ? 1000 : holdToConfirm
  const [holding, setHolding] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const lastEvent = useRef<MouseEvent<HTMLButtonElement> | null>(null)
  const stop = () => {
    if (timer.current !== null) clearTimeout(timer.current)
    timer.current = null
    setHolding(false)
  }
  useEffect(() => stop, [])
  const start = () => {
    if (hold === 0 || disabled || loading || timer.current !== null) return
    setHolding(true)
    timer.current = setTimeout(() => {
      timer.current = null
      setHolding(false)
      if (onConfirm !== undefined) onConfirm()
      else if (lastEvent.current !== null) onClick?.(lastEvent.current)
    }, hold)
  }
  const handlers = hold === 0 ? { onClick, onPointerDown, onPointerUp, onPointerLeave, onPointerCancel, onKeyDown, onKeyUp, onBlur } : {
    onClick: (event: MouseEvent<HTMLButtonElement>) => { lastEvent.current = event },
    onPointerDown: (event: PointerEvent<HTMLButtonElement>) => { onPointerDown?.(event); if (event.button === 0) start() },
    onPointerUp: (event: PointerEvent<HTMLButtonElement>) => { onPointerUp?.(event); stop() },
    onPointerLeave: (event: PointerEvent<HTMLButtonElement>) => { onPointerLeave?.(event); stop() },
    onPointerCancel: (event: PointerEvent<HTMLButtonElement>) => { onPointerCancel?.(event); stop() },
    onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => { onKeyDown?.(event); if ((event.key === 'Enter' || event.key === ' ') && !event.repeat) start() },
    onKeyUp: (event: KeyboardEvent<HTMLButtonElement>) => { onKeyUp?.(event); stop() },
    onBlur: (event: React.FocusEvent<HTMLButtonElement>) => { onBlur?.(event); stop() },
  }
  return (
    <PrimButton
      ref={ref}
      variant={primVariant[variant]}
      size={size === 'sm' ? 'sm' : 'md'}
      icon={loading ? <Spinner /> : icon}
      className={cx(css.root, css[variantClass[variant]], round && css.round, size === 'lg' && css.lg, iconOnly && css.iconOnly, iconOnly && size === 'sm' && css.iconOnlySm, hold > 0 && css.hold, loading && css.loading, className)}
      disabled={disabled}
      aria-busy={loading || undefined}
      data-holding={holding || undefined}
      style={hold > 0 ? { ...style, '--ds-hold-ms': `${hold}ms` } as React.CSSProperties : style}
      {...rest}
      {...handlers}
      onClick={hold === 0 ? (loading ? (event: MouseEvent<HTMLButtonElement>) => { event.preventDefault() } : onClick) : handlers.onClick}
    >
      {hold > 0 && <span className={css.fill} aria-hidden="true" />}
      {children !== undefined && <span className={css.label}>{children}</span>}
    </PrimButton>
  )
})

function Spinner() {
  return (
    <svg className={css.spinner} viewBox="0 0 24 24" width="16" height="16" fill="none" aria-hidden="true">
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity="0.25" strokeWidth="2.5" />
      <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" />
    </svg>
  )
}
