/** Grouping and ordering of the registered global panels. */
import { describe, expect, it } from 'vitest'
import type { MainPanelId } from '@moonweaveai/dsh-client-ui-layout/client'
import type { SidebarPanelMetadata } from '../src/client/contract/slots.ts'
import { arrangeNavigation, NAVIGATION_LAYOUT } from '../src/client/navigation.ts'

const panel = (id: string, order = 0): SidebarPanelMetadata => ({ id: id as MainPanelId, order, label: id })

/** Compact notation: panel id, or `group:id[members]`. */
function outline(panels: readonly SidebarPanelMetadata[]): string[] {
  return arrangeNavigation(panels).map(entry => entry.kind === 'panel'
    ? entry.panel.id
    : `${entry.id}[${entry.panels.map(item => item.id).join(',')}]`)
}

describe('arrangeNavigation', () => {
  it('collapses the flat registrations into a small grouped list', () => {
    const ids = ['plugins', 'home', 'inbox', 'planner', 'org-chart', 'workforce', 'space-chat', 'goals', 'schedules',
      'dashboards', 'teams', 'org-residents']
    const entries = outline(ids.map((id, order) => panel(id, order)))
    expect(entries).toEqual([
      'personal[home,inbox,space-chat,org-chart,org-residents,workforce]',
      'work[teams,planner,goals,schedules,dashboards]',
      'plugins',
    ])
    expect(entries.length).toBeLessThan(ids.length)
  })

  it('keeps the member order of the layout, not the registration order', () => {
    expect(outline([panel('workforce', 1), panel('org-chart', 9)])).toEqual(['personal[org-chart,workforce]'])
  })

  it('omits unregistered panels and groups without registered members', () => {
    expect(outline([panel('home'), panel('dashboards')])).toEqual(['personal[home]', 'work[dashboards]'])
    expect(outline([])).toEqual([])
  })

  it('renders only the plugins row when no team panel is registered', () => {
    expect(outline([panel('plugins')])).toEqual(['plugins'])
  })

  it('appends panels the layout does not name after the layout entries in registration order', () => {
    expect(outline([panel('zeta', 3), panel('home', 1), panel('alpha', 2), panel('plugins', 0)]))
      .toEqual(['personal[home]', 'plugins', 'zeta', 'alpha'])
  })

  it('places every panel at most once', () => {
    const names = NAVIGATION_LAYOUT.flatMap(slot => typeof slot === 'string' ? [slot] : slot.members)
    expect(new Set(names).size).toBe(names.length)
  })
})
