// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { GlyphPicker, type GlyphPickerLabels } from '../src/index.ts'
import { scrollOnMainThread } from '../src/main-thread-scroll.ts'

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

/** A 280px list holding 1000px of rows. */
function list(element: HTMLElement = document.createElement('div')): HTMLElement {
  Object.defineProperties(element, { scrollHeight: { value: 1000 }, clientHeight: { value: 280 } })
  if (!element.isConnected) document.body.append(element)
  return element
}

const wheel = (element: Element, init: WheelEventInit): boolean => {
  const event = new WheelEvent('wheel', { bubbles: true, cancelable: true, ...init })
  element.dispatchEvent(event)
  return event.defaultPrevented
}

const touch = (element: Element, type: string, at: number, y?: number): boolean => {
  const event = new Event(type, { bubbles: true, cancelable: true })
  Object.defineProperties(event, { touches: { value: y === undefined ? [] : [{ clientY: y }] }, timeStamp: { value: at } })
  element.dispatchEvent(event)
  return event.defaultPrevented
}

/** Collect animation frames so a test runs them one by one. */
function frames(): () => void {
  const queue: FrameRequestCallback[] = []
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => queue.push(callback))
  vi.stubGlobal('cancelAnimationFrame', () => { queue.length = 0 })
  return () => { for (let next = queue.shift(); next !== undefined; next = queue.shift()) next(0) }
}

describe('scrollOnMainThread', () => {
  it('moves the list itself for wheel input in pixels, lines and pages', () => {
    const element = list()
    scrollOnMainThread(element)
    expect(wheel(element, { deltaY: 100 })).toBe(true)
    expect(element.scrollTop).toBe(100)
    wheel(element, { deltaY: 1, deltaMode: 1 })
    expect(element.scrollTop).toBe(132)
    wheel(element, { deltaY: 1, deltaMode: 2 })
    expect(element.scrollTop).toBe(412)
  })

  it('leaves zoom, sideways input and input at either end to the browser', () => {
    const element = list()
    scrollOnMainThread(element)
    expect(wheel(element, { deltaY: -100 })).toBe(false)
    expect(wheel(element, { deltaX: 100 })).toBe(false)
    expect(wheel(element, { deltaY: 100, ctrlKey: true })).toBe(false)
    element.scrollTop = 720
    expect(wheel(element, { deltaY: 100 })).toBe(false)
    expect(element.scrollTop).toBe(720)
  })

  it('follows a finger and glides after a quick release', () => {
    const run = frames()
    const element = list()
    scrollOnMainThread(element)
    touch(element, 'touchstart', 0, 300)
    expect(touch(element, 'touchmove', 16, 260)).toBe(true)
    expect(element.scrollTop).toBe(40)
    touch(element, 'touchend', 20)
    run()
    expect(element.scrollTop).toBeGreaterThan(200)
  })

  it('ignores two fingers and a move without a start', () => {
    const element = list()
    scrollOnMainThread(element)
    expect(touch(element, 'touchmove', 0, 100)).toBe(false)
    const pinch = new Event('touchstart', { cancelable: true })
    Object.defineProperties(pinch, { touches: { value: [{ clientY: 1 }, { clientY: 2 }] } })
    element.dispatchEvent(pinch)
    expect(touch(element, 'touchmove', 16, 50)).toBe(false)
    // A second finger during a swipe, and a swipe past the top.
    touch(element, 'touchstart', 30, 100)
    expect(touch(element, 'touchmove', 46)).toBe(false)
    expect(touch(element, 'touchmove', 62, 200)).toBe(false)
    expect(element.scrollTop).toBe(0)
  })

  it('does not glide after a finger that rested, and stops listening when released', () => {
    const run = frames()
    const element = list()
    const release = scrollOnMainThread(element)
    touch(element, 'touchstart', 0, 300)
    touch(element, 'touchmove', 16, 260)
    touch(element, 'touchend', 500)
    run()
    expect(element.scrollTop).toBe(40)
    release()
    expect(wheel(element, { deltaY: 100 })).toBe(false)
  })
})

describe('GlyphPicker lists', () => {
  const labels: GlyphPickerLabels = {
    tabs: 'Kinds', icons: 'Icons', emoji: 'Emoji', searchIcons: 'Search icons', searchEmoji: 'Search emoji',
    clear: 'Clear', noIcons: 'No icons', noEmoji: 'No emoji', frequent: 'Frequent', remove: 'Remove',
  }

  it('scrolls the icon and the emoji list from the main thread', () => {
    render(<GlyphPicker
      labels={labels} onSelectEmoji={() => {}} icons={[{ id: 'a', label: 'A', keywords: 'a', glyph: 'a' }]}
      emojiGroups={[{ id: 'g', label: 'Group', items: [{ emoji: '😀', keywords: 'face' }] }]}
    />)
    for (const tab of ['Icons', 'Emoji']) {
      fireEvent.click(screen.getByRole('tab', { name: tab }))
      const element = list(screen.getByRole('group').parentElement!.parentElement!)
      expect(wheel(element, { deltaY: 100 }), tab).toBe(true)
    }
  })
})
