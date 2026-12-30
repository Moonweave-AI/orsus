/**
 * Root-owned frame measurement, panel preferences, and presentation reports.
 * The registration supplies a fresh store and binds its actions to ctx.layout.
 */
import { defineStore, type EngineStoreHandle } from '@moonweaveai/orsus-client-store'
import type { MainPanelId } from './service.ts'
import {
  clampWidth, rightbarMax, RIGHTBAR_MIN,
  SIDEBAR_AUTO_COLLAPSE, SIDEBAR_DEFAULT, SIDEBAR_MAX, SIDEBAR_MIN,
} from './columns.ts'

/**
 * Transient layout preferences. Responsive concessions never rewrite widths;
 * the right panel's expanded state belongs to its occupant.
 */
type LayoutState = {
  panelInfo: {
    /** Null selects the Conversation; global panels keep the current Session intact. */
    activePanelId: MainPanelId | null
  }
  layoutInfo: LayoutInfo
}

type LayoutInfo = {
  sidebar: number
  /** Last positive frame measurement; window width bootstraps the first render. */
  viewportWidth: number
  narrowExpanded: boolean
  /** User-set right panel width in px, or null for the default. Resizing the frame and closing the panel preserve it. */
  rightbar: number | null
  /**
   * Whether the right panel is drawn at all.
   *
   * Derived chrome, not a source of truth: whether the right surface is
   * expanded is a recorded fact owned by that surface, reported here so the
   * frame can place the panel's resize handle. The occupant reports it; nothing
   * else writes it.
   */
  rightbarShown: boolean
  /** Whether the member expanded the panel. Reported by the occupant; always false while hidden. */
  rightbarWide: boolean
}

/**
 * Annotation twin of the actions literal below (the export needs a declared
 * return type); drift fails assignability at the defineStore call.
 */
type LayoutActions = {
  selectPanel: (draft: LayoutState, panelId: MainPanelId | null) => void
  retainMainPanels: (draft: LayoutState, panelIds: readonly string[]) => void
  setSidebar: (draft: LayoutState, px: number) => void
  toggleSidebar: (draft: LayoutState) => void
  setNarrowExpanded: (draft: LayoutState, expanded: boolean) => void
  setViewportWidth: (draft: LayoutState, width: number) => void
  setRightbar: (draft: LayoutState, px: number | null) => void
  openRightbar: (draft: LayoutState, wide: boolean) => void
  closeRightbar: (draft: LayoutState) => void
}

/** Optional lifecycle hooks wired into {@link createLayoutStore}. */
export interface LayoutStoreOptions {
  /** Called when the active main panel changes, allowing the shell to dismiss stale side-peek drawers. */
  readonly onSelectPanel?: ((panelId: MainPanelId | null) => void) | undefined
}

/**
 * Create the layout panel store handle. For the sidebar the preference IS the
 * width, so closing it forgets its drag width — reopening restores the contract
 * default. The right panel keeps an explicit drag preference across resizes
 * and close. Drag writes clamp to the current frame's range. Narrow sidebar
 * toggles change only the expansion override, which opening the right panel clears.
 * @param options - optional panel-switch hook (used by `ui-layout` to dismiss `sidePeek`).
 * @returns the store handle (spec + type + identity + factory in one).
 */
export function createLayoutStore(options?: LayoutStoreOptions): EngineStoreHandle<LayoutState, LayoutActions>  {
  const handle = defineStore({
    init: (): LayoutState => ({
      panelInfo: { activePanelId: null },
      layoutInfo: {
        sidebar: SIDEBAR_DEFAULT,
        viewportWidth: window.innerWidth,
        narrowExpanded: false,
        rightbar: null,
        rightbarShown: false,
        rightbarWide: false,
      },
    }),
    actions: {
      selectPanel: (d, panelId: MainPanelId | null) => {
        if (d.panelInfo.activePanelId === panelId) return
        d.panelInfo.activePanelId = panelId
        options?.onSelectPanel?.(panelId)
      },
      retainMainPanels: (d, panelIds: readonly string[]) => {
        if (d.panelInfo.activePanelId !== null && !panelIds.includes(d.panelInfo.activePanelId)) {
          d.panelInfo.activePanelId = null
          options?.onSelectPanel?.(null)
        }
      },
      setSidebar: (d, px: number) => {
        d.layoutInfo.sidebar = clampWidth(px, SIDEBAR_MIN, SIDEBAR_MAX)
      },
      // Narrow toggles flip only the override: the width preference survives
      // untouched, so re-widening restores the pre-squeeze layout.
      toggleSidebar: (d) => {
        if (d.layoutInfo.viewportWidth < SIDEBAR_AUTO_COLLAPSE) d.layoutInfo.narrowExpanded = !d.layoutInfo.narrowExpanded
        else d.layoutInfo.sidebar = d.layoutInfo.sidebar === 0 ? SIDEBAR_DEFAULT : 0
      },
      setNarrowExpanded: (d, expanded: boolean) => {
        d.layoutInfo.narrowExpanded = expanded
      },
      // Crossing the breakpoint in either direction drops the override: the
      // narrow default is auto-collapsed, the wide state is the preference.
      setViewportWidth: (d, width: number) => {
        if (d.layoutInfo.viewportWidth === width) return
        if ((d.layoutInfo.viewportWidth < SIDEBAR_AUTO_COLLAPSE) !== (width < SIDEBAR_AUTO_COLLAPSE)) {
          d.layoutInfo.narrowExpanded = false
        }
        d.layoutInfo.viewportWidth = width
      },
      setRightbar: (d, px: number | null) => {
        d.layoutInfo.rightbar = px === null ? null : clampWidth(px, RIGHTBAR_MIN, rightbarMax(d.layoutInfo.viewportWidth))
      },
      openRightbar: (d, wide: boolean) => {
        if (!d.layoutInfo.rightbarShown && d.layoutInfo.viewportWidth < SIDEBAR_AUTO_COLLAPSE) d.layoutInfo.narrowExpanded = false
        d.layoutInfo.rightbarShown = true
        d.layoutInfo.rightbarWide = wide
      },
      closeRightbar: (d) => {
        d.layoutInfo.rightbarShown = false
        d.layoutInfo.rightbarWide = false
      },
    },
  })
  return handle
}
