/**
 * The Sidebar's seat in the frame, and the panel it draws.
 *
 * The frame owns the right column's geometry; this package owns one content
 * tree at the column width, or filling the row under the Conversation when the
 * frame reports a narrow Session column. Fullscreen covers the frame without
 * moving the mounted tools into another container.
 *
 * Docked content stays mounted while collapsed, hidden. An opening takes its
 * track at once and fades the panel in.
 *
 * The panel has no header of its own: its presentation switch rides the docking
 * kit's chrome seat at the end of the top-right pane's tab strip, so the strip
 * is the panel's whole top edge. The control that opens and closes the panel is
 * in the window's top-right corner (`SidebarRightChrome.tsx`). Floating panels remain in the same content tree; untransformed
 * ancestors let their fixed-position frames cross the column and conversation.
 *
 * Tab bodies do not live here. Each one is a registration under its type's kind,
 * dispatched through the keyed `sidebar.right.pane.tab` seat (and a live chip
 * title through `sidebar.right.pane.tab.title`), so a new tab type needs no edit
 * to this file. What a body receives beyond the record — navigation, lifetime
 * signal, actions — is read through the slot-owned useTabInfo hook. The Tab
 * domain follows each session's store commits, including sessions off screen.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import type { ShortcutCatalogEntry } from '@moonweaveai/orsus-client-shortcuts/client'
import { EmptyState, IconMaximizeOutlineRegular, IconMinimizeOutlineRegular, isComposingKey, popupSelector, Tooltip } from '@moonweaveai/orsus-client-ui-primitives'
import type {
  HostObservable, InjectFace, PropsLocale, PropsRenderSlots, PropsRuntime, PropsStore,
} from '@moonweaveai/orsus-client-ui-slots'
import type {} from '../contract/slots.ts'
import type { DockIntents, DockMode, FloatRect, TabId, TabRecord, TabRenderer } from '@moonweaveai/orsus-client-ui-dockkit'
import { canSplit, dockPaneIds, DockLayout, findPaneContentTab, getPane } from '@moonweaveai/orsus-client-ui-dockkit'
import type { HalvesFit, LayoutState, PaneId } from '@moonweaveai/orsus-client-ui-dockkit'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import { GUIDE_KIND, pageAddress } from '../contract/seed.ts'
import { AddMenu } from './AddMenu.tsx'
import { BlockedNotice, DetachedNotice, TabContainer } from './ToolWindow.tsx'
import { useToolWindows, type ToolWindows } from './tool-window.ts'
import { dockLabels } from '../labels.ts'
import type { SidebarRightOpenTabOptions } from '../service.ts'
import type { SidebarRightTabDefinition } from '../tab-registry.ts'
import type { createSidebarRightStore, SurfaceState } from '../stores.ts'
import type { TabOccurrence } from '../tab-domain.ts'
import type { SidebarRightTabNavigation } from '../contract/slots.ts'
import type { TabHookContext } from '../tab-info.ts'
import css from './SidebarRight.module.css'

/** The store share the seat receives. */
type Store = PropsStore<ReturnType<typeof createSidebarRightStore>>

/** The child seats this component renders. */
type Children = PropsRenderSlots<'sidebar.right.pane.tab' | 'sidebar.right.pane.tab.title' | 'sidebar.right.pane.tab.context' | 'sidebar.right.tab.menu.item'>

/** What the panel reports to the frame. */
export interface SidebarRightPresentation {
  /** Whether the panel is drawn at all. */
  readonly shown: boolean
  /** Whether the member expanded it. */
  readonly wide: boolean
}

/** What this package needs from its host beyond the framework shares. */
export interface SidebarRightInjected {
  /** Open a deferred assistant after its Session seat commits. */
  readonly commitAssistantOpen?: () => void
  /**
   * Report the panel's presentation to the frame.
   *
   * The frame sizes the track and places the resize handle; this only tells it
   * the composition of the facts this package owns, and is called whenever that
   * composition changes.
   */
  readonly syncPresentation: (presentation: SidebarRightPresentation) => void
  /**
   * Record this seat's room rule for `ctx.sidebarRight`'s splits, replacing its previous one.
   *
   * The docking kit measures its panes after it renders; the seat forwards each
   * reading, and the service applies it when it splits this seat's Session.
   * @param canSplitPane - whether two working halves of a docked pane would fit; unmeasured panes fit.
   */
  readonly measureRoom: (canSplitPane: (paneId: PaneId) => boolean) => void
  /**
   * The navigation face's `openTab`, for the strip's add control: a new tab is
   * the guide opened by kind, through the same path as every other open.
   */
  readonly openTab: (kind: string, options?: SidebarRightOpenTabOptions) => void
  /** Open a tool chosen in a pane's add menu; `split` opens it beside that pane. */
  readonly openTool: (kind: string, split: boolean, paneId: PaneId) => void
  /** Close through the resource owner's cleanup handler. */
  readonly closeTab: (tabId: TabId) => void
  /** Focus the selected tab through the navigation controller. */
  readonly focusTab?: (tabId: TabId) => void
  /** Split through the same controller as keyboard commands. */
  readonly splitPane: (paneId: PaneId) => void
  /** Switch the panel between its own width and expanded. */
  readonly toggleFullscreen: () => void
  /** Take application shortcuts from a tab's own window; returns the release. */
  readonly attachWindow: (child: Window) => () => void
  readonly hooks: {
    readonly shortcuts: HostObservable<readonly ShortcutCatalogEntry[]>
    readonly tabTypes: HostObservable<readonly SidebarRightTabDefinition[]>
  }
  readonly keyedHooks: {
    readonly tabNavigation: (key: string) => HostObservable<SidebarRightTabNavigation>
  }
  /** Read a committed record's lifetime; never creates an occurrence. */
  readonly occurrence: (tab: Pick<TabRecord, 'id'>) => TabOccurrence
}

/** The column seat's props: session scope, so the session arrives as a standard prop. */
export type RightbarSeatProps =
  & PropsRuntime<'rightbar.session'>
  & Children
  & Store
  & PropsLocale<'sidebarRight'>
  & InjectFace<SidebarRightInjected>

/** Everything the panel needs, already bound to one session. */
interface PanelProps {
  readonly sessionId: SessionId
  readonly surface: SurfaceState
  readonly actions: Store['actions']
  readonly t: RightbarSeatProps['t']
  readonly renderSlot: Children['renderSlot']
  readonly openTab: SidebarRightInjected['openTab']
  readonly openTool: SidebarRightInjected['openTool']
  readonly closeTab: SidebarRightInjected['closeTab']
  readonly focusTab: SidebarRightInjected['focusTab']
  readonly splitPane: SidebarRightInjected['splitPane']
  readonly toggleFullscreen: SidebarRightInjected['toggleFullscreen']
  readonly attachWindow: SidebarRightInjected['attachWindow']
  readonly shortcuts: readonly ShortcutCatalogEntry[]
  readonly useTabTypes: RightbarSeatProps['useTabTypes']
  readonly useTabNavigation: RightbarSeatProps['useTabNavigation']
  readonly useStore: Store['useStore']
  readonly occurrence: SidebarRightInjected['occurrence']
  /** Whether the panel takes the row under the Conversation. */
  readonly below: boolean
  /** Whether the member expanded the panel: wider beside the Conversation, taller under it. */
  readonly wide: boolean
  readonly active: boolean
  readonly retainTab: RightbarSeatProps['retainTab']
  /** Receives the kit's room-rule readings for the service's `split`. */
  readonly reportRoom: (fits: ReadonlyMap<PaneId, HalvesFit>) => void
}

/** The guide tab one pane holds, if any: a pane holds at most one. */
function guideIn(layout: LayoutState, paneId: PaneId): TabId | undefined {
  return findPaneContentTab(layout, paneId, pageAddress(GUIDE_KIND), GUIDE_KIND)
}

/**
 * Build the kit's intent face for one session out of the store's actions.
 * @param sessionId - the session the seat draws; every action is bound to it.
 * @param actions - the seat's bound store actions.
 * @param openTab - the navigation face's `openTab`, which the strip's add control asks for a guide through.
 * @param closeTab - close through the resource owner's cleanup handler.
 * @param splitPane - split through the navigation controller.
 * @param focusTab - focus through the navigation controller.
 * @returns the intents the kit reports gestures to.
 */
export function intentsFor(sessionId: SessionId, actions: Store['actions'], openTab: PanelProps['openTab'], closeTab?: PanelProps['closeTab'], splitPane?: PanelProps['splitPane'], focusTab?: PanelProps['focusTab']): DockIntents {
  return {
    focusTab: focusTab ?? ((tabId) => { actions.focusTab(sessionId, tabId) }),
    focusPane: (paneId) => { actions.focusPane(sessionId, paneId) },
    splitPane: splitPane ?? ((paneId) => { actions.splitPane(sessionId, paneId) }),
    // The guide is unique per pane: the control is drawn only while its pane
    // holds none (`canAddTab` below) and asks for one there without regard to
    // guides in other panes; the store settles the open on a guide the pane
    // already holds, so the ask is idempotent all the same.
    addTab: (paneId) => { openTab(GUIDE_KIND, { paneId, revealIfOpened: false }) },
    closeTab: closeTab ?? ((tabId) => { actions.closeTab(sessionId, tabId) }),
    duplicateTab: (tabId) => { actions.duplicateTab(sessionId, tabId) },
    floatTab: (tabId, rect?: FloatRect) => { actions.floatTab(sessionId, tabId, rect) },
    unfloatPane: (paneId) => { actions.unfloatPane(sessionId, paneId) },
    placeTab: (tabId, toPaneId, index) => { actions.placeTab(sessionId, tabId, toPaneId, index) },
    dropTab: (tabId, paneId, zone) => { actions.dropTab(sessionId, tabId, paneId, zone) },
    moveFloat: (paneId, x, y) => { actions.moveFloat(sessionId, paneId, x, y) },
    resizeFloat: (paneId, rect) => { actions.resizeFloat(sessionId, paneId, rect) },
    resizeSplit: (splitId, sizes) => { actions.resizeSplit(sessionId, splitId, sizes) },
  }
}

/** One tab's slot dispatch: which seat, and what to render when no type registered. */
interface TabSlotProps extends Pick<PanelProps, 'renderSlot' | 'occurrence' | 'useTabTypes' | 'useTabNavigation' | 'useStore' | 'active' | 'retainTab' | 'shortcuts'> {
  readonly tab: TabRecord
  readonly seat: 'sidebar.right.pane.tab' | 'sidebar.right.pane.tab.title'
  readonly fallback: ReactNode
  /** The document of the tab's own window; absent while the panel shows the body. */
  readonly windowDocument?: Document | undefined
}

/**
 * Dispatch one tab's body or title with stable framework hooks and record lifetime.
 */
function TabSlot({
  renderSlot, occurrence, useTabTypes, useTabNavigation, useStore, shortcuts, active, retainTab, tab,
  seat, fallback, windowDocument,
}: TabSlotProps): ReactNode {
  const { id, signal, tabActions } = occurrence(tab)
  const definition = useTabTypes(types => types.find(definition => definition.kind === tab.kind))
  const detached = windowDocument !== undefined
  const retained = seat === 'sidebar.right.pane.tab' && (detached || definition?.keepMounted === true)
  useLayoutEffect(() => retained ? retainTab(tab.id, signal) : undefined, [retained, retainTab, tab.id, signal])
  const hookContext = useMemo((): TabHookContext => ({
    tabId: tab.id,
    shortcuts,
    title: seat === 'sidebar.right.pane.tab.title',
    active,
    detached,
    signal,
    actions: tabActions,
    useStore,
    useTabNavigation,
  }), [tab.id, seat, active, detached, signal, tabActions, useStore, useTabNavigation, shortcuts])
  const content = renderSlot(seat, {}, { entryKey: definition?.id ?? tab.kind, fallback, hookContext })
  if (seat === 'sidebar.right.pane.tab.title') {
    return <span key={id} className={css.tabTitle} data-sidebar-right-tab={tab.id} data-sidebar-right-occurrence={id}>{content}</span>
  }
  const context = renderSlot('sidebar.right.pane.tab.context', {}, { entryKey: tab.kind, hookContext })
  return <div key={id} className={css.tabBody} data-sidebar-right-tab={tab.id} data-sidebar-right-occurrence={id}>{context}{content}</div>
}

/**
 * Dispatch a tab's body to its registered type.
 *
 * A kind with no registrant is a real state, not a defect: a session log can
 * carry a tab whose type shipped in a plugin that is no longer mounted. Saying so
 * is better than an empty pane.
 */
function bodiesFor(panel: PanelProps, tools: ToolWindows): TabRenderer {
  const { t, ...rest } = panel
  // Slot dispatch selects a type; the record key separates bodies of that type.
  return (tab) => {
    const windowDocument = tools.windows.get(tab.id)?.document
    const body = (
      <TabSlot
        key={tab.id}
        {...rest}
        tab={tab}
        windowDocument={windowDocument}
        seat="sidebar.right.pane.tab"
        fallback={<div data-sidebar-right-unavailable>
          <EmptyState compact centered illustration="apps" title={t('tab.unavailableTitle')} body={t('tab.unavailable')} />
        </div>}
      />
    )
    // Every state keeps these positions, so the body stays mounted while the tab moves.
    return <>
      {windowDocument !== undefined && <DetachedNotice t={t} onReturn={() => {
        tools.attach(tab.id)
        // The notice and its button leave with this commit; the tab's chip takes the focus.
        requestAnimationFrame(() => { document.querySelector<HTMLElement>(`[data-dockkit-tab="${tab.id}"]`)?.focus() })
      }} />}
      {windowDocument === undefined && tools.blocked === tab.id && <BlockedNotice t={t} onDismiss={tools.dismissBlocked} />}
      <TabContainer target={windowDocument} title={tab.title}>{body}</TabContainer>
    </>
  }
}

/** Dispatch a tab's title to its registered type; without one the chip shows the title captured at open time. */
function titlesFor(panel: PanelProps): TabRenderer {
  return tab => <TabSlot key={tab.id} {...panel} tab={tab} seat="sidebar.right.pane.tab.title" fallback={<span>{tab.title}</span>} />
}

/** Panel width below which two panes stack. */
const STACK_BELOW = 640

/** The panel's presentation control, placed by the kit at the top-right pane's strip end. */
function PanelChrome({ wide, t, shortcuts, toggleFullscreen }: Pick<PanelProps, 't' | 'wide' | 'shortcuts' | 'toggleFullscreen'>): ReactNode {
  const next: DockMode = wide ? 'push' : 'fullscreen'
  const modeLabel = wide ? t('chrome.exitFullscreen') : t('chrome.toFullscreen')
  const Glyph = wide ? IconMinimizeOutlineRegular : IconMaximizeOutlineRegular
  const mode = shortcuts.find(entry => entry.id === 'pane.fullscreen.toggle')
  return (
    <Tooltip label={modeLabel} shortcutKeys={mode?.keys} side="bottom" delayMs={500}>
      <button
        type="button"
        className={css.iconButton}
        aria-label={modeLabel}
        aria-keyshortcuts={mode?.aria}
        data-sidebar-right-mode={next}
        onClick={toggleFullscreen}
      >
        <Glyph />
      </button>
    </Tooltip>
  )
}

/** The panel: the docked surface with its presentation control in the top-right strip. */
function SidebarPanel(panel: PanelProps & { width: number }): ReactNode {
  const { sessionId, surface, actions, t, renderSlot, openTab, width, reportRoom, below, wide } = panel
  const { expanded } = surface.layout
  const types = panel.useTabTypes(value => value)
  const [maximized, setMaximized] = useState<PaneId | undefined>(undefined)
  const panes = dockPaneIds(surface.layout)
  const tools = useToolWindows(surface.layout.tabs, panel.attachWindow)
  /** The pane's selected tab, when its type can be shown in its own window. */
  const separable = (paneId: PaneId): TabId | undefined => {
    const { activeTabId } = getPane(surface.layout, paneId)
    const tab = Object.values(surface.layout.tabs).find(entry => entry.id === activeTabId)
    return types.find(type => type.kind === tab?.kind)?.separateWindow === true ? activeTabId : undefined
  }

  return (
    <div
      className={css.panel}
      style={{ width: wide ? '100%' : below ? undefined : width }}
      onKeyDown={(event) => {
        // Escape restores an expanded panel and closes one at its own width, unless a field, dialog or menu inside takes the key.
        if (event.key !== 'Escape' || isComposingKey(event) || event.defaultPrevented || !(event.target instanceof Element)
          || event.target.closest(`input,textarea,[contenteditable],[role=dialog],${popupSelector}`)) return
        event.preventDefault()
        if (wide) {
          panel.toggleFullscreen()
          return
        }
        actions.setExpanded(sessionId, false)
        // The hidden panel drops the focus; its toggle in the header takes it.
        const frame = event.currentTarget.ownerDocument
        requestAnimationFrame(() => { frame.querySelector<HTMLElement>('[data-sidebar-right-toggle]')?.focus() })
      }}
      data-sidebar-right-session={sessionId}
      data-sidebar-right-panel={wide ? 'fullscreen' : below ? 'bottom' : 'push'}
      data-sidebar-right-open={expanded || undefined}
      // Dockkit hides individual docked hosts; floating descendants remain accessible.
      aria-hidden={(!expanded && surface.layout.floats.length === 0) || undefined}
    >
      <div className={css.panelBody}>
        <DockLayout
          state={surface.layout}
          canSplit={canSplit(surface.layout) && dockPaneIds(surface.layout).length < 2}
          dropZones="horizontal"
          stackBelow={STACK_BELOW}
          minPaneFraction={0.2}
          canAddTab={paneId => guideIn(surface.layout, paneId) === undefined}
          maximizedPane={maximized}
          renderAddMenu={(paneId, dismiss, block) => {
            const current = separable(paneId)
            return <AddMenu
              types={types}
              shortcuts={panel.shortcuts}
              blocked={panes.length < 2 && block === 'width' ? 'width' : undefined}
              maximized={panes.length < 2 ? undefined : maximized !== undefined}
              open={(kind, split) => { dismiss(); setMaximized(undefined); panel.openTool(kind, split, paneId) }}
              toggleMaximized={() => { dismiss(); setMaximized(current => current === undefined ? paneId : undefined) }}
              toolWindow={current === undefined ? undefined : {
                open: tools.windows.has(current),
                toggle: () => {
                  dismiss()
                  if (tools.windows.has(current)) tools.attach(current)
                  else tools.detach(current)
                },
              }}
              t={t}
            />
          }}
          onTabDoubleClick={(paneId) => {
            if (panes.length > 1) setMaximized(current => current === undefined ? paneId : undefined)
            else panel.toggleFullscreen()
          }}
          intents={intentsFor(sessionId, actions, openTab, panel.closeTab, panel.splitPane, panel.focusTab)}
          labels={dockLabels(t, panel.shortcuts.find(entry => entry.id === 'pane.split'), panel.shortcuts.find(entry => entry.id === 'page.close'))}
          renderTab={bodiesFor(panel, tools)}
          renderTabTitle={titlesFor(panel)}
          active={panel.active}
          keepMounted={tab => tools.windows.has(tab.id) || types.find(type => type.kind === tab.kind)?.keepMounted === true}
          renderTabMenuItems={(tab, dismiss) =>
            renderSlot('sidebar.right.tab.menu.item', { tab, dismiss })}
          chrome={<PanelChrome
            wide={wide} t={t}
            shortcuts={panel.shortcuts} toggleFullscreen={panel.toggleFullscreen}
          />}
          onRoom={reportRoom}
        />
      </div>
    </div>
  )
}

/** Count the panels standing beside the page on the body itself; several seats can stay mounted. */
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
 * The right column's occupant: stable tab containers, docked or floating.
 * It is also where the frame learns the panel's presentation, because this is
 * the seat that knows it. `ctx.sidebarRight` names the on-screen Session
 * itself; this seat reports only what it renders with, such as the room its
 * kit measured.
 */
export function RightbarSeat({
  sessionId, width, below, useStore, actions, t, renderSlot, syncPresentation, measureRoom,
  openTab, openTool, closeTab, focusTab, useTabTypes, useTabNavigation, occurrence, retainTab, active, useShortcuts,
  splitPane, toggleFullscreen, attachWindow,
  commitAssistantOpen,
}: RightbarSeatProps): ReactNode {
  // One store instance per session, so this map holds this session's surface.
  const shortcuts = useShortcuts(entries => entries)
  const surface = useStore(state => state.bySession[sessionId])
  const shown = active && surface !== undefined && surface.layout.expanded
  const wide = surface?.layout.mode === 'fullscreen'
  // The Conversation's side column steps aside while an expanded panel stands beside it.
  const beside = active && surface !== undefined && surface.layout.expanded && !wide && !below
  useLayoutEffect(() => beside ? holdBeside(document.body) : undefined, [beside])
  // A reading never re-renders anything: the service applies it when it splits.
  const reportRoom = useCallback((fits: ReadonlyMap<PaneId, HalvesFit>): void => {
    measureRoom(paneId => fits.get(paneId)?.row !== false)
  }, [measureRoom])

  useLayoutEffect(() => {
    if (active) commitAssistantOpen?.()
  }, [active, commitAssistantOpen])

  useEffect(() => {
    if (active && surface === undefined) actions.open(sessionId)
  }, [actions, sessionId, surface, active])

  useLayoutEffect(() => {
    if (active) syncPresentation({ shown, wide })
  }, [sessionId, shown, wide, syncPresentation, active])
  // Leaving is part of that report: a seat that unmounts with its session must
  // hand the track back rather than leave one sized for a surface nobody draws.
  useLayoutEffect(() => active
    ? () => { syncPresentation({ shown: false, wide: false }) }
    : undefined, [syncPresentation, active])

  // A click on non-focusable chrome can leave focus on the window instead of the tool.
  useEffect(() => {
    if (!shown || !wide) return
    const restore = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented || isComposingKey(event)) return
      if (event.target !== document.body && event.target !== document && event.target !== window
        && !(event.target instanceof Element && event.target.closest('[data-sidebar-right-toggle]'))) return
      event.preventDefault()
      toggleFullscreen()
    }
    window.addEventListener('keydown', restore)
    return () => { window.removeEventListener('keydown', restore) }
  }, [shown, wide, toggleFullscreen])

  // The Tab domain is not synced here: the controller adopted this session's
  // store as the runtime minted it and reconciles on the store's own commits,
  // on screen or not.

  if (surface === undefined) return null
  const panel: PanelProps = {
    sessionId, actions, t, renderSlot, surface, openTab, openTool, closeTab, focusTab, useTabTypes, useTabNavigation, useStore, occurrence,
    below, wide, reportRoom, active, retainTab, shortcuts, splitPane, toggleFullscreen, attachWindow,
  }
  return <SidebarPanel {...panel} width={width} />
}
