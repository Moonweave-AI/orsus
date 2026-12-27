/** Explicit native password sign-in keeps credentials local to one request and publishes only a verified account. */
import { useState } from 'react'
import { ErrorBar, Button, Input } from '@moonweaveai/orsus-client-ui-primitives'
import type { PropsLocale } from '@moonweaveai/orsus-client-ui-slots'
import type { FeedAccountResult, LizhiNativeConnection } from '@moonweaveai/orsus-feed-collector/types'
import { useCancellableAccountRequest } from './account-requests.ts'
import css from './FeedPage.module.css'

interface Props extends PropsLocale<'feed'> {
  connection: LizhiNativeConnection | null
  connect: (countryCode: string, phone: string, password: string, reconnect: boolean, signal: AbortSignal)
  => Promise<FeedAccountResult<LizhiNativeConnection>>
  disconnect: () => Promise<FeedAccountResult<boolean>>
  onConnected: (connection: LizhiNativeConnection | null) => void
  onUncertain?: () => void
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
  const { busy, closing, error, setError, pending, active, run: perform, abort } = useCancellableAccountRequest(onUncertain, true)

  function clearCredentials() { setPhone(''); setPassword('') }

  return <div>
    {connection && <div className={css.actions}>
      <p role="status">{t('connected')} {connection.account}</p>
      <Button size="sm" variant="secondary" disabled={busy} onClick={() => {
        clearCredentials()
        setError(undefined)
        setReconnect(value => !value)
      }}>{t(reconnect ? 'cancelReconnect' : 'reconnect')}</Button>
      <Button size="sm" variant="ghost" disabled={busy} onClick={() => { perform(disconnect, (removed) => {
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
      <Button size="sm" variant="secondary" type="submit" disabled={busy || !countryCode.trim() || !phone.trim() || !password}>
        {t(connection ? 'reconnect' : 'connect')}
      </Button>
    </form>}
    {busy && active.current && <Button size="sm" variant="ghost" disabled={closing} onClick={abort}>{t('closeAuthorization')}</Button>}
    {error && <ErrorBar>{t(error)}</ErrorBar>}
  </div>
}
