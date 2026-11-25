/** Space-local invitation acceptance and member sign-in. */
import { useRef, useState, type ReactNode } from 'react'
import { Button, Illustration, Input, Modal } from '@moonweaveai/dsh-client-ui-primitives'
import type { SpaceActions } from './store.ts'
import type { SpaceTranslate } from './SpacePage.tsx'
import css from './SpaceManagementFlows.module.css'

/**
 * Verify a Space invitation, replace the one-time password, and retain the member's authenticated connection.
 * @param props - approved Space commands, visible operation error, and navigation.
 * @returns a focused sign-in surface for the selected Space.
 */
export function SpaceJoin({ t, store, error, onClose, onFinish }: {
  readonly t: SpaceTranslate
  readonly store: Pick<SpaceActions, 'login' | 'verifyInvitation'>
  readonly error: string | null
  readonly onClose: () => void
  readonly onFinish: () => void
}): ReactNode {
  const [step, setStep] = useState<'invited' | 'replace' | 'existing'>('invited')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [replacement, setReplacement] = useState('')
  const [repeat, setRepeat] = useState('')
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  const valid = email.trim() !== '' && password !== '' && (step !== 'replace'
    || replacement.length >= 8 && replacement !== password && replacement === repeat)
  const changeStep = (next: typeof step): void => {
    setStep(next)
    setPassword('')
    setReplacement('')
    setRepeat('')
    setFailed(false)
  }
  const submit = async (): Promise<void> => {
    if (!valid || pending.current) return
    pending.current = true
    setBusy(true)
    setFailed(false)
    try {
      const verified = step === 'invited'
        ? await store.verifyInvitation(email.trim(), password)
        : await store.login(step === 'existing' ? email : email.trim(), password, step === 'replace' ? replacement : undefined)
      if (!verified) setFailed(true)
      else if (step === 'invited') setStep('replace')
      else onFinish()
    } catch {
      setFailed(true)
    } finally {
      pending.current = false
      setBusy(false)
    }
  }
  const title = t(step === 'replace' ? 'space.joinChoose' : 'space.joinTitle')
  return <Modal open headless placement="palette" className={css.joinDialog ?? ''} title={title} backdropBlur={false}
    onClose={() => { if (!pending.current) onClose() }}>
    <div className={css.joinLayout}>
      <aside className={css.brand} aria-hidden="true">
        <strong>{t('space.joinProduct')}</strong><Illustration variant="people" size={220} />
        <p>{t('space.joinBrand')}</p>
      </aside>
      <section className={css.joinMain}>
        <form className={css.flowForm} onSubmit={(event) => { event.preventDefault(); void submit() }}>
          <div><h1>{title}</h1><p>{t(step === 'replace' ? 'space.joinChooseHelp' : step === 'existing'
            ? 'space.joinExistingHelp' : 'space.joinOnboardingHelp')}</p></div>
          {step === 'replace' ? <>
            <label className={css.field}><span>{t('space.joinNewPassword')}</span>
              <Input value={replacement} type="password" autoComplete="new-password" onChange={(event) => { setReplacement(event.target.value) }}
                disabled={busy} autoFocus required minLength={8} maxLength={128} />
            </label>
            <label className={css.field}><span>{t('space.joinRepeat')}</span>
              <Input value={repeat} type="password" autoComplete="new-password" onChange={(event) => { setRepeat(event.target.value) }}
                disabled={busy} required maxLength={128} aria-invalid={repeat !== '' && replacement !== repeat} />
            </label>
          </> : <>
            <label className={css.field}><span>{t(step === 'invited' ? 'space.inviteEmail' : 'space.joinLoginName')}</span>
              <Input data-modal-autofocus value={email} type={step === 'invited' ? 'email' : 'text'} autoComplete="username"
                onChange={(event) => { setEmail(event.target.value) }} disabled={busy} required maxLength={254} />
            </label>
            <label className={css.field}><span>{t(step === 'invited' ? 'space.inviteTemporary' : 'member.password')}</span>
              <Input value={password} type="password" autoComplete="current-password" onChange={(event) => { setPassword(event.target.value) }}
                disabled={busy} required maxLength={step === 'invited' ? 128 : undefined} />
            </label>
          </>}
          {failed && <p className={css.failure} role="alert">{error ?? t('space.joinFailed')}</p>}
          <Button type="submit" variant="accent" disabled={!valid || busy}>
            {t(step === 'replace' ? 'space.joinEnter' : 'member.login')}
          </Button>
          <p>{t('space.joinForgot')}</p>
          <div className={css.flowActions}>
            <Button size="sm" variant="ghost" disabled={busy} onClick={onClose}>{t('confirm.cancel')}</Button>
            {step === 'replace' && <Button size="sm" variant="ghost" disabled={busy} onClick={() => { changeStep('invited') }}>
              {t('create.wizard.back')}
            </Button>}
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => { changeStep(step === 'existing' ? 'invited' : 'existing') }}>
              {t(step === 'existing' ? 'space.joinUseInvitation' : 'space.joinUsePassword')}
            </Button>
          </div>
        </form>
      </section>
    </div>
  </Modal>
}
