/** Account authorization dialog; errors allow retry after cancelling any active attempt. */
import { useEffect, useRef, useState } from 'react'
import { ErrorBar, Button, IconButton, IconCloseOutlineRegular, IconLinkOutlineRegular, IconLoadingOutlineRegular, Modal, ProviderMark } from '@moonweaveai/orsus-client-ui-primitives'
import type { AccountSnapshot } from './AccountSection.tsx'
import type { AccountOAuthProvider, ConfigureOAuthClientInput, SignInAttemptId } from '@moonweaveai/orsus-account/types'
import type { AccountKey } from './locales.ts'
import { authorizeUrlWithTheme } from './authorize-url.ts'
import { PasswordRecovery, type PasswordRecoveryActions } from './PasswordRecovery.tsx'
import css from './SignInDialog.module.css'

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

/** External OAuth and device-flow sign-in actions shared between account surfaces and the sign-in dialog. */
export interface AccountOAuthActions {
  /** @param provider - external account provider. @param intent - create an account or enter one. */
  startOAuth: (provider: AccountOAuthProvider, intent: 'login' | 'register') => Promise<void>
  /** Persist runtime OAuth client credentials on this Host. */
  configureOAuthProvider?: (input: ConfigureOAuthClientInput) => Promise<void>
  /** Persist runtime OAuth credentials and immediately start the provider redirect inside one click gesture. */
  configureAndStartOAuth?: (input: ConfigureOAuthClientInput, intent: 'login' | 'register') => Promise<void>
  /** Verify a live Google or GitHub token directly against the provider API and sign in. */
  signInWithVerifiedToken?: (provider: 'google' | 'github', token: string) => Promise<void>
  /** Start GitHub Device Authorization Flow. */
  startDeviceFlow?: (provider: 'github', clientId?: string) => Promise<void>
}

/**
 * Forward defined OAuth action callbacks into {@link SignInDialog} without passing `undefined` optional properties.
 * @param actions - Source callbacks from the injected account face.
 * @returns Object containing `startOAuth` plus any defined optional OAuth callbacks.
 */
export function pickAccountOAuthProps(actions: {
  startOAuth: AccountOAuthActions['startOAuth']
  configureOAuthProvider?: AccountOAuthActions['configureOAuthProvider'] | undefined
  configureAndStartOAuth?: AccountOAuthActions['configureAndStartOAuth'] | undefined
  signInWithVerifiedToken?: AccountOAuthActions['signInWithVerifiedToken'] | undefined
  startDeviceFlow?: AccountOAuthActions['startDeviceFlow'] | undefined
}): AccountOAuthActions {
  return {
    startOAuth: actions.startOAuth,
    ...(actions.configureOAuthProvider === undefined ? {} : { configureOAuthProvider: actions.configureOAuthProvider }),
    ...(actions.configureAndStartOAuth === undefined ? {} : { configureAndStartOAuth: actions.configureAndStartOAuth }),
    ...(actions.signInWithVerifiedToken === undefined ? {} : { signInWithVerifiedToken: actions.signInWithVerifiedToken }),
    ...(actions.startDeviceFlow === undefined ? {} : { startDeviceFlow: actions.startDeviceFlow }),
  }
}

/** @param props - safe account state, localized copy, and user actions. @returns login dialog. */
export function SignInDialog({
  account, colorScheme, start, cancel, close, useApiKey, clearLoginFailure, registerAccount,
  signInWithPassword, startOAuth, configureOAuthProvider, configureAndStartOAuth, signInWithVerifiedToken, startDeviceFlow,
  recovery, reauthenticating = false, switchingAccount = false, t,
}: AccountOAuthActions & {
  account: AccountSnapshot
  /** Resolved scheme of the active application theme; the copied link carries it. */
  colorScheme: 'light' | 'dark'
  /** Start the browser PKCE redirect sign-in attempt. */
  start?: () => Promise<void>
  cancel: (id: SignInAttemptId) => Promise<void>
  /** Show the email form again after a failed or expired attempt. */
  clearLoginFailure: () => void
  close: () => void
  useApiKey: () => void
  /** @param email - new account address. @param password - chosen secret. */
  registerAccount: (email: string, password: string) => Promise<void>
  /** @param email - existing account address. @param password - account secret. */
  signInWithPassword: (email: string, password: string) => Promise<number | void>
  recovery: PasswordRecoveryActions
  /** Prompt for account proof after the Host invalidates the previous credential. */
  reauthenticating?: boolean
  /** Keep the dialog open while switching away from an already signed-in account. */
  switchingAccount?: boolean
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
  const [setupProvider, setSetupProvider] = useState<'google' | 'github' | null>(null)
  const [oauthClientId, setOauthClientId] = useState('')
  const [oauthClientSecret, setOauthClientSecret] = useState('')
  const [verifiedToken, setVerifiedToken] = useState('')
  const [setupError, setSetupError] = useState<AccountKey | null>(null)
  const [copiedCallback, setCopiedCallback] = useState(false)
  const [copiedDeviceCode, setCopiedDeviceCode] = useState(false)
  const [copyResult, setCopyResult] = useState<{ messageKey: 'copiedLink' | 'copyFailed' } | null>(null)
  const [returned, setReturned] = useState(false)
  const attempt = account.view?.attempt
  const platformOrigin = account.view?.links.usageUrl
  useEffect(() => { setCopyResult(null); setCopiedDeviceCode(false) }, [attempt?.id, attempt?.authorizeUrl])
  useEffect(() => {
    if (copyResult === null) return
    const timer = setTimeout(() => { setCopyResult(null) }, 2000)
    return () => { clearTimeout(timer) }
  }, [copyResult])
  useEffect(() => {
    if (!copiedCallback) return
    const timer = setTimeout(() => { setCopiedCallback(false) }, 2000)
    return () => { clearTimeout(timer) }
  }, [copiedCallback])
  useEffect(() => {
    if (!copiedDeviceCode) return
    const timer = setTimeout(() => { setCopiedDeviceCode(false) }, 2000)
    return () => { clearTimeout(timer) }
  }, [copiedDeviceCode])
  const authorizeUrl = attempt?.authorizeUrl
  const deviceCode = attempt?.deviceCode
  const phase = attempt?.phase
  const active = busy || phase === 'initializing' || phase === 'waiting-browser' || phase === 'exchanging' || phase === 'committing'
  const expired = phase === 'expired'
  const localFailure = failed || account.loginFailed || account.failed
  const error = !returned && (localFailure || phase === 'failed')
  const timedOut = !returned && expired
  const failureKey: AccountKey = !localFailure && phase === 'failed' && attempt?.errorCode === 'no-response'
    ? 'noResponse'
    : !localFailure && phase === 'failed' && attempt?.errorCode === 'oauth-not-configured'
      ? 'oauthNotConfigured'
      : 'failed'
  const waiting = active && !error
  const committing = phase === 'committing'
  const initialProfileId = useRef(account.details?.profile?.status === 'ready' ? account.details.profile.value.id : null)
  const currentProfileId = account.details?.profile?.status === 'ready' ? account.details.profile.value.id : null
  useEffect(() => {
    if (phase === 'initializing' || phase === 'waiting-browser' || phase === 'exchanging' || phase === 'committing') setReturned(false)
  }, [attempt?.id, phase])
  useEffect(() => {
    if (!switchingAccount) {
      if (account.view?.status === 'credential-stored') close()
      return
    }
    if (phase === 'succeeded' || (currentProfileId !== null && currentProfileId !== initialProfileId.current)) close()
  }, [account.view?.status, currentProfileId, phase, switchingAccount, close])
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
    setSetupError(null)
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
  const copyLink = async (url: string) => {
    try {
      await navigator.clipboard.writeText(authorizeUrlWithTheme(url, colorScheme, platformOrigin))
      setCopyResult({ messageKey: 'copiedLink' })
    } catch { setCopyResult({ messageKey: 'copyFailed' }) }
  }
  const copyCallbackUrl = async (value: string) => {
    try {
      await navigator.clipboard.writeText(value)
      setCopiedCallback(true)
    } catch {
      setCopiedCallback(false)
    }
  }
  const copyUserCode = async (code: string) => {
    try {
      await navigator.clipboard.writeText(code)
      setCopiedDeviceCode(true)
    } catch {
      setCopiedDeviceCode(false)
    }
  }
  const callbackUrl = typeof window === 'undefined' ? '' : `${window.location.origin}/api/auth/oauth/callback`
  const providerDisplayName = (provider: 'google' | 'github'): string =>
    t(provider === 'google' ? 'providerNameGoogle' : 'providerNameGitHub')
  const visibleProviders: readonly AccountOAuthProvider[] = account.view?.providers?.apple?.configured === true
    ? ['google', 'github', 'apple']
    : ['google', 'github']
  const openCustomSetup = (provider: 'google' | 'github') => {
    setSetupProvider(provider)
    setSetupError(null)
    setOauthClientId('')
    setOauthClientSecret('')
    setVerifiedToken('')
  }
  const clickProvider = (provider: AccountOAuthProvider) => {
    if (provider === 'google' || provider === 'github') {
      const capability = account.view?.providers?.[provider]
      if (provider === 'github' && capability?.mode === 'device-flow' && startDeviceFlow !== undefined) {
        void run(() => startDeviceFlow('github'))
        return
      }
      if (capability?.mode === 'unconfigured') {
        if (configureAndStartOAuth !== undefined || configureOAuthProvider !== undefined || signInWithVerifiedToken !== undefined) {
          openCustomSetup(provider)
          return
        }
      }
    }
    void run(() => startOAuth(provider, intent))
  }
  const submitOAuthSetup = async () => {
    if (setupProvider === null || (configureAndStartOAuth === undefined && configureOAuthProvider === undefined)) return
    const clientId = oauthClientId.trim()
    const clientSecret = oauthClientSecret.trim()
    if (clientId === '') { setSetupError('oauthConfigSaveFailed'); return }
    setSetupError(null)
    setBusy(true)
    const payload: ConfigureOAuthClientInput = {
      provider: setupProvider,
      clientId,
      ...(clientSecret === '' ? {} : { clientSecret }),
    }
    try {
      if (configureAndStartOAuth !== undefined) {
        setSetupProvider(null)
        await configureAndStartOAuth(payload, intent)
      } else if (configureOAuthProvider !== undefined) {
        await configureOAuthProvider(payload)
        const chosen = setupProvider
        setSetupProvider(null)
        if (chosen === 'github' && clientSecret === '' && startDeviceFlow !== undefined) {
          await startDeviceFlow('github', clientId)
        } else {
          await startOAuth(chosen, intent)
        }
      }
    } catch {
      setSetupProvider(payload.provider)
      setSetupError('oauthConfigSaveFailed')
    } finally {
      setBusy(false)
    }
  }
  const submitVerifiedToken = async () => {
    if (setupProvider === null || signInWithVerifiedToken === undefined) return
    const token = verifiedToken.trim()
    if (token === '') { setSetupError('oauthTokenVerifyFailed'); return }
    setSetupError(null)
    setBusy(true)
    try {
      await signInWithVerifiedToken(setupProvider, token)
      setVerifiedToken('')
      setSetupProvider(null)
      if (switchingAccount) close()
    } catch {
      setSetupError('oauthTokenVerifyFailed')
    } finally {
      setBusy(false)
    }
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
    className={(reauthenticating ? css.reauthSheet : css.dialog) as string}>
    <div className={css.content}>
      <div className={css.header}>
        <h2 className={css.title}>{title}</h2>
        <IconButton icon={IconCloseOutlineRegular} label={t('close')} onClick={dismiss} />
      </div>
      {waiting ? deviceCode !== undefined ? <div className={css.deviceBox}>
        <p className={css.description}>{t('deviceFlowPrompt')}</p>
        <div className={css.deviceCodeRow}>
          <code className={css.deviceCodeText}>{deviceCode.userCode}</code>
          <Button variant="secondary" size="sm" onClick={() => { void copyUserCode(deviceCode.userCode) }}>
            {t(copiedDeviceCode ? 'deviceFlowCopiedCode' : 'deviceFlowCopyCode')}
          </Button>
        </div>
        <a className={css.deviceLink} href={deviceCode.verificationUri} target="_blank" rel="noreferrer">
          {t('deviceFlowOpenPage')}
        </a>
        <span className={css.hint}>{t('browserReturnHint')}</span>
      </div> : <div className={css.waitingBox}>
        {authorizeUrl && <a className={css.openBrowserLink}
          href={authorizeUrlWithTheme(authorizeUrl, colorScheme, platformOrigin)} target="_blank" rel="noreferrer">
          <IconLinkOutlineRegular size={14} />{t('open')}
        </a>}
        <p className={css.description}>
          {t('browserPrompt')}<button type="button" className={css.link} disabled={!authorizeUrl}
            onClick={authorizeUrl ? () => { void copyLink(authorizeUrl) } : undefined}>
            {t(copyResult?.messageKey ?? 'copyLink')}
          </button>{t('browserDescription')}
          <span className={css.hint}>{t('browserReturnHint')}</span>
        </p>
      </div> : formMode ? <form className={css.form} onSubmit={(event) => { event.preventDefault(); submitAccount() }}>
        {setupProvider === null && <>
          <p className={css.description}>{t(reauthenticating && intent === 'login' ? 'sessionExpiredDescription' : 'loginDescription')}</p>
          {start !== undefined && <>
            <Button variant="secondary" type="button" className={css.browserPrimaryButton}
              icon={<IconLinkOutlineRegular size={14} />} disabled={busy}
              onClick={() => { void run(() => start()) }}>
              {t('continueInBrowser')}
            </Button>
            <div className={css.methodDivider}><span>{t('orEmailDivider')}</span></div>
          </>}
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
          {formError !== null && <ErrorBar onDismiss={() => { setFormError(null) }}>{t(formError)}</ErrorBar>}
          <div className={css.providers}>
            {visibleProviders.map(provider => <Button key={provider} variant="secondary" className={`${css.secondaryButton} ${css.providerButton}`}
              icon={<ProviderMark provider={provider} />} disabled={busy}
              onClick={() => { clickProvider(provider) }}>
              <span className={css.providerLabel}>{t(provider)}</span></Button>)}
          </div>
          {(configureOAuthProvider !== undefined || configureAndStartOAuth !== undefined || signInWithVerifiedToken !== undefined) && (
            <button type="button" className={css.customSetupLink} disabled={busy} onClick={() => { openCustomSetup('github') }}>
              {t('customOAuthOrToken')}
            </button>
          )}
        </>}
        {setupProvider !== null && <div className={css.setupPanel}>
          <div className={css.setupHeader}>
            <h3 className={css.setupTitle}>{t('oauthSetupTitle').replace('{provider}', providerDisplayName(setupProvider))}</h3>
            <button type="button" className={css.switchAction} disabled={busy} onClick={() => { setSetupProvider(null); setSetupError(null) }}>
              {t('oauthBackToOptions')}
            </button>
          </div>
          <div className={css.setupProviderSwitch} role="group" aria-label={t('customOAuthOrToken')}>
            {(['google', 'github'] as const).map(provider => (
              <Button key={provider} size="sm" type="button" variant={setupProvider === provider ? 'secondary' : 'ghost'} aria-pressed={setupProvider === provider}
                disabled={busy} onClick={() => { openCustomSetup(provider) }}>
                {providerDisplayName(provider)}
              </Button>
            ))}
          </div>
          <p className={css.description}>{t('oauthSetupDescription').replace('{provider}', providerDisplayName(setupProvider))}</p>
          <div className={css.field}>
            <span>{t('oauthCallbackUrlLabel')}</span>
            <div className={css.callbackRow}>
              <code className={css.callbackCode}>{callbackUrl}</code>
              <Button variant="secondary" size="sm" type="button" onClick={() => { void copyCallbackUrl(callbackUrl) }}>
                {t(copiedCallback ? 'oauthCopiedCallback' : 'oauthCopyCallback')}
              </Button>
            </div>
          </div>
          <label className={css.field}>{t('oauthClientIdLabel')}
            <input type="text" value={oauthClientId} disabled={busy} placeholder={t('oauthClientIdPlaceholder')}
              onChange={(event) => { setOauthClientId(event.target.value); setSetupError(null) }} />
          </label>
          <label className={css.field}>{t('oauthClientSecretLabel')}
            <input type="password" value={oauthClientSecret} disabled={busy} placeholder={t('oauthClientSecretPlaceholder')}
              onChange={(event) => { setOauthClientSecret(event.target.value); setSetupError(null) }} />
          </label>
          <Button variant="secondary" type="button" disabled={busy || (configureAndStartOAuth === undefined && configureOAuthProvider === undefined)}
            onClick={() => { void submitOAuthSetup() }}>
            {t('oauthSaveAndSignIn').replace('{provider}', providerDisplayName(setupProvider))}
          </Button>
          <div className={css.setupDivider}>
            <span className={css.setupTitle}>{t('oauthTokenSectionTitle')}</span>
            <label className={css.field}>{t('oauthTokenLabel')}
              <input type="password" value={verifiedToken} disabled={busy}
                placeholder={t(setupProvider === 'google' ? 'oauthTokenPlaceholderGoogle' : 'oauthTokenPlaceholderGitHub')}
                onChange={(event) => { setVerifiedToken(event.target.value); setSetupError(null) }} />
            </label>
            <Button variant="secondary" type="button" disabled={busy || signInWithVerifiedToken === undefined}
              onClick={() => { void submitVerifiedToken() }}>
              {t('oauthVerifyTokenAction')}
            </Button>
          </div>
          {setupError !== null && <ErrorBar onDismiss={() => { setSetupError(null) }}>{t(setupError)}</ErrorBar>}
        </div>}
        {setupProvider === null && <p className={css.switchRow}>
          <span>{t(intent === 'register' ? 'haveAccountLead' : 'needAccountLead')}</span>
          <button type="button" className={css.switchAction} disabled={busy}
            onClick={() => { setIntent(intent === 'register' ? 'login' : 'register'); setFormError(null) }}>
            {t(intent === 'register' ? 'haveAccountAction' : 'needAccountAction')}
          </button>
        </p>}
      </form> : <p className={css.description}>
        {error ? t(failureKey) : t('timeoutDescription')}
      </p>}
    </div>
    <div className={css.actions}>
      <Button variant="ghost" className={css.secondaryButton} disabled={committing || busy}
        onClick={active || reauthenticating ? dismiss : useApiKey}>{t(active ? 'cancel' : reauthenticating ? 'later' : 'addApiKey')}</Button>
      <Button variant="primary" className={css.primaryButton} disabled={busy || committing || waiting || account.view === undefined || passwordRetry > 0}
        aria-label={waiting ? t('waiting') : undefined}
        onClick={formMode ? submitAccount : returnToForm}>
        {waiting ? <IconLoadingOutlineRegular className={css.spinner} /> : t(expired || error ? 'retry' : intent === 'register' ? 'register' : 'signIn')}
      </Button>
    </div>
  </Modal>
}
