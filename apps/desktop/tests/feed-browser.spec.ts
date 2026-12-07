import { webcrypto } from 'node:crypto'
import { EventEmitter, once } from 'node:events'
import { runInNewContext as runVmScript } from 'node:vm'
import type { IpcMain, IpcMainInvokeEvent, WebContents } from 'electron'
import { JSDOM } from 'jsdom'
import { Context } from '@moonweaveai/cordis'
import { brandString } from '@moonweaveai/cantilune-brand'
import { Peer } from '@moonweaveai/cantilune-client-connection'
import { createUserMessage } from '@moonweaveai/cantilune-llm'
import { SessionId } from '@moonweaveai/cantilune-session'
import Storage from '@moonweaveai/cantilune-storage'
import { DomainFacility } from '@moonweaveai/cantilune-storage-domain'
import type { RemoteInvocation } from '@moonweaveai/cantilune-typert-protocol'
import TypertRegistry from '@moonweaveai/cantilune-typert-registry'
import ApprovalService from '@moonweaveai/cantilune-user-approval'
import type { SessionRequestId } from '@moonweaveai/cantilune-api-session-controller'
import FeedController from '@moonweaveai/cantilune-feed-collector'
import { registerConversationAuthorization } from '../../../packages/api/space-controller/src/conversation-native.ts'
import { MockAdapter, textResponse, toolCallResponse } from '../../../packages/core/agent-loop/tests/mock-adapter.ts'
import { MemoryCredentials } from '../../../packages/credentials/credentials/tests/memory.ts'
import { MemoryStorageBackend } from '../../../packages/storage/storage-domain/tests/helpers/memory-backend.ts'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '../../../packages/test-support/agent-loop-testkit/src/index.ts'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { feedCatalog } from '@moonweaveai/cantilune-feed-collector/catalog'
import { FeedCollection } from '@moonweaveai/cantilune-feed-collector/collection'
import { hostMailboxSupersedesLegacy, isDesktopFeedCatalog, type DesktopFeedProvider } from '@moonweaveai/cantilune-feed-collector/desktop-provider'
import { buildEvaluateExpression } from '@jackwener/opencli/browser/utils'
import { CDPBridge } from '@jackwener/opencli/browser/cdp'
import { WebSocketServer, type RawData } from 'ws'
import { DesktopFeedBrowser } from '../src/feed-browser.ts'
import { openCliFeedDescriptors, runFeedCommand } from '../src/feed-adapters.ts'
import { attachFeedCdp } from '../src/feed-cdp.ts'
import { defineFeedSource, FeedAuthRequiredError, FeedUnavailableError } from '../src/feed-descriptor.ts'
import { createFeedFetch } from '../src/feed-http.ts'
import { openFeedInstanceNetwork } from '../src/feed-instance-network.ts'
import { notionLibraryFeeds } from '../src/feed-sources/wave4/d13-notion.ts'
import { registerDesktopFeedIpc } from '../src/feed-ipc.ts'
import { DESKTOP_IPC } from '../src/ipc.ts'
import { feedPageFixture } from './feed-page-fixture.ts'

const state = vi.hoisted(() => ({
  windows: [] as FakeWindow[], sessions: new Map<string, FakeSession>(),
  workers: [] as FakeWorker[], close: vi.fn(async () => {}),
  storage: new Map<string, string>(),
  load: vi.fn(async (_window: FakeWindow, _url: string) => {}),
  evaluate: vi.fn<(window: FakeWindow, expression: string) => Promise<unknown>>(),
  stopInstance: vi.fn(async () => {}),
  runWorker: vi.fn<(worker: FakeWorker) => Promise<unknown>>(),
  actorCapture: vi.fn<(pattern: string) => readonly unknown[]>(),
  realActorBridge: false,
}))

interface NetworkRequestFixture {
  url: string
  method?: string
  initiatorOrigin?: string
  resourceType?: string
}
type NetworkGuard = (request: NetworkRequestFixture, decide: (decision: { cancel: boolean }) => void) => void
interface FakeSession {
  clearData: ReturnType<typeof vi.fn<() => Promise<void>>>
  clearAuthCache: ReturnType<typeof vi.fn<() => Promise<void>>>
  cookies: EventEmitter & {
    flushStore: ReturnType<typeof vi.fn<() => Promise<void>>>
    get: ReturnType<typeof vi.fn<(filter: { url?: string }) => Promise<{ name: string; value: string }[]>>>
  }
  setProxy: ReturnType<typeof vi.fn<(options: Record<string, string>) => Promise<void>>>
  fetch: ReturnType<typeof vi.fn<typeof fetch>>
  webRequest: { onBeforeRequest: ReturnType<typeof vi.fn<(listener: NetworkGuard) => void>> }
}
type WindowOpenHandler = Parameters<WebContents['setWindowOpenHandler']>[0]

interface FakeWindow extends EventEmitter {
  webContents: EventEmitter & {
    getURL(): string
    setWindowOpenHandler: ReturnType<typeof vi.fn<(handler: WindowOpenHandler) => void>>
  }
  options: { webPreferences: Record<string, unknown> }
  destroy(): void
  isDestroyed(): boolean
}
interface FakeWorker extends EventEmitter {
  terminate: ReturnType<typeof vi.fn<() => Promise<number>>>
  request: unknown
}

vi.mock('electron', async () => {
  const { EventEmitter: Emitter } = await import('node:events')
  class Window extends Emitter {
    options: FakeWindow['options']
    url = ''
    webContents = Object.assign(new Emitter(), {
      getURL: () => this.url, setWindowOpenHandler: vi.fn<(handler: WindowOpenHandler) => void>(),
      isDestroyed: () => this.destroyed, setWebRTCIPHandlingPolicy: vi.fn(),
      executeJavaScript: (expression: string) => state.evaluate(this, expression),
    })
    destroyed = false
    constructor(options: FakeWindow['options']) { super(); this.options = options; state.windows.push(this) }
    show() {}
    focus() {}
    async loadURL(url: string) { this.url = url; await state.load(this, url) }
    isDestroyed() { return this.destroyed }
    destroy() { if (!this.destroyed) { this.destroyed = true; this.webContents.emit('destroyed'); this.emit('closed') } }
  }
  return { BrowserWindow: Window, session: { fromPartition: (partition: string) => {
    let value = state.sessions.get(partition)
    if (!value) {
      value = Object.assign(new Emitter(), {
        setPermissionRequestHandler: vi.fn(), setPermissionCheckHandler: vi.fn(), setDevicePermissionHandler: vi.fn(),
        setDisplayMediaRequestHandler: vi.fn(), webRequest: { onBeforeRequest: vi.fn() },
        clearData: vi.fn(async () => {}), clearAuthCache: vi.fn(async () => {}), closeAllConnections: vi.fn(async () => {}),
        setProxy: vi.fn(async () => {}), resolveProxy: vi.fn(async () => 'PROXY 127.0.0.1:4444'),
        fetch: vi.fn(),
        flushStorageData: vi.fn(), cookies: Object.assign(new Emitter(), { get: vi.fn(async () => []), flushStore: vi.fn(async () => {}) }),
      })
      state.sessions.set(partition, value)
    }
    return value
  } } }
})
vi.mock('../src/feed-sources/index.ts', async (original) => {
  const { openCliFeedDescriptors: installed } = await original<typeof import('../src/feed-sources/index.ts')>()
  const { appleMusicFeed: hostedAppleMusic } = await import('../src/feed-sources/wave4/d19-apple-music.ts')
  const unfenced = installed.map((source) => {
    if (source.sourceName === 'Apple Music') return hostedAppleMusic
    const command = source.commands.F2
    if (source.sourceName !== 'Dailymotion' || !command) return source
    const { authCookies: _cookies, ...manual } = command
    return { ...source, commands: { F2: manual },
      search: { flow: 'F2' as const, command: { ...manual,
        input: { kind: 'query' as const, argument: 'query', pattern: '.+' } } } }
  })
  return { openCliFeedDescriptors: unfenced }
})
vi.mock('node:worker_threads', async () => {
  const { EventEmitter: Emitter } = await import('node:events')
  class Worker extends Emitter {
    terminate = vi.fn(async () => 0)
    stdout = { resume: vi.fn() }
    stderr = { resume: vi.fn() }
    request: unknown
    constructor(_url: URL, options: { workerData: unknown }) {
      super()
      this.request = options.workerData
      state.workers.push(this)
      const run = state.runWorker.getMockImplementation()
      if (run) void Promise.resolve().then(() => run(this)).then(
        (rows) => { this.emit('message', rows) },
        (error: unknown) => { this.emit('error', error) },
      )
    }
  }
  return { Worker }
})
vi.mock('@jackwener/opencli/browser/cdp', async (original) => {
  const installed = await original<typeof import('@jackwener/opencli/browser/cdp')>()
  return { ...installed, CDPBridge: vi.fn(function () {
    if (state.realActorBridge) return new installed.CDPBridge()
    return {
      send: vi.fn(async () => undefined),
      async connect() {
        let pattern = ''
        return {
          startNetworkCapture: async (url: string) => { pattern = url; return true },
          readNetworkCapture: async () => [...state.actorCapture(pattern)],
          sleep: async () => {},
        }
      },
      async close() {},
    }
  }) }
})
vi.mock('../src/feed-cdp.ts', () => ({ attachFeedCdp: vi.fn(async () => ({ endpoint: 'ws://127.0.0.1/private', close: state.close })) }))
vi.mock('../src/feed-instance-network.ts', () => ({
  openFeedInstanceNetwork: vi.fn(async () => ({ proxyRules: 'http://127.0.0.1:4444', close: state.stopInstance })),
}))
vi.mock('../src/feed-storage.ts', () => ({ fingerprintFeedStorage: async (window: FakeWindow, origin: string) => {
  window.destroy()
  return state.storage.get(origin) ?? null
} }))

const owner = () => Object.assign(new EventEmitter(), { isDestroyed: () => false }) as WebContents
const limits = { timeoutMs: 500, maxItems: 10, maxBytes: 4096, maxReads: 2 }
const browser = () => new DesktopFeedBrowser(() => 'http://localhost:3000', limits)
const mediumActorBody = '[{"operationName":"Viewer","query":"query Viewer { viewer { id } }","variables":{}}]'

function runInNewContext(expression: string, globals: Record<string, unknown>): unknown {
  const result: unknown = runVmScript(expression, globals)
  return result
}

function retainedCollection(feeds: DesktopFeedBrowser): FeedCollection {
  const collection: unknown = Reflect.get(feeds, 'collection')
  if (!(collection instanceof FeedCollection)) throw new Error('Missing retained feed fixture')
  return collection
}

function networkDecision(source: { id: string }, details: NetworkRequestFixture) {
  const guard = state.sessions.get(`persist:dsh-feed-${source.id}`)?.webRequest.onBeforeRequest.mock.calls[0]?.[0]
  if (!guard) throw new Error('Missing feed network guard')
  const decision = vi.fn<(value: { cancel: boolean }) => void>()
  guard(details, decision)
  return decision.mock.lastCall?.[0]
}

function parseCdpCommand(raw: RawData): { id: number; method: string } {
  if (!Buffer.isBuffer(raw)) throw new Error('Expected a buffered CDP fixture message')
  const command: unknown = JSON.parse(raw.toString('utf8'))
  if (!command || typeof command !== 'object' || !('id' in command) || typeof command.id !== 'number'
    || !('method' in command) || typeof command.method !== 'string') throw new Error('Invalid CDP fixture command')
  return { id: command.id, method: command.method }
}

async function closeCdpServer(server: WebSocketServer): Promise<void> {
  const sockets = [...server.clients].map((socket) => {
    const closed = once(socket, 'close')
    socket.terminate()
    return closed
  })
  const closed = new Promise<void>((resolve, reject) => {
    server.close((error) => { if (error) reject(error); else resolve() })
  })
  await Promise.all([closed, ...sockets])
}

beforeEach(() => {
  state.windows.length = 0
  state.workers.length = 0
  state.runWorker.mockReset()
  state.actorCapture.mockReset()
  state.realActorBridge = false
  state.sessions.clear()
  state.storage.clear()
  state.close.mockClear()
  state.load.mockReset()
  state.evaluate.mockReset()
  state.stopInstance.mockClear()
  vi.mocked(attachFeedCdp).mockReset().mockImplementation(async () => ({ endpoint: 'ws://127.0.0.1/private', close: state.close }))
  vi.mocked(openFeedInstanceNetwork).mockClear()
})

describe('desktop feed browser', () => {
  it('admits only the official Discord Web Gateway handshake in the Discord account partition', async () => {
    const feeds = browser()
    const document = owner()
    const discord = openCliFeedDescriptors.find(item => item.sourceName === 'Discord公开公告频道')!
    const weibo = openCliFeedDescriptors.find(item => item.sourceName === '微博')!
    await feeds.open(document, discord.id)
    await feeds.open(document, weibo.id)
    const request = { url: 'wss://gateway.discord.gg/?encoding=json&v=9&compress=zlib-stream', method: 'GET',
      initiatorOrigin: 'https://discord.com', resourceType: 'webSocket' }
    expect(networkDecision(discord, request)).toEqual({ cancel: false })
    expect(networkDecision(weibo, request)).toEqual({ cancel: true })
    for (const invalid of [
      { ...request, initiatorOrigin: 'https://example.org' },
      { ...request, initiatorOrigin: '' },
      { ...request, resourceType: 'xhr' },
      { ...request, method: 'POST' },
      { ...request, url: request.url + '&v=9' },
      { ...request, url: request.url + '&token=fixture' },
      { ...request, url: request.url.replace('gateway.discord.gg', 'gateway.discord.gg.example.org') },
      { ...request, url: request.url.replace('/?', '/other?') },
    ]) expect(networkDecision(discord, invalid)).toEqual({ cancel: true })
    await feeds.dispose()
  })

  it('admits the WhatsApp pairing socket only from the WhatsApp Web account partition', async () => {
    const feeds = browser()
    const document = owner()
    const whatsapp = openCliFeedDescriptors.find(item => item.sourceName === 'WhatsApp Channels')!
    const discord = openCliFeedDescriptors.find(item => item.sourceName === 'Discord公开公告频道')!
    await feeds.open(document, whatsapp.id)
    await feeds.open(document, discord.id)
    const request = { url: 'wss://web.whatsapp.com/ws/chat', method: 'GET', initiatorOrigin: 'https://web.whatsapp.com', resourceType: 'webSocket' }
    expect(networkDecision(whatsapp, request)).toEqual({ cancel: false })
    expect(networkDecision(discord, request)).toEqual({ cancel: true })
    for (const invalid of [
      { ...request, initiatorOrigin: 'https://www.whatsapp.com' }, { ...request, initiatorOrigin: '' },
      { ...request, method: 'POST' }, { ...request, url: request.url + '?token=fixture' },
      { ...request, url: request.url.replace('/chat', '/other') },
      { ...request, url: request.url.replace('whatsapp.com', 'whatsapp.com.example.org') },
    ]) expect(networkDecision(whatsapp, invalid)).toEqual({ cancel: true })
    await feeds.dispose()
  })

  it('admits only Telegram Web K account sockets for the recommended channels reader', async () => {
    const feeds = browser()
    const document = owner()
    const telegram = openCliFeedDescriptors.find(item => item.sourceName === 'Telegram公开频道')!
    const discord = openCliFeedDescriptors.find(item => item.sourceName === 'Discord公开公告频道')!
    await feeds.open(document, telegram.id)
    await feeds.open(document, discord.id)
    const request = { url: 'wss://kws1.web.telegram.org/apiws', method: 'GET', initiatorOrigin: 'https://web.telegram.org', resourceType: 'webSocket' }
    expect(networkDecision(telegram, request)).toEqual({ cancel: false })
    expect(networkDecision(telegram, { ...request, url: 'wss://kws5.web.telegram.org/apiws' })).toEqual({ cancel: false })
    expect(networkDecision(discord, request)).toEqual({ cancel: true })
    for (const invalid of [
      { ...request, initiatorOrigin: 'https://t.me' }, { ...request, method: 'POST' },
      { ...request, url: 'wss://kws6.web.telegram.org/apiws' }, { ...request, url: 'wss://kws1.web.telegram.org.example.org/apiws' },
      { ...request, url: 'wss://kws1.web.telegram.org/apiws_test' }, { ...request, url: request.url + '?token=fixture' },
    ]) expect(networkDecision(telegram, invalid)).toEqual({ cancel: true })
    await feeds.dispose()
  })

  it('reuses only the temporary public verification partition for subsequent Roboflow reads', async () => {
    const feeds = browser()
    const document = owner()
    const source = openCliFeedDescriptors.find(item => item.sourceName === 'Roboflow Universe')!
    const available = feeds.catalog().find(item => item.id === source.id)
    expect(available).toMatchObject({ canVerifyPublic: true, canConnect: false })
    expect(available?.publicFlows).toEqual(expect.arrayContaining(['F1', 'F2', 'F4']))
    await expect(feeds.open(document, source.id, 'https://example.org')).rejects.toThrow('fixed page')
    await expect(feeds.open(document, source.id)).rejects.toThrow('has not requested browser verification')
    const challenged = feeds.read(document, source.id, 'F1')
    await vi.waitFor(() => { expect(state.workers).toHaveLength(1) })
    state.workers[0]?.emit('message', { status: 'verification-required' })
    expect(await challenged).toEqual({ status: 'verification-required' })
    await feeds.open(document, source.id)
    const visible = state.windows[1]!
    expect(visible.webContents.getURL()).toBe('https://universe.roboflow.com/')
    const anonymous = state.sessions.get(`dsh-feed-anonymous-${source.id}`)!
    const saved = state.sessions.get(`persist:dsh-feed-${source.id}`)!
    expect(visible.options.webPreferences.session).toBe(anonymous)
    expect(visible.options.webPreferences.session).not.toBe(saved)
    for (const event of ['will-navigate', 'will-redirect']) {
      const preventDefault = vi.fn()
      visible.webContents.emit(event, { url: 'https://universe.roboflow.com/?__cf_chl_tk=fixture', isMainFrame: true, preventDefault })
      expect(preventDefault).not.toHaveBeenCalled()
      visible.webContents.emit(event, { url: 'https://challenges.cloudflare.com/fixture', isMainFrame: false, preventDefault })
      expect(preventDefault).not.toHaveBeenCalled()
      visible.webContents.emit(event, { url: 'https://universe.roboflow.com/login', isMainFrame: true, preventDefault })
      visible.webContents.emit(event, { url: 'https://universe.roboflow.com/?next=login', isMainFrame: true, preventDefault })
      visible.webContents.emit(event, { url: 'https://app.roboflow.com/login', isMainFrame: true, preventDefault })
      expect(preventDefault).toHaveBeenCalledTimes(3)
    }
    visible.destroy()
    expect(saved.cookies.flushStore).not.toHaveBeenCalled()
    expect(await feeds.collectForHost(source.id, 'F1', undefined, new AbortController().signal, 'a'.repeat(64)))
      .toEqual({ status: 'unavailable' })
    expect(state.workers).toHaveLength(1)
    const reading = feeds.read(document, source.id, 'F1')
    await vi.waitFor(() => { expect(state.workers).toHaveLength(2) })
    expect(state.windows[2]?.options.webPreferences.session).toBe(anonymous)
    expect(saved.cookies.get).not.toHaveBeenCalled()
    state.workers[1]?.emit('message', [{ id: 'public-project', title: 'Public fixture' }])
    expect(await reading).toMatchObject({ status: 'ok', items: [{ id: 'public-project' }] })
    await expect(feeds.open(document, source.id)).rejects.toThrow('has not requested browser verification')
    await feeds.dispose()
  })

  it('keeps verification and account sign-in in separate windows and partitions for one source', async () => {
    const feeds = browser()
    const document = owner()
    const invoke = feedIpcFixture(feeds, document)
    const foreign = feedIpcFixture(feeds, owner())
    const source = openCliFeedDescriptors.find(item => item.sourceName === 'Fishbowl')!
    const verify = [source.id, undefined, 'public-verification'] as const
    try {
      const catalog = feeds.catalog().find(item => item.id === source.id)
      expect(catalog).toMatchObject({
        canVerifyPublic: true, canConnect: true, loginFlows: ['F1', 'F2', 'F5'], publicFlows: ['F3', 'F4'],
      })
      expect(isDesktopFeedCatalog([catalog])).toBe(true)
      await expect(invoke(DESKTOP_IPC.feedOpen, ...verify)).rejects.toThrow('has not requested browser verification')
      await expect(invoke(DESKTOP_IPC.feedOpen, source.id, undefined, 'invalid')).rejects.toThrow('Invalid feed browser action')
      await expect(invoke(DESKTOP_IPC.feedOpen, source.id, 'https://example.org', 'public-verification')).rejects.toThrow('fixed page')
      const reading = invoke(DESKTOP_IPC.feedRead, source.id, 'F4')
      await vi.waitFor(() => { expect(state.workers).toHaveLength(1) })
      const saved = state.sessions.get(`persist:dsh-feed-${source.id}`)!
      const guest = state.sessions.get(`dsh-feed-anonymous-${source.id}`)!
      expect(state.windows[0]?.options.webPreferences.session).toBe(guest)
      expect(saved.cookies.get).not.toHaveBeenCalled()
      state.workers[0]?.emit('message', { status: 'verification-required' })
      await expect(reading).resolves.toEqual({ status: 'verification-required' })
      await expect(foreign(DESKTOP_IPC.feedOpen, ...verify)).rejects.toThrow('another document')

      await invoke(DESKTOP_IPC.feedOpen, source.id)
      await invoke(DESKTOP_IPC.feedOpen, ...verify)
      const login = state.windows[1]!
      const challenge = state.windows[2]!
      expect(login.webContents.getURL()).toBe(source.loginUrl)
      expect(login.options.webPreferences.session).toBe(saved)
      expect(challenge.webContents.getURL()).toBe(source.publicVerificationUrl)
      expect(challenge.options.webPreferences.session).toBe(guest)
      const preventDefault = vi.fn()
      challenge.webContents.emit('will-navigate', { url: source.loginUrl, isMainFrame: true, preventDefault })
      expect(preventDefault).toHaveBeenCalledOnce()

      fishbowlFixture(() => 'a'.repeat(24))
      const privateRead = invoke(DESKTOP_IPC.feedRead, source.id, 'F1')
      await vi.waitFor(() => { expect(state.workers).toHaveLength(2) })
      expect(state.windows.at(-1)?.options.webPreferences.session).toBe(saved)
      state.workers[1]?.emit('message', { status: 'verification-required' })
      await expect(privateRead).resolves.toEqual({ status: 'failed' })

      await invoke(DESKTOP_IPC.feedDisconnect, source.id)
      expect(login.isDestroyed()).toBe(true)
      expect(challenge.isDestroyed()).toBe(false)
      expect(guest.clearData).not.toHaveBeenCalled()
      const cookieReads = saved.cookies.get.mock.calls.length
      const retry = invoke(DESKTOP_IPC.feedRead, source.id, 'F4')
      await vi.waitFor(() => { expect(state.workers).toHaveLength(3) })
      expect(state.windows.at(-1)?.options.webPreferences.session).toBe(guest)
      state.workers[2]?.emit('message', [{ id: 'public-rank', title: 'Public item', content: { format: 'text', text: 'Public body' } }])
      const retained = firstFeedRef(await retry)
      expect(saved.cookies.get).toHaveBeenCalledTimes(cookieReads)
      await expect(invoke(DESKTOP_IPC.feedReadItem, retained)).resolves.toMatchObject({
        status: 'ok', hit: { item: { id: 'public-rank' } }, content: { kind: 'full', text: 'Public body' },
      })
      await feeds.releaseOwner(document)
      expect(challenge.isDestroyed()).toBe(true)
      await expect(invoke(DESKTOP_IPC.feedOpen, ...verify)).rejects.toThrow('has not requested browser verification')
    } finally {
      await feeds.dispose()
    }
  })

  it('opens the challenged eBay resource in its guest partition and fences the verification return', async () => {
    const feeds = browser()
    const document = owner()
    const source = openCliFeedDescriptors.find(item => item.sourceName === 'Ebay')!
    const selected = 'https://www.ebay.com/sch/i.html?_ssn=sellerresource&_sop=10&_dmd=1'
    const challenge = (path: string, ru = selected) => 'https://www.ebay.com/splashui/' + path + '?' + new URLSearchParams({
      ap: '1', appName: 'ebay', ru, iid: 'fixture', iim: 'fixture', iia: 'fixture', iiz: 'fixture',
    }).toString()
    expect(feeds.catalog().find(item => item.id === source.id)).toMatchObject({ canVerifyPublic: true, canConnect: true })
    const reading = feeds.read(document, source.id, 'F5', 'sellerresource')
    await vi.waitFor(() => { expect(state.workers).toHaveLength(1) })
    state.workers[0]?.emit('message', { status: 'verification-required' })
    expect(await reading).toEqual({ status: 'verification-required' })
    await expect(feeds.open(owner(), source.id, undefined, 'public-verification')).rejects.toThrow('another document')
    await feeds.open(document, source.id, undefined, 'public-verification')
    const visible = state.windows[1]!
    expect(visible.webContents.getURL()).toBe(selected)
    const saved = state.sessions.get(`persist:dsh-feed-${source.id}`)!
    expect(visible.options.webPreferences.session).toBe(state.sessions.get(`dsh-feed-anonymous-${source.id}`))
    expect(visible.options.webPreferences.session).not.toBe(saved)
    const allows = (event: string, url: string) => {
      const preventDefault = vi.fn()
      visible.webContents.emit(event, { url, isMainFrame: true, preventDefault })
      return preventDefault.mock.calls.length === 0
    }
    const submit = 'https://www.ebay.com/splashui/captcha_submit'
    expect(allows('will-redirect', challenge('challenge'))).toBe(true)
    expect(allows('will-navigate', challenge('captcha'))).toBe(true)
    expect(allows('will-navigate', submit)).toBe(false)
    vi.spyOn(visible.webContents, 'getURL').mockReturnValue(challenge('captcha'))
    expect(allows('will-navigate', submit)).toBe(true)
    expect(allows('will-redirect', selected)).toBe(true)
    for (const invalid of [
      challenge('captcha', selected.replace('sellerresource', 'different-seller')),
      challenge('captcha', 'https://signin.ebay.com/ws/eBayISAPI.dll?ru=' + encodeURIComponent(selected)),
      challenge('captcha') + '&ru=' + encodeURIComponent(selected),
      challenge('captcha').replace('www.ebay.com/splashui', 'example.org/splashui'),
      'https://www.ebay.com/mye/myebay/watchlist',
      submit + '?next=anything',
    ]) expect(allows('will-redirect', invalid)).toBe(false)
    await feeds.releaseOwner(document)
    expect(visible.isDestroyed()).toBe(true)
    expect(saved.cookies.flushStore).not.toHaveBeenCalled()
    await expect(feeds.open(document, source.id, undefined, 'public-verification')).rejects.toThrow('has not requested browser verification')
    await feeds.dispose()
  })

  it('uses the public eBay seller reader and retained description without an issuer grant', async () => {
    const feeds = browser()
    const source = openCliFeedDescriptors.find(item => item.sourceName === 'Ebay')!
    const ctx = new Context()
    const peer = new Peer(ctx, { principal: { kind: 'owner' } })
    const signal = new AbortController().signal
    const invocation: RemoteInvocation = {
      peer, request: { namespace: 'feeds', method: 'readInput', args: {} },
      service: 'feedController', signal, uplink: async function* () {},
    }
    const item = { id: '257838501216', title: 'Blue polo', url: 'https://www.ebay.com/itm/257838501216' }
    ctx.provide('desktopFeedProvider', {
      catalog: () => feeds.catalog(),
      accountKey: (source, flow, cancellation, scope, resource) => feeds.accountKey(source, flow, cancellation ?? signal, scope, resource),
      read: (source, flow, input, cancellation, expected) => feeds.collectForHost(source, flow, input, cancellation ?? signal, expected),
      search: (source, query, cancellation, expected) => feeds.searchForHost(source, query, cancellation ?? signal, expected),
      readItem: (source, flow, selected, cancellation, expected) =>
        feeds.readDetailForHost(source, flow, selected, cancellation ?? signal, expected),
    })
    state.runWorker.mockImplementation(async ({ request }) => {
      if (!request || typeof request !== 'object' || !('operation' in request)) throw new Error('Missing feed operation')
      if (request.operation === 'F5') {
        expect(request).toMatchObject({ input: 'sellerresource/181149' })
        return [item]
      }
      if (request.operation === 'detail') {
        expect(request).toMatchObject({ input: item.id })
        return [{ ...item, content: { format: 'text', text: 'The seller description.' } }]
      }
      throw new Error('Unexpected eBay operation')
    })
    try {
      const host = new FeedController(ctx.extend({ invocation }), FeedController.Config({}))
      const collected = await host.readInput(source.id, 'F5', 'sellerresource/181149')
      expect(collected).toMatchObject({ status: 'ok', items: [item] })
      if (collected.status !== 'ok' || !collected.items[0]?.ref) throw new Error('Missing retained eBay item')
      expect(await host.readItem(collected.items[0].ref)).toMatchObject({
        status: 'ok', content: { kind: 'full', origin: 'native', text: 'The seller description.' },
      })
      expect(state.workers).toHaveLength(2)
    } finally {
      await feeds.dispose()
      await peer.dispose()
      await ctx.fiber.dispose()
    }
  })

  it('finds and reads the same retained ResearchGate ranking summary through the Host', async () => {
    const feeds = browser()
    const source = openCliFeedDescriptors.find(item => item.sourceName === 'ResearchGate')!
    const command = source.commands.F4!
    const ctx = new Context()
    const peer = new Peer(ctx, { principal: { kind: 'owner' } })
    const signal = new AbortController().signal
    const invocation: RemoteInvocation = {
      peer, request: { namespace: 'feeds', method: 'readInput', args: {} },
      service: 'feedController', signal, uplink: async function* () {},
    }
    const provider: DesktopFeedProvider = {
      catalog: () => feeds.catalog(),
      accountKey: (source, flow, cancellation, scope, resource) => feeds.accountKey(source, flow, cancellation ?? signal, scope, resource),
      read: (source, flow, input, cancellation, expected) => feeds.collectForHost(source, flow, input, cancellation ?? signal, expected),
      search: (source, query, cancellation, expected) => feeds.searchForHost(source, query, cancellation ?? signal, expected),
      readItem: (source, flow, item, cancellation, expected) =>
        feeds.readDetailForHost(source, flow, item, cancellation ?? signal, expected),
    }
    ctx.provide('desktopFeedProvider', provider)
    const journal = 'Scientific-Reports-2045-2322'
    const selected = `${source.origin}/journal/${journal}`
    const item = { id: '413850461', title: 'Forest structure study', url: `${source.origin}/publication/413850461_Forest` }
    const summary = 'ResearchGate · Scientific Reports · #1 · 1320 reads in the past 30 days'
    const { window } = new JSDOM(`<h1>Scientific Reports</h1><h2>Top-read articles</h2>
      <p>1,320 reads in the past 30 days</p><a href="${item.url}">${item.title}</a><h2>Aims and scope</h2>`, { url: selected })
    const page = feedPageFixture({
      goto: async (url: string) => { expect(url).toBe(selected) },
      evaluate: (code: string | ((...args: never[]) => unknown), ...args: unknown[]) => runInNewContext(
        buildEvaluateExpression(code, args), { document: window.document, location: window.location, URL },
      ),
    })
    state.runWorker.mockImplementation(async ({ request }) => {
      expect(request).toMatchObject({ operation: 'F4', input: journal })
      return runFeedCommand(source, command, page, limits.maxItems, limits.maxBytes, journal)
    })
    try {
      const host = new FeedController(ctx.extend({ invocation }), FeedController.Config({}))
      const result = await host.readInput(source.id, 'F4', journal)
      expect(result).toMatchObject({ status: 'ok', items: [{ ...item, summary }] })
      if (result.status !== 'ok' || !result.items[0]?.ref) throw new Error('Missing retained ResearchGate item')
      const ref = result.items[0].ref
      expect(await host.search({ mode: 'collected', source: source.id, flow: 'F4', query: item.title })).toMatchObject({
        status: 'ok', items: [{ ref, item }],
      })
      expect(await host.readItem(ref)).toMatchObject({ status: 'ok', hit: { ref, item }, content: { kind: 'summary', text: summary } })
      expect(state.workers).toHaveLength(1)
    } finally {
      window.close()
      await feeds.dispose()
      await peer.dispose()
      await ctx.fiber.dispose()
    }
  })

  it('rejects a verification result for a reader without a public verification page', async () => {
    const feeds = browser()
    const document = owner()
    const source = openCliFeedDescriptors.find(item => item.sourceName === 'V2EX')!
    const reading = feeds.read(document, source.id, 'F4')
    await vi.waitFor(() => { expect(state.workers).toHaveLength(1) })
    state.workers[0]?.emit('message', { status: 'verification-required' })
    expect(await reading).toEqual({ status: 'failed' })
    await feeds.dispose()
  })

  it('opens the exact hosted Apple Music consent window only from the visible sign-in page', async () => {
    const feeds = browser()
    const document = owner()
    const apple = openCliFeedDescriptors.find(item => item.sourceName === 'Apple Music')!
    await feeds.open(document, apple.id)
    const opener = state.windows[0]!
    const handler = (window: FakeWindow) => {
      const callback = window.webContents.setWindowOpenHandler.mock.lastCall?.[0]
      if (!callback) throw new Error('Missing feed window policy')
      return callback
    }
    const request: Electron.HandlerDetails = {
      url: 'https://authorize.music.apple.com/woa?developerToken=fixture', frameName: 'apple-music-service-view',
      features: '', disposition: 'new-window', referrer: { url: 'https://auth.moonweaveai.org/', policy: 'default' },
    }
    for (const rejected of [
      { ...request, frameName: '_blank' },
      { ...request, url: 'https://authorize.music.apple.com/woa/unexpected' },
      { ...request, url: 'https://authorize.music.apple.com.evil.test/woa' },
      { ...request, postBody: { contentType: 'application/x-www-form-urlencoded', data: [] } },
    ]) expect(handler(opener)(rejected)).toEqual({ action: 'deny' })
    const allowed = handler(opener)(request)
    expect(allowed.action).toBe('allow')
    const contents = allowed.createWindow?.({ webPreferences: { nodeIntegration: true, webSecurity: false, preload: '/test' } })
    const popup = state.windows[1]!
    expect(contents).toBe(popup.webContents)
    expect(popup.options.webPreferences).toEqual({ session: opener.options.webPreferences.session,
      nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true })
    expect(handler(opener)(request)).toEqual({ action: 'deny' })
    expect(handler(popup)(request)).toEqual({ action: 'deny' })
    for (const event of ['will-navigate', 'will-redirect']) {
      const preventDefault = vi.fn()
      popup.webContents.emit(event, { url: 'https://activate.apple.com/mkauth', preventDefault })
      expect(preventDefault).not.toHaveBeenCalled()
      popup.webContents.emit(event, { url: 'https://example.org/other', preventDefault })
      expect(preventDefault).toHaveBeenCalledOnce()
    }
    expect(await feeds.connection(document, apple.id)).toBe('signing-in')
    expect(handler(state.windows[2]!)(request)).toEqual({ action: 'deny' })
    await feeds.releaseOwner(document)
    expect(popup.isDestroyed()).toBe(true)
    await feeds.dispose()
  })

  it('retains public OpenCLI items from the anonymous partition', async () => {
    const feeds = browser()
    const document = owner()
    const source = openCliFeedDescriptors.find(item => item.sourceName === 'V2EX')!
    const command = source.commands.F4!
    const url = 'https://www.v2ex.com/t/123'
    const title = 'A public topic'
    const transport = vi.fn<typeof fetch>(async () => Response.json([
      { id: 123, title, node: { title: 'Technology' }, replies: 0, url },
    ]))
    const signal = new AbortController().signal
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(
      createFeedFetch(command.networkOrigins ?? [source.origin], command.maxRequests ?? 1, limits.maxBytes, signal, transport),
    )
    try {
      const rows = await runFeedCommand(source, command, null, limits.maxItems, limits.maxBytes)
      expect(transport).toHaveBeenCalledOnce()
      const request = new Request(...transport.mock.calls[0]!)
      expect(request.url).toBe('https://www.v2ex.com/api/topics/hot.json')
      expect(request.headers.has('cookie')).toBe(false)
      expect(rows).toEqual([{ id: '123', title, url }])

      const available = feeds.catalog().find(item => item.id === source.id)
      expect(available?.publicFlows).toEqual(expect.arrayContaining(['F4']))
      expect(available?.autoFlows).toEqual(expect.arrayContaining(['F4']))
      const pending = feeds.read(document, source.id, 'F4')
      await vi.waitFor(() => { expect(state.workers).toHaveLength(1) })
      const guest = state.sessions.get(`dsh-feed-anonymous-${source.id}`)
      const saved = state.sessions.get(`persist:dsh-feed-${source.id}`)
      expect(guest).toBeDefined()
      expect(saved).toBeDefined()
      expect(state.windows.map(window => window.options.webPreferences.session)).toEqual([guest])
      expect(saved?.cookies.get).not.toHaveBeenCalled()
      state.workers[0]!.emit('message', rows)

      const result = await pending
      if (result.status !== 'ok') throw new Error('Expected a retained topic')
      const ref = result.items[0]?.ref
      expect(ref).toMatch(/^[a-f0-9]{64}$/)
      expect(await feeds.search(document, { mode: 'collected', query: title, source: source.id })).toMatchObject({
        status: 'ok', items: [{ ref, item: { id: '123', title, url } }],
      })
      const detail = feeds.readItem(document, ref)
      await vi.waitFor(() => { expect(state.workers).toHaveLength(2) })
      expect(state.workers[1]!.request).toMatchObject({ operation: 'detail', input: '123' })
      expect(state.windows).toHaveLength(1)
      const content = { text: 'Public topic body', format: 'text' }
      state.workers[1]!.emit('message', [{ id: '123', title, url, content }])
      expect(await detail).toMatchObject({
        status: 'ok', hit: { ref, item: { id: '123', title, url } },
        content: { kind: 'full', ...content },
      })
    } finally {
      fetchMock.mockRestore()
      await feeds.dispose()
    }
  })

  it('shows an unfenced manual result without exposing it through collected or native search', async () => {
    const feeds = browser()
    const document = owner()
    const source = feedCatalog.find(item => item.name === 'Dailymotion')!
    await feeds.disconnect(document, source.id)
    expect(await feeds.connection(document, source.id)).toBe('signed-out')
    await feeds.open(document, source.id)
    expect(await feeds.connection(document, source.id)).toBe('signing-in')
    state.windows[0]!.destroy()
    expect(await feeds.connection(document, source.id)).toBe('unverified')
    const pending = feeds.read(document, source.id, 'F2')
    await vi.waitFor(() => { expect(state.workers).toHaveLength(1) })
    state.workers[0]!.emit('message', [{ id: 'fixture', title: 'Fixture result' }])
    expect(await pending).toMatchObject({ status: 'ok', items: [{ id: 'fixture', title: 'Fixture result' }] })
    const result = await pending
    if (result.status !== 'ok') throw new Error('Expected manual-only rows')
    expect(result.items[0]?.ref).toBeUndefined()
    expect(feeds.catalog().find(item => item.id === source.id)).toMatchObject({ nativeSearch: false, autoFlows: [] })
    expect(await feeds.search(document, { mode: 'collected', query: 'Fixture result', source: source.id }))
      .toMatchObject({ status: 'ok', items: [] })
    expect(await feeds.search(document, { mode: 'native', query: 'Fixture result', source: source.id }))
      .toEqual({ status: 'unavailable' })
    expect(state.workers).toHaveLength(1)
    await feeds.dispose()
  })

  it('checks the linked WhatsApp actor on fresh pages while the visible sign-in page can keep its old actor', async () => {
    const maxBytes = 1024 * 1024
    const feeds = new DesktopFeedBrowser(() => undefined, { ...limits, maxBytes })
    const document = owner()
    const signal = new AbortController().signal
    const source = openCliFeedDescriptors.find(item => item.sourceName === 'WhatsApp Channels')!
    const command = source.commands.F4!
    const first = '1555010001@c.us'
    const second = '1555010002@c.us'
    let actor: string | undefined
    let visibleActor: string | undefined = undefined
    const provider = (origin: string, selected = actor) => {
      const sdk = { isFullReady: true, conn: { isAuthenticated: () => Boolean(selected), getMyUserId: () => ({ _serialized: selected }) } }
      const requireModule = (name: string) => name === 'WAWebL10N' ? { getRegion: () => 'US' }
        : { fetchNewsletterDirectories: async () => ({ newsletters: [{ id: { _serialized: '120363000000000001@newsletter' }, name: 'Private marker' }] }) }
      return { location: { origin }, WPP: sdk, window: { WPP: sdk, require: requireModule }, crypto: webcrypto, TextEncoder,
        __name: (value: unknown) => value }
    }
    const visibleWindow = () => state.windows[0]
    state.evaluate.mockImplementation(async (window, script) =>
      runInNewContext(script, provider(new URL(window.webContents.getURL()).origin, window === visibleWindow() ? visibleActor : actor)))
    const complete = async (count: number, workerActor: string) => {
      await vi.waitFor(() => { expect(state.workers).toHaveLength(count) })
      const worker = state.workers[count - 1]!
      const request = worker.request as { accountKey: string }
      const page = feedPageFixture({ goto: async () => {}, evaluate: (code: string | ((...args: never[]) => unknown), ...args: unknown[]) =>
        runInNewContext(buildEvaluateExpression(code, args), provider(source.origin, workerActor)) })
      try {
        const rows = await runFeedCommand(source, command, page, 10, maxBytes, undefined,
          { signal, timeoutMs: limits.timeoutMs, accountKey: request.accountKey })
        worker.emit('message', rows)
      } catch (error) {
        if (!(error instanceof FeedAuthRequiredError)) throw error
        worker.emit('message', { status: 'auth-required' })
      }
    }

    await feeds.open(document, source.id)
    expect(await feeds.connection(document, source.id)).toBe('signing-in')
    expect(await feeds.read(document, source.id, 'F4')).toEqual({ status: 'auth-required' })
    expect(state.workers).toHaveLength(0)
    expect(state.windows).toHaveLength(3)
    expect(state.windows.slice(1).every(window => window.isDestroyed())).toBe(true)
    actor = first
    visibleActor = first
    expect(await feeds.connection(document, source.id)).toBe('saved-session')
    expect(feeds.catalog().find(item => item.id === source.id)?.autoFlows).toEqual(expect.arrayContaining(['F4', 'F5']))
    const key = await feeds.accountKey(source.id, 'F4', signal)
    expect(key).toMatch(/^[a-f0-9]{64}$/)
    expect(await feeds.accountKey(source.id, 'F5', signal)).toBe(key)
    const reading = feeds.read(document, source.id, 'F4')
    await complete(1, first)
    const snapshot = await reading
    if (snapshot.status !== 'ok') throw new Error('Expected authorized WhatsApp items')
    const ref = snapshot.items[0]?.ref
    expect(ref).toBeDefined()
    expect(await feeds.search(document, { mode: 'collected', query: 'Private marker', source: source.id }))
      .toMatchObject({ status: 'ok', items: [{ ref }] })
    expect(await feeds.readItem(document, ref)).toMatchObject({ status: 'ok' })
    const scheduled = feeds.collectForHost(source.id, 'F4', undefined, signal)
    await complete(2, first)
    expect(await scheduled).toMatchObject({ status: 'ok', items: [{ title: 'Private marker' }] })
    expect([...state.sessions.keys()]).toEqual([`persist:dsh-feed-${source.id}`])

    actor = undefined
    expect(await feeds.connection(document, source.id)).toBe('signing-in')
    expect(await feeds.readItem(document, ref)).toEqual({ status: 'unavailable' })
    expect(await feeds.search(document, { mode: 'collected', query: 'Private marker', source: source.id }))
      .toMatchObject({ status: 'ok', items: [] })
    expect(await feeds.collectForHost(source.id, 'F4', undefined, signal)).toEqual({ status: 'auth-required' })
    expect(state.load.mock.calls.filter(([window]) => window === visibleWindow())).toEqual([[visibleWindow(), source.origin]])
    expect(state.evaluate.mock.calls.every(([window]) => window !== visibleWindow())).toBe(true)
    expect(state.evaluate.mock.calls.some(([, script]) => script.includes('wppconnect-team/wa-js v4.7.2')
      && script.includes('self.WPP='))).toBe(true)
    expect(visibleWindow()?.isDestroyed()).toBe(false)

    actor = second
    expect(await feeds.accountKey(source.id, 'F4', signal)).not.toBe(key)
    expect(await feeds.collectForHost(source.id, 'F4', undefined, signal, key ?? undefined)).toEqual({ status: 'auth-required' })
    expect(state.workers).toHaveLength(2)
    expect(await feeds.readItem(document, ref)).toEqual({ status: 'unavailable' })
    const mismatch = feeds.collectForHost(source.id, 'F4', undefined, signal)
    await complete(3, first)
    expect(await mismatch).toEqual({ status: 'auth-required' })
    actor = undefined
    visibleWindow()?.destroy()
    expect(await feeds.connection(document, source.id)).toBe('signed-out')
    expect(await feeds.collectForHost(source.id, 'F4', undefined, signal)).toEqual({ status: 'auth-required' })
    actor = first
    expect(await feeds.readItem(document, ref)).toEqual({ status: 'unavailable' })
    await feeds.dispose()
    expect(state.windows.every(window => window.isDestroyed())).toBe(true)
  })

  it('routes flow-specific Tencent sign-in through IPC and keeps separate verified page actors', async () => {
    const feeds = browser()
    const document = owner()
    const invoke = feedIpcFixture(feeds, document)
    const source = openCliFeedDescriptors.find(item => item.sourceName === '腾讯自选股')!
    const information = source.commands.F1!.authPage!.url
    const watchlist = source.commands.F2!.authPage!.url
    let informationActor = false
    state.evaluate.mockImplementation(async (window, expression) => {
      const location = new URL(window.webContents.getURL())
      return runInNewContext(expression, { location,
        document: { cookie: informationActor ? 'wzq_qluin=information-owner; wzq_qlskey=valid-secret' : '' },
        loginData: { loginType: 'qq', qq_fskey: 'watch-secret', qq_openid: 'watch-owner' } })
    })
    try {
      await invoke(DESKTOP_IPC.feedOpen, source.id, undefined, undefined, 'F2')
      expect(state.load.mock.calls[0]?.[1]).toBe(watchlist)
      expect(await invoke(DESKTOP_IPC.feedConnection, source.id, undefined, 'F2')).toBe('saved-session')
      const key = await feeds.accountKey(source.id, 'F2', new AbortController().signal)
      const collection = retainedCollection(feeds)
      const saved = collection.retain(source.id, 'F2', undefined, { status: 'ok', fetchedAt: '2026-11-07',
        items: [{ id: 'sh600000', title: 'Saved security', summary: 'Watchlist quote' }] }, key ?? undefined).items[0]!.ref
      expect(await invoke(DESKTOP_IPC.feedConnection, source.id, undefined, 'F1')).toBe('signed-out')
      await invoke(DESKTOP_IPC.feedOpen, source.id, undefined, undefined, 'F1')
      expect(state.load.mock.calls.some(([, url]) => url === information)).toBe(true)
      expect([...state.sessions.keys()].filter(id => id.startsWith('persist:'))).toEqual([`persist:dsh-feed-${source.id}`])
      expect(await invoke(DESKTOP_IPC.feedConnection, source.id, undefined, 'F1')).toBe('signing-in')
      expect(await invoke(DESKTOP_IPC.feedConnection, source.id, undefined, 'F2')).toBe('saved-session')
      expect(await feeds.readItem(document, saved)).toMatchObject({ status: 'ok', content: { text: 'Watchlist quote' } })
      informationActor = true
      expect(await invoke(DESKTOP_IPC.feedConnection, source.id, undefined, 'F1')).toBe('saved-session')
      expect(await feeds.accountKey(source.id, 'F1', new AbortController().signal)).not.toBe(key)
      const publicSource = openCliFeedDescriptors.find(item => item.sourceName === 'Fishbowl')!
      await expect(invoke(DESKTOP_IPC.feedOpen, publicSource.id, undefined, undefined, 'F4')).rejects.toThrow('anonymous')
      await expect(invoke(DESKTOP_IPC.feedOpen, source.id, undefined, undefined, 'F9')).rejects.toThrow('Unsupported')
      await expect(invoke(DESKTOP_IPC.feedOpen, source.id, undefined, 'public-verification', 'F1')).rejects.toThrow('does not accept')
    } finally { await feeds.dispose() }
  })

  it.each(['Indeed', 'Glassdoor'])('opens %s alert F2 through its Gmail actor and fences retained mail by account', async (name) => {
    const feeds = browser()
    const document = owner()
    const invoke = feedIpcFixture(feeds, document)
    const source = openCliFeedDescriptors.find(item => item.sourceName === name)!
    const gmail = source.commands.F2?.authPage?.url
    if (!gmail) throw new Error('Missing publisher Gmail actor')
    let gmailActor: string | undefined
    state.evaluate.mockImplementation(async (window, expression) => {
      const result: unknown = runInNewContext(expression, {
        location: new URL(window.webContents.getURL()),
        GLOBALS: gmailActor ? [...Array<undefined>(9), 'abcdef1234', gmailActor] : undefined,
      })
      return result
    })
    try {
      expect(source.loginUrl).not.toBe(gmail)
      if (name === 'Glassdoor') expect(source.loginUrl).toBe('https://www.glassdoor.com/recruiter/matches')
      await invoke(DESKTOP_IPC.feedOpen, source.id, undefined, undefined, 'F2')
      expect(state.load.mock.calls[0]?.[1]).toBe(gmail)
      expect(await invoke(DESKTOP_IPC.feedConnection, source.id, undefined, 'F2')).toBe('signing-in')
      gmailActor = 'jobs@example.com'
      expect(await invoke(DESKTOP_IPC.feedConnection, source.id, undefined, 'F2')).toBe('saved-session')
      const key = await feeds.accountKey(source.id, 'F2', new AbortController().signal)
      expect(key).toMatch(/^[a-f0-9]{64}$/)
      const collection = retainedCollection(feeds)
      const saved = collection.retain(source.id, 'F2', undefined, { status: 'ok', fetchedAt: '2026-11-07',
        items: [{ id: 'msg-f:1715004', title: 'Native delivered job alert', content: { format: 'text', text: 'Private job alert' } }] },
      key ?? undefined).items[0]!.ref
      expect(await feeds.readItem(document, saved)).toMatchObject({ status: 'ok', content: { text: 'Private job alert' } })
      gmailActor = 'different@example.com'
      expect(await feeds.readItem(document, saved)).toEqual({ status: 'unavailable' })
      expect(state.workers).toHaveLength(0)
    } finally { await feeds.dispose() }
  })

  it('opens and verifies the selected Scholar Gmail mailbox independently of My library', async () => {
    const feeds = browser()
    const document = owner()
    const source = openCliFeedDescriptors.find(item => item.sourceName === 'Google Scholar')!
    const gmail = source.commands.F2?.authPage?.url
    const library = source.commands.F6?.authPage?.url
    if (!gmail || !library) throw new Error('Missing Scholar mailbox and library pages')
    const signal = new AbortController().signal
    let gmailActor: string | undefined
    const scholar = new JSDOM(`<button id="gs_hdr_act_i">Account</button>
      <div id="gs_hdr_act_d"><div id="gs_hdr_act_ap">scholar@example.com</div></div>`)
    state.evaluate.mockImplementation(async (window, expression) => {
      const location = new URL(window.webContents.getURL())
      if (location.origin === new URL(gmail).origin) {
        return runInNewContext(expression, {
          location, GLOBALS: gmailActor ? [...Array<undefined>(9), 'abcdef1234', gmailActor] : undefined,
        })
      }
      return runInNewContext(expression, { location, document: scholar.window.document, NodeFilter: scholar.window.NodeFilter })
    })

    await feeds.open(document, source.id)
    expect(state.load.mock.calls[0]?.[1]).toBe(library)
    expect(await feeds.connection(document, source.id)).toBe('saved-session')
    const libraryKey = await feeds.accountKey(source.id, 'F6', signal)
    const collection = retainedCollection(feeds)
    const savedPaper = { id: 'saved-paper-1', title: 'A library paper' }
    const libraryRef = collection.retain(source.id, 'F6', undefined, {
      status: 'ok', fetchedAt: '2026-11-06T00:00:00Z', items: [savedPaper],
    }, libraryKey ?? undefined).items[0]?.ref
    expect(libraryRef).toBeDefined()
    expect(await feeds.connection(document, source.id, 'gmail')).toBe('unverified')
    expect(await feeds.accountKey(source.id, 'F2', signal)).toBeNull()
    expect(await feeds.read(document, source.id, 'F2', 'gmail')).toEqual({ status: 'auth-required' })
    await feeds.open(document, source.id, 'gmail')
    expect(state.windows[0]?.isDestroyed()).toBe(true)
    expect(state.load.mock.calls.some(([window, url]) => url === gmail && !window.isDestroyed())).toBe(true)
    expect(await feeds.connection(document, source.id, 'gmail')).toBe('signing-in')
    gmailActor = 'scholar@example.com'
    expect(await feeds.connection(document, source.id, 'gmail')).toBe('saved-session')
    const key = await feeds.accountKey(source.id, 'F2', signal, undefined, 'gmail')
    expect(key).toMatch(/^[a-f0-9]{64}$/)
    expect(await feeds.accountKey(source.id, 'F6', signal)).not.toBe(key)

    const reading = feeds.read(document, source.id, 'F2', 'gmail')
    await vi.waitFor(() => { expect(state.workers).toHaveLength(1) })
    const item = { id: 'msg-f:1715004', title: 'A Scholar alert', content: { format: 'text', text: 'Private alert body' } }
    state.workers[0]!.emit('message', [item])
    const result = await reading
    if (result.status !== 'ok') throw new Error('Expected a retained Scholar alert')
    const ref = result.items[0]?.ref
    expect(ref).toBeDefined()
    expect(await feeds.search(document, { mode: 'collected', query: 'Private alert body', source: source.id, flow: 'F2' }))
      .toMatchObject({ status: 'ok', items: [{ ref, item: { id: item.id } }] })
    expect(await feeds.readItem(document, ref)).toMatchObject({ status: 'ok', content: { kind: 'full', ...item.content } })

    await feeds.open(document, source.id)
    expect(await feeds.readItem(document, ref)).toMatchObject({ status: 'ok', hit: { item: { id: item.id } } })
    expect(await feeds.readItem(document, libraryRef)).toMatchObject({ status: 'ok', hit: { item: savedPaper } })
    await feeds.open(document, source.id, 'gmail')
    expect(await feeds.readItem(document, ref)).toMatchObject({ status: 'ok', hit: { item: { id: item.id } } })
    expect(await feeds.readItem(document, libraryRef)).toMatchObject({ status: 'ok', hit: { item: savedPaper } })

    gmailActor = 'different@example.com'
    expect(await feeds.readItem(document, ref)).toEqual({ status: 'unavailable' })
    expect(await feeds.readItem(document, libraryRef)).toMatchObject({ status: 'ok', hit: { item: savedPaper } })
    expect(await feeds.collectForHost(source.id, 'F2', 'gmail', signal, key ?? undefined)).toEqual({ status: 'auth-required' })
    await feeds.disconnect(document, source.id, 'gmail')
    expect(await feeds.readItem(document, libraryRef)).toEqual({ status: 'unavailable' })
    await feeds.dispose()
    scholar.window.close()
  })

  it('rejects superseded browser mailbox operations and hides old public and private mailbox refs', async () => {
    const feeds = browser()
    const document = owner()
    const fastmail = feedCatalog.find(item => item.name === 'Fastmail')!
    const outlook = feedCatalog.find(item => item.name === 'Outlook.com')!
    const proton = feedCatalog.find(item => item.name === 'Proton Mail')!
    const scholar = feedCatalog.find(item => item.name === 'Google Scholar')!
    const alerts = feedCatalog.find(item => item.name === 'Google Alerts邮件流')!
    const catalog = feeds.catalog()
    expect(catalog.find(item => item.id === fastmail.id)?.flows ?? []).not.toContain('F2')
    expect(catalog.find(item => item.id === fastmail.id)?.flows ?? []).not.toContain('F5')
    expect(catalog.find(item => item.id === fastmail.id)?.flows).toContain('F6')
    expect(catalog.find(item => item.id === outlook.id)).toBeUndefined()
    expect(catalog.find(item => item.id === proton.id)?.flows).toContain('F2')
    expect(catalog.find(item => item.id === scholar.id)).toMatchObject({ nativeSearchFlow: 'F5', inputFlows: { F2: 'account' } })
    expect(await feeds.read(document, scholar.id, 'F2')).toEqual({ status: 'unavailable' })
    expect(await feeds.read(document, scholar.id, 'F2', 'gmx')).toEqual({ status: 'unavailable' })
    expect(catalog.find(item => item.id === alerts.id)?.flows).toEqual(expect.arrayContaining(['F2', 'F5']))
    for (const source of openCliFeedDescriptors) {
      for (const [flow, command] of Object.entries(source.commands)) {
        const resource = command.input?.argument === 'mailbox' ? command.input.pattern : undefined
        expect(hostMailboxSupersedesLegacy(source.sourceName, flow as keyof typeof source.commands, resource)).toBe(false)
      }
      if (source.search) expect(hostMailboxSupersedesLegacy(source.sourceName, source.search.flow)).toBe(false)
    }

    const collection = retainedCollection(feeds)
    const source = fastmail.id as Parameters<FeedCollection['retain']>[0]
    const snapshot = { status: 'ok' as const, fetchedAt: '2026-11-05T12:00:00Z',
      items: [{ id: 'legacy-inbox', title: 'Old inbox row', content: { text: 'Message', format: 'text' as const } }] }
    const publicRef = collection.retain(source, 'F2', undefined, snapshot).items[0]?.ref
    const privateRef = collection.retain(source, 'F5', undefined, snapshot, 'a'.repeat(64), 'Old inbox').items[0]?.ref
    expect(publicRef).toBeDefined()
    expect(privateRef).toBeDefined()
    expect(await feeds.readItem(document, publicRef)).toEqual({ status: 'unavailable' })
    expect(await feeds.readItem(document, privateRef)).toEqual({ status: 'unavailable' })
    collection.retain(source, 'F2', undefined, snapshot)
    expect(await feeds.search(document, { mode: 'collected', query: 'Old inbox', source, flow: 'F2' }))
      .toMatchObject({ status: 'ok', items: [] })
    expect(await feeds.search(document, { mode: 'native', query: 'Old inbox', source })).toEqual({ status: 'unavailable' })
    expect(await feeds.read(document, source, 'F2')).toEqual({ status: 'unavailable' })
    expect(await feeds.collectForHost(source, 'F5', undefined, new AbortController().signal)).toEqual({ status: 'unavailable' })
    expect(state.workers).toHaveLength(0)
    expect(state.sessions.size).toBe(0)
    await feeds.dispose()
  })

  it('keeps Proton native search and item references behind the current browser account', async () => {
    const feeds = new DesktopFeedBrowser(() => undefined, { ...limits, maxBytes: 64 * 1024 })
    const document = owner()
    const source = openCliFeedDescriptors.find(item => item.sourceName === 'Proton Mail')!
    let actor: string | undefined
    state.evaluate.mockImplementation(async (_window, script) => script.includes('/api/core/v4/users')
      ? actor ? { actor } : { failure: 'auth' }
      : true)
    const available = feeds.catalog().find(item => item.id === source.id)
    expect(available).toMatchObject({ nativeSearch: true, nativeSearchPublic: false })
    expect(available?.autoFlows).toEqual(expect.arrayContaining(['F2', 'F5', 'F6']))
    const query = { mode: 'native', query: 'Private subject', source: source.id }
    expect(await feeds.search(document, query)).toEqual({ status: 'unavailable' })
    expect(state.workers).toHaveLength(0)
    actor = 'a'.repeat(64)
    const pending = feeds.search(document, query)
    await vi.waitFor(() => { expect(state.workers).toHaveLength(1) })
    expect(state.workers[0]?.request).toMatchObject({ operation: 'search' })
    expect(state.workers[0]?.request).toHaveProperty('accountKey', expect.stringMatching(/^[a-f0-9]{64}$/))
    state.workers[0]?.emit('message', [{ id: 'private-mail', title: 'Private subject', summary: 'Sender metadata' }])
    const found = await pending
    if (found.status !== 'ok') throw new Error('Expected Proton search results')
    const ref = found.items[0]?.ref
    expect(await feeds.readItem(document, ref)).toMatchObject({ status: 'ok', content: { kind: 'summary', text: 'Sender metadata' } })
    actor = undefined
    expect(await feeds.readItem(document, ref)).toEqual({ status: 'unavailable' })
    expect(await feeds.search(document, { ...query, mode: 'collected' })).toMatchObject({ status: 'ok', items: [] })
    await feeds.dispose()
  })

  it('cancels a shared WhatsApp identity page when its last caller stops', async () => {
    const feeds = browser()
    const source = openCliFeedDescriptors.find(item => item.sourceName === 'WhatsApp Channels')!
    const first = new AbortController()
    const second = new AbortController()
    state.evaluate.mockImplementation(async () => new Promise(() => {}))
    const probe = feeds.accountKey(source.id, 'F4', first.signal)
    const shared = feeds.accountKey(source.id, 'F5', second.signal)
    await vi.waitFor(() => { expect(state.evaluate).toHaveBeenCalledOnce() })
    expect(state.windows).toHaveLength(1)
    first.abort()
    await expect(probe).rejects.toMatchObject({ name: 'AbortError' })
    expect(state.windows[0]?.isDestroyed()).toBe(false)
    second.abort()
    await expect(shared).rejects.toMatchObject({ name: 'AbortError' })
    await vi.waitFor(() => { expect(state.windows[0]?.isDestroyed()).toBe(true) })
    await feeds.dispose()
  })

  it('preserves non-Error caller abort reasons while a shared identity page remains owned', async () => {
    const feeds = browser()
    const source = openCliFeedDescriptors.find(item => item.sourceName === 'WhatsApp Channels')!
    const first = new AbortController()
    const second = new AbortController()
    const firstReason = Object.freeze({ kind: 'caller-stop' })
    const secondReason = Symbol('last-caller-stop')
    state.evaluate.mockImplementation(async () => new Promise(() => {}))
    const probe = feeds.accountKey(source.id, 'F4', first.signal)
    const shared = feeds.accountKey(source.id, 'F5', second.signal)
    await vi.waitFor(() => { expect(state.evaluate).toHaveBeenCalledOnce() })
    expect(state.windows).toHaveLength(1)
    first.abort(firstReason)
    await expect(probe).rejects.toBe(firstReason)
    expect(state.windows[0]?.isDestroyed()).toBe(false)
    second.abort(secondReason)
    await expect(shared).rejects.toBe(secondReason)
    await vi.waitFor(() => { expect(state.windows[0]?.isDestroyed()).toBe(true) })
    await feeds.dispose()
  })

  it.each([
    { name: 'NodeBB论坛通用', flow: 'F2', origin: 'https://nodebb.example.org', instance: 'https://nodebb.example.org',
      cookieName: 'express.sid', actorPath: '/api/self', profile: (id: number) => ({ uid: id, userslug: `actor-${id}` }) },
    { name: 'GitLab', flow: 'F2', origin: 'https://gitlab.com', instance: undefined,
      cookieName: '_gitlab_session', actorPath: '/api/v4/user', profile: (id: number) => ({ id, username: `actor-${id}` }) },
    { name: 'Ghost出版平台', flow: 'F4', origin: 'https://ghost.example.org', instance: 'https://ghost.example.org',
      cookieName: 'ghost-admin-api-session', cookiePath: '/ghost/', actorPath: '/ghost/api/admin/users/me/',
      profile: (id: number) => ({ users: [{ id: String(id).padStart(24, '0') }] }) },
    { name: 'Notion数据库更新', flow: 'F6', origin: 'https://app.notion.com', instance: undefined,
      cookieName: 'token_v2', additionalCookie: 'notion_user_id', actorPath: '/api/v3/getSpaces', actorPost: true,
      profile: (id: number) => {
        const actorId = `11111111-1111-4111-8111-${String(id).padStart(12, '0')}`
        return { [actorId]: { notion_user: { [actorId]: { role: 'editor', value: { id: actorId } } } } }
      } },
    { name: 'Medium', flow: 'F2', origin: 'https://medium.com', instance: undefined, cookieName: 'sid', additionalCookie: 'uid',
      actorPath: '/_/graphql', actorPost: true, actorPostBody: mediumActorBody, guest: () => Response.json([{ data: { viewer: null } }]),
      profile: (id: number) => [{ data: { viewer: { id: id.toString(16).padStart(12, '0') } } }] },
  ])('hides $name snapshots after provider logout or actor rebinding with the same cookie', async ({
    name, flow, origin, instance, cookieName, additionalCookie, cookiePath, actorPath, actorPost, actorPostBody, guest, profile,
  }) => {
    const feeds = browser()
    const document = owner()
    const source = feedCatalog.find(item => item.name === name)!
    const signal = new AbortController().signal
    await feeds.open(document, source.id, instance)
    const stored = [...state.sessions.values()][0]!
    stored.cookies.get.mockResolvedValue([
      { name: cookieName, value: 'same-session-cookie' },
      ...(additionalCookie ? [{ name: additionalCookie, value: 'same-actor-selector' }] : []),
    ])
    let actor: number | undefined
    stored.fetch.mockImplementation(async () => actor === undefined ? guest?.() ?? new Response(null, { status: 401 })
      : Response.json(profile(actor)))
    expect(await feeds.accountKey(source.id, flow, signal, undefined, instance)).toBeNull()
    expect(await feeds.read(document, source.id, flow, instance)).toEqual({ status: 'auth-required' })
    expect(state.workers).toHaveLength(0)

    actor = 1
    const first = await feeds.accountKey(source.id, flow, signal, undefined, instance)
    expect(first).toMatch(/^[a-f0-9]{64}$/)
    expect(stored.cookies.get).toHaveBeenLastCalledWith({ url: cookiePath ? origin + cookiePath : origin })
    expect(stored.fetch).toHaveBeenLastCalledWith(`${origin}${actorPath}`, expect.objectContaining({
      credentials: 'include', redirect: 'error', cache: 'no-store',
      ...(actorPost && { method: 'POST', body: actorPostBody ?? '{}',
        headers: { accept: 'application/json', 'content-type': 'application/json' } }),
    }))
    expect(await feeds.connection(document, source.id, instance)).toBe('saved-session')
    const pending = feeds.read(document, source.id, flow, instance)
    await vi.waitFor(() => { expect(state.workers).toHaveLength(1) })
    state.workers[0]!.emit('message', [{ id: 'only-a', title: 'Private marker' }])
    const result = await pending
    if (result.status !== 'ok') throw new Error('Expected an authorized snapshot')
    const ref = result.items[0]?.ref
    expect((await feeds.readItem(document, ref)).status).toBe('ok')

    actor = undefined
    expect(await feeds.accountKey(source.id, flow, signal, undefined, instance)).toBeNull()
    expect(await feeds.readItem(document, ref)).toEqual({ status: 'unavailable' })
    expect(await feeds.search(document, { mode: 'collected', query: 'Private marker', source: source.id }))
      .toMatchObject({ status: 'ok', items: [] })

    actor = 2
    const second = await feeds.accountKey(source.id, flow, signal, undefined, instance)
    expect(second).toMatch(/^[a-f0-9]{64}$/)
    expect(second).not.toBe(first)
    expect(await feeds.readItem(document, ref)).toEqual({ status: 'unavailable' })
    await feeds.dispose()
  })
  it.each([
    { source: notionLibraryFeeds[0]!, flow: 'F6' as const, path: '/api/v3/getSpaces', names: ['token_v2', 'notion_user_id'] },
    { source: openCliFeedDescriptors.find(item => item.sourceName === 'Medium')!, flow: 'F2' as const, path: '/_/graphql', names: ['sid', 'uid'] },
  ])('blocks altered $source.sourceName actor POST requests before using the saved session', async ({ source, flow, path, names }) => {
    const feeds = browser()
    const document = owner()
    const probe = source.commands[flow]?.authCookies
    if (!probe?.verifyActor) throw new Error('Missing actor probe')
    const restore = probe.verifyActor
    await feeds.open(document, source.id)
    const stored = [...state.sessions.values()][0]!
    stored.cookies.get.mockResolvedValue(names.map(name => ({ name, value: 'saved-cookie' })))
    const target = source.origin + path
    const cases = [
      [target, { method: 'GET' }],
      [target + '?unexpected=1', { method: 'POST' }],
      [target + '/other', { method: 'POST' }],
      ['https://other.example' + path, { method: 'POST' }],
      [target, { method: 'POST', body: '{"dangerous":true}' }],
      [target, { method: 'POST', headers: { authorization: 'Bearer fixture' } }],
    ] satisfies [string, RequestInit][]
    try {
      for (const [url, init] of cases) {
        Reflect.set(probe, 'verifyActor', async (fetch: typeof globalThis.fetch) => {
          await fetch(url, init)
          return 'unexpected'
        })
        expect(await feeds.accountKey(source.id, flow, new AbortController().signal)).toBeNull()
      }
      expect(stored.fetch).not.toHaveBeenCalled()
    } finally {
      Reflect.set(probe, 'verifyActor', restore)
      await feeds.dispose()
    }
  })

  it('validates the actor POST metadata before loading the provider', () => {
    const source = openCliFeedDescriptors.find(item => item.sourceName === 'Medium')!
    const command = source.commands.F2!
    const probe = command.authCookies
    if (!probe?.verifyActor || !probe.actorPostPath || !probe.actorPostBody) throw new Error('Missing Medium actor probe')
    const { actorPostPath, verifyActor, ...cookies } = probe
    for (const authCookies of [
      { ...cookies, verifyActor },
      { ...cookies, actorPostPath },
      { ...probe, actorPostBody: '{malformed' },
      { ...probe, actorPostBody: 'null' },
      { ...probe, actorPostBody: JSON.stringify({ query: '界'.repeat(400) }) },
    ]) {
      expect(() => defineFeedSource(source.sourceName, source.origin, { F2: { ...command, authCookies } }))
        .toThrow(/Invalid feed actor POST/)
    }
  })
  it('isolates two Discourse instances, their cookie fences, requests and disconnects', async () => {
    const feeds = browser()
    const document = owner()
    const source = feedCatalog.find(item => item.name === 'Discourse论坛通用')!
    const first = 'https://one.example.org'
    const second = 'https://two.example.org'
    const signal = new AbortController().signal
    expect(feeds.catalog().find(item => item.id === source.id)).toMatchObject({ instanceFlows: ['F2'], inputFlows: { F2: 'site' } })
    await expect(feeds.open(document, source.id, 'https://127.0.0.1')).rejects.toThrow()
    expect(await feeds.read(document, source.id, 'F2')).toEqual({ status: 'failed' })
    await feeds.open(document, source.id, `${first}/`)
    await feeds.open(document, source.id, second)
    expect(state.load.mock.calls.map(([, url]) => url)).toEqual([`${first}/login`, `${second}/login`])
    const [one, two] = [...state.sessions.values()]
    expect(one).not.toBe(two)
    expect(one!.setProxy).toHaveBeenCalledWith({ mode: 'fixed_servers', proxyRules: 'http://127.0.0.1:4444', proxyBypassRules: '<-loopback>' })
    const onRequest = one!.webRequest.onBeforeRequest.mock.calls[0]![0]
    const decision = vi.fn()
    onRequest({ url: `${first}/session/current.json` }, decision)
    onRequest({ url: `${second}/session/current.json` }, decision)
    expect(decision.mock.calls).toEqual([[{ cancel: false }], [{ cancel: true }]])
    one!.cookies.get.mockResolvedValue([{ name: '_t', value: 'shared-fixture' }])
    two!.cookies.get.mockResolvedValue([{ name: '_t', value: 'shared-fixture' }])
    const firstKey = await feeds.accountKey(source.id, 'F2', signal, undefined, first)
    const secondKey = await feeds.accountKey(source.id, 'F2', signal, undefined, second)
    expect(firstKey).toMatch(/^[a-f0-9]{64}$/)
    expect(secondKey).toMatch(/^[a-f0-9]{64}$/)
    expect(firstKey).not.toBe(secondKey)

    const reading = feeds.collectForHost(source.id, 'F2', first, signal)
    await vi.waitFor(() => { expect(state.workers).toHaveLength(1) })
    expect(state.workers[0]!.request).toMatchObject({ instance: first, input: undefined })
    one!.cookies.get.mockResolvedValue([{ name: '_t', value: 'replaced-fixture' }])
    state.workers[0]!.emit('message', [{ id: 'entry', title: 'Private' }])
    expect(await reading).toEqual({ status: 'failed' })
    await feeds.disconnect(document, source.id, first)
    expect(one!.clearData).toHaveBeenCalledOnce()
    expect(two!.clearData).not.toHaveBeenCalled()
    expect(await feeds.accountKey(source.id, 'F2', signal, undefined, second)).toBe(secondKey)
    await feeds.dispose()
    expect(state.stopInstance).toHaveBeenCalledTimes(2)
  })
  it('isolates persistent platform sessions without Node or a preload', async () => {
    const feeds = browser()
    const sources = feeds.catalog()
    const document = owner()
    await feeds.open(document, sources[0]!.id)
    await feeds.open(document, sources[1]!.id)
    expect([...state.sessions.keys()]).toEqual([`persist:dsh-feed-${sources[0]!.id}`, `persist:dsh-feed-${sources[1]!.id}`])
    expect(state.windows[0]!.options.webPreferences).toMatchObject({ nodeIntegration: false, contextIsolation: true, sandbox: true })
    expect(state.windows[0]!.options.webPreferences).not.toHaveProperty('preload')
    await feeds.dispose()
  })
  it('rejects unknown sources, unsupported flows, other owners and concurrent reads', async () => {
    const feeds = browser()
    const source = feeds.catalog().find(item => item.flows.includes('F1') && !item.loginFlows?.includes('F1'))!
    const document = owner()
    await expect(feeds.read(document, 'arbitrary', 'F1')).rejects.toThrow()
    expect(await feeds.read(document, source.id, 'arbitrary')).toEqual({ status: 'unavailable' })
    expect(await feeds.read(document, source.id, source.flows[0]!, 'x'.repeat(2049))).toEqual({ status: 'failed' })
    expect(await feeds.read(document, source.id, source.flows[0]!, {})).toEqual({ status: 'failed' })
    const reading = feeds.read(document, source.id, source.flows[0]!)
    await vi.waitFor(() => { expect(state.workers).toHaveLength(1) })
    await expect(feeds.read(owner(), source.id, source.flows[0]!)).rejects.toThrow()
    expect(await feeds.read(document, source.id, source.flows[0]!)).toEqual({ status: 'failed' })
    state.workers[0]!.emit('message', [])
    expect((await reading).status).toBe('ok')
    await feeds.dispose()
    await expect(feeds.read(document, source.id, source.flows[0]!)).rejects.toThrow()
  })
  it('terminates a read and closes transport when its guest is destroyed', async () => {
    const feeds = browser()
    const source = feeds.catalog().find(item => item.flows.includes('F1') && !item.loginFlows?.includes('F1'))!
    const reading = feeds.read(owner(), source.id, source.flows[0]!)
    await vi.waitFor(() => { expect(state.workers).toHaveLength(1) })
    state.windows[0]!.destroy()
    expect(await reading).toEqual({ status: 'failed' })
    expect(state.workers[0]!.terminate).toHaveBeenCalledOnce()
    expect(state.close).toHaveBeenCalledOnce()
    await feeds.dispose()
  })
  it('keeps a destroyed source reserved until its worker stops', async () => {
    const feeds = browser()
    const source = feeds.catalog().find(item => item.flows.includes('F1') && !item.loginFlows?.includes('F1'))!
    const document = owner()
    const reading = feeds.read(document, source.id, source.flows[0]!)
    await vi.waitFor(() => { expect(state.workers).toHaveLength(1) })
    let release!: () => void
    state.workers[0]!.terminate.mockImplementation(() => new Promise<number>((resolve) => { release = () => { resolve(0) } }))
    state.windows[0]!.destroy()
    await vi.waitFor(() => { expect(state.workers[0]!.terminate).toHaveBeenCalledOnce() })
    expect(await feeds.read(document, source.id, source.flows[0]!)).toEqual({ status: 'failed' })
    expect(state.windows).toHaveLength(1)
    release()
    expect(await reading).toEqual({ status: 'failed' })
    await feeds.open(document, source.id)
    expect(state.windows).toHaveLength(2)
    await feeds.dispose()
  })
  it('stops the worker and transport at the deadline', async () => {
    const feeds = new DesktopFeedBrowser(() => undefined, { ...limits, timeoutMs: 30 })
    const source = feeds.catalog().find(item => item.flows.includes('F1') && !item.loginFlows?.includes('F1'))!
    expect(await feeds.read(owner(), source.id, source.flows[0]!)).toEqual({ status: 'failed' })
    expect(state.workers[0]!.terminate).toHaveBeenCalledOnce()
    expect(state.close).toHaveBeenCalledOnce()
    await feeds.dispose()
  })
  it('attaches CDP only after the hidden guest has initialized its first document', async () => {
    const feeds = browser()
    const source = feeds.catalog().find(item => item.flows.includes('F1') && !item.loginFlows?.includes('F1'))!
    let initialized!: () => void
    state.load.mockImplementationOnce(() => new Promise<void>((resolve) => { initialized = resolve }))
    const reading = feeds.read(owner(), source.id, 'F1')
    await vi.waitFor(() => { expect(state.load).toHaveBeenCalledWith(state.windows[0], 'about:blank') })
    expect(attachFeedCdp).not.toHaveBeenCalled()
    initialized()
    await vi.waitFor(() => { expect(state.workers).toHaveLength(1) })
    expect(attachFeedCdp).toHaveBeenCalledOnce()
    state.workers[0]!.emit('message', [])
    expect(await reading).toMatchObject({ status: 'ok' })
    await feeds.dispose()
  })
  it('destroys a guest that is still initializing when the desktop stops', async () => {
    const feeds = browser()
    const source = feeds.catalog().find(item => item.flows.includes('F1') && !item.loginFlows?.includes('F1'))!
    state.load.mockImplementationOnce(window => new Promise<void>((_resolve, reject) => {
      window.once('closed', () => { reject(new Error('Guest closed during navigation')) })
    }))
    const reading = feeds.read(owner(), source.id, 'F1')
    await vi.waitFor(() => { expect(state.load).toHaveBeenCalled() })
    await feeds.dispose()
    expect(await reading).toEqual({ status: 'failed' })
    expect(attachFeedCdp).not.toHaveBeenCalled()
    expect(state.workers).toHaveLength(0)
  })
  it('waits for a read to stop before clearing and flushing login data', async () => {
    const feeds = browser()
    const source = feeds.catalog().find(item => item.flows.includes('F1') && !item.loginFlows?.includes('F1'))!
    const document = owner()
    const reading = feeds.read(document, source.id, source.flows[0]!)
    await vi.waitFor(() => { expect(state.workers).toHaveLength(1) })
    let release!: () => void
    state.workers[0]!.terminate.mockImplementation(() => new Promise<number>((resolve) => { release = () => { resolve(0) } }))
    const disconnecting = feeds.disconnect(document, source.id)
    await vi.waitFor(() => { expect(state.workers[0]!.terminate).toHaveBeenCalledOnce() })
    const session = state.sessions.get(`persist:dsh-feed-${source.id}`)!
    expect(session.clearData).not.toHaveBeenCalled()
    release()
    await disconnecting
    expect(await reading).toEqual({ status: 'failed' })
    const saved = state.sessions.get(`persist:dsh-feed-${source.id}`)!
    expect(saved.clearData).toHaveBeenCalledOnce()
    expect(saved.clearAuthCache).toHaveBeenCalledOnce()
    expect(saved.cookies.flushStore).toHaveBeenCalledOnce()
    expect(state.workers[0]!.terminate.mock.invocationCallOrder[0]).toBeLessThan(saved.clearData.mock.invocationCallOrder[0]!)
    await feeds.dispose()
  })
  it('keeps the sign-in window separate and retains the item body only behind its desktop reference', async () => {
    const feeds = browser()
    const document = owner()
    const source = feedCatalog.find(item => item.name === 'Bilibili')!
    await feeds.open(document, source.id)
    const stored = state.sessions.get(`persist:dsh-feed-${source.id}`)!
    stored.cookies.get.mockResolvedValue([{ name: 'SESSDATA', value: 'session-cookie' }, { name: 'DedeUserID', value: 'account' }])
    const read = feeds.read(document, source.id, 'F2')
    await vi.waitFor(() => { expect(state.workers).toHaveLength(1) })
    expect(state.windows).toHaveLength(2)
    expect(state.windows[0]!.options.webPreferences.session).toBe(state.windows[1]!.options.webPreferences.session)
    state.workers[0]!.emit('message', [{ id: '1', title: 'Entry', summary: 'Excerpt', content: { text: 'Full body', format: 'text' } }])
    const snapshot = await read
    if (snapshot.status !== 'ok') throw new Error('Expected a collected item')
    const item = snapshot.items[0]!
    expect(item).toMatchObject({ summary: 'Excerpt' })
    expect(item.ref).toEqual(expect.any(String))
    expect(item).not.toHaveProperty('content')
    expect(await feeds.search(document, { mode: 'collected', query: 'full body', source: source.id }))
      .toMatchObject({ status: 'ok', items: [{ ref: item.ref }] })
    expect(await feeds.readItem(document, item.ref)).toMatchObject({ content: { kind: 'full', text: 'Full body' } })
    stored.cookies.get.mockResolvedValue([])
    await feeds.disconnect(document, source.id)
    expect(await feeds.readItem(document, item.ref)).toEqual({ status: 'unavailable' })
    expect(await feeds.connection(document, source.id)).toBe('signed-out')
    await feeds.dispose()
  })

  it('restores a cookie-backed account for Host collection and classifies provider rejection', async () => {
    const first = browser()
    const id = feedCatalog.find(item => item.name === '微博')!.id
    const source = first.catalog().find(item => item.id === id)!
    const document = owner()
    const signal = new AbortController().signal
    expect(source.autoFlows).toContain('F2')
    expect(await first.collectForHost(source.id, 'F2', undefined, signal)).toEqual({ status: 'auth-required' })
    expect(state.windows).toHaveLength(0)
    expect(await first.connection(document, source.id)).toBe('signed-out')
    await first.open(document, source.id)
    expect(await first.connection(document, source.id)).toBe('signing-in')
    const stored = state.sessions.get(`persist:dsh-feed-${source.id}`)!
    stored.cookies.get.mockResolvedValue([{ name: 'SUB', value: 'private-token' }, { name: 'SUBP', value: 'private-signature' }])
    stored.fetch.mockImplementation(async () => Response.json({ ok: 1, data: { login: true, uid: '1234567890' } }))
    const identity = await first.accountKey(source.id, 'F2', signal)
    expect(identity).toMatch(/^[a-f0-9]{64}$/)
    expect(await first.accountKey(source.id, 'F6', signal)).toMatch(/^[a-f0-9]{64}$/)
    expect(stored.fetch).toHaveBeenLastCalledWith('https://weibo.com/ajax/config/get_config', expect.objectContaining({ credentials: 'include' }))
    expect(await first.connection(document, source.id)).toBe('saved-session')
    await first.dispose()

    const second = browser()
    expect(await second.accountKey(source.id, 'F2', signal)).toBe(identity)
    const unavailable = second.collectForHost(source.id, 'F2', undefined, signal)
    await vi.waitFor(() => { expect(state.workers).toHaveLength(1) })
    state.workers[0]!.emit('message', { status: 'unavailable' })
    expect(await unavailable).toEqual({ status: 'unavailable' })
    expect(await second.accountKey(source.id, 'F2', signal)).toBe(identity)

    const collect = second.collectForHost(source.id, 'F2', undefined, signal)
    await vi.waitFor(() => { expect(state.workers).toHaveLength(2) })
    state.workers[1]!.emit('message', { status: 'auth-required' })
    expect(await collect).toEqual({ status: 'auth-required' })
    stored.fetch.mockImplementation(async () => Response.json({ ok: 1, data: { login: false, uid: '0' } }))
    expect(await second.connection(document, source.id)).toBe('signed-out')
    expect(await second.accountKey(source.id, 'F2', signal)).toBeNull()
    expect(await second.accountKey(source.id, 'F6', signal)).toBeNull()
    await second.dispose()
  })

  it('keeps Jisilu snapshots scoped to the current login cookie through refresh and account changes', async () => {
    const feeds = browser()
    const source = feedCatalog.find(item => item.name === '集思录')!
    const document = owner()
    const signal = new AbortController().signal
    expect(feeds.catalog().find(item => item.id === source.id)?.autoFlows).toContain('F2')
    expect(await feeds.collectForHost(source.id, 'F2', undefined, signal)).toEqual({ status: 'auth-required' })
    const session = state.sessions.get(`persist:dsh-feed-${source.id}`)!
    session.cookies.get.mockResolvedValue([{ name: 'kbzw__Session', value: 'anonymous' }])
    expect(await feeds.collectForHost(source.id, 'F2', undefined, signal)).toEqual({ status: 'auth-required' })
    expect(state.workers).toHaveLength(0)

    const signIn = (value: string) => session.cookies.get.mockResolvedValue([{ name: 'kbzw__user_login', value }])
    signIn('account-a-initial')
    const initialKey = await feeds.accountKey(source.id, 'F2', signal)
    expect(initialKey).toMatch(/^[a-f0-9]{64}$/)
    const reading = feeds.read(document, source.id, 'F2')
    await vi.waitFor(() => { expect(state.workers).toHaveLength(1) })
    state.workers[0]!.emit('message', [{ id: 'question:42', title: 'Private question' }])
    const snapshot = await reading
    if (snapshot.status !== 'ok' || !snapshot.items[0]?.ref) throw new Error('Expected an authenticated snapshot reference')
    const ref = snapshot.items[0].ref
    expect(await feeds.readItem(document, ref)).toMatchObject({ status: 'ok' })

    signIn('account-a-refreshed')
    expect(await feeds.accountKey(source.id, 'F2', signal)).not.toBe(initialKey)
    expect(await feeds.readItem(document, ref)).toEqual({ status: 'unavailable' })
    const collecting = feeds.collectForHost(source.id, 'F2', undefined, signal)
    await vi.waitFor(() => { expect(state.workers).toHaveLength(2) })
    signIn('account-b')
    state.workers[1]!.emit('message', [{ id: 'question:43', title: 'Obsolete result' }])
    expect(await collecting).toEqual({ status: 'failed' })
    expect(await feeds.readItem(document, ref)).toEqual({ status: 'unavailable' })
    await feeds.dispose()
  })

  it('returns native Host search and detail without admitting either into the renderer index', async () => {
    const feeds = browser()
    const source = feedCatalog.find(item => item.name === 'Bangumi番组计划')!
    const signal = new AbortController().signal
    const info = feeds.catalog().find(item => item.id === source.id)
    expect(info).toMatchObject({ nativeSearchFlow: 'F4', nativeSearchPublic: true, nativeDetailPublic: true })
    expect(await feeds.searchForHost(source.id, ' ', signal)).toEqual({ status: 'failed' })
    const item = { id: '123', title: 'Example title', url: 'https://bgm.tv/subject/123' }
    const pending = feeds.searchForHost(source.id, 'native query', signal)
    await vi.waitFor(() => { expect(state.workers).toHaveLength(1) })
    state.workers[0]!.emit('message', [item])
    expect(await pending).toMatchObject({ status: 'ok', items: [item] })
    expect(state.windows).toHaveLength(0)
    expect(await feeds.search(owner(), { mode: 'collected', query: item.title })).toMatchObject({ status: 'ok', items: [] })

    const detail = feeds.readDetailForHost(source.id, 'F4', item, signal)
    await vi.waitFor(() => { expect(state.workers).toHaveLength(2) })
    state.workers[1]!.emit('message', [{ ...item, content: { text: 'Body', format: 'text' } }])
    expect(await detail).toMatchObject({ status: 'ok', items: [{ content: { text: 'Body', format: 'text' } }] })
    await feeds.dispose()
  })

  it('requires the Host-selected account for native search and detail and rejects a credential round trip during execution', async () => {
    const feeds = browser()
    const source = feedCatalog.find(item => item.name === '小红书')!
    const signal = new AbortController().signal
    await feeds.accountKey(source.id, 'F1', signal, 'search')
    const session = state.sessions.get(`persist:dsh-feed-${source.id}`)!
    const cookie = (value: string) => ({ name: 'web_session', value })
    const signIn = (value: string) => session.cookies.get.mockResolvedValue([cookie(value)])
    const item = { id: '123456789012345678901234', url: 'https://www.xiaohongshu.com/explore/123456789012345678901234' }
    for (const scope of ['search', 'detail'] as const) {
      const run = (expected?: string) => scope === 'search' ? feeds.searchForHost(source.id, 'native query', signal, expected)
        : feeds.readDetailForHost(source.id, 'F1', item, signal, expected)
      const previous = state.workers.length
      signIn('account-a')
      const key = await feeds.accountKey(source.id, 'F1', signal, scope)
      if (!key) throw new Error('Missing fixture account')
      await expect(run()).resolves.toEqual({ status: 'auth-required' })
      signIn('account-b')
      await expect(run(key)).resolves.toEqual({ status: 'auth-required' })
      expect(state.workers).toHaveLength(previous)

      signIn('account-a')
      const pending = run(key)
      await vi.waitFor(() => { expect(state.workers).toHaveLength(previous + 1) })
      for (const account of ['account-b', 'account-a']) {
        signIn(account)
        session.cookies.emit('changed', {}, cookie(account), 'explicit', false)
      }
      state.workers[previous]?.emit('message', [{ ...item, title: 'Other account row' }])
      await expect(pending).resolves.toEqual({ status: 'failed' })
    }
    await feeds.dispose()
  })

  it('runs an anonymous browser detail apart from a source sign-in partition', async () => {
    const feeds = browser()
    const source = feedCatalog.find(item => item.name === 'CSDN博客')!
    const document = owner()
    await feeds.open(document, source.id)
    const item = { id: '123', url: 'https://blog.csdn.net/example/article/details/123' }
    const reading = feeds.readDetailForHost(source.id, 'F2', item, new AbortController().signal)
    await vi.waitFor(() => { expect(state.workers).toHaveLength(1) })
    expect([...state.sessions.keys()]).toEqual([`persist:dsh-feed-${source.id}`, `dsh-feed-anonymous-${source.id}`])
    expect(state.windows[0]!.options.webPreferences.session).not.toBe(state.windows[1]!.options.webPreferences.session)
    state.workers[0]!.emit('message', [{ ...item, title: 'Article', content: { text: 'Body', format: 'text' } }])
    expect(await reading).toMatchObject({ status: 'ok', items: [{ id: '123' }] })
    await feeds.dispose()
  })

  it('rechecks localStorage identity before publishing or reading a private snapshot', async () => {
    const feeds = browser()
    const source = feedCatalog.find(item => item.name === '格隆汇')!
    const document = owner()
    const signal = new AbortController().signal
    const origin = 'https://www.gelonghui.com'
    const first = 'a'.repeat(64)
    const second = 'b'.repeat(64)
    state.storage.set(origin, first)
    expect(await feeds.connection(document, source.id)).toBe('unverified')
    expect(await feeds.accountKey(source.id, 'F2', signal)).toBe(first)

    const pending = feeds.read(document, source.id, 'F2')
    await vi.waitFor(() => { expect(state.workers).toHaveLength(1) })
    state.workers[0]!.emit('message', [{ id: 'private', title: 'Private result' }])
    const read = await pending
    if (read.status !== 'ok') throw new Error('Expected signed-in result')
    const ref = read.items[0]?.ref
    expect(await feeds.connection(document, source.id)).toBe('saved-session')
    expect(await feeds.readItem(document, ref)).toMatchObject({ status: 'ok' })

    state.storage.set(origin, second)
    expect(await feeds.connection(document, source.id)).toBe('unverified')
    expect(await feeds.readItem(document, ref)).toEqual({ status: 'unavailable' })
    expect(await feeds.search(document, { mode: 'collected', query: 'private' })).toMatchObject({ status: 'ok', items: [] })
    const stale = feeds.collectForHost(source.id, 'F2', undefined, signal)
    await vi.waitFor(() => { expect(state.workers).toHaveLength(2) })
    state.storage.set(origin, first)
    state.workers[1]!.emit('message', [{ id: 'stale', title: 'Stale result' }])
    expect(await stale).toEqual({ status: 'failed' })
    await feeds.dispose()
  })
})

function feedIpcFixture(feeds: DesktopFeedBrowser, document: WebContents) {
  const event: IpcMainInvokeEvent = {
    sender: document, senderFrame: null, processId: 1, frameId: 1, type: 'frame', defaultPrevented: false, preventDefault() {},
  }
  const handlers = new Map<string, Parameters<IpcMain['handle']>[1]>()
  registerDesktopFeedIpc({ handle: (channel, handle) => { handlers.set(channel, handle) } }, feeds, (sender) => {
    if (sender !== event) throw new Error('Unowned feed sender')
  })
  return async (channel: string, ...args: unknown[]): Promise<unknown> => {
    const handler = handlers.get(channel)
    if (!handler) throw new Error(`Missing ${channel} handler`)
    const result: unknown = handler(event, ...args)
    return result
  }
}

const fishbowlProfile = 'https://www.fishbowlapp.com/fb/me/posts'
const fishbowlApi = 'https://api.fishbowlapp.com'
const fishbowlStartup = fishbowlApi + '/v4/user/newSession'

function fishbowlFixture(viewer: () => string, read?: (url: URL) => unknown, workerStartupStatus = () => 200) {
  const captured = (pattern: string, responseStatus = 200) => {
    expect(pattern).toBe(fishbowlStartup)
    return [{
      url: fishbowlStartup, method: 'POST', captureComplete: true, responseStatus,
      responseContentType: 'application/json', responseBodyTruncated: false,
      responsePreview: JSON.stringify({ user: { _id: viewer() } }),
    }]
  }
  const evaluate = (location: URL, expression: string) => runInNewContext(expression, {
    location, AbortController, AbortSignal, Uint8Array, URL,
    fetch: async (input: string, init: RequestInit) => {
      const url = new URL(input)
      expect(url.origin).toBe(fishbowlApi)
      expect(init).toMatchObject({ credentials: 'include', redirect: 'error', method: 'GET' })
      const headers = new Headers(init.headers)
      expect(headers.get('x-fishbowl-cookie-auth')).toBe('true')
      expect(headers.has('session-key')).toBe(false)
      const profile = /^\/v4\/users\/([a-f0-9]{24})\/profile$/u.exec(url.pathname)?.[1]
      if (profile) return Response.json({ _id: profile, username: 'signed.in.member' })
      if (url.pathname === '/v4/user/search') {
        expect([...url.searchParams]).toEqual([['includeSelf', 'true'], ['q', 'signed.in.member']])
        return Response.json([{ _id: viewer(), isCurrentUser: true }])
      }
      if (!read) throw new Error('Unexpected Fishbowl API read')
      return Response.json(read(url))
    },
  })
  state.actorCapture.mockImplementation(captured)
  state.evaluate.mockImplementation(async (window, expression) => evaluate(new URL(window.webContents.getURL()), expression))
  return () => {
    let location: URL
    let pattern = ''
    return feedPageFixture({
      goto: async (target: string) => { expect(target).toBe(fishbowlProfile); location = new URL(target) },
      startNetworkCapture: async (target: string) => { expect(location).toBeUndefined(); pattern = target; return true },
      readNetworkCapture: async () => [...captured(pattern, workerStartupStatus())],
      evaluate: (operation: string | ((...args: never[]) => unknown), ...args: unknown[]) =>
        evaluate(location, buildEvaluateExpression(operation, args)),
    })
  }
}

it.each(['Page.enable', 'Network.enable'])('closes the real Fishbowl CDP bridge while %s is pending', async (blockedMethod) => {
  const server = new WebSocketServer({ port: 0, host: '127.0.0.1' })
  const feeds = new DesktopFeedBrowser(() => 'http://localhost:3000', { ...limits, timeoutMs: 15_000 })
  const source = openCliFeedDescriptors.find(item => item.sourceName === 'Fishbowl')!
  const reached = Promise.withResolvers<undefined>()
  let stopped: Promise<void> | undefined
  const stop = () => stopped ??= closeCdpServer(server)
  server.on('connection', (socket) => {
    socket.on('message', (raw) => {
      const command = parseCdpCommand(raw)
      if (command.method === blockedMethod) reached.resolve(undefined)
      else socket.send(JSON.stringify({ id: command.id, result: { identifier: 'fixture-script' } }))
    })
  })
  try {
    await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Missing CDP fixture address')
    state.realActorBridge = true
    vi.mocked(attachFeedCdp).mockResolvedValueOnce({ endpoint: `ws://127.0.0.1:${address.port}`, close: stop })
    const pending = feeds.accountKey(source.id, 'F1', new AbortController().signal)
    await reached.promise
    await feeds.releaseAll()
    await expect(pending).resolves.toBeNull()
    expect(state.windows[0]?.isDestroyed()).toBe(true)
    expect(server.clients.size).toBe(0)
    expect(stopped).toBeDefined()
  } finally {
    await Promise.allSettled([feeds.dispose(), stop()])
  }
})

it('closes the real Fishbowl CDP bridge when release precedes the client handshake callback', async () => {
  const server = new WebSocketServer({ port: 0, host: '127.0.0.1' })
  const feeds = browser()
  const source = openCliFeedDescriptors.find(item => item.sourceName === 'Fishbowl')!
  const reached = Promise.withResolvers<undefined>()
  let released: Promise<void> | undefined
  let stopped: Promise<void> | undefined
  const commands: string[] = []
  const stop = () => stopped ??= closeCdpServer(server)
  server.on('connection', (socket) => {
    socket.on('message', (raw) => {
      const command = parseCdpCommand(raw)
      commands.push(command.method)
    })
    released = feeds.releaseAll()
    reached.resolve(undefined)
  })
  try {
    await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Missing CDP fixture address')
    state.realActorBridge = true
    vi.mocked(attachFeedCdp).mockResolvedValueOnce({ endpoint: `ws://127.0.0.1:${address.port}`, close: stop })
    const pending = feeds.accountKey(source.id, 'F1', new AbortController().signal)
    await reached.promise
    let settled = false
    void released!.then(() => { settled = true })
    await vi.waitFor(() => { expect(settled).toBe(true) })
    await expect(pending).resolves.toBeNull()
    expect(commands).toEqual([])
    expect(state.windows[0]?.isDestroyed()).toBe(true)
    expect(server.clients.size).toBe(0)
  } finally {
    const bridge: unknown = vi.mocked(CDPBridge).mock.results.at(-1)?.value
    const { CDPBridge: InstalledBridge } = await vi.importActual<typeof import('@jackwener/opencli/browser/cdp')>('@jackwener/opencli/browser/cdp')
    if (bridge instanceof InstalledBridge) await bridge.close()
    await Promise.allSettled([feeds.dispose(), stop(), released])
  }
})

it('blocks a configured OpenCLI startup script before opening the Fishbowl account probe', async () => {
  const feeds = browser()
  const source = openCliFeedDescriptors.find(item => item.sourceName === 'Fishbowl')!
  vi.stubEnv('OPENCLI_CDP_INIT_SCRIPT', '/unused-feed-startup-fixture.js')
  try {
    await expect(feeds.read(owner(), source.id, 'F1')).resolves.toEqual({ status: 'unavailable' })
    expect(attachFeedCdp).not.toHaveBeenCalled()
    expect(state.windows).toHaveLength(0)
  } finally {
    vi.unstubAllEnvs()
    await feeds.dispose()
  }
})

it('discards the Fishbowl actor if sign-in starts during capture teardown', async () => {
  const feeds = browser()
  const source = openCliFeedDescriptors.find(item => item.sourceName === 'Fishbowl')!
  const closing = Promise.withResolvers<undefined>()
  const finish = Promise.withResolvers<undefined>()
  const signal = new AbortController().signal
  fishbowlFixture(() => 'a'.repeat(24))
  state.close.mockImplementationOnce(async () => {
    closing.resolve(undefined)
    await finish.promise
  })
  try {
    const pending = feeds.accountKey(source.id, 'F1', signal)
    await closing.promise
    await feeds.open(owner(), source.id)
    finish.resolve(undefined)
    await expect(pending).resolves.toBeNull()
    await expect(feeds.accountKey(source.id, 'F1', signal)).resolves.toMatch(/^[0-9a-f]{64}$/u)
  } finally {
    finish.resolve(undefined)
    await feeds.dispose()
  }
})

it('collects signed-in Fishbowl through Host with scoped native posts and same-ID retained text', async () => {
  const feeds = browser()
  const document = owner()
  const source = openCliFeedDescriptors.find(item => item.sourceName === 'Fishbowl')!
  const ctx = new Context()
  const peer = new Peer(ctx, { principal: { kind: 'owner' } })
  const signal = new AbortController().signal
  const initialActor = 'a'.repeat(24)
  const otherActor = 'b'.repeat(24)
  const bowl = 'c'.repeat(24)
  const id = 'd'.repeat(24)
  let actor = initialActor
  let joined = true
  let removeMembershipOnRead = false
  let paginateBowl = false
  let switchOnFeed = false
  let workerStartupStatus = 200
  let scopePost = bowl
  const bowlOffsets: number[] = []
  const body = 'Heading from the provider\nSecond sentence for retained search.'
  const item = { _id: id, userId: initialActor, feedId: bowl, text: body, messageType: 0 }
  const fixture = fishbowlFixture(() => actor, (url) => {
    switch (url.pathname) {
      case '/v4/feed/consolidated/meta':
        if (switchOnFeed) actor = otherActor
        return { recommendedPosts: [item], prompts: [{ ...item, _id: 'e'.repeat(24) }] }
      case '/v4/feed/consulting':
        return { _id: bowl, handleUrl: 'consulting' }
      case '/v4/user/currentFeeds':
        return [{ _id: bowl, isJoined: joined }]
      case `/v4/feed/${bowl}/posts`:
        expect(url.searchParams.get('sort')).toBe('byDate')
        bowlOffsets.push(Number(url.searchParams.get('start')))
        if (removeMembershipOnRead) joined = false
        if (paginateBowl && url.searchParams.get('start') === '0') return {
          posts: [item, ...Array.from({ length: 19 }, (_, index) => ({ ...item, _id: index.toString(16).padStart(24, '0') }))],
        }
        return { posts: [{ ...item, feedId: scopePost }] }
      case '/v4/activities/posts':
        return { posts: [item] }
      default:
        throw new Error('Unexpected Fishbowl operation')
    }
  }, () => workerStartupStatus)
  const provider: DesktopFeedProvider = {
    catalog: () => feeds.catalog(),
    accountKey: (id, flow, cancel, operation, resource) => feeds.accountKey(id, flow, cancel ?? signal, operation, resource),
    read: (id, flow, resource, cancel, key) => feeds.collectForHost(id, flow, resource, cancel ?? signal, key),
    search: async () => ({ status: 'unavailable' }),
    readItem: async () => ({ status: 'unavailable' }),
  }
  ctx.provide('desktopFeedProvider', provider)
  const invocation: RemoteInvocation = {
    peer, request: { namespace: 'feeds', method: 'read', args: {} }, service: 'feedController', signal, uplink: async function* () {},
  }
  state.runWorker.mockImplementation(async ({ request }) => {
    if (!request || typeof request !== 'object' || !('operation' in request)
      || !('accountKey' in request) || typeof request.accountKey !== 'string') throw new Error('Missing verified worker key')
    const flow = request.operation
    if (flow !== 'F1' && flow !== 'F2' && flow !== 'F5') throw new Error('Unexpected Fishbowl flow')
    const selected = source.commands[flow]
    if (!selected) throw new Error('Missing Fishbowl command')
    const input = 'input' in request && typeof request.input === 'string' ? request.input : undefined
    try {
      return await runFeedCommand(source, selected, fixture(), limits.maxItems, limits.maxBytes, input, {
        signal, timeoutMs: limits.timeoutMs, accountKey: request.accountKey,
      })
    } catch (error) {
      if (error instanceof FeedUnavailableError) return { status: 'unavailable' }
      throw error
    }
  })
  try {
    await feedIpcFixture(feeds, document)(DESKTOP_IPC.feedOpen, source.id)
    expect(await feeds.connection(document, source.id)).toBe('saved-session')
    const host = new FeedController(ctx.extend({ invocation }), FeedController.Config({}))
    const home = await host.read(source.id, 'F1')
    expect(home).toMatchObject({ status: 'ok', items: [{ id }] })
    if (home.status !== 'ok' || !home.items[0]?.ref) throw new Error('Missing retained Fishbowl item')
    const ref = home.items[0].ref
    expect(await host.search({ mode: 'collected', source: source.id, flow: 'F1', query: 'Second sentence' }))
      .toMatchObject({ status: 'ok', items: [{ ref, item: { id } }] })
    expect(await host.readItem(ref)).toMatchObject({ status: 'ok', content: { kind: 'full', text: body } })
    const desktopRef = firstFeedRef(await feeds.read(document, source.id, 'F1'))
    workerStartupStatus = 503
    await expect(feeds.read(document, source.id, 'F1')).resolves.toEqual({ status: 'unavailable' })
    workerStartupStatus = 200
    state.actorCapture.mockReturnValueOnce([{
      url: fishbowlStartup, method: 'POST', captureComplete: true, responseStatus: 503,
    }])
    await expect(feeds.read(document, source.id, 'F1')).resolves.toEqual({ status: 'unavailable' })
    state.actorCapture.mockReturnValueOnce([{
      url: fishbowlStartup, method: 'POST', captureComplete: true, responseStatus: 503,
    }])
    await expect(feeds.readItem(document, desktopRef)).resolves.toEqual({ status: 'unavailable' })
    state.actorCapture.mockReturnValueOnce([{
      url: fishbowlStartup, method: 'POST', captureComplete: true, responseStatus: 503,
    }])
    await expect(host.readItem(ref)).resolves.toEqual({ status: 'unavailable' })
    await expect(feeds.readItem(document, desktopRef)).resolves.toMatchObject({ status: 'ok', content: { kind: 'full', text: body } })
    await expect(host.readItem(ref)).resolves.toMatchObject({ status: 'ok', content: { kind: 'full', text: body } })
    await expect(host.readInput(source.id, 'F2', 'consulting')).resolves.toMatchObject({ status: 'ok', items: [{ id }] })
    await expect(host.readInput(source.id, 'F5', fishbowlProfile)).resolves.toMatchObject({ status: 'ok', items: [{ id }] })
    expect((await host.readInput(source.id, 'F5', 'https://www.fishbowlapp.com/fb/another/posts')).status).not.toBe('ok')
    paginateBowl = true
    expect((await host.readInput(source.id, 'F2', 'consulting')).status).toBe('ok')
    expect(bowlOffsets.slice(-2)).toEqual([0, 20])
    paginateBowl = false
    removeMembershipOnRead = true
    expect((await host.readInput(source.id, 'F2', 'consulting')).status).not.toBe('ok')
    removeMembershipOnRead = false
    joined = false
    expect((await host.readInput(source.id, 'F2', 'consulting')).status).not.toBe('ok')
    joined = true
    scopePost = 'f'.repeat(24)
    expect((await host.readInput(source.id, 'F2', 'consulting')).status).not.toBe('ok')
    switchOnFeed = true
    expect((await host.read(source.id, 'F1')).status).not.toBe('ok')
    await expect(host.readItem(ref)).resolves.toEqual({ status: 'unavailable' })
    const plausible = {
      method: 'POST', captureComplete: true, responseStatus: 200, responseContentType: 'application/json',
      responseBodyTruncated: false, responsePreview: JSON.stringify({ user: { _id: otherActor } }),
    }
    state.actorCapture.mockReturnValue([{ ...plausible, url: 'https://fishbowlapp.example/v4/user/newSession' }])
    await expect(feeds.accountKey(source.id, 'F1', signal)).resolves.toBeNull()
    state.actorCapture.mockReturnValue([{ ...plausible, url: fishbowlStartup, responseBodyTruncated: true }])
    await expect(feeds.accountKey(source.id, 'F1', signal)).resolves.toBeNull()
  } finally {
    await feeds.dispose()
    await peer.dispose()
    await ctx.fiber.dispose()
  }
})

function firstFeedRef(result: unknown): string {
  const hit: unknown = result && typeof result === 'object' && 'items' in result && Array.isArray(result.items) ? result.items[0] : undefined
  if (!hit || typeof hit !== 'object' || !('ref' in hit) || typeof hit.ref !== 'string') throw new Error('No retained feed reference')
  return hit.ref
}

it('reads the exact Bilibili history video through Desktop and the owner conversation', async () => {
  const feeds = browser()
  const document = owner()
  const ctx = new Context()
  const peer = new Peer(ctx, { principal: { kind: 'owner' } })
  const invoke = feedIpcFixture(feeds, document)
  const source = openCliFeedDescriptors.find(item => item.sourceName === 'Bilibili')
  if (!source) throw new Error('Bilibili descriptor is missing')
  const favorite = 'BV1xx411c7mD'
  const watched = 'BV1xx411c7mE'
  let actor = 505
  let credentialActor = actor
  let switchDuringDetail = false
  let restoreAtNextProbe = false
  const cookies = () => [{ name: 'SESSDATA', value: `session-${credentialActor}` }, { name: 'DedeUserID', value: String(credentialActor) }]
  const nav = () => ({ code: 0, data: { isLogin: true, mid: actor } })
  const details: string[] = []
  const actorProbes: number[] = []
  try {
    await invoke(DESKTOP_IPC.feedOpen, source.id)
    const stored = state.sessions.get(`persist:dsh-feed-${source.id}`)
    if (!stored) throw new Error('Missing account partition')
    stored.cookies.get.mockImplementation(async () => cookies())
    stored.fetch.mockImplementation(async (input) => {
      expect(input).toBe('https://api.bilibili.com/x/web-interface/nav')
      actorProbes.push(actor)
      const response = Response.json(nav())
      if (restoreAtNextProbe) {
        restoreAtNextProbe = false
        actor = 505
      }
      return response
    })
    state.runWorker.mockImplementation(async ({ request }) => {
      if (!request || typeof request !== 'object' || !('operation' in request)) throw new Error('Missing feed worker operation')
      const input = 'input' in request && typeof request.input === 'string' ? request.input : undefined
      const command = request.operation === 'F6' ? source.commands.F6 : request.operation === 'detail' ? source.detail?.command : undefined
      if (!command) throw new Error('Unexpected Bilibili command')
      const page = feedPageFixture({
        goto: async () => {},
        evaluate: async (_script: string, args?: { url: string }) => {
          if (args === undefined) throw new Error('Missing bounded Bilibili request')
          const { pathname } = new URL(args.url)
          const value = (() => {
            switch (pathname) {
              case '/x/web-interface/nav': return nav()
              case '/x/v3/fav/folder/created/list-all': return { code: 0, data: { count: 1, list: [{ id: 6, mid: actor, media_count: 1 }] } }
              case '/x/v3/fav/resource/list': return { code: 0, data: { info: { id: 6, mid: actor, media_count: 1 },
                medias: [{ bvid: favorite, title: 'Saved video', type: 2, attr: 0, fav_time: 1700000000 }], has_more: false } }
              case '/x/web-interface/view': {
                const id = new URL(args.url).searchParams.get('bvid')
                if (id !== favorite && id !== watched) throw new Error('Unexpected Bilibili detail identity')
                details.push(id)
                if (switchDuringDetail) { actor = 606; restoreAtNextProbe = true }
                const desc = switchDuringDetail ? 'Content returned during account change' : `Provider description ${id}`
                return { code: 0, data: { aid: id === favorite ? 2 : 97, bvid: id, title: id, desc, rights: {} } }
              }
              case '/x/web-interface/history/cursor': return { code: 0, data: { list: [
                { title: 'Watched video', history: { business: 'archive', oid: 3, bvid: watched } },
              ] } }
              default: throw new Error(`Unexpected account request: ${pathname}`)
            }
          })()
          return { status: 200, headers: [], bytes: [...Buffer.from(JSON.stringify(value))] }
        },
      })
      return runFeedCommand(source, command, page, limits.maxItems, limits.maxBytes, input, {
        signal: new AbortController().signal, timeoutMs: limits.timeoutMs,
      })
    })
    expect(await invoke(DESKTOP_IPC.feedConnection, source.id)).toBe('saved-session')
    expect(await invoke(DESKTOP_IPC.feedRead, source.id, 'F6')).toMatchObject({ status: 'ok', items: [{ id: favorite, title: 'Saved video' }] })
    expect(await invoke(DESKTOP_IPC.feedRead, source.id, 'F6', 'history')).toMatchObject({
      status: 'ok', items: [{ title: 'Watched video', url: `https://www.bilibili.com/video/${watched}` }],
    })
    const request = { mode: 'collected', source: source.id, flow: 'F6', query: 'Watched video' }
    const search = await invoke(DESKTOP_IPC.feedSearch, request)
    expect(search).toMatchObject({ status: 'ok' })
    expect(search).toHaveProperty('items.length', 1)
    const ref = firstFeedRef(search)
    expect(ref).toMatch(/^[a-f0-9]{64}$/)
    expect(await invoke(DESKTOP_IPC.feedReadItem, ref)).toMatchObject({
      status: 'ok', content: { kind: 'summary', text: `Provider description ${watched}` },
    })
    expect(details).toEqual([watched])
    const signal = new AbortController().signal
    await ctx.plugin(Storage)
    ctx.storage.backend.register('memory', new MemoryStorageBackend())
    const storage = new DomainFacility(ctx, { backend: 'memory' })
    ctx.storage.mount('domain', storage)
    ctx.provide('storageDomain', storage)
    await ctx.plugin(TypertRegistry)
    await ctx.plugin(MemoryCredentials)
    await mountAgentLoopTestDependencies(ctx)
    await ctx.plugin(ApprovalService, { policy: 'ask' })
    registerConversationAuthorization(ctx)
    const approve = vi.fn(async () => 'allowed-once' as const)
    ctx.on('approval/request', approve)
    ctx.provide('desktopFeedProvider', {
      catalog: () => feeds.catalog(),
      accountKey: (source, flow, cancellation, scope, resource) => feeds.accountKey(source, flow, cancellation ?? signal, scope, resource),
      read: (source, flow, input, cancellation, expected) => feeds.collectForHost(source, flow, input, cancellation ?? signal, expected),
      search: (source, query, cancellation, expected) => feeds.searchForHost(source, query, cancellation ?? signal, expected),
      readItem: (source, flow, item, cancellation, expected) =>
        feeds.readDetailForHost(source, flow, item, cancellation ?? signal, expected),
    })
    await ctx.plugin(FeedController, FeedController.Config({}))
    const invocation: RemoteInvocation = {
      peer, request: { namespace: 'feeds', method: 'readInput', args: {} }, service: 'feedController',
      signal, uplink: async function* () {},
    }
    const host = ctx.extend({ invocation }).feedController
    expect(await host.read(source.id, 'F6')).toMatchObject({ status: 'ok', items: [{ id: favorite }] })
    const history = await host.readInput(source.id, 'F6', 'history')
    expect(history).toMatchObject({ status: 'ok', items: [{ id: watched }] })
    if (history.status !== 'ok' || !history.items[0]?.ref) throw new Error('No Host history reference')
    const hostRef = history.items[0].ref
    expect(await host.readItem(hostRef)).toMatchObject({
      status: 'ok', content: { kind: 'summary', origin: 'native', text: `Provider description ${watched}` },
    })
    const harness = await mountAgentLoopTestHarness(ctx)
    ctx.llm.registerAdapter(['mock'], new MockAdapter([
      toolCallResponse('unattributed-history', 'canti_feed_read', { source: source.id, ref: hostRef }), textResponse('Done'),
      toolCallResponse('approved-history', 'canti_feed_read', { source: source.id, ref: hostRef }), textResponse('Done'),
      toolCallResponse('switched-history', 'canti_feed_read', { source: source.id, ref: hostRef }), textResponse('Done'),
    ]))
    const agent = await harness.create(SessionId('bilibili-account-history'), { provider: 'mock', model: 'fixture' })
    const results: unknown[] = []
    ctx.on('session/event', (session, event) => {
      if (session === agent.session && event.type === 'tool/result') {
        for (const block of event.data.message.content) if (block.type === 'text') results.push(JSON.parse(block.text))
      }
    })
    const ownerRequest = (requestId: string) => ({ kind: 'user' as const, rpcId: brandString<SessionRequestId>(requestId) })
    for (const [switchActor, caller] of [[false, { kind: 'user' }], [false, ownerRequest('owner-a')], [true, ownerRequest('owner-switch')]] as const) {
      switchDuringDetail = switchActor
      agent.followup(createUserMessage({ source: caller, content: [{ type: 'text', text: 'Read the retained video.' }] }))
      await agent.whenIdle()
    }
    expect(actor).toBe(505)
    expect(actorProbes).toContain(606)
    expect(approve).toHaveBeenCalledTimes(2)
    expect(results).toMatchObject([
      { status: 'permission-required' },
      { status: 'ok', hit: { ref: hostRef }, content: { kind: 'summary', text: `Provider description ${watched}` } },
      { status: 'unavailable' },
    ])
    expect(details).toEqual([watched, watched, watched, watched])
    switchDuringDetail = false

    for (actor of [606, 505]) {
      credentialActor = actor
      stored.cookies.emit('changed', {}, cookies()[0], 'explicit', false)
      expect(await invoke(DESKTOP_IPC.feedSearch, request)).toMatchObject({ status: 'ok', items: [] })
      expect(await invoke(DESKTOP_IPC.feedReadItem, ref)).toEqual({ status: 'unavailable' })
    }
    expect(details).toEqual([watched, watched, watched, watched])
  } finally {
    await peer.dispose()
    await ctx.fiber.dispose()
    await feeds.dispose()
  }
})

it('opens the exact Ximalaya sound retained from the signed-in history view', async () => {
  const feeds = browser()
  const invoke = feedIpcFixture(feeds, owner())
  const source = openCliFeedDescriptors.find(item => item.sourceName === '喜马拉雅')
  if (!source) throw new Error('Ximalaya descriptor is missing')
  const requests: string[] = []
  const originalFetch = globalThis.fetch
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    if (url.origin !== source.origin) return originalFetch(input, init)
    if (url.pathname !== '/revision/track/simple') throw new Error('Unexpected public Ximalaya request')
    requests.push(url.href)
    return Response.json({ ret: 200, data: { trackInfo: { trackId: 13, title: 'Listened sound', shortIntro: '<p>Episode description</p>' } } })
  })
  try {
    await invoke(DESKTOP_IPC.feedOpen, source.id)
    const stored = state.sessions.get(`persist:dsh-feed-${source.id}`)
    if (!stored) throw new Error('Missing account partition')
    const cookies = [{ name: '1&_token', value: 'fixture-listener' }]
    stored.cookies.get.mockResolvedValue(cookies)
    state.runWorker.mockImplementation(async ({ request }) => {
      if (!request || typeof request !== 'object' || !('operation' in request)) throw new Error('Missing feed worker operation')
      const input = 'input' in request && typeof request.input === 'string' ? request.input : undefined
      const command = request.operation === 'F6' ? source.commands.F6 : request.operation === 'detail' ? source.detail?.command : undefined
      if (!command) throw new Error('Unexpected Ximalaya command')
      const page = request.operation === 'F6' ? feedPageFixture({
        getCookies: async () => cookies,
        goto: async () => {},
        evaluate: async (_script: string, args: { url: string }) => {
          const url = new URL(args.url)
          requests.push(url.href)
          const data = url.pathname === '/revision/my/getLikeTracks' ? { tracksList: [{ trackId: 12, trackTitle: 'Liked sound' }] }
            : url.pathname === '/revision/track/history/listen' ? { today: [{ childId: 13, childTitle: 'Listened sound' }] } : undefined
          if (!data) throw new Error('Unexpected signed-in Ximalaya request')
          return { status: 200, headers: [], bytes: [...Buffer.from(JSON.stringify({ ret: 200, data }))] }
        },
      }) : null
      return runFeedCommand(source, command, page, limits.maxItems, limits.maxBytes, input, {
        signal: new AbortController().signal, timeoutMs: limits.timeoutMs,
      })
    })
    expect(await invoke(DESKTOP_IPC.feedConnection, source.id)).toBe('saved-session')
    const favorites = await invoke(DESKTOP_IPC.feedRead, source.id, 'F6')
    expect(favorites).toMatchObject({ status: 'ok', items: [{ id: '12', title: 'Liked sound' }] })
    const history = await invoke(DESKTOP_IPC.feedRead, source.id, 'F6', 'history')
    expect(history).toMatchObject({ status: 'ok', items: [{ id: '13', title: 'Listened sound' }] })
    expect(await invoke(DESKTOP_IPC.feedReadItem, firstFeedRef(history))).toMatchObject({
      status: 'ok', content: { kind: 'summary', text: 'Episode description' },
    })
    expect(requests).toEqual([
      'https://www.ximalaya.com/revision/my/getLikeTracks?pageNum=1&pageSize=30',
      'https://www.ximalaya.com/revision/track/history/listen?includeChannel=false&includeRadio=false',
      'https://www.ximalaya.com/revision/track/simple?trackId=13',
    ])
  } finally {
    fetch.mockRestore()
    await feeds.dispose()
  }
})

it('uses the search video BV identity for detail and rejects a different returned video', async () => {
  const feeds = browser()
  const invoke = feedIpcFixture(feeds, owner())
  const source = openCliFeedDescriptors.find(item => item.sourceName === 'Bilibili')
  if (!source?.search || !source.detail) throw new Error('Bilibili native search and detail are missing')
  const { search, detail } = source
  const bvid = 'BV1xx411c7mD'
  const url = `https://www.bilibili.com/video/${bvid}`
  const detailRequests: string[] = []
  let returnedBvid = bvid
  try {
    state.runWorker.mockImplementation(async ({ request }) => {
      if (!request || typeof request !== 'object' || !('operation' in request) || !('input' in request)
        || typeof request.input !== 'string') throw new Error('Missing Bilibili native request')
      const input = request.input
      const command = request.operation === 'search' ? search.command : request.operation === 'detail' ? detail.command : undefined
      if (!command) throw new Error('Unexpected Bilibili native operation')
      const page = feedPageFixture({
        goto: async () => {},
        evaluate: async (script: string, args?: { url: string }) => {
          if (args?.url === `https://api.bilibili.com/x/web-interface/view?bvid=${bvid}`) {
            detailRequests.push(input)
            const value = { code: 0, data: { aid: 2, bvid: returnedBvid, title: 'Fixture observatory', desc: 'Verified video description', rights: {} } }
            return { status: 200, headers: [], bytes: [...Buffer.from(JSON.stringify(value))] }
          }
          if (script.includes('/x/web-interface/nav')) return { data: { wbi_img: {
            img_url: `https://i0.hdslb.com/bfs/wbi/${'a'.repeat(32)}.png`,
            sub_url: `https://i0.hdslb.com/bfs/wbi/${'b'.repeat(32)}.png`,
          } } }
          if (script.includes('/x/web-interface/wbi/search/type') && script.includes('keyword=observatory')) {
            return { data: { result: [{ bvid, title: 'Fixture observatory', description: 'Search snippet' }] } }
          }
          throw new Error('Unexpected Bilibili native request')
        },
      })
      return runFeedCommand(source, command, page, limits.maxItems, limits.maxBytes, input, {
        signal: new AbortController().signal, timeoutMs: limits.timeoutMs,
      })
    })
    const results = await invoke(DESKTOP_IPC.feedSearch, { mode: 'native', source: source.id, flow: search.flow, query: 'observatory' })
    expect(results).toMatchObject({ status: 'ok', items: [{ item: { url } }] })
    const ref = firstFeedRef(results)
    expect(await invoke(DESKTOP_IPC.feedReadItem, ref)).toMatchObject({
      status: 'ok', hit: { ref, item: { id: bvid } }, content: { kind: 'summary', text: 'Verified video description' },
    })
    returnedBvid = 'BV1xx411c7mE'
    expect(await invoke(DESKTOP_IPC.feedReadItem, ref)).toMatchObject({
      status: 'ok', hit: { ref, item: { id: bvid } }, content: { kind: 'summary', text: 'Search snippet' },
    })
    expect(detailRequests).toEqual([url, url])
  } finally {
    await feeds.dispose()
  }
})

it('reads the Bandcamp release bound to a retained native search reference', async () => {
  const feeds = browser()
  const invoke = feedIpcFixture(feeds, owner())
  const source = openCliFeedDescriptors.find(item => item.sourceName === 'Bandcamp')
  if (!source?.search || !source.detail) throw new Error('Bandcamp native search and detail are missing')
  const { search, detail } = source
  const id = '15:a:25'
  const url = 'https://act.bandcamp.com/album/record'
  let returnedBand = 15
  const transport = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const request = new Request(input, init)
    const target = new URL(request.url)
    if (target.pathname.endsWith('/autocomplete_elastic')) {
      expect(request.method).toBe('POST')
      expect(await request.json()).toEqual({ search_text: 'Act', search_filter: '', full_page: false, fan_id: null })
      return Response.json({ auto: { results: [{ type: 'a', id: 25, band_id: 15,
        name: 'Record', band_name: 'Act', item_url_path: url }] } })
    }
    expect(target.href).toBe('https://bandcamp.com/api/mobile/24/tralbum_details?band_id=15&tralbum_type=a&tralbum_id=25')
    return Response.json({ id: 25, type: 'a', title: 'Record', bandcamp_url: url,
      band: { band_id: returnedBand, name: 'Act' }, about: 'Release notes' })
  })
  try {
    state.runWorker.mockImplementation(async ({ request }) => {
      if (!request || typeof request !== 'object' || !('operation' in request) || !('input' in request)
        || typeof request.input !== 'string') throw new Error('Missing Bandcamp native request')
      const command = request.operation === 'search' ? search.command : request.operation === 'detail' ? detail.command : undefined
      if (!command) throw new Error('Unexpected Bandcamp native operation')
      return runFeedCommand(source, command, null, limits.maxItems, limits.maxBytes, request.input)
    })
    const results = await invoke(DESKTOP_IPC.feedSearch, { mode: 'native', source: source.id, flow: search.flow, query: 'Act' })
    expect(results).toMatchObject({ status: 'ok', items: [{ item: { id, url } }] })
    const ref = firstFeedRef(results)
    expect(await invoke(DESKTOP_IPC.feedReadItem, ref)).toMatchObject({
      status: 'ok', hit: { ref, item: { id, url } }, content: { kind: 'full', text: 'Release notes', format: 'text' },
    })
    returnedBand = 16
    expect(await invoke(DESKTOP_IPC.feedReadItem, ref)).toMatchObject({
      status: 'ok', hit: { ref, item: { id } }, content: { kind: 'summary', text: 'Act' },
    })
  } finally {
    transport.mockRestore()
    await feeds.dispose()
  }
})

it('keeps a saved Gitee repository slug readable through its verified canonical URL', async () => {
  const feeds = browser()
  const source = openCliFeedDescriptors.find(entry => entry.sourceName === 'Gitee')!
  const url = 'https://gitee.com/owner/repo'
  const signal = new AbortController().signal
  let returned = url
  try {
    state.runWorker.mockImplementation(async () => [{ id: returned, title: 'Repository', url: returned,
      content: { text: 'Repository README', format: 'text' } }])
    await expect(feeds.readDetailForHost(source.id, 'F4', { id: 'owner/repo', url }, signal)).resolves.toMatchObject({
      status: 'ok', items: [{ id: 'owner/repo', content: { text: 'Repository README' } }],
    })
    await expect(feeds.readDetailForHost(source.id, 'F4', { id: 'owner/other', url }, signal)).resolves.toEqual({ status: 'unavailable' })
    returned = 'https://gitee.com/owner/other'
    await expect(feeds.readDetailForHost(source.id, 'F4', { id: 'owner/repo', url }, signal)).resolves.toEqual({ status: 'unavailable' })
  } finally {
    await feeds.dispose()
  }
})

it('opens YouTube search and saved playlist videos by the exact retained video ID', async () => {
  const feeds = browser()
  const invoke = feedIpcFixture(feeds, owner())
  const id = 'dQw4w9WgXcQ'
  let returned = id
  try {
    for (const [name, url, legacyGuid] of [
      ['YouTube', `https://www.youtube.com/watch?v=${id}&pp=fixture&list=PLfixture`],
      ['YouTube Shorts', `https://www.youtube.com/shorts/${id}?si=fixture`],
      ['YouTube频道Atom', `https://www.youtube.com/watch?v=${id}`, `yt:video:${id}`],
    ] as const) {
      const source = openCliFeedDescriptors.find(item => item.sourceName === name)
      if (!source?.search || !source.detail) throw new Error('Missing YouTube native operations')
      const detail = source.detail.command
      state.runWorker.mockImplementation(async ({ request }) => {
        if (!request || typeof request !== 'object' || !('operation' in request) || !('input' in request)
          || typeof request.input !== 'string') throw new Error('Missing YouTube request')
        if (request.operation === 'search') return [{ id, url, title: 'Selected video', summary: 'Search metadata' }]
        expect(request.operation).toBe('detail')
        expect(request.input).toBe(id)
        const page = feedPageFixture({
          goto: async () => {},
          wait: async () => {},
          evaluate: async (script: string) => {
            expect(script).toContain(`encodeURIComponent("${id}")`)
            return { videoId: returned, title: 'Selected video', playabilityStatus: 'OK', playabilityReason: '',
              membersOnly: false, description: 'Verified video description' }
          },
        })
        return runFeedCommand(source, detail, page, limits.maxItems, limits.maxBytes, request.input)
      })
      returned = id
      const result = await invoke(DESKTOP_IPC.feedSearch, { mode: 'native', source: source.id, flow: source.search.flow, query: 'video' })
      const ref = firstFeedRef(result)
      await expect(invoke(DESKTOP_IPC.feedReadItem, ref)).resolves.toMatchObject({ status: 'ok', hit: { ref },
        content: { kind: 'summary', text: 'Verified video description' } })
      const originalId = legacyGuid ?? url
      await expect(feeds.readDetailForHost(source.id, source.search.flow, { id: originalId, url }, new AbortController().signal))
        .resolves.toMatchObject({ status: 'ok', items: [{ id: originalId, summary: 'Verified video description' }] })
      returned = 'aqz-KE-bpKQ'
      await expect(invoke(DESKTOP_IPC.feedReadItem, ref)).resolves.toMatchObject({ status: 'ok', hit: { ref },
        content: { kind: 'summary', text: 'Search metadata' } })
    }
  } finally {
    await feeds.dispose()
  }
})

it('accepts unified mode: "all" in DesktopFeedBrowser.search and merges native and retained desktop hits', async () => {
  const feeds = browser()
  const doc = owner()
  try {
    const source = openCliFeedDescriptors.find(item => item.sourceName === 'YouTube')
    if (!source?.search) throw new Error('Missing YouTube descriptor')
    const id = 'dQw4w9WgXcQ'
    const url = `https://www.youtube.com/watch?v=${id}`
    state.runWorker.mockImplementation(async () => [{ id, url, title: 'Unified YouTube video', summary: 'Live match' }])
    retainedCollection(feeds).retain(source.id, source.search.flow, undefined, {
      status: 'ok',
      fetchedAt: '2026-12-01T10:00:00Z',
      items: [{ id: 'saved-1', title: 'Saved YouTube video', url: 'https://www.youtube.com/watch?v=saved000001' }],
    })
    const result = await feeds.search(doc, { mode: 'all', live: true, source: source.id, query: 'YouTube' })
    expect(result.status).toBe('ok')
    if (result.status !== 'ok') return
    expect(result.mode).toBe('all')
    expect(result.items.map(hit => hit.item.title)).toEqual(expect.arrayContaining([
      'Unified YouTube video',
      'Saved YouTube video',
    ]))
  } finally {
    await feeds.dispose()
  }
})
