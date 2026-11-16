/**
 * Sidebar navigation layout: arranges the registered global panels into the
 * small grouped top navigation. Panel registrants own their id, label, and
 * icon; this file owns which panels share a group and the top-level order.
 */
import type { SidebarPanelMetadata } from './contract/slots.ts'

/** Group ids of the top navigation; each id keys a `group.<id>` dictionary entry. */
export type NavigationGroupId = 'organization' | 'work' | 'insights'

/** One top-navigation entry: a single panel row or a labelled group of rows. */
export type NavigationEntry =
  | { readonly kind: 'panel'; readonly panel: SidebarPanelMetadata }
  | { readonly kind: 'group'; readonly id: NavigationGroupId; readonly panels: readonly SidebarPanelMetadata[] }

interface GroupSpec {
  readonly group: NavigationGroupId
  readonly members: readonly string[]
}

/**
 * Top-level order of the navigation. A string is a panel id shown as its own row; a group lists the panel ids it
 * holds, in display order. Organization holds the org-system pages (Org chart, Residents, Workforce), Work holds the
 * Space Projects & tasks panel, and Insights holds Goals, Signals, and Dashboards. The `schedules` panel (labelled
 * Automations) is its own row between Chat and Plugins.
 */
export const NAVIGATION_LAYOUT: readonly (string | GroupSpec)[] = [
  'home',
  'inbox',
  'planner',
  { group: 'organization', members: ['org-chart', 'org-residents', 'workforce'] },
  'space-chat',
  'schedules',
  { group: 'work', members: ['teams'] },
  { group: 'insights', members: ['goals', 'signals', 'dashboards'] },
  'plugins',
]

/**
 * Arrange registered panels into navigation entries.
 * A layout panel that is not registered is skipped, and a group with no registered member is omitted. A registered
 * panel that the layout does not name keeps its registration `order` and follows the layout entries as its own row.
 * @param panels - active panel metadata, already sorted by ascending `order`.
 * @returns the entries in display order.
 */
export function arrangeNavigation(panels: readonly SidebarPanelMetadata[]): readonly NavigationEntry[] {
  const byId = new Map<string, SidebarPanelMetadata>(panels.map(panel => [panel.id, panel]))
  const placed = new Set<string>()
  const take = (id: string): SidebarPanelMetadata | undefined => {
    const panel = byId.get(id)
    if (panel !== undefined) placed.add(id)
    return panel
  }
  const entries: NavigationEntry[] = []
  for (const slot of NAVIGATION_LAYOUT) {
    if (typeof slot === 'string') {
      const panel = take(slot)
      if (panel !== undefined) entries.push({ kind: 'panel', panel })
      continue
    }
    const members = slot.members.flatMap((id) => {
      const panel = take(id)
      return panel === undefined ? [] : [panel]
    })
    if (members.length > 0) entries.push({ kind: 'group', id: slot.group, panels: members })
  }
  for (const panel of panels) {
    if (!placed.has(panel.id)) entries.push({ kind: 'panel', panel })
  }
  return entries
}
