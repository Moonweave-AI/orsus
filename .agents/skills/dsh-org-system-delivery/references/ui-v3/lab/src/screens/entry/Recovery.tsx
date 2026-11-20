/** A4 forgot password (be-gap), A5 session expiry with re-auth sheet, A7 Space member sign-in. */
import { useEffect, useState } from 'react'
import { Avatar, Button, Card, Field, IconCheck, IconCheckCircle, IconLock, Notice, Sheet, Tabs, TextArea, TextInput, toast } from '../../ds/index.ts'
import { useT } from '../../i18n/index.ts'
import { navigate } from '../../app/router.ts'
import { Page } from '../../app/Page.tsx'
import type { ScreenProps } from '../../app/registry.ts'
import { actions, useStore } from '../../store/index.ts'
import { entry, errorCode, useEntry } from '../../store/domains/entry.ts'
import { ErrorNotice, Head, PasswordInput, SplitLayout, StrengthMeter } from './parts.tsx'
import './i18n.ts'
import css from './entry.module.css'

const EMAIL = /^\S+@\S+\.\S+$/

export function ForgotScreen({ query }: ScreenProps) {
  const t = useT()
  const step = query.get('step') ?? 'email'
  const sent = useEntry((s) => s.resetSent)
  const [email, setEmail] = useState(sent?.email ?? '')
  const [pw, setPw] = useState('')
  const [pw2, setPw2] = useState('')
  const [touched, setTouched] = useState(false)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<unknown>(null)
  const [cool, setCool] = useState(0)
  useEffect(() => { if (cool <= 0) return; const i = setTimeout(() => { setCool(cool - 1) }, 1000); return () => { clearTimeout(i) } }, [cool])
  const go = (s: string): void => { navigate(`/entry/forgot?step=${s}`) }
  const send = async (): Promise<void> => {
    setTouched(true)
    if (!EMAIL.test(email)) return
    setBusy(true); setErr(null)
    try { await actions.accountFlow.requestPasswordReset(email); setCool(30); go('sent') } catch (e) { setErr(e) } finally { setBusy(false) }
  }
  const reset = async (): Promise<void> => {
    setTouched(true)
    if (pw !== pw2) return
    setBusy(true); setErr(null)
    try { await actions.accountFlow.resetPassword({ token: query.get('token') ?? 'ok', password: pw }); go('done') } catch (e) { setErr(e) } finally { setBusy(false) }
  }
  if (step === 'sent') {
    return (
      <SplitLayout>
        <Head title={t('entry.forgot.sentTitle')} sub={t('entry.forgot.sentBody', { email: sent?.email ?? email })} />
        <Button variant="primary" size="lg" onClick={() => { go('reset') }}>{t('entry.forgot.openLink')}</Button>
        <div className={css.row}>
          <button type="button" className={css.link} onClick={() => { go('email') }}>{t('entry.forgot.wrongEmail')}</button>
          <Button variant="ghost" size="sm" disabled={cool > 0} onClick={() => { setCool(30); toast({ title: t('entry.forgot.sentTitle'), tone: 'success' }) }}>{cool > 0 ? t('entry.forgot.resendIn', { s: cool }) : t('entry.forgot.resend')}</Button>
        </div>
      </SplitLayout>
    )
  }
  if (step === 'reset' || step === 'expired') {
    if (step === 'expired' || query.get('token') === 'expired') return <SplitLayout><Head title={t('entry.forgot.expiredTitle')} sub={t('entry.forgot.expiredBody')} /><Button variant="primary" size="lg" onClick={() => { go('email') }}>{t('entry.forgot.send')}</Button></SplitLayout>
    return (
      <SplitLayout>
        <Head title={t('entry.forgot.newTitle')} sub={t('entry.forgot.newSub')} />
        <form className={css.form} onSubmit={(e) => { e.preventDefault(); void reset() }} noValidate>
          <Field label={t('entry.forgot.newPassword')} required><PasswordInput value={pw} autoComplete="new-password" autoFocus onChange={setPw} /></Field>
          <StrengthMeter password={pw} />
          <Field label={t('entry.forgot.confirm')} required error={touched && pw !== pw2 ? t('entry.forgot.mismatch') : undefined}><PasswordInput value={pw2} autoComplete="new-password" onChange={setPw2} /></Field>
          <ErrorNotice err={err} ns="entry.forgot.err" />
          <Button variant="primary" size="lg" type="submit" loading={busy}>{t('entry.forgot.save')}</Button>
        </form>
      </SplitLayout>
    )
  }
  if (step === 'done') {
    return <SplitLayout><Head title={t('entry.forgot.doneTitle')} sub={t('entry.forgot.doneBody')}><IconCheckCircle size={28} /></Head><Button variant="primary" size="lg" onClick={() => { navigate('/entry/sign-in') }}>{t('entry.forgot.backToSignIn')}</Button></SplitLayout>
  }
  return (
    <SplitLayout>
      <Head title={t('entry.forgot.title')} sub={t('entry.forgot.sub')} />
      <form className={css.form} onSubmit={(e) => { e.preventDefault(); void send() }} noValidate>
        <Field label={t('entry.email')} required error={touched && !EMAIL.test(email) ? t('entry.auth.emailError') : undefined}><TextInput type="email" autoComplete="email" autoFocus value={email} onChange={(e) => { setEmail(e.target.value) }} /></Field>
        <ErrorNotice err={err} ns="entry.forgot.err" onRetry={errorCode(err) === 'offline' ? () => { void send() } : undefined} />
        <Button variant="primary" size="lg" type="submit" loading={busy}>{busy ? t('entry.forgot.sending') : t('entry.forgot.send')}</Button>
        <Button variant="ghost" onClick={() => { navigate('/entry/sign-in') }}>{t('entry.back')}</Button>
      </form>
    </SplitLayout>
  )
}

/** A5: the app stays on screen (read-only, work kept) while a sheet re-authenticates. */
export function ReauthScreen({ query }: ScreenProps) {
  const t = useT()
  const acc = useStore((s) => s.account)
  const session = useEntry((s) => s.session)
  const draft = useEntry((s) => s.draft)
  const open = query.get('sheet') === '1' && session === 'expired'
  const [pw, setPw] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<unknown>(null)
  useEffect(() => { if (query.get('fresh') === '1' && entry.state.session !== 'expired') actions.accountFlow.expireSession() }, [])
  const expired = session === 'expired'
  const submit = async (): Promise<void> => {
    setBusy(true); setErr(null)
    try { await actions.accountFlow.reauth(pw); setPw(''); navigate('/entry/reauth'); toast({ title: t('entry.reauth.done'), tone: 'success' }) } catch (e) { setErr(e) } finally { setBusy(false) }
  }
  return (
    <Page title={t('entry.reauth.title')} subtitle={t('entry.reauth.sub')} width="content"
      actions={expired ? <Button variant="accent" icon={<IconLock size={14} />} onClick={() => { navigate('/entry/reauth?sheet=1') }}>{t('entry.reauth.signIn')}</Button> : <Button onClick={() => { actions.accountFlow.expireSession(); navigate('/entry/reauth') }}>{t('entry.reauth.expireDemo')}</Button>}>
      {expired && <Notice tone="warn" title={t('entry.reauth.banner')} action={<Button size="sm" onClick={() => { navigate('/entry/reauth?sheet=1') }}>{t('entry.reauth.signIn')}</Button>}>{t('entry.reauth.bannerBody')}</Notice>}
      {!expired && <Notice tone="success" title={t('entry.reauth.sessionOk')}><span /></Notice>}
      <Card>
        <Field label={t('entry.reauth.draftLabel')} help={expired ? `${t('entry.reauth.draftKept')} · ${t('entry.reauth.readOnly')}` : t('entry.reauth.draftKept')}>
          <TextArea rows={4} value={draft} disabled={expired} onChange={(e) => { actions.entry.setDraft(e.target.value) }} />
        </Field>
      </Card>
      <Sheet open={open} onClose={() => { navigate('/entry/reauth') }} title={t('entry.reauth.sheetTitle')} subtitle={t('entry.reauth.sheetBody')} width={420}
        footer={<><Button variant="ghost" onClick={() => { navigate('/entry/reauth') }}>{t('entry.reauth.later')}</Button><Button variant="primary" loading={busy} onClick={() => { void submit() }}>{t('entry.reauth.submit')}</Button></>}>
        <form className={css.sheetForm} onSubmit={(e) => { e.preventDefault(); void submit() }} noValidate>
          <div className={css.profileHead}><Avatar kind="human" name={acc?.name ?? '?'} size={40} /><div><b>{acc?.name}</b><div className={css.stepBadge}>{acc?.email}</div></div></div>
          <Field label={t('entry.password')} required><PasswordInput value={pw} autoFocus onChange={setPw} /></Field>
          <ErrorNotice err={err} ns="entry.auth.err" />
          <Notice tone="info"><IconCheck size={12} /> {t('entry.reauth.keeps', { n: 1 })}</Notice>
        </form>
      </Sheet>
    </Page>
  )
}

/** A7: Space member sign-in on a remote Host, or the no-gate local owner auto-bind. */
export function SpaceLoginScreen({ query }: ScreenProps) {
  const t = useT()
  const local = query.get('host') === 'local'
  const [tab, setTab] = useState<'password' | 'saml'>('password')
  const [name, setName] = useState('')
  const [pw, setPw] = useState('')
  const [touched, setTouched] = useState(false)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<unknown>(null)
  const [stage, setStage] = useState(0)
  useEffect(() => {
    if (!local) return
    setStage(0)
    const a = setTimeout(() => { setStage(1) }, 500)
    const b = setTimeout(() => { setStage(2) }, 1100)
    const c = setTimeout(() => { setStage(3) }, 1700)
    return () => { clearTimeout(a); clearTimeout(b); clearTimeout(c) }
  }, [local])
  const submit = async (): Promise<void> => {
    setTouched(true)
    if (name.trim() === '' || pw === '') return
    setBusy(true); setErr(null)
    try { await actions.spaceAuth.login({ name, password: pw }); navigate('/home') } catch (e) { setErr(e) } finally { setBusy(false) }
  }
  const sso = async (): Promise<void> => { await actions.spaceAuth.loginSaml(); navigate('/entry/handoff?provider=sso') }
  const toggle = (
    <Tabs appearance="pill" value={local ? 'local' : 'remote'} onChange={(v) => { navigate(`/entry/space-login${v === 'local' ? '?host=local' : ''}`, { replace: true }) }} label={t('entry.title.spaceLogin')} items={[{ value: 'remote', label: t('entry.space.remote') }, { value: 'local', label: t('entry.space.local') }]} />
  )
  if (local) {
    const steps = ['detect', 'bind', 'open'] as const
    return (
      <SplitLayout>
        <Head title={t('entry.space.localTitle')} sub={t('entry.space.localBody')} />
        {toggle}
        <ul className={css.timeline}>{steps.map((s, i) => <li key={s} data-done={stage > i || undefined}><span className={css.tick}><IconCheck size={12} /></span>{t(`entry.space.step.${s}`)}</li>)}</ul>
        <Button variant="primary" size="lg" loading={stage < 3} disabled={stage < 3} onClick={() => { void actions.spaceAuth.localOwner().then(() => { navigate('/home') }) }}>{stage < 3 ? t('entry.space.localWorking') : t('entry.space.localOpen')}</Button>
      </SplitLayout>
    )
  }
  return (
    <SplitLayout>
      <Head title={t('entry.space.title', { space: 'Moonloom Labs' })} sub={t('entry.space.sub', { host: 'atlas.moonloom.dev' })} />
      {toggle}
      <div className={css.hostCard}><Avatar kind="human" name="Moonloom Labs" size={32} /><div><b>Moonloom Labs</b><span>{t('entry.space.hostLabel')}: atlas.moonloom.dev</span></div></div>
      <Tabs appearance="underline" value={tab} onChange={setTab} label={t('entry.space.remote')} items={[{ value: 'password', label: t('entry.space.tabPassword') }, { value: 'saml', label: t('entry.space.tabSaml') }]} />
      {tab === 'password' ? (
        <form className={css.form} onSubmit={(e) => { e.preventDefault(); void submit() }} noValidate>
          <Field label={t('entry.space.name')} required error={touched && name.trim() === '' ? t('entry.profile.nameError') : undefined}><TextInput autoFocus autoComplete="username" value={name} onChange={(e) => { setName(e.target.value) }} /></Field>
          <Field label={t('entry.space.password')} required error={touched && pw === '' ? t('entry.auth.passwordError') : undefined}><PasswordInput value={pw} onChange={setPw} /></Field>
          <ErrorNotice err={err} ns="entry.space.err" />
          <Notice tone="info" title={t('entry.space.firstTitle')}>{t('entry.space.firstBody')}</Notice>
          <Button variant="primary" size="lg" type="submit" loading={busy}>{t('entry.space.submit')}</Button>
        </form>
      ) : (
        <div className={css.form}><Notice tone="info">{t('entry.space.samlBody')}</Notice><Button variant="primary" size="lg" onClick={() => { void sso() }}>{t('entry.space.samlSubmit')}</Button></div>
      )}
      <Button variant="ghost" onClick={() => { navigate('/entry/space-login?host=local') }}>{t('entry.space.switchLocal')}</Button>
    </SplitLayout>
  )
}
