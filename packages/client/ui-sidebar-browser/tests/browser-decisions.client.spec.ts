// @vitest-environment jsdom
/** Address, link, preview, download and agent-use decisions of the built-in browser. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createDesktopFeed, downloadRow, reduceDesktopFeed, watchIdleAgents } from '../src/client/browser/desktop-feed.ts'
import { installLinkOpening, OPEN_LINK_EVENT, opensInBrowserTab, type LinkClick } from '../src/client/browser/links.ts'
import { previewFor } from '../src/client/browser/preview.ts'
import { createRecentPages } from '../src/client/browser/recent.ts'
import { createShareAccess } from '../src/client/browser/share-access.ts'
import { parseBrowserAddress } from '../src/client/browser/url.ts'
import type { DesktopBrowserEvent, DesktopBrowserLeaseId } from '../src/types.ts'

const SEARCH = 'https://search.example/?q='

afterEach(() => { vi.unstubAllGlobals(); localStorage.clear(); document.body.replaceChildren() })

describe('address or search', () => {
  it.each([
    ['example.com', 'https://example.com/'],
    ['localhost:3000', 'http://localhost:3000/'],
    ['127.0.0.1:8080/a', 'http://127.0.0.1:8080/a'],
    ['weather today', `${SEARCH}weather%20today`],
    ['orsus', `${SEARCH}orsus`],
  ])('reads %s as %s', (input, url) => {
    expect(parseBrowserAddress(input, 'https://orsus.example', SEARCH)).toMatchObject({ ok: true, target: { url } })
  })

  it('refuses local files, scripts and every loopback name of the application server', () => {
    expect(parseBrowserAddress('file:///etc/passwd', undefined, SEARCH)).toMatchObject({ ok: false, reason: 'protocol' })
    expect(parseBrowserAddress('javascript:alert(1)', undefined, SEARCH)).toMatchObject({ ok: false, reason: 'protocol' })
    expect(parseBrowserAddress('127.0.0.1:5000', 'http://localhost:5000', SEARCH))
      .toMatchObject({ ok: false, reason: 'application-origin' })
  })
})

describe('links', () => {
  const click: LinkClick = { href: 'https://example.com/', applicationOrigin: 'https://orsus.example', button: 0,
    modified: false, handled: false, external: false }

  it('takes plain web clicks and leaves the rest to their default', () => {
    expect(opensInBrowserTab(click)).toBe(true)
    for (const change of [{ modified: true }, { handled: true }, { external: true }, { button: 1 },
      { href: 'mailto:a@example.com' }, { href: 'https://orsus.example/page' }]) {
      expect(opensInBrowserTab({ ...click, ...change })).toBe(false)
    }
  })

  it('opens anchors and terminal requests, and keeps the default when no tab can be shown', () => {
    let shown = true
    const open = vi.fn(() => shown)
    const remove = installLinkOpening(open)
    document.body.innerHTML = '<a id="page" href="https://example.com/a">a</a>'
      + '<div role="dialog"><a id="sign-in" href="https://example.com/b">b</a></div>'
    const press = (id: string): boolean => {
      const event = new MouseEvent('click', { bubbles: true, cancelable: true })
      document.getElementById(id)!.dispatchEvent(event)
      return event.defaultPrevented
    }
    expect(press('page')).toBe(true)
    // A dialog's link follows the same setting and closes a dialog that holds nothing typed.
    expect(press('sign-in')).toBe(true)
    document.body.innerHTML += '<div role="dialog" aria-modal="true"><textarea></textarea><a id="form" href="https://example.com/c">c</a></div>'
      + '<a id="pay" data-external-link href="https://example.com/pay">pay</a>'
    expect(press('form')).toBe(false)
    expect(press('pay')).toBe(false)
    const request = (): boolean => window.dispatchEvent(new CustomEvent(OPEN_LINK_EVENT,
      { detail: { url: 'https://example.com/t' }, cancelable: true }))
    expect(request()).toBe(false)
    expect(open).toHaveBeenLastCalledWith('https://example.com/t', expect.anything())
    shown = false
    expect(request()).toBe(true)
    remove()
  })
})

describe('embed or preview', () => {
  it('shows a preview only when the page cannot be embedded', () => {
    expect(previewFor({ embeddable: true, reachable: true })).toBeUndefined()
    expect(previewFor({ embeddable: false, reachable: true, text: ['x', 1] })).toMatchObject({ reason: 'blocked', text: ['x'] })
    // The Host's route to the network is not the browser's, so a failed check never claims the page is down.
    expect(previewFor({ embeddable: false, reachable: false })).toMatchObject({ reason: 'unchecked' })
    expect(previewFor({ embeddable: false, reachable: true, insecure: true })).toMatchObject({ reason: 'insecure' })
  })
})

describe('desktop notices', () => {
  const lease = 'lease' as DesktopBrowserLeaseId

  it('keeps one row per download with the actions that apply', () => {
    let notify: (event: DesktopBrowserEvent) => void = () => {}
    const control = vi.fn(async () => {})
    const feed = createDesktopFeed({ control, subscribe: (listener: (event: DesktopBrowserEvent) => void) => {
      notify = listener
      return () => {}
    } } as never, () => 'Researcher')
    const download = { id: 'd', name: 'a.zip', received: 5, total: 10, state: 'progressing' as const }
    notify({ type: 'download', download })
    expect(downloadRow(download)).toEqual({ percent: 50, cancellable: true, revealable: false })
    notify({ type: 'download', download: { ...download, received: 10, state: 'completed' } })
    expect(feed.getSnapshot().downloads).toHaveLength(1)
    expect(downloadRow(feed.getSnapshot().downloads[0]!)).toEqual({ percent: 100, cancellable: false, revealable: true })
    const tabs = [{ lease, takenOver: true, agent: 's' }, { lease: 'other' as DesktopBrowserLeaseId, takenOver: false, agent: undefined }]
    notify({ type: 'agents', tabs })
    expect(feed.getSnapshot().tabs).toEqual(tabs)
    feed.control({ type: 'take-over', lease, taken: false })
    expect(control).toHaveBeenCalledWith({ type: 'take-over', lease, taken: false })
  })

  it('drops an answered permission question', () => {
    const empty = { downloads: [], questions: [], tabs: [], command: undefined }
    const asked = reduceDesktopFeed(empty, { type: 'permission', lease, id: 'q', permission: 'camera', origin: 'https://example.com' })
    expect(asked.questions).toHaveLength(1)
    expect(reduceDesktopFeed(asked, { type: 'permission-closed', id: 'q' }).questions).toEqual([])
  })
})

it('keeps the newest visit of each recent page', () => {
  const recent = createRecentPages()
  recent.add({ url: 'https://a.example/', title: 'A' })
  recent.add({ url: 'https://b.example/', title: 'B' })
  recent.add({ url: 'https://a.example/', title: 'A2' })
  expect(createRecentPages().getSnapshot()).toEqual([{ url: 'https://a.example/', title: 'A2' }, { url: 'https://b.example/', title: 'B' }])
  recent.clear()
  expect(createRecentPages().getSnapshot()).toEqual([])
})

describe('this computer under its other names', () => {
  it.each(['http://0.0.0.0:5000/', 'http://app.localhost:5000/', 'http://localhost.:5000/', 'http://[::ffff:127.0.0.1]:5000/'])(
    'refuses %s for an application on localhost', (address) => {
      expect(parseBrowserAddress(address, 'http://localhost:5000')).toEqual({ ok: false, reason: 'application-origin' })
    })
})

it('sends running Sessions with a sharing choice and reports each one that finishes', () => {
  const control = vi.fn(async () => {})
  const feed = createDesktopFeed({ control, subscribe: () => () => {} } as never, () => undefined, () => ['s'])
  feed.control({ type: 'share', lease: 'l' as DesktopBrowserLeaseId, shared: true })
  expect(control).toHaveBeenLastCalledWith({ type: 'share', lease: 'l', shared: true, busy: ['s'] })
  let running = true
  let change = (): void => {}
  watchIdleAgents({ getSnapshot: () => ({ byId: { s: { running } } }), subscribe: (listener) => { change = listener; return () => {} },
  }, feed)
  running = false
  change()
  expect(control).toHaveBeenLastCalledWith({ type: 'agent-idle', session: 's' })
})

it('asks whether agents can use a tab only while something shows the answer', async () => {
  let usable = false
  const check = vi.fn(async () => usable)
  let change = (): void => {}
  const stop = vi.fn()
  const access = createShareAccess(check, (listener) => { change = listener; return stop })
  expect(check).not.toHaveBeenCalled()
  const unsubscribe = access.subscribe(() => {})
  await vi.waitFor(() => { expect(access.getSnapshot()).toBe(false) })
  usable = true
  change()
  await vi.waitFor(() => { expect(access.getSnapshot()).toBe(true) })
  unsubscribe()
  expect(stop).toHaveBeenCalledOnce()
})
