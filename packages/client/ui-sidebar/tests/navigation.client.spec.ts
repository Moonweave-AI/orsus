/** Ordering and filtering of the registered global panels. */
import { describe, expect, it } from 'vitest'
import type { MainPanelId } from '@moonweaveai/dsh-client-ui-layout/client'
import type { SidebarPanelMetadata } from '../src/client/contract/slots.ts'
import { arrangeNavigation, NAVIGATION_ORDER } from '../src/client/navigation.ts'

const panel = (id: string, order = 0): SidebarPanelMetadata => ({ id: id as MainPanelId, order, label: id })
const outline = (panels: readonly SidebarPanelMetadata[]): string[] => arrangeNavigation(panels).map(row => row.id)

describe('arrangeNavigation', () => {
  it('lists Home, Inbox, Messages, Projects & tasks, Goals, Org, then Customize, and and hides Planner', () => {
    const ids = ['customize', 'home', 'inbox', 'planner', 'org-chart', 'space-chat', 'goals', 'teams']
    expect(outline(ids.map((id, order) => panel(id, order)))).toEqual([
      'home', 'inbox', 'space-chat', 'teams', 'goals', 'org-chart', 'customize',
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
})
