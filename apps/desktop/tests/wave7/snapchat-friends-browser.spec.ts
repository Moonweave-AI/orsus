/** Native Snapchat account discovery and scheduled Friends collection through the registered Desktop runtime. */
import { JSDOM } from 'jsdom'
import { afterEach, expect, it, vi } from 'vitest'
import { buildEvaluateExpression } from '@jackwener/opencli/browser/utils'
import { DesktopFeedBrowser } from '../../src/feed-browser.ts'
import { openCliFeedDescriptors, runFeedCommand } from '../../src/feed-adapters.ts'
import { FeedAuthRequiredError } from '../../src/feed-descriptor.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'

const runtime = vi.hoisted(() => ({
  windows: [] as { isDestroyed(): boolean }[], evaluate: vi.fn<(expression: string) => Promise<unknown>>(),
  work: vi.fn<(request: unknown) => Promise<unknown>>(), closed: vi.fn(async () => {}), terminated: vi.fn(async () => 0),
}))
vi.mock('electron', async () => {
  const { EventEmitter: Emitter } = await import('node:events')
  class Window extends Emitter {
    url = ''
    destroyed = false
    webContents = Object.assign(new Emitter(), {
      getURL: () => this.url, isDestroyed: () => this.destroyed, getUserAgent: () => 'Chrome/152.0.0.0', setUserAgent: vi.fn(),
      setWindowOpenHandler: vi.fn(), setWebRTCIPHandlingPolicy: vi.fn(),
      executeJavaScript: (expression: string) => runtime.evaluate(expression),
    })
    constructor() { super(); runtime.windows.push(this) }
    async loadURL(url: string) { this.url = url }
    isDestroyed() { return this.destroyed }
    destroy() { if (!this.destroyed) { this.destroyed = true; this.webContents.emit('destroyed'); this.emit('closed') } }
  }
  const partition = Object.assign(new Emitter(), {
    setPermissionRequestHandler: vi.fn(), setPermissionCheckHandler: vi.fn(), setDevicePermissionHandler: vi.fn(),
    setDisplayMediaRequestHandler: vi.fn(), webRequest: { onBeforeRequest: vi.fn() }, flushStorageData: vi.fn(),
    cookies: Object.assign(new Emitter(), { flushStore: vi.fn(async () => {}) }),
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
  runtime.evaluate.mockReset(); runtime.work.mockReset(); runtime.closed.mockClear(); runtime.terminated.mockClear()
})

it('discovers the native account, collects actual Friends cards, and rejects a changed account through the Host path', async () => {
  const source = openCliFeedDescriptors.find(value => value.sourceName === 'Snapchat')
  const command = source?.commands.F2
  if (!source || !command || command.driver !== 'local') throw new Error('Missing registered native Snapchat Friends flow')
  const owner = '10000000-0000-4000-8000-000000000001'
  const friend = '20000000-0000-4000-8000-000000000002'
  const replacement = '30000000-0000-4000-8000-000000000003'
  const snapId = 'eg0AeJY3ReWsmeRApWClRwAAgaXJnbmt4cmtpAaGsObfAAaGsOctkAAAAAA'
  let actor: string | undefined
  let switchBeforeWorker = false
  const writes = vi.fn(() => { throw new Error('A background read must not play a story') })
  const native = { auth: { get authState() { return actor ? 1 : 0 } },
    user: { friendsSyncStatus: 'success', mutuallyConfirmedFriendIds: [{ str: friend }] },
    friendStories: { playStory: writes, setFriendStorySnapWatchState: writes } }
  const batch = vi.fn(async () => ({ storiesResponses: [{ orderedStoriesStream: { cards: [
    { card: { $case: 'userStoryCard', userStoryCard: { userMetadata: { userId: friend }, snaps: [
      { rawSnapId: snapId, creatorInfo: { userId: friend, userName: 'nativefriend' }, caption: 'Current friend caption',
        creationTimestampMs: '1794057485000', mediaInfo: { mediaType: 1, mediaKey: 'encrypted-only', mediaIv: 'private-iv',
          mediaUrl: 'https://cf-st.sc-cdn.net/d/encrypted' } },
    ] } } },
  ] } }] }))
  const modules: Record<number, unknown> = {
    68047: { M: { getState: () => native } }, 31995: { Zw: () => ({ str: actor }) },
    74918: { QA: (value: { str?: string }) => value.str }, 64204: { kN: batch },
  }
  const dom = new JSDOM('<main></main>', { url: 'https://www.snapchat.com/web/', runScripts: 'outside-only' })
  const chunks: unknown[] = []
  const push = chunks.push.bind(chunks)
  function isCapture(value: unknown): value is (load: (id: number) => unknown) => void { return typeof value === 'function' }
  chunks.push = (...entries: unknown[]) => {
    for (const entry of entries) {
      if (!Array.isArray(entry) || !isCapture(entry[2])) throw new Error('Invalid consumer runtime capture')
      entry[2]((id: number) => modules[id])
    }
    return push(...entries)
  }
  Reflect.set(dom.window, 'webpackChunk_snapchat_web_calling_app', chunks)
  const evaluate = (expression: string): unknown => { const result: unknown = dom.window.eval(expression); return result }
  runtime.evaluate.mockImplementation(async expression => evaluate(expression))
  const page = feedPageFixture({
    goto: async (url: string) => { expect(url).toBe('https://www.snapchat.com/web/') },
    evaluate: (fn: string | ((...args: never[]) => unknown), ...args: unknown[]) => evaluate(buildEvaluateExpression(fn, args)),
  })
  let workerError: unknown
  runtime.work.mockImplementation(async (request) => {
    if (!request || typeof request !== 'object' || !('accountKey' in request) || typeof request.accountKey !== 'string') {
      throw new Error('Missing real account authorization')
    }
    expect(request).toMatchObject({ source: source.id, operation: 'F2' })
    if (switchBeforeWorker) actor = replacement
    try {
      return await runFeedCommand(source, command, page, 10, 100_000, undefined, {
        signal: new AbortController().signal, timeoutMs: 5000, accountKey: request.accountKey,
      })
    } catch (error) {
      workerError = error
      if (error instanceof FeedAuthRequiredError) return { status: 'auth-required' }
      throw error
    }
  })
  const feeds = new DesktopFeedBrowser(() => undefined, { timeoutMs: 5000, maxReads: 2, maxItems: 10, maxBytes: 100_000 })
  const signal = new AbortController().signal
  try {
    expect(await feeds.accountKey(source.id, 'F2', signal)).toBeNull()
    expect(await feeds.collectForHost(source.id, 'F2', undefined, signal)).toEqual({ status: 'auth-required' })
    expect(runtime.work).not.toHaveBeenCalled()
    actor = owner
    const key = await feeds.accountKey(source.id, 'F2', signal)
    expect(key).toMatch(/^[a-f0-9]{64}$/)
    const result = await feeds.collectForHost(source.id, 'F2', undefined, signal, key ?? undefined)
    expect(workerError).toBeUndefined()
    expect(result).toMatchObject({ status: 'ok', items: [{ id: snapId, summary: 'Current friend caption' }] })
    if (result.status !== 'ok') throw new Error('Missing native Friends result')
    expect(result.items[0]?.content).toBeUndefined()
    expect(JSON.stringify(result)).not.toContain('private-iv')
    expect(JSON.stringify(result)).not.toContain('/d/encrypted')
    switchBeforeWorker = true
    expect(await feeds.collectForHost(source.id, 'F2', undefined, signal, key ?? undefined)).toEqual({ status: 'auth-required' })
    expect(await feeds.accountKey(source.id, 'F2', signal)).not.toBe(key)
    expect(batch).toHaveBeenCalledTimes(1)
    expect(writes).not.toHaveBeenCalled()
    expect(chunks).toHaveLength(0)
    expect(runtime.terminated).toHaveBeenCalledTimes(2)
    expect(runtime.windows.every(window => window.isDestroyed())).toBe(true)
  } finally { await feeds.dispose(); dom.window.close() }
})
