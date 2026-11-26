/** The Automations page path: group, page, and the open detail. */
import { describe, expect, it, vi } from 'vitest'
import { scheduleBreadcrumbs } from '../src/client/breadcrumbs.ts'

describe('Automations path', () => {
  it('appends the open detail, offers the list as its ancestor, and removes only the current detail', () => {
    let panel = 'Automations'
    const path = scheduleBreadcrumbs(() => ({ group: 'Team features', panel }))
    const outline = () => path.source.getSnapshot().map(crumb => [crumb.id, crumb.label, crumb.select !== undefined])
    expect(outline()).toEqual([['schedules:group', 'Team features', false], ['schedules', 'Automations', false]])

    const close = vi.fn()
    const hideFirst = path.showDetail({ id: 'first', label: 'Review', close })
    expect(outline()).toEqual([
      ['schedules:group', 'Team features', false], ['schedules', 'Automations', true], ['schedules:first', 'Review', false],
    ])
    void path.source.getSnapshot()[1]!.select!()
    expect(close).toHaveBeenCalledOnce()

    const hideSecond = path.showDetail({ id: 'second', label: 'Release', close })
    hideFirst()
    expect(outline().at(-1)).toEqual(['schedules:second', 'Release', false])
    hideSecond()
    panel = '自动化'
    path.refresh()
    expect(outline()).toEqual([['schedules:group', 'Team features', false], ['schedules', '自动化', false]])
  })
})
