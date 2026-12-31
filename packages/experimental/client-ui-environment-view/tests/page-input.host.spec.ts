/** Reload order around Back and Forward, with the event sequences that Chromium 149 sends. */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { brandString } from '@moonweaveai/orsus-brand'
import { PageInput } from '../src/page-input.ts'
import type { TakeoverId, ViewInput } from '../src/types.ts'

const back: ViewInput = { type: 'browser-nav', action: 'back' }
const reload: ViewInput = { type: 'browser-nav', action: 'reload' }
const first = brandString<TakeoverId>('first')

describe('PageInput', () => {
  let sent: ViewInput[]
  let holder: TakeoverId | undefined
  let now: number
  let page: PageInput
  const warn = vi.fn()
  let send: (input: ViewInput) => Promise<boolean>

  beforeEach(() => {
    sent = []
    holder = first
    now = 0
    warn.mockReset()
    send = (input) => { sent.push(input); return Promise.resolve(true) }
    page = new PageInput({ send: input => send(input), holder: () => holder, now: () => now, limitMs: 1000, warn })
  })

  const reloads = (): number => sent.filter(input => input === reload || (input.type === 'browser-nav' && input.action === 'reload')).length
  const starts = (navigationType = 'historyDifferentDocument', overrides: Record<string, unknown> = {}): void => {
    page.observe('Page.frameStartedNavigating', { frameId: 'main', loaderId: 'back', url: 'http://site/a#x', navigationType, ...overrides })
  }
  const appears = (url: string, loaderId: string, type = 'Navigation', frame: Record<string, unknown> = {}): void => {
    page.observe('Page.frameNavigated', { type, frame: { id: 'main', url, loaderId, ...frame } })
  }
  const settle = (): Promise<void> => new Promise((resolve) => { setTimeout(resolve, 0) })
  /** Press Back and Reload while the page is on its way. */
  async function pressBoth(): Promise<void> {
    await page.apply(back)
    starts()
    expect(await page.apply(reload)).toBe(true)
  }

  it.each<[string, () => void]>([
    ['loads', () => { appears('http://site/a', 'back') }],
    ['redirects', () => { appears('http://site/login', 'back') }],
    ['fails to load', () => { appears('chrome-error://chromewebdata/', 'back') }],
    ['returns from the back/forward cache with the loader of its first visit', () => { appears('http://site/a', 'old', 'BackForwardCacheRestore') }],
  ])('holds the reload until the page %s, without holding up other input', async (_case, arrive) => {
    await pressBoth()
    await page.apply({ type: 'text', text: 'typed meanwhile' })
    expect(sent).toEqual([back, { type: 'text', text: 'typed meanwhile' }])
    appears('http://site/late', 'earlier')
    appears('http://site/late', 'earlier', 'BackForwardCacheRestore')
    page.observe('Page.loadEventFired', { timestamp: 1 })
    page.observe('Page.navigatedWithinDocument', { frameId: 'main', url: 'http://site/late#x' })
    page.observe('Page.frameNavigated', { broken: true })
    page.observe('Page.frameStartedNavigating', { broken: true })
    await settle()
    expect(reloads()).toBe(0)
    arrive()
    arrive()
    await settle()
    expect(reloads()).toBe(1)
    await page.apply(reload)
    expect(reloads()).toBe(2)
  })

  it('follows a move inside the document and a page inside a frame', async () => {
    await page.apply(back)
    starts('historySameDocument')
    await page.apply(reload)
    page.observe('Page.navigatedWithinDocument', { frameId: 'child', url: 'http://site/a' })
    page.observe('Page.navigatedWithinDocument', {})
    await settle()
    expect(reloads()).toBe(0)
    page.observe('Page.navigatedWithinDocument', { frameId: 'main', url: 'http://site/a' })
    await settle()
    expect(reloads()).toBe(1)
    await page.apply(back)
    starts(undefined, { frameId: 'child', url: 'http://site/inner' })
    await page.apply(reload)
    appears('http://site/inner', 'back', 'Navigation', { id: 'child', parentId: 'main' })
    await settle()
    expect(reloads()).toBe(2)
  })

  it('sends a reload at once without a history navigation, on a second press, and after the time limit', async () => {
    await page.apply(reload)
    expect(reloads()).toBe(1)
    await pressBoth()
    await page.apply(reload)
    expect(reloads()).toBe(2)
    appears('http://site/a', 'back')
    await settle()
    expect(reloads()).toBe(2)
    await pressBoth()
    now = 1000
    appears('http://site/a', 'back')
    await settle()
    expect(reloads()).toBe(2)
    starts()
    now = 2000
    await page.apply(reload)
    expect(reloads()).toBe(3)
  })

  it.each<[string, () => unknown]>([
    ['another Back', () => page.apply(back)],
    ['a new address', () => page.apply({ type: 'navigate', url: 'http://site/c' })],
    ['another tab', () => page.apply({ type: 'select-tab', targetId: 'other' })],
    ['a link of the page', () => { starts('differentDocument', { loaderId: 'link' }) }],
    ['a change of the followed page', () => { page.leave() }],
    ['the end of the takeover', () => { holder = undefined }],
    ['another takeover', () => { holder = brandString<TakeoverId>('second') }],
  ])('drops the waiting reload after %s', async (_case, replace) => {
    await pressBoth()
    await replace()
    appears('http://site/a', 'back')
    await settle()
    expect(reloads()).toBe(0)
  })

  it('keeps waiting while a frame inside the page loads', async () => {
    await pressBoth()
    starts('differentDocument', { frameId: 'child', loaderId: 'inner' })
    appears('http://site/a', 'back')
    await settle()
    expect(reloads()).toBe(1)
  })

  it('passes a press of someone who only watches on to be refused', async () => {
    await page.apply(back)
    starts()
    holder = undefined
    send = () => Promise.resolve(false)
    expect(await page.apply(reload)).toBe(false)
  })

  it('sends input in order, continues after a failure, and reports a waiting reload that could not be sent', async () => {
    const failure = new Error('page gone')
    const gate = Promise.withResolvers<boolean>()
    await pressBoth()
    send = (input) => { sent.push(input); return input.type === 'text' ? gate.promise : Promise.reject(failure) }
    const slow = page.apply({ type: 'text', text: 'slow' })
    appears('http://site/a', 'back')
    await settle()
    expect(reloads()).toBe(0)
    gate.resolve(true)
    expect(await slow).toBe(true)
    await vi.waitFor(() => { expect(warn).toHaveBeenCalledWith(failure) })
    await expect(page.apply(back)).rejects.toBe(failure)
    send = () => Promise.resolve(true)
    expect(await page.apply(back)).toBe(true)
  })

  it('joins moves and scrolls that wait for a busy page, and keeps presses and their order', async () => {
    const busy = Promise.withResolvers<boolean>()
    send = (input) => { sent.push(input); return sent.length === 1 ? busy.promise : Promise.resolve(true) }
    const pointer = (action: 'move' | 'down' | 'up', x: number): ViewInput => ({ type: 'pointer', action, x, y: 0, button: 'left', clicks: 0, modifiers: 0 })
    const wheel = (deltaY: number, modifiers = 0): ViewInput => ({ type: 'wheel', x: 1, y: 1, deltaX: 1, deltaY, modifiers })
    const first = page.apply(pointer('down', 0))
    const rest = [
      pointer('move', 1), pointer('move', 2), pointer('move', 3), pointer('up', 4),
      wheel(10), wheel(20), wheel(5, 2), pointer('move', 5),
    ].map(input => page.apply(input))
    await settle()
    expect(sent).toHaveLength(1)
    busy.resolve(true)
    await expect(Promise.all([first, ...rest])).resolves.toEqual(Array.from({ length: 9 }, () => true))
    expect(sent).toEqual([
      pointer('down', 0), pointer('move', 3), pointer('up', 4), { ...wheel(30), deltaX: 2 }, wheel(5, 2), pointer('move', 5),
    ])
  })
})
