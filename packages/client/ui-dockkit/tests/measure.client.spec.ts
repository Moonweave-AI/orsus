// @vitest-environment jsdom
/**
 * The DOM side of the room rule, over a hand-built pane tree: which rectangles
 * and computed styles feed `halvesFit`, and what an unmeasured pane reads as.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { fitOf, measurePaneFits, paneElements, sameFits } from '../src/components/measure.ts'
import type { HalvesFit, Rect } from '../src/engine/geometry.ts'
import { asPane } from './fixtures.client.ts'

/** Give one element a fixed rectangle, as a browser's layout would. */
function lay(element: HTMLElement, rect: Rect): void {
  element.getBoundingClientRect = (): DOMRect => ({
    ...rect, top: rect.y, left: rect.x, right: rect.x + rect.width, bottom: rect.y + rect.height, toJSON: () => ({}),
  })
}

/** A bare pane element. */
function pane(id: string, width: number): HTMLElement {
  const element = document.createElement('section')
  element.dataset.dockkitPane = id
  lay(element, { x: 0, y: 0, width, height: 600 })
  return element
}

/** The surface's one strip, `fixed` px of controls beside its 60px chip box. */
function strip(fixed = 104): HTMLElement {
  const element = document.createElement('div')
  element.dataset.dockkitStrip = 'p'
  lay(element, { x: 0, y: 0, width: fixed + 60, height: 54 })
  const chips = document.createElement('div')
  chips.dataset.dockkitStripTabs = 'p'
  lay(chips, { x: 0, y: 0, width: 60, height: 34 })
  element.append(chips)
  return element
}

/** A surface root in the document, so computed styles resolve. */
function surface(): HTMLElement {
  const root = document.createElement('div')
  document.body.append(root)
  return root
}

afterEach(() => { document.body.replaceChildren() })

describe('measurePaneFits', () => {
  it('keys every pane by the id it carries, and reads an unlaid pane as fitting', () => {
    const root = surface()
    const bare = document.createElement('section')
    bare.dataset.dockkitPane = 'bare'
    root.append(strip(), pane('wide', 520), bare)
    expect(paneElements(root).map(([id]) => id)).toEqual(['wide', 'bare'])
    const fits = measurePaneFits(root)
    expect(fits.get(asPane('wide'))).toEqual({ row: true, column: true })
    expect(fits.get(asPane('bare'))).toEqual({ row: true, column: true })
  })

  it('holds every pane to the one strip above them', () => {
    const root = surface()
    root.append(strip(), pane('wide', 520), pane('narrow', 308))
    const fits = measurePaneFits(root)
    // 104px of controls plus one 98px chip: halves of 260 fit, halves of 154 do not.
    expect(fits.get(asPane('wide'))?.row).toBe(true)
    expect(fits.get(asPane('narrow'))?.row).toBe(false)
  })

  it('leaves a shown split control and its gap out of the fixed part when blocked controls hide', () => {
    const root = surface()
    const shared = strip()
    shared.style.columnGap = '4px'
    const control = document.createElement('button')
    control.dataset.dockkitSplitButton = 'p'
    shared.append(control)
    root.append(shared, pane('p', 340))
    lay(control, { x: 0, y: 0, width: 28, height: 28 })
    expect(measurePaneFits(root).get(asPane('p'))?.row).toBe(false)
    expect(measurePaneFits(root, true).get(asPane('p'))?.row).toBe(true)
    lay(control, { x: 0, y: 0, width: 0, height: 0 })
    expect(measurePaneFits(root, true).get(asPane('p'))?.row).toBe(false)
  })
})

describe('fitOf', () => {
  it('answers from the map, and takes an unmeasured pane to fit', () => {
    const blocked: HalvesFit = { row: false, column: true }
    const fits = new Map([[asPane('p'), blocked]])
    expect(fitOf(fits, asPane('p'))).toBe(blocked)
    expect(fitOf(fits, asPane('q'))).toEqual({ row: true, column: true })
  })
})

describe('sameFits', () => {
  const fit: HalvesFit = { row: true, column: false }

  it('agrees only when both name the same panes with the same readings', () => {
    expect(sameFits(new Map([[asPane('a'), fit]]), new Map([[asPane('a'), { ...fit }]]))).toBe(true)
    expect(sameFits(new Map([[asPane('a'), fit]]), new Map())).toBe(false)
    expect(sameFits(new Map([[asPane('a'), fit]]), new Map([[asPane('b'), fit]]))).toBe(false)
    expect(sameFits(new Map([[asPane('a'), fit]]), new Map([[asPane('a'), { row: false, column: false }]]))).toBe(false)
    expect(sameFits(new Map([[asPane('a'), fit]]), new Map([[asPane('a'), { row: true, column: true }]]))).toBe(false)
  })
})
