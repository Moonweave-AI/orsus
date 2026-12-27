/** Bilibili favorites and history through the production Desktop account and retention paths. */
import { EventEmitter } from 'node:events'
import { runInNewContext } from 'node:vm'
import { fileURLToPath } from 'node:url'
import type { WebContents } from 'electron'
import { afterEach, expect, it, vi } from 'vitest'
import { buildEvaluateExpression } from '@jackwener/opencli/browser/utils'
import { DesktopFeedBrowser } from '../../src/feed-browser.ts'
import { openCliFeedDescriptors, runFeedCommand } from '../../src/feed-adapters.ts'
import { FeedAuthRequiredError } from '../../src/feed-descriptor.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'

const runtime = vi.hoisted(() => ({
  windows: [] as { isDestroyed(): boolean }[],
  cookies: vi.fn(), fetch: vi.fn<typeof fetch>(), work: vi.fn<(request: unknown) => Promise<unknown>>(),
  closed: vi.fn(async () => {}), terminated: vi.fn(async () => 0),
}))
vi.mock('electron', async () => {
  const { EventEmitter: Emitter } = await import('node:events')
  class Window extends Emitter {
    url = ''
    destroyed = false
    webContents = Object.assign(new Emitter(), {
      getURL: () => this.url, isDestroyed: () => this.destroyed, setWindowOpenHandler: vi.fn(),
      setWebRTCIPHandlingPolicy: vi.fn(), executeJavaScript: vi.fn(() => { throw new Error('Unexpected account-page probe') }),
    })
    constructor() { super(); runtime.windows.push(this) }
    async loadURL(url: string) { this.url = url }
    isDestroyed() { return this.destroyed }
    destroy() { if (!this.destroyed) { this.destroyed = true; this.webContents.emit('destroyed'); this.emit('closed') } }
  }
  const partition = Object.assign(new Emitter(), {
    setPermissionRequestHandler: vi.fn(), setPermissionCheckHandler: vi.fn(), setDevicePermissionHandler: vi.fn(),
    setDisplayMediaRequestHandler: vi.fn(), webRequest: { onBeforeRequest: vi.fn() },
    cookies: Object.assign(new Emitter(), { get: runtime.cookies, flushStore: vi.fn(async () => {}) }),
    fetch: runtime.fetch, flushStorageData: vi.fn(),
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
  runtime.cookies.mockReset()
  runtime.fetch.mockReset()
  runtime.work.mockReset()
  runtime.closed.mockClear()
  runtime.terminated.mockClear()
})

it('collects multiple own folders and history with a verified Desktop key and account-scoped retained reads', async () => {
  const source = openCliFeedDescriptors.find(value => value.sourceName === 'Bilibili')!
  const command = source.commands.F6!
  expect(command.authPage).toBeUndefined()
  expect(command.authCookies?.verifyActor).toBeTypeOf('function')
  const nav = 'https://api.bilibili.com/x/web-interface/nav'
  const first = 'BV1xx411c7mD'
  const second = 'BV1xx411c7mE'
  const third = 'BV1xx411c7mF'
  let actor = 505
  let authenticated = true
  let wrongOwner = false
  let wrongRosterOwner = false
  let denied = false
  let switchOnPage = false
  let foreignDetail = false
  const requests: URL[] = []
  const result = (data: unknown) => Response.json({ code: 0, data })
  const account = () => authenticated ? result({ isLogin: true, mid: actor }) : Response.json({ code: -101, data: { isLogin: false } })
  runtime.cookies.mockImplementation(async ({ url }: { url: string }) => {
    expect(new URL(url).hostname).toMatch(/^(?:www|api)\.bilibili\.com$/)
    return [{ name: 'SESSDATA', value: 'fixture-session' }, { name: 'DedeUserID', value: '505' }]
  })
  runtime.fetch.mockImplementation(async (input, init) => {
    expect(input).toBe(nav)
    expect(init).toMatchObject({ credentials: 'include', redirect: 'error', cache: 'no-store' })
    return account()
  })
  const favorite = (bvid: string, fav_time: number) => ({ bvid, title: `Saved ${bvid}`, type: 2, attr: 0, fav_time,
    intro: `Saved summary ${bvid}`, pubtime: 1700000000 })
  const browserFetch = async (input: string, init?: RequestInit) => {
    const url = new URL(input)
    expect(url.origin).toBe('https://api.bilibili.com')
    expect(init?.credentials).toBe('include')
    requests.push(url)
    switch (url.pathname) {
      case '/x/web-interface/nav': return account()
      case '/x/v3/fav/folder/created/list-all':
        expect([...url.searchParams]).toEqual([['up_mid', String(actor)]])
        return result({ count: 3, list: [
          { id: 10505, mid: wrongRosterOwner ? 606 : actor, attr: 0, media_count: 2 },
          { id: 20505, mid: actor, attr: 1, media_count: 2 },
          { id: 30505, mid: actor, attr: 1, media_count: 0 },
        ] })
      case '/x/v3/fav/resource/list': {
        const folder = url.searchParams.get('media_id')
        const page = url.searchParams.get('pn')
        expect(['10505', '20505']).toContain(folder)
        expect(Object.fromEntries(url.searchParams)).toMatchObject({ ps: '20', order: 'mtime', type: '0', platform: 'web' })
        expect(url.searchParams.has('w_rid')).toBe(false)
        if (denied) return Response.json({ code: -403, message: '无访问权限', data: null })
        if (switchOnPage) actor = 606
        const medias = folder === '20505' ? [favorite(second, 1700000500), favorite(first, 1700000100),
          { id: 45, title: 'AV favorite', intro: 'Favorite list description', type: 2, attr: 0, fav_time: 1700000150 }]
          : page === '1' ? [favorite(first, 1700000300)] : [favorite(third, 1700000200)]
        return result({ info: { id: Number(folder), mid: wrongOwner ? 606 : 505, media_count: 2 }, medias,
          has_more: folder === '10505' && page === '1' })
      }
      case '/x/web-interface/history/cursor':
        expect(Object.fromEntries(url.searchParams)).toEqual({ ps: '10', type: 'archive' })
        return result({ list: [{ title: 'Legacy watched', view_at: 1700000100, history: { business: 'archive', oid: 45 } },
          { title: 'Modern watched', view_at: 1700000200, history: { business: 'archive', oid: 46, bvid: first } }] })
      case '/x/web-interface/view': {
        const aid = url.searchParams.get('aid')
        const id = url.searchParams.get('bvid')
        if (aid !== null) {
          expect(aid).toBe('45')
          return result({ aid: foreignDetail ? 46 : 45, bvid: foreignDetail ? 'BV1xx411c7UJ' : 'BV1xx411c7Un',
            title: 'AV native detail', desc: 'AV provider description' })
        }
        expect([first, second, third]).toContain(id)
        return result({ aid: id === first ? 2 : id === second ? 97 : 115, bvid: id, title: `Detail ${id}`, desc: `Provider description ${id}`, rights: {} })
      }
      default: throw new Error(`Unexpected Bilibili endpoint ${url.pathname}`)
    }
  }
  runtime.work.mockImplementation(async (request) => {
    if (!request || typeof request !== 'object' || !('operation' in request)) throw new Error('Missing worker operation')
    const selected = request.operation === 'F6' ? command : request.operation === 'detail' ? source.detail?.command : undefined
    if (!selected) throw new Error('Unexpected worker command')
    const input = 'input' in request && typeof request.input === 'string' ? request.input : undefined
    const page = feedPageFixture({ goto: async () => {},
      evaluate: async <T>(code: string | ((...args: never[]) => unknown), ...args: unknown[]): Promise<T> => {
        const value: unknown = runInNewContext(buildEvaluateExpression(code, args), {
          location: new URL('https://www.bilibili.com'), fetch: browserFetch, URL, AbortController, AbortSignal,
        })
        return await value as T
      },
    })
    try {
      return await runFeedCommand(source, selected, page, 10, 100000, input, {
        signal: new AbortController().signal, timeoutMs: 5000,
      })
    } catch (error) {
      if (error instanceof FeedAuthRequiredError) return { status: 'auth-required' }
      return { status: 'unavailable' }
    }
  })
  const feeds = new DesktopFeedBrowser(() => undefined, { timeoutMs: 5000, maxReads: 2, maxItems: 10, maxBytes: 100000 })
  const owner = Object.assign(new EventEmitter(), { isDestroyed: () => false }) as WebContents
  const signal = new AbortController().signal
  try {
    const key = await feeds.accountKey(source.id, 'F6', signal)
    expect(key).toMatch(/^[a-f0-9]{64}$/)
    expect(runtime.windows).toHaveLength(0)
    expect(await feeds.collectForHost(source.id, 'F6', undefined, signal, key ?? undefined))
      .toMatchObject({ status: 'ok', items: [{ id: second }, { id: first }, { id: third }, { id: 'av45' }] })
    expect(await feeds.collectForHost(source.id, 'F6', 'history', signal, key ?? undefined))
      .toMatchObject({ status: 'ok', items: [{ id: 'https://www.bilibili.com/video/av45' }, { id: first }] })
    const snapshot = await feeds.read(owner, source.id, 'F6')
    expect(snapshot).toMatchObject({ status: 'ok', items: [{ id: second }, { id: first }, { id: third }, { id: 'av45' }] })
    if (snapshot.status !== 'ok' || !snapshot.items[0]?.ref) throw new Error('Missing retained favorite')
    const ref = snapshot.items[0].ref
    expect(await feeds.search(owner, { mode: 'collected', source: source.id, flow: 'F6', query: second }))
      .toMatchObject({ status: 'ok', items: [{ ref }] })
    expect(await feeds.readItem(owner, ref)).toMatchObject({ status: 'ok', content: { kind: 'summary', text: `Provider description ${second}` } })
    const av = snapshot.items.find(item => item.id === 'av45')
    const avRef = av?.ref
    if (!avRef) throw new Error('Missing AV favorite reference')
    expect(await feeds.search(owner, { mode: 'collected', source: source.id, flow: 'F6', query: 'AV favorite' }))
      .toMatchObject({ status: 'ok', items: [{ ref: avRef, item: { id: 'av45' } }] })
    const avDetail = await feeds.readItem(owner, avRef)
    expect(avDetail).toMatchObject({ status: 'ok', hit: { ref: avRef, item: { id: 'av45' } },
      content: { kind: 'summary', text: 'AV provider description' } })
    if (avDetail.status !== 'ok') throw new Error('Missing AV favorite detail')
    await expect(JSON.stringify({ item: { id: avDetail.hit.item.id, title: avDetail.hit.item.title, url: avDetail.hit.item.url },
      content: avDetail.content }, null, 2) + '\n')
      .toMatchFileSnapshot(fileURLToPath(new URL('./expected/bilibili-av-description.json', import.meta.url)))
    foreignDetail = true
    expect(await feeds.readItem(owner, avRef)).toMatchObject({ status: 'ok', content: { kind: 'summary', text: 'Favorite list description' } })
    foreignDetail = false
    const history = await feeds.read(owner, source.id, 'F6', 'history')
    if (history.status !== 'ok') throw new Error('Missing history collection')
    const historyRef = history.items.find(item => item.id === 'https://www.bilibili.com/video/av45')?.ref
    if (!historyRef) throw new Error('Missing AV history reference')
    expect(await feeds.readItem(owner, historyRef)).toMatchObject({ status: 'ok', hit: { ref: historyRef,
      item: { id: 'https://www.bilibili.com/video/av45' } }, content: { kind: 'summary', text: 'AV provider description' } })
    wrongRosterOwner = true
    expect(await feeds.collectForHost(source.id, 'F6', undefined, signal, key ?? undefined)).toEqual({ status: 'unavailable' })
    wrongRosterOwner = false
    wrongOwner = true
    expect(await feeds.collectForHost(source.id, 'F6', undefined, signal, key ?? undefined)).toEqual({ status: 'unavailable' })
    wrongOwner = false
    denied = true
    expect(await feeds.collectForHost(source.id, 'F6', undefined, signal, key ?? undefined)).toEqual({ status: 'unavailable' })
    denied = false
    switchOnPage = true
    expect(await feeds.collectForHost(source.id, 'F6', undefined, signal, key ?? undefined)).toEqual({ status: 'auth-required' })
    expect(await feeds.readItem(owner, ref)).toEqual({ status: 'unavailable' })
    expect(await feeds.search(owner, { mode: 'collected', source: source.id, flow: 'F6', query: second }))
      .toMatchObject({ status: 'ok', items: [] })
    authenticated = false
    expect(await feeds.accountKey(source.id, 'F6', signal)).toBeNull()
    const workers = runtime.work.mock.calls.length
    expect(await feeds.collectForHost(source.id, 'F6', undefined, signal)).toEqual({ status: 'auth-required' })
    expect(runtime.work).toHaveBeenCalledTimes(workers)
    expect(runtime.closed).toHaveBeenCalledTimes(workers)
    expect(runtime.terminated).toHaveBeenCalledTimes(workers)
    expect(runtime.windows.every(window => window.isDestroyed())).toBe(true)
    expect(requests.some(url => url.searchParams.get('media_id') === '20505')).toBe(true)
    expect(requests.some(url => url.searchParams.get('media_id') === '10505' && url.searchParams.get('pn') === '2')).toBe(true)
  } finally { await feeds.dispose() }
})
