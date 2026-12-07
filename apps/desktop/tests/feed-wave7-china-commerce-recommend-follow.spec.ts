/** Native follow membership and newest-product reads retain the same account and product identity. */
import { JSDOM } from 'jsdom'
import { expect, it, vi } from 'vitest'
import { buildEvaluateExpression } from '@jackwener/opencli/browser/utils'
import { FeedCollection } from '@moonweaveai/cantilune-feed-collector/collection'
import { Context } from '@moonweaveai/cordis'
import { Peer } from '@moonweaveai/cantilune-client-connection'
import FeedController from '@moonweaveai/cantilune-feed-collector'
import type { DesktopFeedProvider } from '@moonweaveai/cantilune-feed-collector/desktop-provider'
import type { RemoteInvocation } from '@moonweaveai/cantilune-typert-protocol'
import { loadOpenCliCommand, openCliFeedDescriptors, runFeedCommand } from '../src/feed-adapters.ts'
import { feedPageActorKey, FeedAuthRequiredError, FeedUnavailableError } from '../src/feed-descriptor.ts'
import { aliExpressFollowedStoreUpdates, aliExpressHomeRecommendations, chinaCommerceRecommendFollowFeeds } from '../src/feed-sources/wave7/china-commerce-recommend-follow.ts'
import { feedPageFixture } from './feed-page-fixture.ts'

const origin = 'https://www.aliexpress.com'
const store = '1101223747'
const api = 'https://acs.aliexpress.com/h5/mtop.ae.shop.search.product.group/1.0/'
const product = { id: '1005006608356666', subject: 'Newest product', pcDetailUrl: '//www.aliexpress.com/item/1005006608356666.html' }
const nativeRequest = { sellerId: '229420733', storeNumber: store, platform: 'pc', sortType: 'new_desc', currentPage: 1,
  pageSize: 40, productGroupId: '', searchText: '', filterType: '' }
const recommendationApi = 'https://recom-acs.aliexpress.com/h5/mtop.relationrecommend.aliexpressrecommend.recommend/1.0/'
const recommendationParams = { buyerAliId: '', memberSeq: '', alimid: '', platform: 'pc', page: 1, pageSize: 60, scenario: 'affPcJustForYou' }
const recommendationProduct = { productId: product.id, title: { displayTitle: product.subject }, productDetailUrl: product.pcDetailUrl }

interface BrowserOptions {
  followed?: boolean
  seller?: string
  shop?: string
  actor?: string
  unknownHeader?: boolean
  updateActor?: string
  serverActor?: string
  profileLoggedOut?: boolean
  request?: object
  recommendation?: { params?: object; payload?: unknown }
}

function browser(options: BrowserOptions = {}) {
  let dom: JSDOM | undefined
  let activeActor = options.actor ?? '42042'
  const goto = vi.fn(async (target: string) => {
    dom?.window.close()
    dom = new JSDOM('<div data-modulename="pcShopHead"><button></button></div>', { url: target, runScripts: 'outside-only' })
    Reflect.set(dom.window, 'pageConfig', { storeId: '2498059', ownerMemberId: '229420733' })
    Reflect.set(dom.window, 'runParams', { _pageName_: 'affHome' })
    Reflect.set(dom.window, '_dida_config_', { pageName: 'an-account', pageVersion: '106caa4cbe72523855928e514237a62a',
      needLogin: true, data: { timeZone: 'GMT+0000' } })
    if (target.includes('/pages/all-items.html') && options.updateActor) activeActor = options.updateActor
    dom.window.document.cookie = `xman_us_f=x_user=a|b|c|d|${activeActor}; Path=/`
    dom.window.document.cookie = `xman_us_t=sign=${activeActor ? 'y' : 'n'}; Path=/`
    Reflect.set(dom.window, 'fetch', async (target: string) => {
      expect(new URL(target).pathname).toBe('/fn/an-account/index')
      expect(new URL(target).searchParams.get('needLogin')).toBe('true')
      if (options.profileLoggedOut) return new Response(JSON.stringify({ success: false, errorMessage: 'NOT_LOGIN', data: { errorCode: 401 } }))
      return new Response(JSON.stringify({ success: true, data: { data: {
        info_1888: { type: 'info', fields: { info: { userId: options.serverActor ?? activeActor } } },
      }, hierarchy: { root: 'root', structure: { root: ['info_1888'] } } } }))
    })
    if (!options.unknownHeader) {
      const button = dom.window.document.querySelector('button')!
      Reflect.set(button, '__reactFiber$nativeHeader', { memoizedProps: { isLogin: true,
        shopInfo: { sellerId: options.seller ?? '229420733', shopId: options.shop ?? '2498059', isFollowed: options.followed ?? true } } })
    }
  })
  const page = feedPageFixture({ goto, wait: async () => {},
    evaluate: async (script: string | ((...args: never[]) => unknown), ...args: unknown[]) =>
      dom?.window.eval(buildEvaluateExpression(script, args)),
    startNetworkCapture: async () => true,
    readNetworkCapture: async () => [options.recommendation ? {
      url: recommendationApi, captureComplete: true, responseStatus: 200,
      requestBodyPreview: new URLSearchParams({ data: JSON.stringify({ appId: 668,
        params: JSON.stringify(options.recommendation.params ?? recommendationParams) }) }).toString(),
      responsePreview: JSON.stringify(options.recommendation.payload ?? { ret: ['SUCCESS'],
        data: { result: [{ mods: { listItems: [recommendationProduct] } }] } }),
    } : { url: api, captureComplete: true, responseStatus: 200,
      requestBodyPreview: new URLSearchParams({ data: JSON.stringify(options.request ?? nativeRequest) }).toString(),
      responsePreview: `mtopjsonp1(${JSON.stringify({ ret: ['SUCCESS'], data: { data: [product] } })})` }],
  })
  return { page, goto, close: () => dom?.window.close() }
}

it('loads the ordinary browser reader and retains selected followed-store product updates for search and read', async () => {
  const source = openCliFeedDescriptors.find(value => value.sourceName === 'AliExpress')!
  const command = aliExpressFollowedStoreUpdates
  expect(source.commands.F2).toBe(command)
  expect(chinaCommerceRecommendFollowFeeds[0]?.commands.F2).toBe(command)
  await expect(loadOpenCliCommand(command)).resolves.toMatchObject({ access: 'read', browser: true })
  const current = browser()
  try {
    const account = command.authPage
    await current.goto(account.url)
    const key = await feedPageActorKey(source.id, account, current.page)
    if (!key) throw new Error('Expected browser actor')
    const items = await runFeedCommand(source, command, current.page, 40, 4096, store,
      { signal: new AbortController().signal, timeoutMs: 5000, accountKey: key })
    expect(items).toEqual([{ id: product.id, title: product.subject, url: origin + '/item/' + product.id + '.html',
      summary: `AliExpress · Followed store ${store} · New arrivals` }])
    const collection = new FeedCollection(4096)
    const retained = collection.retain(source.id, 'F2', store, { status: 'ok', fetchedAt: '2026-11-07T00:00:00.000Z', items: [...items] }, key)
    const ref = retained.items[0]!.ref!
    const visible = collection.snapshots()
    const search = collection.search({ mode: 'collected', query: 'Newest', source: source.id }, visible)
    const detail = collection.readItem(ref, visible)
    expect(search).toMatchObject({ status: 'ok', items: [{ ref, item: { id: product.id } }] })
    expect(detail).toMatchObject({ status: 'ok', hit: { ref, item: { id: product.id } },
      content: { kind: 'summary', text: `AliExpress · Followed store ${store} · New arrivals` } })
    expect({ items: items.map(item => ({ id: item.id, title: item.title, summary: item.summary })),
      searchStatus: search.status, readStatus: detail.status, body: detail.status === 'ok' ? detail.content : undefined }).toMatchSnapshot()
  } finally { current.close() }
})

it.each([{ followed: false }, { seller: '999' }, { shop: '999' }, { unknownHeader: true }])('rejects absent or foreign native membership: %j', async (options) => {
  const current = browser(options)
  try {
    await expect(aliExpressFollowedStoreUpdates.read({ page: current.page, args: { store }, actor: '42042', fetch }))
      .rejects.toBeInstanceOf(FeedUnavailableError)
    expect(current.goto.mock.calls.some(([url]) => url.includes('/pages/all-items.html'))).toBe(false)
  } finally { current.close() }
})

it('rejects a changed native browser actor before fetching followed products', async () => {
  const current = browser({ actor: '999' })
  try {
    await expect(aliExpressFollowedStoreUpdates.read({ page: current.page, args: { store }, actor: '42042', fetch }))
      .rejects.toBeInstanceOf(FeedAuthRequiredError)
  } finally { current.close() }
})

it('does not retain products when the browser account changes during the product read', async () => {
  const current = browser({ updateActor: '999' })
  const source = openCliFeedDescriptors.find(value => value.sourceName === 'AliExpress')!
  const command = aliExpressFollowedStoreUpdates
  try {
    await current.goto(command.authPage.url)
    const key = await feedPageActorKey(source.id, command.authPage, current.page)
    if (!key) throw new Error('Expected browser actor')
    await expect(runFeedCommand(source, command, current.page, 40, 4096, store,
      { signal: new AbortController().signal, timeoutMs: 5000, accountKey: key })).rejects.toBeInstanceOf(FeedAuthRequiredError)
  } finally { current.close() }
})

it('rejects stale sign-in cookies when the native account server reports a logged-out session', async () => {
  const current = browser({ profileLoggedOut: true })
  const source = openCliFeedDescriptors.find(value => value.sourceName === 'AliExpress')!
  try {
    await expect(runFeedCommand(source, aliExpressFollowedStoreUpdates, current.page, 40, 4096, store,
      { signal: new AbortController().signal, timeoutMs: 5000, accountKey: '0'.repeat(64) })).rejects.toBeInstanceOf(FeedAuthRequiredError)
    expect(current.goto.mock.calls.some(([url]) => url.includes('/store/'))).toBe(false)
  } finally { current.close() }
})

it('rejects a native server actor that disagrees with the storefront cookie actor', async () => {
  const current = browser({ serverActor: '999' })
  const source = openCliFeedDescriptors.find(value => value.sourceName === 'AliExpress')!
  const command = aliExpressFollowedStoreUpdates
  try {
    await current.goto(command.authPage.url)
    const key = await feedPageActorKey(source.id, command.authPage, current.page)
    if (!key) throw new Error('Expected native server actor')
    await expect(runFeedCommand(source, command, current.page, 40, 4096, store,
      { signal: new AbortController().signal, timeoutMs: 5000, accountKey: key })).rejects.toBeInstanceOf(FeedAuthRequiredError)
  } finally { current.close() }
})

it('rejects non-newest or foreign seller captures through the existing product producer', async () => {
  const current = browser({ request: { ...nativeRequest, sortType: 'bestmatch_sort' } })
  try {
    await expect(aliExpressFollowedStoreUpdates.read({ page: current.page, args: { store }, actor: '42042', fetch }))
      .rejects.toThrow('no recognizable platform response')
  } finally { current.close() }
})

it('reads the native More to love first page in the signed-out browser', async () => {
  const current = browser({ actor: '', recommendation: {} })
  try {
    const rows = await aliExpressHomeRecommendations.read({ page: current.page, args: {}, actor: '42042', fetch })
    expect(rows).toEqual([{ id: product.id, title: product.subject, url: origin + '/item/' + product.id + '.html', summary: 'AliExpress · More to love' }])
    expect(current.goto.mock.calls).toEqual([['https://best.aliexpress.com/']])
  } finally { current.close() }
})

it('retains the canonical detail identity supplied by the recommendation card for native product aliases', async () => {
  const canonicalId = '3256813214043407'
  const nativeId = '1005013400358159'
  const current = browser({ actor: '', recommendation: { payload: { ret: ['SUCCESS'], data: { result: [{ mods: { listItems: [{
    ...recommendationProduct, productId: nativeId, productDetailUrl: `//www.aliexpress.com/item/${canonicalId}.html`,
    trace: { pdpParams: { pdp_cdi: encodeURIComponent(JSON.stringify({ itemId: canonicalId })) } },
  }] } }] } } } })
  try {
    await expect(aliExpressHomeRecommendations.read({ page: current.page, args: {}, actor: '42042', fetch }))
      .resolves.toMatchObject([{ id: canonicalId, url: origin + `/item/${canonicalId}.html` }])
  } finally { current.close() }
})

it.each([{ page: 2 }, { buyerAliId: '999' }, { memberSeq: '999' }, { alimid: '999' }, { platform: 'msite' },
  { scenario: 'other' }, { pageSize: 30 },
])('rejects recommendation captures outside the exact account and homepage scenario: %j', async (params) => {
  const current = browser({ actor: '', recommendation: { params: { ...recommendationParams, ...params } } })
  try {
    await expect(aliExpressHomeRecommendations.read({ page: current.page, args: {}, actor: '42042', fetch }))
      .rejects.toThrow('no recognizable platform response')
  } finally { current.close() }
})

it('refuses signed-in cookies even if the recommendation request claims to be anonymous', async () => {
  const current = browser({ recommendation: {} })
  try {
    await expect(aliExpressHomeRecommendations.read({ page: current.page, args: {}, fetch }))
      .rejects.toThrow('signed-out browser')
  } finally { current.close() }
})

it.each([{ ret: ['SUCCESS'], data: { result: [{ mods: { listItems: [] } }] } },
  { ret: ['SUCCESS'], data: { result: [{ mods: { listItems: [{ ...recommendationProduct, productId: '1005006608356667' }] } }] } },
  { ret: ['FAIL_SYS_NEED_LOGIN'] },
])('does not accept empty, foreign-product or expired-account recommendation responses', async (payload) => {
  const current = browser({ actor: '', recommendation: { payload } })
  try {
    await expect(aliExpressHomeRecommendations.read({ page: current.page, args: {}, actor: '42042', fetch })).rejects.toThrow()
  } finally { current.close() }
})

it.each(['F1', 'F2'] as const)('passes ordinary Desktop %s through the Host and reads/searches the same retained product', async (flow) => {
  const current = browser(flow === 'F1' ? { actor: '', recommendation: {} } : {})
  const source = openCliFeedDescriptors.find(value => value.sourceName === 'AliExpress')!
  const command = source.commands[flow]!
  const ctx = new Context()
  const peer = new Peer(ctx, { principal: { kind: 'owner' } })
  const signal = new AbortController().signal
  const invocation: RemoteInvocation = { peer, request: { namespace: 'feeds', method: flow === 'F1' ? 'read' : 'readInput', args: {} },
    service: 'feedController', signal, uplink: async function* () {} }
  ctx.provide('desktopFeedProvider', {
    catalog: () => [{ id: source.id, flows: ['F1', 'F2'], inputFlows: { F2: 'account' }, autoFlows: ['F1', 'F2'],
      publicFlows: ['F1'], loginFlows: ['F2'], canConnect: true, nativeDetail: false, nativeSearch: false }],
    accountKey: async () => {
      if (flow === 'F1') return null
      await current.goto(command.authPage!.url)
      return feedPageActorKey(source.id, command.authPage!, current.page)
    },
    read: async (_selected, selectedFlow, input, cancellation, key) => {
      expect(selectedFlow).toBe(flow)
      if (flow === 'F2' && !key) throw new Error('Expected saved browser account')
      const items = await runFeedCommand(source, command, current.page, 60, 4096, input,
        { signal: cancellation ?? signal, timeoutMs: 5000, ...(key ? { accountKey: key } : {}) })
      return { status: 'ok', items: [...items], fetchedAt: '2026-11-07T00:00:00.000Z' }
    },
    search: async () => ({ status: 'unavailable' }), readItem: async () => ({ status: 'unavailable' }),
  } satisfies DesktopFeedProvider)
  try {
    const host = new FeedController(ctx.extend({ invocation }), FeedController.Config({}))
    const result = flow === 'F1' ? await host.read(source.id, flow) : await host.readInput(source.id, flow, store)
    expect(result).toMatchObject({ status: 'ok', items: [{ id: product.id }] })
    if (result.status !== 'ok' || !result.items[0]?.ref) throw new Error('Expected retained native product')
    const ref = result.items[0].ref
    const search = await host.search({ mode: 'collected', query: 'Newest', source: source.id, flow })
    const detail = await host.readItem(ref)
    expect(search).toMatchObject({ status: 'ok', items: [{ ref, item: { id: product.id } }] })
    expect(detail).toMatchObject({ status: 'ok', hit: { ref, item: { id: product.id } }, content: { kind: 'summary' } })
    expect({ flow, item: { id: result.items[0].id, title: result.items[0].title, summary: result.items[0].summary },
      search: search.status, read: detail.status, content: detail.status === 'ok' ? detail.content : undefined }).toMatchSnapshot()
  } finally { current.close(); await peer.dispose(); await ctx.fiber.dispose() }
})
