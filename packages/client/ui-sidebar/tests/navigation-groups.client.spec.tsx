// @vitest-environment jsdom
/** Grouped panel navigation rendered by the sidebar shell. */
import type { GlobalStandardProps } from '@moonweaveai/dsh-client-ui-slots'
import type { MainPanelId } from '@moonweaveai/dsh-client-ui-layout/client'
import { useSyncExternalStore } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { allowAllAccess, makeTranslate } from '@moonweaveai/dsh-client-test-runtime'
import { en as commonEn } from '@moonweaveai/dsh-client-locale/src/locales/en.ts'
import type { SidebarPanelMetadata, SidebarRootComponentProps } from '../src/client/contract/slots.ts'
import { SidebarRoot } from '../src/client/SidebarRoot.tsx'
import { en, zh } from '../src/client/locales.ts'
import { createGroupFolds } from '../src/client/fold-state.ts'
import type { NavigationGroupId } from '../src/client/navigation.ts'

afterEach(() => { cleanup(); vi.useRealTimers(); localStorage.clear() })

const useResource = (() => ({ status: 'none' as const, value: undefined, failure: undefined, reload: () => {} })) as GlobalStandardProps['useResource']
const neverHook = (() => { throw new Error('shell must not read global hooks') }) as never
const useSessionStatus: SidebarRootComponentProps['useSessionStatus'] = selector => selector(new Map())
const t: SidebarRootComponentProps['t'] = makeTranslate({ ...commonEn, ...en })
const panel = (id: string, label: string, order: number): SidebarPanelMetadata => ({ id: id as MainPanelId, order, label })

/** The persisted fold store as the shell receives it: a selector hook and its setter. */
function folds() {
  const store = createGroupFolds()
  return {
    useFoldedGroups: <T,>(selector: (value: readonly NavigationGroupId[]) => T): T =>
      selector(useSyncExternalStore(listener => store.folded.subscribe(listener), () => store.folded.getSnapshot())),
    setGroupFolded: (id: NavigationGroupId, folded: boolean) => { store.setFolded(id, folded) },
  }
}

const PANELS = [
  panel('home', 'Home', 1), panel('inbox', 'Inbox', 2), panel('org-chart', 'Org chart', 3), panel('workforce', 'Workforce', 4),
  panel('dashboards', 'Dashboards', 5), panel('goals', 'Goals', 6), panel('plugins', 'Plugins', 7),
]

function mount({ active = null, wide = true }: { active?: string | null; wide?: boolean } = {}) {
  const selectPanel = vi.fn()
  const fold = folds()
  const view = render(<SidebarRoot
    {...fold}
    collapsed={!wide} width={300}
    useSessions={neverHook} useSessionStatus={useSessionStatus}
    useSessionRetainInfo={neverHook}
    usePanelInfo={selector => selector({ activePanelId: active as MainPanelId | null })}
    selectPanel={selectPanel} usePanels={selector => selector(PANELS)} useShortcuts={selector => selector([])}
    useResource={useResource} useWorkspaces={neverHook}
    {...allowAllAccess}
    startSession={vi.fn()} toggleSidebar={vi.fn()} t={t}
    renderSlot={(() => null) as SidebarRootComponentProps['renderSlot']}
  />)
  return { selectPanel, view, fold }
}

describe('grouped navigation', () => {
  it('opens all registered groups on first entry and restores folds after a remount', () => {
    const { view } = mount({ active: 'goals' })
    for (const group of ['Workspace', 'Team features']) {
      expect(screen.getByRole('button', { name: group }).getAttribute('aria-expanded')).toBe('true')
    }
    fireEvent.click(screen.getByRole('button', { name: 'Workspace' }))
    expect(screen.queryByRole('button', { name: 'Org chart' })).toBeNull()
    view.unmount()
    mount()
    const header = screen.getByRole('button', { name: 'Workspace' })
    expect(header.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(header)
    expect(screen.getByRole('button', { name: 'Org chart' })).toBeTruthy()
  })

  it('renders ungrouped panels as rows and groups under labelled headers', () => {
    mount()
    const nav = screen.getByRole('navigation', { name: en['panels.label'] })
    const workspace = within(nav).getByRole('group', { name: 'Workspace' })
    expect(within(workspace).getAllByRole('button').map(button => button.getAttribute('aria-label') ?? button.textContent))
      .toEqual(['Workspace', 'Home', 'Inbox', 'Org chart', 'Workforce'])
    const features = within(nav).getByRole('group', { name: 'Team features' })
    expect(within(features).getByRole('button', { name: 'Dashboards' })).toBeTruthy()
    expect(within(nav).getByRole('button', { name: 'Plugins' }).closest('[role="group"]')).toBeNull()
  })

  it('names a group with one registered panel without offering to fold it, and omits empty groups', () => {
    render(<SidebarRoot
      {...folds()}
      collapsed={false} width={300}
      useSessions={neverHook} useSessionStatus={useSessionStatus}
      useSessionRetainInfo={neverHook} usePanelInfo={selector => selector({ activePanelId: null })}
      selectPanel={vi.fn()} usePanels={selector => selector([panel('schedules', 'Automations', 1), panel('plugins', 'Plugins', 2)])}
      useShortcuts={selector => selector([])} useResource={useResource} useWorkspaces={neverHook}
      {...allowAllAccess}
      startSession={vi.fn()} toggleSidebar={vi.fn()} t={t}
      renderSlot={(() => null) as SidebarRootComponentProps['renderSlot']}
    />)
    expect(within(screen.getByRole('group', { name: 'Team features' })).getByRole('button', { name: 'Automations' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Team features' })).toBeNull()
    expect(screen.queryByRole('group', { name: 'Workspace' })).toBeNull()
  })

  it('routes a nested row to selectPanel', () => {
    const { selectPanel } = mount()
    fireEvent.click(screen.getByRole('button', { name: 'Workforce' }))
    expect(selectPanel).toHaveBeenCalledExactlyOnceWith('workforce')
  })

  it('keeps all entries visible while the group contains the selected panel', () => {
    mount({ active: 'goals' })
    const header = screen.getByRole('button', { name: 'Team features' })
    expect(header.getAttribute('aria-expanded')).toBe('true')
    expect(header.getAttribute('aria-controls')).toBe('sidebar-group-work')
    fireEvent.click(header)
    expect(header.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByRole('button', { name: 'Dashboards' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Goals' }).getAttribute('aria-current')).toBe('page')
  })

  it('hides every member of a folded group that holds no selected row, and folds groups independently', () => {
    mount({ active: 'dashboards' })
    fireEvent.click(screen.getByRole('button', { name: 'Workspace' }))
    expect(screen.queryByRole('button', { name: 'Org chart' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Dashboards' })).toBeTruthy()
  })

  it('ignores folding in the rail so a folded group keeps its members', () => {
    vi.useFakeTimers()
    const { view, fold } = mount()
    fireEvent.click(screen.getByRole('button', { name: 'Workspace' }))
    expect(screen.queryByRole('button', { name: 'Org chart' })).toBeNull()
    view.rerender(<SidebarRoot
      {...fold}
      collapsed width={300}
      useSessions={neverHook} useSessionStatus={useSessionStatus}
      useSessionRetainInfo={neverHook}
      usePanelInfo={selector => selector({ activePanelId: null })}
      selectPanel={vi.fn()} usePanels={selector => selector(PANELS)} useShortcuts={selector => selector([])}
      useResource={useResource} useWorkspaces={neverHook}
      {...allowAllAccess}
      startSession={vi.fn()} toggleSidebar={vi.fn()} t={t}
      renderSlot={(() => null) as SidebarRootComponentProps['renderSlot']}
    />)
    act(() => { vi.advanceTimersByTime(200) })
    for (const name of ['Org chart', 'Workforce']) expect(screen.getByRole('button', { name })).toBeTruthy()
  })

  it('shows member icons flat in the rail without group headers', () => {
    mount({ wide: false })
    expect(screen.queryByRole('group')).toBeNull()
    for (const name of ['Org chart', 'Workforce', 'Dashboards', 'Goals']) expect(screen.getByRole('button', { name })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Team features' })).toBeNull()
  })

  it('places navigation and browsing inside the same scrollport', () => {
    const { view } = mount()
    const body = view.container.querySelector('[data-sidebar-body][data-sidebar-scroll]')
    expect(body?.querySelector('[data-sidebar-nav]')).not.toBeNull()
    expect(body?.querySelector('[data-sidebar-scroll]')).toBeNull()
    expect(screen.queryByRole('separator')).toBeNull()
  })

  it('omits the navigation and leaves the whole body to the list when no panel is registered', () => {
    const { container } = render(<SidebarRoot
      {...folds()}
      collapsed={false} width={300}
      useSessions={neverHook} useSessionStatus={useSessionStatus}
      useSessionRetainInfo={neverHook} usePanelInfo={selector => selector({ activePanelId: null })}
      selectPanel={vi.fn()} usePanels={selector => selector([])} useShortcuts={selector => selector([])}
      useResource={useResource} useWorkspaces={neverHook}
      {...allowAllAccess}
      startSession={vi.fn()} toggleSidebar={vi.fn()} t={t}
      renderSlot={(() => null) as SidebarRootComponentProps['renderSlot']}
    />)
    expect(container.querySelector('[data-sidebar-nav]')).toBeNull()
    expect(container.querySelector('[data-sidebar-body][data-sidebar-scroll]')).not.toBeNull()
  })
})

describe('sidebar dictionaries', () => {
  it('translate every group id in both locales', () => {
    for (const id of ['personal', 'work'] as const) {
      expect(en[`group.${id}`]).not.toBe('')
      expect(zh[`group.${id}`]).not.toBe('')
    }
  })
})

describe('group fold state', () => {
  it('keeps one id per folded group and ignores a stored value that is not a list', () => {
    const first = createGroupFolds()
    first.setFolded('work', true)
    first.setFolded('work', true)
    expect(createGroupFolds().folded.getSnapshot()).toEqual(['work'])
    first.setFolded('work', false)
    expect(createGroupFolds().folded.getSnapshot()).toEqual([])
    localStorage.setItem('dsh.sidebar.folded-groups', JSON.stringify({ work: true }))
    expect(createGroupFolds().folded.getSnapshot()).toEqual([])
  })
})
