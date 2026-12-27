/**
 * Sidebar slot contract: the registrant-side props composition for the
 * layout-owned `sidebar` slot, plus the holes this shell declares. The shell
 * owns column geometry, the brand row, New Session, and global panel rows;
 * everything between the workspace section header and the list bottom is the
 * `sidebar.workspaces` registrant's (ui-workspace), and the foot is the
 * `sidebar.settings` registrant's (ui-settings), with adjacent account
 * actions in `sidebar.account.action` and updates above in `sidebar.footer.action`.
 */
import type { InjectFace, PropsLocale, PropsRenderSlots, PropsRuntime } from '@moonweaveai/orsus-client-ui-slots'
import type { ObservableSnapshot } from '@moonweaveai/orsus-client-store'
import type { WorkspaceId } from '@moonweaveai/orsus-api-workspace-controller/client'
import type { ShortcutCatalogEntry } from '@moonweaveai/orsus-client-shortcuts/client'
import type { MainPanelId } from '@moonweaveai/orsus-client-ui-layout/client'
import type { PinResult, Place, Places } from '../places.ts'

declare module '@moonweaveai/orsus-client-ui-slots' {
  interface SlotMap {
    /** Optional primary command entry beside the shell's New Session button. */
    'sidebar.command': { kind: 'single'; scope: 'root'; owner: SidebarCommandOwnerProps }
    /** Active Space identity and switch menu at the top of the sidebar. */
    'sidebar.space.switcher': { kind: 'single'; scope: 'root'; owner: SidebarSettingsOwnerProps }
    /** Global utility actions following the grouped navigation. */
    'sidebar.actions': { kind: 'list'; scope: 'root'; owner: SidebarSettingsOwnerProps }
    /** Non-interactive notification inside the collapsed sidebar expand button. */
    'sidebar.toggle.badge': { kind: 'single'; scope: 'root'; owner: Record<never, never> }
    /** Non-interactive notification inside the frame-leading button that reopens a hidden sidebar. */
    'shell.leading.badge': { kind: 'single'; scope: 'root'; owner: Record<never, never> }
    /**
     * Brand mark rendered in the expanded brand row and collapsed rail.
     * Declared by this package's `sidebar` entry; deployments may replace
     * the shell's fish fallback without replacing the surrounding controls.
     */
    'sidebar.brand.mark': { kind: 'single'; scope: 'root'; owner: SidebarBrandMarkOwnerProps }
    /**
     * Brand name rendered beside the expanded mark. Declared by this
     * package's `sidebar` entry; the shell supplies a generic text fallback.
     */
    'sidebar.brand.name': { kind: 'single'; scope: 'root'; owner: SidebarBrandNameOwnerProps }
    /**
     * Global panel icons. Each list id addresses the matching main panel;
     * the sidebar owns the button and resolves its label from list metadata.
     */
    'sidebar.panellist': { kind: 'list'; scope: 'root'; owner: SidebarPanelIconOwnerProps }
    /** Optional attention count. Register by main panel id and render one span for a positive count. */
    'sidebar.panel.badge': { kind: 'list'; scope: 'root'; owner: SidebarSettingsOwnerProps }
    /**
     * Optional in-place level-2 sidebar view bound to a main panel id (e.g. Messages conversation rail).
     * Clicking a panel row with a registered view opens this slot inside the sidebar without changing the open main panel.
     */
    'sidebar.panel.view': { kind: 'list'; scope: 'root'; owner: SidebarPanelViewOwnerProps }
    /**
     * The workspace/session browsing region: section header, search, the
     * grouped/flat session list, and every workspace dialog. Declared by this
     * package's 'sidebar' entry (declaring is claiming); ui-workspace
     * registers the browser.
     */
    'sidebar.workspaces': { kind: 'single'; scope: 'root'; owner: SidebarSectionOwnerProps }
    /**
     * Last section of the scrolling column, after the session browser: Recent places.
     * Declared by this package's `sidebar` entry.
     */
    'sidebar.recent': { kind: 'single'; scope: 'root'; owner: SidebarSectionOwnerProps }
    /**
     * Getting-started entry beside Settings in the account row. The occupant renders its own button there, its
     * expanded checklist into `checklistHost`, and nothing when setup is complete or dismissed.
     */
    'sidebar.onboarding': { kind: 'single'; scope: 'root'; owner: SidebarOnboardingOwnerProps }
    /**
     * Navigation sections below Work in the global sidebar column. Each registrant
     * owns its section content and uses the supplied geometry to render its rail control.
     */
    'sidebar.navigation': { kind: 'list'; scope: 'root'; owner: SidebarSectionOwnerProps }
    /**
     * The settings seat at the sidebar foot. Declared by this package's
     * 'sidebar' entry; ui-settings registers its trigger row + modal panel.
     * The sidebar passes only its column state — it holds no settings state.
     */
    'sidebar.settings': { kind: 'single'; scope: 'root'; owner: SidebarSettingsOwnerProps }
    /**
     * Optional actions beside Settings at the sidebar foot. Declared by this
     * package's 'sidebar' entry; each action receives only the column state.
     */
    'sidebar.account.action': { kind: 'list'; scope: 'root'; owner: SidebarFooterActionOwnerProps }
    /**
     * Optional utility actions in the sidebar footer row beside Settings. Declared by this
     * package's 'sidebar' entry; each action receives only the column state.
     */
    'sidebar.footer.action': { kind: 'list'; scope: 'root'; owner: SidebarFooterActionOwnerProps }
  }
}

/** Geometry supplied to the sidebar brand-mark occupant. */
export interface SidebarBrandMarkOwnerProps {
  /** Requested square edge in pixels. */
  size: number
}

/** Empty owner share for the sidebar brand-name occupant. */
export interface SidebarBrandNameOwnerProps {
  /** Marker field: the occupant owns its own content and width. */
  children?: never
}

/** Icon presentation supplied by the global panel row. */
export interface SidebarPanelIconOwnerProps {
  /** Requested square edge in pixels. */
  size: number
  /** Whether this panel is selected in the main column. */
  active: boolean
}

/** Serializable metadata for one active global panel list registration. */
export interface SidebarPanelMetadata {
  /** List id and matching main panel key. */
  id: MainPanelId
  /** Ascending row order; ties retain registration order. */
  order: number
  /** Row title and accessible name: resolved label, or the id when omitted. */
  label: string
  /** Whether this panel has an installed attention count contributor. */
  badge?: true
  /** Whether this panel registers an in-place level-2 `sidebar.panel.view` rail. */
  hasView?: true
}

/** Owner share supplied to a keyed `sidebar.panel.view` level-2 sidebar rail. */
export interface SidebarPanelViewOwnerProps {
  /** Always true while the expanded level-2 view is mounted. */
  readonly wide: boolean
  /** Active main panel id (`null` for Conversation view), so selection highlights only when its panel is open. */
  readonly activePanelId: MainPanelId | null
  /** Dismiss the responsive drawer after activating a leaf destination inside it. */
  readonly dismissDrawer?: () => void
  /** Exit level-2 view back to level-1 navigation and restore focus. */
  readonly returnToMain: () => void
}

/**
 * Owner share of the browser hole — the only facts crossing the shell/region
 * boundary. Business data and actions arrive through the region's own inject.
 */
export interface SidebarSectionOwnerProps {
  /** Shell fold-state output: wide renders the full browser, rail the icon column. */
  wide: boolean
  /** Expands a collapsed sidebar, also while it is still fading out; does nothing when it is expanded. */
  expandSidebar: () => void
  /** Dismiss the responsive drawer after activating a route inside it. */
  dismissDrawer?: () => void
}

/**
 * Owner share of the sidebar settings seat: the column display state the
 * occupant's trigger row must render against (wide row vs rail icon).
 */
export interface SidebarSettingsOwnerProps {
  /** Whether the sidebar renders wide content. */
  wide: boolean
}

/** Owner share of the getting-started seat: the column state and the place for the expanded checklist. */
export interface SidebarOnboardingOwnerProps extends SidebarSettingsOwnerProps {
  /** Element above the account row that holds the expanded checklist; null until the sidebar mounts. */
  checklistHost: HTMLElement | null
}

/** The command launcher receives the sidebar width and the drawer dismissal when present. */
export interface SidebarCommandOwnerProps extends SidebarSettingsOwnerProps {
  /** Dismiss the drawer before opening the global command surface. */
  dismissDrawer?: () => void
}

/** Owner share of an action rendered beside Settings at the sidebar foot. */
export interface SidebarFooterActionOwnerProps {
  /** Whether the sidebar renders wide content. */
  wide: boolean
}

/** Registrant-private injected share of the Favorites and Recent sections. */
export type SidebarPlacesInjected = {
  /** Open the global panel of a pinned or recent place. */
  openPlace: (panel: MainPanelId) => void
  /**
   * Describe the active panel as a pinnable place.
   * @param panel - active panel id, or null when the Conversation is shown.
   * @returns the place, or undefined when nothing pinnable is active.
   */
  activePlace: (panel: MainPanelId | null) => Place | undefined
  /** Pin the place, or unpin it when already pinned. */
  togglePin: (place: Place) => PinResult
  /** Remove a pinned place. */
  unpin: (panel: MainPanelId) => void
  /** Empty Recent. */
  clearRecent: () => void
  /** Private reactive sources bound to framework selector hooks. */
  hooks: {
    places: ObservableSnapshot<Places>
    panels: ObservableSnapshot<readonly SidebarPanelMetadata[]>
    panelInfo: ObservableSnapshot<{ readonly activePanelId: MainPanelId | null }>
  }
}

/** Accessible name and hover text of the search the Session search shortcut opens. */
export interface SidebarSearchEntry {
  readonly label: () => string
  readonly tooltip: () => string
}

/**
 * Registrant-private injected share (arrives via the register inject
 * factory). The renderer binds the panel metadata source to usePanels.
 */
export type SidebarRootInjected = {
  /**
   * Start a New Session: with a workspace, reuse-or-create its blank session
   * and open it; without one, use the Workspace service’s target, or clear into the New Session
   * pure view when there is none.
   */
  startSession: (workspaceId?: WorkspaceId) => void
  /** Toggle the sidebar column through the layout service. */
  toggleSidebar: () => void
  /** Open the search that the Session search shortcut opens. */
  openSearch: () => void
  /** Select the global panel addressed by a sidebar row. */
  selectPanel: (id: MainPanelId) => void
  /**
   * Publish the mounted sidebar's icon renderer for navigation previews.
   * @param render - Sidebar slot renderer supporting its panel icon list.
   * @returns Disposer for the mounted renderer.
   */
  attachIconRenderer?: (render: PropsRenderSlots<'sidebar.panellist'>['renderSlot']) => () => void
  /**
   * Attach the destination switcher of the mounted sidebar.
   * @param open - Show a registered list and focus its navigation.
   * @returns Disposer for this sidebar instance.
   */
  attachViewOpener?: (open: (id: MainPanelId) => void) => () => void
  /** Private reactive sources bound to framework selector hooks. */
  hooks: {
    panels: ObservableSnapshot<readonly SidebarPanelMetadata[]>
    shortcuts: ObservableSnapshot<readonly ShortcutCatalogEntry[]>
    navIds: ObservableSnapshot<readonly string[]>
    /** Wording of the registered search; undefined until one is named. */
    searchEntry: ObservableSnapshot<SidebarSearchEntry | undefined>
    /** Session search was asked for and the Session list has not opened it yet. */
    searchRequested: ObservableSnapshot<boolean>
  }
}

/**
 * Full component props: layout owner state/actions plus the declared holes'
 * render shares, this package's injected callbacks, and the standard locale
 * seat. Panel metadata arrives through an injected observable.
 */
export type SidebarRootComponentProps =
  PropsRuntime<'sidebar'>
  & PropsRenderSlots<
    | 'sidebar.command'
    | 'sidebar.space.switcher'
    | 'sidebar.actions'
    | 'sidebar.brand.mark'
    | 'sidebar.brand.name'
    | 'sidebar.toggle.badge'
    | 'sidebar.panellist'
    | 'sidebar.panel.badge'
    | 'sidebar.panel.view'
    | 'sidebar.workspaces'
    | 'sidebar.recent'
    | 'sidebar.onboarding'
    | 'sidebar.navigation'
    | 'sidebar.settings'
    | 'sidebar.account.action'
    | 'sidebar.footer.action'
  >
  & InjectFace<SidebarRootInjected> & PropsLocale<'sidebar'>
