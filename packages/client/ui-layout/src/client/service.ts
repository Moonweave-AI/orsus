/**
 * LayoutController: the cross-plugin panel-action face behind ctx.layout.
 * Panel geometry and main-panel selection live in the root layout store;
 * the current-session selection lives with the runtime sessions service, and
 * the per-session active view dissolved into ui-conversation's session store
 * (its only consumer). What remains here is the contract other plugins'
 * apply worlds reach for panel transitions (main-panel selection and sidebar toggle,
 * right-panel show/hide from ui-sidebar-right) — writes stay inside the
 * store's declared action set, shared with the root registration.
 */
import type { BoundActions, HostObservable, MainPanelId } from '@moonweaveai/orsus-client-ui-slots'
import type { createLayoutStore } from './stores.ts'

export type { MainPanelId } from '@moonweaveai/orsus-client-ui-slots'

/** Root-scoped navigation state exposed to panel-aware components. */
export interface PanelInfo {
  /** Selected global panel; null displays the current Conversation. */
  readonly activePanelId: MainPanelId | null
  /** Whether the left sidebar column is currently collapsed. */
  readonly sidebarCollapsed?: boolean
}

/** The layout store's bound action set (framework-baked, draft params peeled). */
export type PanelActions = BoundActions<ReturnType<typeof createLayoutStore>>

/** Panel navigation and geometry actions exposed through ctx.layout. */
export interface ILayout {
  /** Selected central panel from the same root store used by `usePanelInfo`. */
  readonly panelInfo: HostObservable<PanelInfo>
  /** Current URL fragment, including its leading `#`, when the layout has browser routing. */
  readonly hash?: HostObservable<string> | undefined
  /**
   * Write the shown panel's own route to the address and publish it through `hash`.
   * Without browser routing the call does nothing.
   * @param hash - fragment including its leading `#`.
   * @param mode - `push` adds a history entry; `replace` rewrites the current one.
   */
  setHash?(hash: string, mode: 'push' | 'replace'): void
  /**
   * Select a global central panel without changing the current Session.
   * @param panelId - registered main key, or null to show the Conversation.
   * @throws if the selected main key is not registered; preserves the current selection.
   */
  selectPanel(panelId: MainPanelId | null): void
  /**
   * Start an asynchronous navigation, superseding any earlier pending navigation.
   * @returns a signal aborted by the next navigation or layout disposal; check it before committing UI state.
   */
  beginNavigation(): AbortSignal
  /** Toggle the sidebar panel (closed ⟷ contract default width). */
  toggleSidebar(): void
  /**
   * Report the right panel's presentation without changing its expanded state.
   * @param wide - whether the member expanded the panel: it takes all but a narrow Conversation column and
   *   cannot be resized. In the row under the Conversation it makes that row taller instead.
   */
  openRightbar(wide: boolean): void
  /** Report the right panel as hidden: no track, no handle. */
  closeRightbar(): void
  /**
   * Set an explicit right-panel width in px (clamped by `computeColumns` to keep the Conversation readable) or `null` to restore default.
   * @param px - explicit right-panel width in px, or `null` to restore the default width.
   */
  setRightbarWidth?(px: number | null): void
}

/** Cross-plugin panel-action face (ctx.layout). */
export class LayoutController implements ILayout {
  private navigation = new AbortController()

  /**
   * @param panels - actions of the instance shared with the root entry.
   * @param hasMainPanel - checks the live main-slot registry for a panel id.
   * @param panelInfo - root store's shared central-panel selection source.
   * @param onNavigate - runs on every accepted or pending panel navigation.
   * @param hash - optional browser fragment source for panel subroutes.
   * @param writeHash - optional browser fragment writer behind `setHash`.
   */
  constructor(
    private readonly panels: PanelActions,
    private readonly hasMainPanel: (id: MainPanelId) => boolean,
    readonly panelInfo: HostObservable<PanelInfo>,
    private readonly onNavigate: () => void = () => {},
    readonly hash?: HostObservable<string>,
    private readonly writeHash: (hash: string, mode: 'push' | 'replace') => void = () => {},
  ) {}

  /** Write the shown panel's own route to the address. */
  setHash(hash: string, mode: 'push' | 'replace'): void {
    this.writeHash(hash, mode)
  }

  /** Select a global panel or return to the Conversation. */
  selectPanel(panelId: MainPanelId | null): void {
    if (panelId !== null && !this.hasMainPanel(panelId)) {
      throw new Error(`layout.selectPanel: main panel "${panelId}" is not registered`)
    }
    this.navigation.abort()
    this.onNavigate()
    this.panels.selectPanel(panelId)
  }

  /** @returns the new pending navigation's cancellation signal. */
  beginNavigation(): AbortSignal {
    this.navigation.abort()
    this.navigation = new AbortController()
    this.onNavigate()
    return this.navigation.signal
  }

  /** Invalidate pending navigations when the layout owner is unloaded. */
  dispose(): void {
    this.navigation.abort()
  }

  /** Toggle the sidebar panel (closed ⟷ contract default width). */
  toggleSidebar(): void {
    this.panels.toggleSidebar()
  }

  /** Report the right panel as shown, at its own width or expanded. */
  openRightbar(wide: boolean): void {
    this.panels.openRightbar(wide)
  }

  /** Report the right panel as hidden: no track, no handle. */
  closeRightbar(): void {
    this.panels.closeRightbar()
  }

  /** Set an explicit right-panel width in px, or `null` to restore the responsive default width. */
  setRightbarWidth(px: number | null): void {
    this.panels.setRightbar(px)
  }
}
