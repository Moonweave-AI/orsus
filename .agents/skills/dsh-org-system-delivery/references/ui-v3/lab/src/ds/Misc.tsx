/** Tooltip (real primitive with v3 defaults), Menu re-exports, Kbd, Card, Divider. */
import type { ReactElement, ReactNode } from 'react'
import { Tooltip as PrimTooltip, type TooltipSide } from '@prim/Tooltip.tsx'
import { ShortcutKeys } from '@prim/ShortcutKeys.tsx'
import { cx } from './cx.ts'
import css from './Misc.module.css'

export { Menu, MenuItemButton } from '@prim/Menu.tsx'
export type { MenuEntry, MenuItem } from '@prim/Menu.tsx'
export { ShortcutKeys }

/**
 * Tooltip with the v3 defaults: opens above after 400ms on hover, immediately on keyboard focus.
 * @param props.label - localized text. @param props.shortcutKeys - optional keycaps.
 */
export function Tooltip({ label, shortcutKeys, side = 'top', delayMs = 400, focusDelayMs = 0, gap = 8, children, ...rest }: {
  label: string
  shortcutKeys?: readonly string[] | undefined
  side?: TooltipSide
  align?: 'center' | 'end'
  delayMs?: number
  focusDelayMs?: number
  gap?: number
  disabled?: boolean
  portal?: boolean
  children: ReactElement
}) {
  return <PrimTooltip label={label} shortcutKeys={shortcutKeys} side={side} delayMs={delayMs} focusDelayMs={focusDelayMs} gap={gap} {...rest}>{children}</PrimTooltip>
}

/** One key cap (use ShortcutKeys for combinations). */
export function Kbd({ children, className }: { children: ReactNode; className?: string }) {
  return <kbd className={cx(css.kbd, className)}>{children}</kbd>
}

/** Surface card: L1 fill with a hairline ring, r12. `interactive` adds the hover raise. */
export function Card({ children, padded = true, interactive = false, className, as: Tag = 'div', ...rest }: {
  children?: ReactNode
  padded?: boolean
  interactive?: boolean
  className?: string
  as?: 'div' | 'section' | 'article'
} & React.HTMLAttributes<HTMLElement>) {
  return <Tag className={cx(css.card, padded && css.padded, interactive && css.interactive, className)} {...rest}>{children}</Tag>
}

/** Hairline divider. */
export function Divider({ vertical = false, className }: { vertical?: boolean; className?: string }) {
  return <span role="separator" aria-orientation={vertical ? 'vertical' : 'horizontal'} className={cx(css.divider, vertical && css.vertical, className)} />
}
