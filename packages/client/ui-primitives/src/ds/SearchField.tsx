/** Search input with a leading glyph and a clear button, on react-aria-components' SearchField. */
import clsx from 'clsx'
import { Button, Input, SearchField as AriaSearchField } from 'react-aria-components'
import { IconCloseOutlineRegular, IconSearchOutlineRegular } from '../icons/index.tsx'
import css from './SearchField.module.css'

/** Props for {@link SearchField}. */
export interface SearchFieldProps {
  /** Current text. */
  value: string
  /** Called with the new text on every edit and with an empty string on clear. */
  onChange: (value: string) => void
  /** Called with the text when the user presses Enter. */
  onSubmit?: ((value: string) => void) | undefined
  /** Caller-localized accessible name of the field. */
  ariaLabel: string
  /** Caller-localized placeholder; defaults to the accessible name. */
  placeholder?: string | undefined
  /** Caller-localized accessible name of the clear button. */
  clearLabel: string
  /** Extra class on the root. */
  className?: string | undefined
}

/**
 * Render a controlled search field. Escape clears a non-empty field; the clear button is
 * mounted only while there is text.
 * @param props - Text, change and submit callbacks, localized labels, and class name.
 * @returns The search field.
 */
export function SearchField({ value, onChange, onSubmit, ariaLabel, placeholder, clearLabel, className }: SearchFieldProps) {
  return (
    <AriaSearchField
      className={clsx(css.root, className)}
      aria-label={ariaLabel}
      value={value}
      onChange={onChange}
      {...onSubmit === undefined ? {} : { onSubmit }}
    >
      <IconSearchOutlineRegular className={css.glyph} size={16} />
      <Input className={clsx(css.input)} placeholder={placeholder ?? ariaLabel} />
      {value !== '' && (
        <Button className={clsx(css.clear)} aria-label={clearLabel}>
          <IconCloseOutlineRegular size={16} />
        </Button>
      )}
    </AriaSearchField>
  )
}
