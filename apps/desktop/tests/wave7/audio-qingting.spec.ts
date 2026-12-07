/** Captured public native program pages combined with synthetic current-account saved membership. */
import { readFileSync } from 'node:fs'
import { createContext, runInContext } from 'node:vm'
import { buildEvaluateExpression } from '@jackwener/opencli/browser/utils'
import { Context } from '@moonweaveai/cordis'
import { Peer } from '@moonweaveai/cantilune-client-connection'
import FeedController from '@moonweaveai/cantilune-feed-collector'
import type { DesktopFeedProvider } from '@moonweaveai/cantilune-feed-collector/desktop-provider'
import type { RemoteInvocation } from '@moonweaveai/cantilune-typert-protocol'
import { afterEach, expect, it, vi } from 'vitest'
import { FeedAuthRequiredError, FeedUnavailableError, feedPageActorKey } from '../../src/feed-descriptor.ts'
import { openCliFeedDescriptors, runFeedCommand } from '../../src/feed-adapters.ts'
import { qingtingSubscribedAlbumFeed } from '../../src/feed-sources/wave7/audio-qingting.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'
import { createSessionFetch } from '../../src/feed-session-fetch.ts'

const command = qingtingSubscribedAlbumFeed.commands.F2
if (!command || command.driver !== 'local' || !command.authPage) throw new Error('Missing Qingting subscribed-album reader')
const read = command.read, auth = command.authPage
const input = 'https://www.qtfm.cn/channels/214349/'
const captured: unknown = JSON.parse(readFileSync(new URL('./fixtures/qingting-subscribed-program-page.json', import.meta.url), 'utf8'))
const detail: unknown = JSON.parse(readFileSync(new URL('./fixtures/qingting-subscribed-program-detail.json', import.meta.url), 'utf8'))
function browser() {
  let actor: string | null = 'fixture-current-qingting-account'
  let member = true, afterPrograms: (() => void) | undefined, programPage = captured
  let programGate: ((signal: AbortSignal | undefined) => Promise<void>) | undefined
  const calls: { url: URL; body: string }[] = []
  const fetcher = vi.fn<typeof fetch>(async (target, init) => {
    const url = new URL(target instanceof Request ? target.url : target)
    const body = init?.body
    if (body != null && typeof body !== 'string' && !(body instanceof Uint8Array)) throw new Error('Unexpected fixture body')
    calls.push({ url, body: body instanceof Uint8Array ? new TextDecoder().decode(body) : body ?? '' })
    if (url.origin === 'https://user.qtfm.cn' && url.pathname === '/u2/api/v4/user/check_mobile_bind') {
      return Response.json(actor ? { errorno: 0, data: { mobile_binded: true } } : { errorno: 10010 })
    }
    if (url.origin === 'https://webbff.qtfm.cn' && url.pathname === '/www/favchannel') {
      expect(url.searchParams.get('access_token')).toBe('fixture-token')
      return Response.json({ favProgram: member ? [{ id: 214349, name: '故事FM' }] : [], favRadio: [] })
    }
    if (url.origin === 'https://webbff.qtfm.cn' && url.pathname === '/www') { afterPrograms?.(); await programGate?.(init?.signal ?? undefined); return Response.json(programPage) }
    if (url.href === 'https://www.qtfm.cn/channels/214349/programs/35363629/') {
      return new Response(`<script>window.__initStores=${JSON.stringify(detail)}</script>`)
    }
    throw new Error(`Unexpected fixture endpoint ${url.origin}${url.pathname}`)
  })
  let location = new URL('https://www.qtfm.cn/user/')
  const document = createContext({
    location, fetch: fetcher, URL, URLSearchParams, AbortController, AbortSignal, Uint8Array,
    localStorage: { getItem: (key: string) => actor
      ? JSON.stringify({ value: key === 'uat' ? actor : 'fixture-token', expire: 9999999999 }) : null },
  })
  const page = feedPageFixture({
    goto: async (url: string) => { location = new URL(url); Reflect.set(document, 'location', location) },
    evaluate: async (fn: Parameters<typeof buildEvaluateExpression>[0], ...args: unknown[]) => {
      const value: unknown = runInContext(buildEvaluateExpression(fn, args), document)
      return value
    },
  })
  return { page, fetcher, calls, setActor: (value: string | null) => { actor = value }, setMember: (value: boolean) => { member = value },
    afterPrograms: (value: () => void) => { afterPrograms = value },
    pausePrograms: (value: (signal: AbortSignal | undefined) => Promise<void>) => { programGate = value },
    activeRequests: () => Object.getOwnPropertyNames(document).filter(key => key.startsWith('canti-feed-')), setPrograms: (value: unknown) => { programPage = value } }
}
afterEach(() => vi.unstubAllGlobals())

it('reads the native selected subscribed album page with every original program identity, timestamp and sequence order', async () => {
  const f = browser()
  const items: unknown = await read({ page: f.page, actor: 'fixture-current-qingting-account', args: { album: input }, fetch: f.fetcher, sessionFetch: f.fetcher })
  expect(items).toHaveLength(30)
  if (!Array.isArray(items)) throw new Error('Expected native program page')
  expect(items[0]).toMatchInlineSnapshot(`
    {
      "id": "35363629",
      "publishedAt": "2026-11-04T12:28:02.000Z",
      "summary": "故事FM
    2026-11-04 20:28:02
    2466 秒",
      "title": "女儿跪下来求我别报警，多年后我才知道原因",
      "url": "https://www.qtfm.cn/channels/214349/programs/35363629/",
    }
  `)
  expect(items.at(-1)).toMatchObject({ id: '33214572' })
  expect(f.calls.map(row => row.url.pathname)).toEqual(['/www/favchannel', '/www', '/www/favchannel'])
  expect(JSON.parse(f.calls[1]!.body)).toEqual({ query: '{channelPage(cid:214349,page:1,order:"asc",qtId:"fixture-current-qingting-account"){album plist}}' })
})

it('rejects non-membership and changes to membership or the browser account while a selected page is read', async () => {
  const context = (f: ReturnType<typeof browser>) => ({ page: f.page, actor: 'fixture-current-qingting-account', args: { album: input }, fetch: f.fetcher, sessionFetch: f.fetcher })
  const absent = browser(); absent.setMember(false)
  await expect(read(context(absent))).rejects.toBeInstanceOf(FeedUnavailableError)
  expect(absent.calls).toHaveLength(1)
  const unfollowed = browser(); unfollowed.afterPrograms(() => { unfollowed.setMember(false) })
  await expect(read(context(unfollowed))).rejects.toBeInstanceOf(FeedUnavailableError)
  const swapped = browser(); swapped.afterPrograms(() => { swapped.setActor('different-account') })
  await expect(read(context(swapped))).rejects.toBeInstanceOf(FeedAuthRequiredError)
  const invalid = browser(); invalid.setPrograms({ data: { channelPage: { album: { id: 99 }, plist: [] } } })
  await expect(read(context(invalid))).rejects.toBeInstanceOf(FeedUnavailableError)
})

it('runs the merged subscribed album through normal Host collection, exact-ref search/read and account fencing', async () => {
  const f = browser(), source = openCliFeedDescriptors.find(value => value.sourceName === '蜻蜓FM')
  const selected = source?.commands.F2
  if (!source || !selected?.authPage || !source.detail) throw new Error('Missing merged Qingting subscription command')
  const provider: DesktopFeedProvider = {
    catalog: () => [{ id: source.id, flows: ['F2', 'F6'], inputFlows: { F2: 'url' }, loginFlows: ['F2', 'F6'], canConnect: true, nativeDetail: true }],
    accountKey: async () => feedPageActorKey(source.id, auth, f.page),
    read: async (_id, flow, resource, signal, key) => {
      expect(flow).toBe('F2')
      if (!key) throw new Error('Expected the verified Qingting account key')
      const items = await runFeedCommand(source, selected, f.page, 100, 1048576, resource,
        { signal: signal ?? new AbortController().signal, timeoutMs: 2000, accountKey: key })
      return { status: 'ok', items: [...items], fetchedAt: '2026-11-07T12:00:00Z' }
    },
    search: async () => ({ status: 'unavailable' }),
    readItem: async (_id, _flow, item) => {
      const items = await runFeedCommand(source, source.detail!.command, null, 1, 1048576, item.url)
      return { status: 'ok', items: [...items], fetchedAt: '2026-11-07T12:00:00Z' }
    },
  }
  const ctx = new Context(), peer = new Peer(ctx, { principal: { kind: 'owner' } })
  ctx.provide('desktopFeedProvider', provider)
  const invocation: RemoteInvocation = { peer, request: { namespace: 'feeds', method: 'read', args: {} },
    service: 'feedController', signal: new AbortController().signal, uplink: async function* () {} }
  vi.stubGlobal('fetch', f.fetcher)
  try {
    const feeds = new FeedController(ctx.extend({ invocation }), FeedController.Config({}))
    const result = await feeds.readInput(source.id, 'F2', input)
    expect(result).toMatchObject({ status: 'ok' })
    if (result.status !== 'ok' || !result.items[0]?.ref) throw new Error('Missing native subscribed program ref')
    expect(result.items.map(row => row.id)).toHaveLength(30)
    const first = result.items[0], ref = first.ref
    if (!ref) throw new Error('Missing first native program ref')
    expect(await feeds.search({ source: source.id, flow: 'F2', mode: 'collected', query: first.title }))
      .toMatchObject({ status: 'ok', items: [{ ref, item: { id: '35363629' } }] })
    expect(await feeds.readItem(ref)).toMatchObject({ status: 'ok', hit: { ref, item: { id: '35363629' } } })
    expect(f.calls.some(row => row.url.pathname === '/channels/214349/programs/35363629/')).toBe(true)
    f.setActor(null)
    expect(await feeds.readItem(ref)).toEqual({ status: 'unavailable' })
    expect(await feeds.search({ source: source.id, flow: 'F2', mode: 'collected', query: first.title })).toMatchObject({ status: 'ok', items: [] })
  } finally { await peer.dispose(); await ctx.fiber.dispose() }
})

it('cancels an in-flight native program response and releases its page controller without publishing a partial result', async () => {
  const f = browser(), cancellation = new AbortController()
  let aborted = false
  f.pausePrograms(signal => new Promise<void>((_resolve, reject) => {
    if (!signal) throw new Error('Expected guarded native cancellation')
    signal.addEventListener('abort', () => { aborted = true; reject(new Error('Fixture request cancelled')) }, { once: true })
  }))
  const sessionFetch = createSessionFetch(f.page, ['https://webbff.qtfm.cn'], 3, 1048576, 2000, cancellation.signal)
  const reading = read({ page: f.page, actor: 'fixture-current-qingting-account', args: { album: input }, fetch: f.fetcher, sessionFetch })
  const rejected = expect(reading).rejects.toThrow()
  await vi.waitFor(() => { expect(f.calls.some(row => row.url.pathname === '/www')).toBe(true) })
  cancellation.abort()
  await rejected
  await vi.waitFor(() => { expect(aborted).toBe(true); expect(f.activeRequests()).toEqual([]) })
  expect(f.calls.filter(row => row.url.pathname === '/www/favchannel')).toHaveLength(1)
})
