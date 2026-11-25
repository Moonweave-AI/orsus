/** Space-local invitation acceptance and member sign-in. */
import { useId, useRef, useState, type ReactNode } from 'react'
import { Button, CantiluneMark, Illustration, Input, Modal, SegmentedTabs } from '@moonweaveai/dsh-client-ui-primitives'
import type { PropsRuntime } from '@moonweaveai/dsh-client-ui-slots'
import type { SpaceActions } from './store.ts'
import type { SpaceTranslate } from './SpacePage.tsx'
import css from './SpaceManagementFlows.module.css'

/**
 * Sign in to the selected Space, using a current password or replacing a verified temporary password first.
 * @param props - approved Space commands, visible operation error, and navigation.
 * @returns a focused sign-in surface for the selected Space.
 */
export function SpaceJoin({ t, store, spaceId, spaceTitle, startSso, useResource, error, onClose, onFinish }:
Pick<PropsRuntime<'main'>, 'useResource'> & {
  readonly t: SpaceTranslate
  readonly store: Pick<SpaceActions, 'login' | 'verifyInvitation'>
  readonly spaceId: string | null
  readonly spaceTitle: string
  readonly startSso: ((spaceId: string) => Promise<void>) | undefined
  readonly error: string | null
  readonly onClose: () => void
  readonly onFinish: () => void
}): ReactNode {
  const [step, setStep] = useState<'invited' | 'replace' | 'existing'>('existing')
  const [method, setMethod] = useState<'password' | 'sso'>('password')
  const [name, setName] = useState('')
  const [password, setPassword] = useState('')
  const [replacement, setReplacement] = useState('')
  const [repeat, setRepeat] = useState('')
  const [failed, setFailed] = useState<'password' | 'sso' | null>(null)
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  const methodId = useId()
  const sso = useResource<'space-sso'>(spaceId === null || startSso === undefined ? ''
    : `dsh-resource://space-sso/status?spaceId=${encodeURIComponent(spaceId)}`)
  const showMethods = step === 'existing' && (sso.status !== 'none' || method === 'sso')
  const ssoActive = showMethods && method === 'sso'
  const ssoReady = sso.status === 'live' && sso.value === true
  const statusKey = ssoReady ? 'space.loginSsoAvailable' : sso.status === 'loading' ? 'space.loginSsoChecking'
    : sso.status === 'failed' ? 'space.loginSsoStatusFailed' : 'space.loginSsoUnavailable'
  const valid = name.trim() !== '' && password !== '' && (step !== 'replace'
    || replacement.length >= 8 && replacement !== password && replacement === repeat)
  const changeStep = (next: typeof step): void => {
    setStep(next)
    setMethod('password')
    setName('')
    setPassword('')
    setReplacement('')
    setRepeat('')
    setFailed(null)
  }
  const submit = async (): Promise<void> => {
    if (!valid || pending.current) return
    pending.current = true
    setBusy(true)
    setFailed(null)
    try {
      const verified = step === 'invited'
        ? await store.verifyInvitation(name.trim(), password)
        : await store.login(step === 'existing' ? name : name.trim(), password, step === 'replace' ? replacement : undefined)
      if (!verified) setFailed('password')
      else if (step === 'invited') setStep('replace')
      else onFinish()
    } catch {
      setFailed('password')
    } finally {
      pending.current = false
      setBusy(false)
    }
  }
  const continueWithSso = async (): Promise<void> => {
    if (!ssoReady || pending.current || spaceId === null || startSso === undefined) return
    pending.current = true
    setBusy(true)
    setFailed(null)
    try {
      await startSso(spaceId)
    } catch {
      setFailed('sso')
    } finally {
      pending.current = false
      setBusy(false)
    }
  }
  const title = step === 'replace' ? t('space.joinChoose') : t('space.loginTitle', { space: spaceTitle })
  const passwordHelp = step === 'replace' ? 'space.joinChooseHelp'
    : step === 'existing' ? 'space.joinExistingHelp' : 'space.joinOnboardingHelp'
  return <Modal open headless placement="palette" className={css.joinDialog ?? ''} title={title} backdropBlur={false}
    onClose={() => { if (!pending.current) onClose() }}>
    <div className={step === 'existing' ? `${css.joinLayout} ${css.memberLoginLayout}` : css.joinLayout}>
      {step === 'existing' ? <aside className={css.memberLoginBrand} aria-hidden="true">
        <div className={css.brandLogo}><span><CantiluneMark size={22} /></span>{t('space.joinProduct')}</div>
        <div className={css.brandArt}>
          <Illustration variant="tasks" size={168} />
          <Illustration variant="agents" size={148} />
        </div>
        <div className={css.brandPitch}>
          <p>{t('space.loginBrandTitle')}</p>
          <p>{t('space.loginBrandDescription')}</p>
        </div>
      </aside> : <aside className={css.brand} aria-hidden="true">
        <strong>{t('space.joinProduct')}</strong><Illustration variant="people" size={220} />
        <p>{t('space.joinBrand')}</p>
      </aside>}
      <section className={css.joinMain}>
        <form className={css.flowForm} aria-busy={busy} onSubmit={(event) => {
          event.preventDefault()
          void (ssoActive ? continueWithSso() : submit())
        }}>
          <h1>{title}</h1>
          {showMethods && <SegmentedTabs<'password' | 'sso'> appearance="line" className={css.methodTabs}
            label={t('space.loginMethod')} value={method}
            items={[
              { value: 'password', label: t('space.loginPasswordTab'), id: `${methodId}-password`, panelId: `${methodId}-password-panel` },
              { value: 'sso', label: t('space.loginSsoTab'), id: `${methodId}-sso`, panelId: `${methodId}-sso-panel` },
            ]}
            onChange={(next) => {
              if (pending.current || next === method) return
              setPassword('')
              setFailed(null)
              setMethod(next)
            }} />}
          <div className={css.methodPanel} hidden={ssoActive} role={showMethods ? 'tabpanel' : undefined}
            id={showMethods ? `${methodId}-password-panel` : undefined} aria-labelledby={showMethods ? `${methodId}-password` : undefined}>
            {!ssoActive && <>
              <p>{t(passwordHelp)}</p>
              {step === 'replace' ? <>
                <label className={css.field}><span>{t('space.joinNewPassword')}</span>
                  <Input value={replacement} type="password" autoComplete="new-password"
                    onChange={(event) => { setReplacement(event.target.value) }}
                    disabled={busy} autoFocus required minLength={8} maxLength={128} />
                </label>
                <label className={css.field}><span>{t('space.joinRepeat')}</span>
                  <Input value={repeat} type="password" autoComplete="new-password" onChange={(event) => { setRepeat(event.target.value) }}
                    disabled={busy} required maxLength={128} aria-invalid={repeat !== '' && replacement !== repeat} />
                </label>
              </> : <>
                <label className={css.field}><span>{t(step === 'invited' ? 'space.inviteEmail' : 'space.joinLoginName')}</span>
                  <Input data-modal-autofocus name="username" value={name} type={step === 'invited' ? 'email' : 'text'} autoComplete="username"
                    onChange={(event) => { setName(event.target.value) }} disabled={busy} required maxLength={254} />
                </label>
                <label className={css.field}><span>{t(step === 'invited' ? 'space.inviteTemporary' : 'member.password')}</span>
                  <Input name="password" value={password} type="password" autoComplete="current-password"
                    onChange={(event) => { setPassword(event.target.value) }}
                    disabled={busy} required maxLength={step === 'invited' ? 128 : undefined} />
                </label>
              </>}
              {failed === 'password' && <p className={css.failure} role="alert">{error ?? t('space.joinFailed')}</p>}
              <Button type="submit" variant={step === 'existing' ? 'primary' : 'accent'} size="lg" disabled={!valid || busy}>
                {t(busy ? 'space.loginBusy' : step === 'replace' ? 'space.joinEnter' : 'member.login')}
              </Button>
              <p>{t('space.joinForgot')}</p>
            </>}
          </div>
          {showMethods && <div className={css.methodPanel} hidden={!ssoActive} role="tabpanel"
            id={`${methodId}-sso-panel`} aria-labelledby={`${methodId}-sso`}>
            {ssoActive && <>
              <div className={css.ssoStatus} role="status">
                <p>{t(statusKey)}</p>
                {ssoReady && <p>{t('space.loginSsoHelp')}</p>}
              </div>
              {failed === 'sso' && <p className={css.failure} role="alert">{t('space.loginSsoFailed')}</p>}
              <Button type="submit" variant="primary" size="lg" disabled={!ssoReady || busy}>
                {t(busy ? 'space.loginBusy' : 'space.loginSso')}
              </Button>
            </>}
          </div>}
          <div className={css.flowActions}>
            <Button size="sm" variant="ghost" disabled={busy} onClick={onClose}>{t('confirm.cancel')}</Button>
            {step === 'replace' && <Button size="sm" variant="ghost" disabled={busy} onClick={() => { changeStep('invited') }}>
              {t('create.wizard.back')}
            </Button>}
            {!ssoActive && <Button size="sm" variant="ghost" disabled={busy}
              onClick={() => { changeStep(step === 'existing' ? 'invited' : 'existing') }}>
              {t(step === 'existing' ? 'space.joinUseInvitation' : 'space.joinUsePassword')}
            </Button>}
          </div>
        </form>
      </section>
    </div>
  </Modal>
}
