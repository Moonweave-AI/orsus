/**
 * Sidebar navigation layout: arranges the registered global panels into one
 * flat top navigation. Panel registrants own their id, label, and icon; this
 * file owns which panels are listed and their order.
 */
import type { SidebarPanelMetadata } from './contract/slots.ts'

/**
 * Main navigation order: Home, Inbox, Messages, Projects & tasks, Goals, Calendar, Org & agents, Automations,
 * Customize. Only registered panels appear.
 */
export const NAVIGATION_ORDER: readonly string[] = [
  'home', 'comms-inbox', 'comms-messages', 'work-projects', 'goals', 'work-calendar', 'org-chart', 'automations', 'customize', 'inbox', 'space-chat',
]

/** Primary navigation rows kept directly visible above `More` (Design Lab v7 4+More order). */
export const PRIMARY_NAV_IDS: readonly string[] = ['home', 'comms-inbox', 'comms-messages', 'work-projects']

/** Panel id of the Automations destination in the secondary navigation (`More`). */
export const AUTOMATIONS_PANEL_ID = 'automations'

/** Panel id of the Customize destination in the secondary navigation (`More`). */
export const CUSTOMIZE_PANEL_ID = 'customize'

/**
 * Panels with no navigation row (work pages replace `teams`, `calendar`, `goals`, `work-calendar`);
 * reachable from tabs, the palette, jump keys, and URL hashes.
 */
export const UNLISTED_PANEL_IDS: ReadonlySet<string> = new Set(['planner', 'teams', 'calendar', 'goals', 'work-calendar'])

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

/**
 * Partition visible navigation rows into the top-level primary group (up to 4) and the `More` secondary group.
 * @param panels - active panel metadata, sorted by ascending `order`.
 * @returns primary rows shown directly and secondary rows shown inside the in-place `More` view.
 */
export function splitNavigation(panels: readonly SidebarPanelMetadata[]): {
  readonly primary: readonly SidebarPanelMetadata[]
  readonly secondary: readonly SidebarPanelMetadata[]
} {
  const visible = arrangeNavigation(panels).filter(panel => hasNavigationRow(panel.id))
  const hasCanonicalPrimary = visible.some(panel => PRIMARY_NAV_IDS.includes(panel.id))
  if (!hasCanonicalPrimary) {
    return { primary: visible.slice(0, 4), secondary: visible.slice(4) }
  }
  const primarySet = new Set(PRIMARY_NAV_IDS)
  return {
    primary: visible.filter(panel => primarySet.has(panel.id)),
    secondary: visible.filter(panel => !primarySet.has(panel.id)),
  }
}
