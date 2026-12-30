/** Independent Assistant sidebar and top-right launcher, separate from the workspace dock. */
import { useLayoutEffect, useState } from 'react'
import {
  ErrorBar, IconAgentPresetOutlineRegular, IconCloseOutlineRegular, IconMaximizeOutlineRegular,
  IconMinimizeOutlineRegular, IconSparkleRegular, isComposingKey, popupSelector, Toast, Tooltip,
} from '@moonweaveai/orsus-client-ui-primitives'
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
    readonly assistant: ObservableSnapshot<{ readonly open: boolean; readonly tools?: true }>
  }
}

/** Workspace selection and presentation controls owned by the independent Assistant sidebar. */
export interface AssistantSidebarInjected {
  readonly openWorkspace: NonNullable<ConversationContentInputProps['openWorkspace']>
  readonly selectSession: (sessionId: SessionId) => Promise<void>
  readonly closeAssistant: () => void
  readonly toggleWide: () => void
  readonly isSessionAdmitted?: (
    sessionId: SessionId,
    catalog: SessionListState,
    workspaces: readonly WorkspaceView[],
  ) => boolean
  readonly hooks: {
    readonly assistantHierarchy: ObservableSnapshot<SessionHierarchyState>
    readonly assistantSpaceScope: ObservableSnapshot<WorkspaceSpaceScope>
    readonly assistantWide: ObservableSnapshot<boolean>
  }
}

/** Count the panels standing beside the page on the body itself. */
function holdBeside(body: HTMLElement): () => void {
  const change = (by: number): void => {
    const count = Number(body.getAttribute('data-sidebar-right-beside') ?? 0) + by
    if (count > 0) body.setAttribute('data-sidebar-right-beside', String(count))
    else body.removeAttribute('data-sidebar-right-beside')
  }
  change(1)
  return () => { change(-1) }
}

/**
 * Offer the conversation assistant from the top-right chrome on every page, the Conversation included.
 * @param props - localized copy, the assistant open state and shortcut, and the real Session opener.
 * @returns the 28px icon button and any opening error toast.
 */
export function AssistantLauncher({ useShortcuts, useAssistant, openAssistant, t }:
PropsRuntime<'sidebar.right.chrome.leading'> & PropsLocale<'sidebarRight'> & InjectFace<AssistantLauncherInjected>) {
  const shortcut = useShortcuts(rows => rows.find(row => row.id === 'assistant.open'))
  const open = useAssistant(value => value.open && value.tools !== true)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<{ readonly seq: number; readonly text: string } | null>(null)
  return <div className={css.launcher}>
    {error === null ? null : <Toast key={error.seq} text={error.text} onDone={() => { setError(null) }} />}
    <Tooltip label={t('assistant.ask')} shortcutKeys={shortcut?.keys} side="bottom"><button type="button" className={css.button}
      data-active={open || undefined} aria-expanded={open} aria-label={t('assistant.ask')} aria-keyshortcuts={shortcut?.aria} disabled={pending} onClick={() => {
        setPending(true); setError(null)
        void openAssistant().catch(() => { setError({ seq: Date.now(), text: t('assistant.failed') }) }).finally(() => { setPending(false) })
      }}><IconSparkleRegular size={16} /></button></Tooltip>
  </div>
}

/**
 * Independent Assistant sidebar rendered in the right column without touching the workspace dock.
 * @param props - framework factory renderer, geometry, session hooks, and presentation controls.
 * @returns the standalone Assistant sidebar panel.
 */
export function AssistantSidebar({
  sessionId, width, below, open, useSession, useSessions, useWorkspaces, useConversation,
  useAssistantHierarchy, useAssistantSpaceScope, useAssistantWide, isSessionAdmitted,
  renderFactorySlot, openWorkspace, selectSession, closeAssistant, toggleWide, t,
}: PropsRuntime<'rightbar.assistant'> & PropsRenderFactories & PropsLocale<'sidebarRight'>
& InjectFace<AssistantSidebarInjected>) {
  const [error, setError] = useState<string | null>(null)
  const wide = useAssistantWide(value => value)
  const session = useSession(value => value)
  const conversation = useConversation(value => value)
  const catalog = useSessions(value => value)
  const workspaces = useWorkspaces(value => value.items)
  const hierarchy = useAssistantHierarchy(value => value)
  // Subscribe to Space changes so choices re-derive immediately on Space switches.
  useAssistantSpaceScope(value => value)
  const beside = open && !wide && !below
  useLayoutEffect(() => beside ? holdBeside(document.body) : undefined, [beside])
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
  const modeLabel = wide ? t('chrome.exitFullscreen') : t('chrome.toFullscreen')
  const ModeGlyph = wide ? IconMinimizeOutlineRegular : IconMaximizeOutlineRegular

  return (
    <div
      className={css.panel}
      style={{ width: wide ? '100%' : below ? undefined : width }}
      data-sidebar-right-assistant-panel={wide ? 'fullscreen' : below ? 'bottom' : 'push'}
      data-sidebar-right-open={open || undefined}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || isComposingKey(event) || event.defaultPrevented || !(event.target instanceof Element)
          || event.target.closest(`input,textarea,[contenteditable],[role=dialog],${popupSelector}`)) return
        event.preventDefault()
        if (wide) toggleWide()
        else closeAssistant()
      }}
    >
      <div className={css.header} data-assistant-header="">
        <span className={css.headerTitle}>
          <IconAgentPresetOutlineRegular size={16} />
          <span>{t('assistant.open')}</span>
        </span>
        <div className={css.headerActions}>
          <Tooltip label={modeLabel} side="bottom" delayMs={500}>
            <button
              type="button"
              className={css.iconButton}
              aria-label={modeLabel}
              data-sidebar-right-mode={wide ? 'push' : 'fullscreen'}
              onClick={toggleWide}
            >
              <ModeGlyph size={16} />
            </button>
          </Tooltip>
          <Tooltip label={t('assistant.close')} side="bottom" delayMs={500}>
            <button
              type="button"
              className={css.iconButton}
              aria-label={t('assistant.close')}
              data-assistant-close=""
              onClick={closeAssistant}
            >
              <IconCloseOutlineRegular size={16} />
            </button>
          </Tooltip>
        </div>
      </div>
      <div className={css.conversation}>
        {error === null ? null : <ErrorBar onDismiss={() => { setError(null) }}>{error}</ErrorBar>}
        <AssistantSessionPicker
          sessionId={sessionId}
          choices={choices}
          pending={hierarchy.pending || catalog.phase === 'pending'}
          failed={hierarchy.error !== null}
          t={t}
          onSelect={async (selectedId) => {
            setError(null)
            try { await selectSession(selectedId) }
            catch (cause: unknown) {
              console.error('Assistant conversation selection failed:', cause)
              setError(t('assistant.failed'))
            }
          }}
        />
        {renderFactorySlot('conversation.content', {
          variant: 'embedded',
          phase: settling ? 'settling' : hero ? 'hero' : 'active',
          hero,
          openWorkspace: async (workspaceId, prepare) => {
            setError(null)
            try {
              await openWorkspace(workspaceId, prepare)
            } catch (cause: unknown) {
              setError(t('assistant.failed'))
              throw cause
            }
          },
        })}
      </div>
    </div>
  )
}
