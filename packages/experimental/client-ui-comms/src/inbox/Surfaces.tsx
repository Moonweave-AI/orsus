/** Inbox surfaces that live outside the page: the sidebar count and the notification for domain Inbox updates. */

import { useEffect, useRef, useState } from 'react'
import { Toast } from '@moonweaveai/dsh-client-ui-primitives'
import type { InboxEntity } from '../kinds.ts'
import { isWorkspaceInboxItem, tabOf, type InboxTranslate } from './model.ts'

/** Props of {@link InboxBadge}. */
export interface InboxBadgeProps {
  readonly t: InboxTranslate
  /** Bound `hooks.items`. */
  readonly useItems: <T>(select: (items: readonly InboxEntity[]) => T) => T
}

function isOpenDomainItem(item: InboxEntity, now: number): boolean {
  if (!isWorkspaceInboxItem(item)) return false
  const tab = tabOf(item, now)
  return tab === 'needs' || (tab === 'updates' && item.unread)
}

/**
 * Sidebar count of open domain Inbox items (Tasks, Projects, Calendar, Goals) waiting on the viewer.
 * Runtime permission approvals never increment the Inbox badge.
 * @param props - translate and the bound item hook.
 * @returns the count, or nothing when no item waits.
 */
export function InboxBadge({ t, useItems }: InboxBadgeProps) {
  const waiting = useItems((items) => {
    const now = Date.now()
    return items.filter(item => isOpenDomainItem(item, now)).length
  })
  if (waiting === 0) return null
  return <span title={t('waitingOnYou', { waiting })}>{waiting}</span>
}

/** Props of {@link InboxNotifications}. */
export interface InboxNotificationsProps {
  readonly t: InboxTranslate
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
  return isWorkspaceInboxItem(item) && item.status === 'open' && !item.dismissed
}

/**
 * Toast for each new Task, Project, Calendar, or Goal Inbox item that arrives after mount while notifications are on.
 * Runtime permission approvals are handled exclusively inside their active conversation window.
 * @param props - translate, the bound item and preference hooks, and the navigation callbacks.
 * @returns one toast, or nothing.
 */
export function InboxNotifications({ t, useItems, useEnabled, openInbox, openItem }: InboxNotificationsProps) {
  const enabled = useEnabled(value => value)
  const items = useItems(all => all)
  const open = items.filter(isNotifiableDomainItem).map(item => item.id).join('\n')
  const seen = useRef<ReadonlySet<string> | undefined>(undefined)
  const [shown, setShown] = useState<string>()
  useEffect(() => {
    const ids = open === '' ? [] : open.split('\n')
    const before = seen.current
    seen.current = new Set(ids)
    if (before === undefined || !enabled) return
    const fresh = ids.find(id => !before.has(id))
    if (fresh !== undefined) setShown(fresh)
  }, [open, enabled])
  if (shown === undefined) return null
  const active = items.find(item => item.id === shown)
  return <Toast key={shown} text={active?.title ?? t('newDomainItemNeedsYou')}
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
