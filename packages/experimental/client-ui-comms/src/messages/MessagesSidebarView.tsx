/** In-place level-2 Messages rail, unread badge, and shared new-message dialog overlay. */

import { useEffect, useMemo, useRef, useState } from 'react'
import type { MainPanelId } from '@moonweaveai/orsus-client-ui-layout/client'
import type { ActFn, ActOutcome, MessagesT, UseKindView } from './types.ts'
import type { GroupEntity, MessageEntity, PersonEntity } from './entities.ts'
import { SECTIONS, createDirectory } from './model.ts'
import { Rail, type ExternalSourcesInfo } from './Rail.tsx'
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
  readonly externalSources?: ExternalSourcesInfo | undefined
}

/**
 * Reuse {@link Rail} inside `ui-sidebar`'s in-place level-2 `sidebar.panel.view` slot.
 * Tracks mount count on `railState` so {@link MessagesPage} suppresses its internal rail while this view is open.
 * @param props - shared container hooks, active panel info, navigation callback, and translate.
 * @returns the embedded conversation rail.
 */
export function MessagesSidebarView({
  t, self, activePanelId, panelId, dismissDrawer, useGroups, useMessages, usePeople,
  useRailState, railState, onOpenChannel, externalSources,
}: MessagesSidebarViewProps) {
  const groupsView = useGroups(view => view)
  const messagesView = useMessages(view => view)
  const peopleView = usePeople(view => view)
  const selectedChannelId = useRailState(state => state.selectedChannelId)
  const [query, setQuery] = useState('')
  const searchRef = useRef<HTMLInputElement>(null)
  useEffect(() => railState.mountSidebarView(), [railState])
  useEffect(() => {
    if (activePanelId === panelId) return undefined
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.isComposing || event.repeat) return
      if (!(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey) return
      if (event.code !== 'KeyN') return
      if (document.querySelector('[role="dialog"], [role="menu"], [role="listbox"]') !== null) return
      event.preventDefault()
      railState.setNewSheetOpen(true)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => { window.removeEventListener('keydown', onKeyDown) }
  }, [activePanelId, panelId, railState])
  const dir = useMemo(() => createDirectory(peopleView.items), [peopleView.items])
  const effectiveSelf = useMemo(
    () => peopleView.items.find(person => person.self)?.id ?? self,
    [peopleView.items, self],
  )
  const groups = useMemo(() => groupsView.items.filter(group => !group.trashed), [groupsView.items])
  const lastByConv = useMemo(() => {
    const out = new Map<string, MessageEntity>()
    for (const message of messagesView.items) {
      if (message.replyTo !== undefined) continue
      const seen = out.get(message.conv)
      if (seen === undefined || seen.at < message.at) out.set(message.conv, message)
    }
    return out
  }, [messagesView.items])
  const activeGroupId = useMemo(() => {
    if (activePanelId !== panelId) return ''
    return groups.find(group => group.id === selectedChannelId)?.id
      ?? SECTIONS.flatMap(section => groups.filter(group => group.sec === section))[0]?.id
      ?? ''
  }, [activePanelId, panelId, groups, selectedChannelId])
  return (
    <Rail
      t={t}
      dir={dir}
      self={effectiveSelf}
      groups={groups}
      lastByConv={lastByConv}
      selected={activeGroupId}
      onSelect={(id) => {
        onOpenChannel(id)
        dismissDrawer?.()
      }}
      onNew={() => { railState.setNewSheetOpen(true) }}
      query={query}
      onQuery={setQuery}
      collapsed={false}
      onToggle={() => {}}
      hideToggle
      embedded
      externalSources={externalSources}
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
  const dir = useMemo(() => createDirectory(peopleView.items), [peopleView.items])
  const effectiveSelf = useMemo(
    () => peopleView.items.find(person => person.self)?.id ?? self,
    [peopleView.items, self],
  )
  const groups = useMemo(() => groupsView.items.filter(group => !group.trashed), [groupsView.items])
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
