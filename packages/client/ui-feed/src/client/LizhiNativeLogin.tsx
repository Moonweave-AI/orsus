/** Explicit native password sign-in keeps credentials local to one request and publishes only a verified account. */
import { useEffect, useRef, useState } from 'react'
import { Button, Input } from '@moonweaveai/dsh-client-ui-primitives'
import type { PropsLocale } from '@moonweaveai/dsh-client-ui-slots'
import type { FeedAccountFailureCode, FeedAccountResult, LizhiNativeConnection } from '@moonweaveai/dsh-feed-collector/types'
import type { FeedKey } from './locales.ts'
import css from './FeedPage.module.css'

interface Props extends PropsLocale<'feed'> {
  connection: LizhiNativeConnection | null
  connect: (countryCode: string, phone: string, password: string, reconnect: boolean, signal: AbortSignal)
  => Promise<FeedAccountResult<LizhiNativeConnection>>
  disconnect: () => Promise<FeedAccountResult<boolean>>
  onConnected: (connection: LizhiNativeConnection | null) => void
  onUncertain?: () => void
}

const failures: Record<FeedAccountFailureCode, FeedKey> = {
  'invalid-input': 'accountInvalid', 'already-connected': 'accountAlreadyConnected', busy: 'accountBusy',
  expired: 'accountExpired', pending: 'accountPending', 'reconnect-required': 'accountReconnectRequired',
  unavailable: 'accountUnavailable', denied: 'accountDenied', protocol: 'accountProtocol',
  'rate-limited': 'accountRateLimited', storage: 'accountStorage',
}

/** Submit credentials once, erase the form immediately, and preserve an existing account until replacement succeeds.
 * @param props - Safe account identity, owner-only native account operations, and localized labels.
 * @returns Native phone/password login, cancellation, and account removal controls.
 */
export function LizhiNativeLogin({ connection, connect, disconnect, onConnected, onUncertain, t }: Props) {
  const [countryCode, setCountryCode] = useState('86')
  const [phone, setPhone] = useState('')
  const [password, setPassword] = useState('')
  const [reconnect, setReconnect] = useState(false)
  const [busy, setBusy] = useState(false)
  const [closing, setClosing] = useState(false)
  const [error, setError] = useState<FeedKey>()
  const pending = useRef(false)
  const active = useRef<AbortController>()
  const generation = useRef(0)
  useEffect(() => () => { generation.current++; active.current?.abort() }, [])

  function perform<T>(operation: () => Promise<FeedAccountResult<T>>, accept: (value: T) => void, controller?: AbortController) {
    if (pending.current) return
    pending.current = true
    active.current = controller
    const current = ++generation.current
    setBusy(true)
    setClosing(false)
    setError(undefined)
    void Promise.resolve().then(() => {
      controller?.signal.throwIfAborted()
      return operation()
    }).then((result) => {
      if (current !== generation.current) return
      if (controller?.signal.aborted) {
        if (result.ok || result.code === 'storage' || result.code === 'unavailable') onUncertain?.()
        return
      }
      if (result.ok) accept(result.value)
      else {
        if (result.code === 'storage' || result.code === 'unavailable') onUncertain?.()
        setError(failures[result.code])
      }
    }, () => {
      if (current !== generation.current) return
      onUncertain?.()
      if (!controller?.signal.aborted) setError('accountUnavailable')
    }).finally(() => {
      if (current !== generation.current) return
      active.current = undefined
      pending.current = false
      setBusy(false)
      setClosing(false)
    })
  }

  function clearCredentials() { setPhone(''); setPassword('') }

  return <div>
    {connection && <div className={css.actions}>
      <p role="status">{t('connected')} {connection.account}</p>
      <Button disabled={busy} onClick={() => {
        clearCredentials()
        setError(undefined)
        setReconnect(value => !value)
      }}>{t(reconnect ? 'cancelReconnect' : 'reconnect')}</Button>
      <Button disabled={busy} onClick={() => { perform(disconnect, (removed) => {
        if (removed) { clearCredentials(); setReconnect(false); onConnected(null) }
        else { onUncertain?.(); setError('accountStorage') }
      }) }}>{t('disconnect')}</Button>
    </div>}
    {(!connection || reconnect) && <form className={css.form} autoComplete="off" onSubmit={(event) => {
      event.preventDefault()
      if (pending.current || !countryCode.trim() || !phone.trim() || !password) return
      const enteredCountry = countryCode.trim()
      const enteredPhone = phone.trim()
      const enteredPassword = password
      clearCredentials()
      const controller = new AbortController()
      perform(() => connect(enteredCountry, enteredPhone, enteredPassword, connection !== null, controller.signal), (value) => {
        setReconnect(false)
        onConnected(value)
      }, controller)
    }}>
      <p>{t('lizhiConnectHelp')}</p>
      <label className={css.field}>{t('lizhiCountryCode')}
        <Input autoComplete="tel-country-code" inputMode="numeric" disabled={busy} value={countryCode}
          onChange={(event) => { setCountryCode(event.currentTarget.value) }} />
      </label>
      <label className={css.field}>{t('lizhiPhone')}
        <Input type="tel" autoComplete="off" disabled={busy} value={phone}
          onChange={(event) => { setPhone(event.currentTarget.value) }} />
      </label>
      <label className={css.field}>{t('lizhiPassword')}
        <Input type="password" autoComplete="off" disabled={busy} value={password}
          onChange={(event) => { setPassword(event.currentTarget.value) }} />
      </label>
      <Button type="submit" disabled={busy || !countryCode.trim() || !phone.trim() || !password}>
        {t(connection ? 'reconnect' : 'connect')}
      </Button>
    </form>}
    {busy && active.current && <Button disabled={closing} onClick={() => {
      active.current?.abort()
      setClosing(true)
    }}>{t('closeAuthorization')}</Button>}
    {error && <p role="alert">{t(error)}</p>}
  </div>
}
