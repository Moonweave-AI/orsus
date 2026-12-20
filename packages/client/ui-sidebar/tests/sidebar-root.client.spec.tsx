// @vitest-environment jsdom
import type { GlobalStandardProps } from '@moonweaveai/orsus-client-ui-slots'
import type { ShortcutCatalogEntry, ShortcutCommandId } from '@moonweaveai/orsus-client-shortcuts/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { Tooltip } from '@moonweaveai/orsus-client-ui-primitives'
import { allowAllAccess, makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import type { ReactNode } from 'react'
import type {
  SidebarFooterActionOwnerProps, SidebarPanelMetadata, SidebarRootComponentProps, SidebarSectionOwnerProps,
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

function mountShell({ collapsed = false, width = 300, shortcuts = [], responsiveNavigation, onNavigate }: {
  collapsed?: boolean
  width?: number
  shortcuts?: readonly ShortcutCatalogEntry[]
  responsiveNavigation?: SidebarRootComponentProps['responsiveNavigation']
  onNavigate?: () => void
} = {}) {
  const startSession = vi.fn()
  const toggleSidebar = vi.fn()
  let regionOwner: SidebarSectionOwnerProps | undefined
  let navigationOwner: SidebarSectionOwnerProps | undefined
  let settingsOwner: SidebarSettingsOwnerProps | undefined
  let footerActionOwner: SidebarFooterActionOwnerProps | undefined
  const brandMark = <span data-testid="custom-brand-mark">M</span>
  const brandName = <span data-testid="custom-brand-name">Custom Brand</span>
  let current = { collapsed, width, responsiveNavigation }
  const root = () => (
    <SidebarRoot

      collapsed={current.collapsed} width={current.width}
      {...(current.responsiveNavigation === undefined ? {} : { responsiveNavigation: current.responsiveNavigation })}
      {...(onNavigate === undefined ? {} : { onNavigate })}
      useSessions={neverHook} useSessionStatus={useSessionStatus} useSessionRetainInfo={neverHook}
      usePanelInfo={usePanelInfo} selectPanel={() => {}} usePanels={selector => selector([])}
      useNavIds={selector => selector([])} useShortcuts={selector => selector(shortcuts)}
      useResource={useResource} useWorkspaces={neverHook}
      {...allowAllAccess}
      startSession={startSession} toggleSidebar={toggleSidebar} t={t}
      renderSlot={((
        key: string,
        owner: SidebarFooterActionOwnerProps | SidebarSectionOwnerProps | SidebarSettingsOwnerProps,
        options?: { fallback?: ReactNode },
      ) => {
        if (key === 'sidebar.command' || key === 'sidebar.space.switcher') return options?.fallback ?? null
        if (key === 'sidebar.actions' || key === 'sidebar.onboarding') return null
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
  it('puts the phone menu in the frame seat outside the sidebar column', () => {
    const element = document.createElement('div')
    document.body.append(element)
    const openDrawer = vi.fn()
    try {
      mountShell({ responsiveNavigation: { element, mobile: true, open: false, openDrawer } })
      const menu = within(element).getByRole('button', { name: 'Open navigation' })
      expect(menu).toHaveProperty('textContent', 'More')
      expect(menu.getAttribute('aria-expanded')).toBe('false')
      fireEvent.click(menu)
      expect(openDrawer).toHaveBeenCalledOnce()
    } finally {
      element.remove()
    }
  })

  it('keeps the drawer opener focused when the phone tabs move to the tablet header', () => {
    const element = document.createElement('div')
    document.body.append(element)
    const navigation = { element, mobile: true, open: false, openDrawer: vi.fn() }
    try {
      const shell = mountShell({ responsiveNavigation: navigation })
      const menu = within(element).getByRole('button', { name: 'Open navigation' })
      menu.focus()
      shell.rerender({ responsiveNavigation: { ...navigation, mobile: false } })
      expect(document.activeElement).toBe(within(element).getByRole('button', { name: 'Open navigation' }))
    } finally {
      element.remove()
    }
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
    render(<HeaderLeadingControls toggleSidebar={vi.fn()} startSession={vi.fn()} selectPanel={vi.fn()} t={t}

      usePanelInfo={neverHook} useSessions={neverHook} useSessionStatus={neverHook}
      useSessionRetainInfo={neverHook} useResource={useResource} useWorkspaces={neverHook}
      {...allowAllAccess}
      usePanels={select => select([])} useNavIds={select => select([])} useShortcuts={select => select([shortcut])} />)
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

  it('renders generic brand fallbacks when no package fills the slots', () => {
    vi.stubEnv('ORSUS_CLIENT_COMMIT_HASH', '0123456')
    vi.stubEnv('ORSUS_CLIENT_GIT_DIRTY', 'true')
    vi.stubEnv('ORSUS_CLIENT_VERSION', '1.2.3-rc.4')
    const { container } = render(<SidebarRoot
      collapsed={false} width={300}
      useSessions={neverHook} useSessionStatus={useSessionStatus} useSessionRetainInfo={neverHook}
      usePanelInfo={usePanelInfo} selectPanel={() => {}} usePanels={selector => selector([])}
      useNavIds={selector => selector([])} useShortcuts={selector => selector([])}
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
      useNavIds={selector => selector([])} useShortcuts={selector => selector([])}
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
      useNavIds={selector => selector([])} useShortcuts={selector => selector([])}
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
      useNavIds={selector => selector([])} useShortcuts={selector => selector([])}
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

it('wires the shell.leading controls to the shared sidebar actions', () => {
  const toggleSidebar = vi.fn()
  const startSession = vi.fn()
  // This occupant only consumes its two actions and locale, not Session hooks.
  const props = { toggleSidebar, startSession, t, useShortcuts: select => select([{ id: 'sidebar.left.toggle' as ShortcutCommandId, label: 'Toggle sidebar', aliases: [], binding: null, modified: false, conflicts: [], issue: null, keys: ['⌘', 'B'], aria: 'Meta+B' }]) } as HeaderLeadingControlsProps
  render(<HeaderLeadingControls {...props} />)
  fireEvent.click(screen.getByRole('button', { name: en['toggle.open'] }))
  fireEvent.click(screen.getByRole('button', { name: en['session.new.label'] }))
  expect(toggleSidebar).toHaveBeenCalledOnce()
  expect(startSession).toHaveBeenCalledOnce()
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
  it('places New session before sidebar.command, splits nav 4+More with stay-open level 2 and Escape, and switches Sessions/Pages/Files', () => {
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
    fireEvent.click(more)
    expect(document.querySelector('[data-sidebar-view="more"]')).not.toBeNull()
    expect(screen.getByTestId('nav-favorites')).toBeTruthy()
    const org = screen.getByRole('button', { name: 'Org' })
    fireEvent.click(org)
    expect(selectPanel).toHaveBeenCalledWith('org-chart')
    expect(document.querySelector('[data-sidebar-view="more"]')).not.toBeNull()

    fireEvent.keyDown(org, { key: 'Escape' })
    expect(document.querySelector('[data-sidebar-view="more"]')).toBeNull()
    expect(renderedSlots).toContain('sidebar.navigation:favorites')
  })

  it('opens a hasView panel in-place without changing main, auto-opens on deep link, suppresses reopen after Back, and expands from rail', () => {
    const selectPanel = vi.fn()
    const onNavigate = vi.fn()
    const toggleSidebar = vi.fn()
    const panelId = (id: string): SidebarPanelMetadata['id'] => id as SidebarPanelMetadata['id']
    const panels: readonly SidebarPanelMetadata[] = [
      { id: panelId('home'), order: 5, label: 'Home' },
      { id: panelId('comms-messages'), order: 15, label: 'Messages', hasView: true },
    ]
    let activePanelId: SidebarPanelMetadata['id'] | null = panelId('home')
    const renderTree = (collapsed: boolean) => (
      <SidebarRoot
        collapsed={collapsed} width={284} onNavigate={onNavigate}
        useSessions={neverHook} useSessionStatus={useSessionStatus} useSessionRetainInfo={neverHook}
        usePanelInfo={selector => selector({ activePanelId })} selectPanel={selectPanel}
        usePanels={selector => selector(panels)}
        useNavIds={selector => selector([])}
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
    fireEvent.click(messagesBtn)
    expect(selectPanel).not.toHaveBeenCalled()
    expect(onNavigate).not.toHaveBeenCalled()
    expect(screen.getByTestId('panel-view-comms-messages').getAttribute('data-active')).toBe('home')

    // Escape returns to level 1.
    fireEvent.keyDown(screen.getByRole('button', { name: en['nav.back'] }), { key: 'Escape' })
    expect(screen.queryByTestId('panel-view-comms-messages')).toBeNull()

    // Deep link onto comms-messages auto-opens level-2 view; Back suppresses reopen until leaving.
    activePanelId = panelId('comms-messages')
    view.rerender(renderTree(false))
    expect(screen.getByTestId('panel-view-comms-messages').getAttribute('data-active')).toBe('comms-messages')
    fireEvent.click(screen.getByRole('button', { name: en['nav.back'] }))
    expect(screen.queryByTestId('panel-view-comms-messages')).toBeNull()
    view.rerender(renderTree(false))
    expect(screen.queryByTestId('panel-view-comms-messages')).toBeNull()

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
    expect(screen.getByTestId('panel-view-comms-messages')).toBeTruthy()
    activePanelId = panelId('work-projects')
    view.rerender(renderTree(false))
    expect(screen.queryByTestId('panel-view-comms-messages')).toBeNull()

    // Mouse-clicking Back (detail: 1) closes the panel view without forcing keyboard focus back onto Messages.
    const messagesRow = screen.getByRole('button', { name: 'Messages' })
    fireEvent.click(messagesRow)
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
  })
})
