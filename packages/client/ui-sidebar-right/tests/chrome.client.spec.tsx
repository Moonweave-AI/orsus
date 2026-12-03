// @vitest-environment jsdom
/** Invariant top-right chrome cluster: fixed toggle state, active glyph switch, and leading slot. */
import { describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { useSyncExternalStore } from 'react'
import { createSnapshotStore } from '@moonweaveai/dsh-client-store'
import type { ShortcutCatalogEntry } from '@moonweaveai/dsh-client-shortcuts/client'
import type { GlobalStandardProps } from '@moonweaveai/dsh-client-ui-slots'
import { allowAllAccess } from '@moonweaveai/dsh-client-test-runtime'
import { SidebarRightChrome, type SidebarRightChromeProps } from '../src/client/shell/SidebarRightChrome.tsx'

const unused = (): never => { throw new Error('This isolated component does not consume framework hooks') }
const standard: GlobalStandardProps = {
  usePanelInfo: unused,
  useSessions: unused,
  useSessionStatus: unused,
  useSessionRetainInfo: unused,
  useResource: unused,
  useWorkspaces: unused,
  ...allowAllAccess,
}

describe('SidebarRightChrome', () => {
  it('keeps the same left and right toggle elements across open/closed states and renders leading chrome', () => {
    const leftCollapsed = createSnapshotStore(false)
    const expanded = createSnapshotStore(false)
    const toggleLeftSidebar = vi.fn(() => { leftCollapsed.set(!leftCollapsed.getSnapshot()) })
    const toggleSidebar = vi.fn(() => { expanded.set(!expanded.getSnapshot()) })
    const useLeftCollapsed: SidebarRightChromeProps['useLeftCollapsed'] = selector =>
      selector(useSyncExternalStore(listener => leftCollapsed.subscribe(listener), () => leftCollapsed.getSnapshot()))
    const useExpanded: SidebarRightChromeProps['useExpanded'] = selector =>
      selector(useSyncExternalStore(listener => expanded.subscribe(listener), () => expanded.getSnapshot()))
    const shortcuts: readonly ShortcutCatalogEntry[] = [{
      id: 'sidebar.left.toggle' as never,
      label: 'Toggle Left',
      aliases: [],
      binding: null,
      keys: ['⌘', '\\'],
      aria: 'Meta+Backslash',
      modified: false,
      conflicts: [],
      issue: null,
    }, {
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
        useLeftCollapsed={useLeftCollapsed}
        useExpanded={useExpanded}
        useShortcuts={selector => selector(shortcuts)}
        toggleLeftSidebar={toggleLeftSidebar}
        toggleSidebar={toggleSidebar}
        renderSlot={name => name === 'sidebar.right.chrome.leading' ? <span data-testid="leading-trigger" /> : null}
        t={key => key}
      />,
    )

    expect(view.getByTestId('leading-trigger')).toBeTruthy()
    const leftButton = view.container.querySelector<HTMLButtonElement>('[data-sidebar-left-toggle]')
    const button = view.container.querySelector<HTMLButtonElement>('[data-sidebar-right-toggle]')
    if (leftButton === null || button === null) throw new Error('expected sidebar chrome toggles')
    expect(leftButton.getAttribute('aria-pressed')).toBe('true')
    expect(leftButton.getAttribute('data-active')).toBe('true')
    expect(leftButton.getAttribute('aria-label')).toBe('chrome.leftCollapse')
    expect(leftButton.getAttribute('aria-keyshortcuts')).toBe('Meta+Backslash')
    expect(button.getAttribute('aria-pressed')).toBe('false')
    expect(button.getAttribute('aria-label')).toBe('chrome.expandAria')
    expect(button.getAttribute('aria-keyshortcuts')).toBe('Alt+Meta+B')

    act(() => { fireEvent.click(leftButton) })
    expect(toggleLeftSidebar).toHaveBeenCalledOnce()
    expect(view.container.querySelector('[data-sidebar-left-toggle]')).toBe(leftButton)
    expect(leftButton.getAttribute('aria-pressed')).toBe('false')
    expect(leftButton.getAttribute('aria-label')).toBe('chrome.leftExpand')

    act(() => { fireEvent.click(button) })
    expect(toggleSidebar).toHaveBeenCalledOnce()
    // Same DOM element survives open/close transitions without remounting or moving.
    expect(view.container.querySelector('[data-sidebar-right-toggle]')).toBe(button)
    expect(button.getAttribute('aria-pressed')).toBe('true')
    expect(button.getAttribute('data-active')).toBe('true')
    expect(button.getAttribute('aria-label')).toBe('chrome.collapseAria')

    cleanup()
  })
})
