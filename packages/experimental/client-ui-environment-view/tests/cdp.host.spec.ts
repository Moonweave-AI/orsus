/** The DevTools screencast client against a fake browser: page following, frames, input, and failure paths. */
import { createServer, type Socket } from 'node:net'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createFakeClock, type FakeClock } from '@moonweaveai/orsus-agent-loop-testkit'
import { systemClock } from '@moonweaveai/orsus-util-time'
import { CdpScreencast, type CdpScreencastOptions, type CdpSink } from '../src/cdp.ts'
import { FakeCdpBrowser } from './support/fake-browser.ts'

/** Polls with a timeout generous enough for a loaded CI worker. */
const waitFor = (check: () => void): Promise<void> => vi.waitFor(check, { timeout: 5000, interval: 10 })

describe('CdpScreencast', () => {
  let browser: FakeCdpBrowser
  let sink: { frame: ReturnType<typeof vi.fn>; waiting: ReturnType<typeof vi.fn>; closed: ReturnType<typeof vi.fn> }
  const opened: CdpScreencast[] = []

  beforeEach(async () => {
    browser = await FakeCdpBrowser.start()
    sink = { frame: vi.fn(), waiting: vi.fn(), closed: vi.fn() }
  })
  afterEach(async () => {
    await Promise.all(opened.splice(0).map(client => client.close()))
    await browser.stop()
  })

  const options = (overrides: Partial<CdpScreencastOptions> = {}): CdpScreencastOptions => ({
    endpoint: browser.endpoint, quality: 60, maxWidth: 640, maxHeight: 480, requestTimeoutMs: 2000, maxMessageBytes: 1024 * 1024,
    graceMs: 500, clock: systemClock, sink: sink as CdpSink, ...overrides,
  })
  async function connect(overrides: Partial<CdpScreencastOptions> = {}, signal = new AbortController().signal): Promise<CdpScreencast> {
    const client = await CdpScreencast.open(options(overrides), signal)
    opened.push(client)
    return client
  }
  const settle = async (): Promise<void> => {
    await waitFor(() => { expect(true).toBe(true) })
    await new Promise(resolve => setTimeout(resolve, 30))
  }

  it('reports a browser with no page, then follows the newest page and streams its frames with acknowledgements', async () => {
    await connect()
    expect(sink.waiting).toHaveBeenCalledOnce()
    browser.createPage('p1')
    await waitFor(() => { expect(browser.sent('Page.startScreencast')).toHaveLength(1) })
    expect(browser.sent('Target.attachToTarget')[0]?.params).toEqual({ targetId: 'p1', flatten: true })
    expect(browser.sent('Page.startScreencast')[0]).toMatchObject({
      sessionId: 'S-p1', params: { format: 'jpeg', quality: 60, maxWidth: 640, maxHeight: 480, everyNthFrame: 1 },
    })
    browser.frame('S-p1', 'IMG', 640, 480, 7)
    await waitFor(() => { expect(sink.frame).toHaveBeenCalledWith('IMG', 640, 480) })
    await waitFor(() => { expect(browser.sent('Page.screencastFrameAck')[0]).toMatchObject({ sessionId: 'S-p1', params: { sessionId: 7 } }) })

    browser.createPage('p2')
    await waitFor(() => { expect(browser.sent('Page.startScreencast')).toHaveLength(2) })
    expect(browser.sent('Page.stopScreencast')[0]?.sessionId).toBe('S-p1')
    browser.frame('S-p1')
    await settle()
    expect(sink.frame).toHaveBeenCalledOnce()
  })

  it('announces waiting again when the followed page goes away, and falls back to the previous page', async () => {
    browser.pages.push('p1', 'p2')
    await connect()
    // The two announcements can arrive apart, so the view may follow the first page before the second.
    await waitFor(() => { expect(browser.sent('Page.startScreencast').at(-1)?.sessionId).toBe('S-p2') })
    browser.destroyPage('p2')
    await waitFor(() => { expect(browser.sent('Page.startScreencast').at(-1)?.sessionId).toBe('S-p1') })
    sink.waiting.mockClear()
    browser.destroyPage('p1')
    await waitFor(() => { expect(sink.waiting).toHaveBeenCalled() })
    browser.destroyPage('unknown')
    browser.emit('Target.targetDestroyed', { nope: true })
    await settle()
  })

  it('passes on the events of the followed page only, and tells when it leaves that page', async () => {
    const pageEvent = vi.fn()
    const pageLeft = vi.fn()
    browser.pages.push('p1')
    await connect({ sink: { ...sink as CdpSink, pageEvent, pageLeft } })
    await waitFor(() => { expect(browser.sent('Page.startScreencast')).toHaveLength(1) })
    pageLeft.mockClear()
    browser.emit('Page.frameStartedNavigating', { url: 'http://site/a' }, 'S-p1')
    browser.emit('Page.frameStartedNavigating', { url: 'http://site/b' }, 'S-other')
    browser.emit('Page.frameStartedNavigating', { url: 'http://site/c' })
    await waitFor(() => { expect(pageEvent).toHaveBeenCalled() })
    await settle()
    expect(pageEvent.mock.calls).toEqual([['Page.frameStartedNavigating', { url: 'http://site/a' }]])
    expect(pageLeft).not.toHaveBeenCalled()
    browser.createPage('p2')
    await waitFor(() => { expect(pageLeft).toHaveBeenCalledOnce() })
    sink.waiting.mockClear()
    browser.destroyPage('p2')
    browser.destroyPage('p1')
    await waitFor(() => { expect(sink.waiting).toHaveBeenCalled() })
    expect(pageLeft.mock.calls.length).toBeGreaterThan(1)
  })

  it('does not follow a page that went away while its attach was in flight', async () => {
    browser.hold.add('Target.attachToTarget')
    browser.pages.push('p1')
    await connect()
    await waitFor(() => { expect(browser.sent('Target.attachToTarget')).toHaveLength(1) })
    browser.destroyPage('p1')
    await settle()
    browser.releaseHeld()
    await waitFor(() => { expect(sink.waiting).toHaveBeenCalled() })
    expect(browser.sent('Page.startScreencast')).toHaveLength(0)
  })

  it('selects again after the followed page detaches and ignores events it cannot read', async () => {
    browser.pages.push('p1')
    await connect()
    await waitFor(() => { expect(browser.sent('Page.startScreencast')).toHaveLength(1) })
    browser.emit('Target.detachedFromTarget', { sessionId: 'other' })
    browser.emit('Target.detachedFromTarget', { bad: 1 })
    browser.createPage('worker', 'service_worker')
    browser.emit('Target.targetCreated', { bad: 1 })
    browser.emit('Page.screencastFrame', { bad: 1 }, 'S-p1')
    browser.emit('Page.screencastFrame', { data: 'x', sessionId: 1, metadata: { deviceWidth: 1, deviceHeight: 1 } })
    browser.emit('Something.else', {})
    await settle()
    expect(sink.frame).not.toHaveBeenCalled()
    browser.emit('Target.detachedFromTarget', { sessionId: 'S-p1' })
    await waitFor(() => { expect(browser.sent('Page.startScreencast')).toHaveLength(2) })
  })

  it('does not reattach when the newest page is already followed', async () => {
    browser.pages.push('p1')
    await connect()
    await waitFor(() => { expect(browser.sent('Page.startScreencast')).toHaveLength(1) })
    browser.destroyPage('nobody')
    browser.emit('Target.detachedFromTarget', { sessionId: 'S-p1' })
    await waitFor(() => { expect(browser.sent('Page.startScreencast')).toHaveLength(2) })
    expect(browser.sent('Page.stopScreencast')).toHaveLength(0)
  })

  it('ignores a failure to stop the replaced page', async () => {
    browser.pages.push('p1')
    await connect()
    await waitFor(() => { expect(browser.sent('Page.startScreencast')).toHaveLength(1) })
    browser.refuse.add('Page.stopScreencast')
    browser.createPage('p2')
    await waitFor(() => { expect(browser.sent('Page.startScreencast')).toHaveLength(2) })
    expect(sink.closed).not.toHaveBeenCalled()
  })

  it('sends human input to the followed page and refuses it while no page is followed', async () => {
    const client = await connect()
    expect(await client.input({ type: 'text', text: 'x' })).toBe(false)
    browser.pages.push('p1')
    browser.createPage('p1')
    await waitFor(() => { expect(browser.sent('Page.startScreencast')).toHaveLength(1) })
    expect(await client.input({ type: 'pointer', action: 'move', x: 1, y: 2, button: 'none', clicks: 0, modifiers: 0 })).toBe(true)
    expect(await client.input({ type: 'pointer', action: 'down', x: 1, y: 2, button: 'left', clicks: 1, modifiers: 8 })).toBe(true)
    expect(await client.input({ type: 'pointer', action: 'up', x: 1, y: 2, button: 'left', clicks: 1, modifiers: 8 })).toBe(true)
    expect(await client.input({ type: 'wheel', x: 3, y: 4, deltaX: 0, deltaY: 50, modifiers: 0 })).toBe(true)
    expect(await client.input({ type: 'key', action: 'down', key: 'a', code: 'KeyA', modifiers: 0, text: 'a' })).toBe(true)
    expect(await client.input({ type: 'key', action: 'down', key: 'ArrowLeft', code: 'ArrowLeft', modifiers: 0 })).toBe(true)
    expect(await client.input({ type: 'key', action: 'up', key: 'x', code: 'BracketLeft', modifiers: 0 })).toBe(true)
    expect(await client.input({ type: 'text', text: 'hello' })).toBe(true)
    expect(await client.input({ type: 'vnc', data: 'AA==' })).toBe(false)
    const mouse = browser.sent('Input.dispatchMouseEvent')
    expect(mouse.map(call => call.params.type)).toEqual(['mouseMoved', 'mousePressed', 'mouseReleased', 'mouseWheel'])
    expect(mouse[1]).toMatchObject({ sessionId: 'S-p1', params: { x: 1, y: 2, button: 'left', clickCount: 1, modifiers: 8 } })
    const keys = browser.sent('Input.dispatchKeyEvent')
    expect(keys[0]?.params).toEqual({ type: 'keyDown', key: 'a', code: 'KeyA', modifiers: 0, text: 'a', windowsVirtualKeyCode: 65 })
    expect(keys[1]?.params).toMatchObject({ type: 'rawKeyDown', windowsVirtualKeyCode: 37 })
    expect(keys[2]?.params).toEqual({ type: 'keyUp', key: 'x', code: 'BracketLeft', modifiers: 0 })
    expect(browser.sent('Input.insertText')[0]?.params).toEqual({ text: 'hello' })
  })

  it('fails when the endpoint does not answer, answers an error, or sends an unusable document', async () => {
    browser.versionStatus = 500
    await expect(connect()).rejects.toMatchObject({ code: 'VIEW_CONNECT' })
    browser.versionStatus = 200
    browser.versionBody = { nope: 1 }
    await expect(connect()).rejects.toMatchObject({ code: 'VIEW_CONNECT' })
    await expect(connect({ endpoint: 'http://127.0.0.1:1' })).rejects.toMatchObject({ code: 'VIEW_CONNECT' })
  })

  it('fails when the socket cannot open or setup is refused', async () => {
    browser.versionBody = { webSocketDebuggerUrl: 'ws://127.0.0.1:1/x' }
    await expect(connect()).rejects.toMatchObject({ code: 'VIEW_CONNECT' })
    browser.versionBody = undefined
    browser.refuse.add('Target.setDiscoverTargets')
    await expect(connect()).rejects.toMatchObject({ code: 'VIEW_CONNECT' })
    await waitFor(() => { expect(browser.open).toBe(0) })
  })

  it('closes the connection when the signal aborts', async () => {
    const abort = new AbortController()
    await connect({}, abort.signal)
    abort.abort()
    await waitFor(() => { expect(sink.closed).toHaveBeenCalledWith(undefined) })
    await expect(CdpScreencast.open(options(), abort.signal)).rejects.toMatchObject({ code: 'VIEW_CONNECT' })
  })

  it('reports a clean end when the browser closes and a failure for a message that is not CDP', async () => {
    await connect()
    browser.dropClients()
    await waitFor(() => { expect(sink.closed).toHaveBeenCalledWith(undefined) })
    await connect()
    browser.broadcast('not json')
    await waitFor(() => { expect(sink.closed).toHaveBeenLastCalledWith(expect.objectContaining({ message: expect.stringContaining('not CDP') as string })) })
    expect(sink.closed).toHaveBeenCalledTimes(2)
  })

  it('fails pending input when the browser refuses it and when the connection ends', async () => {
    const client = await connect()
    browser.createPage('p1')
    await waitFor(() => { expect(browser.sent('Page.startScreencast')).toHaveLength(1) })
    browser.refuse.add('Input.insertText')
    await expect(client.input({ type: 'text', text: 'x' })).rejects.toMatchObject({ code: 'VIEW_CONNECT', message: expect.stringContaining('refused') as string })
    browser.refuse.clear()
    browser.ignore.add('Input.insertText')
    const pending = client.input({ type: 'text', text: 'y' })
    const rejected = expect(pending).rejects.toMatchObject({ code: 'VIEW_CLOSED' })
    await waitFor(() => { expect(browser.sent('Input.insertText')).toHaveLength(2) })
    await client.close()
    await rejected
  })

  it('times out a request the browser never answers', async () => {
    const clock: FakeClock = createFakeClock(new Date('2026-12-05T00:00:00Z'))
    const client = await connect({
      clock: { ...systemClock, setTimeout: clock.setTimeout.bind(clock), clearTimeout: clock.clearTimeout.bind(clock) },
    })
    browser.createPage('p1')
    await waitFor(() => { expect(browser.sent('Page.startScreencast')).toHaveLength(1) })
    browser.ignore.add('Input.insertText')
    const pending = client.input({ type: 'text', text: 'z' })
    const rejected = expect(pending).rejects.toMatchObject({ code: 'VIEW_CONNECT', message: expect.stringContaining('did not answer') as string })
    await waitFor(() => { expect(browser.sent('Input.insertText')).toHaveLength(1) })
    await clock.advance(2000)
    await rejected
  })

  it('ends the stream when attaching the followed page fails or an acknowledgement is lost', async () => {
    await connect()
    browser.refuse.add('Target.attachToTarget')
    browser.createPage('p1')
    await waitFor(() => { expect(sink.closed).toHaveBeenCalledWith(expect.objectContaining({ code: 'VIEW_CONNECT' })) })
  })

  it('ends the stream when a frame acknowledgement is refused, and terminates a socket that ignores close', async () => {
    const client = await connect()
    browser.createPage('p1')
    await waitFor(() => { expect(browser.sent('Page.startScreencast')).toHaveLength(1) })
    browser.refuse.add('Page.screencastFrameAck')
    browser.frame('S-p1')
    await waitFor(() => { expect(sink.closed).toHaveBeenCalledWith(expect.objectContaining({ code: 'VIEW_CONNECT' })) })
    await client.close()
    await client.close()
  })

  it('accepts answers without a result, ignores answers nobody asked for, and tolerates events without parameters', async () => {
    const client = await connect()
    browser.createPage('p1')
    await waitFor(() => { expect(browser.sent('Page.startScreencast')).toHaveLength(1) })
    browser.bare.add('Input.insertText')
    expect(await client.input({ type: 'text', text: 'x' })).toBe(true)
    browser.broadcast(JSON.stringify({ id: 999, result: {} }))
    browser.broadcast(JSON.stringify({ method: 'Some.event' }))
    browser.broadcast(JSON.stringify({}))
    await settle()
    expect(sink.closed).not.toHaveBeenCalled()
  })

  it('terminates a socket that does not close within the grace period', async () => {
    const client = await connect({
      clock: {
        ...systemClock,
        setTimeout: (callback, ms) => {
          if (ms !== 500) return systemClock.setTimeout(callback, ms)
          void callback()
          return systemClock.setTimeout(() => {}, 0)
        },
      },
    })
    await client.close()
    await waitFor(() => { expect(browser.open).toBe(0) })
  })

  it('terminates a connection attempt that is cancelled before the socket opens', async () => {
    const sockets: Socket[] = []
    const stuck = createServer(() => {})
    stuck.on('connection', (socket) => { sockets.push(socket) })
    await new Promise<void>((resolve) => { stuck.listen(0, '127.0.0.1', resolve) })
    browser.versionBody = { webSocketDebuggerUrl: `ws://127.0.0.1:${(stuck.address() as AddressInfo).port}/x` }
    const abort = new AbortController()
    const attempt = expect(CdpScreencast.open(options(), abort.signal)).rejects.toMatchObject({ code: 'VIEW_CONNECT' })
    await settle()
    abort.abort()
    await attempt
    stuck.close()
    for (const socket of sockets) socket.destroy()
  })

  it('does not select a page after the connection ended', async () => {
    await connect()
    browser.ignore.add('Target.attachToTarget')
    browser.createPage('p1')
    browser.createPage('p2')
    await waitFor(() => { expect(browser.sent('Target.attachToTarget')).toHaveLength(1) })
    browser.dropClients()
    await waitFor(() => { expect(sink.closed).toHaveBeenCalled() })
    await settle()
    expect(browser.sent('Target.attachToTarget')).toHaveLength(1)
  })

  it('rejects input sent after the connection closed', async () => {
    const client = await connect()
    browser.createPage('p1')
    await waitFor(() => { expect(browser.sent('Page.startScreencast')).toHaveLength(1) })
    await client.close()
    await expect(client.input({ type: 'text', text: 'late' })).rejects.toThrow()
  })

  it('requests a standby blank page when ensureStandbyPage is enabled and no page exists', async () => {
    await connect({ ensureStandbyPage: true })
    expect(browser.sent('Target.createTarget')).toHaveLength(1)
    expect(browser.sent('Target.createTarget')[0]?.params).toEqual({ url: 'about:blank' })
  })

  it('closes its unused standby page once the Agent opened its own, and keeps one that is in use', async () => {
    browser.results.set('Target.createTarget', { targetId: 'standby' })
    await connect({ ensureStandbyPage: true })
    browser.createPage('p1')
    await waitFor(() => { expect(browser.sent('Target.closeTarget').map(call => call.params)).toEqual([{ targetId: 'standby' }]) })
    browser.createPage('p2')
    await settle()
    expect(browser.sent('Target.closeTarget')).toHaveLength(1)
    await connect({ ensureStandbyPage: true })
    browser.emit('Target.targetInfoChanged', { targetInfo: { targetId: 'standby', type: 'page', url: 'https://work.test' } })
    browser.createPage('p3')
    await settle()
    expect(browser.sent('Target.closeTarget')).toHaveLength(1)
  })

  it('forwards bearerSecret in Authorization headers for both /json/version and WebSocket upgrade', async () => {
    browser.requiredBearerSecret = 'secret-cdp-token'
    await expect(connect()).rejects.toMatchObject({ code: 'VIEW_CONNECT' })
    const client = await connect({ bearerSecret: 'secret-cdp-token' })
    expect(browser.open).toBe(1)
    await client.close()
  })

  it('routes natural search queries to searchEngineOrigin and creates new tabs at startUrl', async () => {
    const client = await connect({
      ensureStandbyPage: true,
      startUrl: 'http://127.0.0.1:8080',
      searchEngineOrigin: 'http://127.0.0.1:8080',
    })
    expect(browser.sent('Target.createTarget')[0]?.params).toEqual({ url: 'http://127.0.0.1:8080' })
    browser.createPage('p1')
    await waitFor(() => { expect(browser.sent('Page.startScreencast')).toHaveLength(1) })
    expect(await client.input({ type: 'navigate', url: '人工智能 新闻' })).toBe(true)
    const navigated = browser.sent('Page.navigate').at(-1)
    expect(navigated?.params).toEqual({
      url: `http://127.0.0.1:8080/search?q=${encodeURIComponent('人工智能 新闻')}`,
    })
    expect(await client.input({ type: 'browser-nav', action: 'new-tab' })).toBe(true)
    expect(browser.sent('Target.createTarget')).toHaveLength(2)
    await client.close()
  })
})
