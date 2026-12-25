/** A small coloured square that carries the icon of a project, goal, memory, or setup step. */
import type { CSSProperties, ReactNode } from 'react'
import clsx from 'clsx'
import css from './IconTile.module.css'

/** Category hues of the theme, in the order {@link categoryHueOf} picks from. */
export const CATEGORY_HUES = ['indigo', 'orange', 'emerald', 'sky', 'violet', 'rose', 'teal', 'amber', 'fuchsia', 'slate'] as const

/** One category hue of the theme. */
export type CategoryHue = typeof CATEGORY_HUES[number]

/**
 * Pick a hue for an entity that has none of its own. The same id always gets the same hue.
 * @param id - Stable id of the entity.
 * @returns A hue other than `slate`, which stands for finished or paused entities.
 */
export function categoryHueOf(id: string): CategoryHue {
  let hash = 0
  for (const char of id) hash = (hash * 31 + (char.codePointAt(0) ?? 0)) >>> 0
  return CATEGORY_HUES[hash % (CATEGORY_HUES.length - 1)] ?? 'indigo'
}

/**
 * Inline style that sets the hue variables `--hue`, `--hue-tint`, and `--hue-ink` for a subtree.
 * @param hue - Category hue.
 * @returns A style object for the element that owns the hue.
 */
export function hueStyle(hue: CategoryHue): CSSProperties {
  const style: CSSProperties & Record<`--hue${string}`, string> = {
    '--hue': `var(--dsw-cat-${hue})`, '--hue-tint': `var(--dsw-cat-${hue}-tint)`, '--hue-ink': `var(--dsw-cat-${hue}-text)`,
  }
  return style
}

/** Props for {@link IconTile}. */
export interface IconTileProps {
  /** Icon drawn with `currentColor`; hidden from screen readers because the title next to it names the entity. */
  icon: ReactNode
  /** Category hue. */
  hue: CategoryHue
  /** Edge length: 24 beside portraits of that size, 28 in rows, 36 in cards, 48 in a selected card. */
  size?: 24 | 28 | 36 | 48 | undefined
  /** `tint` for lists and cards, `solid` for map nodes and the one selected card. */
  variant?: 'tint' | 'solid' | undefined
  /** Extra class for placement. */
  className?: string | undefined
}

/**
 * Render the coloured icon square.
 * @param props - Icon, hue, size, variant, and class name.
 * @returns The tile.
 */
export function IconTile({ icon, hue, size = 36, variant = 'tint', className }: IconTileProps) {
  return <span className={clsx(css.tile, className)} style={hueStyle(hue)} data-size={size} data-variant={variant} aria-hidden="true">{icon}</span>
}
