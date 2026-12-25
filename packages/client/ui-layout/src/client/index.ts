/**
 * Layout plugin, browser half: one register() call contributes AppFrame into
 * the runtime's built-in 'root' slot and, in the same breath, declares the
 * child slots (declaration = exclusive render authority), seats the
 * layout store (panel geometry), and wires the panel-action service face.
 * ctx.layout selects the main panel and controls column geometry; Session
 * selection belongs to the Session Controller. ctx.breadcrumbs, ctx.sidePeek and
 * ctx.rightPanel share that lifetime. A second effect seats the theme
 * presenter, which projects ctx.theme snapshots onto document.body.
 */
import type { Context as ClientContext } from '@moonweaveai/cordis'
import type { ConnectionHandle } from '@moonweaveai/orsus-client-connection/client'
import type {} from '@moonweaveai/orsus-client-locale/client'
import type {} from '@moonweaveai/orsus-client-ui-renderer/client'
import type {} from '@moonweaveai/orsus-client-ui-session/client'
import type {} from '@moonweaveai/orsus-client-ui-theme/client'
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import { resolveSlotLabel, type HostObservable, type SnapshotSelectorHook } from '@moonweaveai/orsus-client-ui-slots'
import type { MainPanelId, PanelInfo } from './service.ts'
import type {
  DialogTrail, EntityChipProps, EntityEmbedCardProps, EntitySurfaceRef, RightPanelHost,
} from '@moonweaveai/orsus-client-ui-primitives'
import { AppFrame } from './AppFrame.tsx'
import { BreadcrumbRegistry, type IBreadcrumbs } from './breadcrumbs.ts'
import { RightPanelCoordinator, type IRightPanel } from './right-panel.ts'
import { SidePeekController, type ISidePeek, type PeekId } from './side-peek.ts'
import { SIDEBAR_AUTO_COLLAPSE } from './columns.ts'
import { createLayoutStore } from './stores.ts'
import { LayoutController } from './service.ts'
import { NavigationTrail, type DialogTrailTarget } from './navigation-trail.ts'
import { attachHashRouting } from './hash-routing.ts'
import type { ShortcutCommandId } from '@moonweaveai/orsus-client-shortcuts/client'
import { en, zh } from './shortcut-locales.ts'
import { ThemePresenter } from './theme-presenter.ts'

/** How long a withdrawn page may take to be offered again, as when its plugin reloads, before the Conversation shows. */
const PAGE_RELOAD_GRACE_MS = 600

// Contract exports only (export-convergence rule: cross-package consumers
// keep a symbol exported; test-only/package-internal symbols live off /src).
// ILayout: the ctx.layout face consumers and test fakes type against.
// OwnerShare contracts below are the render-side halves registrants compose
// against; the frame components and the store factory are package-internal.
export { LayoutController } from './service.ts'
export type { ILayout, MainPanelId, PanelInfo } from './service.ts'
export type { NavigationTrail, NavigationDestination } from './navigation-trail.ts'
export type { Crumb, IBreadcrumbs } from './breadcrumbs.ts'
export type { IRightPanel, RightPanelKind } from './right-panel.ts'
export type { ISidePeek, PeekDefinition, PeekId, PeekKind, PeekTarget } from './side-peek.ts'

/** Owner share of one `shell.peek` body. */
export interface PeekOwnerProps {
  /** The previewed entity within the entry's kind. */
  id: PeekId
}

/** Selector hook over root-scoped panel selection. */
export type UsePanelInfo = SnapshotSelectorHook<PanelInfo>

declare module '@moonweaveai/cordis' {
  interface Context {
    /** The outward face only; the concrete service stays inside this plugin. */
    layout: import('./service.ts').ILayout
    /** Contextual navigation history shared by page and drawer owners. */
    navigationTrail: NavigationTrail
    /** Per-panel hierarchical breadcrumb sources. */
    breadcrumbs: IBreadcrumbs
    /** The single side-peek stack. */
    sidePeek: ISidePeek
    /** Admission of at most one right-side panel. */
    rightPanel: IRightPanel
  }
}

declare module '@moonweaveai/orsus-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Layout keyboard command labels. */
    'shortcuts.layout': keyof typeof zh
  }

  interface GlobalStandardProps {
    /** Subscribe to the selected main panel independently of parent renders. */
    usePanelInfo: UsePanelInfo
  }

  interface SlotMap {
    // The 'root' entry itself is the runtime's built-in slot (declared
    // there); these are the frame's children, declared by the same
    // register() call that contributes AppFrame. Session owners never pass
    // sessionId: the framework injects it as a standard prop.
    /**
     * The whole left column. OCCUPIED by ui-sidebar's SidebarRoot, which
     * declares the workspace and settings seats inside it — registering here
     * replaces the navigation column outright rather than adding to it, and
     * the seats it declares disappear with it. To add something to the
     * sidebar, register into one of those inner seats instead.
     *
     * The occupant receives the frame's live column state (collapsed, width)
     * and is expected to render the compact control rail while collapsed.
     */
    'sidebar': { kind: 'single'; scope: 'root'; owner: SidebarOwnerProps }
    /**
     * Central panel selected by sidebar entry id. The reserved `conversation`
     * key hosts the Conversation; other keys receive no Session binding.
     */
    'main': { kind: 'keyed'; scope: 'root' }
    /**
     * The right column: a track the centre makes room for, or nothing. OCCUPIED
     * by the right Sidebar at the resolved column width.
     *
     * Whether the panel is shown or expanded is the occupant's own recorded
     * business: it reports both through `ctx.layout`, and the frame sizes the
     * track and places the resize handle from that. The expand control is
     * not this column's: it is a button in the conversation header. The root
     * occupant decides when to render its Session-bound content.
     */
    'rightbar': { kind: 'single'; scope: 'root'; owner: RightbarOwnerProps }
    /**
     * Full-width bottom content below all three columns. Its rendered height
     * reduces the columns' available height; empty content reserves no space.
     * The occupant owns its height, visibility, and controls. It receives no
     * Session binding and remains mounted across main-panel navigation.
     */
    'shell.bottom': { kind: 'single'; scope: 'root' }
    /**
     * Side-peek bodies, one entry per kind; the key is the `PeekKind` its owner
     * also registers on `ctx.sidePeek`. The frame renders only the top entry,
     * over the current panel; no main panel mounts a second time.
     */
    'shell.peek': { kind: 'keyed'; scope: 'root'; owner: PeekOwnerProps }
    /**
     * Quiet icon actions at the right end of the top bar (the breadcrumb row), shown while a main panel other
     * than the Conversation is selected. Pages without a path still get an empty top bar, so entries never
     * overlay a page header. Entries order among themselves and should render one 28px icon button.
     */
    'shell.topbar': { kind: 'list'; scope: 'root' }
    /**
     * The workspace root of the breadcrumb path: the Space that owns the shown page. It renders before the
     * page's own crumbs while a panel with a path is selected, and nothing renders without an occupant.
     */
    'shell.topbar.root': { kind: 'single'; scope: 'root' }
    /** Account or workspace notices in the center column above the active panel. */
    'shell.notice': { kind: 'list'; scope: 'root' }
    /**
     * Frame-wide floating layer, above every column and outside their scroll
     * containers. Deliberately generic and unowned by any feature: a badge, a
     * toast stack or a status pill all belong here, and entries order among
     * themselves. The layer itself is click-through — entries opt back into
     * pointer events — so an occupant never blocks the app underneath.
     *
     * This is the additive seat for a frame-wide surface of your own: a fresh
     * `id` is added beside the shipped entries instead of replacing them.
     */
    'shell.overlay': { kind: 'list'; scope: 'root' }
    /**
     * Persistent ambient status chrome seat anchored inside the center column so occupants remain
     * visible across Conversation and global panels without colliding with window controls, sidebars,
     * or mobile navigation. Entries order among themselves; the seat hides when empty.
     */
    'shell.ambient': { kind: 'list'; scope: 'root' }
    /**
     * Seat at the frame's top-left, over every main panel. Mounted only while
     * the sidebar column is out of view: a closed narrow-window drawer on every
     * platform, and the macOS desktop collapse (other wide collapses keep the
     * rail). The occupant can assume the frame edge is the window edge; on
     * macOS the traffic lights sit before the seat, elsewhere the seat takes
     * the page header's leading position.
     * OCCUPIED by ui-sidebar's reopen/New Session controls.
     *
     * While the seat is mounted the frame publishes
     * `--dsw-frame-leading-clearance` (the inline inset the seat's band
     * occupies, measured from the frame's left edge); a main panel whose
     * content reaches the top-left corner pads by it so nothing lands under
     * the lights or the controls.
     */
    'shell.leading': { kind: 'single'; scope: 'root' }
    /** Polymorphic inline entity chip renderer (occupied by `@moonweaveai/orsus-client-ui-entity-surface`). */
    'entity.chip': { kind: 'single'; scope: 'root'; owner: EntityChipProps }
    /** Polymorphic standalone entity embed card renderer (occupied by `@moonweaveai/orsus-client-ui-entity-surface`). */
    'entity.embed': { kind: 'single'; scope: 'root'; owner: EntityEmbedCardProps }
  }
}

// OwnerShare contracts — the render-side share the slot owner supplies at
// renderSlot. Registrants IMPORT these and compose their full component props
// from the framework-derived shares. Conversation business state and actions arrive through
// framework-standard hooks and each registrant's inject face, not owner props.

/** Sidebar owner share: live column state from the frame's concession solve. */
export interface SidebarOwnerProps {
  /** True when the sidebar is closed (the column renders the compact control rail). */
  collapsed: boolean
  /** Sidebar or drawer width in pixels. */
  width: number
  /** Dismiss the drawer after a navigation action, when opened. */
  onNavigate?: () => void
  /** True while the sidebar renders as the narrow window's dismissible drawer. */
  drawer?: boolean
}

/** Right column owner share: resolved normal geometry and opening eligibility. */
export interface RightbarOwnerProps {
  /**
   * Resolved panel width in px, not the saved preference; zero when it cannot fit beside the Conversation.
   * Before a narrow opening, includes the space from collapsing the left sidebar.
   */
  width: number
  /** Whether the Session column is too narrow for a side panel, so the panel takes a row under the Conversation. */
  below: boolean
}

/** Required services (cordis fiber inject — the loader passes all module exports as an object plugin). */
export const inject = ['slots', 'theme', 'locale', 'shortcuts', 'sessions', 'uiSession', 'connection']

/**
 * Client plugin body: provide ctx.layout, then one register() call — AppFrame
 * into 'root' with its child-slot declarations, the layout store seat,
 * and the shared root instance supplying commands and the panel-info source.
 * @param ctx - client root context.
 */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register('shortcuts.layout', { zh, en }), 'layout: command labels')
  const t = ctx.locale.bind('shortcuts.layout')
  const connection = ctx.get('connection') as ConnectionHandle

  ctx.effect(() => {
    const trail = new NavigationTrail()
    const disposeTrail = ctx.reflect.provide('navigationTrail', trail)
    const stopReset = ctx.on('connection/reset', () => { trail.clear() })
    const rightPanel = new RightPanelCoordinator()
    const sidePeek = new SidePeekController(rightPanel, kind =>
      ctx.slots.entries('shell.peek').some(entry => entry.options.key === kind))
    const handle = createLayoutStore({ onSelectPanel: () => { sidePeek.navigated() } })
    const instance = handle.create()
    const store: typeof handle = { ...handle, create: () => instance }
    const hashHooks: { applyPending?: () => void; write?: (hash: string, mode: 'push' | 'replace') => void } = {}
    let leaving: ReturnType<typeof setTimeout> | undefined
    const retainMainPanels = (): void => {
      const keys = ctx.slots.entries('main').flatMap(entry => entry.options.key === undefined ? [] : [entry.options.key])
      const active = instance.getSnapshot().panelInfo.activePanelId
      clearTimeout(leaving)
      if (active !== null && !keys.includes(active)) {
        // A plugin that reloads withdraws its page and offers it again at once; only a page that stays away is left.
        leaving = setTimeout(() => {
          const offered = ctx.slots.entries('main').flatMap(entry => entry.options.key === undefined ? [] : [entry.options.key])
          if (!offered.includes(active)) trail.clear()
          instance.actions.retainMainPanels(offered)
        }, PAGE_RELOAD_GRACE_MS)
      }
      hashHooks.applyPending?.()
    }
    let lastPanelInfo: PanelInfo | undefined
    const panelInfo: HostObservable<PanelInfo> = {
      getSnapshot: () => {
        const snap = instance.getSnapshot()
        const activePanelId = snap.panelInfo.activePanelId
        const sidebarCollapsed = snap.layoutInfo.viewportWidth < SIDEBAR_AUTO_COLLAPSE
          ? !snap.layoutInfo.narrowExpanded
          : snap.layoutInfo.sidebar === 0
        if (
          lastPanelInfo !== undefined
          && lastPanelInfo.activePanelId === activePanelId
          && lastPanelInfo.sidebarCollapsed === sidebarCollapsed
        ) {
          return lastPanelInfo
        }
        lastPanelInfo = { activePanelId, sidebarCollapsed }
        return lastPanelInfo
      },
      subscribe: listener => instance.subscribe(listener),
    }
    // attachHashRouting publishes the current fragment when it attaches below.
    const hash = createSnapshotStore('')
    const layout = new LayoutController(instance.actions, id =>
      ctx.slots.entries('main').some(entry => entry.options.key === id), panelInfo, () => { sidePeek.navigated() }, hash,
    (value, mode) => { hashHooks.write?.(value, mode) })
    const breadcrumbs = new BreadcrumbRegistry(panelInfo)
    const disposeBreadcrumbs = ctx.reflect.provide('breadcrumbs', breadcrumbs)
    const disposeRightPanel = ctx.reflect.provide('rightPanel', rightPanel)
    const disposeSidePeek = ctx.reflect.provide('sidePeek', sidePeek)
    // The peek has no 'connection/reset' listener: that event also follows a
    // reconnect as the same identity, and discarding would lose drafts.
    const rightPanelHost: RightPanelHost = {
      occupied: () => rightPanel.holder() !== undefined,
      claim: requestClose => rightPanel.claim('sheet', requestClose),
    }
    const peekCommands = {
      backPeek: () => sidePeek.back(),
      closePeek: () => sidePeek.close(),
      expandPeek: () => sidePeek.expand(),
      guardPeek: (requestClose: () => boolean) => sidePeek.guard(requestClose),
    }
    const dialogCommands: Pick<DialogTrail, 'register' | 'rename'> = {
      register: trail.registerDialog.bind(trail),
      rename: trail.renameDialog.bind(trail),
    }
    const returnFromDialog = (target: DialogTrailTarget): Promise<void> => trail.returnFromDialog(target)
    // The optional sidebar occupant declares these leaf slots. The frame can
    // inspect their winning rows without requiring the occupant to load.
    const panelListSlot = 'sidebar.panellist' as Parameters<typeof ctx.slots.entriesOfSlot>[0]
    const getPanelTrailLabel = (id: MainPanelId): string | undefined =>
      resolveSlotLabel(
        ctx.slots.entriesOfSlot(panelListSlot).find(entry => entry.options.id === id)?.options.label,
      )
      ?? breadcrumbs.current.getSnapshot().at(-1)?.label
    const disposePanelInfo = ctx.slots.provideRoot({ hooks: { panelInfo: layout.panelInfo } })
    const disposeService = ctx.reflect.provide('layout', layout)
    const disposeRegistration = ctx.slots.register({
      name: 'root',
      locale: 'common',
      children: {
        'sidebar': { kind: 'single', scope: 'root' },
        'main': { kind: 'keyed', scope: 'root' },
        'shell.peek': { kind: 'keyed', scope: 'root' },
        'rightbar': { kind: 'single', scope: 'root' },
        'shell.bottom': { kind: 'single', scope: 'root' },
        'shell.notice': { kind: 'list', scope: 'root' },
        'shell.topbar': { kind: 'list', scope: 'root' },
        'shell.topbar.root': { kind: 'single', scope: 'root' },
        'shell.overlay': { kind: 'list', scope: 'root' },
        'shell.ambient': { kind: 'list', scope: 'root' },
        'shell.leading': { kind: 'single', scope: 'root' },
        'entity.chip': { kind: 'single', scope: 'root' },
        'entity.embed': { kind: 'single', scope: 'root' },
      },
      store,
      inject: () => ({
        hooks: {
          trail, dialogTrail: trail.dialogTrail, connectionState: connection.state,
          breadcrumbs: breadcrumbs.current, sidePeek: sidePeek.view, locale: ctx.locale,
        },
        rightPanelHost,
        openEntity: (ref: EntitySurfaceRef, mode?: 'peek' | 'main') => {
          const raw = (ctx as { get(serviceKey: string): unknown }).get('entityRouter')
          if (typeof raw === 'object' && raw !== null && 'open' in raw && typeof raw.open === 'function') {
            ;(raw as { open(r: EntitySurfaceRef, m?: 'peek' | 'main'): void }).open(ref, mode)
          }
        },
        ...peekCommands,
        reconnectHost: () => { connection.reconnect() },
        returnTo: (id: string) => trail.returnTo(id),
        trailText: t,
        dialogCommands,
        returnFromDialog,
        getPanelTrailLabel,
      }),
    }, AppFrame)
    const disposeShortcut = ctx.shortcuts.register({
      id: 'sidebar.left.toggle' as ShortcutCommandId, label: () => t('toggle'), aliases: ['sidebar', 'toggle left sidebar'],
      defaults: {
        'desktop:macos': { code: 'Backslash', modifiers: ['primary'] },
        'desktop:windows': { code: 'Backslash', modifiers: ['primary'] },
        'desktop:linux': { code: 'Backslash', modifiers: ['primary'] },
        'web:macos': { code: 'Backslash', modifiers: ['primary'] },
        'web:windows': { code: 'Backslash', modifiers: ['primary'] },
      },
      regions: ['page', 'editable'], modals: ['sidebar-drawer'],
      resolve: () => ({ status: 'handled', run: () => { layout.toggleSidebar() } }),
    })
    const disposePanels = ctx.slots.subscribe('main', retainMainPanels)
    const disposePeekBodies = ctx.slots.subscribe('shell.peek', () => { sidePeek.retain() })
    retainMainPanels()
    const hashRouting = attachHashRouting({
      selectPanel: (id) => { layout.selectPanel(id) },
      hasPanel: id => ctx.slots.entries('main').some(entry => entry.options.key === id),
      subscribePanel: listener => panelInfo.subscribe(listener),
      getActivePanel: () => panelInfo.getSnapshot().activePanelId,
      onHashChange: (value) => { hash.set(value) },
    })
    hashHooks.applyPending = hashRouting.applyPending
    hashHooks.write = hashRouting.write
    return () => {
      delete hashHooks.applyPending
      delete hashHooks.write
      clearTimeout(leaving)
      hashRouting.dispose()
      stopReset()
      disposePeekBodies()
      sidePeek.reset()
      breadcrumbs.dispose()
      void disposeSidePeek()
      void disposeRightPanel()
      void disposeBreadcrumbs()
      trail.clear()
      void disposeTrail()
      disposeShortcut()
      layout.dispose()
      disposePanels()
      disposeRegistration()
      disposePanelInfo()
      // provide()'s disposer settles asynchronously; teardown is synchronous fire-and-forget.
      void disposeService()
    }
  }, 'ui-layout: service + root registration')

  // Theme presentation: pure DOM writes from resolved snapshots — initial
  // state through the getter once, then event-driven only; no React path.
  ctx.effect(() => {
    const presenter = new ThemePresenter()
    presenter.apply(ctx.theme.getTheme())
    const off = ctx.on('theme/change', (snapshot) => { presenter.apply(snapshot) })
    return () => {
      off()
      presenter.dispose()
    }
  }, 'ui-layout: theme presenter')
}
