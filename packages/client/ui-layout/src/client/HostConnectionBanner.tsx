/** Host connection feedback that stays visible while panels retain their last loaded content. */
import type { ConnectionState } from '@moonweaveai/cantilune-client-connection/client'
import { IconRefreshOutlineRegular } from '@moonweaveai/cantilune-client-ui-primitives'
import type { SnapshotSelectorHook } from '@moonweaveai/cantilune-client-ui-slots'
import type { ContextTrailBarProps } from './ContextTrailBar.tsx'
import css from './HostConnectionBanner.module.css'

/** Host transport subscription and the explicit retry action. */
export interface HostConnectionBannerProps {
  readonly useConnectionState: SnapshotSelectorHook<ConnectionState | undefined>
  readonly reconnectHost: () => void
}

/**
 * Keep a retry available during a Host outage without replacing the current panel.
 * @param props - Transport state, reconnect command, and localized labels.
 * @returns Host status and a retry button during loss or reconnection.
 */
export function HostConnectionBanner({ useConnectionState, reconnectHost, trailText }:
HostConnectionBannerProps & Pick<ContextTrailBarProps, 'trailText'>) {
  const connection = useConnectionState(state => state)
  if (connection === undefined || connection === 'connected') return null
  return (
    <div className={css.banner}>
      <div className={css.status} role="status">
        <IconRefreshOutlineRegular size={14} />
        {trailText(connection === 'disconnected' ? 'connection.offline' : 'connection.reconnecting')}
      </div>
      <button className={css.retry} type="button" onClick={reconnectHost}>{trailText('connection.retry')}</button>
    </div>
  )
}
