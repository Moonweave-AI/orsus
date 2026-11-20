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

/** Card surface: `plain` (default, no fill/border/shadow), `tile` (borderless grid object, hover fill), `raised` (floating use only). */
export type CardVariant = 'plain' | 'tile' | 'raised'

/**
 * Card. Default `plain` is only a grouping element (no chrome); `tile` is a borderless grid object that fills on hover;
 * `raised` is a floating surface (fill + ring + sh-xs). `interactive` without a variant means `tile`.
 * Compose with CardHeader / CardBody / CardFooter, or use `padded` for a padded body (tile/raised only).
 */
export function Card({ children, padded = true, interactive = false, variant, className, as: Tag = 'div', ...rest }: {
  children?: ReactNode
  padded?: boolean
  interactive?: boolean
  variant?: CardVariant
  className?: string | undefined
  as?: 'div' | 'section' | 'article'
} & React.HTMLAttributes<HTMLElement>) {
  return <Tag data-variant={variant ?? (interactive ? 'tile' : 'plain')} className={cx(css.card, padded && css.padded, interactive && css.interactive, className)} tabIndex={interactive && rest.tabIndex === undefined && rest.onClick !== undefined ? 0 : rest.tabIndex} {...rest}>{children}</Tag>
}

/**
 * Card header: 14/20 600 title, optional 12px subtitle and right-aligned actions.
 * @param props.leading - optional icon tile before the title.
 */
export function CardHeader({ title, subtitle, actions, leading, className }: { title: ReactNode; subtitle?: ReactNode; actions?: ReactNode; leading?: ReactNode; className?: string | undefined }) {
  return (
    <div className={cx(css.cardHeader, className)}>
      {leading !== undefined && <span className={css.cardLead}>{leading}</span>}
      <div className={css.cardTitles}>
        <h3 className={css.cardTitle}>{title}</h3>
        {subtitle !== undefined && <p className={css.cardSub}>{subtitle}</p>}
      </div>
      {actions !== undefined && <div className={css.cardActions}>{actions}</div>}
    </div>
  )
}

/** Card body with the standard 16/20px padding (`flush` removes it for tables and lists). */
export function CardBody({ children, flush = false, className }: { children?: ReactNode; flush?: boolean; className?: string }) {
  return <div className={cx(css.cardBody, flush && css.flush, className)}>{children}</div>
}

/** Card footer: hairline above, sunken tint, right-aligned by default. */
export function CardFooter({ children, className }: { children?: ReactNode; className?: string }) {
  return <div className={cx(css.cardFooter, className)}>{children}</div>
}

/**
 * Bento grid: 4 columns at wide widths (2 at tablet, 1 at phone), dense auto-fill so rows never end half empty.
 * @param props.columns - column count at wide widths (default 4; 3 and 6 are supported).
 */
export function BentoGrid({ children, columns = 4, className }: { children?: ReactNode; columns?: 3 | 4 | 6; className?: string }) {
  return <div className={cx(css.bento, css[`cols${columns}`], className)}>{children}</div>
}

/**
 * Bento cell: a Card that spans columns and rows of the grid.
 * @param props.span - columns spanned (1-4, capped on narrower grids).
 * @param props.rowSpan - rows spanned (1-3).
 * @param props.bare - render children without the card surface (for a nested Card).
 */
export function BentoCell({ children, span = 1, rowSpan = 1, bare = false, variant = 'plain', className, ...rest }: { children?: ReactNode; variant?: CardVariant; span?: 1 | 2 | 3 | 4 | 5 | 6; rowSpan?: 1 | 2 | 3; bare?: boolean; className?: string } & React.HTMLAttributes<HTMLElement>) {
  return <div data-variant={bare ? undefined : variant} className={cx(css.cell, !bare && css.card, css[`span${span}`], rowSpan > 1 && css[`row${rowSpan}`], className)} {...rest}>{children}</div>
}

/** Hairline divider. */
export function Divider({ vertical = false, className }: { vertical?: boolean; className?: string }) {
  return <span role="separator" aria-orientation={vertical ? 'vertical' : 'horizontal'} className={cx(css.divider, vertical && css.vertical, className)} />
}
