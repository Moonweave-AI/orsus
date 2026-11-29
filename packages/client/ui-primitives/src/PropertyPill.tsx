// PropertyPill: compact property control for Create dialogs.

import { forwardRef } from 'react'
import type { ReactNode } from 'react'
import { IconChevronDownOutlineRegular } from './icons/index.tsx'
import css from './PropertyPill.module.css'

/**
 * Compact property control: 26px, hairline outline, icon plus value. An empty value shows `placeholder`
 * (or `label`) in the muted role.
 * @param props.icon - leading icon or avatar.
 * @param props.children - current value; empty shows the placeholder.
 * @param props.placeholder - muted text for an empty value.
 * @param props.label - localized accessible name.
 * @param props.active - whether the property is set to a non-default.
 * @param props.chevron - show a trailing chevron for a picker.
 * @param props.onClick - open the picker.
 * @param ref - the native button, usable as a popover or menu anchor.
 * @returns the pill button; `aria-expanded` passes through.
 */
export const PropertyPill = forwardRef<HTMLButtonElement, {
  icon?: ReactNode
  children?: ReactNode
  placeholder?: string
  label: string
  active?: boolean
  chevron?: boolean
  onClick?: () => void
  'aria-expanded'?: boolean
}>(function PropertyPill({ icon, children, placeholder, label, active, chevron, onClick, ...rest }, ref) {
  const empty = children == null || children === ''
  return (
    <button
      ref={ref}
      type="button"
      className={css.pill}
      data-empty={empty ? true : undefined}
      data-active={active === true ? true : undefined}
      aria-label={label}
      onClick={onClick}
      {...rest}
    >
      {icon}
      {empty ? <span>{placeholder ?? label}</span> : <span className={css.value}>{children}</span>}
      {chevron === true && <IconChevronDownOutlineRegular size={12} />}
    </button>
  )
})
