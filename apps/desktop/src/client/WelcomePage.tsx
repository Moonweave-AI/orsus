/** Desktop welcome presentation; account and credential operations stay in the preload. */
import { useEffect, useRef, useState } from 'react'
import type { FormEvent, MouseEvent } from 'react'
import { Toast } from '@moonweaveai/orsus-client-ui-primitives/src/Toast.tsx'
import { StateDot } from '@moonweaveai/orsus-client-ui-primitives/src/StateDot.tsx'
import { ProviderMark } from '@moonweaveai/orsus-client-ui-primitives/src/ProviderMark.tsx'
import { OrsusMark } from '@moonweaveai/orsus-client-ui-primitives/src/OrsusMark.tsx'
import { CharacterStage } from '@moonweaveai/orsus-client-ui-primitives/src/CharacterStage.tsx'
import type { SceneEyes } from '@moonweaveai/orsus-client-ui-primitives/src/CharacterScene.tsx'
import { IconChevronLeftOutlineRegular, IconCopyOutlineRegular, IconGlobeOutlineRegular, IconLinkOutlineRegular } from '@moonweaveai/orsus-client-ui-primitives/src/icons/index.tsx'
import { PasswordRecovery } from '@moonweaveai/orsus-client-ui-settings-account/src/client/PasswordRecovery.tsx'
import { en, zh } from '@moonweaveai/orsus-client-ui-settings-account/src/client/locales.ts'
import type { AccountView } from '@moonweaveai/orsus-account/types'
import type { WelcomeApi, WelcomeModel, WelcomeProvider } from '../welcome-api.ts'

import { WelcomeProfile } from './WelcomeProfile.tsx'
import { welcomeCast, type WelcomeMoment } from './welcome-cast.ts'

type Page = 'entry' | 'key' | 'account' | 'credentials' | 'recovery' | 'profile'
type Intent = 'login' | 'register'

/** An open Orsus answers sooner than this, so the line about getting ready appears only while it starts. */
const PREPARING_DELAY_MS = 600

/**
 * Render the standalone welcome flow using shell-owned operations and localized copy.
 * Clearing the account attempt returns the sign-in status page to the initial choices.
 * @param props.api - isolated preload API; no account credentials reach the renderer.
 * @returns the welcome window and its credential or account screens.
 */
export function Welcome({ api }: { api: WelcomeApi }) {
  const { messages: m } = api
  const recoveryCopy = api.id === 'zh-CN' ? zh : en
  const [offline, setOffline] = useState(() => !navigator.onLine)
  useEffect(() => {
    const sync = () => { setOffline(!navigator.onLine) }
    window.addEventListener('online', sync)
    window.addEventListener('offline', sync)
    return () => {
      window.removeEventListener('online', sync)
      window.removeEventListener('offline', sync)
    }
  }, [])
  const [expiryNotice, setExpiryNotice] = useState(false)
  const [signedOutNotice, setSignedOutNotice] = useState(false)
  const [page, setPage] = useState<Page>('entry')
  const pageRef = useRef<Page>('entry')
  const visiblePage = useRef<Page>('entry')
  const registration = useRef(false)
  const [waitSeconds, setWaitSeconds] = useState(0)
  const [reopenFailed, setReopenFailed] = useState(false)
  const [attempt, setAttempt] = useState<AccountView['attempt']>(null)
  const [accountState, setAccountState] = useState<AccountView | null>(null)
  const [preparing, setPreparing] = useState(false)
  /** A sign-in is under way that has no attempt yet; the account snapshot of a Host that just started must not end it. */
  const requesting = useRef(false)
  const attemptRef = useRef<AccountView['attempt']>(null)
  const [starting, setStarting] = useState(false)
  const [cancelling, setCancelling] = useState(false)
  const [setupProvider, setSetupProvider] = useState<'google' | 'github' | null>(null)
  const [oauthClientId, setOauthClientId] = useState('')
  const [oauthClientSecret, setOauthClientSecret] = useState('')
  const [verifiedToken, setVerifiedToken] = useState('')
  const [copiedDeviceCode, setCopiedDeviceCode] = useState(false)
  const [copyFeedback, setCopyFeedback] = useState<{ status: 'idle' | 'busy' | 'copied' | 'failed' }>({ status: 'idle' })
  const copyState = copyFeedback.status
  const [providers, setProviders] = useState<readonly WelcomeProvider[]>([])
  const [providerId, setProviderId] = useState('')
  const [providerError, setProviderError] = useState('')
  const [models, setModels] = useState<readonly WelcomeModel[]>([])
  const [modelsStatus, setModelsStatus] = useState<'idle' | 'loading' | 'ready' | 'empty'>('idle')
  const [tested, setTested] = useState(false)
  const [modelId, setModelId] = useState('')
  const [intent, setIntent] = useState<Intent>('login')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const validPasswordLength = password.length >= 8 && password.length <= 128
  const [passwordVisible, setPasswordVisible] = useState(false)
  const [keyVisible, setKeyVisible] = useState(false)
  const [secret, setSecret] = useState<'account' | 'key' | null>(null)
  const [typed, setTyped] = useState<number | null>(null)
  const [face, setFace] = useState<string | null>(null)
  const [passwordLimit, setPasswordLimit] = useState<{ email: string; until: number } | null>(null)
  const [passwordClock, setPasswordClock] = useState(Date.now)
  const passwordRetry = intent === 'login' && passwordLimit?.email === email.trim().toLowerCase()
    ? Math.max(0, Math.ceil((passwordLimit.until - passwordClock) / 1000)) : 0
  useEffect(() => {
    if (passwordRetry === 0) return
    const timer = setTimeout(() => { setPasswordClock(Date.now()) }, 1000)
    return () => { clearTimeout(timer) }
  }, [passwordClock, passwordRetry])
  const [accountError, setAccountError] = useState('')
  const [draft, setDraft] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const busyRef = useRef(false)
  const mounted = useRef(true)
  const revision = useRef(0)
  const input = useRef<HTMLInputElement>(null)
  const keyButton = useRef<HTMLButtonElement>(null)
  const focusEntry = useRef(false)

  const providerName = (id: 'google' | 'github') => id === 'google' ? recoveryCopy.providerNameGoogle : recoveryCopy.providerNameGitHub
  function navigate(next: Page) {
    pageRef.current = next
    setSecret(null)
    setTyped(null)
    setPage(next)
  }
  function showAccount(state: AccountView) {
    setAccountState(state)
    if (pageRef.current === 'profile') return
    if (state.status === 'credential-stored' && (state.attempt === null
      ? registration.current && pageRef.current === 'account' : state.attempt.phase === 'succeeded' && state.attempt.created === true)) {
      setPassword('')
      setConfirm('')
      navigate('profile')
      return
    }
    // The email form stays up while the user is filling it; a leftover failed attempt must not replace it.
    if (pageRef.current === 'key' || pageRef.current === 'credentials' || pageRef.current === 'recovery' || (state.attempt === null && pageRef.current === 'entry')) return
    attemptRef.current = state.attempt
    setAttempt(state.attempt)
    setStarting(false)
    setCopyFeedback({ status: 'idle' })
    navigate(state.attempt === null || state.attempt.phase === 'cancelled' ? 'entry' : 'account')
  }

  useEffect(() => {
    mounted.current = true
    document.documentElement.lang = api.id
    document.title = m.welcomeTitle
    const takeNotice = (): void => {
      void api.takeNotice().then((notice) => {
        if (!mounted.current) return
        if (notice === 'session-expired') {
          setSignedOutNotice(false)
          setExpiryNotice(true)
        } else if (notice === 'signed-out') setSignedOutNotice(true)
      }).catch((_closedChannel: unknown) => {
        // A closed Welcome IPC channel must not interrupt the sign-in page.
      })
    }
    takeNotice()
    const stop = api.onAccountState((state) => {
      takeNotice()
      if (requesting.current && state.attempt === null && state.status !== 'credential-stored') { setAccountState(state); return }
      revision.current++
      showAccount(state)
    })
    // The page can open before Orsus is ready; an ordinary answer arrives before this line would appear.
    const waiting = setTimeout(() => { setPreparing(true) }, PREPARING_DELAY_MS)
    void api.getAccountState?.().then((state) => {
      if (mounted.current && revision.current === 0) showAccount(state)
    }).catch((_closedChannel: unknown) => {
      // Initial state lookup may race with window disposal; live watch updates remain authoritative.
    })
    return () => { mounted.current = false; clearTimeout(waiting); stop() }
  }, [api, m.welcomeTitle])

  useEffect(() => {
    if (page === 'entry' && visiblePage.current !== 'entry') void api.analytics?.('auth_page_view', {})
    visiblePage.current = page
    if (page === 'key') input.current?.focus()
    else if (page === 'entry' && focusEntry.current) {
      focusEntry.current = false
      keyButton.current?.focus()
    }
  }, [page, api])

  useEffect(() => {
    if (page !== 'key') return
    let cancel = false
    void api.listProviders().then((rows) => {
      if (!mounted.current || cancel) return
      setProviders(rows)
      setProviderId(current => current !== '' && rows.some(row => row.id === current) ? current : rows[0]?.id ?? '')
      setProviderError(rows.length === 0 ? m.welcomeProviderFailed : '')
    }).catch(() => {
      if (mounted.current && !cancel) setProviderError(m.welcomeProviderFailed)
    })
    return () => { cancel = true }
  }, [page, api, m.welcomeProviderFailed])

  useEffect(() => {
    if (providerId === '') {
      setModels([])
      setModelsStatus('idle')
      return
    }
    let cancel = false
    setModelsStatus('loading')
    void api.listModels(providerId, '').then((rows) => {
      if (!mounted.current || cancel) return
      setModels(rows)
      setModelsStatus(rows.length === 0 ? 'empty' : 'ready')
    }).catch(() => {
      if (!mounted.current || cancel) return
      setModels([])
      setModelsStatus('empty')
    })
    return () => { cancel = true }
  }, [providerId, api])

  useEffect(() => {
    if (copyState !== 'copied' && copyState !== 'failed') return
    const timer = setTimeout(() => { setCopyFeedback({ status: 'idle' }) }, 2000)
    return () => { clearTimeout(timer) }
  }, [copyFeedback])

  async function saveKey(event: FormEvent) {
    event.preventDefault()
    if (busyRef.current) return
    void api.analytics?.('api_key_save_click', {})
    const value = draft.trim()
    if (!/^[\x21-\x7e]+$/.test(value) || /^[A-Z][A-Z0-9_]*=[^=]/.test(value)
      || ((value.startsWith('"') || value.startsWith("'") || value.charCodeAt(0) === 96) && value.at(-1) === value[0])) {
      setError(value === '' ? m.welcomeKeyBlank : m.welcomeKeyInvalid)
      input.current?.focus()
      return
    }
    busyRef.current = true
    setBusy(true)
    setError('')
    try {
      if (providerId === '') {
        setError(m.welcomeProviderFailed)
        return
      }
      const result = tested && modelId !== '' ? await api.saveApiKey(providerId, value, modelId) : await api.saveApiKey(providerId, value)
      if (!mounted.current) return
      if (result.ok) setDraft('')
      else setError(result.reason === 'default-model' ? m.welcomeDefaultModelFailed : m.welcomeKeyFailed)
    } catch {
      if (mounted.current) setError(m.welcomeKeyFailed)
    } finally {
      busyRef.current = false
      if (mounted.current) setBusy(false)
    }
  }
  async function testProvider(): Promise<void> {
    if (busyRef.current || providerId === '' || draft.trim() === '') return
    busyRef.current = true
    setBusy(true)
    setError('')
    setModelId('')
    try {
      const listed = await api.listModels(providerId, draft.trim())
      if (!mounted.current) return
      setModels(listed)
      setModelsStatus(listed.length === 0 ? 'empty' : 'ready')
      setModelId(listed[0]?.id ?? '')
      setTested(true)
    } catch {
      if (mounted.current) { setTested(false); setError(m.welcomeKeyTestFailed) }
    } finally {
      busyRef.current = false
      if (mounted.current) setBusy(false)
    }
  }
  async function skip() {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(true)
    try {
      await api.skip()
      if (mounted.current) setDraft('')
    } catch {
      if (mounted.current) setError(m.welcomeContinueFailed)
    } finally {
      busyRef.current = false
      if (mounted.current) setBusy(false)
    }
  }
  function openAccount(next: Intent) {
    setIntent(next)
    setAccountError('')
    setSetupProvider(null)
    navigate('credentials')
  }
  function openCustomOAuthSetup(provider: 'google' | 'github') {
    setSetupProvider(provider)
    setOauthClientId('')
    setOauthClientSecret('')
    setVerifiedToken('')
    setAccountError('')
  }
  async function startProvider(provider: 'google' | 'github' | 'apple') {
    let known = accountState
    if (known === null && api.getAccountState !== undefined) {
      navigate('account')
      setStarting(true)
      requesting.current = true
      const current = ++revision.current
      try { known = await api.getAccountState() } catch {
        if (mounted.current && revision.current === current) setStarting(false)
        return
      } finally { requesting.current = false }
      if (!mounted.current || revision.current !== current) return
      setAccountState(known)
      setStarting(false)
      navigate('credentials')
    }
    if (provider === 'google' || provider === 'github') {
      const capability = known?.providers?.[provider]
      const startDeviceFlow = api.startDeviceFlow?.bind(api)
      if (provider === 'github' && capability?.mode === 'device-flow' && startDeviceFlow !== undefined) {
        void begin(() => startDeviceFlow('github'), intent === 'register')
        return
      }
      if (capability?.mode === 'unconfigured') {
        if (api.configureOAuthProvider !== undefined || api.signInWithVerifiedToken !== undefined) {
          openCustomOAuthSetup(provider)
          return
        }
      }
    }
    void begin(() => api.startOAuth(provider, intent), intent === 'register')
  }
  async function saveOAuthSetup() {
    if (setupProvider === null || api.configureOAuthProvider === undefined) return
    const clientId = oauthClientId.trim()
    const clientSecret = oauthClientSecret.trim()
    if (clientId === '') { setAccountError(recoveryCopy.oauthConfigSaveFailed); return }
    setAccountError('')
    try {
      const next = await api.configureOAuthProvider({
        provider: setupProvider,
        clientId,
        ...(clientSecret === '' ? {} : { clientSecret }),
      })
      setAccountState(next)
      const chosen = setupProvider
      setSetupProvider(null)
      const startDeviceFlow = api.startDeviceFlow?.bind(api)
      if (chosen === 'github' && clientSecret === '' && startDeviceFlow !== undefined) {
        await begin(() => startDeviceFlow('github', clientId), intent === 'register')
      } else {
        await begin(() => api.startOAuth(chosen, intent), intent === 'register')
      }
    } catch {
      if (mounted.current) setAccountError(recoveryCopy.oauthConfigSaveFailed)
    }
  }
  async function verifyProviderTokenSubmit() {
    if (setupProvider === null || api.signInWithVerifiedToken === undefined) return
    const token = verifiedToken.trim()
    if (token === '') { setAccountError(recoveryCopy.oauthTokenVerifyFailed); return }
    setAccountError('')
    try {
      const state = await api.signInWithVerifiedToken(setupProvider, token)
      if (!mounted.current) return
      setVerifiedToken('')
      setSetupProvider(null)
      showAccount(state)
    } catch {
      if (mounted.current) setAccountError(recoveryCopy.oauthTokenVerifyFailed)
    }
  }
  async function submitAccount(event: FormEvent) {
    event.preventDefault()
    const address = email.trim()
    if (passwordRetry > 0) return
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address) || address.length > 320) { setAccountError(m.welcomeEmailInvalid); return }
    if (!validPasswordLength) { setAccountError(m.welcomePasswordLength); return }
    if (intent === 'register' && password !== confirm) { setAccountError(m.welcomePasswordMismatch); return }
    await begin(() => intent === 'register' ? api.register(address, password) : api.signInWithPassword(address, password), intent === 'register', true)
  }
  async function begin(request: () => Promise<AccountView>, registering: boolean, inlineError = false) {
    registration.current = registering
    setReopenFailed(false)
    navigate('account')
    setStarting(true)
    setAttempt(null)
    attemptRef.current = null
    const current = ++revision.current
    requesting.current = true
    try {
      const state = await request()
      if (!mounted.current || revision.current !== current) return
      if (state.passwordRetryAfterSeconds !== undefined) {
        const now = Date.now()
        setPasswordClock(now)
        setPasswordLimit({ email: email.trim().toLowerCase(), until: now + state.passwordRetryAfterSeconds * 1000 })
        setPassword('')
        setStarting(false)
        setAccountError('')
        navigate('credentials')
      } else showAccount(state)
    } catch {
      if (mounted.current && revision.current === current) {
        setStarting(false)
        if (inlineError) {
          setPassword('')
          setConfirm('')
          setAccountError(registering ? m.welcomeRegistrationFailed : m.welcomePasswordFailed)
          navigate('credentials')
        }
      }
    } finally {
      if (revision.current === current) requesting.current = false
    }
  }
  async function returnToForm() {
    const current = attemptRef.current
    if (current !== null && (current.phase === 'failed' || current.phase === 'expired')) {
      try { await api.cancelSignIn(current.id) } catch { /* The form stays reachable when cancellation fails. */ }
    }
    setStarting(false)
    attemptRef.current = null
    setAttempt(null)
    navigate('credentials')
  }
  async function cancel() {
    if (cancelling || attemptRef.current === null) return
    setCancelling(true)
    const current = ++revision.current
    try {
      const state = await api.cancelSignIn(attemptRef.current.id)
      if (mounted.current && revision.current === current) showAccount(state)
    } catch {
      // The current attempt remains visible so cancellation can be retried.
    } finally {
      if (mounted.current) setCancelling(false)
    }
  }
  async function copyLink() {
    const current = attemptRef.current
    if (current?.phase !== 'waiting-browser' || (copyState === 'busy' || copyState === 'copied')) return
    setCopyFeedback({ status: 'busy' })
    try {
      await api.copySignInLink(current.id)
      if (mounted.current && attemptRef.current === current) setCopyFeedback({ status: 'copied' })
    } catch {
      if (mounted.current && attemptRef.current === current) setCopyFeedback({ status: 'failed' })
    }
  }

  const waitingId = attempt?.phase === 'waiting-browser' ? attempt.id : undefined
  useEffect(() => {
    setWaitSeconds(0)
    if (waitingId === undefined) return
    const startedAt = Date.now()
    const timer = setInterval(() => { setWaitSeconds(Math.floor((Date.now() - startedAt) / 1000)) }, 1000)
    return () => { clearInterval(timer) }
  }, [waitingId])

  async function reopenBrowser(): Promise<void> {
    const waitingAttempt = attemptRef.current
    if (waitingAttempt?.phase !== 'waiting-browser') return
    setReopenFailed(false)
    try { await api.reopenSignInLink(waitingAttempt.id) }
    catch { if (mounted.current && attemptRef.current === waitingAttempt) setReopenFailed(true) }
  }

  const phase = starting ? 'initializing' : attempt?.phase ?? 'failed'
  const waiting = phase === 'waiting-browser'
  const failed = phase === 'expired' || phase === 'failed'
  const title = phase === 'initializing' ? m.welcomeAuthStarting
    : waiting ? m.welcomeAuthWaiting : phase === 'expired' ? m.welcomeAuthExpired
      : phase === 'failed' ? m.welcomeAuthFailed : m.welcomeAuthExchanging
  const heading = page === 'entry' ? 'welcome-heading' : page === 'key' ? 'key-title' : page === 'credentials' ? 'account-title' : page === 'recovery' ? 'recovery-title' : page === 'profile' ? 'profile-title' : 'auth-status'
  const cast = welcomeCast(moment(), face)
  const eyes: SceneEyes = secret === null ? 'open' : (secret === 'key' ? keyVisible : passwordVisible) ? 'peek' : 'shut'
  const speech = eyes === 'shut' ? m.welcomeSayCover : eyes === 'peek' ? m.welcomeSayPeek : m[cast.speech]

  function moment(): WelcomeMoment {
    switch (page) {
      case 'entry': return offline ? 'offline' : signedOutNotice ? 'bye' : 'hello'
      case 'credentials': return passwordRetry > 0 ? 'rest' : accountError !== '' ? 'oops' : intent === 'register' ? 'new' : 'back'
      case 'recovery': return 'forgot'
      case 'profile': return 'name'
      case 'key': return error !== '' ? 'keyFailed' : tested ? 'keyWorks' : 'key'
      case 'account': return phase === 'initializing' ? 'opening' : waiting ? 'waiting' : phase === 'expired' ? 'late' : phase === 'failed' ? 'failed' : 'almost'
    }
  }
  /** Characters close their eyes while a secret is typed and follow the length of an address. */
  const secretField = (kind: 'account' | 'key') => ({
    onFocus: () => { setSecret(kind) },
    onBlur: () => { setSecret(null) },
  })
  /** Pressing the button in a field keeps the focus there, so that the characters see that the secret is shown. */
  const keepFocus = { onMouseDown: (event: MouseEvent) => { event.preventDefault() } }
  const provider = (id: 'google' | 'github' | 'apple', label: string, name: string) => (
    <button id={`account-${id}`} className="provider" aria-label={label} type="button" onClick={() => { void startProvider(id) }}><ProviderMark provider={id} /><span>{name}</span></button>
  )

  return <>
    {expiryNotice && <Toast text={m.welcomeSessionExpired} onDone={() => { setExpiryNotice(false) }} />}
    <div className="titlebar" aria-hidden="true" />
    <img className="brand" src="assets/welcome-brand.svg" alt={m.welcomeBrand} width="261" height="72" />
    <CharacterStage view={`${page} ${page === 'account' ? phase : page === 'credentials' ? `${intent} ${String(setupProvider !== null)}` : String(tested)}`}
      guests={cast.guests} hands eyes={eyes} speech={speech}
      {...typed === null ? {} : { lookAt: { x: Math.min(typed, 32) / 16 - 1, y: 1 } }}
      header={<div className="brand-logo" aria-hidden="true"><OrsusMark size={18} />{m.welcomeBrand}</div>}
      footer={preparing && accountState === null ? <span role="status">{m.welcomePreparing}</span> : m.welcomeBuildVersion.replace('{version}', api.buildVersion)}>
      <main className="welcome" aria-labelledby={heading} data-page={page}>
        {offline && <p className="network-status" role="status">{m.welcomeOffline}</p>}
        <div id="tagline" className="key-heading" hidden={page !== 'entry'}>
          <h1 id="welcome-heading">{m.welcomeHeading}</h1>
          <p id="welcome-description">{m.welcomeDescription}</p>
        </div>
        {page === 'entry' && signedOutNotice && <div className="signed-out-notice" role="status">
          <strong>{m.welcomeSignedOut}</strong>
          <p>{m.welcomeSignedOutDescription}</p>
        </div>}
        <form id="key-form" className="key-form" hidden={page !== 'key'} noValidate onSubmit={(event) => { void saveKey(event) }} aria-busy={busy}>
          <header className="key-heading"><h1 id="key-title">{m.welcomeKeyTitle}</h1><p id="key-description">{m.welcomeKeyDescription}</p></header>
          <div className="key-fields">
            <div className="key-field">
              <label htmlFor="provider-input">{m.welcomeProviderLabel}</label>
              <select id="provider-input" value={providerId} disabled={busy || providers.length === 0}
                onChange={(event) => { setProviderId(event.target.value); setTested(false); setError(''); setProviderError('') }}>
                {providers.length === 0 ? <option value="">{m.welcomeProviderPlaceholder}</option> : null}
                {providers.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
              </select>
              <p className="key-error" role="alert" hidden={providerError === ''}>{providerError}</p>
            </div>
            <div className="key-field">
              <label htmlFor="key-input">{m.welcomeKeyPlaceholder}</label>
              <div className="reveal-wrap">
                <input ref={input} id="key-input" className="revealable" type={keyVisible ? 'text' : 'password'} autoComplete="new-password" autoCapitalize="off" spellCheck={false} required
                  aria-describedby="key-description key-error" aria-invalid={error !== ''} placeholder={m.welcomeKeyPlaceholder} {...secretField('key')}
                  value={draft} disabled={busy} onChange={(event) => { setDraft(event.target.value); setTested(false); setError('') }} />
                <button type="button" className="reveal" aria-controls="key-input" {...keepFocus} onClick={() => { setKeyVisible(value => !value) }}>{keyVisible ? m.welcomeHide : m.welcomeShow}</button>
              </div>
              <p id="key-error" className="key-error" role="alert" hidden={error === ''}>{error}</p>
            </div>
            <div id="provider-models" className="key-field models" aria-live="polite" hidden={!tested}>
              {modelsStatus === 'ready'
                ? <>
                  <label htmlFor="default-model">{m.welcomeDefaultModel}</label>
                  <select id="default-model" value={modelId} disabled={busy} onChange={(event) => { setModelId(event.target.value) }}>
                    {models.map(model => <option key={model.id} value={model.id}>{model.name}</option>)}
                  </select>
                </>
                : <p className="models-note">{
                  modelsStatus === 'loading' ? m.welcomeModelsLoading
                    : modelsStatus === 'empty' ? m.welcomeModelsEmpty
                      : m.welcomeModelsWaiting
                }</p>}
            </div>
          </div>
        </form>
        {page === 'profile' && <WelcomeProfile api={api} t={key => recoveryCopy[key]} onFace={setFace} />}
        {page === 'recovery' && <div className="key-form">
          <PasswordRecovery headingId="recovery-title" initialEmail={email} actions={api} t={key => recoveryCopy[key]} onBack={() => { openAccount('login') }}
            onSecretFocus={(focused) => { setSecret(focused ? 'account' : null) }} />
        </div>}
        <form id="account-form" className="key-form" hidden={page !== 'credentials'} noValidate onSubmit={(event) => { void submitAccount(event) }}>
          <header className="key-heading"><h1 id="account-title">{intent === 'register' ? m.welcomeRegisterTitle : m.welcomeSignInTitle}</h1>
            <p>{intent === 'register' ? m.welcomeRegisterDescription : m.welcomeSignInDescription}</p>
          </header>
          {setupProvider === null && <div className="providers">
            {provider('google', m.welcomeGoogle, recoveryCopy.providerNameGoogle)}
            {provider('github', m.welcomeGitHub, recoveryCopy.providerNameGitHub)}
            {accountState?.providers?.apple?.configured === true && provider('apple', m.welcomeApple, 'Apple')}
            <button id="account-browser" className="provider" type="button" aria-label={recoveryCopy.continueInBrowser} onClick={() => { void begin(() => api.startSignIn(), intent === 'register') }}>
              <IconGlobeOutlineRegular size={20} /><span>{m.welcomeBrowser}</span>
            </button>
          </div>}
          {setupProvider !== null && <div className="key-fields">
            <div className="account-mode" role="group" aria-label={recoveryCopy.customOAuthOrToken}>
              <button type="button" aria-pressed={setupProvider === 'google'} onClick={() => { openCustomOAuthSetup('google') }}>{recoveryCopy.providerNameGoogle}</button>
              <button type="button" aria-pressed={setupProvider === 'github'} onClick={() => { openCustomOAuthSetup('github') }}>{recoveryCopy.providerNameGitHub}</button>
            </div>
            <div className="setup-lead">
              <strong>{recoveryCopy.oauthSetupTitle.replace('{provider}', providerName(setupProvider))}</strong>
              <p>{recoveryCopy.oauthSetupDescription.replace('{provider}', providerName(setupProvider))}</p>
            </div>
            {api.configureOAuthProvider !== undefined && <>
              <div className="key-field">
                <label htmlFor="welcome-oauth-client-id">{recoveryCopy.oauthClientIdLabel}</label>
                <input id="welcome-oauth-client-id" type="text" placeholder={recoveryCopy.oauthClientIdPlaceholder}
                  value={oauthClientId} onChange={(event) => { setOauthClientId(event.target.value); setAccountError('') }} />
              </div>
              <div className="key-field">
                <label htmlFor="welcome-oauth-client-secret">{recoveryCopy.oauthClientSecretLabel}</label>
                <input id="welcome-oauth-client-secret" type="password" placeholder={recoveryCopy.oauthClientSecretPlaceholder} {...secretField('account')}
                  value={oauthClientSecret} onChange={(event) => { setOauthClientSecret(event.target.value); setAccountError('') }} />
              </div>
              <button type="button" className="secondary" onClick={() => { void saveOAuthSetup() }}>
                {recoveryCopy.oauthSaveAndSignIn.replace('{provider}', providerName(setupProvider))}
              </button>
            </>}
            {api.signInWithVerifiedToken !== undefined && <>
              <div className="key-field">
                <label htmlFor="welcome-verified-token">{recoveryCopy.oauthTokenLabel}</label>
                <input id="welcome-verified-token" type="password" {...secretField('account')}
                  placeholder={setupProvider === 'google' ? recoveryCopy.oauthTokenPlaceholderGoogle : recoveryCopy.oauthTokenPlaceholderGitHub}
                  value={verifiedToken} onChange={(event) => { setVerifiedToken(event.target.value); setAccountError('') }} />
              </div>
              <button type="button" className="secondary" onClick={() => { void verifyProviderTokenSubmit() }}>
                {recoveryCopy.oauthVerifyTokenAction}
              </button>
            </>}
            <p className="key-error" role="alert" hidden={accountError === ''}>{accountError}</p>
          </div>}
          {setupProvider === null && <>
            <div className="account-divider">{m.welcomeEmailDivider}</div>
            <div className="key-fields">
              <div className="key-field">
                <label htmlFor="account-email">{m.welcomeEmail}</label>
                <input id="account-email" type="email" autoComplete="username" value={email} onFocus={() => { setTyped(email.length) }} onBlur={() => { setTyped(null) }}
                  onChange={(event) => { setEmail(event.target.value); setTyped(event.target.value.length); setAccountError('') }} />
              </div>
              <div className={intent === 'register' ? 'field-pair' : undefined}>
                <div className="key-field">
                  <div className="label-row">
                    <label htmlFor="account-password">{m.welcomePassword}</label>
                    {intent === 'login' && <button type="button" className="copy-link" onClick={() => {
                      setPassword('')
                      setAccountError('')
                      navigate('recovery')
                    }}>{recoveryCopy.forgotPassword}</button>}
                  </div>
                  <div className="reveal-wrap">
                    <input id="account-password" className="revealable" type={passwordVisible ? 'text' : 'password'} autoComplete={intent === 'register' ? 'new-password' : 'current-password'} value={password}
                      aria-describedby={intent === 'register' ? 'account-password-rule' : undefined} {...secretField('account')}
                      onChange={(event) => { setPassword(event.target.value); setAccountError('') }} />
                    <button type="button" className="reveal" aria-controls="account-password" {...keepFocus} onClick={() => { setPasswordVisible(value => !value) }}>{passwordVisible ? m.welcomeHide : m.welcomeShow}</button>
                  </div>
                </div>
                {intent === 'register' && <div className="key-field">
                  <label htmlFor="account-confirm">{m.welcomeConfirmPassword}</label>
                  <input id="account-confirm" type={passwordVisible ? 'text' : 'password'} autoComplete="new-password" value={confirm} {...secretField('account')} onChange={(event) => { setConfirm(event.target.value); setAccountError('') }} />
                </div>}
              </div>
              {intent === 'register' && <p id="account-password-rule" className="account-password-rule" data-valid={validPasswordLength}>
                {m.welcomePasswordLength}
              </p>}
              {passwordRetry > 0 && <p className="key-error" role="status">{m.welcomePasswordLimited.replace('{seconds}', String(passwordRetry))}</p>}
              <p className="key-error" role="alert" hidden={accountError === ''}>{accountError}</p>
            </div>
          </>}
        </form>
        <section id="auth-page" className="key-heading" hidden={page !== 'account'}>
          <div aria-live="polite">
            <h1 id="auth-status">{title}</h1>
            {phase === 'expired' && <p id="auth-description">{m.welcomeAuthExpiredDescription}</p>}
          </div>
          {waiting && <p id="auth-description">{m.welcomeAuthWaitingDescription}</p>}
          {waiting && attempt?.deviceCode !== undefined && <div className="device-code">
            <p>{recoveryCopy.deviceFlowPrompt}</p>
            <code>{attempt.deviceCode.userCode}</code>
            <button type="button" className="secondary" onClick={() => {
              const code = attempt.deviceCode?.userCode
              if (code === undefined) return
              void navigator.clipboard.writeText(code).then(() => { setCopiedDeviceCode(true) }, () => { setCopiedDeviceCode(false) })
            }}>{copiedDeviceCode ? recoveryCopy.deviceFlowCopiedCode : recoveryCopy.deviceFlowCopyCode}</button>
          </div>}
          {waiting && <p className="auth-wait-time"><StateDot state="ongoing" size={14} />{m.welcomeAuthWaitTime.replace('{seconds}', String(waitSeconds))}</p>}
          <div className="auth-browser-actions" hidden={!waiting}>
            {waiting && <button className="secondary" type="button" onClick={() => { void reopenBrowser() }}>
              <IconLinkOutlineRegular size={14} />{m.welcomeAuthReopen}
            </button>}
            <button id="auth-copy" className="secondary" type="button" hidden={!waiting} disabled={!waiting || (copyState === 'busy' || copyState === 'copied')} onClick={() => { void copyLink() }}>
              <IconCopyOutlineRegular size={14} />{copyState === 'copied' ? m.welcomeAuthCopied : copyState === 'failed' ? m.welcomeAuthCopyFailed : m.welcomeAuthCopyLink}
            </button>
          </div>
          {waiting && reopenFailed && <p className="key-error" role="alert">{m.welcomeAuthReopenFailed}</p>}
        </section>
        <div id="auth-actions" className="actions" hidden={page !== 'account'}>
          <p id="auth-loading" className="auth-dots" hidden={failed || waiting} role="img" aria-label={m.welcomeAuthExchanging}><i /><i /><i /></p>
          <button id="auth-retry" className="primary" type="button" hidden={!failed} onClick={() => { void api.analytics?.('auth_page_click', { button_name: 'sign_in' }); void returnToForm() }}>{m.welcomeAuthRetry}</button>
          <button id="auth-api-key" className="secondary" type="button" hidden={!failed} onClick={() => { void api.analytics?.('auth_page_click', { button_name: 'api-key' }); navigate('key') }}>{m.welcomeApiKey}</button>
          <button id="auth-cancel" className="back" type="button" hidden={failed}
            disabled={cancelling || phase === 'committing' || phase === 'succeeded' || (phase === 'initializing' && !attempt?.id)}
            onClick={() => { void cancel() }}>{m.welcomeAuthCancel}</button>
        </div>
        <div id="entry-actions" className="actions" hidden={page !== 'entry'}>
          <button id="sign-in" className="primary" type="button" onClick={() => { void api.analytics?.('auth_page_click', { button_name: 'sign_in' }); openAccount('login') }}>{m.welcomeSignIn}</button>
          <button id="register" className="secondary" type="button" onClick={() => { openAccount('register') }}>{m.welcomeRegister}</button>
          <p className="aside">{m.welcomeKeyLead}<button ref={keyButton} id="api-key" type="button" onClick={() => { void api.analytics?.('auth_page_click', { button_name: 'api-key' }); navigate('key') }}>{m.welcomeApiKey}</button></p>
        </div>
        <div id="account-actions" className="actions" hidden={page !== 'credentials'}>
          <button id="account-submit" className="primary" type="submit" form="account-form" hidden={setupProvider !== null} disabled={passwordRetry > 0}>{intent === 'register' ? m.welcomeRegister : m.welcomeSignIn}</button>
          {setupProvider === null
            ? <p className="aside">{intent === 'register' ? m.welcomeHaveAccountLead : m.welcomeNeedAccountLead}
              <button id="account-switch" type="button" onClick={() => { openAccount(intent === 'register' ? 'login' : 'register') }}>{intent === 'register' ? m.welcomeHaveAccountAction : m.welcomeNeedAccountAction}</button>
            </p> : null}
          {setupProvider === null && (api.configureOAuthProvider !== undefined || api.signInWithVerifiedToken !== undefined) && <p className="aside quiet">
            <button id="account-setup" type="button" onClick={() => { openCustomOAuthSetup('github') }}>{recoveryCopy.customOAuthOrToken}</button>
          </p>}
          <button id="account-back" className="corner-back" type="button" aria-label={m.welcomeKeyBack} onClick={() => {
            if (setupProvider !== null) { setSetupProvider(null); setAccountError('') } else navigate('entry')
          }}><IconChevronLeftOutlineRegular size={16} /></button>
        </div>
        <div id="key-actions" className="actions" hidden={page !== 'key'}>
          <button id="test-provider" className={tested ? 'secondary' : 'primary'} type="button" disabled={busy || providerId === '' || modelsStatus === 'loading' || draft.trim() === ''} onClick={() => { void testProvider() }}>{m.welcomeKeyTest}</button>
          <button id="save-key" className={tested ? 'primary' : 'secondary'} type="submit" form="key-form" hidden={draft.trim() === ''} disabled={busy || providerId === '' || modelsStatus === 'loading' || draft.trim() === ''}>{m.welcomeKeySave}</button>
          <button id="skip-key" className="back" type="button" disabled={busy} onClick={() => { void skip() }}>{m.welcomeKeyLater}</button>
          <button id="back-to-login" className="corner-back" type="button" aria-label={m.welcomeKeyBack} disabled={busy} onClick={() => {
            if (busyRef.current) return
            setDraft(''); setTested(false); setError(''); setKeyVisible(false); focusEntry.current = true; navigate('entry')
          }}><IconChevronLeftOutlineRegular size={16} /></button>
        </div>
      </main>
    </CharacterStage>
  </>
}
