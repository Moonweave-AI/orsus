/** Owner-entered phone verification keeps provider challenges and SMS acceptance as separate steps. */
import { useEffect, useRef, useState } from 'react'
import { Button, Input } from '@moonweaveai/dsh-client-ui-primitives'
import type { PropsLocale } from '@moonweaveai/dsh-client-ui-slots'
import type { FeedAccountResult, YangshipinNativeAuthorization, YangshipinNativeAuthorizationState, YangshipinNativeChallengeAnswer,
  YangshipinNativeCompletion, YangshipinNativeConnection } from '@moonweaveai/dsh-feed-collector/types'
import type { FeedKey } from './locales.ts'
import { YangshipinTencentChallenge } from './YangshipinTencentChallenge.tsx'
import css from './FeedPage.module.css'

interface Props extends PropsLocale<'feed'> {
  connection: YangshipinNativeConnection | null
  begin: (countryCode: string, phone: string, reconnect: boolean) => Promise<FeedAccountResult<YangshipinNativeAuthorization>>
  answer: (state: YangshipinNativeAuthorizationState, answer: YangshipinNativeChallengeAnswer)
  => Promise<FeedAccountResult<YangshipinNativeAuthorization>>
  finish: (state: YangshipinNativeAuthorizationState, code: string) => Promise<FeedAccountResult<YangshipinNativeCompletion>>
  cancel: (state: YangshipinNativeAuthorizationState) => Promise<FeedAccountResult<boolean>>
  disconnect: () => Promise<FeedAccountResult<boolean>>
  onConnected: (connection: YangshipinNativeConnection | null) => void
  onUncertain?: () => void
}

/** Collect phone and SMS input only after explicit gestures; cancelled replacement never clears an older grant.
 * @param props - Safe provider views and owner-only native issuer operations.
 * @returns Phone, official verification and SMS controls with visible provider/storage failures.
 */
export function YangshipinNativeLogin({ connection, begin, answer, finish, cancel, disconnect, onConnected, onUncertain, t }: Props) {
  const [phone, setPhone] = useState('')
  const [code, setCode] = useState('')
  const [reconnect, setReconnect] = useState(false)
  const [attempt, setAttempt] = useState<YangshipinNativeAuthorization>()
  const [challengeVersion, setChallengeVersion] = useState(0)
  const [error, setError] = useState<FeedKey>()
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  const generation = useRef(0)
  const active = useRef<YangshipinNativeAuthorization>()
  const view = (value: YangshipinNativeAuthorization | undefined) => {
    active.current = value
    setAttempt(value)
    if (value?.status === 'challenge') setChallengeVersion(version => version + 1)
  }
  const discard = (value: YangshipinNativeAuthorization) => {
    void cancel(value.state).catch((error: unknown) => { void error; console.warn('Could not cancel Yangshipin sign-in attempt') })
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
        if (result.code === 'storage' || result.code === 'unavailable') onUncertain?.()
        setError(result.code === 'invalid-input' ? 'accountInvalid' : result.code === 'expired' ? 'accountExpired'
          : result.code === 'denied' ? 'accountDenied' : result.code === 'storage' ? 'accountStorage' : 'accountUnavailable')
      }
    }, () => {
      if (current === generation.current) { onUncertain?.(); setError('accountUnavailable') }
    })
      .finally(() => { pending.current = false; if (current === generation.current) setBusy(false) })
  }
  const clear = () => { view(undefined); setCode(''); setError(undefined) }
  return <div>
    {connection && <div className={css.actions}>
      <p>{t('connected')} {connection.account}</p>
      <Button disabled={busy} onClick={() => {
        const toggle = () => { clear(); setReconnect(value => !value) }
        if (attempt) perform(() => cancel(attempt.state), (closed) => { if (closed) toggle(); else setError('accountUnavailable') })
        else toggle()
      }}>{t(reconnect ? 'cancelReconnect' : 'reconnect')}</Button>
      <Button disabled={busy} onClick={() => { perform(disconnect, (removed) => {
        if (removed) { clear(); setReconnect(false); onConnected(null) }
        else { onUncertain?.(); setError('accountStorage') }
      }) }}>{t('disconnect')}</Button>
    </div>}
    {(!connection || reconnect) && <>
      {!attempt && <form className={css.form} onSubmit={(event) => {
        event.preventDefault()
        const entered = phone.trim()
        perform(() => begin('86', entered, reconnect), (value) => { setPhone(''); view(value) }, discard)
      }}>
        <p>{t('yangshipinPhoneHelp')}</p>
        <label className={css.field}>{t('maimaiCountryCode')}
          <Input autoComplete="tel-country-code" inputMode="numeric" value="86" readOnly />
        </label>
        <label className={css.field}>{t('maimaiPhone')}
          <Input type="tel" autoComplete="tel-national" value={phone} onChange={(event) => { setPhone(event.currentTarget.value) }} />
        </label>
        <Button type="submit" disabled={busy || !/^\d{11}$/.test(phone.trim())}>{t('maimaiSendCode')}</Button>
      </form>}
      {attempt?.status === 'challenge' && attempt.challenge?.kind === 'tencent' && <YangshipinTencentChallenge
        key={`${attempt.state}:${challengeVersion}`} state={attempt.state} t={t}
        onVerified={(result) => { perform(() => answer(attempt.state, result), view, discard) }}
        onFailure={() => { setError('yangshipinWidgetUnavailable') }} />}
      {attempt?.status === 'otp-sent' && <form className={css.form} onSubmit={(event) => {
        event.preventDefault()
        const entered = code.trim()
        setCode('')
        perform(() => finish(attempt.state, entered), (result) => {
          clear()
          if (result.kind === 'connected') { setReconnect(false); onConnected(result.connection) }
          else setError(result.kind === 'registration-required' ? 'yangshipinRegistrationRequired' : 'yangshipinVerificationRequired')
        })
      }}>
        <p>{t('maimaiCodeSent')}</p>
        <label className={css.field}>{t('maimaiSmsCode')}
          <Input autoComplete="one-time-code" inputMode="numeric" value={code} onChange={(event) => { setCode(event.currentTarget.value) }} />
        </label>
        <Button type="submit" disabled={busy || !/^\d{4,8}$/.test(code.trim())}>{t('maimaiVerifyCode')}</Button>
      </form>}
      {attempt?.status === 'challenge' && !attempt.challenge && <p role="alert">{t('yangshipinWidgetUnavailable')}</p>}
      {attempt && <Button disabled={busy} onClick={() => {
        perform(() => cancel(attempt.state), (closed) => { if (closed) clear(); else setError('accountUnavailable') })
      }}>{t('closeAuthorization')}</Button>}
    </>}
    {error && <p role="alert">{t(error)}</p>}
  </div>
}
