/**
 * Sidebar navigation layout: arranges the registered global panels into one
 * flat top navigation. Panel registrants own their id, label, and icon; this
 * file owns which panels are listed and their order.
 */
import { CUSTOMIZE_PANEL_ID } from '@moonweaveai/orsus-client-ui-slots'
import type { SidebarPanelMetadata } from './contract/slots.ts'

/**
 * Main navigation order: Home, Inbox, Messages, Projects & tasks, then the More rows: Code review, Automations,
 * Customize, Org & agents. Only registered panels appear.
 */
export const NAVIGATION_ORDER: readonly string[] = [
  'home', 'comms-inbox', 'comms-messages', 'work-projects', 'code-review', 'automations', CUSTOMIZE_PANEL_ID, 'org-chart',
]

/** Primary navigation rows kept directly visible above `More`, in order. */
export const PRIMARY_NAV_IDS: readonly string[] = ['home', 'comms-inbox', 'comms-messages', 'work-projects']

/**
 * Goals and Calendar have tabs under Projects & tasks. Their standalone panels stay reachable through
 * the command palette, jump keys, and URL hashes.
 */
export const UNLISTED_PANEL_IDS: ReadonlySet<string> = new Set(['goals', 'work-calendar'])

/**
 * Whether a panel has a row in the navigation list.
 * @param id - registered panel id.
 * @returns whether the panel appears in the primary list or More.
 */
export function hasNavigationRow(id: string): boolean {
  return !UNLISTED_PANEL_IDS.has(id)
}

/**
 * Arrange the full panel catalog. Registered panels outside the main navigation order follow in registration order.
 * @param panels - active panel metadata, already sorted by ascending `order`.
 * @returns the ordered catalog, including panels without a sidebar row.
 */
export function arrangeNavigation(panels: readonly SidebarPanelMetadata[]): readonly SidebarPanelMetadata[] {
  const byId = new Map<string, SidebarPanelMetadata>(panels.map(panel => [panel.id, panel]))
  const placed = new Set(NAVIGATION_ORDER)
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
