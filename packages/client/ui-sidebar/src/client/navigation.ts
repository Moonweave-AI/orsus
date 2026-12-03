/**
 * Sidebar navigation layout: arranges the registered global panels into one
 * flat top navigation. Panel registrants own their id, label, and icon; this
 * file owns which panels are listed and their order.
 */
import type { SidebarPanelMetadata } from './contract/slots.ts'

/**
 * Main navigation order: Home, Inbox, Messages, Projects & tasks, Calendar, Goals, Org & agents, Automations,
 * Customize. Only registered panels appear.
 */
export const NAVIGATION_ORDER: readonly string[] = [
  'home', 'comms-inbox', 'comms-messages', 'work-projects', 'work-calendar', 'goals', 'org-chart', 'automations', 'customize', 'inbox', 'space-chat',
]

/** Panel id of the Automations destination in the primary navigation. */
export const AUTOMATIONS_PANEL_ID = 'automations'

/** Panel id of the Customize destination in the primary navigation. */
export const CUSTOMIZE_PANEL_ID = 'customize'

/** Panels that have no navigation row (the work pages replace `teams`, `calendar`); reachable from the palette and jump keys. */
export const UNLISTED_PANEL_IDS: ReadonlySet<string> = new Set(['planner', 'teams', 'calendar'])

/**
 * Whether a panel has a row in the navigation list.
 * @param id - registered panel id.
 * @returns true for all panels except unlisted legacy panel ids, including `automations` and `customize`.
 */
export function hasNavigationRow(id: string): boolean {
  if (id === AUTOMATIONS_PANEL_ID || id === CUSTOMIZE_PANEL_ID) return true
  return !UNLISTED_PANEL_IDS.has(id)
}

/**
 * Arrange registered panels into the navigation rows.
 * A listed panel that is not registered is skipped. A registered panel that is neither listed nor unlisted keeps its
 * registration `order` and follows the listed rows.
 * @param panels - active panel metadata, already sorted by ascending `order`.
 * @returns the rows in display order.
 */
export function arrangeNavigation(panels: readonly SidebarPanelMetadata[]): readonly SidebarPanelMetadata[] {
  const byId = new Map<string, SidebarPanelMetadata>(panels.map(panel => [panel.id, panel]))
  const placed = new Set<string>([...NAVIGATION_ORDER, ...UNLISTED_PANEL_IDS])
  const rows = NAVIGATION_ORDER.flatMap((id) => {
    const panel = byId.get(id)
    return panel === undefined ? [] : [panel]
  })
  return [...rows, ...panels.filter(panel => !placed.has(panel.id))]
}
