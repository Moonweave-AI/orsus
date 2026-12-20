/** Ordering and filtering of the registered global panels. */
import { describe, expect, it } from 'vitest'
import type { MainPanelId } from '@moonweaveai/orsus-client-ui-layout/client'
import type { SidebarPanelMetadata } from '../src/client/contract/slots.ts'
import { arrangeNavigation, AUTOMATIONS_PANEL_ID, CUSTOMIZE_PANEL_ID, hasNavigationRow, NAVIGATION_ORDER, splitNavigation } from '../src/client/navigation.ts'

const panel = (id: string, order = 0): SidebarPanelMetadata => ({ id: id as MainPanelId, order, label: id })
const outline = (panels: readonly SidebarPanelMetadata[]): string[] => arrangeNavigation(panels).map(row => row.id)

describe('arrangeNavigation', () => {
  it('lists Home, Inbox, Messages, Projects & tasks, Goals, Calendar, Org, Automations, Customize, legacy inbox/space-chat, and hides Planner', () => {
    const ids = ['customize', 'automations', 'home', 'comms-inbox', 'inbox', 'planner', 'org-chart', 'comms-messages', 'space-chat', 'goals', 'work-projects', 'work-calendar', 'teams', 'calendar']
    expect(outline(ids.map((id, order) => panel(id, order)))).toEqual([
      'home', 'comms-inbox', 'comms-messages', 'work-projects', 'goals', 'work-calendar', 'org-chart', 'automations', 'customize', 'inbox', 'space-chat',
    ])
  })

  it('keeps the listed order, not the registration order', () => {
    expect(outline([panel('org-chart', 1), panel('comms-messages', 9)])).toEqual(['comms-messages', 'org-chart'])
  })

  it('omits unregistered panels', () => {
    expect(outline([panel('planner')])).toEqual([])
    expect(outline([])).toEqual([])
  })

  it('appends panels the layout does not name after the listed rows in registration order', () => {
    expect(outline([panel('zeta', 3), panel('home', 1), panel('alpha', 2), panel('customize', 0), panel('automations', 4)]))
      .toEqual(['home', 'automations', 'customize', 'zeta', 'alpha'])
  })

  it('lists every panel at most once', () => {
    expect(new Set(NAVIGATION_ORDER).size).toBe(NAVIGATION_ORDER.length)
  })

  it('gives Automations and Customize primary navigation rows and excludes unlisted legacy panels', () => {
    expect(hasNavigationRow(AUTOMATIONS_PANEL_ID)).toBe(true)
    expect(hasNavigationRow(CUSTOMIZE_PANEL_ID)).toBe(true)
    expect(hasNavigationRow('home')).toBe(true)
    expect(hasNavigationRow('planner')).toBe(false)
  })

  it('splits canonical panels into 4 primary rows and deduplicated More secondary rows (omitting goals/work-calendar tabs)', () => {
    const ids = ['home', 'comms-inbox', 'comms-messages', 'work-projects', 'work-calendar', 'goals', 'org-chart', 'automations', 'customize', 'swarm', 'memory-explorer']
    const result = splitNavigation(ids.map((id, order) => panel(id, order)))
    expect(result.primary.map(row => row.id)).toEqual(['home', 'comms-inbox', 'comms-messages', 'work-projects'])
    expect(result.secondary.map(row => row.id)).toEqual(['org-chart', 'automations', 'customize', 'swarm', 'memory-explorer'])
  })

  it('falls back to the first 4 rows when no canonical primary panel is registered', () => {
    const result = splitNavigation(['a', 'b', 'c', 'd', 'e'].map((id, order) => panel(id, order)))
    expect(result.primary.map(row => row.id)).toEqual(['a', 'b', 'c', 'd'])
    expect(result.secondary.map(row => row.id)).toEqual(['e'])
  })
})
