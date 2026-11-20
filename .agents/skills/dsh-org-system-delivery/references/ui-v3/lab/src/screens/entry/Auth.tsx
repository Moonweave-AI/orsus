/** A2/A3: sign in and create account on one surface, with browser hand-off, return page and profile step. */
import { useEffect, useRef, useState } from 'react'
import { Avatar, Button, Checkbox, Field, IconCheck, IconClose, IconAlert, IconLogoApple, IconLogoGithub, IconLogoGoogle, IconCopy, Tabs, TextInput, toast } from '../../ds/index.ts'
import { IconExternal } from '../../app/_pending/icons.tsx'
import { useT } from '../../i18n/index.ts'
import { navigate } from '../../app/router.ts'
import type { ScreenProps } from '../../app/registry.ts'
import { actions, useStore } from '../../store/index.ts'
import { entry, errorCode, useEntry, type BrowserResult, type OAuthProvider } from '../../store/domains/entry.ts'
import { ErrorNotice, Head, PasswordInput, SplitLayout, StrengthMeter } from './parts.tsx'
import './i18n.ts'
import css from './entry.module.css'

const PROVIDERS: { id: OAuthProvider; icon: typeof IconLogoGoogle }[] = [{ id: 'google', icon: IconLogoGoogle }, { id: 'github', icon: IconLogoGithub }, { id: 'apple', icon: IconLogoApple }]
const EMAIL = /^\S+@\S+\.\S+$/

function afterAuth(): void {
  navigate(entry.state.onboarding.completed ? '/home' : '/entry/onboarding')
}

export function AuthScreen({ query }: ScreenProps) {
  const t = useT()
  const mode: 'login' | 'register' = query.get('mode') === 'register' ? 'register' : 'login'
  const [email, setEmail] = useState(query.get('email') ?? '')
  const [password, setPassword] = useState(query.get('pw') ?? '')
  const [terms, setTerms] = useState(false)
  const [touched, setTouched] = useState(false)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<unknown>(null)
  const token = useRef(0)
  const lockedUntil = useEntry((s) => s.lockedUntil)
  const [, tick] = useState(0)
  useEffect(() => { if (!lockedUntil) return; const i = setInterval(() => { tick((n) => n + 1) }, 1000); return () => { clearInterval(i) } }, [lockedUntil])
  const secs = lockedUntil ? Math.max(0, Math.ceil((lockedUntil - Date.now()) / 1000)) : 0
  const emailError = touched && !EMAIL.test(email) ? t('entry.auth.emailError') : undefined
  const pwError = touched && mode === 'login' && password === '' ? t('entry.auth.passwordError') : undefined
  const termsError = touched && mode === 'register' && !terms ? t('entry.auth.termsError') : undefined
  const setMode = (m: string): void => { setErr(null); navigate(`/entry/sign-in${m === 'register' ? '?mode=register' : ''}`, { replace: true }) }
  const submit = async (): Promise<void> => {
    setTouched(true)
    if (!EMAIL.test(email) || busy || (mode === 'login' && password === '') || (mode === 'register' && !terms)) return
    const mine = ++token.current
    setBusy(true); setErr(null)
    try {
      if (mode === 'login') await actions.accountFlow.signIn({ email, password })
      else await actions.accountFlow.register({ email, password })
      if (mine !== token.current) return
      if (mode === 'register') navigate('/entry/profile'); else afterAuth()
    } catch (e) { if (mine === token.current) setErr(e) } finally { if (mine === token.current) setBusy(false) }
  }
  const cancel = (): void => { token.current++; setBusy(false); setErr(null) }
  const provider = (p: OAuthProvider): void => { void actions.accountFlow.startSignIn(p, mode).then(() => { navigate(`/entry/handoff?provider=${p}`) }) }
  const locked = secs > 0
  return (
    <SplitLayout>
      <Head title={mode === 'login' ? t('entry.auth.signInTitle') : t('entry.auth.registerTitle')} sub={mode === 'login' ? t('entry.auth.signInSub') : t('entry.auth.registerSub')} />
      <Tabs appearance="pill" value={mode} onChange={setMode} label={t('entry.title.signIn')} items={[{ value: 'login', label: t('entry.auth.tabSignIn') }, { value: 'register', label: t('entry.auth.tabRegister') }]} />
      <div className={css.sso}>
        {PROVIDERS.map(({ id, icon: Icon }) => <Button key={id} size="lg" icon={<Icon size={16} />} aria-label={t('entry.auth.withProvider', { p: t(`entry.provider.${id}`) })} onClick={() => { provider(id) }}>{t(`entry.provider.${id}`)}</Button>)}
      </div>
      <div className={css.divider}>{t('entry.or')}</div>
      <form className={css.form} onSubmit={(e) => { e.preventDefault(); void submit() }} noValidate>
        <Field label={t('entry.email')} required error={emailError}><TextInput type="email" autoComplete="email" autoFocus value={email} onChange={(e) => { setEmail(e.target.value) }} onBlur={() => { setTouched(true) }} /></Field>
        <Field label={t('entry.password')} required error={pwError}>
          <PasswordInput value={password} autoComplete={mode === 'login' ? 'current-password' : 'new-password'} onChange={setPassword} />
        </Field>
        {mode === 'login' && <div className={css.row}><span /><button type="button" className={css.link} onClick={() => { navigate('/entry/forgot') }}>{t('entry.auth.forgot')}</button></div>}
        {mode === 'register' && <><StrengthMeter password={password} /><Field label={t('entry.auth.terms')} error={termsError} hideLabel><Checkbox checked={terms} onChange={setTerms} label={t('entry.auth.terms')} /></Field></>}
        <ErrorNotice err={err} ns="entry.auth.err" vars={{ s: secs || 30 }} onRetry={errorCode(err) === 'offline' ? () => { void submit() } : undefined} />
        <Button variant="primary" size="lg" type="submit" loading={busy} disabled={locked}>{busy ? t('entry.auth.working') : mode === 'login' ? t('entry.auth.submitSignIn') : t('entry.auth.submitRegister')}</Button>
        {busy ? <Button variant="ghost" onClick={cancel}>{t('entry.auth.cancel')}</Button> : <Button variant="ghost" onClick={() => { navigate('/entry/welcome') }}>{t('entry.back')}</Button>}
      </form>
    </SplitLayout>
  )
}

const FAKE_LINK = 'https://app.cantilune.ai/auth/device?code=KQ7P-2MZX'

export function HandoffScreen({ query }: ScreenProps) {
  const t = useT()
  const handoff = useEntry((s) => s.handoff)
  const p = (query.get('provider') ?? handoff?.provider ?? 'google') as OAuthProvider | 'sso'
  const [secs, setSecs] = useState(0)
  const [copied, setCopied] = useState(false)
  const [cancelled, setCancelled] = useState(false)
  const name = t(`entry.provider.${p}`)
  useEffect(() => {
    if (!handoff) return
    const i = setInterval(() => { setSecs(Math.round((Date.now() - handoff.startedAt) / 1000)) }, 1000)
    const auto = setTimeout(() => { if (!entry.state.handoff?.result) actions.accountFlow.browserResult('success') }, 7000)
    return () => { clearInterval(i); clearTimeout(auto) }
  }, [handoff?.startedAt])
  useEffect(() => {
    if (handoff?.result) navigate(`/entry/return?state=${handoff.result}&provider=${p}`, { replace: true })
  }, [handoff?.result])
  const copy = (): void => { void navigator.clipboard?.writeText(FAKE_LINK).catch(() => undefined); setCopied(true); toast({ title: t('entry.handoff.copied'), tone: 'success' }) }
  const cancel = (): void => { void actions.accountFlow.cancelSignIn(); setCancelled(true) }
  const set = (r: BrowserResult): void => { if (!entry.state.handoff) void actions.accountFlow.startSignIn(p, 'login'); actions.accountFlow.browserResult(r) }
  if (cancelled) {
    return <SplitLayout><div className={css.hand}><Head title={t('entry.handoff.cancelled')} sub={t('entry.handoff.cancelledBody')} /></div><Button variant="primary" size="lg" onClick={() => { navigate('/entry/sign-in') }}>{t('entry.auth.retry')}</Button></SplitLayout>
  }
  return (
    <SplitLayout>
      <div className={css.hand}>
        <span className={css.waitDot} role="status" aria-label={t('entry.handoff.waiting')} />
        <Head title={t('entry.handoff.title')} sub={t('entry.handoff.body', { p: name })} />
        <div className={css.meterLabel}>{t('entry.handoff.waiting')} {t('entry.handoff.elapsed', { s: secs })}</div>
      </div>
      <div className={css.actions}>
        <Button icon={<IconExternal size={14} />} onClick={() => { void 0 }}>{t('entry.handoff.open')}</Button>
        <Button icon={copied ? <IconCheck size={14} /> : <IconCopy size={14} />} onClick={copy}>{copied ? t('entry.handoff.copied') : t('entry.handoff.copy')}</Button>
      </div>
      <p className={css.legal}>{t('entry.handoff.copyHelp')}</p>
      <Button variant="ghost" onClick={cancel}>{t('entry.handoff.cancel')}</Button>
      <div className={css.demo} data-prototype>
        <span>{t('entry.handoff.demo')}</span>
        <div className={css.demoRow}>{(['success', 'expired', 'denied', 'timeout'] as const).map((r) => <Button key={r} size="sm" onClick={() => { set(r) }}>{t(`entry.handoff.${r}`)}</Button>)}</div>
      </div>
    </SplitLayout>
  )
}

/** The web page the browser lands on after the provider step. Full window, no app chrome. */
export function ReturnScreen({ query }: ScreenProps) {
  const t = useT()
  const state = (query.get('state') ?? 'success') as BrowserResult
  const [s, setS] = useState(5)
  useEffect(() => {
    if (state !== 'success') return
    const i = setInterval(() => { setS((n) => n - 1) }, 1000)
    return () => { clearInterval(i) }
  }, [state])
  const view = {
    success: { tone: 'success', icon: <IconCheck size={24} />, title: t('entry.return.successTitle'), body: t('entry.return.successBody', { s: Math.max(0, s) }) },
    expired: { tone: 'warn', icon: <IconAlert size={24} />, title: t('entry.return.expiredTitle'), body: t('entry.return.expiredBody') },
    denied: { tone: 'danger', icon: <IconClose size={24} />, title: t('entry.return.deniedTitle'), body: t('entry.return.deniedBody') },
    timeout: { tone: 'warn', icon: <IconAlert size={24} />, title: t('entry.return.timeoutTitle'), body: t('entry.return.timeoutBody') },
  }[state]
  return (
    <div className={css.browser}>
      <div className={css.browserCard}>
        <span className={css.logoRow}><span className={css.logo}>C</span><span className={css.wordmark}>{t('shell.brand')}</span></span>
        <span className={css.result} data-tone={view.tone}>{view.icon}</span>
        <h1>{view.title}</h1><p>{view.body}</p>
        {state === 'success'
          ? <Button variant="primary" onClick={() => { const mode = entry.state.handoff?.mode; void actions.accountFlow.finishSignIn().then(() => { if (mode === 'register') navigate('/entry/profile'); else afterAuth() }) }}>{t('entry.return.again')}</Button>
          : <div className={css.actions}><Button variant="primary" onClick={() => { navigate('/entry/sign-in') }}>{t('entry.return.again')}</Button>{state !== 'expired' && <Button onClick={() => { navigate('/entry/welcome') }}>{t('entry.return.otherMethod')}</Button>}</div>}
      </div>
    </div>
  )
}

const HUES = [255, 200, 160, 40, 10, 320]
export function ProfileScreen() {
  const t = useT()
  const acc = useStore((s) => s.account)
  const [name, setName] = useState(acc?.name ?? '')
  const [hue, setHue] = useState(acc?.hue ?? 255)
  const [touched, setTouched] = useState(false)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<unknown>(null)
  const save = async (): Promise<void> => {
    setTouched(true)
    if (name.trim() === '') return
    setBusy(true)
    try { await actions.account.updateLocalProfile({ name: name.trim(), hue, handle: '@' + name.trim().toLowerCase().replace(/\s+/g, '') }); afterAuth() } catch (e) { setErr(e) } finally { setBusy(false) }
  }
  return (
    <SplitLayout>
      <Head title={t('entry.profile.title')} sub={t('entry.profile.sub')} />
      <form className={css.form} onSubmit={(e) => { e.preventDefault(); void save() }} noValidate>
        <div className={css.profileHead}><Avatar kind="human" name={name || '?'} size={56} /><Field label={t('entry.profile.name')} required error={touched && name.trim() === '' ? t('entry.profile.nameError') : undefined} className={css.draft ?? ''}><TextInput autoFocus value={name} onChange={(e) => { setName(e.target.value) }} /></Field></div>
        <div role="radiogroup" aria-label={t('entry.profile.color')} className={css.swatches}>
          {HUES.map((h) => <button key={h} type="button" role="radio" aria-checked={hue === h} aria-label={String(h)} className={css.swatch} style={{ '--h': h } as React.CSSProperties} onClick={() => { setHue(h) }} />)}
        </div>
        <ErrorNotice err={err} ns="entry.auth.err" />
        <Button variant="primary" size="lg" type="submit" loading={busy}>{t('entry.profile.save')}</Button>
        <Button variant="ghost" onClick={afterAuth}>{t('entry.profile.skip')}</Button>
      </form>
    </SplitLayout>
  )
}
