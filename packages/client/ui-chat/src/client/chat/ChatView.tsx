// An enclosing `[data-conversation-scroll]` owns scrolling when present;
// otherwise this view owns it. Each row subscribes to one stable node key.

import { BranchDialog } from './BranchDialog.tsx'
import { branchPoints } from './branch-points.ts'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { requestNextFrame } from '@moonweaveai/orsus-client-store'
import type {
  NodeKey, RenderEntry,
} from '@moonweaveai/orsus-client-ui-conversation/client'
import type { InboxState } from '@moonweaveai/orsus-agent/types'
import type { PendingSubmission } from '@moonweaveai/orsus-api-session-controller/client'
import { ErrorBar,
  EmptyState, Button, IconChevronDownOutlineRegular, MarkdownDelegateProvider, Modal,
} from '@moonweaveai/orsus-client-ui-primitives'
import { isAtOrOutside } from '../contract/group-tree.ts'
import type { ChatFlowHookContext, ChatScrollPosition, ChatViewSlotProps, OpenFileOptions } from '../contract/slots.ts'
import type { SessionDeepLinkAnchor } from '@moonweaveai/orsus-client-ui-workspace/client'
import type { SessionSeq } from '@moonweaveai/orsus-session/types'
import { findMessageNode, type ChatMessageDestination } from '../navigation.ts'
import type { ChatSnapshot } from '../contract/snapshot.ts'
import { TurnNavigator } from './TurnNavigator.tsx'
import { mergeTurnRailItems } from './turn-rail-items.ts'
import { useChatScroll } from './use-chat-scroll.ts'
import { selectChatOrigin } from './chat-origin.ts'
import { fileMediaUrl, resolveWorkspacePath } from '@moonweaveai/orsus-util-workspace-path'
import a11yCss from './accessibility.module.css'
import css from './ChatView.module.css'
import { OpenFailure } from './OpenFailure.tsx'

/** Host/OS refusal text for the file-open dialog; empty throws keep a locale fallback. */
function openFailureMessage(error: unknown, fallback: string): string {
  const message = error instanceof Error ? error.message : String(error)
  return message === '' ? fallback : message
}

/**
 * Durable input identities suppress matching echoes in the same render.
 * The last input's Turn also distinguishes an empty opening control from
 * one whose human input or trigger notice is already present.
 */
function observedInputs(
  order: readonly string[],
  nodes: ChatSnapshot['nodes'],
): { readonly rpcIds: ReadonlySet<string>; readonly lastInputTurn: number | undefined } {
  const observed = new Set<string>()
  let lastInputTurn: number | undefined
  for (const key of order) {
    const node = nodes.get(key)
    if (node === undefined || !isAtOrOutside(node, 'input')) continue
    if (node.location.kind === 'turn' || node.location.kind === 'step') lastInputTurn = node.location.turn.turn
    const data: unknown = node.data
    const source = typeof data === 'object' && data !== null && 'source' in data ? data.source : undefined
    if (typeof source === 'object' && source !== null && 'kind' in source && source.kind === 'user'
      && 'rpcId' in source && typeof source.rpcId === 'string') observed.add(source.rpcId)
  }
  return { rpcIds: observed, lastInputTurn }
}

type PendingInput = PendingSubmission | InboxState['next-step'][number]

/** Whether the last row that belongs to a Turn belongs to an open one; the Turn's own header precedes its input and does not count. */
function openTurnShown(nodes: ChatSnapshot['nodes'], order: readonly string[]): boolean {
  for (let index = order.length - 1; index >= 0; index--) {
    const key = order[index]
    const node = key === undefined ? undefined : nodes.get(key)
    if (node === undefined || node.kind === 'turn-process') continue
    const { location } = node
    if (location.kind === 'turn' || location.kind === 'step') return location.turn.status === 'open'
  }
  return false
}

/** How long fold transitions stay enabled after a Turn stops running. */
const MOTION_TAIL_MS = 800
const DEEP_LINK_HIGHLIGHT_MS = 2200
const EMPTY_TURN_NAVIGATION = [] as const

function extractSearchableNodeText(node: { readonly data?: unknown }): string {
  const data = node.data
  if (typeof data === 'string') return data
  if (typeof data !== 'object' || data === null) return ''
  const parts: string[] = []
  if ('text' in data && typeof data.text === 'string') parts.push(data.text)
  if ('content' in data && typeof data.content === 'string') parts.push(data.content)
  if ('finalNode' in data && typeof data.finalNode === 'object' && data.finalNode !== null) {
    const finalNode = data.finalNode as { readonly text?: unknown; readonly content?: unknown }
    if (typeof finalNode.text === 'string') parts.push(finalNode.text)
    if (typeof finalNode.content === 'string') parts.push(finalNode.content)
  }
  if ('blocks' in data && Array.isArray(data.blocks)) {
    const blocks: readonly unknown[] = data.blocks
    for (const block of blocks) {
      if (typeof block === 'object' && block !== null && 'text' in block && typeof block.text === 'string') {
        parts.push(block.text)
      }
    }
  }
  return parts.join('\n')
}

function findDeepLinkNode(
  nodes: ChatSnapshot['nodes'],
  anchor: SessionDeepLinkAnchor,
) {
  const all = nodes.values()
  if (anchor.turnSeq !== undefined) {
    const exact = findMessageNode(all, anchor.turnSeq as SessionSeq)
    if (exact !== undefined) return exact
    const byTurn = all.find((candidate) => {
      if (candidate.location.kind === 'turn' || candidate.location.kind === 'step') {
        return candidate.location.turn.turn === anchor.turnSeq
      }
      return false
    })
    if (byTurn !== undefined) return byTurn
  }
  if (anchor.highlightText !== undefined && anchor.highlightText.trim() !== '') {
    const needle = anchor.highlightText.trim().toLowerCase()
    const match = all.find(candidate => extractSearchableNodeText(candidate).toLowerCase().includes(needle))
    if (match !== undefined) return match
  }
  return undefined
}

/**
 * The chat view slot entry: pure component over the composed props; each
 * ordered business Node crosses the keyed renderer seat.
 */
export function ChatView({
  useSession, useChat, useConversation, useSessions, renderSlot,
  sessionId, openFile, openExternalLink, openInternalLink, onActionPrompt,
  loadOlder, loadThrough, loadImage, inspectCall, chatScroll, forkAt, openBranch, sessionTitle, editMessage,
  useArchived, useAgentName, fileMentions,
  usePresentation, useProjection, useMessageNavigation, useDeepLinkAnchor,
  acknowledgeNavigation, acknowledgeDeepLink, actions, t, chatOrigin,
}: ChatViewSlotProps) {
  const archived = useArchived(value => value)
  const [branchFrom, setBranchFrom] = useState<number>()
  const branching = useChat(snapshot => branchFrom === undefined ? undefined : snapshot)
  const agentName = useAgentName(value => value)
  const scoped = chatOrigin !== undefined
  const destination = useMessageNavigation(value => scoped ? null : value)
  const rawDeepLink = useDeepLinkAnchor(value => scoped ? null : value)
  const deepLink = rawDeepLink !== null && rawDeepLink.sessionId === sessionId ? rawDeepLink : null
  const [loadedDestination, setLoadedDestination] = useState<ChatMessageDestination | null>(null)
  const [loadedDeepLink, setLoadedDeepLink] = useState<SessionDeepLinkAnchor | null>(null)
  const [navigationError, setNavigationError] = useState<string | null>(null)
  const sessionOrder = useChat(s => s.order)
  const groupedEntries = useConversation(snapshot => snapshot.views.grouped('chat')?.entries)
  const sessionEntries = useMemo<readonly RenderEntry[]>(() => groupedEntries
    ?? sessionOrder.map(key => ({ kind: 'node', key: key as NodeKey })), [groupedEntries, sessionOrder])
  const nodeStore = useChat(s => s.nodes)
  const scopedConversation = useConversation(snapshot => scoped ? snapshot : undefined)
  const selection = useMemo(() => chatOrigin === undefined ? undefined
    : selectChatOrigin(chatOrigin, nodeStore, sessionEntries, scopedConversation?.views.grouped('chat')),
  [chatOrigin, nodeStore, sessionEntries, scopedConversation])
  const order = selection?.order ?? sessionOrder
  const entries = selection?.entries ?? sessionEntries
  const deferCompletedTurns = usePresentation(policy => policy.collapseTiming === 'next-input')
  const transcriptView = usePresentation(policy => policy.mode)
  // The rail's items are accumulated in the Chat snapshot, so this selector is
  // both the data and its change signal: the array identity moves only when a
  // Turn enters, leaves, or changes its preview.
  const turnNavigationItems = useChat(s => s.navigation.items())
  // Host-computed whole-log outline; the merge is view-layer only (the
  // conversation snapshot never carries projection values).
  const turnOutline = useProjection('turnOutline')
  const railItems = useMemo(
    () => mergeTurnRailItems(turnNavigationItems, turnOutline),
    [turnNavigationItems, turnOutline],
  )
  const inbox = useProjection('inbox') as InboxState | undefined
  // Workspace root off the session list row: path summaries display relative to it.
  const cwd = useSessions(s => s.byId[sessionId]?.cwd)
  const fileImages = useMemo(() => ({
    resolve: (path: string) => fileMediaUrl(document.baseURI, resolveWorkspacePath(cwd, path)),
    labels: {
      open: t('image.open'), loading: t('image.loading'), failed: t('image.failed'),
      dialog: t('image.dialog'), close: t('image.close'),
    },
  }), [cwd, t])
  const running = useSession(s => !scoped && s.running)
  // Fold transitions run while a Turn is live, while an input is pending, and briefly after settling.
  const [motionTail, setMotionTail] = useState(false)
  useEffect(() => {
    if (!deferCompletedTurns) {
      setMotionTail(false)
      return
    }
    if (running) {
      setMotionTail(true)
      return
    }
    const timer = setTimeout(() => { setMotionTail(false) }, MOTION_TAIL_MS)
    return () => { clearTimeout(timer) }
  }, [running, deferCompletedTurns])
  const openState = useSession(s => s.openState)
  const openError = useSession(s => s.openError)
  const hasMore = useSession(s => s.hasMore)
  const loadingOlder = useSession(s => s.loadingOlder)
  const navigationAttempt = useRef<ChatMessageDestination | null>(null)
  const desiredNavigation = useRef<ChatMessageDestination | null>(null)
  useEffect(() => {
    desiredNavigation.current = openState === 'open' ? destination : null
    navigationAttempt.current = null
    setLoadedDestination(null)
    if (destination !== null || openState !== 'open') setNavigationError(null)
    return () => { desiredNavigation.current = null }
  }, [destination, openState])
  useEffect(() => {
    if (destination === null || openState !== 'open' || loadingOlder || navigationAttempt.current === destination) return
    navigationAttempt.current = destination
    void loadThrough(destination.seq).then(() => {
      if (desiredNavigation.current === destination) setLoadedDestination(destination)
    }, () => {
      if (desiredNavigation.current !== destination) return
      setNavigationError(t('navigation.failed'))
      acknowledgeNavigation(destination)
    })
  }, [destination, openState, loadingOlder, loadThrough, acknowledgeNavigation, t])
  const [fileOpenError, setFileOpenError] = useState<{ path: string; message: string } | null>(null)
  const [fileOpenBusy, setFileOpenBusy] = useState(false)
  // Close/retry must ignore a settlement that started before the latest
  // gesture; otherwise a cancelled in-flight refusal reopens the dialog.
  const fileOpenRequest = useRef(0)

  const requestOpenFile = useCallback((path: string, options?: OpenFileOptions) => {
    const id = ++fileOpenRequest.current
    setFileOpenBusy(true)
    void (options === undefined ? openFile(path) : openFile(path, options)).then(
      () => {
        if (id !== fileOpenRequest.current) return
        setFileOpenError(null)
        setFileOpenBusy(false)
      },
      (error: unknown) => {
        if (id !== fileOpenRequest.current) return
        setFileOpenError({
          path,
          message: openFailureMessage(
            error,
            t('fileOpen.unknown'),
          ),
        })
        setFileOpenBusy(false)
      },
    )
  }, [openFile, t])

  const closeFileOpenError = useCallback(() => {
    fileOpenRequest.current += 1
    setFileOpenError(null)
    setFileOpenBusy(false)
  }, [])

  const inboxSteering = useMemo(
    () => scoped ? [] : inbox?.['next-step'].filter(message => message.source.kind === 'user') ?? [],
    [inbox, scoped],
  )
  const pendingSubmissions = useSession(s => s.pendingSubmissions)
  // Submission echoes still awaiting their durable counterpart. `order` is the
  // recompute trigger: durable user material always arrives as an append, and
  // every append replaces the order array.
  const [visibleSubmissions, lastInputTurn] = useMemo(() => {
    if (scoped) return [[], undefined] as const
    if (pendingSubmissions.length === 0) return [pendingSubmissions, undefined] as const
    const observed = observedInputs(order, nodeStore)
    return [pendingSubmissions.filter(submission => (
      submission.placement !== 'queued' && !observed.rpcIds.has(submission.requestId)
    )), observed.lastInputTurn] as const
  }, [pendingSubmissions, order, nodeStore, scoped])
  const pendingInputs = useMemo(() => {
    if (scoped) return []
    const local = new Map(visibleSubmissions.map(submission => [submission.requestId, submission]))
    // Admitted local identities outlive their bubbles until the Inbox claim watermark.
    const localIds = new Set(pendingSubmissions.filter(submission => submission.placement !== 'queued')
      .map(submission => submission.requestId))
    const pending = inboxSteering.flatMap<PendingInput>((item) => {
      const source = item.source
      if (source.kind !== 'user' || !('rpcId' in source)) return [item]
      const submission = local.get(source.rpcId)
      if (submission === undefined) return localIds.has(source.rpcId) ? [] : [item]
      local.delete(source.rpcId)
      return [submission]
    })
    return [...pending, ...local.values()]
  }, [inboxSteering, pendingSubmissions, scoped, visibleSubmissions])
  // The Inbox still lists the message that starts a Turn for a moment after its row is shown.
  const queuedForTurn = useMemo(() => {
    const waiting = scoped ? [] : inbox?.['next-turn'].filter(message => message.source.kind === 'user') ?? []
    if (waiting.length === 0) return false
    const { rpcIds } = observedInputs(order, nodeStore)
    return waiting.some(({ source }) => source.kind !== 'user' || !('rpcId' in source) || !rpcIds.has(source.rpcId))
  }, [inbox, nodeStore, order, scoped])
  const lastKey = order.at(-1) ?? null
  // Until the running Turn shows its first row, the waiting message is the one that starts it.
  const turnShown = openTurnShown(nodeStore, order)
  // A running agent takes steering input after its current step and queued input after its Turn.
  const queuedAfter = !running || scoped || !turnShown ? undefined
    : pendingInputs.some(item => 'source' in item || item.placement === 'steering') ? 'step'
      : queuedForTurn ? 'turn' : undefined
  const deferCollapse = deferCompletedTurns
    && !pendingInputs.some(item => 'requestId' in item && item.placement === 'transcript')

  const firstKey = order[0]
  const firstSeq = firstKey === undefined ? null : nodeStore.get(firstKey)?.anchorSeq ?? null
  const latestSteering = pendingInputs.findLast(item => 'source' in item)
  const steeringId = latestSteering?.source.kind === 'user' && 'rpcId' in latestSteering.source
    ? latestSteering.source.rpcId : latestSteering?.id ?? null
  const embeddedPosition = useRef<ChatScrollPosition | null>(null)
  const embeddedScroll = useMemo(() => ({
    read: () => embeddedPosition.current,
    save: (position: ChatScrollPosition | null) => { embeddedPosition.current = position },
  }), [])
  const scroll = useChatScroll({
    ready: openState === 'open',
    order, firstSeq, lastKey, running, loadingOlder, hasMore,
    chatScroll: scoped ? embeddedScroll : chatScroll,
    loadOlder, loadThrough, deferCompletedTurns,
    lastIsUser: lastKey !== null && nodeStore.get(lastKey)?.kind === 'user',
    steeringId,
    submissionId: visibleSubmissions.at(-1)?.requestId ?? null,
    loadedTurns: scoped ? EMPTY_TURN_NAVIGATION : turnNavigationItems,
    transcriptView,
  })
  const deepLinkAttempt = useRef<SessionDeepLinkAnchor | null>(null)
  const desiredDeepLink = useRef<SessionDeepLinkAnchor | null>(null)
  const highlightTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const highlightedEl = useRef<HTMLElement | null>(null)
  useEffect(() => {
    desiredDeepLink.current = openState === 'open' ? deepLink : null
    deepLinkAttempt.current = null
    setLoadedDeepLink(null)
    return () => { desiredDeepLink.current = null }
  }, [deepLink, openState])
  useEffect(() => {
    if (deepLink === null || openState !== 'open' || loadingOlder || deepLinkAttempt.current === deepLink) return
    deepLinkAttempt.current = deepLink
    if (deepLink.turnSeq === undefined) {
      setLoadedDeepLink(deepLink)
      return
    }
    void loadThrough(deepLink.turnSeq as SessionSeq).then(() => {
      if (desiredDeepLink.current === deepLink) setLoadedDeepLink(deepLink)
    }, () => {
      if (desiredDeepLink.current === deepLink) setLoadedDeepLink(deepLink)
    })
  }, [deepLink, openState, loadingOlder, loadThrough])
  useEffect(() => () => {
    if (highlightTimer.current !== null) clearTimeout(highlightTimer.current)
    highlightedEl.current?.removeAttribute('data-deep-link-highlight')
    highlightedEl.current = null
  }, [])

  useLayoutEffect(() => {
    if (destination === null || loadedDestination !== destination || !scroll.initialized) return
    const node = findMessageNode(nodeStore.values(), destination.seq)
    if (node === undefined) {
      setNavigationError(t('navigation.unavailable'))
      acknowledgeNavigation(destination)
      return
    }
    const process = nodeStore.processSource(node.key).getSnapshot()
    if (process !== undefined) actions.setTurnProcessOpen(process.spec.turn, process.spec.answerStep ?? 0, true)
    return requestNextFrame(() => {
      if (!scroll.navigateToMessage(node.key)) setNavigationError(t('navigation.unavailable'))
      acknowledgeNavigation(destination)
    })
  }, [destination, loadedDestination, scroll.initialized, scroll.navigateToMessage, nodeStore, order, actions, acknowledgeNavigation, t])

  useLayoutEffect(() => {
    if (deepLink === null || loadedDeepLink !== deepLink || !scroll.initialized) return
    const node = findDeepLinkNode(nodeStore, deepLink)
    if (node === undefined) {
      acknowledgeDeepLink?.(deepLink)
      return
    }
    const process = nodeStore.processSource(node.key).getSnapshot()
    if (process !== undefined) actions.setTurnProcessOpen(process.spec.turn, process.spec.answerStep ?? 0, true)
    return requestNextFrame(() => {
      scroll.navigateToMessage(node.key)
      const rootEl = scroll.columnRef.current
      if (rootEl !== null) {
        let targetEl: HTMLElement | null = null
        for (const candidate of rootEl.querySelectorAll<HTMLElement>('[data-chat-node-key]')) {
          if (candidate.getAttribute('data-chat-node-key') === node.key) {
            targetEl = candidate
            break
          }
        }
        if (targetEl !== null) {
          if (highlightTimer.current !== null) clearTimeout(highlightTimer.current)
          highlightedEl.current?.removeAttribute('data-deep-link-highlight')
          targetEl.setAttribute('data-deep-link-highlight', 'true')
          highlightedEl.current = targetEl
          highlightTimer.current = setTimeout(() => {
            targetEl.removeAttribute('data-deep-link-highlight')
            if (highlightedEl.current === targetEl) highlightedEl.current = null
            highlightTimer.current = null
          }, DEEP_LINK_HIGHLIGHT_MS)
        }
      }
      acknowledgeDeepLink?.(deepLink)
    })
  }, [
    deepLink, loadedDeepLink, scroll.initialized, scroll.navigateToMessage,
    scroll.columnRef, nodeStore, order, actions, acknowledgeDeepLink,
  ])
  const flowContext = useMemo<ChatFlowHookContext>(() => ({ motion: scroll.motion }), [scroll.motion])
  // A shared scrollport lies outside this view; it gives up browser anchoring while the view follows the end.
  useLayoutEffect(() => {
    const scroller = scroll.followingTail ? scroll.listRef.current?.closest('[data-conversation-scroll]') : null
    if (scroller === null || scroller === undefined) return
    scroller.setAttribute('data-chat-tail-followed', '')
    return () => { scroller.removeAttribute('data-chat-tail-followed') }
  }, [scroll.followingTail, scroll.listRef])
  const olderShown = hasMore && (!scoped || entries.length === 0)

  return (
    <div className={css.frame}>
      {navigationError === null ? null : <ErrorBar onDismiss={() => { setNavigationError(null) }}>{navigationError}</ErrorBar>}
      {!scoped && scroll.initialized && (
        <TurnNavigator
          items={railItems}
          activeTurn={scroll.activeTurn}
          busyTurn={scroll.busyTurn}
          onNavigate={scroll.navigateToTurn}
          t={t}
        />
      )}
      <div className={css.root} data-chat-following-tail={scroll.followingTail ? '' : undefined}>
        <div ref={scroll.listRef} className={css.scroll}>
          <div ref={scroll.columnRef} className={css.column} data-chat-flow="" data-chat-column=""
            data-chat-older={olderShown ? '' : undefined}
            data-chat-motion={deferCompletedTurns && scroll.initialized
              && (running || motionTail || pendingInputs.length > 0) ? '' : undefined}>
            {openState === 'loading' && <div className={css.hint}>{t('chat.loadingHistory')}</div>}
            {openState === 'error' && openError !== null && <OpenFailure error={openError} empty={entries.length === 0} t={t} />}
            {olderShown && (
              <div className={css.older}>
                <Button variant="secondary" size="sm" disabled={loadingOlder} onClick={scroll.loadEarlier}>
                  {loadingOlder ? t('loading') : t('chat.loadOlder')}
                </Button>
              </div>
            )}
            {scoped && openState === 'open' && !hasMore && entries.length === 0 && (
              <EmptyState illustration="messages" title={t('chat.originUnavailableTitle')} body={t('chat.originUnavailable')} />
            )}
            <MarkdownDelegateProvider openFile={requestOpenFile} openExternalLink={openExternalLink}
              openInternalLink={openInternalLink} onActionPrompt={onActionPrompt} fileImages={fileImages}>
              {renderSlot('conversation.chat.flow', {
                entries, pendingInputs, lastInputTurn, deferCollapse,
                cwd, openFile: requestOpenFile, inspectCall, forkAt: setBranchFrom, editMessage, archived, loadImage, fileMentions,
              }, { hookContext: flowContext })}
            </MarkdownDelegateProvider>
            {queuedAfter !== undefined && (
              <div className={css.queued} data-chat-queued="">
                <span className={css.queuedDot} aria-hidden="true" />
                {agentName === undefined ? t(`queued.${queuedAfter}Unnamed`) : t(`queued.${queuedAfter}`, { agent: agentName })}
              </div>
            )}
            {/* No pending placeholders: questions (ui-user-questions) and approvals
                (ApprovalPanel) both take over the composer, so a flow card would
                double-render the same wait. */}
          </div>
          {/* Fold room is reclaimed by viewport scroll, content-growth, and display-mode policies. */}
          <div className={css.turnSpacer} data-chat-turn-spacer aria-hidden="true" />
        </div>
      </div>
      {running && (
        <span className={a11yCss.visuallyHidden} role="status" aria-live="polite" aria-atomic="true"
          data-chat-running="">{t('chat.running')}</span>
      )}
      {!scoped && !scroll.followingTail && (
        <div className={css.toBottomSlot} data-chat-to-bottom="">
          <Button variant="secondary"
            className={css.toBottom}
            aria-label={t('chat.toBottom')}
            onClick={scroll.returnToBottom}
          >
            <IconChevronDownOutlineRegular />
          </Button>
        </div>
      )}
      {fileOpenError !== null && (
        <FileOpenErrorDialog
          message={fileOpenError.message}
          busy={fileOpenBusy}
          onClose={closeFileOpenError}
          onRetry={() => { requestOpenFile(fileOpenError.path) }}
          t={t}
        />
      )}
      {branching !== undefined && branchFrom !== undefined && (
        <BranchDialog
          key={branchFrom}
          points={branchPoints(branching, branchFrom)}
          from={branchFrom}
          defaultName={proposedBranchName(sessionTitle(), t)}
          forkAt={forkAt}
          openBranch={openBranch}
          workspaceRow={owner => renderSlot('conversation.chat.branch.workspace', owner)}
          onClose={() => { setBranchFrom(undefined) }}
          t={t}
        />
      )}
    </div>
  )
}

function proposedBranchName(title: string | undefined, t: ChatViewSlotProps['t']): string {
  return title === undefined || title === '' ? t('branch.untitled') : t('branch.defaultName', { title })
}

/** In-page Host open-path refusal: the wire reason plus a retry of the same path. */
function FileOpenErrorDialog({
  message, busy, onClose, onRetry, t,
}: {
  message: string
  busy: boolean
  onClose: () => void
  onRetry: () => void
  t: ChatViewSlotProps['t']
}) {
  return (
    <Modal
      open
      onClose={onClose}
      closeLabel={t('close')}
      title={t('fileOpen.title')}
      description={message}
      footer={(
        <>
          <Button variant="ghost" className={css.modalAction} onClick={onClose}>{t('cancel')}</Button>
          <Button variant="primary" className={css.modalAction} disabled={busy} onClick={onRetry}>{t('retry')}</Button>
        </>
      )}
    />
  )
}
