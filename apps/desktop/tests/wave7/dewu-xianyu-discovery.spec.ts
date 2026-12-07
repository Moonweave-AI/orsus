/** Current native Dewu producer fields; signed-in content is fixture replay, not real-account acceptance. */
import { JSDOM } from 'jsdom'
import { expect, it } from 'vitest'
import { buildEvaluateExpression } from '@jackwener/opencli/browser/utils'
import { Context } from '@moonweaveai/cordis'
import { Peer } from '@moonweaveai/cantilune-client-connection'
import FeedController from '@moonweaveai/cantilune-feed-collector'
import type { DesktopFeedProvider } from '@moonweaveai/cantilune-feed-collector/desktop-provider'
import type { RemoteInvocation } from '@moonweaveai/cantilune-typert-protocol'
import { FeedCollection } from '@moonweaveai/cantilune-feed-collector/collection'
import { runFeedCommand, loadOpenCliCommand, openCliFeedDescriptors } from '../../src/feed-adapters.ts'
import { feedPageActorKey, FeedAuthRequiredError } from '../../src/feed-descriptor.ts'
import { dewuRelatedRecommendations } from '../../src/feed-sources/wave7/dewu-xianyu-discovery.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'

const SITE = 'https://fast.dewu.com'
const PRODUCT = SITE + '/page/productDetail?spuId=27297525&propertyValueId=808965951'
const ACCOUNT = 'https://app.dewu.com/api/v1/h5/index/fire/user-info'
const RELATED = 'https://app.dewu.com/api/v1/h5/commodity/fire/relation-list'
const SIGN = '?sign=0123456789abcdef0123456789abcdef'
const row = { spuId: 27297526, title: 'Related native product', logoUrl: 'https://webimg.dewucdn.com/pro-img/fixture.jpg', price: 7900 }
const registered = openCliFeedDescriptors.find(value => value.sourceName === '得物')!
const command = dewuRelatedRecommendations.commands.F1!
if (command.driver !== 'local' || !command.authPage) throw new Error('Missing native Dewu recommendation command')
const local = command
const viewer = command.authPage

interface BrowserOptions {
  actors?: readonly string[]
  property?: string
  spu?: string
  request?: object
  row?: object
  rows?: readonly object[]
  accountCode?: number
  relatedCode?: number
  signedQuery?: string
  truncated?: boolean
}

function browser(options: BrowserOptions = {}) {
  let dom: JSDOM | undefined
  let filter = ''
  let actorLoad = 0
  let current = ''
  const gotos: string[] = []
  const actorId = () => options.actors?.[Math.min(Math.max(actorLoad - 1, 0), options.actors.length - 1)] ?? '42042'
  const page = feedPageFixture({
    startNetworkCapture: async (value: string) => { filter = value; return true },
    goto: async (url: string) => {
      current = url; gotos.push(url)
      if (url === viewer.url) actorLoad++
      dom?.window.close()
      dom = new JSDOM('<body></body>', { url, runScripts: 'outside-only' })
      const target = new URL(url)
      if (target.searchParams.has('spuId')) {
        const script = dom.window.document.createElement('script')
        script.textContent = '__remixContext.r("routes/page.$pageName", "simpleDetail", ' + JSON.stringify({
          detail: { spuId: Number(options.spu ?? target.searchParams.get('spuId')), title: 'Native selected product', isShow: 1 },
          saleProperties: { list: [{ propertyValueId: Number(options.property ?? '808965951') }] },
          dataFromNodeFetch: { query: { spuId: target.searchParams.get('spuId'), propertyValueId: target.searchParams.get('propertyValueId') } },
        }) + ')'
        dom.window.document.body.append(script)
      }
    },
    readNetworkCapture: async () => {
      const account = filter.includes('user-info')
      const code = account ? options.accountCode ?? 200 : options.relatedCode ?? 200
      return [{ url: (account ? ACCOUNT : RELATED) + (options.signedQuery ?? SIGN), method: 'POST', captureComplete: true,
        responseStatus: 200, responseContentType: 'application/json', responseBodyTruncated: options.truncated ?? false,
        requestBodyTruncated: false, requestBodyPreview: JSON.stringify(account ? {} : options.request ?? {
          spuId: 27297525, ...(new URL(current).searchParams.has('propertyValueId') ? { propertyValueId: 808965951 } : {}), limit: 20, abTests: [{ name: '515_yhj', value: '3' }],
        }), responsePreview: JSON.stringify({ code, status: code, data: account ? { userInfo: { userId: actorId() } }
          : { list: options.rows ?? [options.row ?? row], lastId: 'native-next-page' } }) }]
    },
    evaluate: async (script: string | ((...args: never[]) => unknown), ...args: unknown[]) => {
      if (!dom) throw new Error('Expected provider navigation')
      return dom.window.eval(buildEvaluateExpression(script, args))
    },
    sleep: async () => {},
  })
  return { page, gotos, location: () => current, close: () => dom?.window.close() }
}

async function key(current: ReturnType<typeof browser>) {
  await current.page.goto(viewer.url)
  return feedPageActorKey(dewuRelatedRecommendations.id, viewer, current.page, '42042')
}

it('loads ordinary browser recommendations and retains the same native product for collected search and summary read', async () => {
  expect(registered.commands.F1).toBe(local)
  expect(dewuRelatedRecommendations.browserViewport).toEqual({ width: 400, height: 800 })
  expect(dewuRelatedRecommendations.loginUrl).toBe(SITE + '/page/productDetail?callLogin=1')
  await expect(loadOpenCliCommand(local)).resolves.toMatchObject({ access: 'read', browser: true })
  const current = browser()
  try {
    const accountKey = await key(current)
    if (!accountKey) throw new Error('Expected fixture server actor')
    const items = await runFeedCommand(registered, local, current.page, 20, 8192, PRODUCT,
      { signal: new AbortController().signal, timeoutMs: 5000, accountKey })
    expect(items).toEqual([{ id: String(row.spuId), title: row.title, url: `${SITE}/page/productDetail?spuId=${row.spuId}`,
      summary: '得物 · 相关推荐 · 商品 27297525' }])
    expect(current.gotos.filter(url => url === viewer.url)).toHaveLength(4)
    expect(current.location()).toBe(viewer.url)
    const collection = new FeedCollection(8192)
    const retained = collection.retain(dewuRelatedRecommendations.id, 'F1', PRODUCT,
      { status: 'ok', items: [...items], fetchedAt: '2026-11-07T00:00:00.000Z' }, accountKey)
    const ref = retained.items[0]!.ref!
    const visible = collection.snapshots()
    const search = collection.search({ mode: 'collected', query: 'Related native', source: dewuRelatedRecommendations.id }, visible)
    const detail = collection.readItem(ref, visible)
    expect(search).toMatchObject({ status: 'ok', items: [{ ref, item: { id: String(row.spuId) } }] })
    expect(detail).toMatchObject({ status: 'ok', hit: { ref, item: { id: String(row.spuId) } }, content: { kind: 'summary' } })
    expect({ items, search: search.status, read: detail.status, content: detail.status === 'ok' ? detail.content : undefined }).toMatchSnapshot()
  } finally { current.close() }
})

it.each([
  { actors: ['999'] },
  { actors: ['42042', '999'] },
  { accountCode: 700 },
])('rejects absent or changed server actors around native content: %j', async (options) => {
  const current = browser(options)
  try {
    await expect(local.read({ page: current.page, actor: '42042', args: { product: PRODUCT }, fetch }))
      .rejects.toBeInstanceOf(FeedAuthRequiredError)
  } finally { current.close() }
})

it.each([
  { property: '999' }, { spu: '999' },
  { request: { spuId: 999, propertyValueId: 808965951, limit: 20, abTests: [{ name: '515_yhj', value: '3' }] } },
  { request: { spuId: 27297525, propertyValueId: 999, limit: 20, abTests: [{ name: '515_yhj', value: '3' }] } },
  { relatedCode: 485 }, { truncated: true },
  { rows: Array.from({ length: 21 }, (_, index) => ({ ...row, spuId: row.spuId + index })) },
  { row: { ...row, spuId: 0 } }, { row: { ...row, logoUrl: 'http://untrusted.test/image.jpg' } },
])('rejects mismatched native product/property, foreign requests, challenges and incomplete captures: %j', async (options) => {
  const current = browser(options)
  try {
    await expect(local.read({ page: current.page, actor: '42042', args: { product: PRODUCT }, fetch })).rejects.toThrow()
  } finally { current.close() }
})

it('rejects cookie-only identity and unsigned or extra-query startup captures', async () => {
  const current = browser()
  try {
    await current.page.goto(viewer.url)
    await expect(viewer.verifyActor(current.page)).rejects.toThrow('account response is unavailable')
    expect(viewer.startup!.matchesRequest!(new URL(ACCOUNT), {})).toBe(false)
    expect(viewer.startup!.matchesRequest!(new URL(ACCOUNT + SIGN + '&userId=42042'), {})).toBe(false)
    expect(viewer.startup!.matchesRequest!(new URL(ACCOUNT + SIGN), { userId: '42042' })).toBe(false)
  } finally { current.close() }
})


it('passes the normal Host account and selected-resource path into retained search and same-product summary reads', async () => {
  const current = browser()
  const ctx = new Context()
  const peer = new Peer(ctx, { principal: { kind: 'owner' } })
  const signal = new AbortController().signal
  const source = registered
  const invocation: RemoteInvocation = { peer, request: { namespace: 'feeds', method: 'readInput', args: {} },
    service: 'feedController', signal, uplink: async function* () {} }
  ctx.provide('desktopFeedProvider', {
    catalog: () => [{ id: source.id, flows: ['F1'], inputFlows: { F1: 'url' }, autoFlows: ['F1'],
      publicFlows: [], loginFlows: ['F1'], canConnect: true, nativeDetail: false, nativeSearch: false }],
    accountKey: () => key(current),
    read: async (_selected, flow, input, cancellation, accountKey) => {
      expect(flow).toBe('F1')
      if (!accountKey) throw new Error('Expected fixture server account')
      const items = await runFeedCommand(source, local, current.page, 20, 8192, input,
        { signal: cancellation ?? signal, timeoutMs: 5000, accountKey })
      return { status: 'ok', items: [...items], fetchedAt: '2026-11-07T00:00:00.000Z' }
    },
    search: async () => ({ status: 'unavailable' }), readItem: async () => ({ status: 'unavailable' }),
  } satisfies DesktopFeedProvider)
  try {
    const host = new FeedController(ctx.extend({ invocation }), FeedController.Config({}))
    const read = await host.readInput(source.id, 'F1', PRODUCT)
    expect(read).toMatchObject({ status: 'ok', items: [{ id: String(row.spuId) }] })
    if (read.status !== 'ok' || !read.items[0]?.ref) throw new Error('Expected retained native recommendation')
    const ref = read.items[0].ref
    const search = await host.search({ mode: 'collected', source: source.id, flow: 'F1', query: 'Related native' })
    const detail = await host.readItem(ref)
    expect(search).toMatchObject({ status: 'ok', items: [{ ref, item: { id: String(row.spuId) } }] })
    expect(detail).toMatchObject({ status: 'ok', hit: { ref, item: { id: String(row.spuId) } }, content: { kind: 'summary' } })
    expect({ item: { id: read.items[0].id, title: read.items[0].title, summary: read.items[0].summary },
      search: search.status, read: detail.status, content: detail.status === 'ok' ? detail.content : undefined }).toMatchSnapshot()
  } finally { current.close(); await peer.dispose(); await ctx.fiber.dispose() }
})


it('stops before native startup capture when the normal worker request is already cancelled', async () => {
  const current = browser()
  const controller = new AbortController()
  controller.abort()
  try {
    await expect(runFeedCommand(registered, local, current.page, 20, 8192, PRODUCT,
      { signal: controller.signal, timeoutMs: 5000, accountKey: '0'.repeat(64) })).rejects.toMatchObject({ name: 'AbortError' })
    expect(current.gotos).toEqual([])
  } finally { current.close() }
})


it('uses the native product page without inventing a property when the canonical resource selects only the SPU', async () => {
  const current = browser()
  try {
    await expect(local.read({ page: current.page, actor: '42042', args: { product: PRODUCT.split('&')[0] }, fetch }))
      .resolves.toMatchObject([{ id: String(row.spuId), summary: '得物 · 相关推荐 · 商品 27297525' }])
  } finally { current.close() }
})
