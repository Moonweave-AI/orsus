/** Explicit owner consent for the separately selected local macOS News store. */
import { useEffect, useRef, useState } from 'react'
import { ErrorBar, Button } from '@moonweaveai/orsus-client-ui-primitives'
import type { AppleNewsEditorialCacheConnection, AppleNewsNativeConnection, FeedAccountResult } from '@moonweaveai/orsus-feed-collector/types'
import type { PropsLocale } from '@moonweaveai/orsus-client-ui-slots'
import type { FeedKey } from './locales.ts'
import css from './FeedPage.module.css'

interface CommonProps extends PropsLocale<'feed'> {
  disabled: boolean
  disconnect: () => Promise<FeedAccountResult<boolean>>
  onUncertain?: () => void
}

type Props = CommonProps & ({
  purpose: 'cached-editorial'
  status: AppleNewsEditorialCacheConnection | undefined
  connect: () => Promise<FeedAccountResult<AppleNewsEditorialCacheConnection>>
  onChange: (status: AppleNewsEditorialCacheConnection) => void
} | {
  purpose?: 'saved' | 'cached-channel' | 'cached-following'
  status: AppleNewsNativeConnection | undefined
  connect: () => Promise<FeedAccountResult<AppleNewsNativeConnection>>
  onChange: (status: AppleNewsNativeConnection) => void
})

const stateCopy: Record<AppleNewsNativeConnection, FeedKey> = {
  disconnected: 'appleNewsConnectHelp', connected: 'appleNewsConnected', unsupported: 'appleNewsUnsupported',
  'permission-required': 'appleNewsPermission', missing: 'appleNewsMissing', 'invalid-store': 'appleNewsInvalidStore', failed: 'appleNewsFailed',
}

/** Render local-store consent and revocation without requesting Apple credentials or changing macOS privacy settings.
 * @param props - Owner-safe connection state and actions.
 * @returns Selected local scope, explicit permission failures and local connection controls.
 */
export function AppleNewsLocalConnect({ purpose, status, disabled, connect, disconnect, onChange, onUncertain, t }: Props) {
  const editorial = purpose === 'cached-editorial'
  const following = purpose === 'cached-following'
  const cached = purpose === 'cached-channel' || following
  const copy = editorial ? { ...stateCopy, disconnected: 'appleNewsEditorialCacheConnectHelp' as const,
    connected: 'appleNewsEditorialCacheConnected' as const, unsupported: 'appleNewsEditorialCacheUnsupported' as const,
    missing: 'appleNewsEditorialCacheMissing' as const, 'invalid-store': 'appleNewsEditorialCacheInvalidStore' as const,
    failed: 'appleNewsEditorialCacheFailed' as const } : following ? { ...stateCopy, disconnected: 'appleNewsFollowingCacheConnectHelp' as const,
    connected: 'appleNewsFollowingCacheConnected' as const, unsupported: 'appleNewsFollowingCacheUnsupported' as const,
    missing: 'appleNewsFollowingCacheMissing' as const, 'invalid-store': 'appleNewsFollowingCacheInvalidStore' as const,
    failed: 'appleNewsFollowingCacheFailed' as const } : cached ? { ...stateCopy,
    disconnected: 'appleNewsCacheConnectHelp' as const, connected: 'appleNewsCacheConnected' as const,
    unsupported: 'appleNewsCacheUnsupported' as const, missing: 'appleNewsCacheMissing' as const,
    'invalid-store': 'appleNewsCacheInvalidStore' as const, failed: 'appleNewsCacheFailed' as const } : stateCopy
  const failureKey: FeedKey = editorial ? 'appleNewsEditorialCacheFailed'
    : following ? 'appleNewsFollowingCacheFailed' : cached ? 'appleNewsCacheFailed' : 'appleNewsFailed'
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<FeedKey>()
  const generation = useRef(0)
  const pending = useRef(false)
  useEffect(() => () => { generation.current++ }, [])
  function run<T>(operation: () => Promise<FeedAccountResult<T>>, apply: (value: T) => void) {
    if (pending.current || disabled) return
    pending.current = true
    const current = ++generation.current
    setBusy(true)
    setError(undefined)
    void operation().then((value) => {
      if (generation.current !== current) return
      if (value.ok) apply(value.value)
      else {
        setError(value.code === 'storage' ? 'accountStorage' : failureKey)
        onUncertain?.()
      }
    }, () => { if (generation.current === current) {
      setError(failureKey); onUncertain?.()
    } })
      .finally(() => { pending.current = false; if (generation.current === current) setBusy(false) })
  }
  const scopeKey: FeedKey = editorial ? 'appleNewsEditorialCacheScope'
    : following ? 'appleNewsFollowingCacheScope' : cached ? 'appleNewsCacheScope' : 'appleNewsLocalScope'
  const alert = status === 'permission-required' || status === 'invalid-store' || status === 'failed' || status === 'ambiguous-cache'
  return <div>
    <p>{t(scopeKey)}</p>
    {status && <p role={alert ? 'alert' : 'status'}>
      {t(status === 'ambiguous-cache' ? 'appleNewsEditorialCacheAmbiguous' : copy[status])}</p>}
    {status !== undefined && status !== 'unsupported' && <div className={css.actions}>
      <Button size="sm" variant="secondary" disabled={disabled || busy} onClick={() => {
        if (purpose === 'cached-editorial') { run(connect, onChange); return }
        run(connect, onChange)
      }}>
        {t(status === 'connected' ? 'appleNewsReconnect' : editorial ? 'appleNewsEditorialCacheConnect' : following ? 'appleNewsFollowingCacheConnect'
          : cached ? 'appleNewsCacheConnect' : 'appleNewsConnect')}
      </Button>
      {status === 'connected' && <Button size="sm" variant="ghost" disabled={disabled || busy} onClick={() => {
        run(disconnect, (value) => { if (value) onChange('disconnected'); else { setError('accountStorage'); onUncertain?.() } })
      }}>{t('disconnect')}</Button>}
    </div>}
    {error && <ErrorBar>{t(error)}</ErrorBar>}
  </div>
}
