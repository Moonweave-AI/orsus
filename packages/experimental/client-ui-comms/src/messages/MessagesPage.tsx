import type { PropsRenderSlots } from '@moonweaveai/orsus-client-ui-slots'
import type { CliMentionRow } from '@moonweaveai/orsus-client-ui-conversation/client'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ErrorBar,
  IconChevronDownOutlineRegular, IconPlusOutlineRegular, Toast, isComposingKey, kit, popupSelector, toolDisplayName,
} from '@moonweaveai/orsus-client-ui-primitives'
import { Button, EmptyState, ErrorState, Skeleton } from './ui.ts'
import type { ActFn, ActInput, ActOutcome, MessagesT, UndoHandle, UseKindView } from './types.ts'
import type { CommsMessagesKey } from './locales.ts'
import type { GroupEntity, MessageEntity, PersonEntity } from './entities.ts'
import type { AllowanceEntity, GroupFloorQueue, InboxEntity, SessionEntity } from '../kinds.ts'
import type { SessionPluginItem } from '../session/container.ts'
import type { UnifiedPermissionMode } from '../session/GrantsPopover.tsx'
import type { SessionTranslate } from '../session/translate.ts'
import type { ApprovalCards } from '../shared/approval-cards.ts'
import { isSpaceViewer } from '@moonweaveai/orsus-experimental-client-workspace-store/client'
import { ChannelApprovalBar } from './ChannelApprovalBar.tsx'
import { ChannelPermissionsMenu } from './ChannelPermissionsMenu.tsx'
import { SECTIONS, visibleMessages, defaultConversation, dmPeer, hasLeft, repliesOf, topLevel, isOpenHandoff, inSection } from './model.ts'
import { useMessagesContext } from './use-messages-context.ts'
import { messageText, turnNoticeCause, turnNoticeText } from './notice.ts'
import { classifyRawErrorKind, failureCause, redactCause } from './failure.ts'
import { parseMessagesRoute, writeConversationHash } from './route.ts'
import { ConversationsButton, ThreadBody, ThreadComposer, ThreadHeader, UnreachableBar, conversationScope, failureText } from './Thread.tsx'
import { OutboxList, useOutbox } from './outbox.tsx'
import { RoundBar } from './RoundBar.tsx'
import { ConvFace } from './Faces.tsx'
import { Details, type DetailsProps } from './Details.tsx'
import { NewSheet } from './NewSheet.tsx'
import type { MessagesRailSnapshot, MessagesRailState } from './rail-state.ts'
import {
  AddMember, GroupSettings, LeadDialog, LeaveDialog, RemoveDialog, SearchBar, type GroupChanges,
} from './Flows.tsx'
import { ThreadPanel } from './Msgx.tsx'
import type { ActivityEntry } from '@moonweaveai/orsus-experimental-workspace-domain/types'
import { AttachmentReader, type ReadAttachment } from './Attachments.tsx'
import { ForwardDialog, TaskDialog } from './MessageDialogs.tsx'
import type { FileRow, NamedEntity } from './container.ts'
import type { ConversationSessionRequest } from '../client/conversation-session.ts'
import css from './Messages.module.css'

/** Props of {@link MessagesPage}. */
export interface MessagesPageProps extends Partial<PropsRenderSlots<'messages.composer.worker'>> {
  /** Renderer-bound hook over the `project` kind view, for the task dialog. */
  readonly useProjects?: UseKindView<NamedEntity> | undefined
  /** Renderer-bound hook over the `file` kind view, for the reference picker. */
  readonly useFiles?: UseKindView<FileRow> | undefined
  /** Reads a group's change log for its settings dialog. */
  readonly loadActivity?: ((groupId: string) => Promise<readonly ActivityEntry[] | undefined>) | undefined
  readonly t: MessagesT
  /** Person id of the viewing member. */
  readonly self: string
  /** Renderer-bound hook over the `group` kind view. */
  readonly useGroups: UseKindView<GroupEntity>
  /** Renderer-bound hook over the `message` kind view. */
  readonly useMessages: UseKindView<MessageEntity>
  /** Renderer-bound hook over the `person` kind view. */
  readonly usePeople: UseKindView<PersonEntity>
  /** Renderer-bound hook over the lost-connection state. */
  readonly useOffline?: (<S>(selector: (offline: boolean) => S) => S) | undefined
  /** Optional renderer-bound hook over the `inbox` kind view for inline channel approvals. */
  readonly useInbox?: UseKindView<InboxEntity> | undefined
  /** Optional renderer-bound hook over the `allowance` kind view for unified channel permission popovers. */
  readonly useAllowances?: (<T>(select: (items: readonly AllowanceEntity[]) => T) => T) | undefined
  /** Optional renderer-bound hook over installed Customize plugins for unified channel permission popovers. */
  readonly usePlugins?: (<T>(select: (items: readonly SessionPluginItem[]) => T) => T) | undefined
  /** Optional renderer-bound hook over cached work sessions for session-scoped channel allowances. */
  readonly useWorkSessions?: UseKindView<SessionEntity> | undefined
  /** Optional renderer-bound hook reading the active Space default autonomy stance (`ask` | `auto` | `full`). */
  readonly useSpaceDefaultAutonomy?: (<T>(select: (mode: UnifiedPermissionMode | undefined) => T) => T) | undefined
  /** Optional Session namespace translator passed to the unified GrantsPopover. */
  readonly sessionT?: SessionTranslate | undefined
  /** Optional navigation callback to open Org & Agents permissions for the chosen agent. */
  readonly onOpenAgentPermissions?: ((agentId?: string) => void) | undefined
  /** Optional navigation callback to jump to a user-visible Work Session at an optional turn sequence. */
  readonly onOpenWorkSession?: ((sessionId: string, options?: { readonly turnSeq?: number }) => void) | undefined
  /** Opens the conversation's work session with an agent; false when none could be opened. */
  readonly startWorkSession?: ((request: ConversationSessionRequest) => Promise<boolean>) | undefined
  /** Opens a surface of a direct message peer's own computer; absent when the Environment tab is not installed. */
  readonly openComputer?: DetailsProps['openComputer']
  /** Optional handler opening a local file path referenced inside Comms Markdown. */
  readonly onOpenLocalFile?: ((path: string) => void) | undefined
  /** Subscribe to an external request to open a specific channel id (and optional message anchor). */
  readonly onFocusChannel?: (
    (listener: (channelId: string, options?: { readonly messageId?: string | undefined }) => void) => () => void
  ) | undefined
  /** Run a workspace action by name. */
  readonly act: ActFn
  /** Reload the kinds after a failed load. */
  readonly reload: () => void
  /** Opens the WeChat and QQ bridge configuration. */
  readonly onConfigureSources?: (() => void) | undefined
  /** Opens the WeChat page, when it is installed. */
  readonly onOpenWeChat?: (() => void) | undefined
  /** Renderer-bound hook over the URL fragment, for `#/messages/open/<id>` and the other sub-routes. */
  readonly useHash?: (<T>(select: (hash: string) => T) => T) | undefined
  /** Renderer-bound hook over the CLI agents the composer's `@` list offers. */
  readonly useCliMentions?: (<T>(select: (rows: readonly CliMentionRow[]) => T) => T) | undefined
  /** Exact-change cards of sensitive calls in the channel approval bar. */
  readonly cards?: ApprovalCards | undefined
  /** Opens the conversation list in the global sidebar. */
  readonly onOpenConversations?: (() => void) | undefined
  /** Optional shared rail state hook when mounted alongside `MessagesSidebarView`. */
  readonly useRailState?: (<T>(select: (state: MessagesRailSnapshot) => T) => T) | undefined
  /** Optional shared rail state controller coordinating single `NewSheet` and active selection. */
  readonly railState?: MessagesRailState | undefined
}

type Dialog =
  | { readonly kind: 'forward'; readonly id: string }
  | { readonly kind: 'task'; readonly id: string }
  | { readonly kind: 'lead'; readonly initial: string }
  | { readonly kind: 'remove'; readonly who: string }
  | { readonly kind: 'leave' }
  | { readonly kind: 'settings' }
  | { readonly kind: 'invite' }
  | { readonly kind: 'search' }

const DETAILS_MIN = 260
const DETAILS_MAX = 520

function LoadingShell({ t }: { readonly t: MessagesT }) {
  return (
    <div className={css.ms} aria-busy="true" role="status" aria-label={t('loadingMessages')}>
      <div className={css.thread}>
        <div className={css.th}>
          <Skeleton width={36} height={36} radius={11} delayMs={0} />
          <span className={`${css.col} ${css.gap1}`}><Skeleton width={160} height={14} delayMs={0} /><Skeleton width={280} height={10} delayMs={0} /></span>
        </div>
        <div className={css.scroll}>
          <div className={css.chat}>
            {[0, 1].map(index => (
              <div className={css.msg} key={index}>
                <Skeleton width={28} height={28} radius={9} delayMs={0} />
                <span className={`${css.msgBody}`}>
                  <span className={css.msgMeta}><Skeleton width={110} height={12} delayMs={0} /></span>
                  <Skeleton width="92%" height={14} delayMs={0} />
                  <Skeleton width="70%" height={14} delayMs={0} />
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}

/** Title of the first open Inbox item of each agent, for the rail preview of a direct message that needs the viewer. */
export function needTitlesOf(items: readonly InboxEntity[], words?: ApprovalCards['words']): ReadonlyMap<string, string> {
  const out = new Map<string, string>()
  for (const item of items) {
    if (item.status === 'open' && item.kind !== 'info' && !out.has(item.agent)) {
      // The Host titles a gated tool call `Approve <wire name>`; the reader sees the tool's name in their language.
      const gated = item.toolCall !== undefined && item.title === `Approve ${item.toolCall.toolName}`
      out.set(item.agent, item.request !== undefined && words !== undefined
        ? words(item.request).title
        : gated ? toolDisplayName(item.toolCall.toolName) : item.title)
    }
  }
  return out
}

/**
 * The Messages page hosts the open thread, composer, details panel and group dialogs.
 * It renders the Loading, Error, Empty, and Data states of the `group` kind.
 * @param props - translate, viewer, kind hooks and action callbacks.
 * @returns the page.
 */
export function MessagesPage({
  renderSlot,
  t, self, useGroups, useMessages, usePeople, useOffline, useInbox, useAllowances, usePlugins, useWorkSessions, useSpaceDefaultAutonomy,
  sessionT, onOpenAgentPermissions, onOpenWorkSession, startWorkSession, openComputer, onOpenLocalFile,
  onFocusChannel, act, reload, onConfigureSources, onOpenWeChat, cards,
  onOpenConversations, useRailState, railState, useHash, loadActivity, useProjects, useFiles, useCliMentions,
}: MessagesPageProps) {
  const groupsView = useGroups(view => view)
  const offline = useOffline?.(value => value) === true
  const messagesView = useMessages(view => view)
  const peopleView = usePeople(view => view)
  const inboxItems = useInbox === undefined ? [] : useInbox(view => view.items)
  const allowances = useAllowances === undefined ? [] : useAllowances(items => items)
  const plugins = usePlugins === undefined ? [] : usePlugins(items => items)
  const workSessions = useWorkSessions === undefined ? [] : useWorkSessions(view => view.items)
  const spaceDefaultAutonomy = useSpaceDefaultAutonomy === undefined ? undefined : useSpaceDefaultAutonomy(mode => mode)
  const hash = useHash === undefined ? '' : useHash(value => value)
  const cliAgents = useCliMentions?.(rows => rows)
  const projects = useProjects === undefined ? [] : useProjects(view => view.items)
  const workspaceFiles = useFiles === undefined ? [] : useFiles(view => view.items)
  const [createdTask, setCreatedTask] = useState<string>()
  const route = useMemo(() => parseMessagesRoute(hash), [hash])
  const agentNames = useMemo(
    () => new Map(peopleView.items.map(person => [person.id, person.name] as const)),
    [peopleView.items],
  )
  const hasSharedSelection = useRailState !== undefined
  const sharedSelectedChannelId = hasSharedSelection ? useRailState(state => state.selectedChannelId) : undefined
  const [localSel, setLocalSel] = useState(() => railState?.getSnapshot().selectedChannelId ?? '')
  const sel = sharedSelectedChannelId ?? localSel
  // A viewer's every change is refused by the Host.
  const viewer = isSpaceViewer(peopleView.items)
  const openNewSheet = useCallback((): void => {
    if (viewer) return
    if (railState !== undefined) railState.setNewSheetOpen(true)
    else setSheet(true)
  }, [railState, viewer])
  const [pendingAnchor, setPendingAnchor] = useState<{ readonly channelId: string; readonly messageId: string } | null>(null)
  const pendingAnchorRef = useRef<{ readonly channelId: string; readonly messageId: string } | null>(null)
  const [highlightedMessageId, setHighlightedMessageId] = useState<string | undefined>(undefined)
  const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const [showScrollToLatest, setShowScrollToLatest] = useState(false)
  useEffect(() => onFocusChannel?.((channelId, options) => {
    railState?.setSelectedChannelId(channelId)
    if (!hasSharedSelection) setLocalSel(channelId)
    setDialog(undefined)
    const messageId = options?.messageId?.trim()
    if (messageId !== undefined && messageId !== '') {
      const nextAnchor = { channelId, messageId }
      pendingAnchorRef.current = nextAnchor
      stickToBottomRef.current = false
      setPendingAnchor(nextAnchor)
    } else {
      pendingAnchorRef.current = null
      setPendingAnchor(null)
    }
  }), [onFocusChannel, railState, hasSharedSelection])
  useEffect(() => () => {
    if (highlightTimerRef.current !== undefined) clearTimeout(highlightTimerRef.current)
    dragCleanupRef.current?.()
  }, [])
  const dragCleanupRef = useRef<(() => void) | undefined>(undefined)
  const [details, setDetails] = useState(false)
  const [sheet, setSheet] = useState(false)
  const [editing, setEditing] = useState<string | undefined>(undefined)
  const [threadOf, setThreadOf] = useState<string | undefined>(undefined)
  const threadOpenerRef = useRef<HTMLElement | null>(null)
  const openThread = useCallback((id: string): void => {
    threadOpenerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    setThreadOf(id)
  }, [])
  const closeThread = useCallback((): void => {
    setThreadOf(undefined)
    const opener = threadOpenerRef.current
    threadOpenerRef.current = null
    if (opener !== null && opener.isConnected) queueMicrotask(() => { opener.focus() })
  }, [])
  const [dialog, setDialog] = useState<Dialog | undefined>(undefined)
  const [notice, setNotice] = useState('')
  const [noticeCause, setNoticeCause] = useState({ of: '', text: '' })
  // Text waiting for the composer of the conversation it was taken from; that composer consumes it once.
  const [draftPrompt, setDraftPrompt] = useState<
    { readonly conv: string; readonly text: string; readonly nonce: number; readonly append?: boolean } | null
  >(null)
  const draftPromptNonceRef = useRef(0)
  const liveConvRef = useRef('')
  // Bypasses `run`: a failed read is reported on its card, and reading a file ends no offered undo.
  const readAttachment = useCallback<ReadAttachment>((id, attachment) => act('readAttachment', { id, attachment }), [act])
  const consumeDraftPrompt = useCallback((): void => { setDraftPrompt(null) }, [])
  const quote = useCallback((text: string): void => {
    draftPromptNonceRef.current += 1
    const quoted = text.split('\n').map(line => `> ${line}`).join('\n')
    setDraftPrompt({ conv: liveConvRef.current, text: quoted, nonce: draftPromptNonceRef.current, append: true })
  }, [])
  const handleActionPrompt = useCallback((prompt: string): void => {
    const trimmed = prompt.trim()
    if (trimmed === '') return
    draftPromptNonceRef.current += 1
    setDraftPrompt({ conv: liveConvRef.current, text: trimmed, nonce: draftPromptNonceRef.current })
  }, [])
  const [width, setWidth] = useState(296)
  const root = useRef<HTMLDivElement>(null)
  const restoreAddFocus = useRef(false)
  /** Undo of the last member removal, offered in a toast. */
  const [removed, setRemoved] = useState<{ readonly text: CommsMessagesKey; readonly undo: UndoHandle }>()
  // Messages picked for deletion, and the conversation they belong to; absent outside selection.
  const [picked, setPicked] = useState<{ readonly conv: string; readonly ids: ReadonlySet<string> }>()
  /** Counts the actions started here, so a removal answered after a later action offers no Undo. */
  const started = useRef(0)
  useEffect(() => {
    if (dialog?.kind === 'invite' || !restoreAddFocus.current) return
    restoreAddFocus.current = false
    root.current?.querySelector<HTMLButtonElement>('[data-add-member] button')?.focus({ preventScroll: true })
  }, [dialog])

  const { dir, effectiveSelf, groups } = useMessagesContext(peopleView.items, groupsView.items, self, cliAgents)
  // A forwarded copy shows the original's text behind a marker, or says the original is gone.
  const all = useMemo(() => visibleMessages(messagesView.items, groups).map((message) => {
    if (message.forwardedFrom !== undefined) {
      return { ...message, text: message.originalDeleted === true ? t('originalDeleted') : t('forwardedText', { text: message.text }) }
    }
    if (message.notice !== undefined) return { ...message, text: messageText(t, message) }
    const text = dir.human(message.from) ? message.text : turnNoticeText(t, message.text)
    if (text === message.text) return message
    const cause = turnNoticeCause(message.text)
    return { ...message, text, ...(cause === undefined ? {} : { cause }) }
  }), [messagesView.items, groups, t, dir])
  const lastByConv = useMemo(() => {
    const out = new Map<string, MessageEntity>()
    for (const message of all) {
      if (message.replyTo !== undefined) continue
      const seen = out.get(message.conv)
      if (seen === undefined || seen.at < message.at) out.set(message.conv, message)
    }
    return out
  }, [all])
  const needTitles = useMemo(() => needTitlesOf(inboxItems, cards?.words), [inboxItems, cards?.words])
  const requested = route.sub === 'open' && route.id !== '' ? route.id : undefined
  // A group the viewer left is not listed; it stays readable while open or named by the URL.
  const listed = useMemo(() => groups.filter(group => !hasLeft(group, effectiveSelf)), [groups, effectiveSelf])
  // A conversation named by the URL is shown or reported missing, never replaced by another one.
  const live = requested !== undefined
    ? groups.find(group => group.id === requested)
    : groups.find(group => group.id === sel) ?? defaultConversation(listed, lastByConv)
  const missing = requested !== undefined && live === undefined
  liveConvRef.current = live?.id ?? ''
  // What was opened or picked up in one conversation does not follow the member into another.
  useEffect(() => {
    setDraftPrompt(current => current === null || current.conv === liveConvRef.current ? current : null)
    setThreadOf(undefined)
    setEditing(undefined)
  }, [live?.id])
  const left = live !== undefined && hasLeft(live, effectiveSelf)
  const readOnlyHere = viewer || left
  // The default is chosen by message recency, so it is stored only after the messages arrive.
  const messagesPending = (messagesView.status === 'idle' || messagesView.status === 'loading') && all.length === 0
  useEffect(() => {
    const id = requested ?? (messagesPending ? undefined : live?.id)
    if (id === undefined || id === sel) return
    railState?.setSelectedChannelId(id)
    if (!hasSharedSelection) setLocalSel(id)
  }, [requested, live?.id, messagesPending])
  const messages = useMemo(() => (live === undefined ? [] : topLevel(all, live.id)), [all, live])
  const threadRef = useRef(messages)
  threadRef.current = messages
  const outbox = useOutbox(all, effectiveSelf, offline)
  const latestConvMessage = useMemo(() => {
    if (live === undefined) return undefined
    let latest: MessageEntity | undefined
    for (const message of all) {
      if (message.conv !== live.id) continue
      if (latest === undefined || message.at > latest.at || (message.at === latest.at && message.id.localeCompare(latest.id) > 0)) {
        latest = message
      }
    }
    return latest
  }, [all, live])
  const markedReadRef = useRef<Map<string, string>>(new Map())
  useEffect(() => {
    if (live === undefined || left || messagesPending || latestConvMessage === undefined) return
    if (live.unread <= 0) {
      markedReadRef.current.delete(live.id)
      return
    }
    const marker = latestConvMessage.id
    if (markedReadRef.current.get(live.id) === marker) return
    markedReadRef.current.set(live.id, marker)
    void Promise.resolve(act('markGroupRead', {
      id: live.id,
      through: marker,
    })).then((outcome) => {
      if (!outcome.ok && markedReadRef.current.get(live.id) === marker) {
        markedReadRef.current.delete(live.id)
      }
    }, () => {
      if (markedReadRef.current.get(live.id) === marker) markedReadRef.current.delete(live.id)
    })
  }, [act, live?.id, live?.unread, latestConvMessage?.id, left, messagesPending])
  const liveStreamStamp = useMemo(
    () => (live?.liveActivities ?? []).map(item => `${item.agentId}:${item.updatedAt}`).join(','),
    [live?.liveActivities],
  )
  const stickToBottomRef = useRef(true)
  const lastConvIdRef = useRef<string | undefined>(undefined)
  const flashHighlightedMessage = useCallback((messageId: string): void => {
    if (highlightTimerRef.current !== undefined) clearTimeout(highlightTimerRef.current)
    setHighlightedMessageId(messageId)
    highlightTimerRef.current = setTimeout(() => {
      setHighlightedMessageId(current => (current === messageId ? undefined : current))
    }, 1800)
  }, [])
  const jumpToMessage = useCallback((messageId: string): boolean => {
    const escaped = typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
      ? CSS.escape(messageId)
      : messageId.replace(/["\\]/gu, '\\$&')
    const el = root.current?.querySelector<HTMLElement>(`[data-mid="${escaped}"]`)
    // A message of a long thread may not be drawn; highlighting it draws it and brings it into view.
    if ((el === null || el === undefined) && !threadRef.current.some(message => message.id === messageId)) return false
    stickToBottomRef.current = false
    if (typeof el?.scrollIntoView === 'function') {
      el.scrollIntoView({ block: 'center', behavior: 'smooth' })
    }
    flashHighlightedMessage(messageId)
    return true
  }, [flashHighlightedMessage])
  const scrollToLatest = useCallback((): void => {
    const el = root.current?.querySelector<HTMLElement>('[data-thread-scroll]')
    if (el === null || el === undefined) return
    stickToBottomRef.current = true
    setShowScrollToLatest(false)
    // A long way is jumped: rows drawn on the way would change the height under a smooth scroll and stop it.
    const far = el.scrollHeight - el.scrollTop > 3 * el.clientHeight && el.clientHeight > 0
    if (!far && typeof el.scrollTo === 'function') {
      el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
    } else {
      el.scrollTop = el.scrollHeight
    }
  }, [])
  useEffect(() => {
    const el = root.current?.querySelector<HTMLElement>('[data-thread-scroll]')
    if (el === null || el === undefined) return undefined
    const onScroll = (): void => {
      const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight
      const atBottom = distFromBottom <= 80
      stickToBottomRef.current = atBottom
      setShowScrollToLatest(!atBottom && el.scrollHeight > el.clientHeight + 80)
    }
    onScroll()
    el.addEventListener('scroll', onScroll, { passive: true })
    // Rendered text, a limit banner or a taller composer moves the newest content out of view without a new message.
    const watch = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(() => {
      if (stickToBottomRef.current) el.scrollTop = el.scrollHeight
    })
    watch?.observe(el)
    if (el.firstElementChild !== null) watch?.observe(el.firstElementChild)
    return () => { el.removeEventListener('scroll', onScroll); watch?.disconnect() }
  }, [live?.id])
  useEffect(() => {
    const el = root.current?.querySelector<HTMLElement>('[data-thread-scroll]')
    if (el === null || el === undefined) return
    const activeAnchor = pendingAnchorRef.current
    if (activeAnchor !== null && activeAnchor.channelId === live?.id) {
      lastConvIdRef.current = live.id
      stickToBottomRef.current = false
      return
    }
    if (live?.id !== lastConvIdRef.current) {
      lastConvIdRef.current = live?.id
      stickToBottomRef.current = true
      setShowScrollToLatest(false)
      el.scrollTop = el.scrollHeight
      return
    }
    if (stickToBottomRef.current) el.scrollTop = el.scrollHeight
  }, [live?.id, messages.length, liveStreamStamp, live?.activeWave?.updatedAt])
  useEffect(() => {
    if (pendingAnchor === null || live?.id !== pendingAnchor.channelId) return
    if (jumpToMessage(pendingAnchor.messageId)) {
      pendingAnchorRef.current = null
      setPendingAnchor(null)
    }
  }, [pendingAnchor, live?.id, messages, jumpToMessage])
  const keydownStateRef = useRef({ act, live, t, viewer })
  keydownStateRef.current = { act, live, t, viewer }
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || isComposingKey(event) || event.repeat) return
      if (!(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey) return
      if (typeof event.getModifierState === 'function' && event.getModifierState('AltGraph')) return
      const key = event.key.toLowerCase()
      const current = keydownStateRef.current
      if (key === 'n') {
        if (current.viewer || document.querySelector(`[role="dialog"], ${popupSelector}`) !== null) return
        event.preventDefault()
        openNewSheet()
      }
      else if (key === 'f') {
        event.preventDefault()
        if (current.live !== undefined) {
          setDialog(prev => prev?.kind === 'search' ? undefined : { kind: 'search' })
        } else {
          onOpenConversations?.()
        }
      }
      else if (event.key === '.' && current.live !== undefined) {
        const active = (current.live.handoffs ?? []).filter(isOpenHandoff)
        if (active.length > 0) {
          event.preventDefault()
          const targetId = current.live.id
          void Promise.all(active.map(h => Promise.resolve(current.act('stopHandoff', { id: targetId, threadId: h.threadId })))).then((outcomes) => {
            const failed = outcomes.find(
              (outcome): outcome is Exclude<ActOutcome, { readonly ok: true }> => !outcome.ok,
            )
            if (failed !== undefined) setNotice(failureText(current.t, failed))
          })
        }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => { window.removeEventListener('keydown', onKey) }
  }, [openNewSheet, onOpenConversations])

  // Sub-routes open the same surfaces as their buttons, once per visit.
  const openedRoute = useRef('')
  useEffect(() => {
    if (route.sub === '') { openedRoute.current = ''; return }
    if (openedRoute.current === hash) return
    if (route.sub === 'new') { openedRoute.current = hash; openNewSheet(); return }
    if (live === undefined) return
    openedRoute.current = hash
    if (route.sub === 'search') setDialog({ kind: 'search' })
    else if (route.sub === 'details' || route.sub === 'pins') setDetails(true)
    else if (route.sub === 'members' && live.kind === 'group') { setDetails(true); setDialog({ kind: 'invite' }) }
    else if (route.sub === 'leave' && live.kind === 'group') { setDetails(true); setDialog({ kind: 'leave' }) }
    else if (route.sub === 'settings' && live.kind === 'group') setDialog({ kind: 'settings' })
  }, [hash, route.sub, live?.id, openNewSheet])
  const loading = (groupsView.status === 'idle' || groupsView.status === 'loading') && groupsView.items.length === 0
  if (loading) return <LoadingShell t={t} />
  if (groupsView.status === 'error' && groupsView.items.length === 0) {
    return (
      <div className={css.ms}>
        <div className={css.msFill}>
          <ErrorState illustration="offline" title={t('couldNotLoadMessages')}
            desc={t('theWorkspaceDidNotRespond')}
            retryLabel={t('retry')} onRetry={reload} />
        </div>
      </div>
    )
  }

  const deliveryFailureCause = (outcome: ActOutcome): string => {
    if (!outcome.ok) return ''
    const value = outcome.value as { readonly deliveries?: { readonly failures?: readonly Record<string, unknown>[] } } | null | undefined
    const first = value?.deliveries?.failures?.find(item => item['status'] === 'failed')
    const raw = first?.['detail'] ?? first?.['reason']
    return typeof raw === 'string' ? redactCause(raw) : ''
  }
  const deliveryFailureNotice = (outcome: ActOutcome): string => {
    if (!outcome.ok || outcome.value === null || typeof outcome.value !== 'object') return ''
    const deliveries = (outcome.value as { readonly deliveries?: unknown }).deliveries
    if (deliveries === null || typeof deliveries !== 'object') return ''
    const rec = deliveries as {
      readonly failed?: unknown
      readonly failures?: readonly {
        readonly name?: unknown
        readonly resident?: unknown
        readonly status?: unknown
        readonly reason?: unknown
        readonly detail?: unknown
      }[]
    }
    const first = (rec.failures ?? []).find(item => item.status === 'failed')
    if (first !== undefined) {
      const agentName = typeof first.name === 'string' && first.name.trim() !== ''
        ? first.name
        : typeof first.resident === 'string' ? dir.name(first.resident) : t('agent')
      const rawDetail = typeof first.detail === 'string' && first.detail.trim() !== ''
        ? first.detail.trim()
        : typeof first.reason === 'string' ? first.reason : ''
      if (rawDetail === '') return t('err.deliveryFailed')
      switch (classifyRawErrorKind(rawDetail)) {
        case 'too-long': return t('err.deliveryContextTooLong', { name: agentName })
        case 'model': return t('err.deliveryModelMissing', { name: agentName })
        case 'credential': return t('err.deliveryCredentialInvalid', { name: agentName })
        case 'quota': return t('err.deliveryQuotaExceeded', { name: agentName })
        case 'network': return t('err.deliveryNetworkFailed', { name: agentName })
        case 'busy':
        case undefined: return t('err.deliveryFailedForPlain', { name: agentName })
      }
    }
    if (typeof rec.failed === 'number' && rec.failed > 0) return t('err.deliveryFailed')
    return ''
  }
  const run = async (name: string, input: ActInput): Promise<ActOutcome> => {
    started.current += 1
    setRemoved(undefined)
    const outcome = await act(name, input)
    // An unreachable send is reported by the composer's retry bar.
    const sends = name === 'sendMessage' || name === 'replyMessage'
    let said: string
    if (!outcome.ok) said = sends && outcome.status === 'unavailable' ? '' : failureText(t, outcome)
    else said = sends ? deliveryFailureNotice(outcome) : ''
    setNotice(said)
    setNoticeCause({ of: said, text: outcome.ok ? deliveryFailureCause(outcome) : failureCause(outcome) })
    return outcome
  }
  const open = (id: string): void => {
    railState?.setSelectedChannelId(id)
    if (!hasSharedSelection) setLocalSel(id)
    setThreadOf(undefined)
    setEditing(undefined)
    setDialog(undefined)
    writeConversationHash(id)
  }
  const startSession = (conversation: string, agent: string, title: string, fresh?: boolean): void => {
    setNotice('')
    const failed = (): void => { setNotice(t('workSessionFailed')) }
    void startWorkSession?.({ conversation, agent, self: effectiveSelf, title, fresh })
      .then((opened) => { if (!opened) failed() }, failed)
  }
  /** The agent a work session about this conversation goes to: its lead, else its first agent member. */
  const agentOf = (group: GroupEntity): string | undefined =>
    [group.lead, ...group.members].find((id): id is string => id !== undefined && dir.person(id)?.kind === 'agent')
  const created = (outcome: ActOutcome): void => { if (outcome.ok && typeof outcome.value === 'string') open(outcome.value) }
  const sheetNode = railState === undefined && sheet && (
    <NewSheet t={t} dir={dir} self={effectiveSelf} groups={groups} onClose={() => { setSheet(false) }}
      onCreate={(to, name, outcome) => {
        setSheet(false)
        const recipients = [...new Set(to.filter(id => id !== '' && id !== effectiveSelf))]
        const first = recipients[0]
        if (recipients.length === 0) return
        if (recipients.length === 1 && first !== undefined) void run('createDM', { with: first }).then(created)
        else {
          const agent = recipients.find(id => !dir.human(id))
          const trimmedOutcome = outcome.trim()
          void run('createGroup', {
            name,
            members: recipients,
            ...(trimmedOutcome === '' ? {} : { outcome: trimmedOutcome }),
            ...(agent === undefined ? {} : { lead: agent }),
          }).then(created)
        }
      }} />
  )

  if (missing) {
    return (
      <div className={css.ms} ref={root}>
        <div className={css.msFill} role="status">
          <EmptyState illustration="missing" title={t('conversationNotFound')}
            body={t('conversationNotFoundBody')}
            action={<Button variant="primary" size="md" onClick={() => { window.location.hash = '#/messages'; onOpenConversations?.() }}>{t('backToMessages')}</Button>} />
        </div>
        {sheetNode}
      </div>
    )
  }

  if (live === undefined) {
    return (
      <div className={css.ms}>
        <div className={css.thread}>
          <header className={css.th} data-page-bar data-window-drag>
            <div className={css.thLead}>
              <ConversationsButton t={t} onOpenConversations={onOpenConversations} />
              <span className={css.ttl}>{t('messages')}</span>
            </div>
          </header>
          <div className={css.msFill}>
            <EmptyState illustration="messages" title={t('noConversationsYet')}
              body={t('messageOneAgentOrGroup')}
              action={viewer
                ? undefined
                : <Button variant="primary" size="md" icon={<IconPlusOutlineRegular size={16} />} onClick={openNewSheet}>{t('newMessage')}</Button>} />
          </div>
        </div>
        {sheetNode}
      </div>
    )
  }

  const pins = messages.filter(message => message.pinnedBy !== undefined && !message.deleted)
  const needing = live.kind === 'group'
    ? live.members.filter(id => !dir.human(id) && (needTitles.has(id) || (live.needs && live.attn === id)))
    : []
  const openNeed = (agent: string): void => {
    const dm = groups.find(group => group.kind === 'dm' && group.members.includes(agent))
    if (dm !== undefined) open(dm.id)
    else void run('createDM', { with: agent }).then(created)
  }
  const byId = (id: string): MessageEntity | undefined => all.find(message => message.id === id)
  const togglePin = (message: MessageEntity): void => { void run('pinMessage', { id: message.id, pinned: message.pinnedBy === undefined }) }
  const close = (): void => { setDialog(undefined) }
  const leave = (): void => { void run('leaveGroup', { id: live.id }).then(doneThen) }
  const deleteGroup = (): void => {
    void run('deleteGroup', { id: live.id }).then((outcome) => {
      doneThen(outcome)
      // The address still names the deleted group, which would read as a conversation that was not found.
      if (outcome.ok) window.location.hash = '#/messages'
    })
  }
  const removeMember = (person: string): void => {
    const removal = run('leaveGroup', { id: live.id, person })
    const own = started.current
    void removal.then((outcome) => {
      doneThen(outcome)
      if (outcome.ok && outcome.undo !== undefined && own === started.current) setRemoved({ text: 'removedFromGroup', undo: outcome.undo })
    })
  }
  const adding = dialog?.kind === 'invite'
  const backToGroup = (): void => { restoreAddFocus.current = true; close() }
  const doneThen = (outcome: ActOutcome): void => { if (outcome.ok) close() }
  /** Run a removal and offer to take it back for a few seconds. */
  const undoable = (name: string, input: ActInput, text: CommsMessagesKey): void => {
    void run(name, input).then((outcome) => { if (outcome.ok && outcome.undo !== undefined) setRemoved({ text, undo: outcome.undo }) })
  }
  // A session reference names a chat (`product:` id) or a work session entry.
  const openReference = onOpenWorkSession === undefined ? undefined : (id: string): void => {
    const sessionId = id.startsWith('product:') ? id.slice('product:'.length) : workSessions.find(item => item.id === id)?.sessionId
    if (sessionId === undefined) setNotice(t('workSessionFailed'))
    else onOpenWorkSession(sessionId)
  }
  const selection = picked?.conv === live.id ? picked.ids : undefined
  const pick = (id: string): void => {
    const ids = new Set(selection)
    if (!ids.delete(id)) ids.add(id)
    setPicked({ conv: live.id, ids })
  }
  const changes = (value: GroupChanges): void => {
    void (async () => {
      let ok = true
      if (value.name !== undefined) ok = (await run('renameGroup', { id: live.id, name: value.name })).ok
      if (ok && value.lead !== undefined) ok = (await run('setGroupLead', { id: live.id, lead: value.lead })).ok
      const settings = {
        ...(value.outcome === undefined ? {} : { outcome: value.outcome }),
        ...(value.replyMode === undefined ? {} : { replyMode: value.replyMode }),
        ...(value.maxHops === undefined ? {} : { maxHops: value.maxHops }),
      }
      if (ok && Object.keys(settings).length > 0) ok = (await run('updateGroup', { id: live.id, ...settings })).ok
      if (ok && value.muted !== undefined) ok = (await run('setGroupPreference', { id: live.id, muted: value.muted })).ok
      if (ok) close()
    })()
  }
  const dragStart = (event: React.PointerEvent): void => {
    event.preventDefault()
    dragCleanupRef.current?.()
    const x0 = event.clientX
    const w0 = width
    const move = (next: PointerEvent): void => { setWidth(Math.max(DETAILS_MIN, Math.min(DETAILS_MAX, w0 + (x0 - next.clientX)))) }
    const up = (): void => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', up)
      dragCleanupRef.current = undefined
    }
    dragCleanupRef.current = up
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', up)
  }
  // Details and a thread share one panel width and one grip.
  const grip = (label: string) => (
    <div className={css.rz} role="separator" aria-orientation="vertical" aria-label={label} tabIndex={0}
      onPointerDown={dragStart}
      onKeyDown={(event) => {
        if (event.key === 'ArrowLeft') { event.preventDefault(); setWidth(Math.min(DETAILS_MAX, width + 16)) }
        if (event.key === 'ArrowRight') { event.preventDefault(); setWidth(Math.max(DETAILS_MIN, width - 16)) }
      }} />
  )

  const sessionAgent = readOnlyHere || startWorkSession === undefined || live.readOnly ? undefined : agentOf(live)
  const openHandoffs = (live.handoffs ?? []).filter(isOpenHandoff)
  const peer = dmPeer(live, effectiveSelf)
  const liveName = peer === undefined ? live.name : dir.name(peer)
  const threadParent = threadOf === undefined ? undefined : byId(threadOf)
  const channelAgents = live.members
    .map(memberId => peopleView.items.find(person => person.id === memberId))
    .filter((person): person is PersonEntity => person !== undefined && person.kind === 'agent' && person.status !== 'retired')
  const permissionControl = viewer || sessionT === undefined || channelAgents.length === 0
    ? undefined
    : (
      <ChannelPermissionsMenu
        agents={channelAgents}
        allowances={allowances}
        plugins={plugins}
        act={act}
        t={t}
        sessionT={sessionT}
        defaultAutonomy={spaceDefaultAutonomy}
        channelId={live.id}
        workSessions={workSessions}
        onOpenAgentPermissions={onOpenAgentPermissions}
      />
    )
  // A Host that reports each agent gets one row per agent; a mission wave has only its queue to name.
  const round = live.floorQueue !== undefined && live.floorQueue.agents.length > 0 ? live.floorQueue : undefined
  const roundApprovals = round === undefined ? [] : inboxItems.filter(item => item.status === 'open'
    && (item.kind === 'approval' || item.kind === 'decision')
    && round.agents.some(agent => agent.phase === 'waiting-approval' && agent.resident === item.agent
      && (item.toolCall?.sessionId === agent.sessionId || item.channelId === live.id)))
    .sort((left, right) => left.at - right.at)
  const stopHandoffs = (): void => {
    for (const h of openHandoffs) void run('stopHandoff', { id: live.id, threadId: h.threadId })
  }
  const effectiveFloorQueue: Pick<GroupFloorQueue, 'speaking' | 'position' | 'total' | 'waiting'> | undefined = (() => {
    if (live.floorQueue !== undefined && (live.floorQueue.speaking !== undefined || live.floorQueue.waiting.length > 0)) {
      return live.floorQueue
    }
    const wave = live.activeWave
    if (wave === undefined || wave.status !== 'running') return undefined
    const agentSteps = wave.steps.filter(step => step.assigneeKind === 'agent')
    if (agentSteps.length < 2) return undefined
    const runningSteps = agentSteps.filter(step => step.status === 'running')
    const todoSteps = agentSteps.filter(step => step.status === 'todo')
    if (runningSteps.length !== 1 || todoSteps.length === 0) return undefined
    const activeStep = runningSteps[0]
    if (activeStep === undefined) return undefined
    const pos = agentSteps.indexOf(activeStep) + 1
    return {
      speaking: activeStep.assigneeId,
      position: pos > 0 ? pos : 1,
      total: agentSteps.length,
      waiting: todoSteps.map(step => step.assigneeId),
    }
  })()
  const floorWaitingNames = effectiveFloorQueue === undefined ? [] : effectiveFloorQueue.waiting.map(id => dir.name(id))
  return (
    <AttachmentReader.Provider value={readAttachment}>
      <div className={css.ms} ref={root}>
        <div className={css.main}>
          <ThreadHeader t={t} dir={dir} self={effectiveSelf} group={live} detailsOpen={details}
            onDetails={() => { if (adding) close(); setDetails(!details) }}
            pinned={pins.length} onPins={() => { setDetails(true) }}
            onEscalate={sessionAgent === undefined ? undefined : () => { startSession(live.id, sessionAgent, live.name) }}
            onSettings={!readOnlyHere && live.kind === 'group' && !live.readOnly ? () => { setDialog({ kind: 'settings' }) } : undefined}
            onOpenConversations={onOpenConversations} />
          <div className={css.paneRow}>
            <section className={css.thread} aria-label={liveName}>
              {dialog?.kind === 'search' && <SearchBar t={t} dir={dir} messages={messages} onJump={(id) => { jumpToMessage(id) }} onClose={close} />}
              {notice !== '' && (
                <ErrorBar onDismiss={() => { setNotice('') }}>
                  {notice}
                  {noticeCause.of === notice && noticeCause.text !== '' && (
                    <details className={css.cause}><summary>{t('turnNotice.cause')}</summary>{noticeCause.text}</details>
                  )}
                </ErrorBar>
              )}
              {createdTask !== undefined && (
                <div className={`${css.notice} ${css.bar}`} role="status">
                  <span className={css.grow}>{t('taskCreated')}</span>
                  <Button size="xs" variant="ghost" onClick={() => {
                    window.location.hash = `#/projects/task/${encodeURIComponent(createdTask)}`
                    setCreatedTask(undefined)
                  }}>{t('viewTask')}</Button>
                  <Button size="xs" variant="ghost" onClick={() => { setCreatedTask(undefined) }}>{t('close')}</Button>
                </div>
              )}
              <ThreadBody t={t} dir={dir} self={effectiveSelf} group={live} messages={messages} all={all} editing={editing}
                pending={messagesView.status === 'ready' || all.length > 0 ? undefined : messagesView.status === 'error' ? 'failed' : 'loading'}
                highlightedMessageId={highlightedMessageId} needing={needing} onOpenNeed={openNeed}
                {...(live.kind === 'dm' && live.needs && live.attn !== undefined
                  ? { directNeed: { agent: live.attn, title: needTitles.get(live.attn) } }
                  : {})}
                viewer={readOnlyHere}
                onReact={(id, emoji) => { void run('toggleReaction', { id, emoji }) }} onPin={togglePin}
                onQuote={quote} onEdit={setEditing}
                onForward={readOnlyHere ? undefined : (message) => { setDialog({ kind: 'forward', id: message.id }) }}
                onTask={readOnlyHere || live.readOnly ? undefined : (message) => { setDialog({ kind: 'task', id: message.id }) }}
                onStartSession={sessionAgent === undefined ? undefined : (message, fresh) => {
                  // An agent's message goes to its author.
                  const agent = dir.person(message.from)?.kind === 'agent' ? message.from : sessionAgent
                  startSession(live.id, agent, message.text.replace(/\n[\s\S]*/, '').slice(0, 80), fresh)
                }} onCancelEdit={() => { setEditing(undefined) }}
                onSaveEdit={(id, text) => { void run('editMessage', { id, text }).then((outcome) => { if (outcome.ok) setEditing(undefined) }) }}
                onDelete={(id) => { undoable('removeMessages', { ids: [id] }, 'messagesDeleted') }}
                selection={selection} onSelectMessage={pick} onRestore={(id) => { void run('restoreMessage', { id }) }}
                onThread={openThread}
                {...(readOnlyHere ? {} : {
                  onStopHandoff: (threadId: string) => { void run('stopHandoff', { id: live.id, threadId }) },
                  onAllowHandoffs: (threadId: string) => { void run('allowHandoffs', { id: live.id, threadId }) },
                })}
                onOpenWorkSession={onOpenWorkSession}
                onActionPrompt={handleActionPrompt}
                onOpenLocalFile={onOpenLocalFile}
                outbox={outbox}
                onOpenReference={openReference}
                onRespondCollabStep={readOnlyHere ? undefined : ({ waveId, stepId, verdict, note }) =>
                  run('respondCollabStep', {
                    waveId,
                    stepId,
                    verdict,
                    ...(note === undefined ? {} : { note }),
                  })} />
              {(offline || groupsView.status === 'error' || messagesView.status === 'error') && (
                <UnreachableBar t={t} name={liveName} onRetry={reload} />
              )}
              {left ? (
                <div className={`${css.notice} ${css.bar}`} role="status">
                  <span className={css.grow}>{t('youLeftGroup')}</span>
                  <Button size="xs" variant="ghost" onClick={() => {
                    const next = defaultConversation(listed, lastByConv)
                    if (next !== undefined) { open(next.id); return }
                    railState?.setSelectedChannelId('')
                    setLocalSel('')
                    window.location.hash = '#/messages'
                  }}>{t('close')}</Button>
                </div>
              ) : selection !== undefined ? (
                <div className={`${css.notice} ${css.bar}`} role="toolbar" aria-label={t('selectMessages')}>
                  <span className={css.grow}>{t('selectedCount', { count: selection.size })}</span>
                  <Button size="sm" variant="danger" disabled={selection.size === 0} onClick={() => {
                    undoable('removeMessages', { ids: [...selection] }, 'messagesDeleted')
                    setPicked(undefined)
                  }}>{t('delete')}</Button>
                  <Button size="sm" variant="ghost" onClick={() => { setPicked(undefined) }}>{t('cancel')}</Button>
                </div>
              ) : (
                <ThreadComposer key={live.id} t={t} dir={dir} self={effectiveSelf} group={live}
                  offline={offline} outbox={outbox} onOpenReference={openReference}
                  viewer={readOnlyHere}
                  cliAgents={cliAgents}
                  draftPrompt={draftPrompt?.conv === live.id ? draftPrompt : null} onDraftInserted={consumeDraftPrompt}
                  loadSessions={() => act('listSessionReferences', { conv: live.id })}
                  workspaceFiles={workspaceFiles.filter(file => file.kind !== 'folder' && file.trashed !== true)}
                  workerControl={!offline && !readOnlyHere && !live.readOnly
                    ? renderSlot?.('messages.composer.worker', { channelId: live.id }) : undefined}
                  floatingControl={showScrollToLatest ? (
                    <div className={css.toBottomSlot} data-comms-to-bottom="">
                      <Button size="sm" variant="secondary" className={css.toBottom} aria-label={t('scrollToLatest')}
                        onClick={scrollToLatest} icon={<IconChevronDownOutlineRegular size={16} />} />
                    </div>
                  ) : undefined}
                  approvalBar={(
                    viewer ? null : <ChannelApprovalBar
                      channelId={live.id}
                      memberIds={live.members}
                      agentNames={agentNames}
                      inboxItems={inboxItems.filter(item => !roundApprovals.includes(item))}
                      act={act}
                      t={t}
                      cards={cards}
                    />
                  )}
                  floorBar={round !== undefined ? (
                    <RoundBar key={round.round} t={t} dir={dir} conv={live.id} queue={round} approvals={roundApprovals}
                      act={act} cards={cards} onOpenSession={onOpenWorkSession} onStopRound={stopHandoffs} viewer={viewer} />
                  ) : effectiveFloorQueue !== undefined && floorWaitingNames.length > 0 ? (
                    <div className={css.floorBar} role="status" data-floor-bar>
                      <div className={css.floorBarText}>
                        <span>{t('floor.queued', { names: floorWaitingNames.join(' → ') })}</span>
                      </div>
                      {!viewer && (
                        <Button size="xs" variant="ghost"
                          onClick={() => { void run('stopChannelAgents', { conv: live.id }) }}
                        >
                          {t('floor.stopTurn')}
                        </Button>
                      )}
                    </div>
                  ) : undefined}
                  onPreviewSession={id => act('previewSessionReference', { conv: live.id, id })}
                  onSend={(conv, text, route, files, refs, requestId) => run('sendMessage', {
                    conv, text,
                    ...(requestId === undefined ? {} : { requestId }),
                    ...(refs === undefined ? {} : {
                      refs: refs.map(({ kind, id, preview }) => ({ kind, id, ...(preview === undefined ? {} : { preview }) })),
                    }),
                    ...(route === undefined ? {} : { route: [...route] }),
                    ...(files === undefined ? {} : { files: files.map(file => ({ ...file })) }),
                  })}
                  onInvite={person => run('inviteToGroup', { id: live.id, person })}
                  onStopAll={() => {
                    void run('stopChannelAgents', { conv: live.id })
                    stopHandoffs()
                  }} />
              )}
            </section>
            {details && threadOf === undefined && (
              <kit.OverlayPanel open onClose={() => { if (adding) close(); setDetails(false) }} dockKey="messages.details" width={width} label={t('details')} className={css.detOverlay}>
                <div className={css.panel} style={{ width: '100%' }}>
                  {grip(t('resizeDetails'))}
                  <Details t={t} dir={dir} self={effectiveSelf} group={live} pins={pins} hidden={adding} viewer={readOnlyHere}
                    waiting={needing} loadActivity={loadActivity}
                    onClose={() => { setDetails(false) }}
                    onEditOutcome={() => { setDialog({ kind: 'settings' }) }} onInvite={() => { setDialog({ kind: 'invite' }) }}
                    onMakeLead={(id) => { setDialog({ kind: 'lead', initial: id }) }} onRemove={(who) => { setDialog({ kind: 'remove', who }) }}
                    onUnpin={togglePin} onLeave={() => { setDialog({ kind: 'leave' }) }}
                    onSearch={() => { setDialog({ kind: 'search' }) }}
                    onClear={latestConvMessage === undefined ? undefined : () => {
                      undoable('clearGroupHistory', { id: live.id, through: latestConvMessage.id }, 'historyCleared')
                    }}
                    onMute={(muted) => { void run('setGroupPreference', { id: live.id, muted }) }}
                    onHide={(hidden) => { void run('setGroupPreference', { id: live.id, hidden }) }}
                    sessions={workSessions.filter(session => session.status !== 'closed' && live.members.includes(session.agent))}
                    onOpenSession={onOpenWorkSession} permissionControl={permissionControl}
                    openComputer={openComputer}
                    onConfigureSources={onConfigureSources} onOpenWeChat={onOpenWeChat} />
                  {adding && (
                    <AddMember t={t} dir={dir} group={live} note={notice} onClose={backToGroup}
                      onInvite={(person) => {
                        void run('inviteToGroup', { id: live.id, person }).then((outcome) => { if (outcome.ok) backToGroup() })
                      }} />
                  )}
                </div>
              </kit.OverlayPanel>
            )}
            {sheetNode}
            {threadOf !== undefined && (
              <kit.OverlayPanel open onClose={closeThread} dockKey="messages.details" width={width} label={t('resizeThread')} className={css.detOverlay}>
                <div className={css.panel}>
                  {grip(t('resizeThread'))}
                  <ThreadPanel key={threadOf} t={t} dir={dir} parent={threadParent} replies={repliesOf(all, threadOf)} onClose={closeThread}
                    locked={viewer ? t('viewerCannotSend') : undefined}
                    pending={(
                      <OutboxList t={t} outbox={outbox} conv={live.id} replyTo={threadOf}
                        scope={conversationScope(effectiveSelf, live)} disabled={viewer || live.readOnly} />
                    )}
                    onReply={(text, restore) => {
                      const id = threadOf
                      outbox.add(
                        { conv: live.id, replyTo: id, scope: conversationScope(effectiveSelf, live), body: text, attached: [] },
                        async (requestId) => {
                          const unreached = { reason: t('cannotReach', { name: live.name }), lost: true }
                          try {
                            const outcome = await run('replyMessage', { id, text, requestId })
                            if (outcome.ok) return undefined
                            return outcome.status === 'unavailable' && outcome.reason.params?.['hostError'] === undefined
                              ? unreached : { reason: failureText(t, outcome) }
                          } catch (failure) {
                            void failure // A lost connection rejects the call.
                            return unreached
                          }
                        },
                        restore,
                      )
                    }} />
                </div>
              </kit.OverlayPanel>
            )}
          </div>
        </div>
        {dialog?.kind === 'lead' && (
          <LeadDialog t={t} dir={dir} group={live} initial={dialog.initial} onClose={close}
            onApply={(lead) => { void run('setGroupLead', { id: live.id, lead }).then(doneThen) }} />
        )}
        {dialog?.kind === 'remove' && (
          <RemoveDialog t={t} dir={dir} group={live} who={dialog.who} onClose={close}
            busy={workSessions.filter(session => session.status !== 'closed' && session.agent === dialog.who).length}
            onConfirm={() => { removeMember(dialog.who) }} />
        )}
        {dialog?.kind === 'forward' && (
          <ForwardDialog t={t} onClose={close}
            targets={SECTIONS.flatMap(section => inSection(listed, section, lastByConv))
              .filter(group => group.id !== live.id && !group.readOnly && !group.trashed)
              .map((group) => {
                const other = dmPeer(group, effectiveSelf)
                return {
                  id: group.id,
                  name: other === undefined ? group.name : dir.name(other),
                  face: <ConvFace group={group} dir={dir} self={effectiveSelf} />,
                }
              })}
            onForward={(targets) => { void run('forwardMessage', { id: dialog.id, targets: [...targets] }).then(doneThen) }} />
        )}
        {dialog?.kind === 'task' && (
          <TaskDialog t={t} projects={projects} text={all.find(message => message.id === dialog.id)?.text ?? ''} onClose={close}
            onCreate={(task) => {
              void run('createTask', { ...task, originChannelId: live.id, originMessageId: dialog.id }).then((outcome) => {
                if (outcome.ok && typeof outcome.value === 'string') setCreatedTask(outcome.value)
                doneThen(outcome)
              })
            }} />
        )}
        {dialog?.kind === 'leave' && (
          <LeaveDialog t={t} group={live} onClose={close} onConfirm={leave} />
        )}
        {removed !== undefined && (
          <Toast text={t(removed.text)} tone="success" onDone={() => { setRemoved(undefined) }}
            actions={[{
              label: t('undo'),
              onClick: () => {
                setRemoved(undefined)
                void removed.undo.undo().then((outcome) => { if (!outcome.ok) setNotice(failureText(t, outcome)) })
              },
            }]} />
        )}
        {dialog?.kind === 'settings' && live.kind === 'group' && (
          <GroupSettings t={t} dir={dir} self={effectiveSelf} group={live} onClose={close} onSave={changes} loadActivity={loadActivity}
            takenNames={groups.filter(group => group.kind === 'group' && group.id !== live.id).map(group => group.name.trim().toLowerCase())}
            onLeave={leave} onDelete={deleteGroup} />
        )}
      </div>
    </AttachmentReader.Provider>
  )
}
