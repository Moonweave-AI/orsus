/** Registers the sidebar shell and global panel navigation. */
import type {} from '@moonweaveai/orsus-client-product-analytics/client'
import type { Context as ClientContext } from '@moonweaveai/cordis'
import type { ReactNode } from 'react'
import { createSnapshotStore, type ObservableSnapshot } from '@moonweaveai/orsus-client-store'
import { CUSTOMIZE_PANEL_ID, resolveSlotLabel } from '@moonweaveai/orsus-client-ui-slots'
import type { MainPanelId } from '@moonweaveai/orsus-client-ui-layout/client'
// Type-only: pulls the locale plugin's Context merge (ctx.locale).
import type {} from '@moonweaveai/orsus-client-locale/client'
// Type-only: pulls the SlotRegistry service merge (ctx.slots).
import type {} from '@moonweaveai/orsus-client-ui-renderer/client'
// Type-only: pulls the Session root standard-props merge.
import type {} from '@moonweaveai/orsus-client-ui-session/client'
// Type-only: pulls the `ctx.remote.memberPreferences` namespace.
import type {} from '@moonweaveai/orsus-api-remotes/client'
import type { SidebarPanelMetadata, SidebarPlacesInjected, SidebarRootInjected } from './contract/slots.ts'
import { createPlaces, placesFromHost, type PlacesPort } from './places.ts'
import { FavoritesSection } from './PlacesSection.tsx'
import { HeaderLeadingControls } from './HeaderLeadingControls.tsx'
import { SidebarRoot } from './SidebarRoot.tsx'
import {
  SidebarScreenButton,
  type SidebarScreenButtonProps,
  type SidebarScreenInjected,
} from './SidebarScreenButton.tsx'
import {
  SidebarScreenStatus,
  type SidebarScreenStatusInjected,
  type SidebarScreenStatusProps,
} from './SidebarScreenStatus.tsx'
import {
  parseSidebarScreenRunning,
  readDesktopScreenCarrier,
  SCREEN_SESSION_OPEN_EVENT,
  SCREEN_SESSION_STATE_EVENT,
  SidebarScreenSource,
  type DesktopScreenBridge,
  type DesktopScreenCarrier,
  type ScreenSessionEntryService,
  type SidebarScreenOperationKind,
  type SidebarScreenOpenDetail,
  type SidebarScreenRunning,
  type SidebarScreenRunningPhase,
  type SidebarScreenSourceOptions,
  type SidebarScreenStateDetail,
  type SidebarScreenView,
} from './screen-source.ts'
import {
  SidebarUpdatePill,
  UpdateStatusCard,
  type SidebarUpdateInjected,
  type SidebarUpdatePillProps,
  type SidebarUpdateTranslate,
  type UpdateStatusCardProps,
} from './SidebarUpdatePill.tsx'
import {
  ShellUpdateSource,
  hasHostUpdateStatusCapability,
  readDesktopUpdateBridge,
  type ShellUpdateBridge,
  type ShellUpdateFailureKind,
  type ShellUpdatePresentation,
  type ShellUpdateSourceOptions,
  type ShellUpdateView,
} from './update-source.ts'
import { installJumpShortcuts } from './jump-shortcuts.ts'
import { arrangeNavigation } from './navigation.ts'
import { en, zh, type SidebarKey } from './locales.ts'

export type {
  SidebarBrandMarkOwnerProps, SidebarBrandNameOwnerProps, SidebarFooterActionOwnerProps, SidebarOnboardingOwnerProps,
  SidebarPanelIconOwnerProps, SidebarPanelMetadata, SidebarPlacesInjected,
  SidebarRootComponentProps, SidebarRootInjected, SidebarSectionOwnerProps, SidebarSettingsOwnerProps,
} from './contract/slots.ts'
export type { SidebarKey } from './locales.ts'
export {
  SidebarScreenButton,
  SidebarScreenStatus,
  SidebarScreenSource,
  parseSidebarScreenRunning,
  readDesktopScreenCarrier,
  SCREEN_SESSION_OPEN_EVENT,
  SCREEN_SESSION_STATE_EVENT,
  SidebarUpdatePill,
  UpdateStatusCard,
  ShellUpdateSource,
  readDesktopUpdateBridge,
}
export type {
  SidebarScreenButtonProps,
  SidebarScreenInjected,
  SidebarScreenOperationKind,
  SidebarScreenRunning,
  SidebarScreenRunningPhase,
  SidebarScreenStatusInjected,
  SidebarScreenStatusProps,
  DesktopScreenBridge,
  DesktopScreenCarrier,
  ScreenSessionEntryService,
  SidebarScreenOpenDetail,
  SidebarScreenSourceOptions,
  SidebarScreenStateDetail,
  SidebarScreenView,
  SidebarUpdateInjected,
  SidebarUpdatePillProps,
  SidebarUpdateTranslate,
  UpdateStatusCardProps,
  ShellUpdateBridge,
  ShellUpdateFailureKind,
  ShellUpdatePresentation,
  ShellUpdateSourceOptions,
  ShellUpdateView,
}

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Installed destinations in visible sidebar order, with the same navigation action. */
    sidebarNavigation: {
      readonly panels: ObservableSnapshot<readonly SidebarPanelMetadata[]>
      readonly selectPanel: SidebarRootInjected['selectPanel']
      /**
       * Reveal a sidebar list without navigating away from the current page.
       * @param id - Registered panel with a sidebar view.
       * @returns Whether the mounted sidebar accepted the request.
       */
      openView(id: MainPanelId): boolean
      /**
       * Render the icon contributed by an installed sidebar destination.
       * @param id - Sidebar destination identity.
       * @param size - Square edge in pixels.
       * @param active - Whether the destination is highlighted.
       * @returns The rendered icon, or undefined until the sidebar mounts.
       */
      renderIcon(id: MainPanelId, size: number, active: boolean): ReactNode
    }
  }
}

declare module '@moonweaveai/orsus-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Sidebar controls and global panel copy. */
    sidebar: SidebarKey
  }
}

/** Dictionary namespace owned by this plugin. */
const NS = 'sidebar'

interface WorkspaceNavigation {
  startSession(workspaceId?: Parameters<SidebarRootInjected['startSession']>[0]): void
  readonly searchEntry: SidebarRootInjected['hooks']['searchEntry']
  readonly searchRequested: SidebarRootInjected['hooks']['searchRequested']
  openSearch(): void
}

/** Services required by the sidebar plugin. */
export const inject = ['slots', 'layout', 'uiWorkspace', 'locale', 'shortcuts']

/** Registers the sidebar shell and its service callbacks.
 * @param ctx - Client root context.
 */
export function apply(ctx: ClientContext): void {
  const workspaceNavigation = ctx.get('uiWorkspace') as unknown as WorkspaceNavigation
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'ui-sidebar: dictionaries')
  const panels = createSnapshotStore<readonly SidebarPanelMetadata[]>([])
  const navIds = createSnapshotStore<readonly string[]>([])
  const syncNavIds = (): void => {
    const ids = ctx.slots.entriesOfSlot('sidebar.navigation')
      .map(({ options }) => options.id)
      .filter((id): id is string => typeof id === 'string')
    const previous = navIds.getSnapshot()
    if (previous.length === ids.length && previous.every((id, index) => id === ids[index])) return
    navIds.set(ids)
  }
  const syncPanels = (): void => {
    const badgeIds = new Set(ctx.slots.entriesOfSlot('sidebar.panel.badge').map(({ options }) => options.id))
    const viewIds = new Set(ctx.slots.entriesOfSlot('sidebar.panel.view').map(({ options }) => options.id))
    const registered = ctx.slots.entriesOfSlot('sidebar.panellist').map(({ options }) => {
      // The list registration requires an id; StoredEntry erases the slot kind.
      const id = options.id as MainPanelId
      return {
        id, order: options.order ?? 0, label: resolveSlotLabel(options.label) ?? id,
        ...(badgeIds.has(id) ? { badge: true as const } : {}),
        ...(viewIds.has(id) ? { hasView: true as const } : {}),
      }
    }).sort((a, b) => a.order - b.order)
    const next = arrangeNavigation(registered)
    const previous = panels.getSnapshot()
    if (previous.length === next.length && previous.every((panel, index) => {
      const candidate = next[index] as SidebarPanelMetadata
      return panel.id === candidate.id && panel.order === candidate.order
        && panel.label === candidate.label && panel.badge === candidate.badge
        && panel.hasView === candidate.hasView
    })) return
    panels.set(next)
  }
  ctx.effect(() => ctx.slots.subscribe('sidebar.panellist', syncPanels), 'ui-sidebar: panel entries')
  ctx.effect(() => ctx.slots.subscribe('sidebar.navigation', syncNavIds), 'ui-sidebar: navigation section entries')
  ctx.effect(() => ctx.slots.subscribe('sidebar.panel.badge', syncPanels), 'ui-sidebar: panel attention counts')
  ctx.effect(() => ctx.slots.subscribe('sidebar.panel.view', syncPanels), 'ui-sidebar: panel views')
  ctx.effect(() => ctx.locale.subscribe(syncPanels), 'ui-sidebar: panel labels')

  const selectPanel: SidebarRootInjected['selectPanel'] = (id) => {
    if (id === CUSTOMIZE_PANEL_ID) ctx.get('productAnalytics')?.track('sidebar_menu_click', { menu_name: 'plugin' })
    // Panels without a breadcrumb source still record a history trail; a destination
    // chosen here starts that history over.
    if (ctx.layout.panelInfo.getSnapshot().activePanelId !== id) ctx.get('navigationTrail')?.clear()
    ctx.layout.selectPanel(id)
  }
  let openView: ((id: MainPanelId) => void) | undefined
  let icons: Parameters<NonNullable<SidebarRootInjected['attachIconRenderer']>>[0] | undefined
  ctx.effect(() => ctx.provide('sidebarNavigation', {
    panels,
    selectPanel,
    openView(id) {
      if (!openView || !panels.getSnapshot().some(panel => panel.id === id && panel.hasView)) return false
      if (ctx.layout.panelInfo.getSnapshot().sidebarCollapsed) ctx.layout.toggleSidebar()
      openView(id)
      return true
    },
    renderIcon: (id, size, active) => icons?.('sidebar.panellist', { size, active }, { only: id }),
  }), 'ui-sidebar: navigation catalog')
  const injectProps = (): SidebarRootInjected => ({
    startSession: (workspaceId) => { workspaceNavigation.startSession(workspaceId) },
    toggleSidebar: () => { ctx.layout.toggleSidebar() },
    openSearch: () => { workspaceNavigation.openSearch() },
    selectPanel,
    attachViewOpener: (open) => {
      openView = open
      return () => { if (openView === open) openView = undefined }
    },
    attachIconRenderer: (render) => {
      icons = render
      return () => { if (icons === render) icons = undefined }
    },
    hooks: { panels, shortcuts: ctx.shortcuts.catalog, navIds,
      searchEntry: workspaceNavigation.searchEntry, searchRequested: workspaceNavigation.searchRequested },
  })
  const remote = ctx.get('remote')
  const memberPlaces: PlacesPort | undefined = remote === undefined ? undefined : {
    async load() {
      const result = await remote.memberPreferences.get()
      if (!result.ok) throw new Error(result.error.message)
      return placesFromHost(result.value.places)
    },
    async save(places) {
      const result = await remote.memberPreferences.update(
        { places: { favorites: [...places.favorites], recent: [...places.recent] } },
        undefined,
      )
      if (!result.ok) throw new Error(result.error.message)
    },
  }
  const placesController = createPlaces(typeof window === 'undefined' ? undefined : window.localStorage, memberPlaces)
  if (remote !== undefined) {
    void placesController.refresh()
    ctx.effect(
      () => remote.$on('member-preferences/changed', () => { void placesController.refresh() }),
      'ui-sidebar: member places changes',
    )
  }
  const activePlace: SidebarPlacesInjected['activePlace'] = (panel) => {
    const metadata = panel === null ? undefined : panels.getSnapshot().find(entry => entry.id === panel)
    return metadata === undefined ? undefined : { panel: metadata.id, label: metadata.label }
  }
  ctx.effect(() => ctx.layout.panelInfo.subscribe(() => {
    const place = activePlace(ctx.layout.panelInfo.getSnapshot().activePanelId)
    if (place !== undefined && place.panel !== 'home') placesController.record(place)
  }), 'ui-sidebar: recent places')
  const placesProps = (): SidebarPlacesInjected => ({
    openPlace: selectPanel,
    activePlace,
    togglePin: place => placesController.togglePin(place),
    unpin: (panel) => { placesController.unpin(panel) },
    clearRecent: () => { placesController.clearRecent() },
    hooks: { places: placesController.places, panels, panelInfo: ctx.layout.panelInfo },
  })
  ctx.slots.inject('sidebar.navigation', () => ctx.slots.register({
    name: 'sidebar.navigation', id: 'favorites', order: 5, locale: NS, inject: placesProps,
  }, FavoritesSection))
  // Desktop updates belong to the account-row control and its collapsed-sidebar badge; this pill reports Host releases.
  if (readDesktopUpdateBridge() === undefined) {
    const hostUpdateStatusEnabled = hasHostUpdateStatusCapability()
    const updateSource = new ShellUpdateSource(remote === undefined || !hostUpdateStatusEnabled ? {} : {
      hostStatusEndpoint: '/api/updates/status',
      hostCheckEndpoint: '/api/updates/check',
    })
    ctx.effect(() => () => { updateSource.dispose() }, 'ui-sidebar: shell updates')
    const updateProps = (): SidebarUpdateInjected => ({
      triggerUpdate: () => { updateSource.triggerUpdate() },
      checkForUpdates: () => { updateSource.checkForUpdates() },
      hooks: { shellUpdate: updateSource.store },
    })
    ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
      name: 'sidebar.footer.action', id: 'shell-update', order: 0, locale: NS, inject: updateProps,
    }, SidebarUpdatePill))
  }
  const desktopScreen = readDesktopScreenCarrier()
  const readScreenService = (scope: ClientContext): ScreenSessionEntryService | undefined => {
    const candidate = (scope as { get(name: string): unknown }).get('screenSessionEntry')
    if (typeof candidate !== 'object' || candidate === null) return undefined
    if (typeof Reflect.get(candidate, 'open') !== 'function') return undefined
    return candidate as ScreenSessionEntryService
  }
  const screenSource = new SidebarScreenSource({
    service: readScreenService(ctx),
    desktopPresent: desktopScreen.desktopPresent,
    bridge: desktopScreen.bridge,
  })
  ctx.effect(() => () => { screenSource.dispose() }, 'ui-sidebar: screen entry source')
  ;(ctx as {
    inject(deps: readonly string[], callback: (scope: ClientContext) => void): unknown
  }).inject(['screenSessionEntry'], (screenScope) => {
    const service = readScreenService(screenScope)
    if (service === undefined) return
    screenScope.effect(() => screenSource.attachService(service), 'ui-sidebar: screen entry service')
  })
  const screenProps = (): SidebarScreenInjected => ({
    openScreen: () => { screenSource.openScreen() },
    hooks: { sidebarScreen: screenSource.store },
  })
  ctx.slots.inject('sidebar.account.action', () => ctx.slots.register({
    name: 'sidebar.account.action', id: 'use-my-screen', order: 10, locale: NS, inject: screenProps,
  }, SidebarScreenButton))
  const screenStatusProps = (): SidebarScreenStatusInjected => ({
    showScreen: () => { screenSource.openScreen() },
    stopScreen: () => { screenSource.stopScreen() },
    hooks: { sidebarScreen: screenSource.store },
  })
  ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
    name: 'sidebar.footer.action', id: 'screen-status', order: 1, locale: NS, inject: screenStatusProps,
  }, SidebarScreenStatus))
  ctx.effect(() => installJumpShortcuts(panels, ctx.shortcuts, selectPanel), 'ui-sidebar: jump shortcuts')
  ctx.slots.inject('sidebar', () => ctx.slots.register({
    name: 'sidebar',
    locale: NS,
    children: {
      'sidebar.command': { kind: 'single', scope: 'root' },
      'sidebar.space.switcher': { kind: 'single', scope: 'root' },
      'sidebar.actions': { kind: 'list', scope: 'root' },
      'sidebar.brand.mark': { kind: 'single', scope: 'root' },
      'sidebar.brand.name': { kind: 'single', scope: 'root' },
      'sidebar.toggle.badge': { kind: 'single', scope: 'root' },
      'sidebar.panellist': { kind: 'list', scope: 'root' },
      'sidebar.panel.badge': { kind: 'list', scope: 'root' },
      'sidebar.panel.view': { kind: 'list', scope: 'root' },
      'sidebar.navigation': { kind: 'list', scope: 'root' },
      'sidebar.workspaces': { kind: 'single', scope: 'root' },
      'sidebar.recent': { kind: 'single', scope: 'root' },
      'sidebar.onboarding': { kind: 'single', scope: 'root' },
      'sidebar.account.action': { kind: 'list', scope: 'root' },
      'sidebar.settings': { kind: 'single', scope: 'root' },
      'sidebar.footer.action': { kind: 'list', scope: 'root' },
    },
    inject: injectProps,
  }, SidebarRoot))
  // macOS desktop hides the collapsed sidebar entirely, so the open/New
  // Session controls move into the frame's window-chrome seat beside the
  // traffic lights; the occupant reuses the shell's injected actions, and
  // the AppFrame mounts the seat only while the column is fully hidden.
  ctx.slots.inject('shell.leading', () => ctx.slots.register({
    name: 'shell.leading',
    locale: NS,
    children: { 'shell.leading.badge': { kind: 'single', scope: 'root' } },
    inject: injectProps,
  }, HeaderLeadingControls))
  syncPanels()
  syncNavIds()
}
