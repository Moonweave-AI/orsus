/** Host connection feedback that stays visible while panels retain their last loaded content. */
import { useEffect, useState } from 'react'
import type { ConnectionState } from '@moonweaveai/orsus-client-connection/client'
import { Button, IconButton, IconCloseOutlineRegular, IconRefreshOutlineRegular } from '@moonweaveai/orsus-client-ui-primitives'
import type { SnapshotSelectorHook } from '@moonweaveai/orsus-client-ui-slots'
import type { ContextTrailBarProps } from './ContextTrailBar.tsx'
import css from './HostConnectionBanner.module.css'

/** Host transport subscription and the explicit retry action. */
export interface HostConnectionBannerProps {
  readonly useConnectionState: SnapshotSelectorHook<ConnectionState | undefined>
  readonly reconnectHost: () => void
}

/**
 * Keep a retry available during a Host outage without replacing the current panel. The person can close it; the next
 * outage shows it again, and the account row of the sidebar keeps the state meanwhile.
 * @param props - Transport state, reconnect command, and localized labels.
 * @returns Host status with a retry and a close button during loss or reconnection.
 */
export function HostConnectionBanner({ useConnectionState, reconnectHost, trailText }:
HostConnectionBannerProps & Pick<ContextTrailBarProps, 'trailText'>) {
  const connection = useConnectionState(state => state)
  const healthy = connection === undefined || connection === 'connected'
  const [closed, setClosed] = useState(false)
  useEffect(() => { if (healthy) setClosed(false) }, [healthy])
  if (healthy || closed) return null
  return (
    <div className={css.banner}>
      <div className={css.status} role="status">
        <IconRefreshOutlineRegular size={14} />
        {trailText(connection === 'disconnected' ? 'connection.offline' : 'connection.reconnecting')}
      </div>
      <Button className={css.retry} variant="secondary" size="xs" onClick={reconnectHost}>{trailText('connection.retry')}</Button>
      <span className={css.close}>
        <IconButton icon={IconCloseOutlineRegular} label={trailText('connection.close')} size="xs" onClick={() => { setClosed(true) }} />
      </span>
    </div>
  )
}
