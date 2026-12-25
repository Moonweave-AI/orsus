// @vitest-environment jsdom
/** Bidirectional URL-hash deep-linking for registered main panels. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CUSTOMIZE_PANEL_ID } from '@moonweaveai/orsus-client-ui-slots'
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

  it('keeps an opened address whose page registers after a background Conversation rewrite', () => {
    const panels = new Set<string>()
    let active: MainPanelId | null = null
    const selectPanel = vi.fn((id: MainPanelId | null) => { active = id })
    window.history.replaceState(null, '', '#/automations')
    const hashRouting = attachHashRouting({
      selectPanel,
      hasPanel: id => panels.has(id),
      subscribePanel: () => () => {},
      getActivePanel: () => active,
    })

    // Session restoration names the Conversation before the page plugin has loaded.
    hashRouting.write('#/session/restored', 'replace')
    expect(window.location.hash).toBe('#/automations')

    panels.add('automations')
    hashRouting.applyPending()
    expect(selectPanel).toHaveBeenCalledWith('automations')
    expect(window.location.hash).toBe('#/automations')
    hashRouting.dispose()
  })

  it('returns to the open page when its plugin withdraws the page and offers it again', () => {
    const panels = new Set(['plugins'])
    let active: MainPanelId | null = null
    let notify = (): void => {}
    const selectPanel = vi.fn((id: MainPanelId | null) => { active = id })
    window.history.replaceState(null, '', '#/plugins/forgejo')
    const hashRouting = attachHashRouting({
      selectPanel,
      hasPanel: id => panels.has(id === CUSTOMIZE_PANEL_ID ? 'plugins' : id),
      subscribePanel: (listener) => { notify = listener; return () => {} },
      getActivePanel: () => active,
    })
    notify()
    expect(active).toBe(CUSTOMIZE_PANEL_ID)

    panels.clear()
    active = null
    notify()
    hashRouting.write('#/session/restored', 'replace')
    expect(window.location.hash).toBe('#/plugins/forgejo')

    panels.add('plugins')
    hashRouting.applyPending()
    expect(active).toBe(CUSTOMIZE_PANEL_ID)
    expect(window.location.hash).toBe('#/plugins/forgejo')
    hashRouting.dispose()
  })

  it('lets a navigation the person makes replace an address still waiting for its page', () => {
    window.history.replaceState(null, '', '#/automations')
    const hashRouting = attachHashRouting({
      selectPanel: vi.fn(),
      hasPanel: () => false,
      subscribePanel: () => () => {},
      getActivePanel: () => null,
    })
    hashRouting.write('#/session/chosen', 'push')
    expect(window.location.hash).toBe('#/session/chosen')
    hashRouting.dispose()
  })

  it('uses standalone Goals until the Projects workspace registers for a saved Goals link', () => {
    const panels = new Set(['goals'])
    let active: MainPanelId | null = null
    window.history.replaceState(null, '', '#/goals')
    const routing = attachHashRouting({
      selectPanel: (id) => { active = id },
      hasPanel: id => panels.has(id),
      subscribePanel: () => () => {},
      getActivePanel: () => active,
    })
    try {
      expect(active).toBe('goals')
      panels.add('work-projects')
      routing.applyPending()
      expect(active).toBe('work-projects')
      expect(window.location.hash).toBe('#/goals')
    } finally {
      routing.dispose()
    }
  })

  it.each([
    ['goals', '#/projects', '#/projects/goals'],
    ['work-calendar', '#/projects', '#/projects/calendar'],
    ['goals', '#/projects/goals', '#/projects/goals'],
  ])('opens the Projects workspace when navigation selects %s from %s', (shortcutPanel, start, hash) => {
    const panels = new Set(['work-projects', 'goals', 'work-calendar'])
    let active: MainPanelId | null = null
    const listeners = new Set<() => void>()
    const selectPanel = (id: MainPanelId | null): void => {
      active = id
      for (const listener of listeners) listener()
    }
    window.history.replaceState(null, '', start)
    const routing = attachHashRouting({
      selectPanel,
      hasPanel: id => panels.has(id),
      subscribePanel: (listener) => {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      },
      getActivePanel: () => active,
    })
    try {
      selectPanel(shortcutPanel as MainPanelId)
      expect(active).toBe('work-projects')
      expect(window.location.hash).toBe(hash)
    } finally {
      routing.dispose()
    }
  })

  it('writes the Goals link when navigation selects standalone Goals without the Projects workspace', () => {
    const panels = new Set(['home', 'goals'])
    let active: MainPanelId | null = null
    const listeners = new Set<() => void>()
    const selectPanel = (id: MainPanelId | null): void => {
      active = id
      for (const listener of listeners) listener()
    }
    window.history.replaceState(null, '', '#/home')
    const routing = attachHashRouting({
      selectPanel,
      hasPanel: id => panels.has(id),
      subscribePanel: (listener) => {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      },
      getActivePanel: () => active,
    })
    try {
      selectPanel('goals' as MainPanelId)
      expect(active).toBe('goals')
      expect(window.location.hash).toBe('#/goals')
    } finally {
      routing.dispose()
    }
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

    selectPanel('settings' as MainPanelId)
    window.history.replaceState(null, '', '#/computer/browser')
    window.dispatchEvent(new HashChangeEvent('hashchange'))
    expect(active).toBeNull()
    expect(window.location.hash).toBe('#/computer/browser')
    hashRouting.dispose()
  })

  it('adds a history entry for each panel after the one that opened the page', () => {
    let active: MainPanelId | null = null
    const listeners = new Set<() => void>()
    const selectPanel = (id: MainPanelId | null): void => {
      active = id
      for (const listener of listeners) listener()
    }
    const push = vi.spyOn(window.history, 'pushState')
    const routing = attachHashRouting({
      selectPanel,
      hasPanel: id => ['home', 'settings'].includes(id),
      subscribePanel: (listener) => {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      },
      getActivePanel: () => active,
    })
    try {
      selectPanel('home' as MainPanelId)
      expect(window.location.hash).toBe('#/home')
      expect(push).not.toHaveBeenCalled()
      selectPanel('settings' as MainPanelId)
      expect(window.location.hash).toBe('#/settings')
      expect(push).toHaveBeenCalledTimes(1)
    } finally {
      routing.dispose()
      push.mockRestore()
    }
  })

  it('writes a subroute, publishes it once and selects its panel', () => {
    let active: MainPanelId | null = 'home' as MainPanelId
    const selectPanel = vi.fn((id: MainPanelId | null) => { active = id })
    const onHashChange = vi.fn()
    const push = vi.spyOn(window.history, 'pushState')
    window.history.replaceState(null, '', '#/home')
    const routing = attachHashRouting({
      selectPanel,
      hasPanel: () => true,
      subscribePanel: () => () => {},
      getActivePanel: () => active,
      onHashChange,
    })
    try {
      onHashChange.mockClear()
      routing.write('#/session/open/s1', 'push')
      expect(window.location.hash).toBe('#/session/open/s1')
      expect(push).toHaveBeenCalledTimes(1)
      expect(selectPanel).toHaveBeenLastCalledWith(null)
      expect(onHashChange).toHaveBeenCalledExactlyOnceWith('#/session/open/s1')

      routing.write('#/session/open/s1', 'push')
      routing.write('#/session/open/s2', 'replace')
      expect(window.location.hash).toBe('#/session/open/s2')
      expect(push).toHaveBeenCalledTimes(1)
      expect(onHashChange).toHaveBeenCalledTimes(2)
    } finally {
      routing.dispose()
      push.mockRestore()
    }
  })
})

describe('hash-routing without a window', () => {
  it('attaches nothing and accepts every call', () => {
    vi.stubGlobal('window', undefined)
    const selectPanel = vi.fn()
    const handle = attachHashRouting({
      selectPanel, hasPanel: () => true, subscribePanel: () => () => {}, getActivePanel: () => null,
    })
    vi.unstubAllGlobals()
    handle.applyPending()
    handle.write('#/home', 'push')
    handle.dispose()
    expect(selectPanel).not.toHaveBeenCalled()
  })
})
