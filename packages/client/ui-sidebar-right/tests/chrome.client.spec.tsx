// @vitest-environment jsdom
/** Invariant top-right chrome cluster: fixed toggle state, active glyph switch, and leading slot. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { useSyncExternalStore } from 'react'
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import type { ShortcutCatalogEntry } from '@moonweaveai/orsus-client-shortcuts/client'
import type { GlobalStandardProps } from '@moonweaveai/orsus-client-ui-slots'
import { allowAllAccess } from '@moonweaveai/orsus-client-test-runtime'
import type { MainPanelId } from '@moonweaveai/orsus-client-ui-layout/client'
import { SidebarRightChrome, type SidebarRightChromeProps } from '../src/client/shell/SidebarRightChrome.tsx'

const unused = (): never => { throw new Error('This isolated component does not consume framework hooks') }
let activePanelId: MainPanelId | null = null
let listPhase: 'pending' | 'ready' = 'ready'
const standard: GlobalStandardProps = {
  usePanelInfo: selector => selector({ activePanelId }),
  useSessions: selector => selector({ ids: [], byId: {}, phase: listPhase, projectionsBySession: {} }),
  useSessionStatus: unused,
  useSessionRetainInfo: unused,
  useResource: unused,
  useWorkspaces: unused,
  ...allowAllAccess,
}

afterEach(() => { cleanup(); vi.restoreAllMocks(); activePanelId = null; listPhase = 'ready' })

describe('SidebarRightChrome', () => {
  it('opens nothing until the first Session list tells which Session a reload restores', () => {
    listPhase = 'pending'
    const toggleSidebar = vi.fn<() => void>()
    const chrome = () => <SidebarRightChrome
      {...standard}
      useExpanded={selector => selector(false)}
      useShortcuts={selector => selector([])}
      toggleSidebar={toggleSidebar}
      renderSlot={() => null}
      t={key => key}
    />
    const view = render(chrome())
    fireEvent.click(view.getByRole('button'))
    expect(toggleSidebar).not.toHaveBeenCalled()
    listPhase = 'ready'
    view.rerender(chrome())
    fireEvent.click(view.getByRole('button'))
    expect(toggleSidebar).toHaveBeenCalledOnce()
  })

  it('allows another toggle and shows a dismissable error alert after an opening failure', async () => {
    const report = vi.spyOn(console, 'error').mockImplementation(() => {})
    const failure = new Error('Session is unavailable')
    const toggleSidebar = vi.fn<() => void>().mockImplementationOnce(() => { throw failure })
    const view = render(<SidebarRightChrome
      {...standard}
      useExpanded={selector => selector(false)}
      useShortcuts={selector => selector([])}
      toggleSidebar={toggleSidebar}
      renderSlot={() => null}
      t={key => key}
    />)
    const button = view.getByRole('button')
    await act(async () => { fireEvent.click(button) })
    expect(button.hasAttribute('disabled')).toBe(false)
    expect(report).toHaveBeenCalledWith('Right sidebar toggle failed:', failure)
    const alert = view.getByRole('alert')
    expect(alert.textContent).toBe('chrome.failed')
    expect(alert.textContent).not.toContain('Session is unavailable')
    fireEvent.click(alert.querySelector('button')!)
    expect(view.queryByRole('alert')).toBeNull()
    await act(async () => { fireEvent.click(button) })
    expect(toggleSidebar).toHaveBeenCalledTimes(2)
    expect(button.hasAttribute('disabled')).toBe(false)
  })

  it('keeps the same right toggle element across open/closed states and renders leading chrome without a left toggle', () => {
    const expanded = createSnapshotStore(false)
    const toggleSidebar = vi.fn(() => { expanded.set(!expanded.getSnapshot()) })
    const useExpanded: SidebarRightChromeProps['useExpanded'] = selector =>
      selector(useSyncExternalStore(listener => expanded.subscribe(listener), () => expanded.getSnapshot()))
    const shortcuts: readonly ShortcutCatalogEntry[] = [{
      id: 'sidebar.right.toggle' as never,
      label: 'Toggle',
      aliases: [],
      binding: null,
      keys: ['⌥', '⌘', 'B'],
      aria: 'Alt+Meta+B',
      modified: false,
      conflicts: [],
      issue: null,
    }]

    const view = render(
      <SidebarRightChrome
        {...standard}
        useExpanded={useExpanded}
        useShortcuts={selector => selector(shortcuts)}
        toggleSidebar={toggleSidebar}
        renderSlot={name => name === 'sidebar.right.chrome.leading' ? <span data-testid="leading-trigger" /> : null}
        t={key => key}
      />,
    )

    expect(view.getByTestId('leading-trigger')).toBeTruthy()
    expect(view.container.querySelector('[data-sidebar-right-chrome-leading]')).not.toBeNull()
    expect(view.container.querySelector('[data-sidebar-left-toggle]')).toBeNull()
    const button = view.container.querySelector<HTMLButtonElement>('[data-sidebar-right-toggle]')
    if (button === null) throw new Error('expected sidebar chrome toggle')
    expect(button.getAttribute('aria-expanded')).toBe('false')
    expect(button.getAttribute('aria-label')).toBe('chrome.expandAria')
    expect(button.getAttribute('aria-keyshortcuts')).toBe('Alt+Meta+B')

    act(() => { fireEvent.click(button) })
    expect(toggleSidebar).toHaveBeenCalledOnce()
    // Same DOM element survives open/close transitions without remounting or moving.
    expect(view.container.querySelector('[data-sidebar-right-toggle]')).toBe(button)
    expect(button.getAttribute('aria-expanded')).toBe('true')
    expect(button.getAttribute('aria-label')).toBe('chrome.collapseAria')

    cleanup()
  })

  it('shows the toggle on another page only while the right sidebar is open, dropping the divider otherwise', () => {
    activePanelId = 'docs' as MainPanelId
    const expanded = createSnapshotStore(false)
    const useExpanded: SidebarRightChromeProps['useExpanded'] = selector =>
      selector(useSyncExternalStore(listener => expanded.subscribe(listener), () => expanded.getSnapshot()))
    const view = render(
      <SidebarRightChrome
        {...standard}
        useExpanded={useExpanded}
        useShortcuts={selector => selector([])}
        toggleSidebar={() => {}}
        renderSlot={name => name === 'sidebar.right.chrome.leading' ? <span data-testid="leading-trigger" /> : null}
        t={key => key}
      />,
    )
    const chrome = view.container.querySelector('[data-sidebar-right-chrome]')
    expect(view.getByTestId('leading-trigger')).toBeTruthy()
    expect(view.container.querySelector('[data-sidebar-right-toggle]')).toBeNull()
    expect(chrome?.hasAttribute('data-toggle-hidden')).toBe(true)
    act(() => { expanded.set(true) })
    expect(view.container.querySelector('[data-sidebar-right-toggle]')?.getAttribute('aria-label')).toBe('chrome.collapseAria')
    expect(chrome?.hasAttribute('data-toggle-hidden')).toBe(false)
  })
})
