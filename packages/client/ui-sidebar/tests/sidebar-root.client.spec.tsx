// @vitest-environment jsdom
import { FILES_PANEL_ID, type GlobalStandardProps } from '@moonweaveai/orsus-client-ui-slots'
import type { ShortcutCatalogEntry, ShortcutCommandId } from '@moonweaveai/orsus-client-shortcuts/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { Tooltip } from '@moonweaveai/orsus-client-ui-primitives'
import { allowAllAccess, makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import type { ReactNode } from 'react'
import type {
  SidebarFooterActionOwnerProps, SidebarPanelMetadata, SidebarRootComponentProps, SidebarSectionOwnerProps,
  SidebarOnboardingOwnerProps,
  SidebarSettingsOwnerProps,
} from '../src/client/contract/slots.ts'
import { HeaderLeadingControls, type HeaderLeadingControlsProps } from '../src/client/HeaderLeadingControls.tsx'
import { SidebarRoot } from '../src/client/SidebarRoot.tsx'
import { en } from '../src/client/locales.ts'
import { en as commonEn } from '@moonweaveai/orsus-client-locale/src/locales/en.ts'

// Every fixture carries the resource hook the resources plugin merges into GlobalStandardProps.
const useResource = (() => ({ status: 'none' as const, value: undefined, failure: undefined, reload: () => {} })) as GlobalStandardProps['useResource']
const usePanelInfo: GlobalStandardProps['usePanelInfo'] = selector => selector({ activePanelId: null })

const t: SidebarRootComponentProps['t'] = makeTranslate({ ...commonEn, ...en })

afterEach(() => {
  cleanup()
  window.sessionStorage.clear()
  delete document.documentElement.dataset.platform
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

// The shell never reads the global hooks itself, but they ride the standard
// props share; stub them as never-called functions.
const neverHook = (() => { throw new Error('shell must not read global hooks') }) as never
type AttentionSnapshot = Parameters<Parameters<SidebarRootComponentProps['useSessionStatus']>[0]>[0]
const noAttention: AttentionSnapshot = new Map()
const useSessionStatus: SidebarRootComponentProps['useSessionStatus'] = selector => selector(noAttention)

function mountShell({ collapsed = false, width = 300, shortcuts = [], drawer, onNavigate, openSearch = () => {} }: {
  collapsed?: boolean
  width?: number
  shortcuts?: readonly ShortcutCatalogEntry[]
  drawer?: boolean
  onNavigate?: () => void
  openSearch?: () => void
} = {}) {
  const startSession = vi.fn()
  const toggleSidebar = vi.fn()
  let regionOwner: SidebarSectionOwnerProps | undefined
  let navigationOwner: SidebarSectionOwnerProps | undefined
  let settingsOwner: SidebarSettingsOwnerProps | undefined
  let footerActionOwner: SidebarFooterActionOwnerProps | undefined
  let onboardingOwner: SidebarOnboardingOwnerProps | undefined
  const brandMark = <span data-testid="custom-brand-mark">M</span>
  const brandName = <span data-testid="custom-brand-name">Custom Brand</span>
  let current = { collapsed, width, drawer }
  const root = () => (
    <SidebarRoot

      collapsed={current.collapsed} width={current.width}
      {...(current.drawer === undefined ? {} : { drawer: current.drawer })}
      {...(onNavigate === undefined ? {} : { onNavigate })}
      useSessions={neverHook} useSessionStatus={useSessionStatus} useSessionRetainInfo={neverHook}
      usePanelInfo={usePanelInfo} selectPanel={() => {}} usePanels={selector => selector([])}
      useNavIds={selector => selector([])}
      useSearchEntry={select => select({ label: () => 'Find sessions', tooltip: () => 'Search' })}
      useSearchRequested={select => select(false)} openSearch={openSearch} useShortcuts={selector => selector(shortcuts)}
      useResource={useResource} useWorkspaces={neverHook}
      {...allowAllAccess}
      startSession={startSession} toggleSidebar={toggleSidebar} t={t}
      renderSlot={((
        key: string,
        owner: SidebarFooterActionOwnerProps | SidebarSectionOwnerProps | SidebarSettingsOwnerProps | SidebarOnboardingOwnerProps,
        options?: { fallback?: ReactNode },
      ) => {
        if (key === 'sidebar.command' || key === 'sidebar.space.switcher') return options?.fallback ?? null
        if (key === 'sidebar.onboarding') {
          onboardingOwner = owner as SidebarOnboardingOwnerProps
          return <button type="button" data-testid="onboarding-entry" />
        }
        if (key === 'sidebar.actions') return null
        if (key === 'sidebar.brand.mark') return brandMark
        if (key === 'sidebar.brand.name') return brandName
        if (key === 'sidebar.toggle.badge') return null
        if (key === 'sidebar.navigation') {
          navigationOwner = owner as SidebarSectionOwnerProps
          return null
        }
        if (key === 'sidebar.account.action') return <span data-testid="account-action" data-wide={owner.wide} />
        if (key === 'sidebar.settings') {
          settingsOwner = owner
          return <div data-testid="settings-seat" data-wide={owner.wide} />
        }
        if (key === 'sidebar.footer.action') {
          footerActionOwner = owner
          return <div data-testid="footer-action-seat" data-wide={owner.wide} />
        }
        regionOwner = owner as SidebarSectionOwnerProps
        return <div data-testid="region" data-wide={owner.wide} />
      }) as SidebarRootComponentProps['renderSlot']}
    />
  )
  const view = render(root())
  return {
    startSession,
    toggleSidebar,
    regionOwner: () => {
      if (regionOwner === undefined) throw new Error('region owner not rendered')
      return regionOwner
    },
    navigationOwner: () => {
      if (navigationOwner === undefined) throw new Error('navigation owner not rendered')
      return navigationOwner
    },
    settingsOwner: () => {
      if (settingsOwner === undefined) throw new Error('settings owner not rendered')
      return settingsOwner
    },
    onboardingOwner: () => {
      if (onboardingOwner === undefined) throw new Error('onboarding owner not rendered')
      return onboardingOwner
    },
    footerActionOwner: () => {
      if (footerActionOwner === undefined) throw new Error('footer action owner not rendered')
      return footerActionOwner
    },
    rerender(next: Partial<typeof current>) {
      current = { ...current, ...next }
      view.rerender(root())
    },
  }
}

describe('SidebarRoot shell', () => {
  it('marks the sidebar column as the drawer only while it renders as the drawer', () => {
    const shell = mountShell({ drawer: true })
    const column = () => document.querySelector('[data-nav]')!
    expect(column().hasAttribute('data-drawer')).toBe(true)
    shell.rerender({ drawer: false })
    expect(column().hasAttribute('data-drawer')).toBe(false)
  })

  it('renders no tablet bar or phone tabs for the drawer', () => {
    mountShell({ drawer: true })
    expect(screen.queryByRole('button', { name: 'Open navigation' })).toBeNull()
    expect(screen.queryByRole('tablist')).toBeNull()
  })

  it('lets a navigation section dismiss the drawer without changing panels', () => {
    const dismiss = vi.fn()
    const shell = mountShell({ onNavigate: dismiss })
    shell.navigationOwner().dismissDrawer?.()
    expect(dismiss).toHaveBeenCalledOnce()
  })

  it('advertises the effective new-session binding', () => {
    const shortcut: ShortcutCatalogEntry = { id: 'session.new' as ShortcutCommandId, label: 'New', aliases: [],
      binding: null, modified: true, conflicts: [], issue: null, keys: ['Ctrl', 'N'], aria: 'Control+N' }
    mountShell({ shortcuts: [shortcut] })
    for (const button of screen.getAllByRole('button', { name: 'New session' })) {
      expect(button.getAttribute('aria-keyshortcuts')).toBe('Control+N')
    }
    const quickAction = screen.getAllByRole('button', { name: 'New session' }).at(-1)!
    fireEvent.focus(quickAction)
    expect(Array.from(screen.getByRole('tooltip').querySelectorAll('kbd'), key => key.textContent)).toEqual(['Ctrl', 'N'])
    cleanup()
    document.documentElement.dataset.platform = 'darwin'
    render(<HeaderLeadingControls toggleSidebar={vi.fn()} startSession={vi.fn()} selectPanel={vi.fn()} t={t}
      renderSlot={() => null}
      usePanelInfo={neverHook} useSessions={neverHook} useSessionStatus={neverHook}
      useSessionRetainInfo={neverHook} useResource={useResource} useWorkspaces={neverHook}
      {...allowAllAccess}
      usePanels={select => select([])}
      useNavIds={select => select([])}
      useSearchEntry={select => select(undefined)}
      useSearchRequested={select => select(false)} openSearch={() => {}} useShortcuts={select => select([shortcut])} />)
    const button = screen.getByRole('button', { name: 'New session' })
    expect(button.getAttribute('aria-keyshortcuts')).toBe('Control+N')
    fireEvent.focus(button)
    expect(Array.from(screen.getByRole('tooltip').querySelectorAll('kbd'), key => key.textContent)).toEqual(['Ctrl', 'N'])
  })
  it('routes New Session (quick action and wordmark) and the column toggle', () => {
    const b = mountShell()
    expect(screen.getByTestId('custom-brand-mark')).toBeTruthy()
    expect(screen.getByTestId('custom-brand-name')).toBeTruthy()
    // Expanded, both the wordmark and the quick action start a session.
    const starters = screen.getAllByRole('button', { name: 'New session' })
    expect(starters).toHaveLength(2)
    for (const button of starters) fireEvent.click(button)
    expect(b.startSession).toHaveBeenCalledTimes(2)
    fireEvent.click(screen.getByRole('button', { name: 'Collapse sidebar' }))
    expect(b.toggleSidebar).toHaveBeenCalledOnce()
  })

  it('keeps folder names and paths out of the new session action', () => {
    mountShell()
    const action = document.querySelector('[data-sidebar-actions]')!.firstElementChild!
    expect(action.textContent).toBe('New session')
    expect(action.querySelector('[title]')).toBeNull()
    expect(action.getAttribute('aria-label')).toBe('New session')
    cleanup()
    mountShell({ collapsed: true, width: 56 })
    expect(document.querySelector('[data-sidebar-actions]')!.firstElementChild!.textContent).toBe('')
  })

  it('seats the getting-started entry in the account row and its checklist above the footer', () => {
    const { onboardingOwner } = mountShell()
    const account = document.querySelector('[data-sidebar-section="account"]')!
    expect(account.contains(screen.getByTestId('onboarding-entry'))).toBe(true)
    const host = onboardingOwner().checklistHost
    expect(host?.getAttribute('data-sidebar-section')).toBe('onboarding')
    expect(host!.compareDocumentPosition(account) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('renders generic brand fallbacks when no package fills the slots', () => {
    vi.stubEnv('ORSUS_CLIENT_COMMIT_HASH', '0123456')
    vi.stubEnv('ORSUS_CLIENT_GIT_DIRTY', 'true')
    vi.stubEnv('ORSUS_CLIENT_VERSION', '1.2.3-rc.4')
    const { container } = render(<SidebarRoot
      collapsed={false} width={300}
      useSessions={neverHook} useSessionStatus={useSessionStatus} useSessionRetainInfo={neverHook}
      usePanelInfo={usePanelInfo} selectPanel={() => {}} usePanels={selector => selector([])}
      useNavIds={selector => selector([])}
      useSearchEntry={select => select(undefined)}
      useSearchRequested={select => select(false)} openSearch={() => {}} useShortcuts={selector => selector([])}
      useResource={useResource} useWorkspaces={neverHook}
      {...allowAllAccess}
      startSession={vi.fn()} toggleSidebar={vi.fn()} t={t}
      renderSlot={((_key: string, _owner: unknown, options?: { fallback?: ReactNode }) =>
        options?.fallback ?? null) as SidebarRootComponentProps['renderSlot']}
    />)

    expect(screen.getByText('Orsus')).toBeTruthy()
    expect(screen.getByText('1.2.3-rc.4-0123456-dirty')).toBeTruthy()
    expect(container.querySelector('svg')).not.toBeNull()
  })

  it.each([
    [{ ORSUS_CLIENT_VERSION: '1.2.3' }, '1.2.3'],
    [{ ORSUS_CLIENT_COMMIT_HASH: 'abcdef0', ORSUS_CLIENT_VERSION: '1.2.3' }, '1.2.3-abcdef0'],
  ])('omits unavailable build-version suffixes from %j', (environment, expected) => {
    for (const [name, value] of Object.entries(environment)) vi.stubEnv(name, value)
    render(<SidebarRoot
      collapsed={false} width={300}
      useSessions={neverHook} useSessionStatus={useSessionStatus} useSessionRetainInfo={neverHook}
      usePanelInfo={usePanelInfo} selectPanel={() => {}} usePanels={selector => selector([])}
      useNavIds={selector => selector([])}
      useSearchEntry={select => select(undefined)}
      useSearchRequested={select => select(false)} openSearch={() => {}} useShortcuts={selector => selector([])}
      useResource={useResource} useWorkspaces={neverHook}
      {...allowAllAccess}
      startSession={vi.fn()} toggleSidebar={vi.fn()} t={t}
      renderSlot={((_key: string, _owner: unknown, options?: { fallback?: ReactNode }) =>
        options?.fallback ?? null) as SidebarRootComponentProps['renderSlot']}
    />)

    expect(screen.getByText('Orsus')).toBeTruthy()
    expect(screen.getByText(expected)).toBeTruthy()
  })

  it('retains the local-build fallback without complete build metadata', () => {
    render(<SidebarRoot
      collapsed={false} width={300}
      useSessions={neverHook} useSessionStatus={useSessionStatus} useSessionRetainInfo={neverHook}
      usePanelInfo={usePanelInfo} selectPanel={() => {}} usePanels={selector => selector([])}
      useNavIds={selector => selector([])}
      useSearchEntry={select => select(undefined)}
      useSearchRequested={select => select(false)} openSearch={() => {}} useShortcuts={selector => selector([])}
      useResource={useResource} useWorkspaces={neverHook}
      {...allowAllAccess}
      startSession={vi.fn()} toggleSidebar={vi.fn()} t={t}
      renderSlot={((_key: string, _owner: unknown, options?: { fallback?: ReactNode }) =>
        options?.fallback ?? null) as SidebarRootComponentProps['renderSlot']}
    />)

    expect(screen.getByText('Orsus')).toBeTruthy()
  })

  it('hands the region its wide flag and clamps expandSidebar to the collapsed state', () => {
    const b = mountShell()
    expect(b.regionOwner().wide).toBe(true)
    // The settings seat rides the same wide flag (ui-settings renders the row).
    expect(b.settingsOwner().wide).toBe(true)
    expect(b.footerActionOwner().wide).toBe(true)
    // Expanded: the request is a no-op (no accidental collapse).
    b.regionOwner().expandSidebar()
    b.navigationOwner().expandSidebar()
    expect(document.querySelector('[data-sidebar-section="recent"]')).toBeNull()
    expect(b.toggleSidebar).not.toHaveBeenCalled()
  })

  it('keeps the region mounted through collapse and expands on its request', () => {
    vi.useFakeTimers()
    const b = mountShell()
    b.rerender({ collapsed: true })
    // Wide content survives the crossfade window, then settles into the rail.
    expect(b.regionOwner().wide).toBe(true)
    vi.advanceTimersByTime(200)
    b.rerender({})
    expect(b.regionOwner().wide).toBe(false)
    expect(b.footerActionOwner().wide).toBe(false)
    expect(screen.getByTestId('region')).toBeTruthy()
    b.regionOwner().expandSidebar()
    expect(b.toggleSidebar).toHaveBeenCalledOnce()
    b.navigationOwner().expandSidebar()
    expect(b.toggleSidebar).toHaveBeenCalledTimes(2)
  })

  it('renders statically collapsed on a cold start (no crossfade classes)', () => {
    const b = mountShell({ collapsed: true })
    expect(b.regionOwner().wide).toBe(false)
    expect(screen.getByRole('button', { name: 'Expand sidebar' })).toBeTruthy()
  })

  it('shows only the badge bubble while the rail badge is hovered inside the toggle', () => {
    vi.useFakeTimers()
    render(<SidebarRoot
      collapsed width={56}
      useSessions={neverHook} useSessionStatus={useSessionStatus} useSessionRetainInfo={neverHook}
      usePanelInfo={usePanelInfo} selectPanel={() => {}} usePanels={selector => selector([])}
      useNavIds={selector => selector([])}
      useSearchEntry={select => select(undefined)}
      useSearchRequested={select => select(false)} openSearch={() => {}} useShortcuts={selector => selector([])}
      useResource={useResource} useWorkspaces={neverHook}
      {...allowAllAccess}
      startSession={vi.fn()} toggleSidebar={vi.fn()} t={t}
      renderSlot={((key: string) => key === 'sidebar.toggle.badge'
        ? <Tooltip label="Update — V1.2.3"><span data-testid="badge" /></Tooltip>
        : null) as SidebarRootComponentProps['renderSlot']}
    />)
    const toggle = screen.getByRole('button', { name: 'Expand sidebar' })
    fireEvent.mouseEnter(toggle)
    act(() => { vi.advanceTimersByTime(500) })
    expect(screen.getByRole('tooltip').textContent).toBe('Expand sidebar')
    // The badge's own bubble replaces the toggle's rather than stacking on it,
    // even after the toggle's longer hover delay has elapsed.
    fireEvent.mouseEnter(screen.getByTestId('badge'))
    act(() => { vi.advanceTimersByTime(500) })
    expect(screen.getAllByRole('tooltip').map(bubble => bubble.textContent)).toEqual(['Update — V1.2.3'])
    fireEvent.mouseLeave(screen.getByTestId('badge'), { relatedTarget: toggle })
    expect(screen.getByRole('tooltip').textContent).toBe('Expand sidebar')
    fireEvent.mouseLeave(toggle)
    expect(screen.queryByRole('tooltip')).toBeNull()
  })
})

it('keeps the macOS sidebar toggle in its top strip', () => {
  document.documentElement.dataset.platform = 'darwin'
  const shell = mountShell()
  fireEvent.click(screen.getByRole('button', { name: en['toggle.collapse'] }))
  expect(shell.toggleSidebar).toHaveBeenCalledOnce()
  // The brand stays part of the logo row's window-drag surface: no button
  // role (the global no-drag rule would subtract it); only the dedicated
  // New Session button starts a session.
  expect(screen.getAllByRole('button', { name: 'New session' })).toHaveLength(1)
  expect(screen.getByTestId('custom-brand-mark')).toBeTruthy()
})

const searchEntry = { label: () => 'Search or jump to', tooltip: () => 'Search or jump to' }

it('wires the macOS shell.leading controls to the shared sidebar actions', () => {
  document.documentElement.dataset.platform = 'darwin'
  const toggleSidebar = vi.fn()
  const startSession = vi.fn()
  // This occupant only consumes its two actions and locale, not Session hooks.
  const renderSlot = ((key: string) => <span data-testid={key} />) as HeaderLeadingControlsProps['renderSlot']
  const openSearch = vi.fn()
  const props = { toggleSidebar, startSession, openSearch, renderSlot, t, useSearchEntry: select => select(searchEntry), useShortcuts: select => select([{ id: 'session.search' as ShortcutCommandId, label: 'Search', aliases: [], binding: null, modified: false, conflicts: [], issue: null, keys: ['⌘', 'K'], aria: 'Meta+K' }, { id: 'sidebar.left.toggle' as ShortcutCommandId, label: 'Toggle sidebar', aliases: [], binding: null, modified: false, conflicts: [], issue: null, keys: ['⌘', 'B'], aria: 'Meta+B' }]) } as HeaderLeadingControlsProps
  render(<HeaderLeadingControls {...props} />)
  fireEvent.click(screen.getByRole('button', { name: en['toggle.open'] }))
  fireEvent.click(screen.getByRole('button', { name: en['session.new.label'] }))
  expect(screen.getByRole('button', { name: en['toggle.open'] }).contains(screen.getByTestId('shell.leading.badge'))).toBe(true)
  expect(toggleSidebar).toHaveBeenCalledOnce()
  expect(startSession).toHaveBeenCalledOnce()
  const search = screen.getByRole('button', { name: 'Search or jump to' })
  expect(search.getAttribute('aria-keyshortcuts')).toBe('Meta+K')
  fireEvent.focus(search)
  expect(screen.getByRole('tooltip').textContent).toContain('Search or jump to')
  expect(Array.from(screen.getByRole('tooltip').querySelectorAll('kbd'), key => key.textContent)).toEqual(['⌘', 'K'])
  fireEvent.click(search)
  expect(openSearch).toHaveBeenCalledOnce()
})

it('offers only the sidebar-open control in the shell.leading seat off macOS', () => {
  const toggleSidebar = vi.fn()
  const startSession = vi.fn()
  const renderSlot = (() => null) as HeaderLeadingControlsProps['renderSlot']
  const props = { toggleSidebar, startSession, renderSlot, t, useSearchEntry: select => select(undefined),
    useShortcuts: select => select([]) } as HeaderLeadingControlsProps
  render(<HeaderLeadingControls {...props} />)
  fireEvent.click(screen.getByRole('button', { name: en['toggle.open'] }))
  expect(screen.getAllByRole('button')).toHaveLength(1)
  expect(screen.queryByRole('button', { name: en['session.new.label'] })).toBeNull()
  expect(toggleSidebar).toHaveBeenCalledOnce()
  expect(startSession).not.toHaveBeenCalled()
})

describe('Windows caption search', () => {
  afterEach(() => { document.documentElement.removeAttribute('data-windows-titlebar') })

  it('offers the search button only while the caption row holds a collapsed sidebar', () => {
    document.documentElement.setAttribute('data-windows-titlebar', '')
    const openSearch = vi.fn()
    const shell = mountShell({ collapsed: true, openSearch })
    fireEvent.click(screen.getByRole('button', { name: 'Find sessions' }))
    expect(openSearch).toHaveBeenCalledOnce()
    shell.rerender({ collapsed: false })
    expect(screen.queryByRole('button', { name: 'Find sessions' })).toBeNull()
  })
})

describe('Windows caption tooltips', () => {
  afterEach(() => { document.documentElement.removeAttribute('data-windows-titlebar') })

  const hover = (button: HTMLElement): void => {
    fireEvent.mouseEnter(button)
    act(() => { vi.advanceTimersByTime(500) })
  }

  it.each([false, true])(
    'drops the sidebar toggle bubble below the caption (collapsed=%s)',
    (collapsed) => {
      vi.useFakeTimers()
      document.documentElement.setAttribute('data-windows-titlebar', '')
      mountShell({ collapsed, width: collapsed ? 0 : 300 })
      hover(screen.getByRole('button', { name: collapsed ? 'Expand sidebar' : 'Collapse sidebar' }))
      expect(screen.getByRole('tooltip').getAttribute('data-side')).toBe('bottom')
    },
  )

  it('drops the collapsed New Session bubble below the caption as well', () => {
    vi.useFakeTimers()
    document.documentElement.setAttribute('data-windows-titlebar', '')
    mountShell({ collapsed: true, width: 0 })
    hover(screen.getByRole('button', { name: 'New session' }))
    expect(screen.getByRole('tooltip').getAttribute('data-side')).toBe('bottom')
  })

  it('keeps the ordinary Web bubble beside its anchor', () => {
    vi.useFakeTimers()
    mountShell({ collapsed: true, width: 0 })
    hover(screen.getByRole('button', { name: 'Expand sidebar' }))
    expect(screen.getByRole('tooltip').getAttribute('data-side')).toBe('right')
  })
})

it('uses the same effective sidebar binding for hover/focus hints and ARIA', () => {
  const shortcut = { id: 'sidebar.left.toggle' as ShortcutCommandId, label: 'Toggle sidebar', aliases: [], binding: null, modified: false, conflicts: [], issue: null, keys: ['⌘', 'B'], aria: 'Meta+B' }
  mountShell({ shortcuts: [shortcut] })
  const toggle = screen.getByRole('button', { name: en['toggle.collapse'] })
  expect(toggle.getAttribute('aria-keyshortcuts')).toBe('Meta+B')
  fireEvent.focus(toggle)
  expect(Array.from(screen.getByRole('tooltip').querySelectorAll('kbd'), key => key.textContent)).toEqual(['⌘', 'B'])
})

describe('Design Lab v7 sidebar structure', () => {
  it('places New session before sidebar.command, splits nav 4+More, keeps pins in the list, closes More on a pick and on Escape, and switches Sessions/Pages/Files', () => {
    const selectPanel = vi.fn()
    const panelId = (id: string): SidebarPanelMetadata['id'] => id as SidebarPanelMetadata['id']
    const panels: readonly SidebarPanelMetadata[] = [
      { id: panelId('home'), order: 5, label: 'Home' },
      { id: panelId('comms-inbox'), order: 10, label: 'Inbox' },
      { id: panelId('comms-messages'), order: 15, label: 'Messages' },
      { id: panelId('work-projects'), order: 20, label: 'Projects' },
      { id: panelId('org-chart'), order: 30, label: 'Org' },
      { id: panelId('customize'), order: 44, label: 'Customize' },
    ]
    const renderedSlots: string[] = []
    render(<SidebarRoot
      collapsed={false} width={284}
      useSessions={neverHook} useSessionStatus={useSessionStatus} useSessionRetainInfo={neverHook}
      usePanelInfo={usePanelInfo} selectPanel={selectPanel}
      usePanels={selector => selector(panels)}
      useNavIds={selector => selector(['favorites', 'docs-spaces', 'spaces', 'space-files'])}
      useSearchEntry={select => select(undefined)} useSearchRequested={select => select(false)} openSearch={() => {}}
      useShortcuts={selector => selector([])}
      useResource={useResource} useWorkspaces={neverHook}
      {...allowAllAccess}
      startSession={vi.fn()} toggleSidebar={vi.fn()} t={t}
      renderSlot={((key: string, _owner: unknown, options?: { only?: string }) => {
        renderedSlots.push(options?.only === undefined ? key : `${key}:${options.only}`)
        if (key === 'sidebar.command') return <button type="button">Cmd</button>
        if (key === 'sidebar.workspaces') return <div data-testid="workspaces-pane" />
        if (key === 'sidebar.navigation') return <div data-testid={`nav-${options?.only ?? 'all'}`} />
        return null
      }) as SidebarRootComponentProps['renderSlot']}
    />)

    const actionsRow = document.querySelector('[data-sidebar-actions]')!
    expect(actionsRow.firstElementChild?.getAttribute('aria-label')).toBe('New session')
    expect(actionsRow.lastElementChild?.textContent).toBe('Cmd')

    const nav = screen.getByRole('navigation', { name: 'Shortcuts' })
    expect(within(nav).getAllByRole('button').map(btn => btn.getAttribute('aria-label')))
      .toEqual(['Home', 'Inbox', 'Messages', 'Projects', 'More'])

    const switcher = screen.getByRole('group', { name: 'Sidebar content' })
    expect(screen.getByTestId('workspaces-pane')).toBeTruthy()
    fireEvent.click(within(switcher).getByRole('button', { name: 'Pages' }))
    expect(screen.getByTestId('nav-docs-spaces')).toBeTruthy()
    expect(screen.queryByTestId('nav-spaces')).toBeNull()
    fireEvent.click(within(switcher).getByRole('button', { name: 'Files' }))
    expect(screen.getByTestId('nav-space-files')).toBeTruthy()

    const more = within(nav).getByRole('button', { name: 'More' })
    // Pins stand in the list itself; More holds only the pages without a row.
    fireEvent.click(within(switcher).getByRole('button', { name: 'Sessions' }))
    expect(screen.getByTestId('nav-favorites')).toBeTruthy()
    fireEvent.click(more)
    expect(document.querySelector('[data-sidebar-view="more"]')).not.toBeNull()
    expect(screen.queryByTestId('nav-favorites')).toBeNull()
    expect(document.querySelector('[data-sidebar-actions], [data-sidebar-nav], [data-sidebar-sections]')).toBeNull()
    const org = screen.getByRole('button', { name: 'Org' })
    // An open menu or dialog takes Escape before the sidebar goes back.
    const popup = document.createElement('div')
    popup.setAttribute('role', 'dialog')
    document.body.append(popup)
    fireEvent.keyDown(org, { key: 'Escape' })
    expect(document.querySelector('[data-sidebar-view="more"]')).not.toBeNull()
    popup.remove()
    fireEvent.keyDown(org, { key: 'Escape' })
    expect(document.querySelector('[data-sidebar-view="more"]')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'More' }))
    fireEvent.click(screen.getByRole('button', { name: 'Org' }))
    expect(selectPanel).toHaveBeenCalledWith('org-chart')
    expect(document.querySelector('[data-sidebar-view="more"]')).toBeNull()
    expect(renderedSlots).toContain('sidebar.navigation:favorites')
  })

  it('shows the level of the open address, lets Back step up until the address changes, and expands from the rail', () => {
    const selectPanel = vi.fn((id: SidebarPanelMetadata['id']) => { activePanelId = id })
    const onNavigate = vi.fn()
    const toggleSidebar = vi.fn()
    const panelId = (id: string): SidebarPanelMetadata['id'] => id as SidebarPanelMetadata['id']
    const panels: readonly SidebarPanelMetadata[] = [
      { id: panelId('home'), order: 5, label: 'Home' },
      { id: panelId('comms-messages'), order: 15, label: 'Messages', hasView: true },
    ]
    let activePanelId: SidebarPanelMetadata['id'] | null = panelId('home')
    let reveal: ((id: SidebarPanelMetadata['id']) => void) | undefined
    const attachViewOpener: NonNullable<SidebarRootComponentProps['attachViewOpener']> = (show) => {
      reveal = show
      return () => { reveal = undefined }
    }
    const renderTree = (collapsed: boolean) => (
      <SidebarRoot
        attachViewOpener={attachViewOpener} collapsed={collapsed} width={284} onNavigate={onNavigate}
        useSessions={neverHook} useSessionStatus={useSessionStatus} useSessionRetainInfo={neverHook}
        usePanelInfo={selector => selector({ activePanelId })} selectPanel={selectPanel}
        usePanels={selector => selector(panels)}
        useNavIds={selector => selector([])}
        useSearchEntry={select => select(undefined)} useSearchRequested={select => select(false)} openSearch={() => {}}
        useShortcuts={selector => selector([])}
        useResource={useResource} useWorkspaces={neverHook}
        {...allowAllAccess}
        startSession={vi.fn()} toggleSidebar={toggleSidebar} t={t}
        renderSlot={((key: string, owner: { activePanelId?: string | null; dismissDrawer?: () => void }, options?: { only?: string }) => {
          if (key === 'sidebar.panel.view') {
            return (
              <div data-testid={`panel-view-${options?.only ?? 'all'}`} data-active={owner.activePanelId ?? 'null'} />
            )
          }
          return null
        }) as SidebarRootComponentProps['renderSlot']}
      />
    )
    const view = render(renderTree(false))
    const messagesBtn = screen.getByRole('button', { name: 'Messages' })
    fireEvent.scroll(view.container.querySelector('[data-sidebar-body]')!, { target: { scrollTop: 120 } })
    fireEvent.click(messagesBtn)
    expect(selectPanel).toHaveBeenCalledWith('comms-messages')
    view.rerender(renderTree(false))
    expect(screen.getByTestId('panel-view-comms-messages').getAttribute('data-active')).toBe('comms-messages')

    expect(document.querySelector('[data-sidebar-actions], [data-sidebar-nav], [data-sidebar-sections]')).toBeNull()
    // Escape returns to level 1.
    fireEvent.keyDown(screen.getByRole('button', { name: en['nav.back'] }), { key: 'Escape' })
    expect(screen.queryByTestId('panel-view-comms-messages')).toBeNull()
    // The list stands where the person left it.
    expect(view.container.querySelector('[data-sidebar-body]')!.scrollTop).toBe(120)

    // Deep link onto comms-messages auto-opens level-2 view; Back suppresses reopen until leaving.
    activePanelId = panelId('home')
    view.rerender(renderTree(false))
    activePanelId = panelId('comms-messages')
    view.rerender(renderTree(false))
    expect(screen.getByTestId('panel-view-comms-messages').getAttribute('data-active')).toBe('comms-messages')
    fireEvent.click(screen.getByRole('button', { name: en['nav.back'] }))
    expect(screen.queryByTestId('panel-view-comms-messages')).toBeNull()
    view.rerender(renderTree(false))
    expect(screen.queryByTestId('panel-view-comms-messages')).toBeNull()

    selectPanel.mockClear()
    act(() => { reveal!(panelId('comms-messages')) })
    expect(screen.getByTestId('panel-view-comms-messages')).toBeTruthy()
    expect(selectPanel).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: en['nav.back'] }))

    // Leaving and re-entering resets the level-2 view and re-enables auto-open.
    activePanelId = panelId('home')
    view.rerender(renderTree(false))
    expect(screen.queryByTestId('panel-view-comms-messages')).toBeNull()
    activePanelId = panelId('comms-messages')
    view.rerender(renderTree(false))
    expect(screen.getByTestId('panel-view-comms-messages')).toBeTruthy()

    // Leaving from another panel via hash navigation closes an in-place panel view too.
    activePanelId = panelId('home')
    view.rerender(renderTree(false))
    fireEvent.click(screen.getByRole('button', { name: 'Messages' }))
    view.rerender(renderTree(false))
    expect(screen.getByTestId('panel-view-comms-messages')).toBeTruthy()
    activePanelId = panelId('work-projects')
    view.rerender(renderTree(false))
    expect(screen.queryByTestId('panel-view-comms-messages')).toBeNull()

    // Mouse-clicking Back (detail: 1) closes the panel view without forcing keyboard focus back onto Messages.
    const messagesRow = screen.getByRole('button', { name: 'Messages' })
    fireEvent.click(messagesRow)
    view.rerender(renderTree(false))
    expect(screen.getByTestId('panel-view-comms-messages')).toBeTruthy()
    messagesRow.blur()
    fireEvent.click(screen.getByRole('button', { name: en['nav.back'] }), { detail: 1 })
    expect(screen.queryByTestId('panel-view-comms-messages')).toBeNull()
    expect(document.activeElement).not.toBe(messagesRow)

    // Collapsed rail expands when entering a hasView panel.
    vi.useFakeTimers()
    activePanelId = panelId('home')
    view.rerender(renderTree(true))
    act(() => { vi.advanceTimersByTime(200) })
    fireEvent.click(screen.getByRole('button', { name: 'Messages' }))
    expect(toggleSidebar).toHaveBeenCalledOnce()

    // Collapsed rail also expands when entering the More secondary-panels view.
    const morePanels: readonly SidebarPanelMetadata[] = [
      ...panels,
      { id: panelId('org-chart'), order: 30, label: 'Org' },
    ]
    const moreToggle = vi.fn()
    cleanup()
    render(
      <SidebarRoot
        collapsed width={284} onNavigate={onNavigate}
        useSessions={neverHook} useSessionStatus={useSessionStatus} useSessionRetainInfo={neverHook}
        usePanelInfo={selector => selector({ activePanelId: panelId('home') })} selectPanel={selectPanel}
        usePanels={selector => selector(morePanels)}
        useNavIds={selector => selector([])}
        useSearchEntry={select => select(undefined)} useSearchRequested={select => select(false)} openSearch={() => {}}
        useShortcuts={selector => selector([])}
        useResource={useResource} useWorkspaces={neverHook}
        {...allowAllAccess}
        startSession={vi.fn()} toggleSidebar={moreToggle} t={t}
        renderSlot={(() => null) as SidebarRootComponentProps['renderSlot']}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: en['nav.more'] }))
    expect(moreToggle).toHaveBeenCalledOnce()
  })
})

describe('collapsed rail sections', () => {
  it('offers one button per section that expands the sidebar on it', () => {
    const toggleSidebar = vi.fn()
    const openSearch = vi.fn()
    const root = (collapsed: boolean) => (
      <SidebarRoot
        collapsed={collapsed} width={collapsed ? 56 : 284}
        useSessions={neverHook} useSessionStatus={useSessionStatus} useSessionRetainInfo={neverHook}
        usePanelInfo={usePanelInfo} selectPanel={() => {}} usePanels={selector => selector([])}
        useNavIds={selector => selector(['docs-spaces', 'space-files'])}
        useSearchEntry={select => select(searchEntry)} useSearchRequested={select => select(false)} openSearch={openSearch}
        useShortcuts={selector => selector([])} useResource={useResource} useWorkspaces={neverHook}
        {...allowAllAccess}
        startSession={vi.fn()} toggleSidebar={toggleSidebar} t={t}
        renderSlot={((key: string, _owner: unknown, options?: { only?: string; fallback?: ReactNode }) => (
          key === 'sidebar.navigation' ? <div data-testid={`nav-${options?.only ?? 'all'}`} /> : options?.fallback ?? null
        )) as SidebarRootComponentProps['renderSlot']}
      />
    )
    vi.useFakeTimers()
    const view = render(root(true))
    // The rail hides the Session list, so its own button is there on Sessions too.
    expect(screen.getAllByRole('button', { name: 'Search or jump to' })).toHaveLength(1)
    const rail = view.container.querySelector<HTMLElement>('[data-sidebar-sections]')!
    expect(within(rail).getAllByRole('button').map(button => button.getAttribute('aria-label'))).toEqual(['Sessions', 'Pages', 'Files'])
    expect(within(rail).getByRole('button', { current: true }).getAttribute('aria-label')).toBe('Sessions')
    fireEvent.click(within(rail).getByRole('button', { name: 'Files' }))
    expect(toggleSidebar).toHaveBeenCalledOnce()
    view.rerender(root(false))
    expect(screen.getByTestId('nav-space-files')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Search or jump to' })).toBeNull()
    view.rerender(root(true))
    act(() => { vi.advanceTimersByTime(1000) })
    fireEvent.click(screen.getByRole('button', { name: 'Search or jump to' }))
    expect(openSearch).toHaveBeenCalledOnce()
  })

  it('follows the open panel to its section and leaves out a page tree nobody provides', () => {
    let activePanelId: SidebarPanelMetadata['id'] | null = null
    let searchRequested = false
    const root = () => (
      <SidebarRoot
        collapsed={false} width={284}
        useSessions={neverHook} useSessionStatus={useSessionStatus} useSessionRetainInfo={neverHook}
        usePanelInfo={selector => selector({ activePanelId })} selectPanel={() => {}} usePanels={selector => selector([])}
        useNavIds={selector => selector(['space-files'])}
        useSearchEntry={select => select(undefined)} useSearchRequested={select => select(searchRequested)} openSearch={() => {}}
        useShortcuts={selector => selector([])} useResource={useResource} useWorkspaces={neverHook}
        {...allowAllAccess}
        startSession={vi.fn()} toggleSidebar={vi.fn()} t={t}
        renderSlot={((key: string, _owner: unknown, options?: { only?: string }) => (
          key === 'sidebar.navigation' ? <div data-testid={`nav-${options?.only ?? 'all'}`} /> : null
        )) as SidebarRootComponentProps['renderSlot']}
      />
    )
    const view = render(root())
    const switcher = screen.getByRole('group', { name: 'Sidebar content' })
    expect(within(switcher).getAllByRole('button').map(button => button.textContent)).toEqual(['Sessions', 'Files'])
    expect(screen.queryByTestId('nav-space-files')).toBeNull()
    activePanelId = FILES_PANEL_ID
    view.rerender(root())
    expect(screen.getByTestId('nav-space-files')).toBeTruthy()
    // Only the Session list can open a requested search, so the request brings that list back.
    searchRequested = true
    view.rerender(root())
    expect(screen.queryByTestId('nav-space-files')).toBeNull()
    expect(view.container.querySelector('[data-sidebar-section="workspaces"]')).not.toBeNull()
  })
})

describe('sidebar scroll persistence and restoration', () => {
  const panelId = (id: string): SidebarPanelMetadata['id'] => id as SidebarPanelMetadata['id']

  function installScrollMetrics(el: HTMLElement, getMetrics: () => { clientHeight: number; scrollHeight: number }): void {
    let top = el.scrollTop
    Object.defineProperties(el, {
      clientHeight: { configurable: true, get: () => getMetrics().clientHeight },
      scrollHeight: { configurable: true, get: () => getMetrics().scrollHeight },
      scrollTop: {
        configurable: true,
        get: () => top,
        set: (next: number) => {
          const { clientHeight, scrollHeight } = getMetrics()
          const max = Math.max(0, scrollHeight - clientHeight)
          top = clientHeight > 0 || scrollHeight > 0 ? Math.max(0, Math.min(next, max)) : next
        },
      },
    })
  }

  it('keeps scroll position across closing and opening the sidebar', () => {
    vi.useFakeTimers()
    let collapsed = false
    let metrics = { clientHeight: 240, scrollHeight: 640 }
    const tree = () => (
      <SidebarRoot
        collapsed={collapsed} width={collapsed ? 56 : 284}
        useSessions={neverHook} useSessionStatus={useSessionStatus} useSessionRetainInfo={neverHook}
        usePanelInfo={usePanelInfo} selectPanel={() => {}} usePanels={selector => selector([])}
        useNavIds={selector => selector(['docs-spaces', 'space-files'])}
        useSearchEntry={select => select(undefined)} useSearchRequested={select => select(false)} openSearch={() => {}}
        useShortcuts={selector => selector([])} useResource={useResource} useWorkspaces={neverHook}
        {...allowAllAccess}
        startSession={vi.fn()} toggleSidebar={vi.fn()} t={t}
        renderSlot={((key: string) => key === 'sidebar.workspaces' ? <div data-testid="rows" /> : null) as
          SidebarRootComponentProps['renderSlot']}
      />
    )
    const view = render(tree())
    const body = () => view.container.querySelector<HTMLElement>('[data-sidebar-scroll]')!
    installScrollMetrics(body(), () => metrics)

    body().scrollTop = 140
    fireEvent.scroll(body())
    expect(window.sessionStorage.getItem('orsus.sidebar.scrollTop.v1:sessions')).toBe('140')

    collapsed = true
    view.rerender(tree())
    // Clamping while collapsing or after .collapsed hides .regionArea must not overwrite storage.
    metrics = { clientHeight: 240, scrollHeight: 240 }
    body().scrollTop = 0
    fireEvent.scroll(body())
    act(() => { vi.advanceTimersByTime(200) })
    fireEvent.scroll(body())
    expect(window.sessionStorage.getItem('orsus.sidebar.scrollTop.v1:sessions')).toBe('140')

    metrics = { clientHeight: 240, scrollHeight: 640 }
    collapsed = false
    view.rerender(tree())
    expect(body().scrollTop).toBe(140)
    fireEvent.scroll(body())
    expect(window.sessionStorage.getItem('orsus.sidebar.scrollTop.v1:sessions')).toBe('140')
  })

  it('stores and restores independent scroll positions for Sessions, Pages, and Files', () => {
    let activePanelId: SidebarPanelMetadata['id'] | null = null
    const heights = { sessions: 700, pages: 500, files: 800 }
    let currentSection: 'sessions' | 'pages' | 'files' = 'sessions'
    const tree = () => (
      <SidebarRoot
        collapsed={false} width={284}
        useSessions={neverHook} useSessionStatus={useSessionStatus} useSessionRetainInfo={neverHook}
        usePanelInfo={selector => selector({ activePanelId })} selectPanel={() => {}} usePanels={selector => selector([])}
        useNavIds={selector => selector(['docs-spaces', 'space-files'])}
        useSearchEntry={select => select(undefined)} useSearchRequested={select => select(false)} openSearch={() => {}}
        useShortcuts={selector => selector([])} useResource={useResource} useWorkspaces={neverHook}
        {...allowAllAccess}
        startSession={vi.fn()} toggleSidebar={vi.fn()} t={t}
        renderSlot={((key: string, _owner: unknown, options?: { only?: string }) => {
          if (key === 'sidebar.workspaces') {
            currentSection = 'sessions'
            return <div data-testid="sessions-list" />
          }
          if (key === 'sidebar.navigation' && options?.only === 'docs-spaces') {
            currentSection = 'pages'
            return <div data-testid="pages-list" />
          }
          if (key === 'sidebar.navigation' && options?.only === FILES_PANEL_ID) {
            currentSection = 'files'
            return <div data-testid="files-list" />
          }
          return null
        }) as SidebarRootComponentProps['renderSlot']}
      />
    )
    const view = render(tree())
    const body = () => view.container.querySelector<HTMLElement>('[data-sidebar-scroll]')!
    const attachAndScroll = (target: number): void => {
      const section = currentSection
      installScrollMetrics(body(), () => ({ clientHeight: 200, scrollHeight: heights[section] }))
      body().scrollTop = target
      fireEvent.scroll(body())
    }

    attachAndScroll(95)

    const switcher = screen.getByRole('group', { name: 'Sidebar content' })
    fireEvent.click(within(switcher).getByRole('button', { name: 'Pages' }))
    expect(body().scrollTop).toBe(0)
    attachAndScroll(55)

    activePanelId = FILES_PANEL_ID
    view.rerender(tree())
    expect(body().scrollTop).toBe(0)
    attachAndScroll(210)

    const protoSpy = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(200)
    const heightSpy = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(() => heights[currentSection])
    try {
      activePanelId = null
      view.rerender(tree())
      expect(body().scrollTop).toBe(95)

      activePanelId = panelId('docs-spaces')
      view.rerender(tree())
      expect(body().scrollTop).toBe(55)

      activePanelId = FILES_PANEL_ID
      view.rerender(tree())
      expect(body().scrollTop).toBe(210)
    } finally {
      protoSpy.mockRestore()
      heightSpy.mockRestore()
    }
  })

  it('ignores scroll events caused by the list being hidden, emptied, or not yet filled', () => {
    let items = ['a', 'b', 'c']
    let metrics = { clientHeight: 200, scrollHeight: 600 }
    const tree = () => (
      <SidebarRoot
        collapsed={false} width={284}
        useSessions={neverHook} useSessionStatus={useSessionStatus} useSessionRetainInfo={neverHook}
        usePanelInfo={usePanelInfo} selectPanel={() => {}} usePanels={selector => selector([])}
        useNavIds={selector => selector([])}
        useSearchEntry={select => select(undefined)} useSearchRequested={select => select(false)} openSearch={() => {}}
        useShortcuts={selector => selector([])} useResource={useResource} useWorkspaces={neverHook}
        {...allowAllAccess}
        startSession={vi.fn()} toggleSidebar={vi.fn()} t={t}
        renderSlot={((key: string) => key === 'sidebar.workspaces' && items.length > 0
          ? <div>{items.map(id => <div key={id}>{id}</div>)}</div>
          : null) as SidebarRootComponentProps['renderSlot']}
      />
    )
    const view = render(tree())
    const body = view.container.querySelector<HTMLElement>('[data-sidebar-scroll]')!
    const region = body.firstElementChild as HTMLElement
    installScrollMetrics(body, () => metrics)

    body.scrollTop = 160
    fireEvent.scroll(body)
    expect(window.sessionStorage.getItem('orsus.sidebar.scrollTop.v1:sessions')).toBe('160')

    // Hidden scrollport or region clamps to 0 without overwriting stored scrollTop.
    region.style.display = 'none'
    body.scrollTop = 0
    fireEvent.scroll(body)
    expect(window.sessionStorage.getItem('orsus.sidebar.scrollTop.v1:sessions')).toBe('160')
    region.style.display = ''

    // Clamped downward because the list has not filled back to 160 yet (maxScroll = 40 < 160).
    body.scrollTop = 160
    fireEvent.scroll(body)
    metrics = { clientHeight: 200, scrollHeight: 240 }
    body.scrollTop = 40
    fireEvent.scroll(body)
    expect(window.sessionStorage.getItem('orsus.sidebar.scrollTop.v1:sessions')).toBe('160')

    // Emptied list clamps to 0 without overwriting stored scrollTop.
    items = []
    metrics = { clientHeight: 200, scrollHeight: 200 }
    view.rerender(tree())
    body.scrollTop = 0
    fireEvent.scroll(body)
    expect(window.sessionStorage.getItem('orsus.sidebar.scrollTop.v1:sessions')).toBe('160')
  })

  it('restores a saved scroll position once a late-filling list becomes long enough', async () => {
    window.sessionStorage.setItem('orsus.sidebar.scrollTop.v1:sessions', '180')
    let count = 0
    const clientSpy = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(200)
    const scrollSpy = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(() => 200 + count * 40)
    try {
      const tree = () => (
        <SidebarRoot
          collapsed={false} width={284}
          useSessions={neverHook} useSessionStatus={useSessionStatus} useSessionRetainInfo={neverHook}
          usePanelInfo={usePanelInfo} selectPanel={() => {}} usePanels={selector => selector([])}
          useNavIds={selector => selector([])}
          useSearchEntry={select => select(undefined)} useSearchRequested={select => select(false)} openSearch={() => {}}
          useShortcuts={selector => selector([])} useResource={useResource} useWorkspaces={neverHook}
          {...allowAllAccess}
          startSession={vi.fn()} toggleSidebar={vi.fn()} t={t}
          renderSlot={((key: string) => key === 'sidebar.workspaces' && count > 0
            ? <div>{Array.from({ length: count }, (_, idx) => <div key={idx}>{idx}</div>)}</div>
            : null) as SidebarRootComponentProps['renderSlot']}
        />
      )
      const view = render(tree())
      const body = view.container.querySelector<HTMLElement>('[data-sidebar-scroll]')!
      expect(body.scrollTop).toBe(0)
      fireEvent.scroll(body)
      expect(window.sessionStorage.getItem('orsus.sidebar.scrollTop.v1:sessions')).toBe('180')

      // Partial fill (maxScroll = 80 < 180) is not yet long enough.
      count = 2
      view.rerender(tree())
      await act(async () => { await Promise.resolve() })
      expect(body.scrollTop).toBe(0)

      // Full fill (maxScroll = 240 >= 180) restores the saved position.
      count = 6
      view.rerender(tree())
      await act(async () => { await Promise.resolve() })
      expect(body.scrollTop).toBe(180)
    } finally {
      clientSpy.mockRestore()
      scrollSpy.mockRestore()
    }
  })

  it('does not overwrite a scroll the person made while waiting for the list to finish filling', async () => {
    window.sessionStorage.setItem('orsus.sidebar.scrollTop.v1:sessions', '180')
    let count = 2
    const clientSpy = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(200)
    const scrollSpy = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(() => 200 + count * 40)
    try {
      const tree = () => (
        <SidebarRoot
          collapsed={false} width={284}
          useSessions={neverHook} useSessionStatus={useSessionStatus} useSessionRetainInfo={neverHook}
          usePanelInfo={usePanelInfo} selectPanel={() => {}} usePanels={selector => selector([])}
          useNavIds={selector => selector([])}
          useSearchEntry={select => select(undefined)} useSearchRequested={select => select(false)} openSearch={() => {}}
          useShortcuts={selector => selector([])} useResource={useResource} useWorkspaces={neverHook}
          {...allowAllAccess}
          startSession={vi.fn()} toggleSidebar={vi.fn()} t={t}
          renderSlot={((key: string) => key === 'sidebar.workspaces'
            ? <div>{Array.from({ length: count }, (_, idx) => <div key={idx}>{idx}</div>)}</div>
            : null) as SidebarRootComponentProps['renderSlot']}
        />
      )
      const view = render(tree())
      const body = view.container.querySelector<HTMLElement>('[data-sidebar-scroll]')!
      expect(body.scrollTop).toBe(0)

      // Person scrolls to 50 while maxScroll is 80 (< 180).
      body.scrollTop = 50
      fireEvent.scroll(body)
      expect(window.sessionStorage.getItem('orsus.sidebar.scrollTop.v1:sessions')).toBe('50')

      // Remaining items arrive (maxScroll = 280 >= 180); person's position stays at 50.
      count = 7
      view.rerender(tree())
      await act(async () => { await Promise.resolve() })
      expect(body.scrollTop).toBe(50)
      expect(window.sessionStorage.getItem('orsus.sidebar.scrollTop.v1:sessions')).toBe('50')
    } finally {
      clientSpy.mockRestore()
      scrollSpy.mockRestore()
    }
  })

  it('keeps one stable window keydown listener across expanded re-renders and ignores Windows AltGr+Shift+Backslash', () => {
    const addSpy = vi.spyOn(window, 'addEventListener')
    const selectPanel = vi.fn()
    const panel: SidebarPanelMetadata = { id: 'messages' as SidebarPanelMetadata['id'], label: 'Messages', order: 1, hasView: true }
    const tree = (width: number) => (
      <SidebarRoot
        collapsed={false} width={width}
        useSessions={neverHook} useSessionStatus={useSessionStatus} useSessionRetainInfo={neverHook}
        usePanelInfo={selector => selector({ activePanelId: panel.id })}
        selectPanel={selectPanel}
        usePanels={selector => selector([panel])}
        useNavIds={selector => selector([])}
        useSearchEntry={select => select(undefined)} useSearchRequested={select => select(false)} openSearch={() => {}}
        useShortcuts={selector => selector([])} useResource={useResource} useWorkspaces={neverHook}
        {...allowAllAccess}
        startSession={vi.fn()} toggleSidebar={vi.fn()} t={t}
        renderSlot={((key: string) => key === 'sidebar.panel.view' ? <div data-testid="messages-view" /> : null) as SidebarRootComponentProps['renderSlot']}
      />
    )
    try {
      const view = render(tree(284))
      const keyCallsAfterMount = addSpy.mock.calls.filter(([type]) => type === 'keydown').length
      expect(keyCallsAfterMount).toBe(1)
      view.rerender(tree(310))
      expect(addSpy.mock.calls.filter(([type]) => type === 'keydown')).toHaveLength(1)
      expect(screen.getByTestId('messages-view')).toBeTruthy()

      fireEvent.keyDown(window, { ctrlKey: true, altKey: true, shiftKey: true, code: 'Backslash' })
      expect(screen.getByTestId('messages-view')).toBeTruthy()

      fireEvent.keyDown(window, { ctrlKey: true, shiftKey: true, code: 'Backslash' })
      expect(screen.queryByTestId('messages-view')).toBeNull()
    } finally {
      addSpy.mockRestore()
    }
  })
})
