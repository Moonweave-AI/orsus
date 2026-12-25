/** Write-only credential input with the same reveal behavior as masked conversation text. */
import { useState } from 'react'
import type { InputHTMLAttributes, ReactNode } from 'react'
import { IconEyeOffOutlineRegular, IconEyeOutlineRegular } from '@moonweaveai/orsus-client-ui-primitives'
import type { en } from './locales.ts'
import styles from './ModelsSection.module.css'

/** Input attributes and section copy for the current credential draft. */
interface ApiKeyInputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'type' | 'className' | 'autoComplete'> {
  /** Unsaved input; stored credentials are never read into this field. */
  readonly value: string
  /** Section copy, including the same reveal labels as SecretText. */
  readonly t: (key: keyof typeof en) => string
}

/**
 * Reveal only a nonempty draft; a different value starts masked, as in SecretText.
 * @param props - current draft, input attributes, and translated control labels.
 * @returns a password input with an optional reveal button.
 */
export function ApiKeyInput({ value, t, ...props }: ApiKeyInputProps): ReactNode {
  const [revealedValue, setRevealedValue] = useState<string | undefined>()
  const revealed = value.length > 0 && revealedValue === value
  return (
    <div className={styles['keyInput']}>
      <input
        {...props}
        className={`${styles['input']} ${value.length > 0 ? styles['keyInputFilled'] : ''}`}
        type={revealed ? 'text' : 'password'}
        autoComplete="new-password"
        value={value}
        onChange={(event) => {
          setRevealedValue(undefined)
          props.onChange?.(event)
        }}
      />
      {value.length === 0 ? null : <button
        type="button"
        className={styles['keyToggle']}
        aria-label={t(revealed ? 'keyHide' : 'keyReveal')}
        aria-pressed={revealed}
        disabled={props.disabled}
        onClick={() => { setRevealedValue(revealed ? undefined : value) }}
      >
        {revealed ? <IconEyeOffOutlineRegular size={16} /> : <IconEyeOutlineRegular size={16} />}
      </button>}
    </div>
  )
}
