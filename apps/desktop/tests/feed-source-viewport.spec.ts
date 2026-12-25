/** Source-declared native window dimensions apply before login, actor, and collection navigation. */
import { EventEmitter } from 'node:events'
import { runInNewContext } from 'node:vm'
import type { WebContents } from 'electron'
import { beforeEach, expect, it, vi } from 'vitest'
import { DesktopFeedBrowser } from '../src/feed-browser.ts'
import { defineFeedSource } from '../src/feed-descriptor.ts'
import { mergeFeedSources } from '../src/feed-sources/index.ts'

const state = vi.hoisted(() => ({ sessions: new Map<string, FakeSession>(), windows: [] as FakeWindow[] }))
const engine = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/152.0.7977.130 Electron/44.7.0 Safari/537.36'
const page = 'https://fast.dewu.com/page/productDetail?spuId=27297525&callLogin=1'
const viewport = { width: 400, height: 800 }

interface FakeSession extends EventEmitter { partition: string }
interface FakeWindow extends EventEmitter {
  options: { width?: number; height?: number; webPreferences: { session: FakeSession } }
  loads: { url: string; width: number | undefined; height: number | undefined; ua: string }[]
  destroyed: boolean
  ua: string
}

vi.mock('electron', async () => {
  const { EventEmitter: Emitter } = await import('node:events')
  class Window extends Emitter {
    options: FakeWindow['options']
    loads: FakeWindow['loads'] = []
    destroyed = false
    url = ''
    ua = engine
    webContents = Object.assign(new Emitter(), {
      getURL: () => this.url, isDestroyed: () => this.destroyed,
      getUserAgent: () => this.ua, setUserAgent: (ua: string) => { this.ua = ua },
      setWindowOpenHandler: vi.fn(), setWebRTCIPHandlingPolicy: vi.fn(),
      executeJavaScript: async (code: string) => {
        const result: unknown = runInNewContext(code, { location: new URL(this.url), URL })
        return result
      },
    })
    constructor(options: FakeWindow['options']) { super(); this.options = options; state.windows.push(this) }
    show() {}
    focus() {}
    isDestroyed() { return this.destroyed }
    async loadURL(url: string) {
      this.url = url
      this.loads.push({ url, width: this.options.width, height: this.options.height, ua: this.ua })
    }
    destroy() { if (!this.destroyed) { this.destroyed = true; this.webContents.emit('destroyed'); this.emit('closed') } }
  }
  return { BrowserWindow: Window, session: { fromPartition: (partition: string) => {
    let value = state.sessions.get(partition)
    if (!value) {
      value = Object.assign(new Emitter(), {
        partition, setPermissionRequestHandler: vi.fn(), setPermissionCheckHandler: vi.fn(), setDevicePermissionHandler: vi.fn(),
        setDisplayMediaRequestHandler: vi.fn(), webRequest: { onBeforeRequest: vi.fn() },
        flushStorageData: vi.fn(), cookies: Object.assign(new Emitter(), { get: vi.fn(async () => []), flushStore: vi.fn(async () => {}) }),
      })
      state.sessions.set(partition, value)
    }
    return value
  } } }
})
vi.mock('../src/feed-sources/index.ts', async (original) => {
  const actual = await original<typeof import('../src/feed-sources/index.ts')>()
  const { defineFeedSource: define } = await import('../src/feed-descriptor.ts')
  const origin = 'https://fast.dewu.com'
  const target = `${origin}/page/productDetail?spuId=27297525&callLogin=1`
  const command = { driver: 'local' as const, browser: true, args: {}, read: async () => [] }
  return { ...actual, openCliFeedDescriptors: [
    define('得物', 'https://www.dewu.com', {
      F1: { ...command, authentication: 'anonymous', origin: target },
      F2: { ...command, authentication: 'required', origin: target, networkOrigins: [origin],
        authPage: { url: target, verifyActor: async () => 'fixture-viewport-actor' } },
    }, { loginUrl: target, browserViewport: { width: 400, height: 800 } }),
    define('Micro.blog', 'https://micro.blog', { F3: { ...command, authentication: 'anonymous' } }),
  ] }
})
vi.mock('../src/feed-cdp.ts', () => ({ attachFeedCdp: vi.fn(async () => ({ endpoint: 'ws://fixture.local', close: vi.fn(async () => {}) })) }))
vi.mock('node:worker_threads', async () => {
  const { EventEmitter: Emitter } = await import('node:events')
  return { Worker: class extends Emitter {
    stdout = { resume: vi.fn() }
    stderr = { resume: vi.fn() }
    terminate = vi.fn(async () => 0)
    constructor() { super(); queueMicrotask(() => this.emit('message', [{ id: 'fixture-window-item', title: 'Fixture collection' }])) }
  } }
})

beforeEach(() => { state.sessions.clear(); state.windows.length = 0 })

it('validates positive integer window dimensions and preserves or rejects merged declarations by value', () => {
  const commands = { F1: { driver: 'local' as const, browser: true, authentication: 'anonymous' as const, args: {}, read: async () => [] } }
  const first = defineFeedSource('得物', 'https://www.dewu.com', commands)
  const second = defineFeedSource('得物', 'https://www.dewu.com', {}, { browserViewport: viewport })
  expect(mergeFeedSources([[first], [second]])[0]?.browserViewport).toEqual(viewport)
  expect(mergeFeedSources([[second], [first]])[0]?.browserViewport).toEqual(viewport)
  const equal = defineFeedSource('得物', 'https://www.dewu.com', {}, { browserViewport: { ...viewport } })
  expect(mergeFeedSources([[second], [equal]])[0]?.browserViewport).toEqual(viewport)
  for (const conflicting of [{ width: 401, height: 800 }, { width: 400, height: 801 }]) {
    const source = defineFeedSource('得物', 'https://www.dewu.com', {}, { browserViewport: conflicting })
    expect(() => mergeFeedSources([[second], [source]])).toThrow('Conflicting feed viewport')
  }
  for (const invalid of [{ width: 0, height: 800 }, { width: 400, height: -1 }, { width: 1.5, height: 800 },
    { width: 400, height: Infinity }, { width: Number.MAX_SAFE_INTEGER + 1, height: 800 }]) {
    expect(() => defineFeedSource('得物', 'https://www.dewu.com', {}, { browserViewport: invalid })).toThrow('Invalid feed browser viewport')
  }
})

it('creates private login, actual actor probes, and private or anonymous captures at the declared size before navigation', async () => {
  const browser = new DesktopFeedBrowser(() => undefined, { timeoutMs: 1000, maxItems: 30, maxBytes: 65536, maxReads: 4 })
  const owner = Object.assign(new EventEmitter(), { isDestroyed: () => false }) as WebContents
  try {
    const source = browser.catalog().find(source => source.loginFlows?.includes('F2'))
    if (!source) throw new Error('Missing responsive source fixture')
    await browser.open(owner, source.id, undefined, undefined, 'F2')
    expect(await browser.connection(owner, source.id, undefined, 'F2')).toBe('saved-session')
    expect(await browser.read(owner, source.id, 'F2')).toMatchObject({ status: 'ok' })
    expect(await browser.collectForHost(source.id, 'F1', undefined, new AbortController().signal)).toMatchObject({ status: 'ok' })
    expect(state.windows.length).toBeGreaterThanOrEqual(4)
    expect(state.windows.every(window => window.options.width === 400 && window.options.height === 800 && window.ua === engine)).toBe(true)
    const navigations = state.windows.flatMap(window => window.loads)
    expect(navigations.every(load => load.width === 400 && load.height === 800 && load.ua === engine)).toBe(true)
    expect(navigations.filter(load => load.url === page).length).toBeGreaterThanOrEqual(2)
    expect(navigations.some(load => load.url === 'about:blank')).toBe(true)
    expect([...state.sessions.keys()].some(partition => partition.startsWith('orsus-feed-anonymous-'))).toBe(true)
    expect({ size: viewport, userAgent: engine, connection: 'saved-session', privateRead: 'ok', anonymousRead: 'ok' }).toMatchSnapshot()
  } finally { await browser.dispose() }
  expect(state.windows.every(window => window.destroyed)).toBe(true)
})

it('retains the default constructor dimensions and user agent for an undeclared source', async () => {
  const browser = new DesktopFeedBrowser(() => undefined, { timeoutMs: 1000, maxItems: 30, maxBytes: 65536, maxReads: 4 })
  try {
    const source = browser.catalog().find(source => source.publicFlows?.includes('F3'))
    if (!source) throw new Error('Missing default-window fixture')
    expect(await browser.collectForHost(source.id, 'F3', undefined, new AbortController().signal)).toMatchObject({ status: 'ok' })
    expect(state.windows).toHaveLength(1)
    expect(state.windows[0]?.options.width).toBeUndefined()
    expect(state.windows[0]?.options.height).toBeUndefined()
    expect(state.windows[0]?.ua).toBe(engine)
  } finally { await browser.dispose() }
})
