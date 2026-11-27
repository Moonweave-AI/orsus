/** The sidebar's count of decisions in the active member's Inbox. */
import type { Context } from '@moonweaveai/cordis'
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import { useFormatLocale, type FormatLocale } from '../client/format-locale.ts'
import { NS } from './locales.ts'
import type { InboxPort } from './port.ts'
import type { PropsLocale } from '@moonweaveai/dsh-client-ui-slots'

type ApprovalStream = AsyncIterable<{ readonly value: string; accept(): void }> & { dispose(): Promise<void> }

function InboxBadge({ port, memberAccess, changes, openApprovals, formatLocale, t }: PropsLocale<'inbox'> & {
  readonly port: Pick<InboxPort, 'list'>
  readonly memberAccess: Context['uiSpaceMemberAccess']
  readonly changes: EventTarget
  readonly openApprovals: (() => ApprovalStream) | undefined
  readonly formatLocale: FormatLocale
}) {
  const subscribeAccess = useCallback((listener: () => void) => memberAccess.subscribe(listener), [memberAccess])
  const { signal: lease } = useSyncExternalStore(subscribeAccess, () => memberAccess.getSnapshot())
  const locale = useFormatLocale(formatLocale)
  const [observed, setObserved] = useState<{ lease: AbortSignal; count: number }>()
  useEffect(() => {
    if (lease === undefined || lease.aborted) return
    const lifetime = new AbortController()
    const signal = AbortSignal.any([lease, lifetime.signal])
    let read: AbortController | undefined
    let wake: ReturnType<typeof setTimeout> | undefined
    const refresh = (): void => {
      if (signal.aborted) return
      read?.abort()
      clearTimeout(wake)
      read = new AbortController()
      const pending = AbortSignal.any([read.signal, signal])
      void port.list(pending).then((result) => {
        if (pending.aborted) return
        if (!result.ok) { setObserved(undefined); return }
        const view = result.value
        const count = view.items.filter(item => item.section === 'important').length
        setObserved({ lease, count })
        const next = view.items.reduce((first, item) => Math.min(first, item.snoozedUntil ?? Infinity), Infinity)
        if (Number.isFinite(next)) wake = setTimeout(refresh, Math.max(50, next - view.generatedAt + 50))
      }, () => { if (!pending.aborted) setObserved(undefined) })
    }
    changes.addEventListener('change', refresh, { signal })
    window.addEventListener('focus', refresh, { signal })
    refresh()
    const stream = openApprovals?.()
    if (stream !== undefined) {
      const stop = (): void => { void stream.dispose() }
      signal.addEventListener('abort', stop, { once: true })
      void (async () => {
        for await (const frame of stream) {
          if (signal.aborted) break
          frame.accept()
          refresh()
        }
      })().catch((error: unknown) => { if (!signal.aborted) console.error('Inbox badge stream failed:', error) })
    }
    return () => { clearTimeout(wake); lifetime.abort() }
  }, [port, lease, changes, openApprovals])
  if (observed === undefined || lease === undefined || lease.aborted || observed.lease !== lease || observed.count === 0) return null
  return <span title={t('page.waiting', { count: observed.count })}>{new Intl.NumberFormat(locale).format(observed.count)}</span>
}

/**
 * Contribute the active member's Inbox count when the sidebar supports badges.
 * @param ctx - Context carrying the Inbox connection and sidebar slots.
 * @param panelId - sidebar entry this badge belongs to.
 * @param changes - invalidation from successful actions on this Client.
 * @param formatLocale - current product locale for formatting counts.
 */
export function registerInboxBadge(ctx: Context, panelId: string, changes: EventTarget, formatLocale: FormatLocale): void {
  const port = ctx.remote.inbox
  const openApprovals = typeof port.watchApprovals !== 'function' ? undefined : () => ctx.remote.$stream<string>({
    name: 'sidebar Inbox decisions',
    open: signal => port.watchApprovals(signal),
    ended: () => new Error('Inbox decision notifications ended'),
  })
  const injected = () => ({ port, memberAccess: ctx.uiSpaceMemberAccess, openApprovals, changes, formatLocale })
  ctx.slots.inject('sidebar.panel.badge', () => ctx.slots.register({
    name: 'sidebar.panel.badge', id: panelId, locale: NS, inject: injected,
  }, InboxBadge))
}
