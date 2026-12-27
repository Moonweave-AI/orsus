// @vitest-environment jsdom
/**
 * Component-level behaviour of the kit's React surface, driven by props alone:
 * no cordis, no slot registry, no scaffold. These assert what a user sees and
 * which settled intent each gesture reports — the layout maths itself is covered
 * by the engine suites.
 *
 * jsdom lays nothing out, so the gesture specs hand the surface a layout: panes
 * of one width side by side, each 600px tall, under one 36px strip of 100px chips.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import type { DockIntents } from '../src/contract/adapter.ts'
import type { LayoutState, PaneId, TabId, TabRecord } from '../src/contract/types.ts'
import { DockController } from '../src/engine/controller.ts'
import { applyOp } from '../src/engine/operations.ts'
import { FLOAT_DEFAULT_SIZE, FLOAT_MIN_SIZE } from '../src/engine/constraints.ts'
import { floatRectAt } from '../src/engine/geometry.ts'
import { DockSurface, type DockSurfaceProps } from '../src/components/DockSurface.tsx'
import type { TabMenuExtras } from '../src/contract/adapter.ts'
import { FloatLayer } from '../src/components/FloatLayer.tsx'
import { TabTitle } from '../src/components/TabTitle.tsx'
import { dockPaneIds, getPane } from '../src/engine/tree.ts'
import { TEST_LABELS, asPane, asTab, fileTab, seededController } from './fixtures.client.ts'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

/** Every intent as a spy, so a spec can assert exactly which one fired. */
function spyIntents(): DockIntents & Record<keyof DockIntents, ReturnType<typeof vi.fn>> {
  return {
    focusTab: vi.fn(),
    focusPane: vi.fn(),
    splitPane: vi.fn(),
    addTab: vi.fn(),
    closeTab: vi.fn(),
    duplicateTab: vi.fn(),
    floatTab: vi.fn(),
    unfloatPane: vi.fn(),
    placeTab: vi.fn(),
    dropTab: vi.fn(),
    moveFloat: vi.fn(),
    resizeFloat: vi.fn(),
    resizeSplit: vi.fn(),
  } as DockIntents & Record<keyof DockIntents, ReturnType<typeof vi.fn>>
}

/** Render the docked surface over a controller's current layout. */
function renderSurface(
  controller: DockController,
  intents: DockIntents,
  canSplit = true,
  renderTabMenuItems?: TabMenuExtras,
  options: Pick<DockSurfaceProps, 'dropZones' | 'minPaneFraction' | 'onTabDoubleClick' | 'renderAddMenu' | 'stackBelow'> = {},
) {
  const snapshot = controller.getSnapshot()
  return render(
    <DockSurface
      {...options}
      state={snapshot.state}
      canSplit={canSplit}
      intents={intents}
      labels={TEST_LABELS}
      renderTab={tab => <p data-testid="body">{tab.contentId}</p>}
      {...renderTabMenuItems === undefined ? {} : { renderTabMenuItems }}
    />,
  )
}

const box = (x: number, y: number, width: number, height: number): DOMRect =>
  ({ x, y, width, height, top: y, left: x, right: x + width, bottom: y + height, toJSON: () => ({}) })

/** Height every laid-out pane takes. */
const PANE_HEIGHT = 600

/** Width of one laid-out chip. */
const CHIP_WIDTH = 100

/**
 * Lay the surface out: `panes` in visual order, each `paneWidth` wide, side by
 * side from the origin, under one strip 36px tall spanning them all. Its chips
 * are 100px wide from its left edge and its fixed controls take 104px. Dividers
 * are 4px wide; the surface and every split container span every pane, except
 * the split containers `splits` gives their own box.
 */
function layOut(panes: readonly PaneId[], paneWidth: number, splits: Readonly<Record<string, DOMRect>> = {}): void {
  const width = panes.length * paneWidth
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.hasAttribute('data-dockkit-split')) {
      return splits[this.getAttribute('data-dockkit-split') ?? ''] ?? box(0, 0, width, PANE_HEIGHT)
    }
    if (this.hasAttribute('data-dockkit-surface')) return box(0, 0, width, PANE_HEIGHT)
    if (this.hasAttribute('data-dockkit-divider')) return box(0, 0, 4, PANE_HEIGHT)
    if (this.hasAttribute('data-dockkit-strip')) return box(0, 0, width, 36)
    if (this.hasAttribute('data-dockkit-strip-tabs')) return box(0, 0, width - 104, 34)
    if (this.hasAttribute('data-dockkit-tab')) {
      const chips = [...document.querySelectorAll('[data-dockkit-tab]')]
      return box(1 + chips.indexOf(this) * CHIP_WIDTH, 1, CHIP_WIDTH, 34)
    }
    const index = panes.indexOf(asPane(this.dataset.dockkitPane ?? ''))
    return index < 0 ? box(0, 0, 0, 0) : box(index * paneWidth, 0, paneWidth, PANE_HEIGHT)
  })
}

/** The chip of a pane's visible tab. */
function visibleChip(state: LayoutState, paneId: PaneId): Element {
  const chip = document.querySelector(`[data-dockkit-tab="${getPane(state, paneId).activeTabId}"]`)
  if (chip === null) throw new Error(`expected the visible chip of ${paneId}`)
  return chip
}

/** Press `element` at a point and move to another, releasing there unless told not to. */
function drag(element: Element, from: readonly [number, number], to: readonly [number, number], release = true): void {
  fireEvent.pointerDown(element, { clientX: from[0], clientY: from[1], pointerId: 7, button: 0 })
  fireEvent.pointerMove(window, { pointerId: 7, clientX: to[0], clientY: to[1] })
  if (release) fireEvent.pointerUp(window, { pointerId: 7, clientX: to[0], clientY: to[1] })
}

/** Two seeded docked panes, the first also holding a content tab, with the layout state on a spied intent set. */
function twoPanes(
  paneWidth = 420,
  canSplit = true,
  options: Pick<DockSurfaceProps, 'dropZones' | 'minPaneFraction' | 'stackBelow'> = {},
): {
  intents: ReturnType<typeof spyIntents>
  first: PaneId
  second: PaneId
  seedTabId: TabId
  fileTabId: TabId
  chip: (tabId: TabId) => HTMLElement
  unmount: () => void
} {
  const controller = seededController()
  controller.setExpanded(true)
  controller.splitPane()
  const [first, second] = dockPaneIds(controller.getSnapshot().state)
  if (first === undefined || second === undefined) throw new Error('expected two docked panes')
  const fileTabId = controller.openContent({
    contentId: 'orsus-resource://file/session/s/a.txt', title: 'a.txt', kind: 'file', paneId: first,
  })
  const seedTabId = getPane(controller.getSnapshot().state, first).tabs[0]
  if (seedTabId === undefined) throw new Error('expected the seeded tab')
  layOut([first, second], paneWidth)
  const intents = spyIntents()
  const { unmount } = renderSurface(controller, intents, canSplit, undefined, options)
  const chip = (tabId: TabId): HTMLElement => {
    const element = document.querySelector<HTMLElement>(`[data-dockkit-tab="${tabId}"]`)
    if (element === null) throw new Error(`no chip for ${tabId}`)
    return element
  }
  return { intents, first, second, seedTabId, fileTabId, chip, unmount }
}

/** The chip the layout puts second in the first pane: pressed at its centre. */
const FILE_CHIP: readonly [number, number] = [151, 18]

/** Which gesture intents fired, in order. */
function gestureIntents(intents: ReturnType<typeof spyIntents>): string[] {
  return (['placeTab', 'dropTab', 'floatTab', 'resizeSplit'] as const).filter(name => intents[name].mock.calls.length > 0)
}

describe('DockSurface', () => {
  it('renders each pane with its tabs and the active tab body', () => {
    const controller = seededController()
    controller.openContent({ contentId: 'orsus-resource://file/session/s/a.txt', title: 'a.txt', kind: 'file' })
    renderSurface(controller, spyIntents())

    // The chip's text is its title alone: the close control is an icon.
    expect(screen.getAllByRole('tab').map(tab => tab.textContent)).toEqual(['Start', 'a.txt'])
    expect(screen.getByTestId('body').textContent).toBe('orsus-resource://file/session/s/a.txt')
    expect(screen.getByRole('tab', { name: /a\.txt/u }).getAttribute('aria-selected')).toBe('true')
  })

  it('claims the window drag row while every pane is docked', () => {
    const controller = seededController()
    controller.setExpanded(true)
    controller.splitPane()
    renderSurface(controller, spyIntents())
    expect(document.querySelector('[data-dockkit-strip]')?.hasAttribute('data-window-drag')).toBe(true)
  })

  it('withdraws the window drag claim while a pane floats', () => {
    const controller = seededController()
    controller.setExpanded(true)
    controller.splitPane()
    const [first] = dockPaneIds(controller.getSnapshot().state)
    if (first === undefined) throw new Error('expected a docked pane')
    controller.floatTab(getPane(controller.getSnapshot().state, first).tabs[0]!)

    renderSurface(controller, spyIntents())
    // A float can sort before this row in the document, where the row's drag box would
    // override the floating pane's own subtraction.
    expect(document.querySelector('[data-dockkit-strip]')?.hasAttribute('data-window-drag')).toBe(false)
  })

  it('shows the empty-pane label when a pane holds nothing', () => {
    const controller = new DockController()
    renderSurface(controller, spyIntents())
    expect(screen.getByText(TEST_LABELS.emptyPane)).toBeDefined()
  })

  it('reports one focus intent when a tab is clicked, not when it is pressed, and none for the pane', () => {
    const controller = seededController()
    controller.openContent({ contentId: 'orsus-resource://file/session/s/a.txt', title: 'a.txt', kind: 'file' })
    const intents = spyIntents()
    renderSurface(controller, intents)
    const tab = screen.getByRole('tab', { name: /Start/u })

    fireEvent.pointerDown(tab)
    expect(intents.focusTab).not.toHaveBeenCalled()
    fireEvent.click(tab)
    const seeded = Object.values(controller.getSnapshot().state.tabs)[0]
    expect(intents.focusTab).toHaveBeenCalledTimes(1)
    expect(intents.focusTab).toHaveBeenCalledWith(seeded?.id)
    // The tab's own operation decides the active pane; the pane records nothing of its own.
    expect(intents.focusPane).not.toHaveBeenCalled()
  })

  it('records nothing for a click on the active pane\'s selected chip, but selects that chip in another pane', () => {
    const controller = seededController()
    controller.setExpanded(true)
    controller.splitPane()
    const state = controller.getSnapshot().state
    const [first, second] = dockPaneIds(state)
    if (first === undefined || second === undefined) throw new Error('expected two docked panes')
    expect(state.activePaneId).toBe(second)
    const intents = spyIntents()
    renderSurface(controller, intents)
    fireEvent.click(visibleChip(state, second))
    expect(intents.focusTab).not.toHaveBeenCalled()
    fireEvent.click(visibleChip(state, first))
    expect(intents.focusTab).toHaveBeenCalledWith(getPane(state, first).activeTabId)
    expect(intents.focusPane).not.toHaveBeenCalled()
  })

  it('focuses a pane when its body is clicked, unless it is the active pane already', () => {
    const controller = seededController()
    controller.setExpanded(true)
    controller.splitPane()
    const state = controller.getSnapshot().state
    const [first, second] = dockPaneIds(state)
    if (first === undefined || second === undefined) throw new Error('expected two docked panes')
    expect(state.activePaneId).toBe(second)
    const intents = spyIntents()
    renderSurface(controller, intents)
    const body = (paneId: PaneId): Element => {
      const element = document.querySelector(`[data-dockkit-pane="${paneId}"] [data-testid="body"]`)
      if (element === null) throw new Error(`expected a body in ${paneId}`)
      return element
    }
    // The active pane: nothing would change, so nothing is recorded.
    fireEvent.click(body(second))
    fireEvent.click(document.querySelector('[data-dockkit-strip]')!)
    expect(intents.focusPane).not.toHaveBeenCalled()
    fireEvent.click(body(first))
    expect(intents.focusPane).toHaveBeenCalledExactlyOnceWith(first)
    expect(intents.focusTab).not.toHaveBeenCalled()
  })

  it('reports a split intent from the pane control, and disables it when the budget is spent', () => {
    const controller = seededController()
    const intents = spyIntents()
    const { unmount } = renderSurface(controller, intents)
    fireEvent.click(screen.getByRole('button', { name: TEST_LABELS.splitPane }))
    expect(intents.splitPane).toHaveBeenCalledWith(controller.getSnapshot().state.rootId)
    expect(intents.focusPane).not.toHaveBeenCalled()
    unmount()

    renderSurface(controller, intents, false)
    const disabled = screen.getByRole('button', { name: TEST_LABELS.splitPane })
    expect(disabled.hasAttribute('disabled')).toBe(true)
    expect(disabled.parentElement?.getAttribute('aria-label')).toBe(TEST_LABELS.splitPaneDisabled)
    expect(disabled.getAttribute('data-dockkit-split-blocked')).toBe('budget')
  })

  it('names the enabled split control through the shared tooltip, not a native title', () => {
    vi.useFakeTimers()
    try {
      renderSurface(seededController(), spyIntents())
      const button = screen.getByRole('button', { name: TEST_LABELS.splitPane })
      expect(button.hasAttribute('title')).toBe(false)
      fireEvent.mouseEnter(button)
      act(() => { vi.advanceTimersByTime(500) })
      expect(screen.getByRole('tooltip').textContent).toBe(TEST_LABELS.splitPane)
      fireEvent.mouseLeave(button)
      expect(screen.queryByRole('tooltip')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('hides blocked split controls when opted in and restores them when capacity returns', () => {
    const controller = seededController()
    controller.splitPane()
    const state = controller.getSnapshot().state
    layOut(dockPaneIds(state), 520)
    const intents = spyIntents()
    const props: DockSurfaceProps = {
      state, canSplit: false, hideSplitWhenBlocked: true, intents, labels: TEST_LABELS, renderTab: tab => <p>{tab.title}</p>,
    }
    const view = render(<DockSurface {...props} />)
    expect(screen.queryByRole('button', { name: TEST_LABELS.splitPane })).toBeNull()
    expect(view.container.querySelectorAll('[data-dockkit-split-button]')).toHaveLength(0)
    expect(view.container.querySelectorAll('[data-dockkit-pane]')).toHaveLength(2)

    view.rerender(<DockSurface {...props} canSplit />)
    const button = screen.getByRole('button', { name: TEST_LABELS.splitPane })
    expect(button.hasAttribute('disabled')).toBe(false)
    fireEvent.click(button)
    expect(intents.splitPane).toHaveBeenCalledExactlyOnceWith(state.activePaneId)
  })

  // jsdom lays nothing out, so the room rule reads the rectangles this spec
  // hands it: two panes, one wide enough for two halves and one not. The
  // strip's fixed part is 104px and the chip minimum is the stylesheet's 98px.
  it.each([false, true])('disables or hides the width-blocked split control with hideSplitWhenBlocked=%s', (hideSplitWhenBlocked) => {
    const controller = seededController()
    controller.setExpanded(true)
    controller.splitPane()
    const [wide, narrow] = dockPaneIds(controller.getSnapshot().state)
    if (wide === undefined || narrow === undefined) throw new Error('expected two docked panes')
    const widths: Record<string, number> = { [wide]: 520, [narrow]: 208 }
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.hasAttribute('data-dockkit-pane')) return box(0, 0, widths[this.dataset.dockkitPane ?? ''] ?? 0, 600)
      if (this.hasAttribute('data-dockkit-strip')) return box(0, 0, 164, 36)
      if (this.hasAttribute('data-dockkit-strip-tabs')) return box(0, 0, 60, 24)
      return box(0, 0, 0, 0)
    })
    const surface = () => (
      <DockSurface
        state={controller.getSnapshot().state}
        canSplit
        hideSplitWhenBlocked={hideSplitWhenBlocked}
        intents={controller}
        labels={TEST_LABELS}
        renderTab={tab => <p>{tab.contentId}</p>}
      />
    )
    const control = (): Element | null => document.querySelector('[data-dockkit-split-button]')
    // The focused pane is the narrow one.
    const view = render(surface())
    if (hideSplitWhenBlocked) {
      expect(control()).toBeNull()
    } else {
      expect(control()?.hasAttribute('disabled')).toBe(true)
      expect(control()?.parentElement?.getAttribute('aria-label')).toBe(TEST_LABELS.splitPaneNarrow)
      expect(control()?.getAttribute('data-dockkit-split-blocked')).toBe('width')
    }
    controller.focusPane(wide)
    view.rerender(surface())
    expect(control()?.getAttribute('data-dockkit-split-button')).toBe(wide)
    expect(control()?.hasAttribute('disabled')).toBe(false)
    expect(control()?.hasAttribute('title')).toBe(false)
  })

  it('reports the room readings through onRoom, and re-reads them when the surface resizes', () => {
    class FakeResizeObserver implements ResizeObserver {
      static latest: FakeResizeObserver | undefined
      readonly observe = vi.fn()
      readonly unobserve = vi.fn()
      readonly disconnect = vi.fn()
      constructor(private readonly callback: ResizeObserverCallback) {
        FakeResizeObserver.latest = this
      }

      /** What the platform does when the observed element's size changes. */
      fire(): void {
        this.callback([], this)
      }
    }
    vi.stubGlobal('ResizeObserver', FakeResizeObserver)
    const controller = seededController()
    controller.setExpanded(true)
    controller.splitPane()
    const snapshot = controller.getSnapshot()
    const panes = dockPaneIds(snapshot.state)
    let paneWidth = 520
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.hasAttribute('data-dockkit-pane')) return box(0, 0, paneWidth, 600)
      if (this.hasAttribute('data-dockkit-strip')) return box(0, 0, 164, 36)
      if (this.hasAttribute('data-dockkit-strip-tabs')) return box(0, 0, 60, 24)
      return box(0, 0, 0, 0)
    })
    const onRoom = vi.fn()
    const { unmount } = render(
      <DockSurface
        state={snapshot.state}
        canSplit
        intents={controller}
        labels={TEST_LABELS}
        renderTab={tab => <p>{tab.contentId}</p>}
        onRoom={onRoom}
      />,
    )
    const observer = FakeResizeObserver.latest
    if (observer === undefined) throw new Error('expected the surface to observe its own size')
    expect(observer.observe).toHaveBeenCalledWith(document.querySelector('[data-dockkit-surface]'))
    expect(onRoom).toHaveBeenLastCalledWith(new Map(panes.map(id => [id, { row: true, column: true }])))
    const readings = onRoom.mock.calls.length

    // The same reading again renders nothing new.
    act(() => { observer.fire() })
    expect(onRoom).toHaveBeenCalledTimes(readings)

    // The column narrowed: every pane loses the room for a row split.
    paneWidth = 208
    act(() => { observer.fire() })
    expect(onRoom).toHaveBeenLastCalledWith(new Map(panes.map(id => [id, { row: false, column: true }])))
    unmount()
    expect(observer.disconnect).toHaveBeenCalledTimes(1)
  })

  // The room reading must not flip with the hidden control's own footprint:
  // hiding the width-blocked control widens the chip box by the control plus the
  // strip's gap, and a reading that counted the control would fit again, show
  // it, and re-render forever (React's update-depth limit, which crashed the
  // surface). The rule leaves the footprint out, so the chip box the fake hands
  // back here depends on whether the control is in the DOM — exactly the
  // feedback the fix breaks.
  it('reads the same room whether hideSplitWhenBlocked has hidden the split control or not', () => {
    class FakeResizeObserver implements ResizeObserver {
      static latest: FakeResizeObserver | undefined
      readonly observe = vi.fn()
      readonly unobserve = vi.fn()
      readonly disconnect = vi.fn()
      constructor(private readonly callback: ResizeObserverCallback) {
        FakeResizeObserver.latest = this
      }

      /** What the platform does when the observed element's size changes. */
      fire(): void {
        this.callback([], this)
      }
    }
    vi.stubGlobal('ResizeObserver', FakeResizeObserver)
    const controller = seededController()
    controller.setExpanded(true)
    const snapshot = controller.getSnapshot()
    // In the band where only the control's 28px footprint decides the fit:
    // half 190px against 76px of other fixed controls plus the 98px chip.
    let paneWidth = 380
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.hasAttribute('data-dockkit-pane')) return box(0, 0, paneWidth, 600)
      if (this.hasAttribute('data-dockkit-strip')) return box(0, 0, 380, 36)
      if (this.hasAttribute('data-dockkit-split-button')) return box(0, 0, 28, 28)
      if (this.hasAttribute('data-dockkit-strip-tabs')) {
        const fixed = document.querySelector('[data-dockkit-split-button]') === null ? 76 : 104
        return box(0, 0, 380 - fixed, 24)
      }
      return box(0, 0, 0, 0)
    })
    render(
      <DockSurface
        state={snapshot.state}
        canSplit
        hideSplitWhenBlocked
        intents={controller}
        labels={TEST_LABELS}
        renderTab={tab => <p>{tab.contentId}</p>}
      />,
    )
    // Settled with the control shown: the discounted reading fits either way.
    expect(document.querySelector('[data-dockkit-split-button]')).not.toBeNull()

    // Narrowed under the discounted minimum: hidden, and the reading without
    // the control settles hidden.
    const observer = FakeResizeObserver.latest
    if (observer === undefined) throw new Error('expected the surface to observe its own size')
    paneWidth = 300
    act(() => { observer.fire() })
    expect(document.querySelector('[data-dockkit-split-button]')).toBeNull()
  })

  it.each([true, false])('scrolls the chip box to the selected chip past either edge, again after a resize: %s', (observed) => {
    const observers: (() => void)[] = []
    class FakeResizeObserver implements ResizeObserver {
      readonly observe = vi.fn()
      readonly unobserve = vi.fn()
      private live = true
      readonly disconnect = vi.fn(() => { this.live = false })
      constructor(callback: ResizeObserverCallback) {
        observers.push(() => { if (this.live) callback([], this) })
      }
    }
    vi.stubGlobal('ResizeObserver', observed ? FakeResizeObserver : undefined)
    let scrollLeft = 0
    const descriptor = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollLeft')
    Object.defineProperty(Element.prototype, 'scrollLeft', {
      configurable: true,
      get() { return scrollLeft },
      set(value: number) { scrollLeft = value },
    })
    // The box spans 0..boxWidth; the seeded chip sits at 40..130 and the opened one where `openedAt` says.
    let openedTab: TabId | undefined
    let openedAt = 250
    let boxWidth = 200
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.hasAttribute('data-dockkit-strip-tabs')) return box(0, 0, boxWidth, 28)
      if (this.getAttribute('data-dockkit-tab') === openedTab) return box(openedAt, 0, 90, 28)
      if (this.hasAttribute('data-dockkit-tab')) return box(40, 0, 90, 28)
      return box(0, 0, 0, 0)
    })
    const surface = (controller: DockController) => (
      <DockSurface
        state={controller.getSnapshot().state}
        canSplit
        intents={controller}
        labels={TEST_LABELS}
        renderTab={tab => <p>{tab.contentId}</p>}
      />
    )
    try {
      const controller = seededController()
      const seededTab = getPane(controller.getSnapshot().state, controller.getSnapshot().state.activePaneId).activeTabId
      if (seededTab === undefined) throw new Error('expected the seeded tab')
      const { rerender } = render(surface(controller))
      // The seeded chip is in view: nothing moves.
      expect(scrollLeft).toBe(0)
      openedTab = controller.openContent({ contentId: 'orsus-resource://file/session/s/b.txt', title: 'b.txt', kind: 'file' })
      rerender(surface(controller))
      // Past the right edge by 140, plus the 2px margin.
      expect(scrollLeft).toBe(142)
      // Selected again once it lies 30 past the left edge: back by 30 plus the margin.
      openedAt = -30
      controller.focusTab(seededTab)
      rerender(surface(controller))
      controller.focusTab(openedTab)
      rerender(surface(controller))
      expect(scrollLeft).toBe(110)
      if (!observed) return
      // The box narrows under the selected chip: 90px of chip in 60px of box.
      openedAt = 0
      boxWidth = 60
      act(() => { for (const fire of observers) fire() })
      expect(scrollLeft).toBe(110 + 30 + 2)
    } finally {
      if (descriptor === undefined) Reflect.deleteProperty(Element.prototype, 'scrollLeft')
      else Object.defineProperty(Element.prototype, 'scrollLeft', descriptor)
    }
  })

  it('scrolls the chip box sideways with the wheel, leaving sideways and zooming wheels to the platform', () => {
    let scrollLeft = 0
    renderSurface(seededController(), spyIntents())
    const chips = document.querySelector<HTMLElement>('[role="tablist"]')!
    expect(chips.hasAttribute('data-dockkit-strip-tabs')).toBe(true)
    Object.defineProperty(chips, 'scrollLeft', { configurable: true, get: () => scrollLeft, set: (value: number) => { scrollLeft = value } })
    fireEvent.wheel(chips, { deltaY: 40 })
    expect(scrollLeft).toBe(40)
    fireEvent.wheel(chips, { deltaY: 40, deltaX: 5 })
    fireEvent.wheel(chips, { deltaY: 40, ctrlKey: true })
    expect(scrollLeft).toBe(40)
  })

  it('ends a long title in an ellipsis inside the chip, the close control staying beside it', () => {
    renderSurface(seededController(), spyIntents())
    const chip = screen.getByRole('tab')
    const title = chip.querySelector('[data-dockkit-tab-title] > span')
    expect(title?.textContent).toBe('Start')
    // The title text stands in its own span ahead of the close control, which the stylesheet truncates.
    const close = chip.querySelector<HTMLElement>('[data-dockkit-tab-close]')!
    expect(chip.lastElementChild === close || chip.lastElementChild?.contains(close)).toBe(true)
    expect(close.tabIndex).toBe(-1)
    const sheet = readFileSync(resolve(import.meta.dirname, '../src/components/dockkit.module.css'), 'utf8')
    expect(/\.tabTitle span\s*\{[^}]*text-overflow:\s*ellipsis/.test(sheet)).toBe(true)
  })

  it('reports a double-click on a tab with that tab\'s pane, and ignores it without a listener', () => {
    const controller = seededController()
    controller.setExpanded(true)
    controller.splitPane()
    const [first] = dockPaneIds(controller.getSnapshot().state)
    if (first === undefined) throw new Error('expected two docked panes')
    const onTabDoubleClick = vi.fn()
    const view = renderSurface(controller, spyIntents(), true, undefined, { onTabDoubleClick })
    fireEvent.doubleClick(visibleChip(controller.getSnapshot().state, first))
    expect(onTabDoubleClick).toHaveBeenCalledExactlyOnceWith(first)
    // The close button may leave the tab open while it asks, so its double-click must not reach the chip.
    fireEvent.doubleClick(within(visibleChip(controller.getSnapshot().state, first) as HTMLElement).getByRole('button'))
    expect(onTabDoubleClick).toHaveBeenCalledOnce()
    view.unmount()
    renderSurface(controller, spyIntents())
    fireEvent.doubleClick(visibleChip(controller.getSnapshot().state, first))
    expect(onTabDoubleClick).toHaveBeenCalledOnce()
  })

  it('asks for the seeded tab from the strip\'s add control, naming the pane and nothing else', () => {
    const controller = seededController()
    const intents = spyIntents()
    renderSurface(controller, intents)
    fireEvent.click(screen.getByRole('button', { name: TEST_LABELS.addTab }))
    expect(intents.addTab).toHaveBeenCalledWith(controller.getSnapshot().state.rootId)
    expect(intents.focusPane).not.toHaveBeenCalled()
  })

  it('draws the add control only while the embedder\'s canAddTab allows the focused pane', () => {
    const controller = seededController()
    controller.setExpanded(true)
    controller.splitPane()
    const [first, second] = dockPaneIds(controller.getSnapshot().state)
    if (first === undefined || second === undefined) throw new Error('expected two docked panes')
    const surface = () => (
      <DockSurface
        state={controller.getSnapshot().state}
        canSplit
        canAddTab={paneId => paneId === second}
        intents={controller}
        labels={TEST_LABELS}
        renderTab={tab => <p>{tab.contentId}</p>}
        chrome={<button type="button">chrome</button>}
      />
    )
    const view = render(surface())
    expect(document.querySelector('[data-dockkit-add-tab]')?.getAttribute('data-dockkit-add-tab')).toBe(second)
    controller.focusPane(first)
    view.rerender(surface())
    expect(document.querySelector('[data-dockkit-add-tab]')).toBeNull()
    // The strip's other controls stay: only the add control is missing.
    expect(document.querySelector('[data-dockkit-strip] [data-dockkit-split-button]')).not.toBeNull()
  })

  it('closes the last tab: every tab has a close control and a close item', () => {
    const controller = seededController()
    const intents = spyIntents()
    renderSurface(controller, intents)
    const tabId = getPane(controller.getSnapshot().state, controller.getSnapshot().state.activePaneId).activeTabId
    fireEvent.click(screen.getByRole('button', { name: TEST_LABELS.closeTab }))
    fireEvent.contextMenu(screen.getByRole('tab'))
    fireEvent.click(screen.getByRole('menuitem', { name: TEST_LABELS.closeTab }))
    expect(intents.closeTab.mock.calls).toEqual([[tabId], [tabId]])
  })

  it('lets the embedder render a chip\'s title, and shows the record\'s text when it does not', () => {
    const controller = seededController()
    controller.openContent({ contentId: 'orsus-resource://file/session/s/a.txt', title: 'a.txt', kind: 'file' })
    const snapshot = controller.getSnapshot()
    render(
      <DockSurface
        state={snapshot.state}
        canSplit
        intents={controller}
        labels={TEST_LABELS}
        renderTab={tab => <p>{tab.contentId}</p>}
        renderTabTitle={tab => tab.kind === 'file' ? <em data-testid="rich-title">{tab.title.toUpperCase()}</em> : undefined}
      />,
    )
    const titles = [...document.querySelectorAll('[data-dockkit-tab-title]')].map(el => el.textContent)
    expect(titles).toEqual(['Start', 'A.TXT'])
    expect(screen.getByTestId('rich-title').tagName).toBe('EM')
  })

  it('closes a tab from the chip\'s own control, without starting a drag', () => {
    const controller = seededController()
    const intents = spyIntents()
    renderSurface(controller, intents)
    const close = screen.getByRole('button', { name: TEST_LABELS.closeTab })
    // A press on the nested control must not reach the chip's gesture handler;
    // if it did, the pointer would be captured and this click would never land.
    fireEvent.pointerDown(close)
    fireEvent.click(close)
    expect(intents.closeTab).toHaveBeenCalledTimes(1)
    expect(intents.focusTab).not.toHaveBeenCalled()
  })

  it('opens the context menu on a secondary press, offering close and closing after acting', () => {
    const controller = seededController()
    const intents = spyIntents()
    renderSurface(controller, intents)
    expect(screen.queryByRole('menu')).toBeNull()
    fireEvent.contextMenu(screen.getByRole('tab'))
    expect(screen.getByRole('menu')).toBeDefined()
    fireEvent.click(screen.getByRole('menuitem', { name: TEST_LABELS.closeTab }))
    expect(intents.closeTab).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it.each([
    ['absent', undefined],
    ['null', null],
    ['conditional', false],
    ['empty array', []],
    ['empty text', ''],
  ])('offers close alone when extras are %s', (_, extras) => {
    renderSurface(seededController(), spyIntents(), true, extras === undefined ? undefined : () => extras)
    fireEvent.contextMenu(screen.getByRole('tab'))
    expect(screen.getAllByRole('menuitem').map(item => item.textContent)).toEqual([TEST_LABELS.closeTab])
  })

  it.each([false, true])('hides the add menu when its component renders no content inside a wrapper: %s', (wrapped) => {
    const EmptyItems = () => null
    renderSurface(seededController(), spyIntents(), true, undefined, {
      renderAddMenu: () => wrapped ? <div style={{ display: 'contents' }}><EmptyItems /></div> : <EmptyItems />,
    })
    fireEvent.click(screen.getByRole('button', { name: TEST_LABELS.addTab }))
    const menu = document.querySelector<HTMLElement>('[data-dockkit-tab-menu]')
    if (menu === null) throw new Error('expected the add menu')
    // Vitest stubs CSS Modules; bind the real stylesheet's menu selector to its generated class.
    const style = document.createElement('style')
    style.textContent = readFileSync(resolve(import.meta.dirname, '../src/components/dockkit.module.css'), 'utf8')
      .replaceAll(/\.menu(?=[:\s{])/g, `.${[...menu.classList].join('.')}`)
    document.head.append(style)
    onTestFinished(() => { style.remove() })
    expect(menu.querySelectorAll('[role^="menuitem"]')).toHaveLength(0)
    expect(getComputedStyle(menu).display).toBe('none')
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('closes the add menu with a second press of its control and with a press outside', () => {
    renderSurface(seededController(), spyIntents(), true, undefined, { renderAddMenu: () => <button role="menuitem">New tab</button> })
    const add = screen.getByRole('button', { name: TEST_LABELS.addTab })
    const press = (): void => { fireEvent.pointerDown(add); fireEvent.click(add) }
    press()
    expect(add.getAttribute('aria-expanded')).toBe('true')
    press()
    expect(add.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByRole('menu')).toBeNull()
    press()
    fireEvent.pointerDown(document.body)
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('toggles the menu closed on a second secondary press, and dismisses it on a press anywhere else', () => {
    const controller = seededController()
    renderSurface(controller, spyIntents())
    const tab = screen.getByRole('tab')
    fireEvent.contextMenu(tab)
    fireEvent.contextMenu(tab)
    expect(screen.queryByRole('menu')).toBeNull()

    fireEvent.contextMenu(tab)
    expect(screen.getByRole('menu')).toBeDefined()
    fireEvent.pointerDown(document.body)
    expect(screen.queryByRole('menu')).toBeNull()

    // A press with no element target, dispatched to the window itself, counts as outside.
    fireEvent.contextMenu(tab)
    fireEvent.pointerDown(window)
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it.each(['tab', 'item'])('Escape dismisses a reopened menu from the %s without closing its tab', (focus) => {
    const intents = spyIntents()
    const { unmount } = renderSurface(seededController(), intents)
    const tab = screen.getByRole('tab')
    for (let attempt = 0; attempt < 2; attempt++) {
      fireEvent.contextMenu(tab)
      const target = focus === 'tab' ? tab : screen.getByRole('menuitem')
      target.focus()
      expect(fireEvent.keyDown(target, { key: 'Escape', code: 'Escape' })).toBe(false)
      expect(screen.queryByRole('menu')).toBeNull()
      expect(document.activeElement).toBe(tab)
      expect(intents.closeTab).not.toHaveBeenCalled()
    }
    unmount()
    expect(fireEvent.keyDown(document.body, { key: 'Escape', code: 'Escape' })).toBe(true)
  })

  it('keeps the menu during composition, modified Escape and key repeat', () => {
    renderSurface(seededController(), spyIntents())
    const tab = screen.getByRole('tab')
    fireEvent.contextMenu(tab)
    for (const modifier of ['ctrlKey', 'altKey', 'metaKey', 'shiftKey', 'isComposing']) {
      expect(fireEvent.keyDown(tab, { key: 'Escape', [modifier]: true })).toBe(true)
      expect(screen.getByRole('menu')).toBeDefined()
    }
    fireEvent.compositionStart(tab)
    fireEvent.keyDown(tab, { key: 'Escape' })
    expect(screen.getByRole('menu')).toBeDefined()
    fireEvent.compositionEnd(tab)
    fireEvent.keyDown(tab, { key: 'Escape' })
    expect(screen.getByRole('menu')).toBeDefined()
    fireEvent.keyUp(tab, { key: 'Escape' })
    expect(fireEvent.keyDown(tab, { key: 'Escape', repeat: true })).toBe(false)
    expect(screen.getByRole('menu')).toBeDefined()
    fireEvent.keyDown(tab, { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('yields Escape to a foreground modal and consumes it before a parent handler', () => {
    renderSurface(seededController(), spyIntents())
    const tab = screen.getByRole('tab')
    fireEvent.contextMenu(tab)
    const modal = document.createElement('div')
    modal.setAttribute('role', 'dialog')
    modal.setAttribute('aria-modal', 'true')
    document.body.append(modal)
    onTestFinished(() => { modal.remove() })
    expect(fireEvent.keyDown(modal, { key: 'Escape' })).toBe(true)
    expect(screen.getByRole('menu')).toBeDefined()
    modal.remove()
    const parent = vi.fn((event: KeyboardEvent) => { expect(event.defaultPrevented).toBe(true) })
    document.addEventListener('keydown', parent)
    onTestFinished(() => { document.removeEventListener('keydown', parent) })
    fireEvent.keyDown(tab, { key: 'Escape' })
    expect(parent).toHaveBeenCalledOnce()
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('hangs the menu below the tab\'s left edge, and keeps it inside the viewport', () => {
    const controller = seededController()
    let chip = box(10, 4, 60, 26)
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return this.hasAttribute('data-dockkit-tab') ? chip : box(0, 0, 0, 0)
    })
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(200)
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(300)
    const placedAt = (at: DOMRect): { top: string; left: string } => {
      chip = at
      const { unmount } = renderSurface(controller, spyIntents())
      fireEvent.contextMenu(screen.getByRole('tab'))
      const { top, left } = screen.getByRole('menu').style
      unmount()
      return { top, left }
    }
    expect(placedAt(box(10, 4, 60, 26))).toEqual({ top: '34px', left: '10px' })
    // Against the right edge it moves left; low in the window it opens above the tab.
    expect(placedAt(box(window.innerWidth - 60, 4, 60, 26)).left).toBe(`${window.innerWidth - 208}px`)
    expect(placedAt(box(10, window.innerHeight - 40, 60, 26)).top).toBe(`${window.innerHeight - 344}px`)
  })

  it('offers no copy or float item: those gestures are the embedder\'s API and the drag', () => {
    const controller = seededController()
    renderSurface(controller, spyIntents())
    fireEvent.contextMenu(screen.getByRole('tab'))
    expect(screen.getAllByRole('menuitem').map(item => item.textContent)).toEqual([TEST_LABELS.closeTab])
    expect(document.querySelector('[data-dockkit-tab-more]')).toBeNull()
  })

  it('keeps embedder menu items after close, with their tab and dismiss', () => {
    const controller = seededController()
    const acted = vi.fn<(contentId: string) => void>()
    const extras: TabMenuExtras = (tab, dismiss) => (
      <button
        type="button"
        role="menuitem"
        data-testid="extra"
        onClick={() => { acted(tab.contentId); dismiss() }}
      >
        embedder item
      </button>
    )
    const intents = spyIntents()
    renderSurface(controller, intents, true, extras)
    fireEvent.contextMenu(screen.getByRole('tab'))

    // Order is contract: the kit's own item stays in the same place in every
    // menu, so an embedder item cannot displace it.
    expect(screen.getAllByRole('menuitem').map(item => item.textContent)).toEqual([TEST_LABELS.closeTab, 'embedder item'])

    fireEvent.click(screen.getByTestId('extra'))
    expect(acted).toHaveBeenCalledWith('seed:start')
    expect(intents.closeTab).not.toHaveBeenCalled()
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('keeps a menu press from starting a tab drag', () => {
    const controller = seededController()
    const intents = spyIntents()
    renderSurface(controller, intents)
    fireEvent.contextMenu(screen.getByRole('tab'))
    const item = screen.getByRole('menuitem', { name: TEST_LABELS.closeTab })

    // A press inside the menu must not reach the chip's gesture handler; if it
    // did, the pointer would be captured and this click would never land.
    fireEvent.pointerDown(item)
    fireEvent.click(item)
    expect(intents.closeTab).toHaveBeenCalledTimes(1)
  })
})

describe('tab drags', () => {
  it('previews a caret at the slot under the pointer and reports that slot on release', () => {
    const { intents, first, fileTabId, chip } = twoPanes()
    // Left of the first chip's midpoint: slot 0.
    drag(chip(fileTabId), FILE_CHIP, [30, 18], false)
    expect(document.querySelector('[data-dockkit-caret]')?.getAttribute('data-dockkit-caret')).toBe('0')
    // Past the first pane's two chips but before the second pane's: the end of the first pane's run.
    fireEvent.pointerMove(window, { pointerId: 7, clientX: 190, clientY: 18 })
    expect(document.querySelector('[data-dockkit-caret]')?.getAttribute('data-dockkit-caret')).toBe('2')
    fireEvent.pointerUp(window, { pointerId: 7, clientX: 190, clientY: 18 })
    // The slot counts the dragged chip itself; the planner turns it into a reorder.
    expect(intents.placeTab).toHaveBeenCalledWith(fileTabId, first, 2)
    expect(gestureIntents(intents)).toEqual(['placeTab'])
    expect(document.querySelector('[data-dockkit-caret]')).toBeNull()
  })

  // One strip: the second pane's chip spans 201..301, after the first pane's two.
  it.each([
    { x: 230, pane: 'second', index: 0 },
    { x: 290, pane: 'second', index: 1 },
    { x: 400, pane: 'second', index: 1 },
    { x: 201, pane: 'second', index: 0 },
    { x: 200, pane: 'first', index: 2 },
  ] as const)('reports a drop at x=$x in the strip as slot $index of the $pane pane, drawing one caret', ({ x, pane, index }) => {
    const { intents, first, second, fileTabId, chip } = twoPanes()
    drag(chip(fileTabId), FILE_CHIP, [x, 18], false)
    expect(document.querySelectorAll('[data-dockkit-caret]')).toHaveLength(1)
    fireEvent.pointerUp(window, { pointerId: 7, clientX: x, clientY: 18 })
    expect(intents.placeTab).toHaveBeenCalledExactlyOnceWith(fileTabId, pane === 'first' ? first : second, index)
  })

  it('shows the dock hint on the pane under the pointer and reports the zone on release', () => {
    const { intents, second, fileTabId, chip } = twoPanes(520)
    drag(chip(fileTabId), FILE_CHIP, [520 + 260, 300], false)
    const hint = document.querySelector(`[data-dockkit-pane="${second}"] [data-dockkit-dock-zone]`)
    expect(hint?.getAttribute('data-dockkit-dock-zone')).toBe('center')
    fireEvent.pointerMove(window, { pointerId: 7, clientX: 520 + 510, clientY: 300 })
    expect(document.querySelector('[data-dockkit-dock-zone]')?.getAttribute('data-dockkit-dock-zone')).toBe('right')
    fireEvent.pointerUp(window, { pointerId: 7, clientX: 520 + 510, clientY: 300 })
    expect(intents.dropTab).toHaveBeenCalledWith(fileTabId, second, 'right')
    expect(document.querySelector('[data-dockkit-dock-zone]')).toBeNull()
  })

  it('offers no edge zone once the pane budget is spent: a release there moves nothing', () => {
    const { intents, fileTabId, chip } = twoPanes(420, false)
    drag(chip(fileTabId), FILE_CHIP, [420 + 410, 300], false)
    expect(document.querySelector('[data-dockkit-dock-zone]')).toBeNull()
    fireEvent.pointerUp(window, { pointerId: 7, clientX: 420 + 410, clientY: 300 })
    expect(gestureIntents(intents)).toEqual([])
  })

  // 208px panes: room for a column split (600px tall) but not for a row split.
  it('offers an edge zone only on the axis the pane has room to split on', () => {
    const { intents, second, fileTabId, chip } = twoPanes(208)
    drag(chip(fileTabId), FILE_CHIP, [208 + 200, 300], false)
    expect(document.querySelector('[data-dockkit-dock-zone]')).toBeNull()
    fireEvent.pointerMove(window, { pointerId: 7, clientX: 208 + 104, clientY: 500 })
    expect(document.querySelector('[data-dockkit-dock-zone]')?.getAttribute('data-dockkit-dock-zone')).toBe('bottom')
    fireEvent.pointerMove(window, { pointerId: 7, clientX: 208 + 104, clientY: 100 })
    expect(document.querySelector('[data-dockkit-dock-zone]')?.getAttribute('data-dockkit-dock-zone')).toBe('top')
    fireEvent.pointerUp(window, { pointerId: 7, clientX: 208 + 104, clientY: 100 })
    expect(intents.dropTab).toHaveBeenCalledWith(fileTabId, second, 'top')
  })

  it('floats a tab released clear of the surface, with the panel under the drop point', () => {
    const { intents, fileTabId, chip } = twoPanes()
    drag(chip(fileTabId), FILE_CHIP, [2000, 900])
    expect(intents.floatTab).toHaveBeenCalledWith(fileTabId, floatRectAt(2000, 900, FLOAT_DEFAULT_SIZE))
    expect(gestureIntents(intents)).toEqual(['floatTab'])
  })

  it('treats a press that never travels the threshold as no drag at all', () => {
    const { intents, fileTabId, chip } = twoPanes()
    drag(chip(fileTabId), FILE_CHIP, [FILE_CHIP[0] + 2, FILE_CHIP[1] + 1], false)
    expect(document.querySelector('[data-dockkit-caret]')).toBeNull()
    fireEvent.pointerUp(window, { pointerId: 7, clientX: 2000, clientY: 900 })
    expect(gestureIntents(intents)).toEqual([])
  })

  it('ignores a secondary press: that is the menu, never a drag', () => {
    const { intents, fileTabId, chip } = twoPanes()
    fireEvent.pointerDown(chip(fileTabId), { clientX: FILE_CHIP[0], clientY: FILE_CHIP[1], pointerId: 7, button: 2 })
    fireEvent.pointerMove(window, { pointerId: 7, clientX: 2000, clientY: 900 })
    fireEvent.pointerUp(window, { pointerId: 7, clientX: 2000, clientY: 900 })
    expect(gestureIntents(intents)).toEqual([])
  })

  it('drops the preview and reports nothing when the platform cancels the pointer', () => {
    const { intents, fileTabId, chip } = twoPanes()
    drag(chip(fileTabId), FILE_CHIP, [30, 18], false)
    expect(document.querySelector('[data-dockkit-caret]')).not.toBeNull()
    fireEvent.pointerCancel(window, { pointerId: 7 })
    expect(document.querySelector('[data-dockkit-caret]')).toBeNull()
    fireEvent.pointerUp(window, { pointerId: 7, clientX: 30, clientY: 18 })
    expect(gestureIntents(intents)).toEqual([])
  })

  it('lets a new press take over from a gesture still in flight', () => {
    const { intents, first, seedTabId, fileTabId, chip } = twoPanes()
    drag(chip(fileTabId), FILE_CHIP, [30, 18], false)
    expect(document.querySelector('[data-dockkit-caret]')).not.toBeNull()
    // The second press ends the first gesture: its preview clears and its release never reports.
    fireEvent.pointerDown(chip(seedTabId), { clientX: 51, clientY: 18, pointerId: 8, button: 0 })
    expect(document.querySelector('[data-dockkit-caret]')).toBeNull()
    fireEvent.pointerMove(window, { pointerId: 8, clientX: 190, clientY: 18 })
    fireEvent.pointerUp(window, { pointerId: 8, clientX: 190, clientY: 18 })
    expect(intents.placeTab).toHaveBeenCalledTimes(1)
    expect(intents.placeTab).toHaveBeenCalledWith(seedTabId, first, 2)
  })

  it('stops following the pointer when unmounted mid-gesture', () => {
    const { intents, fileTabId, chip, unmount } = twoPanes()
    drag(chip(fileTabId), FILE_CHIP, [30, 18], false)
    unmount()
    fireEvent.pointerMove(window, { pointerId: 7, clientX: 300, clientY: 18 })
    fireEvent.pointerUp(window, { pointerId: 7, clientX: 300, clientY: 18 })
    expect(gestureIntents(intents)).toEqual([])
  })

  it('follows only its own pointer: another pointer neither moves, releases, nor cancels the gesture', () => {
    const { intents, first, fileTabId, chip } = twoPanes()
    fireEvent.pointerDown(chip(fileTabId), { clientX: FILE_CHIP[0], clientY: FILE_CHIP[1], pointerId: 7, button: 0 })
    fireEvent.pointerMove(window, { pointerId: 9, clientX: 30, clientY: 18 })
    expect(document.querySelector('[data-dockkit-caret]')).toBeNull()
    fireEvent.pointerUp(window, { pointerId: 9, clientX: 30, clientY: 18 })
    fireEvent.pointerCancel(window, { pointerId: 9 })
    expect(gestureIntents(intents)).toEqual([])
    // The gesture is still alive for its own pointer.
    fireEvent.pointerMove(window, { pointerId: 7, clientX: 30, clientY: 18 })
    expect(document.querySelector('[data-dockkit-caret]')?.getAttribute('data-dockkit-caret')).toBe('0')
    fireEvent.pointerUp(window, { pointerId: 7, clientX: 30, clientY: 18 })
    expect(intents.placeTab).toHaveBeenCalledWith(fileTabId, first, 0)
    expect(intents.placeTab).toHaveBeenCalledTimes(1)
  })

  it('captures the pointer on the pressed chip where the platform offers capture', () => {
    const capture = vi.fn<(pointerId: number) => void>()
    Object.defineProperty(HTMLElement.prototype, 'setPointerCapture', { value: capture, configurable: true, writable: true })
    try {
      const { fileTabId, chip } = twoPanes()
      fireEvent.pointerDown(chip(fileTabId), { clientX: FILE_CHIP[0], clientY: FILE_CHIP[1], pointerId: 7, button: 0 })
      expect(capture).toHaveBeenCalledWith(7)
    } finally {
      Reflect.deleteProperty(HTMLElement.prototype, 'setPointerCapture')
    }
  })
})

describe('horizontal workbench drops', () => {
  it.each([
    { x: 550, y: 300, zone: 'left' },
    { x: 1010, y: 590, zone: 'right' },
  ] as const)('offers both halves and targets $zone at ($x, $y)', ({ x, y, zone }) => {
    const { intents, second, fileTabId, chip } = twoPanes(520, true, { dropZones: 'horizontal' })
    drag(chip(fileTabId), FILE_CHIP, [x, y], false)
    const hints = document.querySelectorAll('[data-dockkit-dock-zone]')
    expect([...hints].map(hint => hint.getAttribute('data-dockkit-dock-zone'))).toEqual(['left', 'right'])
    expect(document.querySelector('[data-dockkit-drop-active]')?.getAttribute('data-dockkit-dock-zone')).toBe(zone)
    fireEvent.pointerUp(window, { pointerId: 7, clientX: x, clientY: y })
    expect(intents.dropTab).toHaveBeenCalledExactlyOnceWith(fileTabId, second, zone)
  })

  it('uses the entire other pane for moving once the split budget is spent', () => {
    const { intents, second, fileTabId, chip } = twoPanes(420, false, { dropZones: 'horizontal' })
    drag(chip(fileTabId), FILE_CHIP, [425, 590])
    expect(intents.dropTab).toHaveBeenCalledExactlyOnceWith(fileTabId, second, 'center')
  })

  it('does not offer a new split when a pane cannot fit two halves', () => {
    const { intents, second, fileTabId, chip } = twoPanes(300, true, { dropZones: 'horizontal' })
    drag(chip(fileTabId), FILE_CHIP, [450, 300], false)
    expect(document.querySelectorAll('[data-dockkit-dock-zone]')).toHaveLength(1)
    expect(document.querySelector('[data-dockkit-dock-zone]')?.getAttribute('data-dockkit-dock-zone')).toBe('center')
    fireEvent.pointerUp(window, { pointerId: 7, clientX: 450, clientY: 300 })
    expect(intents.dropTab).toHaveBeenCalledExactlyOnceWith(fileTabId, second, 'center')
  })

  it('clamps the live divider preview and committed sizes to the requested minimum', () => {
    const { intents } = twoPanes(420, false, { minPaneFraction: 0.2 })
    const divider = document.querySelector('[data-dockkit-divider]')
    if (divider === null) throw new Error('expected a divider')
    drag(divider, [420, 300], [0, 300], false)
    const cells = document.querySelectorAll<HTMLElement>('[data-dockkit-cell]')
    expect(Number(cells[0]?.style.flexGrow)).toBeCloseTo(0.2)
    expect(Number(cells[1]?.style.flexGrow)).toBeCloseTo(0.8)
    fireEvent.pointerUp(window, { pointerId: 7, clientX: 0, clientY: 300 })
    expect(intents.resizeSplit.mock.calls[0]?.[1]).toEqual([0.2, 0.8])
  })
})

describe('stacked panes on a narrow surface', () => {
  it.each([
    { y: 100, zone: 'left', drawn: 'top' },
    { y: 590, zone: 'right', drawn: 'bottom' },
  ] as const)('splits towards the $drawn half and keeps the model order $zone', ({ y, zone, drawn }) => {
    const { intents, second, fileTabId, chip } = twoPanes(420, true, { dropZones: 'horizontal', stackBelow: 900 })
    drag(chip(fileTabId), FILE_CHIP, [500, y], false)
    const hints = document.querySelectorAll('[data-dockkit-dock-zone]')
    expect([...hints].map(hint => hint.getAttribute('data-dockkit-dock-zone'))).toEqual(['top', 'bottom'])
    expect(document.querySelector('[data-dockkit-drop-active]')?.getAttribute('data-dockkit-dock-zone')).toBe(drawn)
    fireEvent.pointerUp(window, { pointerId: 7, clientX: 500, clientY: y })
    expect(intents.dropTab).toHaveBeenCalledExactlyOnceWith(fileTabId, second, zone)
  })

  it('resizes by the vertical distance of a divider drag', () => {
    const { intents } = twoPanes(420, false, { stackBelow: 900 })
    const divider = document.querySelector('[data-dockkit-divider]')
    if (divider === null) throw new Error('expected a divider')
    drag(divider, [10, 300], [400, 420])
    const sizes = intents.resizeSplit.mock.calls[0]?.[1] as readonly number[]
    expect(sizes[0]).toBeCloseTo(0.7)
    expect(sizes[1]).toBeCloseTo(0.3)
  })
})

describe('keyboard tabs', () => {
  /** One pane holding the seed and two files, the last opened selected, with the chips by title. */
  function threeChips(canSplit = true): {
    intents: ReturnType<typeof spyIntents>
    chip: (title: string) => HTMLElement
    ids: Record<string, TabId>
  } {
    const controller = seededController()
    const a = controller.openContent({ contentId: 'orsus-resource://file/session/s/a.txt', title: 'a.txt', kind: 'file' })
    const b = controller.openContent({ contentId: 'orsus-resource://file/session/s/b.txt', title: 'b.txt', kind: 'file' })
    const seed = getPane(controller.getSnapshot().state, controller.getSnapshot().state.rootId).tabs[0]
    if (seed === undefined) throw new Error('expected the seeded tab')
    const intents = spyIntents()
    renderSurface(controller, intents, canSplit)
    const chip = (title: string): HTMLElement => screen.getByRole('tab', { name: new RegExp(title.replace('.', '\\.'), 'u') })
    return { intents, chip, ids: { Start: seed, 'a.txt': a, 'b.txt': b } }
  }

  it('closes the focused chip with Delete, and a chip clicked with the middle button', () => {
    const { intents, chip, ids } = threeChips()
    fireEvent.keyDown(chip('b.txt'), { key: 'Delete' })
    expect(intents.closeTab).toHaveBeenLastCalledWith(ids['b.txt'])
    fireEvent(chip('a.txt'), new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 }))
    expect(intents.closeTab).toHaveBeenLastCalledWith(ids['a.txt'])
    fireEvent(chip('a.txt'), new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 2 }))
    expect(intents.closeTab).toHaveBeenCalledTimes(2)
  })

  it('moves a chip with Alt+Shift and an arrow, past the other chips', () => {
    const { intents, chip, ids } = threeChips()
    fireEvent.keyDown(chip('a.txt'), { key: 'ArrowRight', altKey: true, shiftKey: true })
    expect(intents.placeTab).toHaveBeenLastCalledWith(ids['a.txt'], expect.anything(), 3)
    fireEvent.keyDown(chip('a.txt'), { key: 'ArrowLeft', altKey: true, shiftKey: true })
    expect(intents.placeTab).toHaveBeenLastCalledWith(ids['a.txt'], expect.anything(), 0)
  })

  it('moves a chip at the end of its pane into the neighbouring pane, and stays put at the outer ends', () => {
    const { intents, first, second, seedTabId, fileTabId, chip } = twoPanes()
    fireEvent.keyDown(chip(fileTabId), { key: 'ArrowRight', altKey: true, shiftKey: true })
    expect(intents.placeTab).toHaveBeenLastCalledWith(fileTabId, second, 0)
    const other = [...document.querySelectorAll<HTMLElement>('[data-dockkit-tab]')].at(-1)!
    fireEvent.keyDown(other, { key: 'ArrowLeft', altKey: true, shiftKey: true })
    expect(intents.placeTab).toHaveBeenLastCalledWith(other.dataset.dockkitTab, first, 2)
    intents.placeTab.mockClear()
    fireEvent.keyDown(other, { key: 'ArrowRight', altKey: true, shiftKey: true })
    fireEvent.keyDown(chip(seedTabId), { key: 'ArrowLeft', altKey: true, shiftKey: true })
    expect(gestureIntents(intents)).toEqual([])
  })

  it.each([
    { title: 'b.txt', key: 'ArrowRight', zone: 'right' },
    { title: 'Start', key: 'ArrowLeft', zone: 'left' },
  ] as const)('splits the only pane towards the $zone with a chip at that end', ({ title, key, zone }) => {
    const { intents, chip, ids } = threeChips()
    fireEvent.keyDown(chip(title), { key, altKey: true, shiftKey: true })
    expect(intents.dropTab).toHaveBeenCalledExactlyOnceWith(ids[title], expect.anything(), zone)
  })

  it('does not split the only pane when it is blocked or holds one chip', () => {
    const { intents, chip } = threeChips(false)
    fireEvent.keyDown(chip('b.txt'), { key: 'ArrowRight', altKey: true, shiftKey: true })
    expect(gestureIntents(intents)).toEqual([])
    cleanup()
    const single = spyIntents()
    renderSurface(seededController(), single)
    fireEvent.keyDown(screen.getByRole('tab'), { key: 'ArrowRight', altKey: true, shiftKey: true })
    expect(gestureIntents(single)).toEqual([])
  })

  it('puts only the selected chip in the tab order', () => {
    const { chip } = threeChips()
    expect(chip('b.txt').tabIndex).toBe(0)
    expect(chip('a.txt').tabIndex).toBe(-1)
    expect(chip('Start').tabIndex).toBe(-1)
  })

  it('moves focus with Left and Right, wrapping, and with Home and End, without selecting', () => {
    const { intents, chip } = threeChips()
    chip('b.txt').focus()
    fireEvent.keyDown(chip('b.txt'), { key: 'ArrowRight' })
    expect(document.activeElement).toBe(chip('Start'))
    fireEvent.keyDown(chip('Start'), { key: 'ArrowLeft' })
    expect(document.activeElement).toBe(chip('b.txt'))
    fireEvent.keyDown(chip('b.txt'), { key: 'ArrowLeft' })
    expect(document.activeElement).toBe(chip('a.txt'))
    fireEvent.keyDown(chip('a.txt'), { key: 'Home' })
    expect(document.activeElement).toBe(chip('Start'))
    fireEvent.keyDown(chip('Start'), { key: 'End' })
    expect(document.activeElement).toBe(chip('b.txt'))
    expect(intents.focusTab).not.toHaveBeenCalled()
  })

  it('selects the focused chip with Enter or Space, once each, and ignores other keys', () => {
    const { intents, chip, ids } = threeChips()
    chip('b.txt').focus()
    fireEvent.keyDown(chip('b.txt'), { key: 'ArrowLeft' })
    fireEvent.keyDown(chip('a.txt'), { key: 'Enter' })
    expect(intents.focusTab).toHaveBeenCalledWith(ids['a.txt'])
    fireEvent.keyDown(chip('a.txt'), { key: 'Home' })
    fireEvent.keyDown(chip('Start'), { key: ' ' })
    expect(intents.focusTab).toHaveBeenCalledWith(ids.Start)
    fireEvent.keyDown(chip('Start'), { key: 'a' })
    fireEvent.keyDown(chip('Start'), { key: 'Escape' })
    expect(intents.focusTab).toHaveBeenCalledTimes(2)
  })

  it('leaves modified and composing keys available to their owners', () => {
    const { intents, chip } = threeChips()
    const tab = chip('a.txt')
    tab.focus()
    for (const modifiers of [{ ctrlKey: true, altKey: true }, { metaKey: true, altKey: true }, { shiftKey: true }, { isComposing: true }]) {
      expect(fireEvent.keyDown(tab, { key: 'Enter', ...modifiers })).toBe(true)
      expect(fireEvent.keyDown(tab, { key: 'ArrowRight', ...modifiers })).toBe(true)
      expect(document.activeElement).toBe(tab)
    }
    expect(intents.focusTab).not.toHaveBeenCalled()
  })

  it('records nothing for Enter on the active pane\'s selected chip, and leaves keys on the close control alone', () => {
    const { intents, chip } = threeChips()
    fireEvent.keyDown(chip('b.txt'), { key: 'Enter' })
    fireEvent.keyDown(chip('b.txt'), { key: ' ' })
    const close = chip('a.txt').querySelector('[data-dockkit-tab-close]')
    if (close === null) throw new Error('expected the close control')
    fireEvent.keyDown(close, { key: 'Enter' })
    fireEvent.keyDown(close, { key: 'ArrowLeft' })
    expect(intents.focusTab).not.toHaveBeenCalled()
    expect(intents.closeTab).not.toHaveBeenCalled()
  })
})

describe('divider drags', () => {
  /** A row split whose second pane is itself split into a column: the column split's id and a spied intent set. */
  function withColumn(columnBox: DOMRect): { intents: ReturnType<typeof spyIntents>; columnId: string } {
    const controller = seededController()
    controller.setExpanded(true)
    controller.splitPane()
    const [first, second] = dockPaneIds(controller.getSnapshot().state)
    if (first === undefined || second === undefined) throw new Error('expected two docked panes')
    const opened = controller.openContent({ contentId: 'orsus-resource://file/session/s/a.txt', title: 'a.txt', kind: 'file', paneId: second })
    controller.dropTab(opened, second, 'bottom')
    const state = controller.getSnapshot().state
    const root = state.nodes[state.rootId]
    const columnId = root?.kind === 'split' ? root.children[1] : undefined
    if (columnId === undefined || state.nodes[columnId]?.kind !== 'split') throw new Error('expected a column split')
    layOut(dockPaneIds(state), 420, { [columnId]: columnBox })
    const intents = spyIntents()
    renderSurface(controller, intents)
    return { intents, columnId }
  }

  it('moves a column split\'s divider along the vertical axis', () => {
    const { intents, columnId } = withColumn(box(420, 0, 420, 600))
    const divider = document.querySelector(`[data-dockkit-divider="${columnId}:0"]`)
    if (divider === null) throw new Error('expected the column divider')
    drag(divider, [630, 300], [630, 360])
    const [reportedSplit, sizes] = intents.resizeSplit.mock.calls[0] as [string, readonly number[]]
    expect(reportedSplit).toBe(columnId)
    expect(sizes[0]).toBeCloseTo(0.6)
    expect(sizes[1]).toBeCloseTo(0.4)
  })

  it('reports nothing for a release that left the fractions where they were', () => {
    const { intents } = twoPanes()
    const divider = document.querySelector('[data-dockkit-divider]')
    if (divider === null) throw new Error('expected a divider between the two panes')
    // A click on the divider.
    drag(divider, [420, 300], [420, 300])
    // A drag returned to where it began.
    drag(divider, [420, 300], [504, 300], false)
    fireEvent.pointerMove(window, { pointerId: 7, clientX: 420, clientY: 300 })
    fireEvent.pointerUp(window, { pointerId: 7, clientX: 420, clientY: 300 })
    expect(intents.resizeSplit).not.toHaveBeenCalled()
    // A real move still reports, once.
    drag(divider, [420, 300], [504, 300])
    expect(intents.resizeSplit).toHaveBeenCalledTimes(1)
  })

  it('reports nothing along a split that has no measured extent', () => {
    const { intents, columnId } = withColumn(box(420, 0, 420, 0))
    const divider = document.querySelector(`[data-dockkit-divider="${columnId}:0"]`)
    if (divider === null) throw new Error('expected the column divider')
    drag(divider, [630, 300], [630, 360])
    expect(intents.resizeSplit).not.toHaveBeenCalled()
  })

  it('previews the fractions while the divider moves and reports the net result once', () => {
    const { intents, first, second } = twoPanes()
    const divider = document.querySelector('[data-dockkit-divider]')
    if (divider === null) throw new Error('expected a divider between the two panes')
    const splitId = divider.getAttribute('data-dockkit-divider')?.split(':')[0]
    // The split spans 840px, so 84px of travel is a tenth of it.
    drag(divider, [420, 300], [504, 300], false)
    const cell = (index: number): number =>
      Number(document.querySelector<HTMLElement>(`[data-dockkit-cell="${splitId}:${index}"]`)?.style.flexGrow)
    expect(cell(0)).toBeCloseTo(0.6)
    expect(cell(1)).toBeCloseTo(0.4)
    fireEvent.pointerUp(window, { pointerId: 7, clientX: 504, clientY: 300 })
    expect(intents.resizeSplit).toHaveBeenCalledTimes(1)
    const [reportedSplit, sizes] = intents.resizeSplit.mock.calls[0] as [string, readonly number[]]
    expect(reportedSplit).toBe(splitId)
    expect(sizes[0]).toBeCloseTo(0.6)
    expect(sizes[1]).toBeCloseTo(0.4)
    // The recorded fractions come back through the state; the preview is gone.
    expect(cell(0)).toBeCloseTo(0.5)
    expect(intents.placeTab).not.toHaveBeenCalled()
    expect([first, second]).toHaveLength(2)
  })
})

describe('FloatLayer', () => {
  it.each([
    { fullscreen: false, savedY: 0, displayedY: 60 },
    { fullscreen: true, savedY: 0, displayedY: 20 },
    { fullscreen: false, savedY: 80, displayedY: 80 },
    { fullscreen: true, savedY: 80, displayedY: 80 },
  ])('starts move and resize at $displayedY for saved y=$savedY, fullscreen=$fullscreen without layout reads', ({ fullscreen, savedY, displayedY }) => {
    const root = document.documentElement
    const attributes = ['data-windows-titlebar', 'data-fullscreen', 'style'].map(name => [name, root.getAttribute(name)] as const)
    onTestFinished(() => {
      for (const [name, value] of attributes) {
        if (value === null) root.removeAttribute(name)
        else root.setAttribute(name, value)
      }
    })
    root.setAttribute('data-windows-titlebar', '')
    root.toggleAttribute('data-fullscreen', fullscreen)
    root.style.setProperty('--dsw-windows-titlebar-height', '40px')
    const { intents, paneId, panel } = floating(savedY)
    const measure = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect')
    const computedStyle = vi.spyOn(window, 'getComputedStyle')
    drag(panel.querySelector('[data-dockkit-float-grip]')!, [150, displayedY + 10], [170, displayedY + 30])
    expect(intents.moveFloat).toHaveBeenCalledWith(paneId, 120, displayedY + 20)
    drag(panel.querySelector('[data-dockkit-float-resize]')!, [400, displayedY + 200], [420, displayedY + 220])
    expect(intents.resizeFloat).toHaveBeenCalledWith(paneId, { x: 100, y: displayedY, width: 320, height: 220 })
    expect(measure).not.toHaveBeenCalled()
    expect(computedStyle).not.toHaveBeenCalled()
  })

  /** Two floating panels, `lower` under `upper`, with `upper` active. */
  function twoFloats(): {
    intents: ReturnType<typeof spyIntents>
    lower: PaneId
    upper: PaneId
    panel: (paneId: PaneId) => HTMLElement
    part: (attribute: string, paneId: PaneId) => Element
  } {
    const controller = seededController()
    const first = controller.openContent({ contentId: 'orsus-resource://file/session/s/a.txt', title: 'a.txt', kind: 'file' })
    const second = controller.openContent({ contentId: 'orsus-resource://file/session/s/b.txt', title: 'b.txt', kind: 'file' })
    const lower = controller.floatTab(first, { x: 100, y: 80, width: 300, height: 200 })
    const upper = controller.floatTab(second, { x: 500, y: 80, width: 300, height: 200 })
    const intents = spyIntents()
    render(<FloatLayer state={controller.getSnapshot().state} intents={intents} labels={TEST_LABELS} renderTab={() => null} />)
    const part = (attribute: string, paneId: PaneId): Element => {
      const element = document.querySelector(`[${attribute}="${paneId}"]`)
      if (element === null) throw new Error(`expected ${attribute} of ${paneId}`)
      return element
    }
    const panel = (paneId: PaneId): HTMLElement => {
      const element = document.querySelector<HTMLElement>(`[data-dockkit-float="${paneId}"]`)
      if (element === null) throw new Error(`expected the panel ${paneId}`)
      return element
    }
    return { intents, lower, upper, panel, part }
  }

  /** One floating panel over a spied intent set. */
  function floating(y = 80): {
    intents: ReturnType<typeof spyIntents>
    paneId: PaneId
    tabId: TabId
    panel: HTMLElement
  } {
    const controller = seededController()
    const tabId = controller.openContent({ contentId: 'orsus-resource://file/session/s/a.txt', title: 'a.txt', kind: 'file' })
    const paneId = controller.floatTab(tabId, { x: 100, y, width: 300, height: 200 })
    const intents = spyIntents()
    render(
      <FloatLayer
        state={controller.getSnapshot().state}
        intents={intents}
        labels={TEST_LABELS}
        renderTab={tab => <p data-testid="float-body">{tab.title}</p>}
      />,
    )
    const panel = document.querySelector<HTMLElement>(`[data-dockkit-float="${paneId}"]`)
    if (panel === null) throw new Error('expected a floating panel')
    return { intents, paneId, tabId, panel }
  }

  it('draws one panel per floating pane, without a tab strip', () => {
    const { intents } = floating()
    expect(screen.getByTestId('float-body').textContent).toBe('a.txt')
    expect(screen.queryByRole('tablist')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: TEST_LABELS.dockFloat }))
    expect(intents.unfloatPane).toHaveBeenCalledTimes(1)
  })

  it('closes a floating panel through its own control', () => {
    const { intents, tabId } = floating()
    fireEvent.click(screen.getByRole('button', { name: TEST_LABELS.closeTab }))
    expect(intents.closeTab).toHaveBeenCalledWith(tabId)
  })

  it('raises a panel on a press on its body, but not from a press on its controls, grip, or corner', () => {
    const { intents, lower, panel, part } = twoFloats()
    fireEvent.pointerDown(panel(lower))
    expect(intents.focusPane).toHaveBeenCalledWith(lower)
    fireEvent.pointerDown(part('data-dockkit-float-dock', lower))
    fireEvent.pointerDown(part('data-dockkit-float-close', lower))
    fireEvent.pointerDown(part('data-dockkit-float-grip', lower), { clientX: 150, clientY: 90, pointerId: 7, button: 0 })
    fireEvent.pointerDown(part('data-dockkit-float-resize', lower), { clientX: 400, clientY: 280, pointerId: 8, button: 0 })
    expect(intents.focusPane).toHaveBeenCalledTimes(1)
  })

  it('records nothing for a press on the panel that is active and on top already', () => {
    const { intents, upper, panel, part } = twoFloats()
    fireEvent.pointerDown(panel(upper))
    // A grip or corner press released in place is a click on the same panel.
    drag(part('data-dockkit-float-grip', upper), [550, 90], [550, 90])
    drag(part('data-dockkit-float-resize', upper), [800, 280], [800, 280])
    expect(intents.focusPane).not.toHaveBeenCalled()
    expect(intents.moveFloat).not.toHaveBeenCalled()
    expect(intents.resizeFloat).not.toHaveBeenCalled()
  })

  it('raises the active panel when another has been drawn over it', () => {
    const controller = seededController()
    const first = controller.openContent({ contentId: 'orsus-resource://file/session/s/a.txt', title: 'a.txt', kind: 'file' })
    const second = controller.openContent({ contentId: 'orsus-resource://file/session/s/b.txt', title: 'b.txt', kind: 'file' })
    const lower = controller.floatTab(first, { x: 100, y: 80, width: 300, height: 200 })
    const upper = controller.floatTab(second, { x: 500, y: 80, width: 300, height: 200 })
    // Focus on the lower panel while the upper stays on top: only a recorded
    // focus snapshot puts the layout there, as an undo does.
    const buried = applyOp(controller.getSnapshot().state, {
      type: 'restoreFocus', activePaneId: lower, floats: [lower, upper], paneActiveTabs: {},
    }).state
    const intents = spyIntents()
    render(<FloatLayer state={buried} intents={intents} labels={TEST_LABELS} renderTab={() => null} />)
    const panel = document.querySelector(`[data-dockkit-float="${lower}"]`)
    if (panel === null) throw new Error('expected the lower panel')
    fireEvent.pointerDown(panel)
    expect(intents.focusPane).toHaveBeenCalledWith(lower)
  })

  it('moves a panel by its grip as one intent, previewing the position and the panel on top', () => {
    const controller = seededController()
    const first = controller.openContent({ contentId: 'orsus-resource://file/session/s/a.txt', title: 'a.txt', kind: 'file' })
    const second = controller.openContent({ contentId: 'orsus-resource://file/session/s/b.txt', title: 'b.txt', kind: 'file' })
    const lower = controller.floatTab(first, { x: 100, y: 80, width: 300, height: 200 })
    controller.floatTab(second, { x: 500, y: 80, width: 300, height: 200 })
    const intents = spyIntents()
    render(<FloatLayer state={controller.getSnapshot().state} intents={intents} labels={TEST_LABELS} renderTab={() => null} />)
    const panel = document.querySelector<HTMLElement>(`[data-dockkit-float="${lower}"]`)
    const grip = document.querySelector(`[data-dockkit-float-grip="${lower}"]`)
    if (panel === null || grip === null) throw new Error('expected the lower panel')
    expect(panel.style.zIndex).toBe('1')

    drag(grip, [150, 90], [180, 110], false)
    expect(panel.style.left).toBe('130px')
    expect(panel.style.top).toBe('max(var(--dsw-dockkit-float-top, 0px), 100px)')
    // Mid-gesture the panel draws on top, as the move it records will leave it.
    expect(panel.style.zIndex).toBe('3')
    fireEvent.pointerUp(window, { pointerId: 7, clientX: 180, clientY: 110 })
    expect(intents.moveFloat).toHaveBeenCalledWith(lower, 130, 100)
    expect(intents.moveFloat).toHaveBeenCalledTimes(1)
    expect(intents.focusPane).not.toHaveBeenCalled()
    // The recorded rectangle and depth are drawn again once the preview clears.
    expect(panel.style.left).toBe('100px')
    expect(panel.style.zIndex).toBe('1')
  })

  it('treats a press on the grip or corner released where it began as a click that raises the panel', () => {
    const { intents, lower, part } = twoFloats()
    drag(part('data-dockkit-float-grip', lower), [150, 90], [150, 90])
    drag(part('data-dockkit-float-resize', lower), [400, 280], [400, 280])
    expect(intents.focusPane).toHaveBeenCalledTimes(2)
    expect(intents.focusPane).toHaveBeenCalledWith(lower)
    expect(intents.moveFloat).not.toHaveBeenCalled()
    expect(intents.resizeFloat).not.toHaveBeenCalled()
  })

  it('resizes from the corner as one intent, holding the minimum size', () => {
    const { intents, paneId, panel } = floating()
    const corner = document.querySelector(`[data-dockkit-float-resize="${paneId}"]`)
    if (corner === null) throw new Error('expected a resize corner')
    drag(corner, [400, 280], [440, 310], false)
    expect(panel.style.width).toBe('340px')
    expect(panel.style.height).toBe('230px')
    fireEvent.pointerMove(window, { pointerId: 7, clientX: -1000, clientY: -1000 })
    expect(panel.style.width).toBe(`${FLOAT_MIN_SIZE.width}px`)
    fireEvent.pointerUp(window, { pointerId: 7, clientX: -1000, clientY: -1000 })
    expect(intents.resizeFloat).toHaveBeenCalledWith(paneId, { x: 100, y: 80, ...FLOAT_MIN_SIZE })
    expect(intents.resizeFloat).toHaveBeenCalledTimes(1)
    expect(intents.focusPane).not.toHaveBeenCalled()
  })

  it('stacks panels in the model z order', () => {
    const controller = seededController()
    const first = controller.openContent({ contentId: 'orsus-resource://file/session/s/a.txt', title: 'a.txt', kind: 'file' })
    const second = controller.openContent({ contentId: 'orsus-resource://file/session/s/b.txt', title: 'b.txt', kind: 'file' })
    controller.floatTab(first)
    controller.floatTab(second)
    render(
      <FloatLayer
        state={controller.getSnapshot().state}
        intents={spyIntents()}
        labels={TEST_LABELS}
        renderTab={() => null}
      />,
    )
    const zIndexes = screen.getAllByRole('banner').map(header => header.parentElement?.style.zIndex)
    expect(zIndexes).toEqual(['1', '2'])
  })
})

describe('tab title marks', () => {
  it('marks the spans that hold a glyph, as the embedder redraws them', async () => {
    const tab = { id: 't' as TabId, kind: 'text', title: 'Notes' } as TabRecord
    const view = render(<TabTitle tab={tab} render={() => <><span data-testid="glyph"><svg /></span><span data-testid="text">Notes</span></>} />)
    const marked = () => ['glyph', 'text'].map(id => screen.getByTestId(id).hasAttribute('data-dockkit-title-glyph'))
    expect(marked()).toEqual([true, false])
    await act(async () => { screen.getByTestId('glyph').replaceChildren() })
    expect(marked()).toEqual([false, false])
    view.unmount()
  })
})

describe('surface chrome', () => {
  it('renders the embedder\'s controls once, at the end of the one strip', () => {
    const controller = seededController()
    controller.setExpanded(true)
    controller.splitPane()
    render(
      <DockSurface
        state={controller.getSnapshot().state}
        canSplit
        intents={controller}
        labels={TEST_LABELS}
        renderTab={tab => <p>{tab.contentId}</p>}
        chrome={<button type="button">chrome</button>}
      />,
    )
    const hosts = screen.getAllByRole('button', { name: 'chrome' })
    expect(hosts).toHaveLength(1)
    const strip = hosts[0]?.closest('[data-dockkit-strip]')
    expect(strip?.lastElementChild?.hasAttribute('data-dockkit-strip-chrome')).toBe(true)
    expect(strip?.hasAttribute('data-dockkit-strip-has-chrome')).toBe(true)
    expect(hosts[0]?.closest('[data-dockkit-pane]')).toBeNull()
  })

  it('keeps a click on the chrome from focusing the pane: the embedder\'s controls report their own intents', () => {
    const controller = seededController()
    const intents = spyIntents()
    render(
      <DockSurface
        state={controller.getSnapshot().state}
        canSplit
        intents={intents}
        labels={TEST_LABELS}
        renderTab={tab => <p>{tab.contentId}</p>}
        chrome={<button type="button">chrome</button>}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'chrome' }))
    expect(intents.focusPane).not.toHaveBeenCalled()
  })

  it('renders no chrome host when the embedder supplies none', () => {
    const controller = seededController()
    renderSurface(controller, spyIntents())
    expect(document.querySelector('[data-dockkit-strip-chrome]')).toBeNull()
    expect(document.querySelector('[data-dockkit-strip-has-chrome]')).toBeNull()
  })

  // Layout itself is the stylesheet's; what the DOM promises is that every
  // chip and drop caret sits inside the strip's one shrinking box, and that the
  // controls after it are the strip's own children, in this order.
  it('keeps the chips in their own box ahead of the add, split, and chrome controls', () => {
    const controller = seededController()
    controller.openContent({ contentId: 'orsus-resource://file/session/s/a.txt', title: 'a.txt', kind: 'file' })
    const snapshot = controller.getSnapshot()
    render(
      <DockSurface
        state={snapshot.state}
        canSplit
        intents={controller}
        labels={TEST_LABELS}
        renderTab={tab => <p>{tab.contentId}</p>}
        chrome={<button type="button">chrome</button>}
      />,
    )
    const strip = document.querySelector('[data-dockkit-strip]')
    const role = (child: Element): string => {
      if (child.hasAttribute('data-dockkit-strip-tabs')) return 'tabs'
      if (child.hasAttribute('data-dockkit-add-tab')) return 'add'
      if (child.hasAttribute('data-dockkit-split-button') || child.querySelector('[data-dockkit-split-button]')) return 'split'
      if (child.hasAttribute('data-dockkit-strip-chrome')) return 'chrome'
      return 'other'
    }
    expect([...(strip?.children ?? [])].map(role)).toEqual(['tabs', 'add', 'split', 'chrome'])
    expect(strip?.querySelectorAll('[data-dockkit-strip-tabs] [data-dockkit-tab]')).toHaveLength(2)
    expect(strip?.querySelectorAll(':scope > [data-dockkit-tab]')).toHaveLength(0)
  })
})

describe('one strip over split panes', () => {
  /** A split along either axis: the first pane holds the seed and a file, the second, focused, its seed. */
  function split(axis: 'row' | 'column') {
    const controller = seededController()
    controller.setExpanded(true)
    controller.splitPane()
    const [first, second] = dockPaneIds(controller.getSnapshot().state)
    if (first === undefined || second === undefined) throw new Error('expected two docked panes')
    if (axis === 'column') {
      const moved = getPane(controller.getSnapshot().state, second).tabs[0]!
      controller.placeTab(moved, first, 1)
      controller.dropTab(moved, first, 'bottom')
    }
    const panes = dockPaneIds(controller.getSnapshot().state)
    const file = controller.openContent({ contentId: 'resource:a', title: 'a.txt', kind: 'file', paneId: panes[0]! })
    controller.focusPane(panes[1]!)
    const state = controller.getSnapshot().state
    const seeds = panes.map(id => getPane(state, id).tabs[0]!)
    return { controller, state, panes, file, seeds }
  }
  const attribute = (name: string): (string | null)[] => screen.getAllByRole('tab').map(tab => tab.getAttribute(name))

  it.each(['row', 'column'] as const)('draws one tablist for a %s split, selecting the focused pane\'s tab and ringing every visible one', (axis) => {
    const { controller, panes, file, seeds } = split(axis)
    renderSurface(controller, spyIntents())
    expect(screen.getAllByRole('tablist')).toHaveLength(1)
    expect(attribute('data-dockkit-tab')).toEqual([seeds[0], file, seeds[1]])
    expect(attribute('data-dockkit-pane-of')).toEqual([panes[0], panes[0], panes[1]])
    expect(attribute('aria-selected')).toEqual(['false', 'false', 'true'])
    expect(attribute('data-dockkit-tab-shown')).toEqual([null, 'true', 'true'])
    expect(screen.getAllByRole('tab').map(tab => tab.tabIndex)).toEqual([-1, -1, 0])
    expect(document.querySelectorAll('[data-dockkit-strip]')).toHaveLength(1)
    expect(document.querySelector('[data-dockkit-pane] [data-dockkit-strip]')).toBeNull()
    // The focused pane carries the leading-edge mark.
    expect([...document.querySelectorAll('[data-dockkit-pane-marked]')].map(el => el.getAttribute('data-dockkit-pane'))).toEqual([panes[1]])
    // Each visible tab controls its own pane's panel, which it labels; a hidden tab controls none.
    const tabs = screen.getAllByRole('tab')
    for (const [chip, pane] of [[tabs[1]!, panes[0]!], [tabs[2]!, panes[1]!]] as const) {
      const panel = document.getElementById(chip.getAttribute('aria-controls')!)
      expect(panel?.getAttribute('role')).toBe('tabpanel')
      expect(panel?.closest('[data-dockkit-pane]')?.getAttribute('data-dockkit-pane')).toBe(pane)
      expect(panel?.getAttribute('aria-labelledby')).toBe(chip.id)
    }
    expect(tabs[0]!.hasAttribute('aria-controls')).toBe(false)
  })

  it('moves focus over all docked tabs with the arrows, Home and End', () => {
    const { controller } = split('row')
    renderSurface(controller, spyIntents())
    const [seed, file, other] = screen.getAllByRole('tab')
    other!.focus()
    fireEvent.keyDown(other!, { key: 'ArrowLeft' })
    expect(document.activeElement).toBe(file)
    fireEvent.keyDown(file!, { key: 'ArrowRight' })
    expect(document.activeElement).toBe(other)
    fireEvent.keyDown(other!, { key: 'ArrowRight' })
    expect(document.activeElement).toBe(seed)
    fireEvent.keyDown(seed!, { key: 'End' })
    expect(document.activeElement).toBe(other)
    fireEvent.keyDown(other!, { key: 'Home' })
    expect(document.activeElement).toBe(seed)
  })

  it('focuses a pane by selecting its tab', () => {
    const { controller, file, panes } = split('row')
    const surface = () => (
      <DockSurface state={controller.getSnapshot().state} canSplit intents={controller} labels={TEST_LABELS} renderTab={() => null} />
    )
    const view = render(surface())
    fireEvent.click(document.querySelector(`[data-dockkit-tab="${file}"]`)!)
    expect(controller.getSnapshot().state.activePaneId).toBe(panes[0])
    view.rerender(surface())
    expect(screen.getByRole('tab', { name: /a\.txt/u }).getAttribute('aria-selected')).toBe('true')
  })

  it('rings and marks nothing while one pane is docked', () => {
    renderSurface(seededController(), spyIntents())
    expect(document.querySelector('[data-dockkit-tab-shown]')).toBeNull()
    expect(document.querySelector('[data-dockkit-pane-marked]')).toBeNull()
  })

  it('keeps one tab in the tab order when the focused pane is empty of a selection', () => {
    renderSurface(new DockController(), spyIntents())
    expect(screen.queryByRole('tab')).toBeNull()
    expect(screen.getByRole('tablist')).toBeDefined()
  })
})

describe('a controller satisfies the intent contract', () => {
  it('accepts a DockController wherever DockIntents is required', () => {
    const controller = seededController()
    const intents: DockIntents = controller
    renderSurface(controller, intents)
    fireEvent.click(screen.getByRole('button', { name: TEST_LABELS.splitPane }))
    // One click, one entry: the split seeded its new pane, and that seating is
    // what decides the active pane — the control's click reports nothing else.
    expect(controller.ops.map(op => op.type)).toEqual(['split', 'openTab'])
  })
})

describe('fileTab', () => {
  it('builds a content tab the kit treats as opaque', () => {
    expect(fileTab(asTab('t1'), 'orsus-resource://file/session/s/x', 'x').kind).toBe('file')
  })
})
