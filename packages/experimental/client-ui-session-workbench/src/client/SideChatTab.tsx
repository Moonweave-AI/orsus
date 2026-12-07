/**
 * Parallel Side Question tab (`kind: 'side-chat'`, `multiple: true`, `keepMounted: true`).
 * Spawns and retains a real parallel DSH Session in the same workspace, renders its embedded
 * Conversation via `<SessionProvider>`, and offers one-click promotion to the main view.
 * @module @moonweaveai/cantilune-experimental-client-ui-session-workbench/client/SideChatTab
 */

import { useEffect, useState, type ReactNode } from 'react'
import { ExternalLink, MessageSquarePlus } from 'lucide-react'
import type { SessionReference } from '@moonweaveai/cantilune-api-session-controller/client'
import type { ConversationViewsProps } from '@moonweaveai/cantilune-client-ui-conversation/client'
import type {
  InjectFace,
  PropsLocale,
  PropsRenderFactories,
  PropsRenderSlots,
  PropsRuntime,
} from '@moonweaveai/cantilune-client-ui-slots'
import type { SessionId } from '@moonweaveai/cantilune-session/types'
import type { NS } from './locales.ts'
import css from './Workbench.module.css'

/** Services injected into {@link SideChatTab}. */
export interface SideChatInjected {
  /** Create and retain a parallel Session in the parent Session's workspace. */
  readonly openParallelSession: (parentSessionId: SessionId, signal: AbortSignal) => Promise<SessionReference>
  /** Promote the parallel Session into the primary Conversation view. */
  readonly openInMainView: (childSessionId: SessionId) => void
}

/** Full props received by {@link SideChatTab}. */
export type SideChatTabProps =
  & PropsRuntime<'sidebar.right.pane.tab'>
  & PropsRenderSlots<'workbench.sidechat.conversation'>
  & PropsLocale<typeof NS>
  & InjectFace<SideChatInjected>

/** Full props received by {@link SideChatConversationPanel}. */
export type SideChatConversationPanelProps =
  & PropsRuntime<'workbench.sidechat.conversation'>
  & PropsRenderFactories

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
 * @returns embedded Conversation transcript and composer.
 */
export function SideChatConversationPanel(props: SideChatConversationPanelProps): ReactNode {
  const { sessionId, useSession, useConversation, useSessions, renderFactorySlot } = props
  const session = useSession(value => value)
  const conversation = useConversation(value => value)
  const summaryBlank = useSessions(state => state.byId[sessionId]?.blank)
  const active = conversation.activeTargets.size > 0
    || (!session.blank && !session.awaitingFirstTurn)
    || session.running
  const shellPhase = active ? 'active' : session.promptAttempted ? 'engaging' : 'blank'
  const settling = shellPhase === 'blank' && session.openState === 'loading' && summaryBlank !== true
  const hero = shellPhase === 'blank' && (session.openState === 'open' || summaryBlank === true)
  const phase = settling ? 'settling' : hero ? 'hero' : 'active'

  return renderFactorySlot('conversation.content', { variant: 'embedded', phase, hero }, {
    slots: { views: FixedSideChatView },
  })
}

/**
 * Render a parallel DSH Session inside a right-sidebar Side Question tab.
 * @param props - parent Session scope, tab metadata, and parallel-session lifecycle callbacks.
 * @returns header with Open-in-main-view action and embedded Conversation body.
 */
export function SideChatTab(props: SideChatTabProps): ReactNode {
  const { sessionId, SessionProvider, renderSlot, openParallelSession, openInMainView, t } = props
  const [reference, setReference] = useState<SessionReference | null>(null)
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    let activeRef: SessionReference | undefined
    setFailed(false)
    void openParallelSession(sessionId, controller.signal)
      .then((ref) => {
        if (controller.signal.aborted) {
          ref.release()
          return
        }
        activeRef = ref
        setReference(ref)
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true)
      })
    return () => {
      controller.abort()
      activeRef?.release()
      setReference(null)
    }
  }, [sessionId, openParallelSession, attempt])

  return (
    <div className={css.tabShell} data-workbench-sidechat="">
      <div className={css.toolbar}>
        <div className={css.toolbarGroup}>
          <MessageSquarePlus size={14} aria-hidden="true" />
          <span className={css.launcherTitle}>{t('sideChat.title')}</span>
        </div>
        {reference !== null && (
          <button
            type="button"
            className={css.toolbarBtn}
            onClick={() => { openInMainView(reference.sessionId) }}
            data-workbench-sidechat-promote=""
          >
            <ExternalLink size={12} aria-hidden="true" />
            <span>{t('sideChat.openMain')}</span>
          </button>
        )}
      </div>

      <div className={css.sideChatBody}>
        {failed
          ? (
            <div className={css.emptyState}>
              <span>{t('sideChat.error')}</span>
              <button
                type="button"
                className={css.toolbarBtn}
                onClick={() => { setAttempt(count => count + 1) }}
              >
                {t('sideChat.retry')}
              </button>
            </div>
          )
          : reference === null
            ? <div className={css.emptyState}>{t('sideChat.creating')}</div>
            : (
              <SessionProvider session={reference}>
                {renderSlot('workbench.sidechat.conversation', {})}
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
  return <><MessageSquarePlus size={14} aria-hidden="true" /><span>{t('tab.sideChat')}</span></>
}
