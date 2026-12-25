// @vitest-environment jsdom
/** Add menu: tool order, split list, maximize and arrow keys. */
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ShortcutCatalogEntry } from '@moonweaveai/orsus-client-shortcuts/client'
import { AddMenu, type AddMenuProps } from '../src/client/shell/AddMenu.tsx'
import type { SidebarRightTabDefinition } from '../src/client/tab-registry.ts'
import { en } from '../src/client/locales.ts'

afterEach(cleanup)

const type = (kind: string, order: number): SidebarRightTabDefinition =>
  ({ id: kind, kind, title: () => kind, guide: [{ id: kind, order, title: () => kind }] })

function mount(overrides: Partial<AddMenuProps> = {}) {
  const open = vi.fn()
  const toggleMaximized = vi.fn()
  const props = {
    types: [type('jobs', 1), type('files', 2), type('browser', 3)],
    shortcuts: [],
    blocked: undefined,
    maximized: undefined,
    open,
    toggleMaximized,
    toolWindow: undefined,
    t: (key: string) => (en as Record<string, string>)[key] ?? key,
    ...overrides,
  } as AddMenuProps
  const view = render(<AddMenu {...props} />)
  const item = (selector: string) => view.container.querySelector<HTMLButtonElement>(selector)
  const kinds = () => [...view.container.querySelectorAll('[data-sidebar-right-add]')].map(node => node.getAttribute('data-sidebar-right-add'))
  return { view, item, kinds, open, toggleMaximized }
}

describe('AddMenu', () => {
  it('lists New tab, the numbered tools in digit order, then the others', () => {
    const { item, kinds, open } = mount()
    expect(kinds()).toEqual(['guide', 'browser', 'files', 'jobs'])
    fireEvent.click(item('[data-sidebar-right-add="files"]')!)
    expect(open).toHaveBeenCalledWith('files', false)
    fireEvent.click(item('[data-sidebar-right-add="browser"]')!, { shiftKey: true })
    expect(open).toHaveBeenCalledWith('browser', true)
  })

  it('opens the tool list for a split, and disables it when the pane is too narrow', () => {
    const { item, open } = mount()
    fireEvent.click(item('[data-sidebar-right-add-split]')!)
    fireEvent.click(item('[data-sidebar-right-add="files"]')!)
    expect(open).toHaveBeenCalledWith('files', true)
    cleanup()
    expect(mount({ blocked: 'width' }).item('[data-sidebar-right-add-split]')!.disabled).toBe(true)
  })

  it('offers maximize only with two panes and moves focus with the arrows', async () => {
    expect(mount().item('[data-sidebar-right-add-maximize]')).toBeNull()
    cleanup()
    const { item, toggleMaximized } = mount({ maximized: false })
    fireEvent.click(item('[data-sidebar-right-add-maximize]')!)
    expect(toggleMaximized).toHaveBeenCalled()
    await waitFor(() => { expect(document.activeElement).toBe(item('[data-sidebar-right-add="guide"]')) })
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(item('[data-sidebar-right-add="browser"]'))
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowUp' })
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowUp' })
    expect(document.activeElement).toBe(item('[data-sidebar-right-add-maximize]'))
    expect(fireEvent.keyDown(document.activeElement!, { key: 'a' })).toBe(true)
    expect(document.activeElement).toBe(item('[data-sidebar-right-add-maximize]'))
    cleanup()
    expect(mount({ maximized: true }).item('[data-sidebar-right-add-maximize]')!.textContent).toBe(en['menu.restore'])
  })

  it('shows a tool\'s keys, and leaves the split list with Back', () => {
    const shortcut = (id: string, keys: readonly string[], aria?: string): ShortcutCatalogEntry =>
      Object.assign(Object.create(null) as ShortcutCatalogEntry, { id, keys, aria })
    const { item, view } = mount({ shortcuts: [
      shortcut('pane.open.files', ['Ctrl', 'Alt', '3'], 'Control+Alt+3'),
      shortcut('pane.open.browser', []),
    ] })
    expect(item('[data-sidebar-right-add="files"]')!.getAttribute('aria-keyshortcuts')).toBe('Control+Alt+3')
    expect([...view.container.querySelectorAll('kbd')].map(key => key.textContent)).toEqual(['CtrlAlt3'])
    fireEvent.click(item('[data-sidebar-right-add-split]')!)
    expect(view.container.querySelector('kbd')).toBeNull()
    expect(item('[data-sidebar-right-add-split]')).toBeNull()
    fireEvent.click(view.getByRole('menuitem', { name: en['menu.split'] }))
    expect(item('[data-sidebar-right-add-split]')).not.toBeNull()
  })
})

describe('AddMenu window item', () => {
  it('moves a separable tool to its own window and back, and offers nothing for other tools', () => {
    expect(mount().item('[data-sidebar-right-add-window]')).toBeNull()
    cleanup()
    const toggle = vi.fn()
    const { item } = mount({ toolWindow: { open: false, toggle } })
    expect(item('[data-sidebar-right-add-window]')!.textContent).toBe(en['menu.window'])
    fireEvent.click(item('[data-sidebar-right-add-window]')!)
    expect(toggle).toHaveBeenCalledOnce()
    cleanup()
    expect(mount({ toolWindow: { open: true, toggle } }).item('[data-sidebar-right-add-window]')!.textContent).toBe(en['menu.windowReturn'])
  })
})
