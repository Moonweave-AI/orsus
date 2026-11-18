// @vitest-environment jsdom
/** Grouped panel navigation rendered by the sidebar shell. */
import type { GlobalStandardProps } from '@moonweaveai/dsh-client-ui-slots'
import type { MainPanelId } from '@moonweaveai/dsh-client-ui-layout/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { allowAllAccess, makeTranslate } from '@moonweaveai/dsh-client-test-runtime'
import { en as commonEn } from '@moonweaveai/dsh-client-locale/src/locales/en.ts'
import type { SidebarPanelMetadata, SidebarRootComponentProps } from '../src/client/contract/slots.ts'
import { SidebarRoot } from '../src/client/SidebarRoot.tsx'
import { en, zh } from '../src/client/locales.ts'

afterEach(() => { cleanup(); vi.useRealTimers() })

const useResource = (() => ({ status: 'none' as const, value: undefined, failure: undefined, reload: () => {} })) as GlobalStandardProps['useResource']
const neverHook = (() => { throw new Error('shell must not read global hooks') }) as never
const useSessionStatus: SidebarRootComponentProps['useSessionStatus'] = selector => selector(new Map())
const t: SidebarRootComponentProps['t'] = makeTranslate({ ...commonEn, ...en })
const panel = (id: string, label: string, order: number): SidebarPanelMetadata => ({ id: id as MainPanelId, order, label })

const PANELS = [
  panel('home', 'Home', 1), panel('inbox', 'Inbox', 2), panel('org-chart', 'Org chart', 3), panel('workforce', 'Workforce', 4),
  panel('dashboards', 'Dashboards', 5), panel('signals', 'Signals', 6), panel('plugins', 'Plugins', 7),
]

function mount({ active = null, wide = true, expand = true }: { active?: string | null; wide?: boolean; expand?: boolean } = {}) {
  const selectPanel = vi.fn()
  const view = render(<SidebarRoot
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
  if (wide && expand) {
    for (const button of screen.getAllByRole('button', { expanded: false })) fireEvent.click(button)
  }
  return { selectPanel, view }
}

describe('grouped navigation', () => {
  it('starts with Personal and the active group expanded, keeping other group headings discoverable', () => {
    mount({ active: 'signals', expand: false })
    expect(screen.getByRole('button', { name: 'Personal' }).getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByRole('button', { name: 'Organization' }).getAttribute('aria-expanded')).toBe('false')
    expect(screen.getByRole('button', { name: 'Insights' }).getAttribute('aria-expanded')).toBe('true')
    expect(screen.queryByRole('button', { name: 'Org chart' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Organization' }))
    expect(screen.getByRole('button', { name: 'Org chart' })).toBeTruthy()
  })

  it('renders ungrouped panels as rows and groups under labelled headers', () => {
    mount()
    const nav = screen.getByRole('navigation', { name: en['panels.label'] })
    const organization = within(nav).getByRole('group', { name: 'Organization' })
    expect(within(organization).getAllByRole('button').map(button => button.getAttribute('aria-label') ?? button.textContent))
      .toEqual(['Organization', 'Org chart', 'Workforce'])
    const insights = within(nav).getByRole('group', { name: 'Insights' })
    expect(within(insights).getByRole('button', { name: 'Dashboards' })).toBeTruthy()
    expect(within(nav).getByRole('button', { name: 'Home' })).toBeTruthy()
    expect(within(nav).queryByRole('group', { name: 'Work' })).toBeNull()
  })

  it('routes a nested row to selectPanel', () => {
    const { selectPanel } = mount()
    fireEvent.click(screen.getByRole('button', { name: 'Workforce' }))
    expect(selectPanel).toHaveBeenCalledExactlyOnceWith('workforce')
  })

  it('folds a group but keeps the selected row visible', () => {
    mount({ active: 'signals' })
    const header = screen.getByRole('button', { name: 'Insights' })
    expect(header.getAttribute('aria-expanded')).toBe('true')
    expect(header.getAttribute('aria-controls')).toBe('sidebar-group-insights')
    fireEvent.click(header)
    expect(header.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByRole('button', { name: 'Dashboards' })).toBeNull()
    const kept = screen.getByRole('button', { name: 'Signals' })
    expect(kept.getAttribute('aria-current')).toBe('page')
    fireEvent.click(header)
    expect(screen.getByRole('button', { name: 'Dashboards' })).toBeTruthy()
  })

  it('hides every member of a folded group that holds no selected row, and folds groups independently', () => {
    mount({ active: 'home' })
    fireEvent.click(screen.getByRole('button', { name: 'Organization' }))
    expect(screen.queryByRole('button', { name: 'Org chart' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Dashboards' })).toBeTruthy()
  })

  it('ignores folding in the rail so a folded group keeps its members', () => {
    vi.useFakeTimers()
    const { view } = mount()
    fireEvent.click(screen.getByRole('button', { name: 'Organization' }))
    expect(screen.queryByRole('button', { name: 'Org chart' })).toBeNull()
    view.rerender(<SidebarRoot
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
    for (const name of ['Org chart', 'Workforce', 'Dashboards', 'Signals']) expect(screen.getByRole('button', { name })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Insights' })).toBeNull()
  })

  it('marks the body, navigation, and list regions that the 7:13 split applies to', () => {
    const { view } = mount()
    const body = view.container.querySelector('[data-sidebar-body]')
    expect(body).not.toBeNull()
    expect(Array.from(body?.children ?? [], child => child.hasAttribute('data-sidebar-nav') ? 'nav' : child.hasAttribute('data-sidebar-scroll') ? 'list' : 'other'))
      .toEqual(['nav', 'other', 'list'])
  })

  it('omits the navigation and leaves the whole body to the list when no panel is registered', () => {
    const { container } = render(<SidebarRoot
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
    expect(container.querySelector('[data-sidebar-body] > [data-sidebar-scroll]')).not.toBeNull()
  })
})

describe('sidebar dictionaries', () => {
  it('translate every group id in both locales', () => {
    for (const id of ['personal', 'organization', 'work', 'automation', 'insights'] as const) {
      expect(en[`group.${id}`]).not.toBe('')
      expect(zh[`group.${id}`]).not.toBe('')
    }
  })
})
