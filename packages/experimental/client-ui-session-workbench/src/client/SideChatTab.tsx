/**
 * Parallel Side Question tab (`kind: 'side-chat'`, `multiple: true`, `keepMounted: true`).
 * Opens one real parallel Session per tab in the same workspace, renders its embedded
 * Conversation via `<SessionProvider>`, and offers one-click promotion to the main view.
 * @module @moonweaveai/orsus-experimental-client-ui-session-workbench/client/SideChatTab
 */

import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { ExternalLink, MessageSquare, Pencil, Plus, SendHorizontal, Square } from 'lucide-react'
import { Button, EmptyState, ErrorBar, ErrorState, IconButton, Input, isComposingKey, Select, SkeletonRows } from '@moonweaveai/orsus-client-ui-primitives'
import type { ObservableSnapshot } from '@moonweaveai/orsus-client-store'
import type { SessionReference } from '@moonweaveai/orsus-api-session-controller/client'
import type { ConversationViewsProps } from '@moonweaveai/orsus-client-ui-conversation/client'
import type {
  InjectFace,
  PropsLocale,
  PropsRenderFactories,
  PropsRenderSlots,
  PropsRuntime,
  PropsStore,
} from '@moonweaveai/orsus-client-ui-slots'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type { NS } from './locales.ts'
import type { createSideChatStore } from './side-chat-store.ts'
import css from './Workbench.module.css'

/** Services injected into {@link SideChatTab}. */
export interface SideChatInjected {
  /** Pages still holding a side chat in this parent, including hidden panes. */
  readonly openSideChatPages: (parent: SessionId) => readonly string[]
  /**
   * Restore or create a parallel Session in the parent workspace. Calls for the same tab share one reference
   * until it closes. A failed creation can be retried.
   */
  readonly openParallelSession: (parentSessionId: SessionId, tabSignal: AbortSignal, saved?: SessionId) => Promise<SessionReference>
  /** Release this tab's previous selection before switching its embedded conversation. */
  readonly releaseParallelSession: (tabSignal: AbortSignal) => void
  /** Promote the parallel Session into the primary Conversation view. */
  readonly openInMainView: (childSessionId: SessionId) => void
  /** Whether a Session was deleted or archived, so the history leaves it out. */
  readonly isRemoved?: (sessionId: SessionId) => boolean
  /** Give a side chat a title of the person's own. */
  readonly renameSideChat?: (sessionId: SessionId, title: string) => Promise<void>
  /** Latest question and answer of the parallel Session; undefined when its window is not loaded. */
  readonly latestQuestion: (childSessionId: SessionId) => ObservableSnapshot<string | undefined> | undefined
  /** Put text into the composer of the parent Session without sending it. */
  readonly moveToMain: (parentSessionId: SessionId, text: string) => void
}

/** Full props received by {@link SideChatTab}. */
export type SideChatTabProps =
  & PropsRuntime<'sidebar.right.pane.tab'>
  & PropsRenderSlots<'workbench.sidechat.conversation'>
  & PropsLocale<typeof NS>
  & PropsStore<ReturnType<typeof createSideChatStore>>
  & InjectFace<SideChatInjected>

/** Values the tab passes to its embedded Conversation. */
export interface SideChatConversationOwnerProps {
  /** Move the latest question to the parent Session's composer; undefined before the first question. */
  readonly move: (() => void) | undefined
}

/** Services injected into {@link SideChatConversationPanel}. */
export interface SideChatConversationInjected {
  /** Stop the running turn of the parallel Session. */
  readonly stop: () => void
}

/** Full props received by {@link SideChatConversationPanel}. */
export type SideChatConversationPanelProps =
  & PropsRuntime<'workbench.sidechat.conversation'>
  & PropsRenderSlots<'conversation.side.permission'>
  & PropsRenderFactories
  & PropsLocale<typeof NS>
  & InjectFace<SideChatConversationInjected>

/**
 * Fixed chat view slot used inside the embedded Side Question Conversation.
 * @param props - conversation views slot props.
 * @returns chat conversation session slot.
 */
export function FixedSideChatView(props: ConversationViewsProps): ReactNode {
  return <>{props.renderSlot('conversation.session', { view: 'chat' })}</>
}

/**
 * Render the embedded Conversation content for the parallel Side Question Session.
 * @param props - Session-scoped slot props inside `<SessionProvider>`.
 * @returns embedded Conversation transcript over a one-line question field.
 */
export function SideChatConversationPanel(props: SideChatConversationPanelProps): ReactNode {
  const { sessionId, useSession, useSessions, useInput, inputActions, renderFactorySlot, renderSlot, move, stop, t } = props
  const session = useSession(value => value)
  const summaryBlank = useSessions(state => state.byId[sessionId]?.blank)
  // A side question has no landing page: an unused Session shows the empty transcript over the docked composer.
  const settling = session.blank && !session.promptAttempted && session.openState === 'loading' && summaryBlank !== true
  const phase = settling ? 'settling' : 'active'
  const draft = useInput(state => state.draft)
  const busy = useInput(state => state.phase === 'adjudicating' || state.phase === 'submitting')
  const empty = draft.trim() === ''
  const stops = session.running && empty

  const composerFallback = (
    <>
      {move !== undefined && (
        <Button size="xs" className={css.sideChatMove} onClick={move} data-workbench-sidechat-move="">{t('sideChat.move')}</Button>
      )}
      <div className={css.sideChatFoot}>
        <div className={css.sideChatField}>
          <input
            value={draft}
            readOnly={busy}
            placeholder={t('sideChat.placeholder')}
            aria-label={t('tab.sideChat')}
            onChange={(event) => { inputActions.setDraft(event.target.value) }}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' || isComposingKey(event)) return
              event.preventDefault()
              if (!empty && !busy) inputActions.submit()
            }}
          />
          {renderSlot('conversation.side.permission', { locked: busy })}
          {stops
            ? <IconButton icon={Square} label={t('sideChat.stop')} size="xs" onClick={stop} />
            : <IconButton icon={SendHorizontal} label={t('sideChat.send')} size="xs" disabled={empty || busy}
              onClick={() => { inputActions.submit() }} />}
        </div>
      </div>
    </>
  )

  return (
    <>
      {session.blank && !session.promptAttempted && !settling && (
        <div className={css.sideChatHint}>
          <EmptyState compact centered illustration="messages" title={t('tab.sideChat')} body={t('sideChat.emptyBody')} />
        </div>
      )}
      {renderFactorySlot('conversation.content', { variant: 'embedded', phase, hero: false, composerFallback }, {
        slots: { views: FixedSideChatView },
      })}
    </>
  )
}

/**
 * Render a parallel Orsus Session inside a right-sidebar Side Question tab.
 * @param props - parent Session scope, tab metadata, and parallel-session lifecycle callbacks.
 * @returns context line and embedded Conversation.
 */
export function SideChatTab(props: SideChatTabProps): ReactNode {
  const { contentId } = props.useTabInfo().tab
  return <SideChatPage key={JSON.stringify([props.sessionId, contentId])} {...props} />
}

function SideChatPage(props: SideChatTabProps): ReactNode {
  const { sessionId, useTabInfo, SessionProvider, renderSlot, openParallelSession, openInMainView, latestQuestion, moveToMain, t } = props
  const { signal, contentId, visible } = useTabInfo().tab
  const state = props.useStore(value => value)
  const summaries = props.useSessions(value => value.byId)
  const projections = props.useSessions(value => value.projectionsBySession)
  // The Host keeps each side chat under its parent, so the list survives a restart and another device.
  const stored = (Object.keys(projections) as SessionId[]).filter((id) => {
    const work = (projections[id]?.values as Readonly<Record<string, unknown>> | undefined)?.['sessionWork'] as { readonly kind?: string; readonly ref?: string } | null | undefined
    return work?.kind === 'side-chat' && work.ref?.startsWith(`${sessionId}#`) === true && summaries[id]?.blank !== true
  }).sort((left, right) => (summaries[left]?.updatedAt ?? 0) - (summaries[right]?.updatedAt ?? 0))
  const history = [...new Set([...(state.history ?? Object.values(state.pages)), ...stored])]
    .filter(id => props.isRemoved?.(id) !== true)
  const [saved, setSaved] = useState<SessionId | undefined>(() => {
    const own = state.pages[contentId]
    if (own !== undefined) return own
    const latest = state.latest ?? stored.at(-1)
    if (latest === undefined || (!Object.values(state.pages).includes(latest) && !stored.includes(latest))) return undefined
    // An unmapped sibling may still be opening the same child.
    const occupied = props.openSideChatPages(sessionId).some(address => address !== contentId
      && (state.pages[address] === undefined || state.pages[address] === latest))
    return occupied ? undefined : latest
  })
  const { remember } = props.actions
  const [reference, setReference] = useState<SessionReference | null>(null)
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)

  const choose = (id?: SessionId): void => {
    if (id !== undefined && id === reference?.sessionId) return
    props.releaseParallelSession(signal)
    setReference(null)
    setFailed(false)
    setRenameError(false)
    setSaved(id)
    setAttempt(count => count + 1)
  }

  useEffect(() => {
    let current = true
    setFailed(false)
    void openParallelSession(sessionId, signal, saved).then(
      (opened) => {
        if (!current) return
        setReference(opened)
      },
      () => { if (current) setFailed(true) },
    )
    return () => {
      current = false
      setReference(null)
    }
  }, [sessionId, openParallelSession, signal, attempt, saved])

  useEffect(() => {
    if (reference !== null && (visible || saved === undefined)) remember(contentId, reference.sessionId)
  }, [reference, visible, contentId, remember, saved])

  const childId = reference?.sessionId
  const titleOf = (id: SessionId): string => summaries[id]?.title?.trim() || t('tab.sideChat')
  const [naming, setNaming] = useState<string | undefined>(undefined)
  const [renameError, setRenameError] = useState(false)
  const skipBlurRef = useRef(false)
  const rename = (): void => {
    const title = naming?.trim() ?? ''
    setNaming(undefined)
    if (title !== '' && childId !== undefined && title !== titleOf(childId)) {
      setRenameError(false)
      props.renameSideChat?.(childId, title).catch(() => {
        setRenameError(true)
      })
    }
  }
  const subscribe = useCallback((listener: () => void) =>
    (childId === undefined ? undefined : latestQuestion(childId)?.subscribe(listener)) ?? (() => undefined), [childId, latestQuestion])
  const question = useSyncExternalStore(subscribe, () => childId === undefined ? undefined : latestQuestion(childId)?.getSnapshot())

  return (
    <div className={css.tabShell} data-workbench-sidechat="">
      <div className={css.sideChatContext}>
        {naming === undefined
          ? <Select className={css.sideChatHistory} ariaLabel={t('sideChat.history')} placeholder={t('sideChat.history')}
            disabled={!failed && reference === null} value={childId ?? saved ?? null}
            options={history.map(id => ({ id, label: titleOf(id) })).reverse()}
            onChange={(id) => {
              const target = history.find(child => child === id)
              if (target !== undefined) choose(target)
            }} />
          : <Input className={css.sideChatHistory} autoFocus aria-label={t('sideChat.rename')} value={naming}
            onChange={(event) => { setNaming(event.target.value) }}
            onBlur={() => {
              if (skipBlurRef.current) {
                skipBlurRef.current = false
                return
              }
              rename()
            }}
            onKeyDown={(event) => {
              if (isComposingKey(event)) return
              if (event.key === 'Enter') {
                skipBlurRef.current = true
                rename()
              }
              if (event.key === 'Escape') {
                skipBlurRef.current = true
                setNaming(undefined)
              }
            }} />}
        {reference !== null && props.renameSideChat !== undefined && naming === undefined && (
          <IconButton icon={Pencil} label={t('sideChat.rename')} onClick={() => {
            skipBlurRef.current = false
            setRenameError(false)
            setNaming(titleOf(reference.sessionId))
          }} />
        )}
        <IconButton icon={Plus} label={t('sideChat.new')} disabled={!failed && reference === null} onClick={() => { choose() }} />
        {reference !== null && (
          <Button
            size="xs"
            className={css.promote}
            title={t('sideChat.openMain')}
            aria-label={t('sideChat.openMain')}
            icon={<ExternalLink size={14} aria-hidden="true" />}
            onClick={() => { openInMainView(reference.sessionId) }}
            data-workbench-sidechat-promote=""
          />
        )}
      </div>

      {renameError && <ErrorBar onDismiss={() => { setRenameError(false) }}>{t('sideChat.renameFailed')}</ErrorBar>}

      <div className={css.sideChatBody}>
        {failed
          ? (
            <ErrorState
              compact centered illustration="messages" title={t('sideChat.errorTitle')} desc={t('sideChat.error')}
              retryLabel={t('sideChat.retry')} onRetry={() => { setAttempt(count => count + 1) }}
            />
          )
          : reference === null
            ? <SkeletonRows label={t('sideChat.creating')} />
            : (
              <SessionProvider key={reference.sessionId} session={reference}>
                {renderSlot('workbench.sidechat.conversation', {
                  move: question === undefined ? undefined : () => { moveToMain(sessionId, question) },
                })}
              </SessionProvider>
            )}
      </div>
    </div>
  )
}

/**
 * Tab chip title for {@link SideChatTab}.
 * @param props - sidebar tab title props.
 * @returns icon and localized Side Question label.
 */
export function SideChatTitle(props: PropsRuntime<'sidebar.right.pane.tab.title'> & PropsLocale<typeof NS>): ReactNode {
  const { t } = props
  return <><MessageSquare size={16} aria-hidden="true" /><span>{t('tab.sideChat')}</span></>
}
