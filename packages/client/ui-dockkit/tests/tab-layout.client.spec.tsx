// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { TabLayout } from '../src/components/TabLayout.tsx'
import { TabStrip } from '../src/components/TabPanel.tsx'
import { DockLayout } from '../src/components/DockSurface.tsx'
import { DockController } from '../src/engine/controller.ts'
import { dockPaneIds, getNode, getPane } from '../src/engine/tree.ts'
import type { PaneCallbacks } from '../src/components/render.ts'
import type { TabId } from '../src/contract/types.ts'
import { followPointer } from '../src/components/pointer.ts'
import { seededController, TEST_LABELS } from './fixtures.client.ts'

afterEach(() => { cleanup(); vi.restoreAllMocks() })

function mounted(controller = seededController(), options: Partial<ComponentProps<typeof TabLayout>> = {}) {
  const callbacks: PaneCallbacks = {
    onFocusTab: (id) => { controller.focusTab(id); redraw() },
    onFocusPane: (id) => { controller.focusPane(id); redraw() },
    onSplitPane: vi.fn(), onAddTab: vi.fn(), onCloseTab: vi.fn(), onMoveTab: vi.fn(), onTabPressed: vi.fn(), onDividerPressed: vi.fn(),
    splitBlock: () => undefined, canAddTab: () => true,
    dropTarget: undefined, draggingTabId: undefined, labels: TEST_LABELS,
    renderTab: tab => <input data-body={tab.id} defaultValue={tab.title} />,
    renderTabTitle: undefined, renderTabMenuItems: undefined,
    idPrefix: 'spec-', panelPerTab: true, chrome: undefined,
  }
  const props = () => ({ state: controller.getSnapshot().state, callbacks, intents: controller, preview: undefined, ...options })
  // The strip and the bodies, as the surface composes them.
  const layout = () => <>
    <TabStrip state={controller.getSnapshot().state} callbacks={callbacks} maximized={options.maximizedPane !== undefined}
      dormant={!controller.getSnapshot().state.expanded || options.active === false} />
    <TabLayout {...props()} />
  </>
  const view = render(layout())
  function redraw(next: typeof options = {}) {
    options = { ...options, ...next }
    view.rerender(layout())
  }
  const node = (selector: string): HTMLElement => {
    const element = view.container.querySelector<HTMLElement>(selector)
    if (element === null) throw new Error(`missing ${selector}`)
    return element
  }
  return { controller, view, redraw, callbacks, node, body: (id: TabId) => node(`[data-body="${id}"]`) }
}

it('retains visited bodies and hands keyboard focus to the newly selected strip', () => {
  const controller = seededController()
  controller.setExpanded(true)
  const first = getPane(controller.getSnapshot().state, controller.getSnapshot().state.rootId).tabs[0]!
  const second = controller.openContent({ kind: 'file', contentId: 'file:b', title: 'B' })
  controller.focusTab(first)
  const h = mounted(controller, { keepMounted: () => true })
  const original = h.body(first)
  expect(h.view.container.querySelector(`[data-body="${second}"]`)).toBeNull()
  const chip = h.node(`[data-dockkit-tab="${second}"]`)
  chip.focus()
  fireEvent.click(chip)
  expect(document.activeElement).toBe(h.node(`[data-dockkit-tab="${second}"]`))
  expect(h.body(first)).toBe(original)
  expect(original.closest('[data-dockkit-host]')).toHaveProperty('hidden', true)
  fireEvent.click(h.node(`[data-dockkit-tab="${second}"]`))
  const body = h.body(second)
  body.focus()
  h.redraw({ active: false })
  expect(body.closest('[data-dockkit-content]')).toHaveProperty('inert', true)
  expect(document.activeElement).not.toBe(body)
  fireEvent.focus(body)
  h.redraw({ active: true })
  expect(h.body(second)).toBe(body)
  expect(body.closest('[data-dockkit-content]')).toHaveProperty('inert', false)
  act(() => { controller.setExpanded(false); h.redraw() })
  expect(h.body(second)).toBe(body)
})

it('keeps body ancestors through pane moves, floating, raising and docking', () => {
  const controller = seededController()
  controller.setExpanded(true)
  const tab = controller.openContent({ kind: 'file', contentId: 'file:a', title: 'A' })
  const h = mounted(controller, { keepMounted: () => true })
  const body = h.body(tab)
  const host = body.closest('[data-dockkit-host]')!
  act(() => { controller.splitPane(); h.redraw() })
  expect(h.view.container.querySelectorAll('[data-dockkit-pane]')).toHaveLength(2)
  const state = controller.getSnapshot().state
  const split = getNode(state, state.rootId)
  if (split.kind !== 'split') throw new Error('expected a split')
  h.redraw({ preview: { splitId: split.id, sizes: [0.3, 0.7] } })
  expect(h.node('[data-dockkit-split]').style.gridTemplateColumns).toContain('0.3fr')
  fireEvent.pointerDown(h.node('[data-dockkit-divider]'), { button: 0, pointerId: 1 })
  expect(h.callbacks.onDividerPressed).toHaveBeenCalledOnce()
  h.redraw({ preview: undefined })
  const secondPane = getPane(state, split.children[1]!).id
  fireEvent.click(h.node(`[data-dockkit-tab="${tab}"]`))
  expect(controller.getSnapshot().state.activePaneId).toBe(split.children[0])
  act(() => { controller.focusPane(secondPane); h.redraw() })
  fireEvent.focus(body)
  expect(controller.getSnapshot().state.activePaneId).toBe(split.children[0])
  act(() => { controller.focusPane(secondPane); h.redraw() })
  fireEvent.pointerDown(h.node(`[data-dockkit-content="${tab}"]`), { button: 0, pointerId: 1 })
  fireEvent.click(body)
  fireEvent.focus(body)
  expect(controller.getSnapshot().state.activePaneId).toBe(getPane(state, split.children[0]!).id)
  act(() => { controller.placeTab(tab, secondPane, 0); h.redraw() })
  expect(h.body(tab)).toBe(body)
  expect(body.closest('[data-dockkit-host]')).toBe(host)
  act(() => { controller.floatTab(tab); h.redraw() })
  const floating = controller.getSnapshot().state.floats[0]!
  expect(body.closest('[data-dockkit-host]')).toBe(host)
  expect(host.getAttribute('data-dockkit-host')).toBe('float')
  act(() => { controller.setExpanded(false); h.redraw() })
  expect(body.closest('[data-dockkit-content]')?.getAttribute('aria-hidden')).toBeNull()
  fireEvent.pointerDown(h.node(`[data-dockkit-float="${floating}"]`), { pointerId: 1, button: 0 })
  fireEvent.click(h.node(`[data-dockkit-float="${floating}"]`))
  fireEvent.focus(body)
  const resize = h.node('[data-dockkit-float-resize]')
  fireEvent.pointerDown(resize, { pointerId: 2, button: 0, clientX: 500, clientY: 400 })
  fireEvent.pointerMove(window, { pointerId: 2, clientX: 540, clientY: 440 })
  fireEvent.pointerUp(window, { pointerId: 2, clientX: 540, clientY: 440 })
  act(() => { h.redraw(); controller.unfloatPane(floating); h.redraw() })
  expect(h.body(tab)).toBe(body)
  expect(body.closest('[data-dockkit-host]')).toBe(host)
})

it('unmounts unretained bodies and restores focus to their replacement strip', () => {
  const controller = seededController()
  controller.setExpanded(true)
  const first = getPane(controller.getSnapshot().state, controller.getSnapshot().state.rootId).tabs[0]!
  const second = controller.openContent({ kind: 'file', contentId: 'file:b', title: 'B' })
  controller.focusTab(first)
  const h = mounted(controller)
  const original = h.body(first)
  fireEvent.click(h.node(`[data-dockkit-tab="${second}"]`))
  expect(original.isConnected).toBe(false)
  h.redraw({ active: false })
  expect(h.view.container.querySelector('[data-body]')).toBeNull()
  h.redraw({ active: true })
  const focus = vi.spyOn(HTMLElement.prototype, 'focus')
  fireEvent.click(h.node(`[data-dockkit-tab="${first}"]`))
  expect(focus).toHaveBeenCalled()
})

it.for(['new-control', 'origin-control', 'document', 'no-focus'] as const)('transfers tab focus without overriding a new owner: %s', (kind, test) => {
  const controller = seededController()
  controller.setExpanded(true)
  const first = getPane(controller.getSnapshot().state, controller.getSnapshot().state.rootId).tabs[0]!
  const second = controller.openContent({ kind: 'file', contentId: 'file:b', title: 'B' })
  controller.focusTab(first)
  const h = mounted(controller)
  const control = document.createElement('button')
  document.body.append(control)
  test.onTestFinished(() => { control.remove() })
  if (kind === 'origin-control') control.focus()
  vi.spyOn(h.callbacks, 'onFocusTab').mockImplementation((id) => {
    if (kind === 'new-control') control.focus()
    if (kind === 'document' || kind === 'no-focus') {
      vi.spyOn(document, 'activeElement', 'get').mockReturnValue(kind === 'document' ? document.documentElement : null)
    }
    controller.focusTab(id)
    h.redraw()
  })
  const focus = vi.spyOn(HTMLElement.prototype, 'focus')
  fireEvent.click(h.node(`[data-dockkit-tab="${second}"]`))
  if (kind === 'new-control') expect(document.activeElement).toBe(control)
  else expect(focus).toHaveBeenCalledWith({ preventScroll: true })
})

it('does not require a docked strip when a selected tab becomes floating in the same update', () => {
  const controller = seededController()
  controller.setExpanded(true)
  const first = getPane(controller.getSnapshot().state, controller.getSnapshot().state.rootId).tabs[0]!
  const second = controller.openContent({ kind: 'file', contentId: 'file:b', title: 'B' })
  controller.focusTab(first)
  const h = mounted(controller)
  vi.spyOn(h.callbacks, 'onFocusTab').mockImplementation((id) => {
    controller.focusTab(id)
    controller.floatTab(id)
    h.redraw()
  })
  fireEvent.click(h.node(`[data-dockkit-tab="${second}"]`))
  expect(h.node(`[data-dockkit-content="${second}"]`).hasAttribute('data-dockkit-float')).toBe(true)
})

it('renders an empty pane and rejects unsupported docked trees', () => {
  const controller = new DockController()
  controller.setExpanded(true)
  const h = mounted(controller)
  expect(h.node('[data-dockkit-empty]')).toBeDefined()
  controller.openContent({ kind: 'file', contentId: 'file:a', title: 'A' })
  controller.splitPane()
  const state = controller.getSnapshot().state
  const root = getNode(state, state.rootId)
  if (root.kind !== 'split') throw new Error('expected a split')
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const suppress = (event: ErrorEvent): void => {
    if (event.error instanceof Error && event.error.message === 'DockLayout requires one pane or two horizontally split panes') {
      event.preventDefault()
    }
  }
  window.addEventListener('error', suppress)
  try {
    expect(() =>{  h.redraw({ state: { ...state, nodes: { ...state.nodes, [root.id]: { ...root, axis: 'column' } } } }) })
      .toThrow('two horizontally split panes')
  } finally {
    window.removeEventListener('error', suppress)
  }
})

it('keeps a superseding gesture marker when an older follower detaches', () => {
  const element = document.createElement('div')
  const followers = { move: vi.fn(), up: vi.fn(), cancel: vi.fn() }
  const first = followPointer(element, 1, followers)
  const second = followPointer(element, 2, followers)
  first()
  expect(element.dataset.dockkitPointer).toBe('2')
  expect(element.ownerDocument.documentElement.dataset.dockkitGestures).toBe('1')
  second()
  expect(element.dataset.dockkitPointer).toBeUndefined()
  expect(element.ownerDocument.documentElement.dataset.dockkitGestures).toBeUndefined()
})

it('stacks the panes and resizes them from the keyboard along the stacked axis', () => {
  const controller = seededController()
  controller.setExpanded(true)
  controller.splitPane()
  const h = mounted(controller, { stacked: true })
  const divider = h.node('[role="separator"]')
  expect(divider.getAttribute('aria-orientation')).toBe('horizontal')
  expect(h.node('[data-dockkit-split]').style.gridTemplateRows).toContain('0px')
  vi.spyOn(divider.parentElement!, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 400, 320))
  const sizes = (): readonly number[] => {
    const state = controller.getSnapshot().state
    const root = getNode(state, state.rootId)
    return root.kind === 'split' ? root.sizes : []
  }
  fireEvent.keyDown(divider, { key: 'ArrowDown' })
  expect(sizes()[0]).toBeCloseTo(0.55)
  act(() => { h.redraw() })
  fireEvent.keyDown(divider, { key: 'ArrowLeft' })
  expect(sizes()[0]).toBeCloseTo(0.55)
  fireEvent.keyDown(divider, { key: 'ArrowUp' })
  expect(sizes()[0]).toBeCloseTo(0.5)
  fireEvent.keyDown(divider, { key: 'ArrowDown' })
  fireEvent.keyDown(divider, { key: 'Enter' })
  expect(sizes()[0]).toBeCloseTo(0.5)
})

it('resizes side by side panes with Left and Right, reports the share, and evens them out on a double click', () => {
  const controller = seededController()
  controller.setExpanded(true)
  controller.splitPane()
  const h = mounted(controller)
  const divider = h.node('[role="separator"]')
  vi.spyOn(divider.parentElement!, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 320, 600))
  const press = (key: string): string | null => {
    fireEvent.keyDown(divider, { key })
    act(() => { h.redraw() })
    return divider.getAttribute('aria-valuenow')
  }
  expect(press('ArrowRight')).toBe('55')
  expect(press('ArrowLeft')).toBe('50')
  expect(press('ArrowUp')).toBe('50')
  expect(press('ArrowLeft')).toBe('45')
  fireEvent.doubleClick(divider)
  act(() => { h.redraw() })
  expect(divider.getAttribute('aria-valuenow')).toBe('50')
})

it('keeps the one strip inert and unfocused while the docked area is collapsed or off screen', () => {
  const controller = seededController()
  controller.setExpanded(true)
  const h = mounted(controller)
  const strip = h.node('[data-dockkit-strip]')
  const chip = h.node('[data-dockkit-tab]')
  chip.focus()
  h.redraw({ active: false })
  expect(strip.inert).toBe(true)
  expect(strip.hasAttribute('data-dockkit-strip-dormant')).toBe(true)
  expect(document.activeElement).not.toBe(chip)
  h.redraw({ active: true })
  expect(strip.inert).toBe(false)
  act(() => { controller.setExpanded(false); h.redraw() })
  expect(strip.inert).toBe(true)
})

it('links each tab to the panel holding its own body and marks the focused pane of two', () => {
  const controller = seededController()
  controller.setExpanded(true)
  controller.splitPane()
  const h = mounted(controller)
  const chips = [...h.view.container.querySelectorAll('[role="tab"]')]
  expect(chips).toHaveLength(2)
  for (const chip of chips) {
    const panel = h.node(`[id="${chip.getAttribute('aria-controls')!}"]`)
    expect(panel.getAttribute('role')).toBe('tabpanel')
    expect(panel.getAttribute('aria-labelledby')).toBe(chip.id)
  }
  const marked = () => [...h.view.container.querySelectorAll('[data-dockkit-pane-marked]')]
    .map(element => element.getAttribute('data-dockkit-pane'))
  expect(marked()).toEqual([controller.getSnapshot().state.activePaneId])
  h.redraw({ maximizedPane: controller.getSnapshot().state.activePaneId })
  expect(marked()).toEqual([])
  expect(h.view.container.querySelector('[data-dockkit-tab-shown]')).toBeNull()
})

it('never marks a floating panel, whose own position the mark would override', () => {
  const controller = seededController()
  controller.setExpanded(true)
  const file = controller.openContent({ kind: 'file', contentId: 'file:b', title: 'B' })
  controller.splitPane()
  controller.floatTab(file)
  const h = mounted(controller)
  const { state } = controller.getSnapshot()
  expect(state.floats).toEqual([state.activePaneId])
  const float = h.node(`[data-dockkit-float="${state.activePaneId}"]`)
  expect(dockPaneIds(state)).toHaveLength(2)
  expect(float.hasAttribute('data-dockkit-pane-marked')).toBe(false)
})

it('brings the covered pane forward when a maximized layout focuses its tab', () => {
  const controller = seededController()
  controller.setExpanded(true)
  controller.splitPane()
  const state = controller.getSnapshot().state
  const [first, second] = dockPaneIds(state)
  if (first === undefined || second === undefined) throw new Error('expected two docked panes')
  const surface = () => (
    <DockLayout state={controller.getSnapshot().state} canSplit intents={controller} labels={TEST_LABELS}
      renderTab={() => null} maximizedPane={second} />
  )
  const view = render(surface())
  const shownPane = () => view.container.querySelector('[data-dockkit-host]:not([hidden]) [data-dockkit-pane]')?.getAttribute('data-dockkit-pane')
  expect(shownPane()).toBe(second)
  fireEvent.click(view.container.querySelector(`[data-dockkit-tab="${getPane(state, first).activeTabId}"]`)!)
  view.rerender(surface())
  expect(shownPane()).toBe(first)
})
