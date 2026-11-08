/** Owner-entered phone verification keeps provider challenges and SMS acceptance as separate steps. */
import { useEffect, useRef, useState } from 'react'
import { Button, Input } from '@moonweaveai/dsh-client-ui-primitives'
import type { PropsLocale } from '@moonweaveai/dsh-client-ui-slots'
import type { FeedAccountResult, BeRealNativeAuthorization, BeRealNativeAuthorizationState,
  BeRealNativeCompletion, BeRealNativeConnection } from '@moonweaveai/dsh-feed-collector/types'
import type { FeedKey } from './locales.ts'
import { BeRealPreludeChallenge } from './BeRealPreludeChallenge.tsx'
import css from './FeedPage.module.css'

interface Props extends PropsLocale<'feed'> {
  connection: BeRealNativeConnection | null
  begin: (phone: string, reconnect: boolean) => Promise<FeedAccountResult<BeRealNativeAuthorization>>
  completeWidget: (state: BeRealNativeAuthorizationState, validation: string)
  => Promise<FeedAccountResult<BeRealNativeAuthorization>>
  finish: (state: BeRealNativeAuthorizationState, code: string) => Promise<FeedAccountResult<BeRealNativeCompletion>>
  cancel: (state: BeRealNativeAuthorizationState) => Promise<FeedAccountResult<boolean>>
  disconnect: () => Promise<FeedAccountResult<boolean>>
  onUncertain?: () => void
  onConnected: (connection: BeRealNativeConnection | null) => void
}

function assertNever(value: never): never { throw new Error(`Unsupported BeReal completion: ${String(value)}`) }

/** Collect phone and SMS input only after explicit gestures; cancelled replacement never clears an older grant.
 * @param props - Safe provider views and owner-only native issuer operations.
 * @returns Phone, official verification and SMS controls with visible provider/storage failures.
 */
export function BeRealNativeLogin({ connection, begin, completeWidget, finish, cancel, disconnect, onConnected, onUncertain, t }: Props) {
  const [phone, setPhone] = useState('')
  const [code, setCode] = useState('')
  const [reconnect, setReconnect] = useState(false)
  const [attempt, setAttempt] = useState<BeRealNativeAuthorization>()
  const [challengeVersion, setChallengeVersion] = useState(0)
  const [error, setError] = useState<FeedKey>()
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  const generation = useRef(0)
  const active = useRef<BeRealNativeAuthorization>()
  const view = (value: BeRealNativeAuthorization | undefined) => {
    active.current = value
    setAttempt(value)
    if (value?.status === 'challenge') setChallengeVersion(version => version + 1)
  }
  const discard = (value: BeRealNativeAuthorization) => {
    void cancel(value.state).catch((error: unknown) => { void error; console.warn('Could not cancel BeReal sign-in attempt') })
  }
  useEffect(() => () => {
    generation.current++
    if (active.current) discard(active.current)
  }, [cancel])
  function perform<T>(operation: () => Promise<FeedAccountResult<T>>, accept: (value: T) => void, abandoned?: (value: T) => void) {
    if (pending.current) return
    pending.current = true
    const current = ++generation.current
    setBusy(true)
    setError(undefined)
    void Promise.resolve().then(operation).then((result) => {
      if (current !== generation.current) { if (result.ok) abandoned?.(result.value); return }
      if (result.ok) accept(result.value)
      else {
        setError(result.code === 'invalid-input' ? 'accountInvalid' : result.code === 'expired' ? 'accountExpired'
          : result.code === 'denied' ? 'accountDenied' : result.code === 'storage' ? 'accountStorage' : 'accountUnavailable')
        if (result.code === 'storage' || result.code === 'unavailable') onUncertain?.()
      }
    }, () => { if (current === generation.current) { setError('accountUnavailable'); onUncertain?.() } })
      .finally(() => { pending.current = false; if (current === generation.current) setBusy(false) })
  }
  const clear = () => { view(undefined); setCode(''); setError(undefined) }
  return <div>
    {connection && <div className={css.actions}>
      <p>{t('connected')} {connection.account}</p>
      <Button disabled={busy} onClick={() => {
        const toggle = () => { clear(); setReconnect(value => !value) }
        if (attempt) perform(() => cancel(attempt.state), (closed) => { toggle(); if (!closed) { setError('accountUnavailable'); onUncertain?.() } })
        else toggle()
      }}>{t(reconnect ? 'cancelReconnect' : 'reconnect')}</Button>
      <Button disabled={busy} onClick={() => { perform(disconnect, (removed) => {
        if (removed) { clear(); setReconnect(false); onConnected(null) }
        else { setError('accountStorage'); onUncertain?.() }
      }) }}>{t('disconnect')}</Button>
    </div>}
    {(!connection || reconnect) && <>
      {!attempt && <form className={css.form} onSubmit={(event) => {
        event.preventDefault()
        const entered = phone.trim()
        perform(() => begin(entered, reconnect), (value) => { setPhone(''); view(value) }, discard)
      }}>
        <p>{t('beRealPhoneHelp')}</p>
        <label className={css.field}>{t('maimaiPhone')}
          <Input type="tel" autoComplete="tel" value={phone} onChange={(event) => { setPhone(event.currentTarget.value) }} />
        </label>
        <Button type="submit" disabled={busy || !/^\+[1-9]\d{7,14}$/.test(phone.trim())}>{t('beRealPrepare')}</Button>
      </form>}
      {attempt?.status === 'challenge' && attempt.challenge?.kind === 'prelude' && <BeRealPreludeChallenge
        key={`${attempt.state}:${challengeVersion}`} state={attempt.state} sdkKey={attempt.challenge.sdkKey} disabled={busy} t={t}
        onVerified={(result) => { perform(() => completeWidget(attempt.state, result), view, discard) }}
        onFailure={() => { setError('beRealWidgetUnavailable') }} />}
      {attempt?.status === 'otp-sent' && <form className={css.form} onSubmit={(event) => {
        event.preventDefault()
        const entered = code.trim()
        setCode('')
        perform(() => finish(attempt.state, entered), (result) => {
          clear()
          switch (result.kind) {
            case 'connected': setReconnect(false); onConnected(result.connection); break
            case 'registration-required': setError('beRealRegistrationRequired'); break
            case 'verification-required': setError('beRealVerificationRequired'); break
            default: assertNever(result)
          }
        })
      }}>
        <p>{t('maimaiCodeSent')}</p>
        <label className={css.field}>{t('maimaiSmsCode')}
          <Input autoComplete="one-time-code" inputMode="numeric" value={code} onChange={(event) => { setCode(event.currentTarget.value) }} />
        </label>
        <Button type="submit" disabled={busy || !/^\d{6}$/.test(code.trim())}>{t('maimaiVerifyCode')}</Button>
      </form>}
      {attempt?.status === 'challenge' && !attempt.challenge && <p role="alert">{t('beRealWidgetUnavailable')}</p>}
      {attempt && <Button disabled={busy} onClick={() => {
        perform(() => cancel(attempt.state), (closed) => { clear(); if (!closed) { setError('accountUnavailable'); onUncertain?.() } })
      }}>{t('closeAuthorization')}</Button>}
    </>}
    {error && <p role="alert">{t(error)}</p>}
  </div>
}
