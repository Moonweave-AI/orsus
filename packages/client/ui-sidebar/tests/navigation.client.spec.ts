/** Ordering and filtering of the registered global panels. */
import { describe, expect, it } from 'vitest'
import type { MainPanelId } from '@moonweaveai/dsh-client-ui-layout/client'
import type { SidebarPanelMetadata } from '../src/client/contract/slots.ts'
import { arrangeNavigation, CUSTOMIZE_PANEL_ID, hasNavigationRow, NAVIGATION_ORDER } from '../src/client/navigation.ts'

const panel = (id: string, order = 0): SidebarPanelMetadata => ({ id: id as MainPanelId, order, label: id })
const outline = (panels: readonly SidebarPanelMetadata[]): string[] => arrangeNavigation(panels).map(row => row.id)

describe('arrangeNavigation', () => {
  it('lists Home, Inbox, Messages, Projects & tasks, Calendar, Goals, Org, then Customize, and hides Planner', () => {
    const ids = ['customize', 'home', 'inbox', 'planner', 'org-chart', 'space-chat', 'goals', 'work-projects', 'work-calendar', 'teams', 'calendar']
    expect(outline(ids.map((id, order) => panel(id, order)))).toEqual([
      'home', 'inbox', 'space-chat', 'work-projects', 'work-calendar', 'goals', 'org-chart', 'customize',
    ])
  })

  it('keeps the listed order, not the registration order', () => {
    expect(outline([panel('org-chart', 1), panel('space-chat', 9)])).toEqual(['space-chat', 'org-chart'])
  })

  it('omits unregistered panels', () => {
    expect(outline([panel('planner')])).toEqual([])
    expect(outline([])).toEqual([])
  })

  it('appends panels the layout does not name after the listed rows in registration order', () => {
    expect(outline([panel('zeta', 3), panel('home', 1), panel('alpha', 2), panel('customize', 0)]))
      .toEqual(['home', 'customize', 'zeta', 'alpha'])
  })

  it('lists every panel at most once', () => {
    expect(new Set(NAVIGATION_ORDER).size).toBe(NAVIGATION_ORDER.length)
  })

  it('gives every panel a navigation row except Customize, which the account menu opens', () => {
    expect(hasNavigationRow(CUSTOMIZE_PANEL_ID)).toBe(false)
    expect(hasNavigationRow('home')).toBe(true)
  })
})
