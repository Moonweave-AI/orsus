/**
 * Sidebar navigation layout: arranges the registered global panels into one
 * flat top navigation. Panel registrants own their id, label, and icon; this
 * file owns which panels are listed and their order.
 */
import type { SidebarPanelMetadata } from './contract/slots.ts'

/**
 * Main navigation order: Home, Inbox, Messages, Projects & tasks, Goals, Org. Only registered panels appear.
 */
export const NAVIGATION_ORDER: readonly string[] = ['home', 'inbox', 'space-chat', 'teams', 'goals', 'org-chart']

/**
 * The Customize destination, one row after the main navigation. The first id that is registered is shown: the
 * Customize page's own id wins, and the plugin panel stands in until it is registered.
 */
export const CUSTOMIZE_PANEL_IDS: readonly string[] = ['customize', 'plugins']

/** Panels registered by other packages that have no navigation row; they stay reachable from the palette and jump keys. */
export const UNLISTED_PANEL_IDS: ReadonlySet<string> = new Set(['planner', 'dashboards', 'schedules'])

/**
 * Arrange registered panels into the navigation rows.
 * A listed panel that is not registered is skipped. A registered panel that is neither listed nor unlisted keeps its
 * registration `order` and follows the listed rows.
 * @param panels - active panel metadata, already sorted by ascending `order`.
 * @returns the rows in display order.
 */
export function arrangeNavigation(panels: readonly SidebarPanelMetadata[]): readonly SidebarPanelMetadata[] {
  const byId = new Map<string, SidebarPanelMetadata>(panels.map(panel => [panel.id, panel]))
  const customize = CUSTOMIZE_PANEL_IDS.find(id => byId.has(id))
  const placed = new Set<string>([...NAVIGATION_ORDER, ...CUSTOMIZE_PANEL_IDS, ...UNLISTED_PANEL_IDS])
  const listed = [...NAVIGATION_ORDER, ...(customize === undefined ? [] : [customize])]
  const rows = listed.flatMap((id) => {
    const panel = byId.get(id)
    return panel === undefined ? [] : [panel]
  })
  return [...rows, ...panels.filter(panel => !placed.has(panel.id))]
}
