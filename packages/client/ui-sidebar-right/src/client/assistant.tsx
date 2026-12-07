/** Normal Conversation content hosted by the existing right sidebar. */
import { useState } from 'react'
import { IconAgentPresetOutlineRegular, IconSparkleRegular, Tooltip } from '@moonweaveai/orsus-client-ui-primitives'
import type { InjectFace, PropsLocale, PropsRenderFactories, PropsRuntime } from '@moonweaveai/orsus-client-ui-slots'
import type { ConversationContentInputProps } from '@moonweaveai/orsus-client-ui-conversation/client'
import type { SessionListState } from '@moonweaveai/orsus-api-session-controller/client'
import type { WorkspaceView } from '@moonweaveai/orsus-api-workspace-controller/client'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type { ObservableSnapshot } from '@moonweaveai/orsus-client-store'
import type { ShortcutCatalogEntry } from '@moonweaveai/orsus-client-shortcuts/client'
import type { SessionHierarchyState, WorkspaceSpaceScope } from '@moonweaveai/orsus-client-ui-workspace/client'
import { AssistantSessionPicker, assistantSessionChoices } from './assistant-session-picker.tsx'
import css from './assistant.module.css'

/** Plain launch operation supplied by the sidebar owner. */
export interface AssistantLauncherInjected {
  readonly openAssistant: () => Promise<void>
  /** Shortcut catalog and assistant open state behind the button's active state and shortcut hint. */
  readonly hooks: {
    readonly shortcuts: ObservableSnapshot<readonly ShortcutCatalogEntry[]>
    readonly assistant: ObservableSnapshot<{ readonly open: boolean }>
  }
}

/** Workspace selection owned by the retained assistant occurrence. */
export interface AssistantConversationInjected {
  readonly openWorkspace: NonNullable<ConversationContentInputProps['openWorkspace']>
  readonly selectSession: (sessionId: SessionId) => Promise<void>
  readonly isSessionAdmitted?: (
    sessionId: SessionId,
    catalog: SessionListState,
    workspaces: readonly WorkspaceView[],
  ) => boolean
  readonly hooks: {
    readonly assistantHierarchy: ObservableSnapshot<SessionHierarchyState>
    readonly assistantSpaceScope: ObservableSnapshot<WorkspaceSpaceScope>
  }
}

/**
 * Offer the conversation assistant on application panels that share the work area.
 * @param props - panel selection, localized copy, and the real Session opener.
 * @returns the quiet top-bar icon button and any opening error.
 */
export function AssistantLauncher({ usePanelInfo, useShortcuts, useAssistant, openAssistant, t }:
PropsRuntime<'shell.topbar'> & PropsLocale<'sidebarRight'> & InjectFace<AssistantLauncherInjected>) {
  const shortcut = useShortcuts(rows => rows.find(row => row.id === 'assistant.open'))
  const open = useAssistant(value => value.open)
  const showLauncher = usePanelInfo(({ activePanelId }) => activePanelId !== null && activePanelId !== 'sessions')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  if (!showLauncher) return null
  return <div className={css.launcher}>
    {error === null ? null : <p className={css.error} role="alert">{error}</p>}
    <Tooltip label={t('assistant.open')} shortcutKeys={shortcut?.keys} side="bottom"><button type="button" className={css.button}
      data-active={open || undefined} aria-label={t('assistant.open')} aria-keyshortcuts={shortcut?.aria} disabled={pending} onClick={() => {
        setPending(true); setError(null)
        void openAssistant().catch(() => { setError(t('assistant.failed')) }).finally(() => { setPending(false) })
      }}><IconSparkleRegular size={16} /><span>{t('assistant.ask')}</span>
      {!open && shortcut !== undefined && <kbd className={css.kbd} aria-hidden="true">{shortcut.keys.join('')}</kbd>}</button></Tooltip>
  </div>
}

/**
 * Render the same transcript and composer used by full conversations.
 * @param props - framework factory renderer in the retained Session scope.
 * @returns the production Conversation content.
 */
export function AssistantConversation({ sessionId, useSession, useSessions, useWorkspaces, useConversation,
  useAssistantHierarchy, useAssistantSpaceScope, isSessionAdmitted, renderFactorySlot, openWorkspace, selectSession, t }:
PropsRuntime<'sidebar.right.pane.tab'> & PropsRenderFactories & PropsLocale<'sidebarRight'>
& InjectFace<AssistantConversationInjected>) {
  const [error, setError] = useState<string | null>(null)
  const session = useSession(value => value)
  const conversation = useConversation(value => value)
  const catalog = useSessions(value => value)
  const workspaces = useWorkspaces(value => value.items)
  const hierarchy = useAssistantHierarchy(value => value)
  // Subscribe to Space changes so choices re-derive immediately on Space switches.
  useAssistantSpaceScope(value => value)
  const summaryBlank = catalog.byId[sessionId]?.blank
  const choices = assistantSessionChoices(catalog, hierarchy, {
    currentSessionId: sessionId,
    ...(isSessionAdmitted === undefined
      ? {}
      : { isAdmitted: id => isSessionAdmitted(id, catalog, workspaces) }),
  })
  const blank = conversation.activeTargets.size === 0 && (session.blank || session.awaitingFirstTurn)
    && !session.running && !session.promptAttempted
  const settling = (blank && session.openState === 'loading' && summaryBlank !== true)
    || (session.subagent?.address.mode === 'continuable' && session.subagent.parentAvailable === undefined)
  const hero = blank && (session.openState === 'open' || summaryBlank === true)
  return <div className={css.conversation}>{error === null ? null : <p className={css.error} role="alert">{error}</p>}
    <AssistantSessionPicker sessionId={sessionId} choices={choices} pending={hierarchy.pending || catalog.phase === 'pending'}
      failed={hierarchy.error !== null} t={t} onSelect={async (selectedId) => {
        setError(null)
        try { await selectSession(selectedId) }
        catch (error: unknown) {
          console.error('Assistant conversation selection failed:', error)
          setError(t('assistant.failed'))
        }
      }} />
    {renderFactorySlot('conversation.content', {
      variant: 'embedded', phase: settling ? 'settling' : hero ? 'hero' : 'active', hero,
      openWorkspace: async (workspaceId, prepare) => {
        setError(null)
        try {
          await openWorkspace(workspaceId, prepare)
        } catch (error: unknown) {
          setError(t('assistant.failed'))
          throw error
        }
      },
    })}</div>
}

/**
 * Give the conversation tab its existing agent glyph.
 * @param props - tab metadata bound by the sidebar.
 * @returns the icon and localized tab title.
 */
export function AssistantTitle({ useTabInfo }: PropsRuntime<'sidebar.right.pane.tab.title'>) {
  const { tab } = useTabInfo()
  return <><IconAgentPresetOutlineRegular size={16} />{tab.title}</>
}
