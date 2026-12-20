import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { IconChevronDownOutlineRegular, IconMessagesOutlineRegular, IconNewChatOutlineRegular, kit } from '@moonweaveai/orsus-client-ui-primitives'
import { Button, EmptyState, ErrorState, Skeleton } from './ui.ts'
import type { ActFn, ActInput, ActOutcome, MessagesT, UseKindView } from './types.ts'
import type { GroupEntity, MessageEntity, PersonEntity } from './entities.ts'
import type { AllowanceEntity, InboxEntity, SessionEntity } from '../kinds.ts'
import type { SessionPluginItem } from '../session/container.ts'
import type { UnifiedPermissionMode } from '../session/GrantsPopover.tsx'
import type { SessionTranslate } from '../session/translate.ts'
import type { ApprovalCards } from '../shared/approval-cards.ts'
import { ChannelApprovalBar } from './ChannelApprovalBar.tsx'
import { ChannelPermissionsMenu } from './ChannelPermissionsMenu.tsx'
import { SECTIONS, dmPeer, repliesOf, topLevel } from './model.ts'
import { useMessagesContext } from './use-messages-context.ts'
import { Rail, type ExternalSourcesInfo } from './Rail.tsx'
import { ErrorBar, ThreadBody, ThreadComposer, ThreadHeader, failureText } from './Thread.tsx'
import { Details } from './Details.tsx'
import { NewSheet } from './NewSheet.tsx'
import type { MessagesRailSnapshot, MessagesRailState } from './rail-state.ts'
import {
  AddMember, DeleteGroupDialog, GroupSettings, LeadDialog, LeaveDialog, RemoveDialog, SearchBar, type GroupChanges,
} from './Flows.tsx'
import { DeleteDialog, ThreadPanel } from './Msgx.tsx'
import css from './Messages.module.css'

/** Props of {@link MessagesPage}. */
export interface MessagesPageProps {
  readonly t: MessagesT
  /** Person id of the viewing member. */
  readonly self: string
  /** Renderer-bound hook over the `group` kind view. */
  readonly useGroups: UseKindView<GroupEntity>
  /** Renderer-bound hook over the `message` kind view. */
  readonly useMessages: UseKindView<MessageEntity>
  /** Renderer-bound hook over the `person` kind view. */
  readonly usePeople: UseKindView<PersonEntity>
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
  /** Optional external WeChat / QQ source status and configuration action. */
  readonly externalSources?: ExternalSourcesInfo | undefined
  /** Exact-change cards of sensitive calls in the channel approval bar. */
  readonly cards?: ApprovalCards | undefined
  /** Optional shared rail state hook when mounted alongside `MessagesSidebarView`. */
  readonly useRailState?: (<T>(select: (state: MessagesRailSnapshot) => T) => T) | undefined
  /** Optional shared rail state controller coordinating single `NewSheet` and active selection. */
  readonly railState?: MessagesRailState | undefined
}

type Dialog =
  | { readonly kind: 'delete'; readonly id: string }
  | { readonly kind: 'lead'; readonly initial: string }
  | { readonly kind: 'remove'; readonly who: string }
  | { readonly kind: 'leave' }
  | { readonly kind: 'deleteGroup' }
  | { readonly kind: 'settings' }
  | { readonly kind: 'invite' }
  | { readonly kind: 'search' }

const DETAILS_MIN = 260
const DETAILS_MAX = 520
/** Page width below which the conversation rail stays collapsed to avatars. */
const NARROW_PAGE = 900

function LoadingShell({ t, hideRail = false }: { readonly t: MessagesT; readonly hideRail?: boolean }) {
  return (
    <div className={css.ms} aria-busy="true" role="status" aria-label={t('loadingMessages')}>
      {!hideRail && (
        <aside className={css.rail}>
          <div className={css.railHead}><h1><Skeleton width={56} height={18} delayMs={0} /></h1></div>
          <div className={css.list}>
            {Array.from({ length: 7 }, (_, index) => (
              <div className={css.sk} key={index}>
                <Skeleton width={32} height={32} radius={10} delayMs={0} />
                <span className={`${css.grow} ${css.col} ${css.gap1}`}>
                  <Skeleton width={`${50 + (index % 3) * 14}%`} height={12} delayMs={0} />
                  <Skeleton width={`${70 - (index % 4) * 8}%`} height={10} delayMs={0} />
                </span>
              </div>
            ))}
          </div>
        </aside>
      )}
      <div className={css.thread}>
        <div className={css.th}>
          <Skeleton width={36} height={36} radius={11} delayMs={0} />
          <span className={`${css.col} ${css.gap1}`}><Skeleton width={160} height={14} delayMs={0} /><Skeleton width={280} height={10} delayMs={0} /></span>
        </div>
        <div className={css.scroll}>
          <div className={css.chat} style={{ gap: 28 }}>
            {[0, 1].map(index => (
              <div className={css.msg} key={index}>
                <Skeleton width={28} height={28} radius={9} delayMs={0} />
                <span className={`${css.col} ${css.gap2} ${css.grow}`}>
                  <Skeleton width={110} height={12} delayMs={0} /><Skeleton width="92%" height={14} delayMs={0} /><Skeleton width="70%" height={14} delayMs={0} />
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}

/**
 * The Messages page: conversation rail, open thread with composer, details panel, and the dialogs of the group flows.
 * It renders the Loading, Error, Empty, and Data states of the `group` kind.
 * @param props - translate, viewer, kind hooks and action callbacks.
 * @returns the page.
 */
export function MessagesPage({
  t, self, useGroups, useMessages, usePeople, useInbox, useAllowances, usePlugins, useWorkSessions, useSpaceDefaultAutonomy,
  sessionT, onOpenAgentPermissions, onOpenWorkSession, onOpenLocalFile, onFocusChannel, act, reload, externalSources, cards,
  useRailState, railState,
}: MessagesPageProps) {
  const groupsView = useGroups(view => view)
  const messagesView = useMessages(view => view)
  const peopleView = usePeople(view => view)
  const inboxItems = useInbox === undefined ? [] : useInbox(view => view.items)
  const allowances = useAllowances === undefined ? [] : useAllowances(items => items)
  const plugins = usePlugins === undefined ? [] : usePlugins(items => items)
  const workSessions = useWorkSessions === undefined ? [] : useWorkSessions(view => view.items)
  const spaceDefaultAutonomy = useSpaceDefaultAutonomy === undefined ? undefined : useSpaceDefaultAutonomy(mode => mode)
  const railEmbeddedInSidebar = useRailState === undefined ? false : useRailState(state => state.mountedSidebarViewCount > 0)
  const agentNames = useMemo(
    () => new Map(peopleView.items.map(person => [person.id, person.name] as const)),
    [peopleView.items],
  )
  const hasSharedSelection = useRailState !== undefined
  const sharedSelectedChannelId = hasSharedSelection ? useRailState(state => state.selectedChannelId) : undefined
  const [localSel, setLocalSel] = useState(() => railState?.getSnapshot().selectedChannelId ?? '')
  const sel = sharedSelectedChannelId ?? localSel
  const openNewSheet = useCallback((): void => {
    if (railState !== undefined) railState.setNewSheetOpen(true)
    else setSheet(true)
  }, [railState])
  const [pendingAnchor, setPendingAnchor] = useState<{ readonly channelId: string; readonly messageId: string } | null>(null)
  const pendingAnchorRef = useRef<{ readonly channelId: string; readonly messageId: string } | null>(null)
  const [highlightedMessageId, setHighlightedMessageId] = useState<string | undefined>(undefined)
  const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const [showScrollToLatest, setShowScrollToLatest] = useState(false)
  useEffect(() => onFocusChannel?.((channelId, options) => {
    railState?.setSelectedChannelId(channelId)
    if (!hasSharedSelection) setLocalSel(channelId)
    setDrawerOpen(false)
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
  }, [])
  const [details, setDetails] = useState(false)
  const [railOff, setRailOff] = useState(false)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [sheet, setSheet] = useState(false)
  const [query, setQuery] = useState('')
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
  const [draftPrompt, setDraftPrompt] = useState<{ readonly text: string; readonly nonce: number } | null>(null)
  const draftPromptNonceRef = useRef(0)
  const handleActionPrompt = useCallback((prompt: string): void => {
    const trimmed = prompt.trim()
    if (trimmed === '') return
    draftPromptNonceRef.current += 1
    setDraftPrompt({ text: trimmed, nonce: draftPromptNonceRef.current })
  }, [])
  const [width, setWidth] = useState(296)
  const [narrow, setNarrow] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)

  const { dir, effectiveSelf, groups } = useMessagesContext(peopleView.items, groupsView.items, self)
  const all = messagesView.items
  const live = groups.find(group => group.id === sel) ?? SECTIONS.flatMap(section => groups.filter(group => group.sec === section))[0]
  const messages = useMemo(() => (live === undefined ? [] : topLevel(all, live.id)), [all, live])
  const latestConvMessage = useMemo(() => {
    if (live === undefined) return undefined
    let latest: MessageEntity | undefined
    for (const message of all) {
      if (message.conv !== live.id) continue
      if (latest === undefined || message.at > latest.at || (message.at === latest.at && message.id > latest.id)) {
        latest = message
      }
    }
    return latest
  }, [all, live])
  const lastByConv = useMemo(() => {
    const out = new Map<string, MessageEntity>()
    for (const message of all) {
      if (message.replyTo !== undefined) continue
      const seen = out.get(message.conv)
      if (seen === undefined || seen.at < message.at) out.set(message.conv, message)
    }
    return out
  }, [all])
  const mounted = live?.id
  const markedReadRef = useRef<Map<string, string>>(new Map())
  useEffect(() => {
    if (live === undefined || live.unread <= 0) return
    const marker = latestConvMessage?.id ?? `__unread:${live.unread}`
    if (markedReadRef.current.get(live.id) === marker) return
    markedReadRef.current.set(live.id, marker)
    void Promise.resolve(act('markGroupRead', {
      id: live.id,
      ...(latestConvMessage === undefined ? {} : { through: latestConvMessage.id }),
    })).then((outcome) => {
      if (!outcome.ok && markedReadRef.current.get(live.id) === marker) {
        markedReadRef.current.delete(live.id)
      }
    }, () => {
      if (markedReadRef.current.get(live.id) === marker) markedReadRef.current.delete(live.id)
    })
  }, [act, live?.id, live?.unread, latestConvMessage?.id])
  useEffect(() => {
    const el = root.current
    if (el === null || typeof ResizeObserver === 'undefined') return undefined
    const watch = new ResizeObserver(([entry]) => { if (entry !== undefined) setNarrow(entry.contentRect.width < NARROW_PAGE) })
    watch.observe(el)
    return () => { watch.disconnect() }
  }, [mounted])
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
    if (el === null || el === undefined) return false
    stickToBottomRef.current = false
    if (typeof el.scrollIntoView === 'function') {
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
    if (typeof el.scrollTo === 'function') {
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
    return () => { el.removeEventListener('scroll', onScroll) }
  }, [mounted])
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
  const keydownStateRef = useRef({ act, live, t })
  keydownStateRef.current = { act, live, t }
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (!(event.metaKey || event.ctrlKey)) return
      const key = event.key.toLowerCase()
      const current = keydownStateRef.current
      if (key === 'n') { event.preventDefault(); openNewSheet() }
      else if (key === 'f') {
        event.preventDefault()
        if (current.live !== undefined) {
          setDialog(prev => prev?.kind === 'search' ? undefined : { kind: 'search' })
        } else {
          searchRef.current?.focus()
        }
      }
      else if (event.shiftKey && event.key === '\\') { event.preventDefault(); setRailOff(v => !v) }
      else if (event.key === '.' && current.live !== undefined) {
        const active = (current.live.handoffs ?? []).filter(h => h.state === 'open' || h.state === 'working')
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
  }, [openNewSheet])

  const loading = (groupsView.status === 'idle' || groupsView.status === 'loading') && groupsView.items.length === 0
  if (loading) return <LoadingShell t={t} hideRail={railEmbeddedInSidebar} />
  if (groupsView.status === 'error' && groupsView.items.length === 0) {
    return (
      <div className={css.ms}>
        <div className={css.msFill}>
          <ErrorState title={t('couldNotLoadMessages')}
            desc={t('theWorkspaceDidNotRespond')}
            retryLabel={t('retry')} onRetry={reload} />
        </div>
      </div>
    )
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
      const detail = typeof first.detail === 'string' && first.detail.trim() !== ''
        ? first.detail.trim()
        : typeof first.reason === 'string' ? first.reason : ''
      return detail === '' ? t('err.deliveryFailed') : t('err.deliveryFailedFor', { name: agentName, detail })
    }
    if (typeof rec.failed === 'number' && rec.failed > 0) return t('err.deliveryFailed')
    return ''
  }
  const run = async (name: string, input: ActInput): Promise<ActOutcome> => {
    const outcome = await act(name, input)
    if (!outcome.ok) setNotice(failureText(t, outcome))
    else setNotice(name === 'sendMessage' || name === 'replyMessage' ? deliveryFailureNotice(outcome) : '')
    return outcome
  }
  const open = (id: string): void => {
    railState?.setSelectedChannelId(id)
    if (!hasSharedSelection) setLocalSel(id)
    setDrawerOpen(false)
    setThreadOf(undefined)
    setEditing(undefined)
    setDialog(undefined)
  }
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

  if (live === undefined) {
    return (
      <div className={css.ms}>
        <div className={css.msFill}>
          <EmptyState icon={<IconMessagesOutlineRegular size={20} />} title={t('noConversationsYet')}
            body={t('agentsLineUpHereLike')}
            action={<Button variant="primary" icon={<IconNewChatOutlineRegular size={16} />} onClick={openNewSheet}>{t('newMessage')}</Button>} />
        </div>
        {sheetNode}
      </div>
    )
  }

  const pins = messages.filter(message => message.pinnedBy !== undefined && !message.deleted)
  const attn = live.needs ? live.attn : undefined
  const needsDm = attn === undefined ? undefined : groups.find(group => group.kind === 'dm' && group.members.includes(attn))?.id
  const byId = (id: string): MessageEntity | undefined => all.find(message => message.id === id)
  const togglePin = (message: MessageEntity): void => { void run('pinMessage', { id: message.id, pinned: message.pinnedBy === undefined }) }
  const close = (): void => { setDialog(undefined) }
  const doneThen = (outcome: ActOutcome): void => { if (outcome.ok) close() }
  const changes = (value: GroupChanges): void => {
    void (async () => {
      let ok = true
      if (value.name !== undefined) ok = (await run('renameGroup', { id: live.id, name: value.name })).ok
      if (ok && value.lead !== undefined) ok = (await run('setGroupLead', { id: live.id, lead: value.lead })).ok
      if (ok) close()
    })()
  }
  const dragStart = (event: React.PointerEvent): void => {
    event.preventDefault()
    const x0 = event.clientX
    const w0 = width
    const move = (next: PointerEvent): void => { setWidth(Math.max(DETAILS_MIN, Math.min(DETAILS_MAX, w0 + (x0 - next.clientX)))) }
    const up = (): void => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up) }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }
  const target = dialog?.kind === 'delete' ? byId(dialog.id) : undefined
  const threadParent = threadOf === undefined ? undefined : byId(threadOf)
  const peer = dmPeer(live, effectiveSelf)
  const channelAgents = live.members
    .map(memberId => peopleView.items.find(person => person.id === memberId))
    .filter((person): person is PersonEntity => person !== undefined && person.kind === 'agent' && person.status !== 'retired')
  const permissionControl = sessionT === undefined || channelAgents.length === 0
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
  const effectiveFloorQueue = (() => {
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
  const floorSpeakingName = effectiveFloorQueue?.speaking === undefined ? undefined : dir.name(effectiveFloorQueue.speaking)
  const floorWaitingNames = effectiveFloorQueue === undefined ? [] : effectiveFloorQueue.waiting.map(id => dir.name(id))
  return (
    <div className={css.ms} ref={root}>
      {!railEmbeddedInSidebar && drawerOpen && <div className={css.railScrim} onClick={() => { setDrawerOpen(false) }} aria-hidden="true" />}
      {!railEmbeddedInSidebar && (
        <Rail t={t} dir={dir} self={effectiveSelf} groups={groups} lastByConv={lastByConv} selected={live.id} onSelect={open}
          onNew={() => { setDrawerOpen(false); openNewSheet() }} searchRef={searchRef} drawerOpen={drawerOpen}
          externalSources={externalSources} query={query} onQuery={setQuery} collapsed={railOff || narrow}
          hideToggle={narrow} onToggle={() => { setRailOff(!railOff) }} />
      )}
      <section className={css.thread} aria-label={peer === undefined ? live.name : dir.name(peer)}>
        <ThreadHeader t={t} dir={dir} self={effectiveSelf} group={live} detailsOpen={details} onDetails={() => { setDetails(!details) }}
          pinned={pins.length} onPins={() => { setDetails(true) }}
          searchOpen={dialog?.kind === 'search'}
          onSearch={() => { setDialog(prev => prev?.kind === 'search' ? undefined : { kind: 'search' }) }}
          onSettings={() => { setDialog({ kind: 'settings' }) }}
          {...(railEmbeddedInSidebar ? {} : { onOpenRail: () => { setDrawerOpen(true) } })}
          permissionControl={permissionControl} />
        {dialog?.kind === 'search' && <SearchBar t={t} dir={dir} messages={messages} onJump={(id) => { jumpToMessage(id) }} onClose={close} />}
        {groupsView.status === 'error' && <ErrorBar t={t} onRetry={reload} />}
        {notice !== '' && <div className={`${css.notice} ${css.bar}`} data-v="danger" role="alert">{notice}</div>}
        <ThreadBody t={t} dir={dir} self={effectiveSelf} group={live} messages={messages} all={all} editing={editing}
          highlightedMessageId={highlightedMessageId} needsDm={needsDm}
          onOpenConv={open} onReact={(id, emoji) => { void run('toggleReaction', { id, emoji }) }} onPin={togglePin}
          onEdit={setEditing} onCancelEdit={() => { setEditing(undefined) }}
          onSaveEdit={(id, text) => { void run('editMessage', { id, text }).then((outcome) => { if (outcome.ok) setEditing(undefined) }) }}
          onDelete={(id) => { setDialog({ kind: 'delete', id }) }} onRestore={(id) => { void run('restoreMessage', { id }) }}
          onThread={openThread}
          onStopHandoff={(threadId) => { void run('stopHandoff', { id: live.id, threadId }) }}
          onOpenWorkSession={onOpenWorkSession}
          onActionPrompt={handleActionPrompt}
          onOpenLocalFile={onOpenLocalFile}
          onRespondCollabStep={({ waveId, stepId, verdict, note }) =>
            run('respondCollabStep', {
              waveId,
              stepId,
              verdict,
              ...(note === undefined ? {} : { note }),
            })} />
        <ThreadComposer key={live.id} t={t} dir={dir} self={effectiveSelf} group={live}
          draftPrompt={draftPrompt}
          floatingControl={showScrollToLatest ? (
            <div className={css.toBottomSlot} data-comms-to-bottom="">
              <button
                type="button"
                className={css.toBottom}
                aria-label={t('scrollToLatest')}
                onClick={scrollToLatest}
              >
                <IconChevronDownOutlineRegular size={16} />
              </button>
            </div>
          ) : undefined}
          approvalBar={(
            <ChannelApprovalBar
              channelId={live.id}
              memberIds={live.members}
              agentNames={agentNames}
              inboxItems={inboxItems}
              act={act}
              t={t}
              cards={cards}
            />
          )}
          floorBar={effectiveFloorQueue !== undefined ? (
            <div className={css.floorBar} role="status" data-floor-bar>
              <div className={css.floorBarText}>
                {floorSpeakingName !== undefined && (
                  <span>{t('floor.speaking', { agent: floorSpeakingName, pos: String(effectiveFloorQueue.position), total: String(effectiveFloorQueue.total) })}</span>
                )}
                {floorWaitingNames.length > 0 && (
                  <span>{t('floor.queued', { names: floorWaitingNames.join(' → ') })}</span>
                )}
              </div>
              <button
                type="button"
                className={css.floorStopBtn}
                onClick={() => { void run('stopChannelAgents', { conv: live.id }) }}
              >
                {t('floor.stopTurn')}
              </button>
            </div>
          ) : undefined}
          onSend={(conv, text, route) => run('sendMessage', { conv, text, ...(route === undefined ? {} : { route: [...route] }) })}
          onInvite={person => run('inviteToGroup', { id: live.id, person })}
          onStopAll={() => {
            void run('stopChannelAgents', { conv: live.id })
            for (const h of (live.handoffs ?? []).filter(item => item.state === 'open' || item.state === 'working')) {
              void run('stopHandoff', { id: live.id, threadId: h.threadId })
            }
          }} />
      </section>
      {details && (
        <kit.OverlayPanel open onClose={() => { setDetails(false) }} dockKey="messages.details" defaultDocked={false} width={width} label={t('details')}>
          <div className={css.panel} style={{ width: '100%' }}>
            <div className={css.rz} role="separator" aria-orientation="vertical" aria-label={t('resizeDetails')} tabIndex={0}
              onPointerDown={dragStart}
              onKeyDown={(event) => {
                if (event.key === 'ArrowLeft') { event.preventDefault(); setWidth(Math.min(DETAILS_MAX, width + 16)) }
                if (event.key === 'ArrowRight') { event.preventDefault(); setWidth(Math.max(DETAILS_MIN, width - 16)) }
              }} />
            <Details t={t} dir={dir} self={effectiveSelf} group={live} pins={pins} onClose={() => { setDetails(false) }}
              onEditOutcome={() => { setDialog({ kind: 'settings' }) }} onInvite={() => { setDialog({ kind: 'invite' }) }}
              onMakeLead={(id) => { setDialog({ kind: 'lead', initial: id }) }} onRemove={(who) => { setDialog({ kind: 'remove', who }) }}
              onUnpin={togglePin} onLeave={() => { setDialog({ kind: 'leave' }) }} />
            {dialog?.kind === 'invite' && (
              <AddMember t={t} dir={dir} group={live} note={notice} onClose={close}
                onInvite={(person) => { void run('inviteToGroup', { id: live.id, person }).then(doneThen) }} />
            )}
          </div>
        </kit.OverlayPanel>
      )}
      {sheetNode}
      {threadOf !== undefined && (
        <ThreadPanel t={t} dir={dir} parent={threadParent} replies={repliesOf(all, threadOf)} onClose={closeThread}
          onReply={(text) => { void run('replyMessage', { id: threadOf, text }) }} />
      )}
      {dialog?.kind === 'delete' && (
        <DeleteDialog t={t} who={target === undefined ? t('this') : dir.name(target.from)} replyCount={repliesOf(all, dialog.id).length}
          pinned={target?.pinnedBy !== undefined} onClose={close}
          onConfirm={() => { void run('deleteMessage', { id: dialog.id }).then(doneThen) }} />
      )}
      {dialog?.kind === 'lead' && (
        <LeadDialog t={t} dir={dir} group={live} initial={dialog.initial} onClose={close}
          onApply={(lead) => { void run('setGroupLead', { id: live.id, lead }).then(doneThen) }} />
      )}
      {dialog?.kind === 'remove' && (
        <RemoveDialog t={t} dir={dir} group={live} who={dialog.who} onClose={close}
          onConfirm={() => { void run('leaveGroup', { id: live.id, person: dialog.who }).then(doneThen) }} />
      )}
      {dialog?.kind === 'leave' && (
        <LeaveDialog t={t} group={live} onClose={close} onConfirm={() => { void run('leaveGroup', { id: live.id }).then(doneThen) }} />
      )}
      {dialog?.kind === 'deleteGroup' && (
        <DeleteGroupDialog t={t} group={live} onClose={close}
          onConfirm={() => { void run('deleteGroup', { id: live.id }).then(doneThen) }} />
      )}
      {dialog?.kind === 'settings' && (
        <GroupSettings t={t} dir={dir} self={effectiveSelf} group={live} onClose={close} onSave={changes}
          takenNames={groups.filter(group => group.kind === 'group' && group.id !== live.id).map(group => group.name.trim().toLowerCase())}
          onLeave={() => { setDialog({ kind: 'leave' }) }} onDelete={() => { setDialog({ kind: 'deleteGroup' }) }} />
      )}
    </div>
  )
}
