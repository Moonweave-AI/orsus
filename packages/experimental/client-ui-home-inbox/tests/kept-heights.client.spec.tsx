// @vitest-environment jsdom
/** Home reserves the section heights of the last visit while its content loads. */
import { act, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useKeptHeights } from '../src/home/kept-heights.ts'

const KEY = 'orsus.home.heights'

function Probe({ loading }: { loading: boolean }) {
  const { ref, heightOf } = useKeptHeights(loading)
  return <div ref={ref}><div data-home-slot="today" data-kept={heightOf('today') ?? 'none'} /></div>
}

const kept = (container: HTMLElement) => container.querySelector<HTMLElement>('[data-home-slot]')?.dataset['kept']

describe('useKeptHeights', () => {
  let report: (() => void) | undefined
  beforeEach(() => {
    localStorage.clear()
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: () => void) { report = callback }
      observe() { /* The test reports sizes itself. */ }
      disconnect() { report = undefined }
    })
  })
  afterEach(() => { vi.unstubAllGlobals() })

  it('stores the measured heights once the content is there and stops when Home closes', () => {
    const view = render(<Probe loading={false} />)
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 100, 403.6))
    act(() => { report?.() })
    expect(JSON.parse(localStorage.getItem(KEY) ?? '')).toEqual({ width: 0, heights: { today: 404 } })
    view.unmount()
    expect(report).toBeUndefined()
  })

  it('reserves a stored height only while loading', () => {
    localStorage.setItem(KEY, JSON.stringify({ width: 0, heights: { today: 404 } }))
    const view = render(<Probe loading />)
    expect(kept(view.container)).toBe('404')
    view.rerender(<Probe loading={false} />)
    expect(kept(view.container)).toBe('none')
  })

  it.each([
    ['another window width', JSON.stringify({ width: 390, heights: { today: 404 } })],
    ['damaged data', '{'],
    ['nothing stored', undefined],
  ])('reserves nothing for %s', (_name, stored) => {
    if (stored !== undefined) localStorage.setItem(KEY, stored)
    expect(kept(render(<Probe loading />).container)).toBe('none')
  })
})
