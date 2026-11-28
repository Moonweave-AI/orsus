/** Single-choice dropdown with a typeahead listbox, on react-aria-components' Select. */
import type { ReactNode } from 'react'
import clsx from 'clsx'
import { Button, ListBox, ListBoxItem, Popover, Select as AriaSelect, SelectValue } from 'react-aria-components'
import { IconCheckOutlineRegular, IconChevronDownOutlineRegular } from '../icons/index.tsx'
import css from './Select.module.css'

/** One selectable option. */
export interface SelectOption {
  /** Stable id reported through `onChange`. */
  id: string
  /** Caller-localized visible label; also the typeahead text. */
  label: string
  /** Leading 16px icon. */
  icon?: ReactNode
  /** Whether the option cannot be chosen. */
  disabled?: boolean
}

/** Props for {@link Select}. */
export interface SelectProps {
  /** Options in display order. */
  options: readonly SelectOption[]
  /** Id of the selected option, or null for none. */
  value: string | null
  /** Called with the id the user chose. */
  onChange: (id: string) => void
  /** Caller-localized accessible name of the trigger. */
  ariaLabel: string
  /** Caller-localized text shown while nothing is selected. */
  placeholder: string
  /** Whether the control cannot be opened. */
  disabled?: boolean
  /** Extra class on the root. */
  className?: string | undefined
}

/**
 * Render a controlled single-choice select. The trigger is a button; the options open in a
 * popover listbox with arrow-key navigation, typeahead, and Escape to close.
 * @param props - Options, selected id, change callback, localized labels, and class name.
 * @returns The select control.
 */
export function Select({ options, value, onChange, ariaLabel, placeholder, disabled = false, className }: SelectProps) {
  return (
    <AriaSelect
      className={clsx(css.root, className)}
      aria-label={ariaLabel}
      placeholder={placeholder}
      value={value}
      isDisabled={disabled}
      onChange={(key) => { onChange(String(key)) }}
    >
      <Button className={clsx(css.trigger)}>
        <SelectValue className={clsx(css.value)} />
        <IconChevronDownOutlineRegular className={css.chevron} size={16} />
      </Button>
      <Popover className={clsx(css.popover)} offset={4}>
        <ListBox className={clsx(css.list)}>
          {options.map(option => (
            <ListBoxItem
              key={option.id}
              id={option.id}
              textValue={option.label}
              isDisabled={option.disabled === true}
              className={clsx(css.item)}
            >
              {({ isSelected }) => (
                <>
                  {option.icon !== undefined && <span className={css.icon} aria-hidden="true">{option.icon}</span>}
                  <span className={css.itemLabel}>{option.label}</span>
                  {isSelected && <IconCheckOutlineRegular className={css.check} size={16} />}
                </>
              )}
            </ListBoxItem>
          ))}
        </ListBox>
      </Popover>
    </AriaSelect>
  )
}
