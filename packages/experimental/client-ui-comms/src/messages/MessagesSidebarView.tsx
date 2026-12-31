/** In-place level-2 Messages rail, unread badge, and shared new-message dialog overlay. */

import { useEffect, useMemo, useState } from 'react'
import type { PropsRenderSlots } from '@moonweaveai/orsus-client-ui-slots'
import type {} from '@moonweaveai/orsus-client-ui-conversation/client'
import type {} from './sidebar-slot.ts'
import { isComposingKey, kit, popupSelector } from '@moonweaveai/orsus-client-ui-primitives'
import type { MainPanelId } from '@moonweaveai/orsus-client-ui-layout/client'
import type { ActFn, ActInput, ActOutcome, MessagesT, UndoHandle, UseKindView } from './types.ts'
import type { GroupEntity, MessageEntity, PersonEntity } from './entities.ts'
import type { InboxEntity } from '../kinds.ts'
import { defaultConversation, hasLeft, visibleMessages } from './model.ts'
import { isSpaceViewer } from '@moonweaveai/orsus-experimental-client-workspace-store/client'
import { needTitlesOf } from './MessagesPage.tsx'
import type { ApprovalCards } from '../shared/approval-cards.ts'
import { useMessagesContext } from './use-messages-context.ts'
import { failureText } from './failure.ts'
import { Rail } from './Rail.tsx'
import { NewSheet } from './NewSheet.tsx'
import type { MessagesRailSnapshot, MessagesRailState } from './rail-state.ts'

/** Props of {@link MessagesSidebarView}. */
export interface MessagesSidebarViewProps extends Partial<PropsRenderSlots<'messages.row.badge' | 'messages.sidebar.footer'>> {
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
  /** Whether this window acts as no member of a Space, so no conversation ever arrives. */
  readonly useUnbound?: (<T>(select: (unbound: boolean) => T) => T) | undefined
  readonly onOpenChannel: (channelId: string) => void
  /** Inbox items, for the preview of a direct message that needs the viewer. */
  readonly useInbox?: UseKindView<InboxEntity> | undefined
  /** Words a workspace action an agent asks for, for that preview. */
  readonly cards?: ApprovalCards | undefined
  readonly act: ActFn
  /** Reload conversations after an initial load failure. */
  readonly reload?: (() => void) | undefined
}

/**
 * Render the conversation list in the global sidebar. The Messages page owns the
 * new-message shortcut while active, and this view handles it on other panels.
 * @param props - shared container hooks, active panel info, navigation callback, and translate.
 * @returns the embedded conversation rail.
 */
export function MessagesSidebarView({
  t, self, activePanelId, panelId, dismissDrawer, useGroups, useMessages, usePeople,
  useRailState, railState, useUnbound, onOpenChannel, useInbox, act, reload, renderSlot, cards,
}: MessagesSidebarViewProps) {
  const groupsView = useGroups(view => view)
  const messagesView = useMessages(view => view)
  const peopleView = usePeople(view => view)
  const selectedChannelId = useRailState(state => state.selectedChannelId)
  const unbound = useUnbound?.(value => value) === true
  const viewer = isSpaceViewer(peopleView.items) || unbound
  const [query, setQuery] = useState('')
  const [pinError, setPinError] = useState('')
  const toast = kit.useLabToast()
  useEffect(() => {
    if (activePanelId === panelId) return undefined
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || isComposingKey(event) || event.repeat) return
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
    for (const message of visibleMessages(messagesView.items, groups)) {
      if (message.replyTo !== undefined) continue
      const seen = out.get(message.conv)
      if (seen === undefined || seen.at < message.at) out.set(message.conv, message)
    }
    return out
  }, [messagesView.items, groups])
  const inboxItems = useInbox === undefined ? [] : useInbox(view => view.items)
  const needTitles = useMemo(() => needTitlesOf(inboxItems, cards?.words), [inboxItems, cards?.words])
  const activeGroupId = useMemo(() => {
    if (activePanelId !== panelId) return ''
    if (selectedChannelId !== '') return listed.find(group => group.id === selectedChannelId)?.id ?? ''
    return defaultConversation(listed, lastByConv)?.id ?? ''
  }, [activePanelId, panelId, listed, selectedChannelId, lastByConv])
  /** Run the steps of one removal and offer to take all of them back. */
  const remove = async (steps: readonly (readonly [string, ActInput])[], done: string): Promise<void> => {
    setPinError('')
    const undos: UndoHandle[] = []
    for (const [name, input] of steps) {
      const result = await act(name, input)
      if (!result.ok) { setPinError(failureText(t, result)); break }
      if (result.undo !== undefined) undos.push(result.undo)
    }
    if (undos.length === 0) return
    toast({
      v: 'success',
      title: done,
      action: t('undo'),
      onAction: () => {
        void (async () => {
          for (const undo of [...undos].reverse()) {
            const result = await undo.undo()
            if (!result.ok) setPinError(failureText(t, result))
          }
        })()
      },
    })
  }
  return (
    <Rail
      t={t}
      pending={unbound || groupsView.status === 'ready' || groupsView.items.length > 0 ? undefined : groupsView.status === 'error' ? 'failed' : 'loading'}
      onRetry={reload}
      badge={renderSlot === undefined ? undefined : channelId => renderSlot('messages.row.badge', { channelId })}
      footer={renderSlot?.('messages.sidebar.footer', { dismissDrawer })}
      dir={dir}
      self={effectiveSelf}
      groups={listed}
      lastByConv={lastByConv}
      selected={activeGroupId}
      needTitles={needTitles}
      pinError={pinError}
      onDismissPinError={() => { setPinError('') }}
      onTogglePin={viewer ? undefined : (group) => {
        setPinError('')
        void act('setGroupPreference', { id: group.id, pinned: group.sec !== 'pinned' }).then((result) => {
          if (!result.ok) setPinError(failureText(t, result))
        }, () => { setPinError(t('cannotReachTheWorkspaceTry')) })
      }}
      onClear={viewer ? undefined : (group) => {
        const through = lastByConv.get(group.id)
        if (through !== undefined) void remove([['clearGroupHistory', { id: group.id, through: through.id }]], t('historyCleared'))
      }}
      onDelete={viewer ? undefined : (group) => {
        if (group.kind === 'group' && group.by === effectiveSelf) {
          void remove([['deleteGroup', { id: group.id }]], t('conversationDeleted'))
          return
        }
        const through = lastByConv.get(group.id)
        void remove([
          ...(through === undefined ? [] : [['clearGroupHistory', { id: group.id, through: through.id }] as const]),
          ['setGroupPreference', { id: group.id, hidden: true }],
        ], t('conversationDeleted'))
      }}
      onSelect={(id) => {
        onOpenChannel(id)
        dismissDrawer?.()
      }}
      onNew={viewer ? undefined : () => { dismissDrawer?.(); railState.setNewSheetOpen(true) }}
      query={query}
      onQuery={setQuery}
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
