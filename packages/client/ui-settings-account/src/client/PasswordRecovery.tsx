/** Password recovery form shared by the settings dialog and Desktop Welcome. */
import { ErrorBar } from '@moonweaveai/orsus-client-ui-primitives'
import { useEffect, useId, useRef, useState } from 'react'
import css from './SignInDialog.module.css'

/** Actions that settle only after the account Host confirms the operation. */
export interface PasswordRecoveryActions {
  /** @param email - account email. @returns server-provided resend cooldown. */
  requestPasswordReset(email: string): Promise<number>
  /** @param token - emailed recovery code. @param password - replacement secret. */
  resetPassword(token: string, password: string): Promise<void>
}

/** Password recovery translation keys. */
export type PasswordRecoveryKey =
  | 'forgotPassword' | 'resetTitle' | 'resetSend' | 'resetSent' | 'resetCode' | 'resetResend'
  | 'resetChoosePassword' | 'resetStrength' | 'resetStrengthLength' | 'resetStrengthCase' | 'resetStrengthNumber'
  | 'resetResendIn' | 'resetNewPassword' | 'resetSave' | 'resetSuccess' | 'resetRequestFailed' | 'resetFailed'
  | 'email' | 'emailInvalid' | 'confirmPassword' | 'passwordShort' | 'passwordMismatch' | 'signIn'

/**
 * Guide a member through the challenge returned by the server and password replacement.
 * @param props - current address, translated copy, Host actions, and return action.
 * @returns the recovery form or confirmed completion.
 */
export function PasswordRecovery({ initialEmail, actions, headingId, onBack, onSecretFocus, t }: {
  readonly initialEmail: string
  readonly headingId?: string
  readonly actions: PasswordRecoveryActions
  readonly onBack: () => void
  /** Told when a password field gains or loses the focus. */
  readonly onSecretFocus?: ((focused: boolean) => void) | undefined
  readonly t: (key: PasswordRecoveryKey) => string
}) {
  const generatedId = useId()
  const id = headingId ?? generatedId
  const [step, setStep] = useState<'email' | 'code' | 'done'>('email')
  const [address, setAddress] = useState(initialEmail.trim())
  const [token, setToken] = useState('')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [error, setError] = useState<PasswordRecoveryKey>()
  const [busy, setBusy] = useState(false)
  const [resendAt, setResendAt] = useState(0)
  const [now, setNow] = useState(Date.now)
  const inFlight = useRef(false)
  const field = useRef<HTMLInputElement>(null)
  const backButton = useRef<HTMLButtonElement>(null)
  const remaining = Math.max(0, Math.ceil((resendAt - now) / 1000))
  const length = password.length >= 8 && password.length <= 128
  const mixedCase = /\p{Lu}/u.test(password) && /\p{Ll}/u.test(password)
  const numberOrSymbol = /[\p{N}\p{P}\p{S}]/u.test(password)
  const strength = Number(length) + Number(mixedCase) + Number(numberOrSymbol)

  useEffect(() => { (step === 'done' ? backButton.current : field.current)?.focus() }, [step])
  useEffect(() => {
    if (remaining === 0) return
    const timer = setTimeout(() => { setNow(Date.now()) }, 1000)
    return () => { clearTimeout(timer) }
  }, [now, remaining])

  const secret = { onFocus: () => { onSecretFocus?.(true) }, onBlur: () => { onSecretFocus?.(false) } }

  async function run(action: () => Promise<void>, failure: PasswordRecoveryKey): Promise<void> {
    if (inFlight.current) return
    inFlight.current = true
    setBusy(true)
    setError(undefined)
    try { await action() }
    catch { setError(failure) }
    finally { inFlight.current = false; setBusy(false) }
  }

  function send(): void {
    const email = address.trim()
    if (email.length > 320 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { setError('emailInvalid'); return }
    if (remaining > 0) return
    void run(async () => {
      const cooldown = await actions.requestPasswordReset(email)
      const requestedAt = Date.now()
      setAddress(email)
      setNow(requestedAt)
      setResendAt(requestedAt + cooldown * 1000)
      setStep('code')
    }, 'resetRequestFailed')
  }

  function reset(): void {
    if (password.length < 8 || password.length > 128) { setError('passwordShort'); return }
    if (password !== confirm) { setError('passwordMismatch'); return }
    void run(async () => {
      await actions.resetPassword(token.trim(), password)
      setToken('')
      setPassword('')
      setConfirm('')
      setStep('done')
    }, 'resetFailed')
  }

  return <section className={css.recovery} aria-labelledby={id}>
    <h2 id={id}>{t(step === 'code' ? 'resetChoosePassword' : 'resetTitle')}</h2>
    {step === 'done' ? <p className={css.description} role="status">{t('resetSuccess')}</p> :
      <form className={css.form} onSubmit={(event) => {
        event.preventDefault()
        if (step === 'email') send()
        else reset()
      }} aria-busy={busy}>
        {step === 'email' ? <label className={css.field}>{t('email')}
          <input ref={field} type="email" autoComplete="email" required disabled={busy} value={address} onChange={(event) => { setAddress(event.target.value) }} />
        </label> : <>
          <p className={css.description}>{t('resetSent').replace('{email}', address)}</p>
          <label className={css.field}>{t('resetCode')}
            <input ref={field} autoComplete="one-time-code" required disabled={busy} value={token}
              onChange={(event) => { setToken(event.target.value) }} />
          </label>
          <label className={css.field}>{t('resetNewPassword')}
            <input type="password" autoComplete="new-password" required disabled={busy} value={password} {...secret}
              onChange={(event) => { setPassword(event.target.value) }} />
          </label>
          <div className={css.passwordGuidance}>
            <meter min={0} max={3} value={strength} aria-label={t('resetStrength')} />
            <ul>
              <li data-met={length || undefined}>{t('resetStrengthLength')}</li>
              <li data-met={mixedCase || undefined}>{t('resetStrengthCase')}</li>
              <li data-met={numberOrSymbol || undefined}>{t('resetStrengthNumber')}</li>
            </ul>
          </div>
          <label className={css.field}>{t('confirmPassword')}
            <input type="password" autoComplete="new-password" required disabled={busy} value={confirm} {...secret}
              onChange={(event) => { setConfirm(event.target.value) }} />
          </label>
          <button type="button" className={css.switchAction} disabled={busy || remaining > 0} onClick={send}>
            {remaining > 0 ? t('resetResendIn').replace('{seconds}', String(remaining)) : t('resetResend')}
          </button>
        </>}
        {error !== undefined && <ErrorBar onDismiss={() => { setError(undefined) }}>{t(error)}</ErrorBar>}
        <button type="submit" className={css.recoverySubmit} disabled={busy || (step === 'code' && token.trim() === '')}>
          {t(step === 'email' ? 'resetSend' : 'resetSave')}
        </button>
      </form>}
    <button ref={backButton} type="button" className={css.switchAction} disabled={busy} onClick={onBack}>{t('signIn')}</button>
  </section>
}
