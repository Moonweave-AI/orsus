/** Slot-owned tab information derived from framework-bound store and navigation hooks. */
import type { ShortcutCatalogEntry } from '@moonweaveai/orsus-client-shortcuts/client'
import { useMemo } from 'react'
import { findTabPane } from '@moonweaveai/orsus-client-ui-dockkit'
import type { TabId } from '@moonweaveai/orsus-client-ui-dockkit'
import type { KeyedSnapshotSelectorHook, PropsStore, SlotHookFactory } from '@moonweaveai/orsus-client-ui-slots'
import type { SidebarRightTabActions, SidebarRightTabNavigation, UseSidebarRightTabInfo } from './contract/slots.ts'
import type { createSidebarRightStore } from './stores.ts'

/** Stable dispatch identity and framework hooks; never passed as tab component props. */
export interface TabHookContext {
  readonly shortcuts: readonly ShortcutCatalogEntry[]
  readonly tabId: TabId
  readonly title: boolean
  readonly active: boolean
  /** Whether the body is shown in its own window, independent of the panel and of the selected Session. */
  readonly detached?: boolean
  readonly signal: AbortSignal
  readonly actions: SidebarRightTabActions
  readonly useStore: PropsStore<ReturnType<typeof createSidebarRightStore>>['useStore']
  readonly useTabNavigation: KeyedSnapshotSelectorHook<SidebarRightTabNavigation>
}

/**
 * Bind a tab occurrence without subscribing or creating records during factory evaluation.
 * @param standard - framework session identity.
 * @param context - stable record lifetime and framework-bound readers.
 * @returns the tab information hook.
 */
export const tabInfoFactory: SlotHookFactory<'sidebar.right.pane.tab', UseSidebarRightTabInfo> = (standard, context) => {
  const { sessionId } = standard
  const { tabId, title, active, detached = false, signal, actions, useStore, useTabNavigation, shortcuts } = context
  return function useTabInfo() {
    const layout = useStore(state => state.bySession[sessionId]?.layout)
    const navigation = useTabNavigation(tabId)
    return useMemo(() => {
      const tab = layout?.tabs[tabId]
      if (layout === undefined || tab === undefined || navigation === undefined) {
        throw new Error(`sidebarRight: tab "${tabId}" is not committed in session "${sessionId}"`)
      }
      const pane = findTabPane(layout, tabId)
      return {
        sidebar: { expanded: layout.expanded },
        panel: { id: pane.id },
        tab: {
          ...tab,
          detached,
          visible: detached || active && (pane.host === 'float' || (layout.expanded && (title || pane.activeTabId === tabId))),
          navigation,
          signal,
          actions,
          refreshShortcut: shortcuts.find(row => row.id === 'page.refresh'),
        },
      }
    }, [layout, navigation, tabId, title, active, detached, signal, actions, shortcuts])
  }
}

/**
 * Forward the framework-bound tab hook to guide content.
 * @param _standard - the guide's framework standard props.
 * @param useTabInfo - the enclosing tab's framework-bound reader.
 * @returns the same reader for the replacement.
 */
export const guideTabInfoFactory =
  (_standard: unknown, useTabInfo: UseSidebarRightTabInfo): UseSidebarRightTabInfo => useTabInfo
