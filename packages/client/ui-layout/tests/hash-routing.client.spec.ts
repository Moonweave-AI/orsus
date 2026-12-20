// @vitest-environment jsdom
/** Bidirectional URL-hash deep-linking for registered main panels. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MainPanelId } from '../src/client/service.ts'
import { attachHashRouting, hashForPanel, parseHashRoute } from '../src/client/hash-routing.ts'

afterEach(() => {
  window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`)
})

describe('hash-routing', () => {
  it('maps canonical hashes and prefix routes while rejecting empty/unknown hashes', () => {
    expect(parseHashRoute('#/home')).toEqual({ matched: true, panelId: 'home' })
    expect(parseHashRoute('#/inbox')).toEqual({ matched: true, panelId: 'comms-inbox' })
    expect(parseHashRoute('#/messages')).toEqual({ matched: true, panelId: 'comms-messages' })
    expect(parseHashRoute('#/projects')).toEqual({ matched: true, panelId: 'work-projects' })
    expect(parseHashRoute('#/docs')).toEqual({ matched: true, panelId: 'docs' })
    expect(parseHashRoute('#/files')).toEqual({ matched: true, panelId: 'space-files' })
    expect(parseHashRoute('#/session')).toEqual({ matched: true, panelId: null })
    expect(parseHashRoute('#/org')).toEqual({ matched: true, panelId: 'org-chart' })
    expect(parseHashRoute('#/cluster')).toEqual({ matched: true, panelId: 'swarm' })
    expect(parseHashRoute('#/memory')).toEqual({ matched: true, panelId: 'memory-explorer' })
    expect(parseHashRoute('#/automations')).toEqual({ matched: true, panelId: 'automations' })
    expect(parseHashRoute('#/customize')).toEqual({ matched: true, panelId: 'customize' })
    expect(parseHashRoute('#/settings/shortcuts')).toEqual({ matched: true, panelId: 'settings' })
    expect(parseHashRoute('')).toEqual({ matched: false })
    expect(parseHashRoute('#/')).toEqual({ matched: false })
    expect(parseHashRoute('#/unknown-route')).toEqual({ matched: false })
    expect(hashForPanel('swarm' as MainPanelId)).toBe('#/cluster')
    expect(hashForPanel(null)).toBe('#/session')
  })

  it('syncs hashchange and panel selection without loops and leaves unknown hashes intact', () => {
    const panels = new Set(['home', 'comms-inbox', 'swarm', 'settings'])
    let active: MainPanelId | null = 'home' as MainPanelId
    const listeners = new Set<() => void>()
    const selectPanel = vi.fn((id: MainPanelId | null) => {
      active = id
      for (const listener of listeners) listener()
    })

    window.history.replaceState(null, '', '#/inbox')
    const hashRouting = attachHashRouting({
      selectPanel,
      hasPanel: id => panels.has(id),
      subscribePanel: (listener) => {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      },
      getActivePanel: () => active,
    })

    expect(selectPanel).toHaveBeenCalledWith('comms-inbox')
    expect(window.location.hash).toBe('#/inbox')

    selectPanel('swarm' as MainPanelId)
    expect(window.location.hash).toBe('#/cluster')

    window.history.replaceState(null, '', '#/settings/shortcuts')
    window.dispatchEvent(new HashChangeEvent('hashchange'))
    expect(selectPanel).toHaveBeenCalledWith('settings')
    expect(window.location.hash).toBe('#/settings/shortcuts')

    window.history.replaceState(null, '', '#/custom-deep')
    selectPanel('home' as MainPanelId)
    expect(window.location.hash).toBe('#/custom-deep')

    hashRouting.dispose()
  })

  it('applies a pending hash route once the target main panel registers later', () => {
    const panels = new Set(['home'])
    let active: MainPanelId | null = 'home' as MainPanelId
    const selectPanel = vi.fn((id: MainPanelId | null) => { active = id })
    window.history.replaceState(null, '', '#/docs')
    const hashRouting = attachHashRouting({
      selectPanel,
      hasPanel: id => panels.has(id),
      subscribePanel: () => () => {},
      getActivePanel: () => active,
    })
    expect(selectPanel).not.toHaveBeenCalled()
    panels.add('docs')
    hashRouting.applyPending()
    expect(selectPanel).toHaveBeenCalledWith('docs')
    hashRouting.dispose()
  })

  it('navigates cleanly from #/session to #/settings and back on hashchange', () => {
    const panels = new Set(['home', 'settings'])
    let active: MainPanelId | null = 'home' as MainPanelId
    const listeners = new Set<() => void>()
    const selectPanel = vi.fn((id: MainPanelId | null) => {
      active = id
      for (const listener of listeners) listener()
    })
    window.history.replaceState(null, '', '#/session')
    const hashRouting = attachHashRouting({
      selectPanel,
      hasPanel: id => panels.has(id),
      subscribePanel: (listener) => {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      },
      getActivePanel: () => active,
    })
    expect(active).toBeNull()
    expect(window.location.hash).toBe('#/session')

    window.history.replaceState(null, '', '#/settings')
    window.dispatchEvent(new HashChangeEvent('hashchange'))
    expect(active).toBe('settings')
    expect(window.location.hash).toBe('#/settings')

    window.history.replaceState(null, '', '#/session')
    window.dispatchEvent(new HashChangeEvent('hashchange'))
    expect(active).toBeNull()
    expect(window.location.hash).toBe('#/session')

    window.history.replaceState(null, '', '#/computer')
    window.dispatchEvent(new HashChangeEvent('hashchange'))
    expect(active).toBe('settings')
    expect(hashForPanel('settings' as MainPanelId)).toBe('#/settings')
    hashRouting.dispose()
  })
})
