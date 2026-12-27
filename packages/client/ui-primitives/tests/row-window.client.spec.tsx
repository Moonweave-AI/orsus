// @vitest-environment jsdom
/** Windowed rows: what is drawn, and what keeps the reader's place while heights and rows change. */
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useRowWindow, type RowWindow } from '../src/row-window.ts'

/** Heights the fake layout gives rows that differ from 100px. */
const taller = new Map<string, number>()
const observers = new Set<() => void>()
let scrollTop = 0
let handle: RowWindow

beforeEach(() => {
  taller.clear()
  observers.clear()
  scrollTop = 0
  vi.stubGlobal('ResizeObserver', class {
    constructor(private readonly resized: () => void) { observers.add(resized) }
    observe() {}
    unobserve() {}
    disconnect() { observers.delete(this.resized) }
  })
  const heightOf = (element: Element): number => {
    const key = element.getAttribute('data-window-row')
    return key === null ? Number.parseFloat((element as HTMLElement).style.height) || 0 : taller.get(key) ?? 100
  }
  const contentHeight = (list: Element) => [...list.children].reduce((sum, child) => sum + heightOf(child), 0)
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return this.hasAttribute('data-window-row') ? heightOf(this) : 0
  })
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    if (this.hasAttribute('data-scroller')) return new DOMRect(0, 0, 800, 600)
    if (this.hasAttribute('data-list')) return new DOMRect(0, -scrollTop, 800, contentHeight(this))
    const list = this.parentElement as Element
    let top = -scrollTop
    for (const child of list.children) {
      if (child === this) break
      top += heightOf(child)
    }
    return new DOMRect(0, top, 800, heightOf(this))
  })
  vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockImplementation(function (this: Element) {
    return this.hasAttribute('data-scroller') ? contentHeight(this.firstElementChild as Element) : 0
  })
  vi.spyOn(Element.prototype, 'clientHeight', 'get').mockImplementation(function (this: Element) {
    return this.hasAttribute('data-scroller') ? 600 : 0
  })
  vi.spyOn(Element.prototype, 'scrollTop', 'get').mockImplementation(() => scrollTop)
  vi.spyOn(Element.prototype, 'scrollTop', 'set').mockImplementation((value: number) => { scrollTop = value })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function List({ count, end, pinned }: { count: number; end?: boolean; pinned?: readonly string[] }) {
  const keys = Array.from({ length: count }, (_, index) => `k${index}`)
  handle = useRowWindow({ keys, estimate: 100, end, pinned })
  return (
    <div data-scroller="" style={{ overflowY: 'auto' }}>
      <div data-list="" ref={handle.ref}>
        {handle.segments.map(segment => segment.index === undefined
          ? <div key={segment.key} style={{ height: segment.space }} />
          : <div key={segment.key} {...handle.row(segment.index)}>{segment.key}</div>)}
      </div>
    </div>
  )
}

const keysDrawn = () => [...document.querySelectorAll('[data-window-row]')].map(row => row.getAttribute('data-window-row'))
const scrollTo = (value: number) => {
  scrollTop = value
  act(() => { fireEvent.scroll(document) })
}

describe('useRowWindow', () => {
  it('draws a short list whole, without places', () => {
    render(<List count={50} />)
    expect(keysDrawn()).toHaveLength(50)
    expect(document.querySelector('[aria-setsize]')).toBeNull()
  })

  it('draws the rows near the window and holds the height of the rest', () => {
    render(<List count={1000} />)
    scrollTo(50_000)
    expect(keysDrawn()).toContain('k500')
    expect(keysDrawn().length).toBeLessThan(30)
    const list = document.querySelector('[data-list]') as Element
    expect(list.getBoundingClientRect().height).toBe(100_000)
  })

  it('keeps the text in view where it was when a row above it grows late', () => {
    render(<List count={1000} />)
    scrollTo(50_000)
    scrollTo(50_000)
    const row = () => document.querySelector('[data-window-row="k500"]') as Element
    const at = row().getBoundingClientRect().top
    taller.set('k498', 340)
    act(() => { for (const resized of observers) resized() })
    expect(row().getBoundingClientRect().top).toBe(at)
    expect(scrollTop).toBe(50_240)
    // An observer that reports unchanged heights moves nothing.
    act(() => { for (const resized of observers) resized() })
    expect(scrollTop).toBe(50_240)
  })

  it('opens at the end and stays there while rows are added', () => {
    const view = render(<List count={1000} end />)
    expect(scrollTop).toBe(100_000)
    scrollTo(99_400)
    view.rerender(<List count={1010} end />)
    expect(scrollTop).toBe(101_000)
    // A reader who went up is left where they are.
    scrollTo(20_000)
    view.rerender(<List count={1020} end />)
    expect(scrollTop).toBe(20_000)
  })

  it('keeps pinned rows drawn and brings an asked row into view', () => {
    const view = render(<List count={1000} pinned={['k900']} />)
    scrollTo(0)
    expect(keysDrawn()).toContain('k900')
    expect(keysDrawn()).not.toContain('k800')
    const into = vi.fn()
    Element.prototype.scrollIntoView = into
    try {
      expect(handle.reveal('missing')).toBe(false)
      act(() => { expect(handle.reveal('k700')).toBe(true) })
      expect(keysDrawn()).toContain('k700')
      expect(into).toHaveBeenCalledWith({ block: 'center' })
    } finally {
      delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView
    }
    view.unmount()
    expect(observers.size).toBe(0)
  })
})
