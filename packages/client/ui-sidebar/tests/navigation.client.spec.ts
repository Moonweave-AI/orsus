/** Ordering and filtering of the registered global panels. */
import { describe, expect, it } from 'vitest'
import type { MainPanelId } from '@moonweaveai/orsus-client-ui-layout/client'
import type { SidebarPanelMetadata } from '../src/client/contract/slots.ts'
import { arrangeNavigation, hasNavigationRow, NAVIGATION_ORDER, splitNavigation, UNLISTED_PANEL_IDS } from '../src/client/navigation.ts'

const panel = (id: string, order = 0): SidebarPanelMetadata => ({ id: id as MainPanelId, order, label: id })
const outline = (panels: readonly SidebarPanelMetadata[]): string[] => arrangeNavigation(panels).map(row => row.id)

describe('arrangeNavigation', () => {
  it('orders the sidebar destinations first and keeps Goals and Calendar in the panel catalog', () => {
    const ids = ['customize', 'automations', 'home', 'comms-inbox', 'org-chart', 'comms-messages', 'goals', 'work-projects', 'work-calendar']
    expect(outline(ids.map((id, order) => panel(id, order)))).toEqual([
      'home', 'comms-inbox', 'comms-messages', 'work-projects', 'automations', 'customize', 'org-chart', 'goals', 'work-calendar',
    ])
  })

  it('keeps the listed order, not the registration order', () => {
    expect(outline([panel('org-chart', 1), panel('comms-messages', 9)])).toEqual(['comms-messages', 'org-chart'])
  })

  it('omits unregistered panels', () => {
    expect(outline([])).toEqual([])
  })

  it('appends panels the layout does not name after the listed rows in registration order', () => {
    expect(outline([panel('zeta', 3), panel('home', 1), panel('alpha', 2), panel('customize', 0), panel('automations', 4)]))
      .toEqual(['home', 'automations', 'customize', 'zeta', 'alpha'])
  })

  it('lists every panel at most once', () => {
    expect(new Set(NAVIGATION_ORDER).size).toBe(NAVIGATION_ORDER.length)
  })

  it('keeps sidebar destinations and hidden Work panels disjoint', () => {
    expect(UNLISTED_PANEL_IDS).toEqual(new Set(['goals', 'work-calendar']))
    expect(NAVIGATION_ORDER.every(hasNavigationRow)).toBe(true)
  })

  it('gives Automations and Customize sidebar rows while Goals and Calendar use Work tabs', () => {
    expect(hasNavigationRow('automations')).toBe(true)
    expect(hasNavigationRow('customize')).toBe(true)
    expect(hasNavigationRow('home')).toBe(true)
    expect(hasNavigationRow('goals')).toBe(false)
    expect(hasNavigationRow('work-calendar')).toBe(false)
  })

  it('splits canonical panels into 4 primary rows and deduplicated More secondary rows (omitting goals/work-calendar tabs)', () => {
    const ids = ['home', 'comms-inbox', 'comms-messages', 'work-projects', 'work-calendar', 'goals', 'org-chart', 'automations', 'customize', 'swarm', 'memory-explorer']
    const result = splitNavigation(ids.map((id, order) => panel(id, order)))
    expect(result.primary.map(row => row.id)).toEqual(['home', 'comms-inbox', 'comms-messages', 'work-projects'])
    expect(result.secondary.map(row => row.id)).toEqual(['automations', 'customize', 'org-chart', 'swarm', 'memory-explorer'])
  })

  it('falls back to the first 4 rows when no canonical primary panel is registered', () => {
    const result = splitNavigation(['a', 'b', 'c', 'd', 'e'].map((id, order) => panel(id, order)))
    expect(result.primary.map(row => row.id)).toEqual(['a', 'b', 'c', 'd'])
    expect(result.secondary.map(row => row.id)).toEqual(['e'])
  })
})
