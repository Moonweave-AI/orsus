/** Dense list row: leading visual, title and meta, trailing content, and actions revealed on hover or focus. */
import type { ReactNode } from 'react'
import clsx from 'clsx'
import css from './ListRow.module.css'

/** Props for {@link ListRow}. */
export interface ListRowProps {
  /** Leading visual such as an icon or avatar. */
  leading?: ReactNode
  /** Caller-localized primary text; truncated to one line. */
  title: ReactNode
  /** Secondary text beside the title; truncated to one line. */
  meta?: ReactNode
  /** Always-visible trailing content, such as a time or status. */
  trailing?: ReactNode
  /** Controls hidden until the row is hovered or contains focus; always visible on touch pointers. */
  actions?: ReactNode
  /** Row height: `md` 32px (default) or `lg` 36px, before the touch override. */
  density?: 'md' | 'lg'
  /** Whether the row is the current selection. */
  selected?: boolean
  /** Activates the row; renders the main area as a button. Omit for a static row. */
  onPress?: (() => void) | undefined
  /** Extra class on the root. */
  className?: string | undefined
}

/**
 * Render one row. The main area and the actions are siblings, so action buttons are never
 * nested inside the row button.
 * @param props - Content slots, density, selection, activation callback, and class name.
 * @returns The row.
 */
export function ListRow({ leading, title, meta, trailing, actions, density = 'md', selected = false, onPress, className }: ListRowProps) {
  const main = (
    <>
      {leading !== undefined && <span className={css.leading}>{leading}</span>}
      <span className={css.text}>
        <span className={css.title}>{title}</span>
        {meta !== undefined && <span className={css.meta}>{meta}</span>}
      </span>
      {trailing !== undefined && <span className={css.trailing}>{trailing}</span>}
    </>
  )
  return (
    <div className={clsx(css.root, css[density], className)} data-selected={selected || undefined}>
      {onPress === undefined
        ? <div className={css.main}>{main}</div>
        : <button type="button" className={css.main} aria-current={selected || undefined} onClick={onPress}>{main}</button>}
      {actions !== undefined && <div className={css.actions}>{actions}</div>}
    </div>
  )
}
