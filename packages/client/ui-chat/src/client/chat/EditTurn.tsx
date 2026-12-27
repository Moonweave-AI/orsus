/** Inline editor for a sent message; resending continues in a branch cut before that message. */
import { useRef, useState, type ReactNode } from 'react'
import { ErrorBar, Button, IconWarningTriangleOutlineRegular, isComposingKey } from '@moonweaveai/orsus-client-ui-primitives'
import type { ChatViewSlotProps } from '../contract/slots.ts'
import css from './EditTurn.module.css'

/**
 * Render the editor that replaces a message bubble.
 * @param props - the sent text, the branching resend command, the cancel command, and copy.
 * @returns the editor.
 */
export function EditTurn({ text, onCancel, onResend, t }: {
  text: string
  onCancel: () => void
  /** Branch and send; false keeps the editor open. */
  onResend: (value: string) => Promise<boolean>
  t: ChatViewSlotProps['t']
}): ReactNode {
  const [value, setValue] = useState(text)
  const [busy, setBusy] = useState(false)
  // Set before the re-render, so a repeated key press cannot make a second branch.
  const sending = useRef(false)
  const [failed, setFailed] = useState(false)
  const blocked = busy || value.trim() === ''
  const resend = () => {
    if (blocked || sending.current) return
    sending.current = true
    setBusy(true)
    setFailed(false)
    void onResend(value.trim()).then((sent) => {
      sending.current = false
      setBusy(false)
      if (sent) onCancel()
      else setFailed(true)
    })
  }
  return (
    <div className={css.edit}>
      <textarea
        autoFocus
        rows={2}
        value={value}
        aria-label={t('edit.label')}
        onChange={(event) => { setValue(event.target.value) }}
        onKeyDown={(event) => {
          if (isComposingKey(event)) return
          if (event.key === 'Escape') onCancel()
          else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) resend()
        }}
      />
      <div className={css.note}>
        <IconWarningTriangleOutlineRegular size={14} aria-hidden="true" />
        <span>{t('edit.note')}</span>
      </div>
      {failed && <ErrorBar onDismiss={() => { setFailed(false) }}>{t('edit.failed')}</ErrorBar>}
      <div className={css.actions}>
        <Button size="xs" variant="ghost" onClick={onCancel}>{t('edit.cancel')}</Button>
        <Button size="xs" variant="primary" disabled={blocked} onClick={resend}>{t('edit.resend')}</Button>
      </div>
    </div>
  )
}
