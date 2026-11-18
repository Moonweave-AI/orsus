/** Desktop welcome presentation; account and credential operations stay in the preload. */
import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { Toast } from '@moonweaveai/dsh-client-ui-primitives/src/Toast.tsx'
import { StateDot } from '@moonweaveai/dsh-client-ui-primitives/src/StateDot.tsx'
import { ProviderMark } from '@moonweaveai/dsh-client-ui-primitives/src/ProviderMark.tsx'
import type { AccountView } from '@moonweaveai/dsh-cantilune-account/types'
import type { WelcomeApi, WelcomeModel, WelcomeProvider } from '../welcome-api.ts'

type Page = 'entry' | 'key' | 'account' | 'credentials'
type Intent = 'login' | 'register'

/**
 * Render the standalone welcome flow using shell-owned operations and localized copy.
 * Clearing the account attempt returns the sign-in status page to the initial choices.
 * @param props.api - isolated preload API; no account credentials reach the renderer.
 * @returns welcome pages with fixed bottom actions.
 */
export function Welcome({ api }: { api: WelcomeApi }) {
  const { messages: m } = api
  const [offline, setOffline] = useState(() => navigator.onLine === false)
  useEffect(() => {
    const sync = () => setOffline(navigator.onLine === false)
    window.addEventListener('online', sync)
    window.addEventListener('offline', sync)
    return () => {
      window.removeEventListener('online', sync)
      window.removeEventListener('offline', sync)
    }
  }, [])
  const [expiryNotice, setExpiryNotice] = useState(false)
  const [page, setPage] = useState<Page>('entry')
  const pageRef = useRef<Page>('entry')
  const visiblePage = useRef<Page>('entry')
  const [attempt, setAttempt] = useState<AccountView['attempt']>(null)
  const attemptRef = useRef<AccountView['attempt']>(null)
  const [starting, setStarting] = useState(false)
  const [cancelling, setCancelling] = useState(false)
  const [copyFeedback, setCopyFeedback] = useState<{ status: 'idle' | 'busy' | 'copied' | 'failed' }>({ status: 'idle' })
  const copyState = copyFeedback.status
  const [providers, setProviders] = useState<readonly WelcomeProvider[]>([])
  const [providerId, setProviderId] = useState('')
  const [providerError, setProviderError] = useState('')
  const [models, setModels] = useState<readonly WelcomeModel[]>([])
  const [modelsStatus, setModelsStatus] = useState<'idle' | 'loading' | 'ready' | 'empty'>('idle')
  const [intent, setIntent] = useState<Intent>('login')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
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

  function navigate(next: Page) {
    pageRef.current = next
    setPage(next)
  }
  function showAccount(state: AccountView) {
    // The email form stays up while the user is filling it; a leftover failed attempt must not replace it.
    if (pageRef.current === 'key' || pageRef.current === 'credentials' || (state.attempt === null && pageRef.current === 'entry')) return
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
        if (mounted.current && notice === 'session-expired') setExpiryNotice(true)
      }).catch((_closedChannel: unknown) => {
        // A closed Welcome IPC channel must not interrupt the sign-in page.
      })
    }
    takeNotice()
    const stop = api.onAccountState((state) => {
      revision.current++
      takeNotice()
      showAccount(state)
    })
    return () => { mounted.current = false; stop() }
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
      const result = await api.saveApiKey(providerId, value)
      if (!mounted.current) return
      if (result.ok) setDraft('')
      else setError(m.welcomeKeyFailed)
    } catch {
      if (mounted.current) setError(m.welcomeKeyFailed)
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
    navigate('credentials')
  }
  async function submitAccount(event: FormEvent) {
    event.preventDefault()
    const address = email.trim()
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address) || address.length > 320) { setAccountError(m.welcomeEmailInvalid); return }
    if (password.length < 8 || password.length > 128) { setAccountError(m.welcomePasswordShort); return }
    if (intent === 'register' && password !== confirm) { setAccountError(m.welcomePasswordMismatch); return }
    await begin(() => intent === 'register' ? api.register(address, password) : api.signInWithPassword(address, password))
  }
  async function begin(request: () => Promise<AccountView>) {
    navigate('account')
    setStarting(true)
    setAttempt(null)
    attemptRef.current = null
    const current = ++revision.current
    try {
      const state = await request()
      if (mounted.current && revision.current === current) showAccount(state)
    } catch {
      if (mounted.current && revision.current === current) setStarting(false)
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

  const phase = starting ? 'initializing' : attempt?.phase ?? 'failed'
  const waiting = phase === 'waiting-browser'
  const failed = phase === 'expired' || phase === 'failed'
  const title = phase === 'initializing' ? m.welcomeAuthStarting
    : waiting ? m.welcomeAuthWaiting : phase === 'expired' ? m.welcomeAuthExpired
      : phase === 'failed' ? m.welcomeAuthFailed : m.welcomeAuthExchanging
  const heading = page === 'entry' ? 'welcome-heading' : page === 'key' ? 'key-title' : page === 'credentials' ? 'account-title' : 'auth-status'

  return <>
    {expiryNotice && <Toast text={m.welcomeSessionExpired} onDone={() => { setExpiryNotice(false) }} />}
    <div className="titlebar" aria-hidden="true" />
    <main className={page === 'credentials' ? 'welcome credentials' : 'welcome'} aria-labelledby={heading}>
      {offline && <p className="network-status" role="status">{m.welcomeOffline}</p>}
      <img className="brand" src="assets/welcome-brand.svg" alt={m.welcomeBrand} width="261" height="72" />
      <div id="tagline" className="tagline" hidden={page !== 'entry'}>
        <h1 id="welcome-heading"><span>{m.welcomeTaglineBefore}</span><em>{m.welcomeTaglineBrand}</em><span>{m.welcomeTaglineAfter}</span></h1>
        <p id="welcome-description">{m.welcomeDescription}</p>
      </div>
      <form id="key-form" className="key-form" hidden={page !== 'key'} noValidate onSubmit={(event) => { void saveKey(event) }} aria-busy={busy}>
        <header className="key-heading"><h1 id="key-title">{m.welcomeKeyTitle}</h1><p id="key-description">{m.welcomeKeyDescription}</p></header>
        <div className="key-fields">
          <div className="key-field">
            <label htmlFor="provider-input">{m.welcomeProviderLabel}</label>
            <select id="provider-input" value={providerId} disabled={busy || providers.length === 0}
              onChange={(event) => { setProviderId(event.target.value); setError(''); setProviderError('') }}>
              {providers.length === 0 ? <option value="">{m.welcomeProviderPlaceholder}</option> : null}
              {providers.map(provider => <option key={provider.id} value={provider.id}>{provider.name}</option>)}
            </select>
            <p className="key-error" role="alert" hidden={providerError === ''}>{providerError}</p>
          </div>
          <div className="key-field">
            <label htmlFor="key-input">{m.welcomeKeyPlaceholder}</label>
            <input ref={input} id="key-input" type="password" autoComplete="new-password" autoCapitalize="off" spellCheck={false} required
              aria-describedby="key-description key-error" aria-invalid={error !== ''} placeholder={m.welcomeKeyPlaceholder}
              value={draft} disabled={busy} onChange={(event) => { setDraft(event.target.value); setError('') }} />
            <p id="key-error" className="key-error" role="alert" hidden={error === ''}>{error}</p>
          </div>
          <div id="provider-models" className="models" aria-live="polite">
            <p className="models-label">{m.welcomeModelsLabel}</p>
            {modelsStatus === 'ready'
              ? <ul>{models.map(model => <li key={model.id}>{model.name}</li>)}</ul>
              : <p className="models-note">{
                modelsStatus === 'loading' ? m.welcomeModelsLoading
                  : modelsStatus === 'empty' ? m.welcomeModelsEmpty
                    : m.welcomeModelsWaiting
              }</p>}
          </div>
        </div>
      </form>
      <form id="account-form" className="key-form" hidden={page !== 'credentials'} noValidate onSubmit={(event) => { void submitAccount(event) }}>
        <header className="key-heading"><h1 id="account-title">{intent === 'register' ? m.welcomeRegister : m.welcomeSignIn}</h1></header>
        <div className="key-fields">
          <div className="key-field">
            <label htmlFor="account-email">{m.welcomeEmail}</label>
            <input id="account-email" type="email" autoComplete="username" value={email} onChange={(event) => { setEmail(event.target.value); setAccountError('') }} />
          </div>
          <div className="key-field">
            <label htmlFor="account-password">{m.welcomePassword}</label>
            <input id="account-password" type="password" autoComplete={intent === 'register' ? 'new-password' : 'current-password'} value={password}
              onChange={(event) => { setPassword(event.target.value); setAccountError('') }} />
          </div>
          {intent === 'register' && <div className="key-field">
            <label htmlFor="account-confirm">{m.welcomeConfirmPassword}</label>
            <input id="account-confirm" type="password" autoComplete="new-password" value={confirm} onChange={(event) => { setConfirm(event.target.value); setAccountError('') }} />
          </div>}
          <p className="key-error" role="alert" hidden={accountError === ''}>{accountError}</p>
        </div>
      </form>
      <section id="auth-page" className={`key-heading ${waiting ? 'auth-waiting' : phase === 'expired' ? 'auth-expired' : ''}`}
        hidden={page !== 'account'} aria-live="polite">
        <h1 id="auth-status">{title}</h1>
        <p id="auth-description" hidden={!waiting && phase !== 'expired'}>{waiting ? m.welcomeAuthWaitingDescription : m.welcomeAuthExpiredDescription}</p>
        <button id="auth-copy" className="copy-link" type="button" hidden={!waiting} disabled={!waiting || (copyState === 'busy' || copyState === 'copied')} onClick={() => { void copyLink() }}>
          {copyState === 'copied' ? m.welcomeAuthCopied : copyState === 'failed' ? m.welcomeAuthCopyFailed : m.welcomeAuthCopyLink}
        </button>
      </section>
      <div id="auth-actions" className="actions" hidden={page !== 'account'}>
        <button id="auth-loading" className="primary" type="button" hidden={failed} disabled aria-label={m.welcomeAuthExchanging}>
          <StateDot state="ongoing" size={16} className="welcome-loading" />
        </button>
        <button id="auth-retry" className="primary" type="button" hidden={!failed} onClick={() => { void api.analytics?.('auth_page_click', { button_name: 'sign_in' }); void returnToForm() }}>{m.welcomeAuthRetry}</button>
        <button id="auth-api-key" className="secondary" type="button" hidden={!failed} onClick={() => { void api.analytics?.('auth_page_click', { button_name: 'api-key' }); navigate('key') }}>{m.welcomeApiKey}</button>
        <button id="auth-cancel" className="secondary" type="button" hidden={failed}
          disabled={cancelling || phase === 'committing' || phase === 'succeeded' || (phase === 'initializing' && !attempt?.id)}
          onClick={() => { void cancel() }}>{m.welcomeAuthCancel}</button>
      </div>
      <div id="entry-actions" className="actions" hidden={page !== 'entry'}>
        <button id="sign-in" className="primary" type="button" onClick={() => { void api.analytics?.('auth_page_click', { button_name: 'sign_in' }); openAccount('login') }}>{m.welcomeSignIn}</button>
        <button id="register" className="secondary" type="button" onClick={() => { openAccount('register') }}>{m.welcomeRegister}</button>
        <button ref={keyButton} id="api-key" className="secondary" type="button" onClick={() => { void api.analytics?.('auth_page_click', { button_name: 'api-key' }); navigate('key') }}>{m.welcomeApiKey}</button>
      </div>
      <div id="account-actions" className="actions" hidden={page !== 'credentials'}>
        <button id="account-submit" className="primary" type="submit" form="account-form">{intent === 'register' ? m.welcomeRegister : m.welcomeSignIn}</button>
        <div className="providers">
          <button id="account-google" className="secondary provider" type="button" onClick={() => { void begin(() => api.startOAuth('google', intent)) }}><ProviderMark provider="google" /><span>{m.welcomeGoogle}</span></button>
          <button id="account-github" className="secondary provider" type="button" onClick={() => { void begin(() => api.startOAuth('github', intent)) }}><ProviderMark provider="github" /><span>{m.welcomeGitHub}</span></button>
          <button id="account-apple" className="secondary provider" type="button" onClick={() => { void begin(() => api.startOAuth('apple', intent)) }}><ProviderMark provider="apple" /><span>{m.welcomeApple}</span></button>
        </div>
        <p className="account-switch">
          <span>{intent === 'register' ? m.welcomeHaveAccountLead : m.welcomeNeedAccountLead}</span>
          <button id="account-switch" type="button" onClick={() => { openAccount(intent === 'register' ? 'login' : 'register') }}>{intent === 'register' ? m.welcomeHaveAccountAction : m.welcomeNeedAccountAction}</button>
        </p>
        <button id="account-back" className="back" type="button" onClick={() => { navigate('entry') }}>{m.welcomeKeyBack}</button>
      </div>
      <div id="key-actions" className="actions" hidden={page !== 'key'}>
        <button id="save-key" className="primary" type="submit" form="key-form" disabled={busy || providerId === '' || modelsStatus === 'loading' || draft.trim() === ''}>{m.welcomeKeySave}</button>
        <button id="skip-key" className="secondary" type="button" disabled={busy} onClick={() => { void skip() }}>{m.welcomeKeyLater}</button>
        <button id="back-to-login" className="back" type="button" disabled={busy} onClick={() => {
          if (busyRef.current) return
          setDraft(''); setError(''); focusEntry.current = true; navigate('entry')
        }}>{m.welcomeKeyBack}</button>
      </div>
    </main>
  </>
}
