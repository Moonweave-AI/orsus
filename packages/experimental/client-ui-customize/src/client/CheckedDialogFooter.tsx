/** Footer of the dialogs that can check their input before submitting it. */

import type { ReactNode } from 'react'
import { Button } from '@moonweaveai/orsus-client-ui-primitives'
import type { CustomizeT } from './locales.ts'

/**
 * Cancel, check, and submit buttons; submit also answers ⌘↵ through the enclosing Dialog.
 * @param props - copy, the close action, and the label, disabled state, and action of the check and submit buttons.
 * @returns the three footer buttons.
 */
export function CheckedDialogFooter({ t, onClose, check, submit }: {
  readonly t: CustomizeT
  readonly onClose: () => void
  readonly check: { readonly label: string; readonly disabled: boolean; readonly run: () => void }
  readonly submit: { readonly label: string; readonly disabled: boolean; readonly run: () => void }
}): ReactNode {
  return (
    <>
      <Button variant="ghost" onClick={onClose}>{t('cancel')}</Button>
      <Button variant="secondary" disabled={check.disabled} onClick={check.run}>{check.label}</Button>
      <Button variant="primary" kbd="⌘↵" disabled={submit.disabled} onClick={submit.run}>{submit.label}</Button>
    </>
  )
}
