/** Controls shared by the phone sign-in forms. */
import type { ReactNode } from 'react'
import { Button, Input } from '@moonweaveai/orsus-client-ui-primitives'
import type { PropsLocale } from '@moonweaveai/orsus-client-ui-slots'
import css from './FeedPage.module.css'

interface ConnectedProps extends PropsLocale<'feed'> {
  account: string
  busy: boolean
  reconnect: boolean
  onReconnect: () => void
  onDisconnect: () => void
}

/** Show the connected account with its reconnect and disconnect buttons.
 * @param props - account label, request state, and the two gestures.
 * @returns the connected-account row.
 */
export function ConnectedAccountActions({ account, busy, reconnect, onReconnect, onDisconnect, t }: ConnectedProps) {
  return <div className={css.actions}>
    <p>{t('connected')} {account}</p>
    <Button size="sm" variant="secondary" disabled={busy} onClick={onReconnect}>{t(reconnect ? 'cancelReconnect' : 'reconnect')}</Button>
    <Button size="sm" variant="ghost" disabled={busy} onClick={onDisconnect}>{t('disconnect')}</Button>
  </div>
}

/** Submit the trimmed phone number of a sign-in that replaces or adds an account.
 * @param props - entered phone number, the submit gesture, and the form's fields and button.
 * @returns the phone form.
 */
export function PhoneEntryForm({ phone, onSubmit, children }: {
  phone: string
  onSubmit: (phone: string) => void
  children: ReactNode
}) {
  return <form className={css.form} onSubmit={(event) => {
    event.preventDefault()
    onSubmit(phone.trim())
  }}>{children}</form>
}

interface SmsCodeProps extends PropsLocale<'feed'> {
  code: string
  onCodeChange: (code: string) => void
  /** Accepted form of the trimmed code. */
  pattern: RegExp
  busy: boolean
  variant?: 'outline'
  /** Receives the trimmed code after the field is cleared. */
  onSubmit: (code: string) => void
}

/** Collect the SMS code of a sent sign-in message.
 * @param props - field value, accepted pattern, and the submit gesture.
 * @returns the code form.
 */
export function SmsCodeForm({ code, onCodeChange, pattern, busy, variant, onSubmit, t }: SmsCodeProps) {
  return <form className={css.form} onSubmit={(event) => {
    event.preventDefault()
    const entered = code.trim()
    onCodeChange('')
    onSubmit(entered)
  }}>
    <p>{t('maimaiCodeSent')}</p>
    <label className={css.field}>{t('maimaiSmsCode')}
      <Input autoComplete="one-time-code" inputMode="numeric" value={code} onChange={(event) => { onCodeChange(event.currentTarget.value) }} />
    </label>
    <Button size="sm" variant="secondary" type="submit" {...(variant === undefined ? {} : { variant })} disabled={busy || !pattern.test(code.trim())}>{t('maimaiVerifyCode')}</Button>
  </form>
}
