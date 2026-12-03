/** Lab Chip: a toggleable or removable filter chip. */
import type { ReactNode } from 'react'
import { IconCloseOutlineRegular } from '../icons/index.tsx'
import { I } from './Icon.tsx'
import type { LabForcedState, LabIcon } from './types.ts'
import css from './lab.module.css'

/** Props of {@link Chip}. */
export interface ChipProps {
  /** Caller-localized label. */
  children: ReactNode
  /** Whether the chip is on. */
  on?: boolean | undefined
  /** Forced state. */
  s?: LabForcedState | undefined
  /** Leading glyph. */
  icon?: LabIcon | undefined
  /** Show a remove affordance. */
  onX?: boolean | undefined
  /** Draw the dashed "add" form, which is never a toggle. */
  add?: boolean | undefined
  /** Toggle or activation handler. */
  onClick?: (() => void) | undefined
  /** Remove handler of the remove affordance. */
  onRemove?: (() => void) | undefined
  /** Accessible name when it differs from the visible label. */
  label?: string | undefined
  /** Accessible name of the remove affordance. */
  removeLabel?: string | undefined
}

/**
 * Render a chip.
 * @param props - label, state, glyph, handlers and accessible names.
 * @returns the chip element.
 */
export function Chip({ children, on, s, icon: Icon, onX, add, onClick, onRemove, label, removeLabel }: ChipProps) {
  return (
    <span className={css.chipWrap}>
      <button type="button" className={css.chip} data-on={on} data-s={s} data-v={add === true ? 'add' : undefined}
        aria-pressed={onClick !== undefined && add !== true ? on === true : undefined} aria-label={label} onClick={onClick}>
        {Icon !== undefined && <I icon={Icon} size={14} />}
        {children}
        {onX === true && (
          <span className={css.chipRemove} role="button" aria-label={removeLabel}
            onClick={(event) => { event.stopPropagation(); onRemove?.() }}>
            <IconCloseOutlineRegular size={12} />
          </span>
        )}
      </button>
    </span>
  )
}
