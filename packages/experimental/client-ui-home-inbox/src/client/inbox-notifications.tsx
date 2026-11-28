/** In-app notifications for new approval requests from the authorized Inbox stream. */
import type { Context } from '@moonweaveai/cordis'
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import { Toast } from '@moonweaveai/dsh-client-ui-primitives'
import type { HostObservable, PropsLocale } from '@moonweaveai/dsh-client-ui-slots'
import { NS } from '../inbox/locales.ts'
import type { InboxDecisions } from '../inbox/pending-decisions.ts'

type Preferences = HostObservable<{ readonly value: { readonly inboxNotificationsEnabled?: boolean } | undefined }>
type ApprovalStream = AsyncIterable<{ readonly value: string; accept(): void }> & { dispose(): Promise<void> }

function InboxNotifications({ preferences, memberAccess, decisions, openApprovals, openInbox, t }: PropsLocale<'inbox'> & {
  readonly decisions: InboxDecisions
  readonly preferences: Preferences
  readonly memberAccess: Context['uiSpaceMemberAccess']
  readonly openApprovals: () => ApprovalStream
  readonly openInbox: () => void
}) {
  const subscribePreferences = useCallback((listener: () => void) => preferences.subscribe(listener), [preferences])
  const enabled = useSyncExternalStore(subscribePreferences, () => preferences.getSnapshot()).value?.inboxNotificationsEnabled === true
  const subscribeAccess = useCallback((listener: () => void) => memberAccess.subscribe(listener), [memberAccess])
  const access = useSyncExternalStore(subscribeAccess, () => memberAccess.getSnapshot())
  const signal = access.signal
  const busy = useSyncExternalStore(decisions.subscribe, () => {
    const { pending, notices } = decisions.getSnapshot()
    return pending.length + notices.length > 0
  })
  const [notice, setNotice] = useState<{ readonly id: string; readonly signal: AbortSignal } | null>(null)
  useEffect(() => {
    if (!enabled || signal === undefined || signal.aborted) return
    let disposed = false
    const stream = openApprovals()
    const stop = () => {
      if (disposed) return
      disposed = true
      void stream.dispose()
    }
    signal.addEventListener('abort', stop, { once: true })
    void (async () => {
      for await (const frame of stream) {
        // oxlint-disable-next-line typescript/no-unnecessary-condition -- stop() can run while the next stream frame is awaited.
        if (disposed) break
        frame.accept()
        setNotice({ id: frame.value, signal })
      }
    })().catch((error: unknown) => {
      if (!disposed) console.error('Inbox notification stream failed:', error)
    })
    return () => {
      signal.removeEventListener('abort', stop)
      stop()
    }
  }, [enabled, openApprovals, signal])
  useEffect(() => { setNotice(null) }, [enabled, signal])
  // One toast at a time: a result or pending approval of the member's own decision takes the place.
  if (busy || !enabled || signal === undefined || signal.aborted || notice === null || notice.signal !== signal) return null
  return <Toast key={notice.id} text={t('notification.approval')}
    actions={[{ prefix: ' ', label: t('notification.open'), onClick: () => { openInbox(); setNotice(null) } }]}
    onDone={() => { setNotice(null) }} />
}

/**
 * Mount the notification surface when the Host settings form and Inbox are available.
 * @param ctx - Browser context carrying the authorized Inbox connection.
 * @param decisions - owner of the member's own pending approvals and results.
 * @param openInbox - Select the Inbox panel when a notification is opened.
 */
export function registerInboxNotifications(ctx: Context, decisions: InboxDecisions, openInbox: () => void): void {
  ctx.inject(['configForms'], (scope) => {
    const forms = scope.get('configForms') as { get(namespace: string): Preferences } | undefined
    if (forms === undefined) return
    const form = forms.get('ui-settings-general')
    const preferences: Preferences = {
      getSnapshot: () => form.getSnapshot(),
      subscribe: listener => form.subscribe(listener),
    }
    const openApprovals = (): ApprovalStream => scope.remote.$stream<string>({
      name: 'inbox approvals',
      open: signal => scope.remote.inbox.watchApprovals(signal),
      ended: () => new Error('Inbox approval stream ended'),
    })
    const injected = () => ({ preferences, memberAccess: scope.uiSpaceMemberAccess, decisions, openApprovals, openInbox })
    scope.slots.inject('shell.overlay', () => scope.slots.register({
      name: 'shell.overlay', id: 'inbox-approvals', locale: NS, inject: injected,
    }, InboxNotifications))
  })
}
