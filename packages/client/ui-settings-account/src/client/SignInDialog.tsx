/** Account authorization dialog; errors allow retry after cancelling any active attempt. */
import { useEffect, useId, useRef, useState, type MouseEvent } from 'react'
import { Button, CharacterScene, ErrorBar, IconButton, IconCloseOutlineRegular, IconGlobeOutlineRegular, IconLinkOutlineRegular, IconLoadingOutlineRegular, Modal, ProviderMark, type SceneGuest, type SceneEyes } from '@moonweaveai/orsus-client-ui-primitives'
import type { AccountSnapshot } from './AccountSection.tsx'
import type { AccountCoordinationProbeResult, AccountOAuthProvider, ConfigureOAuthClientInput, SetCoordinationServerInput, SignInAttemptId } from '@moonweaveai/orsus-account/types'
import type { AccountKey } from './locales.ts'
import { authorizeUrlWithTheme } from './authorize-url.ts'
import { PasswordRecovery, type PasswordRecoveryActions } from './PasswordRecovery.tsx'
import css from './SignInDialog.module.css'

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
/** Two characters look over the upper edge of the dialog. */
const guests = (left: string, right: string, activity?: SceneGuest['activity']): readonly SceneGuest[] => [
  { id: left, size: 104, x: -58, y: -14, tilt: -3, activity }, { id: right, size: 104, x: 58, y: -14, tilt: 3, activity },
]

const HASH_JOIN_RE = /^#\/join\/([A-Za-z0-9_-]{6,128})$/u

function readHashJoinToken(): string {
  if (typeof window === 'undefined') return ''
  return HASH_JOIN_RE.exec(window.location.hash)?.[1] ?? ''
}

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
  /** Persist Coordination Hub mode and optional self-hosted URL. */
  setCoordinationServer?: (input: SetCoordinationServerInput) => Promise<void>
  /** Probe a Coordination Hub server URL for reachability. */
  probeCoordinationServer?: (origin?: string) => Promise<AccountCoordinationProbeResult>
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
  setCoordinationServer?: AccountOAuthActions['setCoordinationServer'] | undefined
  probeCoordinationServer?: AccountOAuthActions['probeCoordinationServer'] | undefined
}): AccountOAuthActions {
  return {
    startOAuth: actions.startOAuth,
    ...(actions.configureOAuthProvider === undefined ? {} : { configureOAuthProvider: actions.configureOAuthProvider }),
    ...(actions.configureAndStartOAuth === undefined ? {} : { configureAndStartOAuth: actions.configureAndStartOAuth }),
    ...(actions.signInWithVerifiedToken === undefined ? {} : { signInWithVerifiedToken: actions.signInWithVerifiedToken }),
    ...(actions.startDeviceFlow === undefined ? {} : { startDeviceFlow: actions.startDeviceFlow }),
    ...(actions.setCoordinationServer === undefined ? {} : { setCoordinationServer: actions.setCoordinationServer }),
    ...(actions.probeCoordinationServer === undefined ? {} : { probeCoordinationServer: actions.probeCoordinationServer }),
  }
}

/** @param props - safe account state, localized copy, and user actions. @returns login dialog. */
export function SignInDialog({
  account, colorScheme, start, cancel, close, useApiKey, clearLoginFailure, registerAccount,
  signInWithPassword, startOAuth, configureOAuthProvider, configureAndStartOAuth, signInWithVerifiedToken, startDeviceFlow,
  setCoordinationServer, probeCoordinationServer,
  recovery, reauthenticating = false,
  initialEmail, inviteToken: propInviteToken, inviteSpaceTitle, onInviteJoined, t,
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
  /** Optional email address prefilled from an invitation link. */
  initialEmail?: string | undefined
  /** Optional Space invitation token or link to accept immediately after sign-in. */
  inviteToken?: string | undefined
  /** Optional Space name displayed when signing in from an invitation link. */
  inviteSpaceTitle?: string | undefined
  /** Called with the joined Space id after an invitation token is accepted. */
  onInviteJoined?: ((spaceId: string) => void) | undefined
  t: (key: AccountKey) => string
}) {
  const [recovering, setRecovering] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const [intent, setIntent] = useState<'login' | 'register'>('login')
  const [email, setEmail] = useState(initialEmail ?? '')
  const [inviteInput, setInviteInput] = useState(() => propInviteToken ?? readHashJoinToken())
  const [showInviteInput, setShowInviteInput] = useState(false)
  const [resolvedInviteSpace, setResolvedInviteSpace] = useState<string | undefined>(inviteSpaceTitle)
  const [passwordLimit, setPasswordLimit] = useState<{ email: string; until: number } | null>(null)
  const [passwordClock, setPasswordClock] = useState(Date.now)
  const inviteJoinedRef = useRef(false)
  const activeInviteToken = inviteInput.trim()
  useEffect(() => {
    if (initialEmail !== undefined && initialEmail !== '' && email === '') setEmail(initialEmail)
  }, [initialEmail, email])
  useEffect(() => {
    if (activeInviteToken === '' || resolvedInviteSpace !== undefined || typeof window === 'undefined' || typeof fetch !== 'function') return
    const controller = new AbortController()
    void fetch(`api/space-peer.invite?token=${encodeURIComponent(activeInviteToken)}`, {
      cache: 'no-store',
      signal: controller.signal,
    }).then(async (res) => {
      if (!res.ok) return
      const data: unknown = await res.json()
      if (typeof data !== 'object' || data === null || !('invitation' in data)) return
      const inv = (data as { invitation?: { spaceTitle?: unknown; email?: unknown } }).invitation
      if (typeof inv?.spaceTitle === 'string' && inv.spaceTitle !== '') setResolvedInviteSpace(inv.spaceTitle)
      if (typeof inv?.email === 'string' && inv.email !== '') setEmail(current => current === '' ? inv.email as string : current)
    }).catch(() => {
      // Ignore lookup failures when offline or when no invitation endpoint is mounted.
    })
    return () => { controller.abort() }
  }, [activeInviteToken, resolvedInviteSpace])
  const passwordRetry = intent === 'login' && passwordLimit?.email === email.trim().toLowerCase()
    ? Math.max(0, Math.ceil((passwordLimit.until - passwordClock) / 1000)) : 0
  useEffect(() => {
    if (passwordRetry === 0) return
    const timer = setTimeout(() => { setPasswordClock(Date.now()) }, 1000)
    return () => { clearTimeout(timer) }
  }, [passwordClock, passwordRetry])
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [passwordVisible, setPasswordVisible] = useState(false)
  const [secretFocused, setSecretFocused] = useState(false)
  const fieldId = useId()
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
  const coordView = account.view?.coordinationServer
  const [coordOpen, setCoordOpen] = useState(false)
  const [coordMode, setCoordMode] = useState<'official' | 'self-hosted'>(coordView?.mode ?? 'official')
  const [coordCustomOrigin, setCoordCustomOrigin] = useState(coordView?.customOrigin ?? '')
  const [coordBusy, setCoordBusy] = useState(false)
  const [coordProbe, setCoordProbe] = useState<AccountCoordinationProbeResult | null>(null)
  const [coordMessage, setCoordMessage] = useState<{ kind: 'ok' | 'error'; key: AccountKey } | null>(null)
  useEffect(() => {
    if (coordView === undefined) return
    setCoordMode(coordView.mode)
    setCoordCustomOrigin(coordView.customOrigin)
  }, [coordView?.mode, coordView?.customOrigin])
  const probeServer = async () => {
    if (probeCoordinationServer === undefined) return
    const target = coordMode === 'self-hosted' ? coordCustomOrigin.trim() : coordView?.officialOrigin
    if (coordMode === 'self-hosted' && (target === undefined || target === '')) {
      setCoordMessage({ kind: 'error', key: 'coordServerInvalidUrl' })
      return
    }
    setCoordBusy(true)
    setCoordMessage(null)
    try {
      const result = await probeCoordinationServer(target)
      setCoordProbe(result)
    } finally {
      setCoordBusy(false)
    }
  }
  const saveServer = async () => {
    if (setCoordinationServer === undefined) return
    const trimmed = coordCustomOrigin.trim()
    if (coordMode === 'self-hosted' && !/^https?:\/\/[^/\s]+$/iu.test(trimmed)) {
      setCoordMessage({ kind: 'error', key: 'coordServerInvalidUrl' })
      return
    }
    setCoordBusy(true)
    setCoordMessage(null)
    try {
      await setCoordinationServer({
        mode: coordMode,
        ...(trimmed === '' ? {} : { customOrigin: trimmed }),
      })
      setCoordMessage({ kind: 'ok', key: 'coordServerSaved' })
    } catch {
      setCoordMessage({ kind: 'error', key: 'coordServerSaveFailed' })
    } finally {
      setCoordBusy(false)
    }
  }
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
  useEffect(() => {
    if (phase === 'initializing' || phase === 'waiting-browser' || phase === 'exchanging' || phase === 'committing') setReturned(false)
  }, [attempt?.id, phase])
  useEffect(() => {
    if (account.view?.status !== 'credential-stored') return
    if (activeInviteToken !== '' && !inviteJoinedRef.current && typeof fetch === 'function') {
      inviteJoinedRef.current = true
      void fetch('api/space-peer.join', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token: activeInviteToken }),
        cache: 'no-store',
      }).then(async (res) => {
        if (!res.ok) return
        const data: unknown = await res.json()
        const joinedSpaceId = typeof data === 'object' && data !== null && 'joined' in data
          && typeof (data as { joined?: { spaceId?: unknown } }).joined?.spaceId === 'string'
          ? (data as { joined: { spaceId: string } }).joined.spaceId
          : undefined
        if (typeof window !== 'undefined' && HASH_JOIN_RE.test(window.location.hash)) {
          window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`)
        }
        if (joinedSpaceId !== undefined) onInviteJoined?.(joinedSpaceId)
      }).catch(() => {
        // Post-login email auto-claim still activates email-matched invitations on the Host.
      }).finally(() => { close() })
      return
    }
    close()
  }, [account.view?.status, activeInviteToken, onInviteJoined, close])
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
  /** Characters close their eyes while a password is typed. */
  const secretField = { onFocus: () => { setSecretFocused(true) }, onBlur: () => { setSecretFocused(false) } }
  /** Pressing the button in a field keeps the focus there, so that the characters see that the password is shown. */
  const keepFocus = { onMouseDown: (event: MouseEvent) => { event.preventDefault() } }
  const eyes: SceneEyes = !secretFocused || !(formMode || recovering) ? 'open' : passwordVisible && !recovering ? 'peek' : 'shut'
  const [people, sentence]: readonly [readonly SceneGuest[], AccountKey] = recovering ? [guests('av05', 'av30'), 'sayForgot']
    : waiting ? [guests('av36', 'av22', 'reading'), 'sayWaiting']
      : error || formError !== null ? [guests('av36', 'av22', 'blocked'), 'sayOops']
        : timedOut ? [guests('av36', 'av22', 'paused'), 'sayLate']
          : passwordRetry > 0 ? [guests('av36', 'av22', 'paused'), 'sayRest']
            : intent === 'register' ? [guests('av38', 'av19'), 'sayNew'] : [guests('av36', 'av22'), reauthenticating ? 'sayAgain' : 'sayHello']
  const scene = <CharacterScene className={css.scene} guests={people} hands eyes={eyes}
    speech={t(eyes === 'shut' ? 'sayCover' : eyes === 'peek' ? 'sayPeek' : sentence)} />
  /** Last in the dialog, so that the keyboard focus starts in the form. */
  const closeButton = <span className={css.closeButton}><IconButton icon={IconCloseOutlineRegular} label={t('close')} onClick={dismiss} /></span>
  const dialogClass = (reauthenticating ? css.reauthSheet : css.card) as string
  if (recovering) return <Modal open headless title={t('forgotPassword')} placement={reauthenticating ? 'end' : 'center'} onClose={dismiss} className={dialogClass}>
    {scene}
    <div className={css.content}>
      <PasswordRecovery
        initialEmail={email} actions={recovery} t={t}
        onBack={() => { setRecovering(false) }} onSecretFocus={setSecretFocused}
      />
    </div>
    {closeButton}
  </Modal>
  return <Modal open headless title={title} onClose={dismiss} placement={reauthenticating ? 'end' : 'center'} className={dialogClass}>
    {scene}
    <div className={css.content}>
      <h2 className={css.heading}>{title}</h2>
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
          {activeInviteToken !== '' && (
            <p className={css.description} role="status">
              {resolvedInviteSpace !== undefined
                ? t('inviteJoinBanner').replace('{space}', resolvedInviteSpace)
                : t('inviteJoinGeneric')}
            </p>
          )}
          <p className={css.description}>{t(reauthenticating && intent === 'login' ? 'sessionExpiredDescription' : 'loginDescription')}</p>
          <div className={css.providers}>
            {visibleProviders.map(provider => <button key={provider} type="button" className={css.provider} aria-label={t(provider)} disabled={busy}
              onClick={() => { clickProvider(provider) }}>
              <ProviderMark provider={provider} /><span>{provider === 'apple' ? t('providerNameApple') : providerDisplayName(provider)}</span>
            </button>)}
            {start !== undefined && <button type="button" className={css.provider} aria-label={t('continueInBrowser')} disabled={busy}
              onClick={() => { void run(() => start()) }}>
              <IconGlobeOutlineRegular size={20} /><span>{t('browserName')}</span>
            </button>}
          </div>
          <div className={css.methodDivider}><span>{t('orEmailDivider')}</span></div>
          <label className={css.field}>{t('email')}
            <input type="email" autoComplete="username" data-modal-autofocus value={email} disabled={busy} onChange={(event) => { setEmail(event.target.value); setFormError(null) }} />
          </label>
          <div className={css.field}>
            <div className={css.labelRow}>
              <label htmlFor={fieldId}>{t('password')}</label>
              {intent === 'login' && <button type="button" className={css.switchAction} disabled={busy}
                onClick={() => { setPassword(''); setFormError(null); setRecovering(true) }}>{t('forgotPassword')}</button>}
            </div>
            <div className={css.reveal}>
              <input id={fieldId} type={passwordVisible ? 'text' : 'password'} autoComplete={intent === 'register' ? 'new-password' : 'current-password'} value={password} disabled={busy}
                {...secretField} onChange={(event) => { setPassword(event.target.value); setFormError(null) }} />
              <button type="button" aria-controls={fieldId} {...keepFocus} onClick={() => { setPasswordVisible(value => !value) }}>{t(passwordVisible ? 'hidePassword' : 'showPassword')}</button>
            </div>
          </div>
          {intent === 'register' && <label className={css.field}>{t('confirmPassword')}
            <input type={passwordVisible ? 'text' : 'password'} autoComplete="new-password" value={confirm} disabled={busy} {...secretField}
              onChange={(event) => { setConfirm(event.target.value); setFormError(null) }} />
          </label>}
          {showInviteInput ? (
            <label className={css.field}>{t('inviteCodeLabel')}
              <input type="text" value={inviteInput} disabled={busy} placeholder={t('inviteCodePlaceholder')}
                onChange={(event) => { setInviteInput(event.target.value); setResolvedInviteSpace(undefined) }} />
            </label>
          ) : null}
          {passwordRetry > 0 && <p className={css.description} role="status">{t('passwordLimited').replace('{seconds}', String(passwordRetry))}</p>}
          {formError !== null && <ErrorBar onDismiss={() => { setFormError(null) }}>{t(formError)}</ErrorBar>}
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
      </form> : <p className={css.description}>
        {error ? t(failureKey) : t('timeoutDescription')}
      </p>}
    </div>
    <div className={css.foot}>
      <Button variant="primary" className={css.wide} disabled={busy || committing || waiting || account.view === undefined || passwordRetry > 0}
        aria-label={waiting ? t('waiting') : undefined}
        onClick={formMode ? submitAccount : returnToForm}>
        {waiting ? <IconLoadingOutlineRegular className={css.spinner} /> : t(expired || error ? 'retry' : intent === 'register' ? 'register' : 'signIn')}
      </Button>
      {formMode && setupProvider === null && <p className={css.switchRow}>
        <span>{t(intent === 'register' ? 'haveAccountLead' : 'needAccountLead')}</span>
        <button type="button" className={css.switchAction} disabled={busy}
          onClick={() => { setIntent(intent === 'register' ? 'login' : 'register'); setFormError(null) }}>
          {t(intent === 'register' ? 'haveAccountAction' : 'needAccountAction')}
        </button>
      </p>}
      <Button className={css.wide} disabled={committing || busy}
        onClick={active || reauthenticating ? dismiss : useApiKey}>{t(active ? 'cancel' : reauthenticating ? 'later' : 'addApiKey')}</Button>
      {formMode && setupProvider === null && <div className={css.more}>
        {!showInviteInput && activeInviteToken === '' && <button type="button" className={css.quietLink} disabled={busy} onClick={() => { setShowInviteInput(true) }}>
          {t('inviteCodeToggle')}
        </button>}
        {(configureOAuthProvider !== undefined || configureAndStartOAuth !== undefined || signInWithVerifiedToken !== undefined) && (
          <button type="button" className={css.quietLink} disabled={busy} onClick={() => { openCustomSetup('github') }}>
            {t('customOAuthOrToken')}
          </button>
        )}
        {(setCoordinationServer !== undefined || probeCoordinationServer !== undefined) && (
          <div className={css.coordSection}>
            <button
              type="button"
              className={css.coordToggle}
              aria-expanded={coordOpen}
              disabled={busy}
              onClick={() => { setCoordOpen(open => !open); setCoordMessage(null) }}
            >
              <span>{t('coordServerToggle').replace('{origin}', coordView?.effectiveOrigin ?? 'https://auth.moonweaveai.org')}</span>
              <span className={css.coordBadge}>
                {t(coordView?.mode === 'self-hosted' ? 'coordServerModeSelfHosted' : 'coordServerModeOfficial')}
              </span>
            </button>
            {coordOpen && (
              <div className={css.coordPanel}>
                <div className={css.coordModes} role="group" aria-label={t('coordServerTitle')}>
                  <Button
                    size="sm"
                    type="button"
                    variant={coordMode === 'official' ? 'secondary' : 'ghost'}
                    aria-pressed={coordMode === 'official'}
                    disabled={coordBusy}
                    onClick={() => { setCoordMode('official'); setCoordProbe(null); setCoordMessage(null) }}
                  >
                    {t('coordServerModeOfficial')}
                  </Button>
                  <Button
                    size="sm"
                    type="button"
                    variant={coordMode === 'self-hosted' ? 'secondary' : 'ghost'}
                    aria-pressed={coordMode === 'self-hosted'}
                    disabled={coordBusy}
                    onClick={() => { setCoordMode('self-hosted'); setCoordProbe(null); setCoordMessage(null) }}
                  >
                    {t('coordServerModeSelfHosted')}
                  </Button>
                </div>
                {coordMode === 'self-hosted' && (
                  <label className={css.field}>
                    {t('coordServerUrlLabel')}
                    <input
                      type="url"
                      value={coordCustomOrigin}
                      disabled={coordBusy}
                      placeholder={t('coordServerUrlPlaceholder')}
                      onChange={(event) => { setCoordCustomOrigin(event.target.value); setCoordProbe(null); setCoordMessage(null) }}
                    />
                  </label>
                )}
                <div className={css.coordActions}>
                  {probeCoordinationServer !== undefined && (
                    <Button size="sm" variant="secondary" type="button" disabled={coordBusy} onClick={() => { void probeServer() }}>
                      {t(coordBusy ? 'coordServerTesting' : 'coordServerTest')}
                    </Button>
                  )}
                  {setCoordinationServer !== undefined && (
                    <Button size="sm" variant="primary" type="button" disabled={coordBusy} onClick={() => { void saveServer() }}>
                      {t('coordServerSave')}
                    </Button>
                  )}
                  {coordProbe !== null && (
                    <span className={coordProbe.ok ? css.coordStatusOk : css.coordStatusErr} role="status">
                      {t(coordProbe.ok ? 'coordServerReachable' : 'coordServerUnreachable')}
                    </span>
                  )}
                </div>
                {coordMessage !== null && (
                  <span className={coordMessage.kind === 'ok' ? css.coordStatusOk : css.coordStatusErr} role="status">
                    {t(coordMessage.key)}
                  </span>
                )}
              </div>
            )}
          </div>
        )}
      </div>}
    </div>
    {closeButton}
  </Modal>
}
