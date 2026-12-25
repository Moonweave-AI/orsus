/**
 * Prop shares the kit's own components pass among themselves. These are internal
 * to the package — the outward contracts are in `adapter.ts`.
 */
import type { PointerEvent as ReactPointerEvent, ReactNode } from 'react'
import type { AddMenu, DockLabels, TabMenuExtras, TabRenderer } from '../contract/adapter.ts'
import type { PaneId, SplitId, TabId } from '../contract/types.ts'
import type { DropTarget } from '../engine/geometry.ts'

/** Why a pane's split control is disabled: the pane budget, or too little width for two halves. */
export type SplitBlock = 'budget' | 'width'

/**
 * DOM id of a tab's chip.
 * @param prefix - the surface's unique prefix.
 * @param tabId - the chip's tab.
 * @returns the id a panel is labelled by.
 */
export function tabDomId(prefix: string, tabId: TabId): string {
  return `${prefix}tab-${tabId}`
}

/**
 * DOM id of a tab panel.
 * @param prefix - the surface's unique prefix.
 * @param key - the tab where every tab keeps a body, else the pane.
 * @returns the id a chip controls.
 */
export function panelDomId(prefix: string, key: TabId | PaneId): string {
  return `${prefix}panel-${key}`
}

/** What a pane subtree needs: settled callbacks, gesture starters, and live preview. */
export interface PaneCallbacks {
  readonly onFocusTab: (tabId: TabId) => void
  readonly onFocusPane: (paneId: PaneId) => void
  readonly onSplitPane: (paneId: PaneId) => void
  readonly onAddTab: (paneId: PaneId) => void
  readonly onCloseTab: (tabId: TabId) => void
  /** Begin dragging a tab; the surface owns the gesture from here. */
  readonly onTabPressed: (tabId: TabId, event: ReactPointerEvent<HTMLElement>) => void
  /** Begin dragging a divider inside `splitId`, at the boundary after `index`. */
  readonly onDividerPressed: (splitId: SplitId, index: number, event: ReactPointerEvent<HTMLElement>) => void
  /** Why a pane cannot split right now, or `undefined` while it can. */
  readonly splitBlock: (paneId: PaneId) => SplitBlock | undefined
  /** Hide blocked split controls instead of rendering them disabled. */
  readonly hideSplitWhenBlocked?: boolean
  /** Whether the strip draws the add control while this pane is the focused one. */
  readonly canAddTab: (paneId: PaneId) => boolean
  /** When present, the add control is always drawn, opens this menu, and replaces the split control. */
  readonly renderAddMenu?: AddMenu | undefined
  /** Double-click on a tab of the pane. */
  readonly onTabDoubleClick?: ((paneId: PaneId) => void) | undefined
  /** Move a tab one place left or right, across panes at the ends of its pane. */
  readonly onMoveTab: (tabId: TabId, step: -1 | 1) => void
  /** Live drop preview, or `undefined` while nothing is being dragged. */
  readonly dropTarget: DropTarget | undefined
  /** Whether side drops are drawn above and below, the panes being stacked. */
  readonly stackedDrops?: boolean
  /** Show both horizontal landing regions while a body split is being targeted. */
  readonly horizontalDrops?: boolean
  /** Tab currently being dragged, so its chip can render as lifted. */
  readonly draggingTabId: TabId | undefined
  readonly labels: DockLabels
  readonly renderTab: TabRenderer
  /** A chip's or panel header's title content; absent means the record's `title` text. */
  readonly renderTabTitle: TabRenderer | undefined
  /** Embedder items appended to a tab's context menu; absent means the kit's item only. */
  readonly renderTabMenuItems: TabMenuExtras | undefined
  /** Prefix making this surface's chip and panel ids unique in the document. */
  readonly idPrefix: string
  /** Whether every docked tab keeps its own panel; otherwise a pane has one. */
  readonly panelPerTab: boolean
  /** The embedder's surface-wide controls at the strip's end; absent means the strip ends at the kit's own controls. */
  readonly chrome: ReactNode
}
