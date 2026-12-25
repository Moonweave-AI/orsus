/**
 * Parallel Side Question tab (`kind: 'side-chat'`, `multiple: true`, `keepMounted: true`).
 * Opens one real parallel Session per tab in the same workspace, renders its embedded
 * Conversation via `<SessionProvider>`, and offers one-click promotion to the main view.
 * @module @moonweaveai/orsus-experimental-client-ui-session-workbench/client/SideChatTab
 */

import { useCallback, useEffect, useState, useSyncExternalStore, type ReactNode } from 'react'
import { ExternalLink, MessageSquare, SendHorizontal, Square } from 'lucide-react'
import { Button, ErrorState, IconButton, isComposingKey, SkeletonRows } from '@moonweaveai/orsus-client-ui-primitives'
import type { ObservableSnapshot } from '@moonweaveai/orsus-client-store'
import type { SessionReference } from '@moonweaveai/orsus-api-session-controller/client'
import type { ConversationViewsProps } from '@moonweaveai/orsus-client-ui-conversation/client'
import type {
  InjectFace,
  PropsLocale,
  PropsRenderFactories,
  PropsRenderSlots,
  PropsRuntime,
} from '@moonweaveai/orsus-client-ui-slots'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type { NS } from './locales.ts'
import css from './Workbench.module.css'

/** Services injected into {@link SideChatTab}. */
export interface SideChatInjected {
  /**
   * Open the tab's parallel Session in the parent Session's workspace. The first call creates it; later calls for the
   * same tab return the same reference, which the owner releases when the tab closes. A failed creation can be retried.
   */
  readonly openParallelSession: (parentSessionId: SessionId, tabSignal: AbortSignal) => Promise<SessionReference>
  /** Promote the parallel Session into the primary Conversation view. */
  readonly openInMainView: (childSessionId: SessionId) => void
  /** Text of the latest message sent in the parallel Session; undefined when its window is not loaded. */
  readonly latestQuestion: (childSessionId: SessionId) => ObservableSnapshot<string | undefined> | undefined
  /** Put text into the composer of the parent Session without sending it. */
  readonly moveToMain: (parentSessionId: SessionId, text: string) => void
}

/** Full props received by {@link SideChatTab}. */
export type SideChatTabProps =
  & PropsRuntime<'sidebar.right.pane.tab'>
  & PropsRenderSlots<'workbench.sidechat.conversation'>
  & PropsLocale<typeof NS>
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

  return renderFactorySlot('conversation.content', { variant: 'embedded', phase, hero: false, composerFallback }, {
    slots: { views: FixedSideChatView },
  })
}

/**
 * Render a parallel Orsus Session inside a right-sidebar Side Question tab.
 * @param props - parent Session scope, tab metadata, and parallel-session lifecycle callbacks.
 * @returns context line and embedded Conversation.
 */
export function SideChatTab(props: SideChatTabProps): ReactNode {
  const { sessionId, useTabInfo, SessionProvider, renderSlot, openParallelSession, openInMainView, latestQuestion, moveToMain, t } = props
  const { signal } = useTabInfo().tab
  const [reference, setReference] = useState<SessionReference | null>(null)
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let current = true
    setFailed(false)
    void openParallelSession(sessionId, signal).then(
      (opened) => { if (current) setReference(opened) },
      () => { if (current) setFailed(true) },
    )
    return () => {
      current = false
      setReference(null)
    }
  }, [sessionId, openParallelSession, signal, attempt])

  const childId = reference?.sessionId
  const subscribe = useCallback((listener: () => void) =>
    (childId === undefined ? undefined : latestQuestion(childId)?.subscribe(listener)) ?? (() => undefined), [childId, latestQuestion])
  const question = useSyncExternalStore(subscribe, () => childId === undefined ? undefined : latestQuestion(childId)?.getSnapshot())

  return (
    <div className={css.tabShell} data-workbench-sidechat="">
      <div className={css.sideChatContext}>
        <p>{t('sideChat.context')}</p>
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

      <div className={css.sideChatBody}>
        {failed
          ? (
            <ErrorState
              compact illustration="messages" title={t('sideChat.errorTitle')} desc={t('sideChat.error')}
              retryLabel={t('sideChat.retry')} onRetry={() => { setAttempt(count => count + 1) }}
            />
          )
          : reference === null
            ? <SkeletonRows label={t('sideChat.creating')} />
            : (
              <SessionProvider session={reference}>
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
