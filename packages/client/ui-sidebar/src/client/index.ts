/** Registers the sidebar shell and global panel navigation. */
import type {} from '@moonweaveai/dsh-client-product-analytics/client'
import type { Context as ClientContext } from '@moonweaveai/cordis'
import type { ReactNode } from 'react'
import { createSnapshotStore, type ObservableSnapshot } from '@moonweaveai/dsh-client-store'
import { resolveSlotLabel } from '@moonweaveai/dsh-client-ui-slots'
import type { MainPanelId } from '@moonweaveai/dsh-client-ui-layout/client'
// Type-only: pulls the locale plugin's Context merge (ctx.locale).
import type {} from '@moonweaveai/dsh-client-locale/client'
// Type-only: pulls the SlotRegistry service merge (ctx.slots).
import type {} from '@moonweaveai/dsh-client-ui-renderer/client'
// Type-only: pulls the Session root standard-props merge.
import type {} from '@moonweaveai/dsh-client-ui-session/client'
// Type-only: pulls the `ctx.remote.memberPreferences` namespace.
import type {} from '@moonweaveai/dsh-api-remotes/client'
import type { SidebarPanelMetadata, SidebarPlacesInjected, SidebarRootInjected } from './contract/slots.ts'
import { createPlaces, placesFromHost, type PlacesPort } from './places.ts'
import { FavoritesSection, RecentSection } from './PlacesSection.tsx'
import { HeaderLeadingControls } from './HeaderLeadingControls.tsx'
import { SidebarRoot } from './SidebarRoot.tsx'
import { installJumpShortcuts } from './jump-shortcuts.ts'
import { arrangeNavigation, CUSTOMIZE_PANEL_ID } from './navigation.ts'
import { en, zh, type SidebarKey } from './locales.ts'

export type {
  SidebarBrandMarkOwnerProps, SidebarBrandNameOwnerProps, SidebarFooterActionOwnerProps,
  SidebarPanelIconOwnerProps, SidebarPanelMetadata, SidebarPlacesInjected,
  SidebarRootComponentProps, SidebarRootInjected, SidebarSectionOwnerProps, SidebarSettingsOwnerProps,
} from './contract/slots.ts'
export type { SidebarKey } from './locales.ts'

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Installed destinations in visible sidebar order, with the same navigation action. */
    sidebarNavigation: {
      readonly panels: ObservableSnapshot<readonly SidebarPanelMetadata[]>
      readonly selectPanel: SidebarRootInjected['selectPanel']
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

declare module '@moonweaveai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Sidebar controls and global panel copy. */
    sidebar: SidebarKey
  }
}

/** Dictionary namespace owned by this plugin. */
const NS = 'sidebar'

interface WorkspaceNavigation {
  startSession(workspaceId?: Parameters<SidebarRootInjected['startSession']>[0]): void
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
  const syncPanels = (): void => {
    const badgeIds = new Set(ctx.slots.entriesOfSlot('sidebar.panel.badge').map(({ options }) => options.id))
    const registered = ctx.slots.entriesOfSlot('sidebar.panellist').map(({ options }) => {
      // The list registration requires an id; StoredEntry erases the slot kind.
      const id = options.id as MainPanelId
      return {
        id, order: options.order ?? 0, label: resolveSlotLabel(options.label) ?? id,
        ...(badgeIds.has(id) ? { badge: true as const } : {}),
      }
    }).sort((a, b) => a.order - b.order)
    // The Customize row is named by the sidebar, whichever page currently registers it.
    const next = arrangeNavigation(registered).map(panel =>
      panel.id === CUSTOMIZE_PANEL_ID ? { ...panel, label: ctx.locale.bind(NS)('nav.customize') } : panel)
    const previous = panels.getSnapshot()
    if (previous.length === next.length && previous.every((panel, index) => {
      const candidate = next[index] as SidebarPanelMetadata
      return panel.id === candidate.id && panel.order === candidate.order
        && panel.label === candidate.label && panel.badge === candidate.badge
    })) return
    panels.set(next)
  }
  ctx.effect(() => ctx.slots.subscribe('sidebar.panellist', syncPanels), 'ui-sidebar: panel entries')
  ctx.effect(() => ctx.slots.subscribe('sidebar.panel.badge', syncPanels), 'ui-sidebar: panel attention counts')
  ctx.effect(() => ctx.locale.subscribe(syncPanels), 'ui-sidebar: panel labels')

  const selectPanel: SidebarRootInjected['selectPanel'] = (id) => {
    if (id === 'customize') ctx.get('productAnalytics')?.track('sidebar_menu_click', { menu_name: 'plugin' })
    // Panels without a breadcrumb source still record a history trail; a destination
    // chosen here starts that history over.
    if (ctx.layout.panelInfo.getSnapshot().activePanelId !== id) ctx.get('navigationTrail')?.clear()
    ctx.layout.selectPanel(id)
  }
  let icons: Parameters<NonNullable<SidebarRootInjected['attachIconRenderer']>>[0] | undefined
  ctx.effect(() => ctx.provide('sidebarNavigation', {
    panels,
    selectPanel,
    renderIcon: (id, size, active) => icons?.('sidebar.panellist', { size, active }, { only: id }),
  }), 'ui-sidebar: navigation catalog')
  const injectProps = (): SidebarRootInjected => ({
    startSession: (workspaceId) => { workspaceNavigation.startSession(workspaceId) },
    toggleSidebar: () => { ctx.layout.toggleSidebar() },
    selectPanel,
    attachIconRenderer: (render) => {
      icons = render
      return () => { if (icons === render) icons = undefined }
    },
    hooks: { panels, shortcuts: ctx.shortcuts.catalog },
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
  ctx.slots.inject('sidebar.navigation', () => ctx.slots.register({
    name: 'sidebar.navigation', id: 'recent', order: 1000, locale: NS, inject: placesProps,
  }, RecentSection))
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
      'sidebar.navigation': { kind: 'list', scope: 'root' },
      'sidebar.workspaces': { kind: 'single', scope: 'root' },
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
    inject: injectProps,
  }, HeaderLeadingControls))
  syncPanels()
}
