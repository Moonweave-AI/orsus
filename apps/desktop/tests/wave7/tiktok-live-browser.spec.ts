/** Account discovery through the normal Desktop runtime, without a synthetic probe transport. */
import { runInNewContext } from 'node:vm'
import { webcrypto } from 'node:crypto'
import { JSDOM } from 'jsdom'
import { afterEach, expect, it, vi } from 'vitest'
import { buildEvaluateExpression } from '@jackwener/opencli/browser/utils'
import { DesktopFeedBrowser } from '../../src/feed-browser.ts'
import { openCliFeedDescriptors, runFeedCommand } from '../../src/feed-adapters.ts'
import { FeedAuthRequiredError } from '../../src/feed-descriptor.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'

const runtime = vi.hoisted(() => ({
  windows: [] as { isDestroyed(): boolean }[],
  evaluate: vi.fn<(url: string, expression: string) => Promise<unknown>>(),
  work: vi.fn<(request: unknown) => Promise<unknown>>(),
  closed: vi.fn(async () => {}), terminated: vi.fn(async () => 0),
}))

vi.mock('electron', async () => {
  const { EventEmitter: Emitter } = await import('node:events')
  class Window extends Emitter {
    url = ''
    destroyed = false
    webContents = Object.assign(new Emitter(), {
      getURL: () => this.url, isDestroyed: () => this.destroyed,
      setWindowOpenHandler: vi.fn(), setWebRTCIPHandlingPolicy: vi.fn(),
      executeJavaScript: (expression: string) => runtime.evaluate(this.url, expression),
    })
    constructor() { super(); runtime.windows.push(this) }
    async loadURL(url: string) { this.url = url }
    isDestroyed() { return this.destroyed }
    destroy() { if (!this.destroyed) { this.destroyed = true; this.webContents.emit('destroyed'); this.emit('closed') } }
  }
  const partition = Object.assign(new Emitter(), {
    setPermissionRequestHandler: vi.fn(), setPermissionCheckHandler: vi.fn(), setDevicePermissionHandler: vi.fn(),
    setDisplayMediaRequestHandler: vi.fn(), webRequest: { onBeforeRequest: vi.fn() },
    cookies: Object.assign(new Emitter(), { flushStore: vi.fn(async () => {}) }),
    flushStorageData: vi.fn(),
  })
  return { BrowserWindow: Window, session: { fromPartition: () => partition } }
})
vi.mock('../../src/feed-cdp.ts', () => ({
  attachFeedCdp: vi.fn(async () => ({ endpoint: 'ws://fixture.invalid/cdp', close: runtime.closed })),
}))
vi.mock('node:worker_threads', async () => {
  const { EventEmitter: Emitter } = await import('node:events')
  return { Worker: class extends Emitter {
    stdout = { resume: vi.fn() }
    stderr = { resume: vi.fn() }
    terminate = runtime.terminated
    constructor(_url: URL, options: { workerData: unknown }) {
      super()
      void Promise.resolve().then(() => runtime.work(options.workerData)).then(
        items => this.emit('message', items), (error: unknown) => this.emit('error', error))
    }
  } }
})

afterEach(() => {
  runtime.windows.length = 0
  runtime.evaluate.mockReset()
  runtime.work.mockReset()
  runtime.closed.mockClear()
  runtime.terminated.mockClear()
})

it('discovers the TikTok account through DesktopFeedBrowser and fences normal scheduled reads', async () => {
  const source = openCliFeedDescriptors.find(value => value.sourceName === 'TikTok Live')!
  const command = source.commands.F4!
  expect(command.authPage?.startup).toBeUndefined()
  const site = 'https://www.tiktok.com'
  const account = `${site}/passport/web/account/info/?locale=en-US&app_language=en&aid=1459`
  const creator = 'chosen_creator'
  const room = '7705197142864431879'
  const anchor = '7445880730737460240'
  let actor: string | undefined
  let switchDuringRead = false
  const nativeFetch = vi.fn(async (input: string, init: RequestInit) => {
    expect(input).toBe(account)
    expect(init).toMatchObject({ credentials: 'include', redirect: 'error' })
    return Response.json(actor ? { message: 'success', data: { user_id_str: actor } }
      : { message: 'error', data: { error_code: 13 } })
  })
  const evaluate = (url: string, script: string, document?: Document): unknown => {
    const result: unknown = runInNewContext(script, {
      location: new URL(url), document, fetch: nativeFetch, crypto: webcrypto, TextEncoder, AbortController, AbortSignal,
    })
    return result
  }
  runtime.evaluate.mockImplementation(async (url, script) => evaluate(url, script))
  const doms: JSDOM[] = []
  runtime.work.mockImplementation(async (request) => {
    if (!request || typeof request !== 'object' || !('accountKey' in request) || typeof request.accountKey !== 'string') {
      throw new Error('Missing runtime account key')
    }
    expect(request).toMatchObject({ source: source.id, operation: 'F4', input: creator })
    let url = site
    const state = { LiveRoom: { needLogin: false, showLiveGate: false, isAgeGateRoom: false,
      liveRoomUserInfo: { user: { id: anchor, uniqueId: creator, secret: false, status: 2, roomId: room },
        liveRoom: { status: 2, liveSubOnly: 0, paidEvent: { paid_type: 0, event_id: 0 } } } } }
    const dom = new JSDOM(`<script id="SIGI_STATE">${JSON.stringify(state)}</script>`)
    doms.push(dom)
    const page = feedPageFixture({
      goto: async (value: string) => { url = value },
      evaluate: async <T>(code: string | ((...args: never[]) => unknown), ...args: unknown[]): Promise<T> =>
        await evaluate(url, buildEvaluateExpression(code, args), dom.window.document) as T,
      startNetworkCapture: async () => true, sleep: async () => {},
      readNetworkCapture: async () => {
        if (switchDuringRead) actor = '6800000000000000099'
        return [{ captureComplete: true, method: 'GET',
          url: `https://webcast.us.tiktok.com/webcast/ranklist/online_audience/?room_id=${room}&anchor_id=${anchor}&source=0`,
          responseStatus: 200, responseContentType: 'application/json', responseBodyTruncated: false,
          responsePreview: JSON.stringify({ status_code: 0, data: { ranks: [
            { rank: 1, score: 50, user: { id_str: '6800000000000000002', nickname: 'Runtime viewer' } },
          ] } }) }]
      },
    })
    try {
      return await runFeedCommand(source, command, page, 10, 100_000, creator, {
        signal: new AbortController().signal, timeoutMs: 5000, accountKey: request.accountKey,
      })
    } catch (error) {
      if (error instanceof FeedAuthRequiredError) return { status: 'auth-required' }
      throw error
    }
  })
  const feeds = new DesktopFeedBrowser(() => undefined, { timeoutMs: 5000, maxReads: 2, maxItems: 10, maxBytes: 100_000 })
  const signal = new AbortController().signal
  try {
    expect(await feeds.accountKey(source.id, 'F4', signal)).toBeNull()
    expect(await feeds.collectForHost(source.id, 'F4', creator, signal)).toEqual({ status: 'auth-required' })
    expect(runtime.work).not.toHaveBeenCalled()
    actor = '6800000000000000001'
    const key = await feeds.accountKey(source.id, 'F4', signal)
    expect(key).toMatch(/^[a-f0-9]{64}$/)
    expect(await feeds.collectForHost(source.id, 'F4', creator, signal, key ?? undefined))
      .toMatchObject({ status: 'ok', items: [{ title: 'Runtime viewer' }] })
    switchDuringRead = true
    expect(await feeds.collectForHost(source.id, 'F4', creator, signal, key ?? undefined)).toEqual({ status: 'auth-required' })
    expect(await feeds.accountKey(source.id, 'F4', signal)).not.toBe(key)
    expect(runtime.work).toHaveBeenCalledTimes(2)
    expect(runtime.closed).toHaveBeenCalledTimes(2)
    expect(runtime.terminated).toHaveBeenCalledTimes(2)
    expect(runtime.windows.every(window => window.isDestroyed())).toBe(true)
    expect(runtime.evaluate).toHaveBeenCalled()
  } finally {
    await feeds.dispose()
    for (const dom of doms) dom.window.close()
  }
})
