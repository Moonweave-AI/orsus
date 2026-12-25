/** Inbox surfaces that live outside the page: the sidebar count and the notification for Task, Project, Calendar, and Goal items. */

import { useEffect, useRef, useState } from 'react'
import { Toast } from '@moonweaveai/orsus-client-ui-primitives'
import type { InboxEntity } from './kinds.ts'
import { inboxCategoryOf, localizedItem, tabOf, type InboxTranslate } from './model.ts'
import { isListed } from './priority.ts'

/** Props of {@link InboxBadge}. */
export interface InboxBadgeProps {
  readonly t: InboxTranslate
  /** Bound `hooks.items`. */
  readonly useItems: <T>(select: (items: readonly InboxEntity[]) => T) => T
}

/**
 * Sidebar count of what waits on the viewer: the Priority list of the Inbox page, which Home also counts.
 * @param props - translate and the bound item hook.
 * @returns the count, or nothing when no item waits.
 */
export function InboxBadge({ t, useItems }: InboxBadgeProps) {
  const waiting = useItems((items) => {
    const now = Date.now()
    return items.filter(item => isListed(item) && tabOf(item, now) === 'prio').length
  })
  if (waiting === 0) return null
  return <span title={t('waitingOnYou', { waiting })}>{waiting}</span>
}

/** Props of {@link InboxNotifications}. */
export interface InboxNotificationsProps {
  readonly t: InboxTranslate
  /** Bound `hooks.inbox`; items that the first complete load brings are not new. */
  readonly useInbox: <T>(select: (inbox: { readonly status: string }) => T) => T
  /** Bound `hooks.items`. */
  readonly useItems: <T>(select: (items: readonly InboxEntity[]) => T) => T
  /** Whether the member turned notifications on; read from the general settings. */
  readonly useEnabled: <T>(select: (enabled: boolean) => T) => T
  /** Show the Inbox page. */
  readonly openInbox: () => void
  /** Optional smart click-through handler that opens the item's originating channel, session, or Inbox detail. */
  readonly openItem?: ((item: InboxEntity) => void) | undefined
}

function isNotifiableDomainItem(item: InboxEntity): boolean {
  return isListed(item) && inboxCategoryOf(item) !== undefined && item.status === 'open' && !item.dismissed
}

/**
 * Toast for each new Task, Project, Calendar, or Goal Inbox item that arrives after mount while notifications are on.
 * Runtime permission approvals are handled exclusively inside their active conversation window.
 * @param props - translate, the bound item and preference hooks, and the navigation callbacks.
 * @returns one toast, or nothing.
 */
export function InboxNotifications({ t, useInbox, useItems, useEnabled, openInbox, openItem }: InboxNotificationsProps) {
  const enabled = useEnabled(value => value)
  const ready = useInbox(inbox => inbox.status === 'ready')
  const items = useItems(all => all)
  const open = items.filter(isNotifiableDomainItem).map(item => item.id).join('\n')
  const seen = useRef<ReadonlySet<string> | undefined>(undefined)
  const [shown, setShown] = useState<string>()
  useEffect(() => {
    if (!ready) return
    const ids = open === '' ? [] : open.split('\n')
    const before = seen.current
    seen.current = new Set(ids)
    if (before === undefined || !enabled) return
    const fresh = ids.find(id => !before.has(id))
    if (fresh !== undefined) setShown(fresh)
  }, [open, enabled, ready])
  if (shown === undefined) return null
  const active = items.find(item => item.id === shown)
  return <Toast key={shown} text={active === undefined ? t('newDomainItemNeedsYou') : localizedItem(active, t).title}
    actions={[{
      prefix: ' ',
      label: t('openInbox'),
      onClick: () => {
        if (active !== undefined && openItem !== undefined) openItem(active)
        else openInbox()
        setShown(undefined)
      },
    }]}
    onDone={() => { setShown(undefined) }} />
}
