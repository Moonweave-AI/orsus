/** Lab MenuItem: one row of a menu or listbox. */
import type { ReactNode } from 'react'
import { Glyph } from './glyphs.tsx'
import { I } from './Icon.tsx'
import { cx } from './cx.ts'
import type { LabIcon } from './types.ts'
import css from './lab.module.css'

/** Props of {@link MenuItem}. */
export interface MenuItemProps {
  icon?: LabIcon | undefined
  children: ReactNode
  /** Shortcut keycaps shown at the trailing edge. */
  sc?: readonly string[] | undefined
  s?: 'hover' | 'disabled' | undefined
  danger?: boolean | undefined
  checked?: boolean | undefined
  active?: boolean | undefined
  onClick?: (() => void) | undefined
  role?: 'menuitem' | 'option' | undefined
}

/**
 * Render a menu row. Menus move focus with arrow keys, so rows are not in the tab order.
 * @param props - icon, label, shortcut, state flags and activation handler.
 * @returns the row button.
 */
export function MenuItem({ icon: Icon, children, sc, s, danger, checked, active, onClick, role = 'menuitem' }: MenuItemProps) {
  return (
    <button type="button" role={role} tabIndex={-1} aria-selected={role === 'option' ? checked === true : undefined} className={css.menuItem}
      data-s={s} data-danger={danger} data-active={active} disabled={s === 'disabled'} onClick={onClick}>
      {Icon !== undefined && <I icon={Icon} size={16} />}
      <span className={cx(css.grow, css.trunc)}>{children}</span>
      {checked === true && <Glyph.check size={14} />}
      {sc !== undefined && <span className={css.sc}>{sc.map(key => <span className={css.kbd} key={key}>{key}</span>)}</span>}
    </button>
  )
}
