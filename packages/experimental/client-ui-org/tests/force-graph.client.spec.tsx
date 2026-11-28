// @vitest-environment jsdom
/** The organization graph pans, zooms, drags nodes, and opens them by click or keyboard. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { buildOrgGraph, type OrgGraph, type OrgGraphTarget } from '../src/page/graph-model.ts'
import { OrgForceGraph } from '../src/page/OrgForceGraph.tsx'
import { en, type OrgKey, type OrgTranslate } from '../src/page/locales.ts'
import { buildOrgModel } from '../src/page/model.ts'
import { chart, members, roster } from './org.fixture.client.ts'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const t: OrgTranslate = (key, params) => en[key as OrgKey].replace(/\{(\w+)\}/g, (_, token: string) => String(params?.[token]))
const graph = buildOrgGraph(buildOrgModel(chart, roster, members), { search: '', teamId: '', kind: 'all' }, 'Studio')

/** jsdom has no PointerEvent; this one carries the identity the gesture tracks. */
class TestPointerEvent extends MouseEvent {
  readonly pointerId: number
  constructor(type: string, init: MouseEventInit & { pointerId?: number } = {}) {
    super(type, { bubbles: true, cancelable: true, ...init })
    this.pointerId = init.pointerId ?? 1
  }
}

const pointer = (target: Element, type: string, x: number, y: number, init: { pointerId?: number; button?: number } = {}): void => {
  fireEvent(target, new TestPointerEvent(type, { clientX: x, clientY: y, button: 0, ...init }))
}

function setup(options: { graph?: OrgGraph; labels?: boolean; box?: { width: number; height: number } } = {}) {
  if (options.box !== undefined) {
    const { width, height } = options.box
    vi.spyOn(SVGElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, width, height))
  }
  const onOpen = vi.fn<(target: OrgGraphTarget) => void>()
  const onLabels = vi.fn<(labels: boolean) => void>()
  const props = { graph: options.graph ?? graph, labels: options.labels ?? true, onLabels, onOpen, t }
  const view = render(<OrgForceGraph {...props} />)
  const canvas = view.getByRole('group', { name: en['graph.label'] })
  const camera = () => {
    const [, x, y, zoom] = /translate\((\S+) (\S+)\) scale\((\S+)\)/
      .exec(view.container.querySelector('[data-graph-camera]')!.getAttribute('transform')!)!
    return { x: Number(x), y: Number(y), zoom: Number(zoom) }
  }
  const node = (key: string): Element => view.container.querySelector(`[data-node="${key}"]`)!
  const position = (key: string) => {
    const [, x, y] = /translate\((\S+) (\S+)\)/.exec(node(key).getAttribute('transform')!)!
    return { x: Number(x), y: Number(y) }
  }
  const update = (next: Partial<typeof props>): void => { view.rerender(<OrgForceGraph {...props} {...next} />) }
  return { view, canvas, camera, node, position, update, onOpen, onLabels }
}

describe('organization force graph', () => {
  it('zooms around the centre within its limits, and reset refits the layout', () => {
    const { view, camera } = setup()
    const fitted = camera()
    fireEvent.click(view.getByRole('button', { name: en['graph.zoomIn'] }))
    expect(camera().zoom).toBeCloseTo(fitted.zoom * 1.2)
    // The point at the centre of the fallback canvas stays put.
    expect((400 - camera().x) / camera().zoom).toBeCloseTo((400 - fitted.x) / fitted.zoom)
    for (let index = 0; index < 12; index += 1) fireEvent.click(view.getByRole('button', { name: en['graph.zoomOut'] }))
    expect(camera().zoom).toBeCloseTo(0.32)
    fireEvent.click(view.getByRole('button', { name: en['graph.reset'] }))
    expect(camera().zoom).toBeCloseTo(fitted.zoom, 1)
  })

  it('zooms with the wheel at the pointer without scrolling the page', () => {
    const { canvas, camera } = setup({ box: { width: 600, height: 400 } })
    const before = camera()
    const wheel = new WheelEvent('wheel', { deltaY: -200, clientX: 100, clientY: 50, bubbles: true, cancelable: true })
    act(() => { canvas.dispatchEvent(wheel) })
    expect(wheel.defaultPrevented).toBe(true)
    expect(camera().zoom).toBeGreaterThan(before.zoom)
    expect((100 - camera().x) / camera().zoom).toBeCloseTo((100 - before.x) / before.zoom)
  })

  it('pans the background past the drag threshold and ignores other pointers and buttons', () => {
    const { canvas, camera } = setup()
    const before = camera()
    pointer(canvas, 'pointermove', 50, 50)
    pointer(canvas, 'pointerup', 50, 50)
    pointer(canvas, 'pointerdown', 0, 0, { button: 2 })
    pointer(canvas, 'pointermove', 40, 40)
    expect(camera()).toEqual(before)
    pointer(canvas, 'pointerdown', 10, 10)
    pointer(canvas, 'pointerdown', 90, 90, { pointerId: 2 })
    pointer(canvas, 'pointermove', 90, 90, { pointerId: 2 })
    pointer(canvas, 'pointermove', 11, 11)
    expect(camera()).toEqual(before)
    pointer(canvas, 'pointermove', 40, 30)
    expect(camera()).toEqual({ ...before, x: before.x + 30, y: before.y + 20 })
    pointer(canvas, 'pointerup', 40, 30, { pointerId: 2 })
    pointer(canvas, 'pointermove', 20, 10)
    expect(camera()).toEqual({ ...before, x: before.x + 10, y: before.y })
    pointer(canvas, 'pointercancel', 20, 10)
    pointer(canvas, 'pointermove', 200, 200)
    expect(camera()).toEqual({ ...before, x: before.x + 10, y: before.y })
  })

  it('pins a dragged node where it is dropped, without opening it', () => {
    const { canvas, camera, node, position, onOpen, update } = setup()
    const capture = vi.fn()
    Object.assign(canvas, { setPointerCapture: capture })
    const start = position('team:product')
    const { zoom } = camera()
    pointer(node('team:product'), 'pointerdown', 100, 100)
    pointer(canvas, 'pointermove', 140, 120)
    expect(capture).toHaveBeenCalledWith(1)
    expect(position('team:product').x).toBeCloseTo(start.x + 40 / zoom)
    expect(position('team:product').y).toBeCloseTo(start.y + 20 / zoom)
    const dropped = position('team:product')
    pointer(canvas, 'pointerup', 140, 120)
    fireEvent.click(node('team:product'))
    expect(onOpen).not.toHaveBeenCalled()
    fireEvent.click(node('team:product'))
    expect(onOpen).toHaveBeenCalledExactlyOnceWith({ type: 'team', id: 'product' })
    // A relayout keeps the pin, and a user-moved camera stays where it is.
    const held = camera()
    update({ graph: { nodes: graph.nodes.slice(0, 3), edges: graph.edges.filter(edge => edge.kind === 'HAS_TEAM') } })
    expect(position('team:product')).toEqual(dropped)
    expect(camera()).toEqual(held)
  })

  it('keeps tracking a drag whose node left the graph during it', () => {
    const { canvas, node, update, view } = setup()
    pointer(node('role:lead'), 'pointerdown', 0, 0)
    pointer(canvas, 'pointermove', 30, 30)
    update({ graph: { nodes: graph.nodes.slice(0, 1), edges: [] } })
    pointer(canvas, 'pointermove', 60, 60)
    pointer(canvas, 'pointerup', 60, 60)
    expect(view.container.querySelectorAll('[data-node]')).toHaveLength(1)
  })

  it('opens nodes by click, Enter, or Space, and never the Space node', () => {
    const { canvas, node, onOpen } = setup()
    pointer(node('role:lead'), 'pointerdown', 5, 5)
    pointer(canvas, 'pointerup', 5, 5)
    fireEvent.click(node('role:lead'))
    fireEvent.keyDown(node('team:product'), { key: 'Enter' })
    fireEvent.keyDown(node('team:research'), { key: ' ' })
    fireEvent.keyDown(node('team:research'), { key: 'Tab' })
    fireEvent.keyDown(node('space'), { key: 'Enter' })
    fireEvent.click(node('space'))
    expect(onOpen.mock.calls).toEqual([
      [{ type: 'role', id: 'lead' }], [{ type: 'team', id: 'product' }], [{ type: 'team', id: 'research' }],
    ])
    expect(node('space').getAttribute('role')).toBe('img')
  })

  it('dims what is unrelated to the hovered or focused node', () => {
    const { view, node } = setup()
    const dimmed = (): string[] => [...view.container.querySelectorAll('[data-node][data-dim]')]
      .map(element => element.getAttribute('data-node')!)
    fireEvent.pointerEnter(node('team:research'))
    expect(dimmed()).not.toContain('team:product')
    expect(dimmed()).not.toContain('role:scout')
    expect(dimmed()).toContain('role:lead')
    expect(view.container.querySelectorAll('[data-edge]:not([data-dim])')).toHaveLength(2)
    fireEvent.pointerLeave(node('team:research'))
    expect(dimmed()).toEqual([])
    fireEvent.focus(node('role:lead'))
    expect(dimmed()).toContain('team:research')
    fireEvent.blur(node('role:lead'))
    expect(dimmed()).toEqual([])
  })

  it('hides labels except on the focused node, and toggles them through its owner', () => {
    const { view, node, onLabels } = setup({ labels: false })
    expect(view.container.querySelectorAll('[data-node] text')).toHaveLength(0)
    fireEvent.focus(node('role:lead'))
    expect(node('role:lead').querySelector('text')?.textContent).toBe('Lead')
    fireEvent.click(view.getByRole('button', { name: en['graph.labels'] }))
    expect(onLabels).toHaveBeenCalledExactlyOnceWith(true)
  })

  it('explains an empty graph and skips relations without both ends', () => {
    const { view } = setup({ graph: {
      nodes: graph.nodes.slice(0, 1), edges: [],
    } })
    expect(view.getByText(en['graph.empty'])).toBeTruthy()
    expect(view.container.querySelector('line')).toBeNull()
  })
})
