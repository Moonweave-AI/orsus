/** Owner gestures open the trusted Desktop authorization window; provider codes never enter this component. */
import { useEffect, useRef, useState } from 'react'
import { Button } from '@moonweaveai/dsh-client-ui-primitives'
import type { PropsLocale } from '@moonweaveai/dsh-client-ui-slots'
import type { DoubanNativeConnection, FeedAccountFailureCode, FeedAccountResult } from '@moonweaveai/dsh-feed-collector/types'
import type { FeedKey } from './locales.ts'
import css from './FeedPage.module.css'

interface Props extends PropsLocale<'feed'> {
  connection: DoubanNativeConnection | null
  connect: (reconnect: boolean, signal: AbortSignal) => Promise<FeedAccountResult<DoubanNativeConnection>>
  disconnect: () => Promise<FeedAccountResult<boolean>>
  onConnected: (connection: DoubanNativeConnection | null) => void
  onUncertain?: () => void
}

const failures: Record<FeedAccountFailureCode, FeedKey> = {
  'invalid-input': 'accountInvalid', 'already-connected': 'accountAlreadyConnected', busy: 'accountBusy',
  expired: 'accountExpired', pending: 'accountPending', 'reconnect-required': 'accountReconnectRequired',
  unavailable: 'accountUnavailable', denied: 'accountDenied', protocol: 'accountProtocol',
  'rate-limited': 'accountRateLimited', storage: 'accountStorage',
}

/** Publish an account only after the trusted Host finishes authorization and verifies the native actor.
 * @param props - Safe account identity and owner-only Host operations; cancellation preserves a prior grant.
 * @returns Authorization, cancellation and disconnect controls without callback or credential fields.
 */
export function DoubanNativeLogin({ connection, connect, disconnect, onConnected, onUncertain, t }: Props) {
  const [busy, setBusy] = useState(false)
  const [closing, setClosing] = useState(false)
  const [error, setError] = useState<FeedKey>()
  const pending = useRef(false)
  const active = useRef<AbortController>()
  const generation = useRef(0)
  useEffect(() => () => { generation.current++; active.current?.abort() }, [])

  function run<T>(operation: () => Promise<FeedAccountResult<T>>, accept: (value: T) => void, controller?: AbortController) {
    if (pending.current) return
    pending.current = true
    active.current = controller
    const current = ++generation.current
    setBusy(true)
    setClosing(false)
    setError(undefined)
    void Promise.resolve().then(() => operation()).then((result) => {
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
      setError('accountUnavailable')
    }).finally(() => {
      if (current !== generation.current) return
      active.current = undefined
      pending.current = false
      setBusy(false)
      setClosing(false)
    })
  }

  return <div>
    <p>{t('doubanConnectHelp')}</p>
    {connection && <p role="status">{t('connected')} {connection.account}</p>}
    <div className={css.actions}>
      <Button disabled={busy} onClick={() => {
        const controller = new AbortController()
        run(() => connect(connection !== null, controller.signal), onConnected, controller)
      }}>{t(connection ? 'reconnect' : 'connect')}</Button>
      {connection && <Button disabled={busy} onClick={() => { run(disconnect, (removed) => {
        if (removed) onConnected(null)
        else { onUncertain?.(); setError('accountStorage') }
      }) }}>{t('disconnect')}</Button>}
      {busy && active.current && <Button disabled={closing} onClick={() => {
        active.current?.abort()
        setClosing(true)
      }}>{t('closeAuthorization')}</Button>}
    </div>
    {busy && <p role="status">{t('doubanConnecting')}</p>}
    {error && <p role="alert">{t(error)}</p>}
  </div>
}
