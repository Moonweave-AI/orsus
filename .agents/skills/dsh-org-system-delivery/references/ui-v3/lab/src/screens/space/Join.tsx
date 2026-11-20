/** B4 invitee first sign-in: email + temporary password, then choose a new password, then enter the Space. Full-window screen. */
import { useState } from 'react'
import { Avatar, Button, Field, IconCheck, Illustration, IconLock, Notice, ProgressBar, TextInput } from '../../ds/index.ts'
import { actions, useStore } from '../../store/index.ts'
import { useLoc, useT } from '../../i18n/index.ts'
import { navigate } from '../../app/router.ts'
import { ROUTES_SPACE, errorText, lastInvite } from './model.ts'
import './i18n.ts'
import css from './space.module.css'

function strength(pw: string): number {
  let n = 0
  if (pw.length >= 8) n++
  if (/[A-Z]/.test(pw) && /[a-z]/.test(pw)) n++
  if (/\d/.test(pw)) n++
  if (/[^A-Za-z0-9]/.test(pw) || pw.length >= 14) n++
  return n
}

export function Join() {
  const t = useT()
  const loc = useLoc()
  const [step, setStep] = useState<'login' | 'password' | 'welcome'>('login')
  const [email, setEmail] = useState('')
  const [pw, setPw] = useState('')
  const [next, setNext] = useState('')
  const [again, setAgain] = useState('')
  const [memberId, setMemberId] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const space = useStore((s) => s.c.spaces.find((x) => x.id === s.c.members.find((m) => m.id === memberId)?.spaceId))
  const level = strength(next)
  const mismatch = again.length > 0 && again !== next

  const login = async (): Promise<void> => {
    setBusy(true); setErr('')
    try {
      const r = await actions.spaceExt.login({ email, password: pw })
      setMemberId(r.memberId)
      if (r.mustChange) setStep('password'); else setStep('welcome')
    } catch (e) { setErr(errorText(e)) } finally { setBusy(false) }
  }
  const choose = async (): Promise<void> => {
    if (next.length < 8) { setErr(t('space.invite.pwShort')); return }
    if (next !== again) { setErr(t('space.join.mismatch')); return }
    setBusy(true); setErr('')
    try { await actions.spaceExt.setPassword(memberId, next); setStep('welcome') } catch (e) { setErr(errorText(e)) } finally { setBusy(false) }
  }
  return (
    <div className={css.join}>
      <aside className={css.joinBrand} aria-hidden="true"><span className={css.joinWord}>Cantilune</span><Illustration variant="people" size={220} className={css.joinArt} /><p>{t('space.join.brand')}</p></aside>
      <main className={css.joinMain}>
        <div className={css.joinCard}>
          {step === 'login' && (
            <form onSubmit={(e) => { e.preventDefault(); void login() }} className={css.sheetForm}>
              <h1 className={css.wizTitle}>{t('space.join.title')}</h1>
              <p className={css.wizLead}>{t('space.join.lead')}</p>
              {err && <Notice tone="danger" title={t('space.join.failed')}>{err}</Notice>}
              <Field label={t('space.invite.email')}><TextInput type="email" autoFocus value={email} onChange={(e) => { setEmail(e.target.value) }} /></Field>
              <Field label={t('space.join.tempPassword')}><TextInput value={pw} autoComplete="off" className={css.mono} onChange={(e) => { setPw(e.target.value) }} icon={<IconLock size={14} />} /></Field>
              <Button type="submit" variant="accent" size="lg" loading={busy} disabled={!email.trim() || !pw}>{t('space.join.signIn')}</Button>
              {lastInvite.email && <Button variant="ghost" onClick={() => { setEmail(lastInvite.email); setPw(lastInvite.password); setErr('') }}>{t('space.join.useLast')}</Button>}
              <p className={css.muted}>{t('space.join.help')}</p>
            </form>
          )}
          {step === 'password' && (
            <form onSubmit={(e) => { e.preventDefault(); void choose() }} className={css.sheetForm}>
              <h1 className={css.wizTitle}>{t('space.join.chooseTitle')}</h1>
              <p className={css.wizLead}>{t('space.join.chooseLead')}</p>
              {err && <Notice tone="danger">{err}</Notice>}
              <Field label={t('space.join.newPassword')} help={t('space.invite.passwordHelp')}><TextInput type="password" autoFocus autoComplete="new-password" value={next} onChange={(e) => { setNext(e.target.value) }} /></Field>
              {next.length > 0 && <div className={css.meter} aria-label={t('space.join.strength')}><ProgressBar value={level * 25} tone={level >= 3 ? 'success' : level === 2 ? 'warn' : 'danger'} /><span className={css.muted}>{t(`space.join.strength${level}`)}</span></div>}
              <Field label={t('space.join.confirmPassword')} error={mismatch ? t('space.join.mismatch') : undefined}><TextInput type="password" autoComplete="new-password" value={again} onChange={(e) => { setAgain(e.target.value) }} /></Field>
              <Button type="submit" variant="accent" size="lg" loading={busy} disabled={next.length < 8 || next !== again}>{t('space.join.save')}</Button>
            </form>
          )}
          {step === 'welcome' && (
            <div className={css.sheetForm}>
              <span className={css.doneCheck} aria-hidden="true"><IconCheck size={20} /></span>
              <h1 className={css.wizTitle}>{t('space.join.welcomeTitle', { name: space ? loc(space.name) : '' })}</h1>
              <p className={css.wizLead}>{t('space.join.welcomeLead')}</p>
              <div className={css.inline}><Avatar kind="human" name={email || '?'} size={32} /><span className={css.muted}>{email}</span></div>
              <Button variant="accent" size="lg" onClick={() => { navigate(ROUTES_SPACE.home) }}>{t('space.join.enter')}</Button>
            </div>
          )}
        </div>
      </main>
    </div>
  )
}
