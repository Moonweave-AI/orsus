/** Snapchat's native browser compatibility preserves real engine identity across owned windows. */
import { EventEmitter } from 'node:events'
import type { WebContents } from 'electron'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DesktopFeedBrowser } from '../src/feed-browser.ts'
import { defineFeedSource } from '../src/feed-descriptor.ts'
import { snapchatFriendsFeed } from '../src/feed-sources/wave7/snapchat-friends.ts'
import { mergeFeedSources } from '../src/feed-sources/index.ts'

const state = vi.hoisted(() => ({ sessions: new Map<string, FakeSession>(), windows: [] as FakeWindow[], initialUserAgent: '' }))
const engine = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_7_0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Cantilune/0.1.0 Electron/44.7.0 Safari/537.36'
const compatible = engine.replace(' Electron/44.7.0', '')
const originalElectron = Object.getOwnPropertyDescriptor(process.versions, 'electron')

interface FakeSession extends EventEmitter {
  ua: string
  getUserAgent(): string
  setUserAgent: ReturnType<typeof vi.fn<(ua: string) => void>>
}
interface FakeWindow extends EventEmitter {
  options: { webPreferences: { session: FakeSession } }
  initialUserAgent: string
  loads: { url: string; ua: string }[]
  destroyed: boolean
}

vi.mock('electron', async () => {
  const { EventEmitter: Emitter } = await import('node:events')
  class Window extends Emitter {
    options: FakeWindow['options']
    initialUserAgent: string
    loads: FakeWindow['loads'] = []
    destroyed = false
    url = ''
    webContents = Object.assign(new Emitter(), {
      getURL: () => this.url, isDestroyed: () => this.destroyed,
      setWindowOpenHandler: vi.fn(), setWebRTCIPHandlingPolicy: vi.fn(),
      getUserAgent: () => this.initialUserAgent,
      setUserAgent: (ua: string) => { this.initialUserAgent = ua },
    })
    constructor(options: FakeWindow['options']) {
      super(); this.options = options; this.initialUserAgent = options.webPreferences.session.ua; state.windows.push(this)
    }
    show() {}
    focus() {}
    isDestroyed() { return this.destroyed }
    async loadURL(url: string) { this.url = url; this.loads.push({ url, ua: this.initialUserAgent }) }
    destroy() { if (!this.destroyed) { this.destroyed = true; this.webContents.emit('destroyed'); this.emit('closed') } }
  }
  return { BrowserWindow: Window, session: { fromPartition: (partition: string) => {
    let value = state.sessions.get(partition)
    if (!value) {
      const target = Object.assign(new Emitter(), {
        ua: state.initialUserAgent, getUserAgent() { return this.ua }, setUserAgent: vi.fn<(ua: string) => void>(),
        setPermissionRequestHandler: vi.fn(), setPermissionCheckHandler: vi.fn(), setDevicePermissionHandler: vi.fn(),
        setDisplayMediaRequestHandler: vi.fn(), webRequest: { onBeforeRequest: vi.fn() },
        flushStorageData: vi.fn(), cookies: Object.assign(new Emitter(), { get: vi.fn(async () => []), flushStore: vi.fn(async () => {}) }),
      })
      target.setUserAgent.mockImplementation((ua) => { target.ua = ua })
      value = target
      state.sessions.set(partition, value)
    }
    return value
  } } }
})
vi.mock('../src/feed-sources/index.ts', async (original) => {
  const actual = await original<typeof import('../src/feed-sources/index.ts')>()
  const { snapchatFriendsFeed: snapchat } = await import('../src/feed-sources/wave7/snapchat-friends.ts')
  const { defineFeedSource: define } = await import('../src/feed-descriptor.ts')
  return { ...actual, openCliFeedDescriptors: [{ ...snapchat, commands: { ...snapchat.commands,
    F1: { driver: 'local', browser: true, authentication: 'anonymous', args: {}, read: async () => [] },
  } }, define('Micro.blog', 'https://micro.blog', {
    F3: { driver: 'local', browser: true, authentication: 'anonymous', args: {}, read: async () => [] },
  })] }
})
vi.mock('../src/feed-descriptor.ts', async (original) => {
  const actual = await original<typeof import('../src/feed-descriptor.ts')>()
  return { ...actual, feedPageActorKey: vi.fn(async () => 'a'.repeat(64)) }
})
vi.mock('../src/feed-cdp.ts', () => ({ attachFeedCdp: vi.fn(async () => ({ endpoint: 'ws://fixture.local', close: vi.fn(async () => {}) })) }))
vi.mock('node:worker_threads', async () => {
  const { EventEmitter: Emitter } = await import('node:events')
  return { Worker: class extends Emitter {
    stdout = { resume: vi.fn() }
    stderr = { resume: vi.fn() }
    terminate = vi.fn(async () => 0)
    constructor() { super(); queueMicrotask(() => this.emit('message', [{ id: 'fixture-story', title: 'Native story caption' }])) }
  } }
})

beforeEach(() => {
  state.sessions.clear(); state.windows.length = 0
  state.initialUserAgent = engine
  Object.defineProperty(process.versions, 'electron', { configurable: true, value: '44.7.0' })
})
afterEach(() => {
  if (originalElectron) Object.defineProperty(process.versions, 'electron', originalElectron)
  else Reflect.deleteProperty(process.versions, 'electron')
})

it('retains the declared compatibility when native Friends is merged with an earlier Snapchat flow', () => {
  const previous = defineFeedSource('Snapchat', 'https://www.snapchat.com', {
    F1: { driver: 'local', browser: true, authentication: 'anonymous', args: {}, read: async () => [] },
  })
  expect(mergeFeedSources([[previous], [snapchatFriendsFeed]])[0]?.browserUserAgent).toBe('snapchat-web')
})

it('uses the same engine-derived UA for Snapchat connect, actor probes, and capture without changing shared sessions', async () => {
  const browser = new DesktopFeedBrowser(() => undefined, { timeoutMs: 1000, maxItems: 30, maxBytes: 65536, maxReads: 4 })
  const owner = Object.assign(new EventEmitter(), { isDestroyed: () => false }) as WebContents
  try {
    expect(snapchatFriendsFeed.browserUserAgent).toBe('snapchat-web')
    await browser.open(owner, snapchatFriendsFeed.id, undefined, undefined, 'F2')
    expect(await browser.connection(owner, snapchatFriendsFeed.id, undefined, 'F2')).toBe('saved-session')
    expect(await browser.read(owner, snapchatFriendsFeed.id, 'F2')).toMatchObject({ status: 'ok', items: [{ id: 'fixture-story' }] })
    expect(await browser.collectForHost(snapchatFriendsFeed.id, 'F1', undefined, new AbortController().signal)).toMatchObject({ status: 'ok' })
    const windows = [...state.windows]
    expect(windows.length).toBeGreaterThanOrEqual(3)
    expect(windows.every(window => window.initialUserAgent === compatible && window.loads.every(load => load.ua === compatible))).toBe(true)
    expect(windows.some(window => window.loads.some(load => load.url === 'about:blank'))).toBe(true)
    expect(windows.filter(window => window.loads.some(load => load.url === 'https://www.snapchat.com/web/')).length).toBeGreaterThanOrEqual(2)
    expect([...state.sessions.values()].every(session => session.setUserAgent.mock.calls.length === 0 && session.ua === engine)).toBe(true)
    expect({ userAgent: compatible, engine: 'Chrome/152.0.0.0', app: 'Cantilune/0.1.0', login: 'saved-session', read: 'ok' }).toMatchSnapshot()
    for (const session of state.sessions.values()) session.ua = `${engine} OtherActiveConsumer/1.0`
  } finally { await browser.dispose() }
  expect([...state.sessions.values()].every(session => session.ua === `${engine} OtherActiveConsumer/1.0`)).toBe(true)
  expect(state.windows.every(window => window.destroyed)).toBe(true)
})

it('leaves undeclared sources unchanged and refuses compatibility on another source or origin', async () => {
  expect(() => defineFeedSource('Micro.blog', 'https://micro.blog', {}, { browserUserAgent: 'snapchat-web' })).toThrow('Invalid feed browser compatibility')
  expect(() => defineFeedSource('Snapchat', 'https://example.com', {}, { browserUserAgent: 'snapchat-web' })).toThrow('Invalid feed browser compatibility')
  const browser = new DesktopFeedBrowser(() => undefined, { timeoutMs: 1000, maxItems: 30, maxBytes: 65536, maxReads: 4 })
  try {
    const source = browser.catalog().find(source => source.nativeDetail === false && source.publicFlows?.includes('F3'))
    if (!source) throw new Error('Missing undeclared source fixture')
    expect(await browser.collectForHost(source.id, 'F3', undefined, new AbortController().signal)).toMatchObject({ status: 'ok' })
    expect(state.windows.every(window => window.initialUserAgent === engine)).toBe(true)
    expect([...state.sessions.values()].every(session => session.setUserAgent.mock.calls.length === 0)).toBe(true)
  } finally { await browser.dispose() }
})

it.each(['Electron/45.0.0', 'MyElectron/44.7.0'])('preserves a product token that is not the actual Electron runtime token: %s', async (token) => {
  state.initialUserAgent = engine.replace('Electron/44.7.0', token)
  const browser = new DesktopFeedBrowser(() => undefined, { timeoutMs: 1000, maxItems: 30, maxBytes: 65536, maxReads: 4 })
  const owner = Object.assign(new EventEmitter(), { isDestroyed: () => false }) as WebContents
  try {
    await browser.open(owner, snapchatFriendsFeed.id, undefined, undefined, 'F2')
    expect(state.windows[0]?.initialUserAgent).toBe(state.initialUserAgent)
  } finally { await browser.dispose() }
})
