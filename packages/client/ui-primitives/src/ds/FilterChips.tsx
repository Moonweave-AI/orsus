/** A row of toggle chips that filter a list; single or multiple selection on react-aria-components' ToggleButtonGroup. */
import type { ReactNode } from 'react'
import clsx from 'clsx'
import { ToggleButton, ToggleButtonGroup } from 'react-aria-components'
import css from './FilterChips.module.css'

/** One filter chip. */
export interface FilterChipOption {
  /** Stable id reported through `onChange`. */
  id: string
  /** Caller-localized visible label. */
  label: ReactNode
  /** Leading 16px icon. */
  icon?: ReactNode
  /** Trailing count, rendered in tabular numerals. */
  count?: ReactNode
  /** Whether the chip cannot be toggled. */
  disabled?: boolean
}

/** Props for {@link FilterChips}. */
export interface FilterChipsProps {
  /** Chips in display order. */
  options: readonly FilterChipOption[]
  /** Ids of the selected chips; at most one in `single` mode. */
  value: readonly string[]
  /** Called with the full new selection. */
  onChange: (value: string[]) => void
  /** `single` allows at most one selected chip, `multiple` any number (default `single`). */
  mode?: 'single' | 'multiple'
  /** Caller-localized accessible name of the group. */
  ariaLabel: string
  /** Extra class on the group. */
  className?: string | undefined
}

/**
 * Render a controlled chip group. In `single` mode, pressing the selected chip clears it,
 * which is how an owner models "no filter".
 * @param props - Options, selection, change callback, selection mode, accessible name, and class name.
 * @returns The chip group.
 */
export function FilterChips({ options, value, onChange, mode = 'single', ariaLabel, className }: FilterChipsProps) {
  return (
    <ToggleButtonGroup
      className={clsx(css.group, className)}
      aria-label={ariaLabel}
      selectionMode={mode}
      selectedKeys={value}
      onSelectionChange={(keys) => { onChange([...keys].map(String)) }}
    >
      {options.map(option => (
        <ToggleButton key={option.id} id={option.id} isDisabled={option.disabled === true} className={clsx(css.chip)}>
          {option.icon !== undefined && <span className={css.icon} aria-hidden="true">{option.icon}</span>}
          <span className={css.label}>{option.label}</span>
          {option.count !== undefined && <span className={css.count}>{option.count}</span>}
        </ToggleButton>
      ))}
    </ToggleButtonGroup>
  )
}
