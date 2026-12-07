// @vitest-environment jsdom
/** Invariant top-right chrome cluster: fixed toggle state, active glyph switch, and leading slot. */
import { describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { useSyncExternalStore } from 'react'
import { createSnapshotStore } from '@moonweaveai/cantilune-client-store'
import type { ShortcutCatalogEntry } from '@moonweaveai/cantilune-client-shortcuts/client'
import type { GlobalStandardProps } from '@moonweaveai/cantilune-client-ui-slots'
import { allowAllAccess } from '@moonweaveai/cantilune-client-test-runtime'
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
    expect(button.getAttribute('aria-pressed')).toBe('false')
    expect(button.getAttribute('aria-label')).toBe('chrome.expandAria')
    expect(button.getAttribute('aria-keyshortcuts')).toBe('Alt+Meta+B')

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
