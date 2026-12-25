/** In-place level-2 Messages rail, unread badge, and shared new-message dialog overlay. */

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { popupSelector } from '@moonweaveai/orsus-client-ui-primitives'
import type { MainPanelId } from '@moonweaveai/orsus-client-ui-layout/client'
import type { ActFn, ActOutcome, MessagesT, UseKindView } from './types.ts'
import type { GroupEntity, MessageEntity, PersonEntity } from './entities.ts'
import type { InboxEntity } from '../kinds.ts'
import { defaultConversation, hasLeft } from './model.ts'
import { writeConversationHash } from './route.ts'
import { isSpaceViewer } from '@moonweaveai/orsus-experimental-client-workspace-store/client'
import { needTitlesOf } from './MessagesPage.tsx'
import { useMessagesContext } from './use-messages-context.ts'
import { Rail } from './Rail.tsx'
import { NewSheet } from './NewSheet.tsx'
import type { MessagesRailSnapshot, MessagesRailState } from './rail-state.ts'

/** Props of {@link MessagesSidebarView}. */
export interface MessagesSidebarViewProps {
  readonly t: MessagesT
  readonly self: string
  readonly activePanelId: MainPanelId | null
  readonly panelId: MainPanelId
  readonly dismissDrawer?: (() => void) | undefined
  readonly useGroups: UseKindView<GroupEntity>
  readonly useMessages: UseKindView<MessageEntity>
  readonly usePeople: UseKindView<PersonEntity>
  readonly useRailState: <T>(select: (state: MessagesRailSnapshot) => T) => T
  readonly railState: MessagesRailState
  readonly onOpenChannel: (channelId: string) => void
  /** Inbox items, for the preview of a direct message that needs the viewer. */
  readonly useInbox?: UseKindView<InboxEntity> | undefined
  readonly act: ActFn
}

/**
 * Reuse {@link Rail} inside `ui-sidebar`'s in-place level-2 `sidebar.panel.view` slot.
 * Tracks mount count on `railState` so {@link MessagesPage} suppresses its internal rail while this view is open.
 * @param props - shared container hooks, active panel info, navigation callback, and translate.
 * @returns the embedded conversation rail.
 */
export function MessagesSidebarView({
  t, self, activePanelId, panelId, dismissDrawer, useGroups, useMessages, usePeople,
  useRailState, railState, onOpenChannel, useInbox, act,
}: MessagesSidebarViewProps) {
  const groupsView = useGroups(view => view)
  const messagesView = useMessages(view => view)
  const peopleView = usePeople(view => view)
  const selectedChannelId = useRailState(state => state.selectedChannelId)
  const viewer = isSpaceViewer(peopleView.items)
  const [query, setQuery] = useState('')
  const searchRef = useRef<HTMLInputElement>(null)
  // Before the first paint, so that the page never shows its own list for a moment.
  useLayoutEffect(() => railState.mountSidebarView(), [railState])
  useEffect(() => {
    if (activePanelId === panelId) return undefined
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.isComposing || event.repeat) return
      if (!(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey) return
      if (event.code !== 'KeyN' || viewer) return
      if (document.querySelector(`[role="dialog"], ${popupSelector}`) !== null) return
      event.preventDefault()
      railState.setNewSheetOpen(true)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => { window.removeEventListener('keydown', onKeyDown) }
  }, [activePanelId, panelId, railState, viewer])
  const { dir, effectiveSelf, groups } = useMessagesContext(peopleView.items, groupsView.items, self)
  const listed = useMemo(() => groups.filter(group => !hasLeft(group, effectiveSelf)), [groups, effectiveSelf])
  const lastByConv = useMemo(() => {
    const out = new Map<string, MessageEntity>()
    for (const message of messagesView.items) {
      if (message.replyTo !== undefined) continue
      const seen = out.get(message.conv)
      if (seen === undefined || seen.at < message.at) out.set(message.conv, message)
    }
    return out
  }, [messagesView.items])
  const inboxItems = useInbox === undefined ? [] : useInbox(view => view.items)
  const needTitles = useMemo(() => needTitlesOf(inboxItems), [inboxItems])
  const activeGroupId = useMemo(() => {
    if (activePanelId !== panelId) return ''
    if (selectedChannelId !== '') return listed.find(group => group.id === selectedChannelId)?.id ?? ''
    return defaultConversation(listed, lastByConv)?.id ?? ''
  }, [activePanelId, panelId, listed, selectedChannelId, lastByConv])
  return (
    <Rail
      t={t}
      dir={dir}
      self={effectiveSelf}
      groups={listed}
      lastByConv={lastByConv}
      selected={activeGroupId}
      needTitles={needTitles}
      onTogglePin={viewer ? undefined : (group) => { void act('setGroupPreference', { id: group.id, pinned: group.sec !== 'pinned' }) }}
      onSelect={(id) => {
        writeConversationHash(id)
        onOpenChannel(id)
        dismissDrawer?.()
      }}
      onNew={viewer ? undefined : () => { dismissDrawer?.(); railState.setNewSheetOpen(true) }}
      query={query}
      onQuery={setQuery}
      collapsed={false}
      onToggle={() => {}}
      hideToggle
      embedded
      searchRef={searchRef}
    />
  )
}

/** Props of {@link MessagesBadge}. */
export interface MessagesBadgeProps {
  readonly useGroups: UseKindView<GroupEntity>
}

/**
 * Neutral unread message count displayed on the Messages row in `ui-sidebar`.
 * @param props - bound group hook.
 * @returns the count span, or null when nothing is unread.
 */
export function MessagesBadge({ useGroups }: MessagesBadgeProps) {
  const unread = useGroups(view => view.items
    .filter(group => !group.trashed)
    .reduce((sum, group) => sum + (group.unread > 0 ? group.unread : 0), 0))
  if (unread <= 0) return null
  return <span>{unread}</span>
}

/** Props of {@link MessagesNewSheetOverlay}. */
export interface MessagesNewSheetOverlayProps {
  readonly t: MessagesT
  readonly self: string
  readonly useGroups: UseKindView<GroupEntity>
  readonly usePeople: UseKindView<PersonEntity>
  readonly useRailState: <T>(select: (state: MessagesRailSnapshot) => T) => T
  readonly railState: MessagesRailState
  readonly act: ActFn
  readonly onOpenChannel: (channelId: string) => void
}

/**
 * Single shared new-message dialog overlay mounted once under `shell.overlay`.
 * @param props - store hooks, rail state, action runner, and channel opener.
 * @returns the dialog when open, or null.
 */
export function MessagesNewSheetOverlay({
  t, self, useGroups, usePeople, useRailState, railState, act, onOpenChannel,
}: MessagesNewSheetOverlayProps) {
  const open = useRailState(state => state.newSheetOpen)
  const groupsView = useGroups(view => view)
  const peopleView = usePeople(view => view)
  const { dir, effectiveSelf, groups } = useMessagesContext(peopleView.items, groupsView.items, self)
  // The dialog belongs to no page, so going back in the browser would otherwise leave it over another one.
  useEffect(() => {
    if (!open) return undefined
    const page = (): string => location.hash.split('/')[1] ?? ''
    const openedOn = page()
    const onHashChange = (): void => { if (page() !== openedOn) railState.setNewSheetOpen(false) }
    window.addEventListener('hashchange', onHashChange)
    return () => { window.removeEventListener('hashchange', onHashChange) }
  }, [open, railState])
  if (!open) return null
  const created = (outcome: ActOutcome): void => {
    if (outcome.ok && typeof outcome.value === 'string') onOpenChannel(outcome.value)
  }
  return (
    <NewSheet
      t={t}
      dir={dir}
      self={effectiveSelf}
      groups={groups}
      onClose={() => { railState.setNewSheetOpen(false) }}
      onCreate={(to, name, outcome) => {
        railState.setNewSheetOpen(false)
        const recipients = [...new Set(to.filter(id => id !== '' && id !== effectiveSelf))]
        const first = recipients[0]
        if (recipients.length === 0) return
        if (recipients.length === 1 && first !== undefined) {
          void act('createDM', { with: first }).then(created)
          return
        }
        const agent = recipients.find(id => !dir.human(id))
        const trimmedOutcome = outcome.trim()
        void act('createGroup', {
          name,
          members: recipients,
          ...(trimmedOutcome === '' ? {} : { outcome: trimmedOutcome }),
          ...(agent === undefined ? {} : { lead: agent }),
        }).then(created)
      }}
    />
  )
}
