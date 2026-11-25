/** Account authorization dialog; errors allow retry after cancelling any active attempt. */
import { useEffect, useState } from 'react'
import { Button, IconCloseOutlineRegular, IconLoadingOutlineRegular, Modal, ProviderMark } from '@moonweaveai/dsh-client-ui-primitives'
import type { AccountSnapshot } from './AccountSection.tsx'
import type { AccountOAuthProvider, SignInAttemptId } from '@moonweaveai/dsh-cantilune-account/types'
import type { AccountKey } from './locales.ts'
import { authorizeUrlWithTheme } from './authorize-url.ts'
import { PasswordRecovery, type PasswordRecoveryActions } from './PasswordRecovery.tsx'
import css from './SignInDialog.module.css'

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

/** @param props - safe account state, localized copy, and user actions. @returns login dialog. */
export function SignInDialog({
  account, colorScheme, cancel, close, useApiKey, clearLoginFailure, registerAccount,
  signInWithPassword, startOAuth, recovery, reauthenticating = false, t,
}: {
  account: AccountSnapshot
  /** Resolved scheme of the active application theme; the copied link carries it. */
  colorScheme: 'light' | 'dark'
  cancel: (id: SignInAttemptId) => Promise<void>
  /** Show the email form again after a failed or expired attempt. */
  clearLoginFailure: () => void
  close: () => void
  useApiKey: () => void
  /** @param email - new account address. @param password - chosen secret. */
  registerAccount: (email: string, password: string) => Promise<void>
  /** @param email - existing account address. @param password - account secret. */
  signInWithPassword: (email: string, password: string) => Promise<number | void>
  /** @param provider - external account provider. @param intent - create an account or enter one. */
  startOAuth: (provider: AccountOAuthProvider, intent: 'login' | 'register') => Promise<void>
  recovery: PasswordRecoveryActions
  /** Prompt for account proof after the Host invalidates the previous credential. */
  reauthenticating?: boolean
  t: (key: AccountKey) => string
}) {
  const [recovering, setRecovering] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const [intent, setIntent] = useState<'login' | 'register'>('login')
  const [email, setEmail] = useState('')
  const [passwordLimit, setPasswordLimit] = useState<{ email: string; until: number } | null>(null)
  const [passwordClock, setPasswordClock] = useState(Date.now)
  const passwordRetry = intent === 'login' && passwordLimit?.email === email.trim().toLowerCase()
    ? Math.max(0, Math.ceil((passwordLimit.until - passwordClock) / 1000)) : 0
  useEffect(() => {
    if (passwordRetry === 0) return
    const timer = setTimeout(() => { setPasswordClock(Date.now()) }, 1000)
    return () => { clearTimeout(timer) }
  }, [passwordClock, passwordRetry])
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [formError, setFormError] = useState<AccountKey | null>(null)
  const [copyResult, setCopyResult] = useState<{ messageKey: 'copiedLink' | 'copyFailed' } | null>(null)
  const [returned, setReturned] = useState(false)
  const attempt = account.view?.attempt
  useEffect(() => { setCopyResult(null) }, [attempt?.id, attempt?.authorizeUrl])
  useEffect(() => {
    if (copyResult === null) return
    const timer = setTimeout(() => { setCopyResult(null) }, 2000)
    return () => { clearTimeout(timer) }
  }, [copyResult])
  const authorizeUrl = attempt?.authorizeUrl
  const phase = attempt?.phase
  const active = busy || phase === 'initializing' || phase === 'waiting-browser' || phase === 'exchanging' || phase === 'committing'
  const expired = phase === 'expired'
  const localFailure = failed || account.loginFailed || account.failed
  const error = !returned && (localFailure || phase === 'failed')
  const timedOut = !returned && expired
  const failureKey = !localFailure
    && phase === 'failed' && attempt?.errorCode === 'no-response' ? 'noResponse' : 'failed'
  const waiting = active && !error
  const committing = phase === 'committing'
  useEffect(() => {
    if (phase === 'initializing' || phase === 'waiting-browser' || phase === 'exchanging' || phase === 'committing') setReturned(false)
  }, [attempt?.id, phase])
  useEffect(() => { if (account.view?.status === 'credential-stored') close() }, [account.view?.status, close])
  const run = async (action: () => Promise<void>) => {
    setBusy(true)
    setFailed(false)
    try { await action() } catch { setFailed(true) } finally { setBusy(false) }
  }
  const dismiss = () => {
    if (committing || busy) return
    if (active && attempt) void run(async () => { await cancel(attempt.id); close() })
    else close()
  }
  const returnToForm = () => {
    setFormError(null)
    clearLoginFailure()
    const current = attempt
    const progressing = current != null && (current.phase === 'initializing' || current.phase === 'waiting-browser' || current.phase === 'exchanging')
    if (progressing && account.failed) {
      void run(async () => { await cancel(current.id) })
      return
    }
    setFailed(false)
    setReturned(true)
    if (current != null && current.phase !== 'succeeded' && current.phase !== 'committing') {
      void cancel(current.id).catch((_error: unknown) => {
        // The email form is already shown; cancellation failure leaves it there.
      })
    }
  }
  const copyLink = async (authorizeUrl: string) => {
    try {
      await navigator.clipboard.writeText(authorizeUrlWithTheme(authorizeUrl, colorScheme))
      setCopyResult({ messageKey: 'copiedLink' })
    } catch { setCopyResult({ messageKey: 'copyFailed' }) }
  }
  const formMode = !waiting && !error && !timedOut
  const title = error ? t('failureTitle') : active ? t('browserTitle') : timedOut ? t('timeoutTitle') : t(intent === 'register' ? 'register' : reauthenticating ? 'reauthTitle' : 'loginTitle')
  const submitAccount = () => {
    if (passwordRetry > 0) return
    const address = email.trim()
    if (!EMAIL.test(address) || address.length > 320) { setFormError('emailInvalid'); return }
    if (password.length < 8 || password.length > 128) { setFormError('passwordShort'); return }
    if (intent === 'register' && password !== confirm) { setFormError('passwordMismatch'); return }
    setFormError(null)
    void run(async () => {
      if (intent === 'register') await registerAccount(address, password)
      else {
        const retry = await signInWithPassword(address, password)
        if (retry !== undefined) {
          const now = Date.now()
          setPasswordClock(now)
          setPasswordLimit({ email: address.toLowerCase(), until: now + retry * 1000 })
          setPassword('')
        }
      }
    })
  }
  if (recovering) return <Modal open title={t('forgotPassword')} placement={reauthenticating ? 'end' : 'center'} onClose={dismiss} closeLabel={t('close')}>
    <PasswordRecovery initialEmail={email} actions={recovery} t={t} onBack={() => { setRecovering(false) }} />
  </Modal>
  return <Modal open headless title={title} onClose={dismiss} placement={reauthenticating ? 'end' : 'center'}
    backdropBlur={!reauthenticating} className={(reauthenticating ? css.reauthSheet : css.dialog) as string}>
    <div className={css.content}>
      <div className={css.header}>
        <h2 className={css.title}>{title}</h2>
        <button type="button" className={css.close} aria-label={t('close')} onClick={dismiss}>
          <IconCloseOutlineRegular size={14} />
        </button>
      </div>
      {waiting ? <p className={css.description}>
        {t('browserPrompt')}<button type="button" className={css.link} disabled={!authorizeUrl}
          onClick={authorizeUrl ? () => { void copyLink(authorizeUrl) } : undefined}>
          {t(copyResult?.messageKey ?? 'copyLink')}
        </button>{t('browserDescription')}
        <span className={css.hint}>{t('browserReturnHint')}</span>
      </p> : formMode ? <form className={css.form} onSubmit={(event) => { event.preventDefault(); submitAccount() }}>
        <p className={css.description}>{t(reauthenticating && intent === 'login' ? 'sessionExpiredDescription' : 'loginDescription')}</p>
        <label className={css.field}>{t('email')}
          <input type="email" autoComplete="username" value={email} disabled={busy} onChange={(event) => { setEmail(event.target.value); setFormError(null) }} />
        </label>
        <label className={css.field}>{t('password')}
          <input type="password" autoComplete={intent === 'register' ? 'new-password' : 'current-password'} value={password} disabled={busy}
            onChange={(event) => { setPassword(event.target.value); setFormError(null) }} />
        </label>
        {intent === 'login' && <button type="button" className={css.switchAction} disabled={busy}
          onClick={() => { setPassword(''); setFormError(null); setRecovering(true) }}>{t('forgotPassword')}</button>}
        {intent === 'register' && <label className={css.field}>{t('confirmPassword')}
          <input type="password" autoComplete="new-password" value={confirm} disabled={busy} onChange={(event) => { setConfirm(event.target.value); setFormError(null) }} />
        </label>}
        {passwordRetry > 0 && <p className={css.description} role="status">{t('passwordLimited').replace('{seconds}', String(passwordRetry))}</p>}
        {formError !== null && <p className={css.description} role="alert">{t(formError)}</p>}
        <div className={css.providers}>
          {(['google', 'github', 'apple'] as const).map(provider => <Button key={provider} variant="outline" className={`${css.secondaryButton} ${css.providerButton}`}
            icon={<ProviderMark provider={provider} />} disabled={busy}
            onClick={() => { void run(() => startOAuth(provider, intent)) }}>
            <span className={css.providerLabel}>{t(provider)}</span></Button>)}
        </div>
        <p className={css.switchRow}>
          <span>{t(intent === 'register' ? 'haveAccountLead' : 'needAccountLead')}</span>
          <button type="button" className={css.switchAction} disabled={busy}
            onClick={() => { setIntent(intent === 'register' ? 'login' : 'register'); setFormError(null) }}>
            {t(intent === 'register' ? 'haveAccountAction' : 'needAccountAction')}
          </button>
        </p>
      </form> : <p className={css.description}>
        {error ? t(failureKey) : t('timeoutDescription')}
      </p>}
    </div>
    <div className={css.actions}>
      <Button variant="outline" className={css.secondaryButton} disabled={committing || busy}
        onClick={active || reauthenticating ? dismiss : useApiKey}>{t(active ? 'cancel' : reauthenticating ? 'later' : 'addApiKey')}</Button>
      <Button variant="primary" className={css.primaryButton} disabled={busy || committing || waiting || account.view === undefined || passwordRetry > 0}
        aria-label={waiting ? t('waiting') : undefined}
        onClick={formMode ? submitAccount : returnToForm}>
        {waiting ? <IconLoadingOutlineRegular className={css.spinner} /> : t(expired || error ? 'retry' : intent === 'register' ? 'register' : 'signIn')}
      </Button>
    </div>
  </Modal>
}
