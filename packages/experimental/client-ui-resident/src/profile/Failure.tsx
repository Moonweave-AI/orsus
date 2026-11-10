import type { ReactNode } from 'react'
import type { FailureMessage, ProfileTranslate } from './model.ts'
import css from './ResidentProfile.module.css'

/**
 * Show a failed action next to the control that started it.
 * @param props - the translator and the failure message.
 * @returns an alert with the localized message.
 */
export function Failure({ t, message }: { readonly t: ProfileTranslate; readonly message: FailureMessage }): ReactNode {
  return <p className={css.failure} role="alert">{t(message.key, message.params)}</p>
}
