/** Owner gestures open the trusted Desktop authorization window; provider codes never enter this component. */
import { ErrorBar, Button } from '@moonweaveai/orsus-client-ui-primitives'
import type { PropsLocale } from '@moonweaveai/orsus-client-ui-slots'
import type { DoubanNativeConnection, FeedAccountResult } from '@moonweaveai/orsus-feed-collector/types'
import { useCancellableAccountRequest } from './account-requests.ts'
import css from './FeedPage.module.css'

interface Props extends PropsLocale<'feed'> {
  connection: DoubanNativeConnection | null
  connect: (reconnect: boolean, signal: AbortSignal) => Promise<FeedAccountResult<DoubanNativeConnection>>
  disconnect: () => Promise<FeedAccountResult<boolean>>
  onConnected: (connection: DoubanNativeConnection | null) => void
  onUncertain?: () => void
}

/** Publish an account only after the trusted Host finishes authorization and verifies the native actor.
 * @param props - Safe account identity and owner-only Host operations; cancellation preserves a prior grant.
 * @returns Authorization, cancellation and disconnect controls without callback or credential fields.
 */
export function DoubanNativeLogin({ connection, connect, disconnect, onConnected, onUncertain, t }: Props) {
  const { busy, closing, error, setError, active, run, abort } = useCancellableAccountRequest(onUncertain, false)

  return <div>
    <p>{t('doubanConnectHelp')}</p>
    {connection && <p role="status">{t('connected')} {connection.account}</p>}
    <div className={css.actions}>
      <Button size="sm" variant="secondary" disabled={busy} onClick={() => {
        const controller = new AbortController()
        run(() => connect(connection !== null, controller.signal), onConnected, controller)
      }}>{t(connection ? 'reconnect' : 'connect')}</Button>
      {connection && <Button size="sm" variant="ghost" disabled={busy} onClick={() => { run(disconnect, (removed) => {
        if (removed) onConnected(null)
        else { onUncertain?.(); setError('accountStorage') }
      }) }}>{t('disconnect')}</Button>}
      {busy && active.current && <Button size="sm" variant="ghost" disabled={closing} onClick={abort}>{t('closeAuthorization')}</Button>}
    </div>
    {busy && <p role="status">{t('doubanConnecting')}</p>}
    {error && <ErrorBar>{t(error)}</ErrorBar>}
  </div>
}
