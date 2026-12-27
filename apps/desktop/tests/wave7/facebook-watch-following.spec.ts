/** Native Watchlist query ownership through the merged Desktop and Host consumers. */
import { runInNewContext } from 'node:vm'
import { webcrypto } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { Context } from '@moonweaveai/cordis'
import { Peer } from '@moonweaveai/orsus-client-connection'
import FeedController from '@moonweaveai/orsus-feed-collector'
import { buildEvaluateExpression } from '@jackwener/opencli/browser/utils'
import { afterEach, expect, it, vi } from 'vitest'
import { DesktopFeedBrowser } from '../../src/feed-browser.ts'
import { openCliFeedDescriptors, runFeedCommand } from '../../src/feed-adapters.ts'
import { FeedAuthRequiredError, FeedUnavailableError } from '../../src/feed-descriptor.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'

const runtime = vi.hoisted(() => ({
  windows: [] as { isDestroyed(): boolean }[],
  evaluate: vi.fn<(url: string, code: string) => Promise<unknown>>(),
  worker: vi.fn<(request: unknown) => Promise<unknown>>(),
  closed: vi.fn(async () => {}), terminated: vi.fn(async () => 0),
}))
vi.mock('electron', async () => {
  const { EventEmitter: Emitter } = await import('node:events')
  class Window extends Emitter {
    url = ''
    destroyed = false
    webContents = Object.assign(new Emitter(), {
      getURL: () => this.url, isDestroyed: () => this.destroyed, setWindowOpenHandler: vi.fn(),
      setWebRTCIPHandlingPolicy: vi.fn(), executeJavaScript: (code: string) => runtime.evaluate(this.url, code),
    })
    constructor() { super(); runtime.windows.push(this) }
    async loadURL(url: string) { this.url = url }
    isDestroyed() { return this.destroyed }
    destroy() { if (!this.destroyed) { this.destroyed = true; this.webContents.emit('destroyed'); this.emit('closed') } }
  }
  const partition = Object.assign(new Emitter(), {
    setPermissionRequestHandler: vi.fn(), setPermissionCheckHandler: vi.fn(), setDevicePermissionHandler: vi.fn(),
    setDisplayMediaRequestHandler: vi.fn(), webRequest: { onBeforeRequest: vi.fn() },
    cookies: Object.assign(new Emitter(), { flushStore: vi.fn(async () => {}) }), flushStorageData: vi.fn(),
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
      void Promise.resolve().then(() => runtime.worker(options.workerData)).then(
        items => this.emit('message', items), (error: unknown) => this.emit('error', error))
    }
  } }
})

afterEach(() => {
  runtime.windows.length = 0
  runtime.evaluate.mockReset()
  runtime.worker.mockReset()
  runtime.closed.mockClear()
  runtime.terminated.mockClear()
})

const site = 'https://www.facebook.com'
const actor = '100000000000001'
const videoId = '900000000000001'
const ownerId = '200000000000001'
const operation = 'CometVideoHomeLatestRootQuery'
const documentId = '28940174132306808'
function watchlist() {
  return { video_home_section: { id: 'native-watchlist-section', section_renderer: {
    __typename: 'VideoHomeWWWLatestVideosSectionRenderer', section: { id: 'native-watchlist-section', section_components: {
      edges: [{ node: { __typename: 'VideoHomeFeedUnitSectionComponent', feed_unit: { __typename: 'Story', attachments: [{ media: {
        __typename: 'Video', id: videoId, name: 'Selected followed video', canonical_uri_with_fallback: `${site}/creator/videos/${videoId}/`,
        owner: { id: ownerId, name: 'Followed publisher' }, savable_description: { text: 'Native video caption\nSecond caption line.' },
        publish_time: 1794015472, feedback: { viewer_actor: { __typename: 'User', id: actor } },
      } }] } } }], page_info: { has_next_page: false, end_cursor: null },
    } },
  } } }
}
function capture(data: unknown, vars: unknown = { scale: 1 }, id = documentId) {
  return { method: 'POST', url: site + '/api/graphql/', captureComplete: true, requestBodyTruncated: false,
    requestBodyPreview: new URLSearchParams({ fb_api_req_friendly_name: operation, doc_id: id,
      variables: JSON.stringify(vars), av: actor, __user: actor }).toString(),
    responseStatus: 200, responseBodyTruncated: false, responsePreview: JSON.stringify({ data }) }
}

function fixture() {
  let currentActor = actor
  let redirect = false
  let switchOnRead = false
  let frames: readonly unknown[] = [capture(watchlist())]
  const evaluate = (url: string, code: string): unknown => {
    const value: unknown = runInNewContext(code, { location: new URL(url), crypto: webcrypto, TextEncoder, setTimeout, URL,
      require: (name: string) => name === 'CurrentUserInitialData' ? { USER_ID: currentActor } : undefined,
      document: { querySelectorAll: () => [] },
    })
    return value
  }
  runtime.evaluate.mockImplementation(async (url, code) => evaluate(url, code))
  const page = () => {
    let url = site
    return feedPageFixture({
      goto: async (value: string) => { url = redirect && value === site + '/watch/latest/' ? site + '/watch/' : value },
      evaluate: async <T>(code: string | ((...args: never[]) => unknown), ...args: unknown[]): Promise<T> =>
        await evaluate(url, buildEvaluateExpression(code, args)) as T,
      startNetworkCapture: async (pattern: string) => pattern === 'graphql',
      readNetworkCapture: async () => { if (switchOnRead) currentActor = '100000000000099'; return frames },
      sleep: async () => {},
    })
  }
  return { page, actor: (value: string) => { currentActor = value }, redirect: () => { redirect = true },
    switchActor: () => { switchOnRead = true }, frames: (value: readonly unknown[]) => { frames = value } }
}

it('collects the registered native Watchlist through Desktop and retains the same caption-only video in Host', async () => {
  const source = openCliFeedDescriptors.find(value => value.sourceName === 'Facebook Watch')!
  const command = source.commands.F2!
  const native = fixture()
  const signal = new AbortController().signal
  runtime.worker.mockImplementation(async (request) => {
    if (!request || typeof request !== 'object' || !('accountKey' in request) || typeof request.accountKey !== 'string') {
      throw new Error('Missing verified Watchlist worker key')
    }
    expect(request).toMatchObject({ source: source.id, operation: 'F2' })
    try {
      return await runFeedCommand(source, command, native.page(), 20, 100_000, undefined, {
        signal, timeoutMs: 5000, accountKey: request.accountKey,
      })
    } catch (error) {
      if (error instanceof FeedAuthRequiredError) return { status: 'auth-required' }
      throw error
    }
  })
  const feeds = new DesktopFeedBrowser(() => undefined, { timeoutMs: 5000, maxReads: 2, maxItems: 20, maxBytes: 100_000 })
  const ctx = new Context()
  const peer = new Peer(ctx, { principal: { kind: 'owner' } })
  ctx.provide('desktopFeedProvider', {
    catalog: () => feeds.catalog(),
    accountKey: (id, flow, cancel, scope, resource) => feeds.accountKey(id, flow, cancel ?? signal, scope, resource),
    read: (id, flow, input, cancel, key) => feeds.collectForHost(id, flow, input, cancel ?? signal, key),
    search: async () => ({ status: 'unavailable' }), readItem: async () => ({ status: 'unavailable' }),
  })
  const invocation = { peer, request: { namespace: 'feeds', method: 'read', args: {} }, service: 'feedController',
    signal, uplink: async function* () {} }
  const host = new FeedController(ctx.extend({ invocation }), FeedController.Config({}))
  try {
    const key = await feeds.accountKey(source.id, 'F2', signal)
    expect(key).toMatch(/^[a-f0-9]{64}$/)
    const snapshot = await host.read(source.id, 'F2')
    expect(snapshot).toMatchObject({ status: 'ok', items: [{ id: videoId, title: 'Selected followed video' }] })
    if (snapshot.status !== 'ok') throw new Error('Missing native Watchlist snapshot')
    const first = snapshot.items[0]
    const ref = first?.ref
    if (!first || !ref) throw new Error('Missing retained native video')
    expect(first.content).toBeUndefined()
    expect(await host.search({ mode: 'collected', source: source.id, flow: 'F2', query: 'Second caption line' }))
      .toMatchObject({ status: 'ok', items: [{ ref, item: { id: videoId } }] })
    const read = await host.readItem(ref)
    expect(read).toMatchObject({ status: 'ok', hit: { ref, item: { id: videoId } },
      content: { kind: 'summary', text: 'Native video caption\nSecond caption line.' } })
    const output = { item: { ...first, ref: undefined }, content: read.status === 'ok' ? read.content : undefined }
    await expect(JSON.stringify(output, null, 2) + '\n')
      .toMatchFileSnapshot(fileURLToPath(new URL('./expected/facebook-watch-following-caption.json', import.meta.url)))
    native.switchActor()
    expect(await feeds.collectForHost(source.id, 'F2', undefined, signal, key ?? undefined)).toEqual({ status: 'auth-required' })
    expect(await host.readItem(ref)).toEqual({ status: 'unavailable' })
    expect(runtime.windows.every(window => window.isDestroyed())).toBe(true)
    expect(runtime.closed).toHaveBeenCalledTimes(runtime.worker.mock.calls.length)
    expect(runtime.terminated).toHaveBeenCalledTimes(runtime.worker.mock.calls.length)
  } finally {
    await feeds.dispose()
    await peer.dispose()
    await ctx.fiber.dispose()
  }
})

it('rejects popular guest redirects, wrong renderer/doc/variables and changed video or viewer identities', async () => {
  const source = openCliFeedDescriptors.find(value => value.sourceName === 'Facebook Watch')!
  const command = source.commands.F2
  if (command?.driver !== 'local') throw new Error('Missing native Watchlist reader')
  const read = async (frames: readonly unknown[], redirect = false) => {
    const native = fixture()
    native.frames(frames)
    if (redirect) native.redirect()
    return command.read({ page: native.page(), args: {}, fetch: vi.fn() })
  }
  await expect(read([capture(watchlist())], true)).rejects.toThrow('selected tab')
  const popular = watchlist()
  popular.video_home_section.section_renderer.__typename = 'VideoHomeWWWPopularReelsSectionRenderer'
  await expect(read([capture(popular)])).rejects.toBeInstanceOf(FeedUnavailableError)
  await expect(read([capture(watchlist(), { scale: 1, cursor: 'other-feed' })])).rejects.toBeInstanceOf(FeedUnavailableError)
  await expect(read([capture(watchlist(), { scale: 1 }, 'another-document')])).rejects.toBeInstanceOf(FeedUnavailableError)
  const changed = watchlist()
  changed.video_home_section.section_renderer.section.section_components.edges[0]!.node.feed_unit.attachments[0]!.media
    .feedback.viewer_actor.id = '100000000000099'
  await expect(read([capture(changed)])).rejects.toBeInstanceOf(FeedAuthRequiredError)
  const wrongVideo = watchlist()
  wrongVideo.video_home_section.section_renderer.section.section_components.edges[0]!.node.feed_unit.attachments[0]!.media
    .canonical_uri_with_fallback = site + '/watch/?v=900000000000099'
  await expect(read([capture(wrongVideo)])).rejects.toBeInstanceOf(FeedUnavailableError)
})

it('returns no key for a real guest module identity and distinguishes a verified empty native Watchlist', async () => {
  const source = openCliFeedDescriptors.find(value => value.sourceName === 'Facebook Watch')!
  const command = source.commands.F2
  if (command?.driver !== 'local' || !command.authPage) throw new Error('Missing Watchlist account probe')
  const native = fixture()
  native.actor('0')
  await expect(command.authPage.verifyActor(native.page())).resolves.toBeNull()
  await expect(command.read({ page: native.page(), args: {}, fetch: vi.fn() })).rejects.toBeInstanceOf(FeedAuthRequiredError)
  native.actor(actor)
  const empty = watchlist()
  empty.video_home_section.section_renderer.section.section_components.edges = []
  native.frames([capture(empty)])
  await expect(command.read({ page: native.page(), args: {}, fetch: vi.fn() })).resolves.toEqual([])
})
