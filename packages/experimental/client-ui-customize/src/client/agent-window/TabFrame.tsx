/**
 * Shared store subscription hook, pane frame, outcome toast, and guide entry for agent-window right-sidebar tabs.
 * @module @moonweaveai/orsus-experimental-client-ui-customize/agent-window/TabFrame
 */
import { useEffect, useSyncExternalStore, type ReactNode } from 'react'
import { Toast } from '@moonweaveai/orsus-client-ui-primitives'
import type {
  SidebarRightGuideEntryOwnerProps, UseSidebarRightTabInfo,
} from '@moonweaveai/orsus-client-ui-sidebar-right/client'
import type { OutcomeNotice } from '../outcome-notice.ts'
import type { AgentWindowBridge } from './services.ts'
import css from './agent-window.module.css'

/** Live snapshots and tab controller returned by {@link useAgentWindowTab}. */
export interface AgentWindowTabState {
  readonly tab: ReturnType<UseSidebarRightTabInfo>['tab']
  readonly model: ReturnType<AgentWindowBridge['customizeSource']['getSnapshot']>
  readonly apps: ReturnType<AgentWindowBridge['appsSource']['getSnapshot']>
  readonly agent: ReturnType<AgentWindowBridge['resolveAgent']>
}

/**
 * Subscribe an agent-window tab to the customize store, apps directory, and Session agent, and bind its refresh action.
 * @param bridge - agent-window service bridge.
 * @param sessionId - enclosing Session id.
 * @param useTabInfo - right-sidebar tab info hook.
 * @param onRefresh - optional refresh handler overriding `bridge.reloadAll`.
 * @returns live store snapshots and the enclosing tab handle.
 */
export function useAgentWindowTab(
  bridge: AgentWindowBridge,
  sessionId: string,
  useTabInfo: UseSidebarRightTabInfo,
  onRefresh?: () => void,
): AgentWindowTabState {
  const { tab } = useTabInfo()
  const model = useSyncExternalStore(
    bridge.customizeSource.subscribe,
    bridge.customizeSource.getSnapshot,
    bridge.customizeSource.getSnapshot,
  )
  const apps = useSyncExternalStore(
    bridge.appsSource.subscribe,
    bridge.appsSource.getSnapshot,
    bridge.appsSource.getSnapshot,
  )
  const agent = useSyncExternalStore(
    bridge.subscribeAgent,
    () => bridge.resolveAgent(sessionId),
    () => bridge.resolveAgent(sessionId),
  )
  const refresh = onRefresh ?? bridge.reloadAll
  useEffect(() => {
    return tab.actions.bindCommands({ refresh })
  }, [tab.actions, refresh])
  return { tab, model, apps, agent }
}

/**
 * Render the transient outcome toast for an agent-window surface when a notice is active.
 * @param props - active notice and clear callback.
 * @returns the toast element, or `null` when no notice is active.
 */
export function AgentWindowNoticeToast({
  notice,
  onClear,
}: {
  readonly notice: OutcomeNotice | null
  readonly onClear: () => void
}): ReactNode {
  if (notice === null) return null
  return (
    <Toast
      text={notice.text}
      {...(notice.tone === 'success' ? { tone: 'success' as const } : {})}
      onDone={onClear}
    />
  )
}

/** Props passed to {@link AgentWindowTabFrame}. */
export interface AgentWindowTabFrameProps {
  readonly tabId: 'automations' | 'customize'
  readonly online: boolean
  readonly viewer: boolean
  readonly t: AgentWindowBridge['t']
  readonly notice: OutcomeNotice | null
  readonly onClearNotice: () => void
  readonly overlays?: ReactNode
  readonly children: ReactNode
}

/**
 * Render the outer pane, offline and viewer banners, modal overlays, and outcome toast for an agent-window tab.
 * @param props - tab identifier, connection and viewer flags, active notice, overlays, and body content.
 * @returns the framed tab pane element.
 */
export function AgentWindowTabFrame({
  tabId,
  online,
  viewer,
  t,
  notice,
  onClearNotice,
  overlays,
  children,
}: AgentWindowTabFrameProps): ReactNode {
  return (
    <div className={css.pane} data-agent-window-tab={tabId}>
      <div className={css.body}>
        {!online && (
          <div className={css.banner} role="status">{t('offline')}</div>
        )}
        {viewer && (
          <div className={`${css.banner} ${css.bannerNeutral}`} role="status">{t('viewerNotice')}</div>
        )}
        {children}
      </div>
      {overlays}
      <AgentWindowNoticeToast notice={notice} onClear={onClearNotice} />
    </div>
  )
}

/**
 * Render a right-sidebar blank-guide launch capsule for an agent-window tab.
 * @param props - guide entry metadata, leading glyph, and enclosing tab info hook.
 * @returns the guide launch button.
 */
export function AgentWindowGuideEntry({
  kind,
  title,
  description,
  icon,
  useTabInfo,
}: SidebarRightGuideEntryOwnerProps & {
  readonly icon: ReactNode
  readonly useTabInfo: UseSidebarRightTabInfo
}): ReactNode {
  const { tab } = useTabInfo()
  return (
    <button
      type="button"
      className={css.guideCard}
      data-sidebar-right-guide-entry={kind}
      onClick={() => { tab.actions.openTab(kind, { replaceTab: true }) }}
    >
      <span className={css.guideIcon} aria-hidden="true">{icon}</span>
      <span className={css.guideText}>
        <span className={css.guideTitle}>{title}</span>
        {description !== undefined && <span className={css.guideDesc}>{description}</span>}
      </span>
    </button>
  )
}
