/** The shared modal dialog and confirmation dialog, with the labels of the Files dictionary. */

import type { ReactNode } from 'react'
import { ConfirmDialog as SharedConfirmDialog, Dialog as SharedDialog } from '@moonweaveai/orsus-client-ui-primitives'
import { k } from './cx.ts'
import { useT } from './runtime.tsx'

/** `sm` 440 (confirm), `md` 560 (form), `lg` 680 (create and settings). */
export type DialogSize = 'sm' | 'md' | 'lg'

/** Props of {@link Dialog}. */
export interface DialogProps {
  title: string
  /** One muted line under the title. */
  description?: string
  children: ReactNode
  /** Footer content (buttons); omit for dialogs that save in place. */
  footer?: ReactNode
  onClose?: () => void
  size?: DialogSize
  /** Unsaved edits: Esc, the scrim and the close button ask to discard instead of closing. */
  dirty?: boolean
  /** Called on Cmd/Ctrl+Enter. */
  onSubmit?: () => void
  /** Dropped files anywhere on the dialog; shows a drop hint while dragging. */
  onFiles?: (files: File[]) => void
}

/**
 * The shared modal dialog with the close, discard and drop texts of Files.
 * @param props - dialog content and handlers.
 * @returns the dialog.
 */
export function Dialog({ title, description, children, footer, onClose, size = 'sm', dirty, onSubmit, onFiles }: DialogProps) {
  const t = useT()
  return (
    <SharedDialog title={title} size={size} closeLabel={t('close')} onClose={onClose ?? (() => undefined)}
      dirty={dirty === true}
      discard={{ title: t('discardUnsavedChanges'), body: t('closingNowDropsWhatYou'), confirm: t('discard'), cancel: t('keepEditing') }}
      {...(description === undefined ? {} : { description })}
      {...(footer === undefined ? {} : { footer })}
      {...(onSubmit === undefined ? {} : { onSubmit })}
      {...(onFiles === undefined ? {} : { onFiles, dropLabel: t('dropToAttach') })}>
      {children}
    </SharedDialog>
  )
}

/**
 * Confirmation dialog: a question as the title and the consequences as children. Focus starts on Cancel.
 * @param props - texts and handlers; `danger` makes the confirm button solid danger (default).
 * @returns the dialog.
 */
export function ConfirmDialog({ title, children, confirmLabel, cancelLabel, danger = true, onConfirm, onClose }: {
  title: string
  children?: ReactNode
  confirmLabel: string
  cancelLabel?: string
  danger?: boolean
  onConfirm: () => void
  onClose: () => void
}) {
  const t = useT()
  return (
    <SharedConfirmDialog title={title} confirmLabel={confirmLabel} cancelLabel={cancelLabel ?? t('cancel')} closeLabel={t('close')}
      danger={danger} onConfirm={onConfirm} onClose={onClose}>
      {children == null ? undefined : <div className={k('dlg-consequence')}>{children}</div>}
    </SharedConfirmDialog>
  )
}
