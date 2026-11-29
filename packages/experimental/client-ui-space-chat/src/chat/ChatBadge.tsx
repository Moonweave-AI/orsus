/** The sidebar's total unread count for the verified Space member. */
import type { Context } from '@moonweaveai/cordis'
import type { PropsLocale } from '@moonweaveai/dsh-client-ui-slots'
import type {} from '@moonweaveai/dsh-client-ui-space/client'
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import type { SpaceChatPort } from './port.ts'

interface Props extends PropsLocale<'space-chat'> {
  readonly port: Pick<SpaceChatPort, 'listChannels'>
  readonly memberAccess: Context['uiSpaceMemberAccess']
  readonly changes: EventTarget
}

/**
 * Show the Host's unread total until the member access lease changes.
 * @param props - Current member access, Chat port, and read receipt notifications.
 * @returns The unread count for this sidebar entry, when positive.
 */
export function ChatBadge({ port, memberAccess, changes, t }: Props) {
  const subscribeAccess = useCallback((listener: () => void) => memberAccess.subscribe(listener), [memberAccess])
  const { signal: lease } = useSyncExternalStore(subscribeAccess, () => memberAccess.getSnapshot())
  /* jscpd:ignore-start -- independent plugins; sharing would need a new package dependency. */
  const [observed, setObserved] = useState<{ lease: AbortSignal; count: number }>()
  useEffect(() => {
    if (lease === undefined || lease.aborted) return
    const lifetime = new AbortController()
    const signal = AbortSignal.any([lease, lifetime.signal])
    let request: AbortController | undefined
    /* jscpd:ignore-end */
    const refresh = (): void => {
      if (signal.aborted) return
      request?.abort()
      request = new AbortController()
      const pending = AbortSignal.any([request.signal, signal])
      void port.listChannels(pending).then((result) => {
        if (pending.aborted) return
        setObserved(result.ok
          ? { lease, count: result.value.channels.reduce((count, channel) =>
            count + (channel.muted ? (channel.needsYou ? 1 : 0) : channel.unreadCount), 0) }
          : undefined)
      }, () => { if (!pending.aborted) setObserved(undefined) })
    }
    changes.addEventListener('change', refresh, { signal })
    window.addEventListener('focus', refresh, { signal })
    refresh()
    return () => { lifetime.abort() }
  }, [port, lease, changes])
  if (observed === undefined || lease === undefined || lease.aborted || observed.lease !== lease || observed.count === 0) return null
  return <span title={t('channel.unread', { count: observed.count })}>{new Intl.NumberFormat(t('locale.tag')).format(observed.count)}</span>
}
