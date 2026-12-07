/** Seller arrivals use the storefront's own request, seller identity, and newest-first order. */
import { JSDOM } from 'jsdom'
import { expect, it, vi } from 'vitest'
import { buildEvaluateExpression } from '@jackwener/opencli/browser/utils'
import { Context } from '@moonweaveai/cordis'
import { Peer } from '@moonweaveai/cantilune-client-connection'
import FeedController from '@moonweaveai/cantilune-feed-collector'
import { FeedCollection } from '@moonweaveai/cantilune-feed-collector/collection'
import type { DesktopFeedProvider } from '@moonweaveai/cantilune-feed-collector/desktop-provider'
import type { RemoteInvocation } from '@moonweaveai/cantilune-typert-protocol'
import { loadOpenCliCommand, runFeedCommand, openCliFeedDescriptors } from '../../src/feed-adapters.ts'
import { feedPageActorKey, FeedAuthRequiredError, FeedUnavailableError } from '../../src/feed-descriptor.ts'
import { aliExpressSellerArrivals, commerceAccountProviderFeeds } from '../../src/feed-sources/wave6/commerce-account-providers.ts'
import { wave4D20Feeds } from '../../src/feed-sources/wave4/d20.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'

const origin = 'https://www.aliexpress.com'
const store = '1101223747'
const url = `${origin}/store/${store}/pages/all-items.html?shop_sortType=new_desc`
const api = 'https://acs.aliexpress.com/h5/mtop.ae.shop.search.product.group/1.0/'
const request = { sellerId: '229420733', storeNumber: store, platform: 'pc', sortType: 'new_desc', currentPage: 1,
  pageSize: 40, productGroupId: '', searchText: '', filterType: '' }
const product = { id: '1005006608356666', subject: 'Newest product', pcDetailUrl: '//www.aliexpress.com/item/1005006608356666.html?spm=tracking' }

function response(input: object = request, payload: unknown = { ret: ['SUCCESS::success'], data: { data: [product], totalPage: 2, totalCount: 56 } }) {
  return { url: api, captureComplete: true, responseStatus: 200,
    requestBodyPreview: new URLSearchParams({ data: JSON.stringify(input) }).toString(),
    responsePreview: `mtopjsonp1(${JSON.stringify(payload)})` }
}

function browser(entries: readonly unknown[], options: { url?: string; config?: unknown } = {}) {
  let dom: JSDOM | undefined
  const goto = vi.fn(async (target: string) => {
    dom?.window.close()
    dom = new JSDOM('', { url: options.url ?? target, runScripts: 'outside-only' })
    Reflect.set(dom.window, 'pageConfig', options.config ?? { storeId: '2498059', ownerMemberId: '229420733' })
    dom.window.document.cookie = 'xman_us_f=x_user=a|b|c|d|42042; Path=/'
    dom.window.document.cookie = 'xman_us_t=sign=y; Path=/'
  })
  const page = feedPageFixture({ goto,
    evaluate: async (script: string | ((...args: never[]) => unknown), ...args: unknown[]) => dom?.window
      .eval(buildEvaluateExpression(script, args)),
    startNetworkCapture: async (path: string) => { expect(path).toBe(new URL(api).pathname); return true },
    readNetworkCapture: async () => entries, wait: async () => {},
  })
  return { page, goto, close: () => dom?.window.close() }
}

async function read(current: ReturnType<typeof browser>, selection: string = store) {
  if (aliExpressSellerArrivals.driver !== 'local') throw new Error('Expected local seller reader')
  return aliExpressSellerArrivals.read({ page: current.page, args: { store: selection }, fetch })
}

it('reuses the ordinary AliExpress browser account and reads the native first newest-product page', async () => {
  expect(commerceAccountProviderFeeds[0]?.commands.F5).toBe(aliExpressSellerArrivals)
  expect(openCliFeedDescriptors.find(source => source.sourceName === 'AliExpress')?.commands.F5).toBe(aliExpressSellerArrivals)
  expect(aliExpressSellerArrivals.authPage).toBe(wave4D20Feeds[0]?.commands.F6?.authPage)
  expect(aliExpressSellerArrivals.authentication).toBe('required')
  await expect(loadOpenCliCommand(aliExpressSellerArrivals)).resolves.toMatchObject({
    access: 'read', browser: true, args: [{ name: 'store', required: true }], localRead: aliExpressSellerArrivals.read,
  })
  const current = browser([response()])
  try {
    await expect(read(current, origin + '/store/' + store)).resolves.toEqual([{
      id: product.id, title: product.subject, url: origin + '/item/' + product.id + '.html',
      summary: `AliExpress · Store ${store} · New arrivals`,
    }])
    expect(current.goto.mock.calls).toEqual([[url], [wave4D20Feeds[0]?.commands.F6?.authPage?.url]])
  } finally { current.close() }
})

it('passes the real worker command account fence and retains the same native product for search/read', async () => {
  const current = browser([response()])
  const source = openCliFeedDescriptors.find(source => source.sourceName === 'AliExpress')!
  const command = source.commands.F5!
  const account = command.authPage!
  const controller = new AbortController()
  try {
    await current.goto(account.url)
    const key = await feedPageActorKey(source.id, account, current.page)
    if (!key) throw new Error('Expected signed-in account')
    const items = await runFeedCommand(source, command, current.page, 40, 4096, store,
      { signal: controller.signal, timeoutMs: 5000, accountKey: key })
    const collection = new FeedCollection(4096)
    const retained = collection.retain(source.id, 'F5', store, { status: 'ok', fetchedAt: '2026-11-07T00:00:00.000Z', items: [...items] }, key)
    const visible = collection.snapshots()
    const ref = retained.items[0]?.ref
    if (!ref) throw new Error('Expected retained product reference')
    expect(collection.search({ mode: 'collected', query: 'Newest', source: source.id }, visible))
      .toMatchObject({ status: 'ok', items: [{ ref, item: { id: product.id } }] })
    expect(collection.readItem(ref, visible)).toMatchObject({ status: 'ok', hit: { ref, item: { id: product.id } },
      content: { kind: 'summary', text: `AliExpress · Store ${store} · New arrivals` } })
    await expect(runFeedCommand(source, command, current.page, 40, 4096, store,
      { signal: controller.signal, timeoutMs: 5000, accountKey: 'wrong-account' })).rejects.toBeInstanceOf(FeedAuthRequiredError)
  } finally { current.close() }
})

it('uses the ordinary Desktop account through Host when no AliExpress issuer application is configured', async () => {
  const current = browser([response()])
  const source = openCliFeedDescriptors.find(source => source.sourceName === 'AliExpress')!
  const command = source.commands.F5!
  const ctx = new Context()
  const peer = new Peer(ctx, { principal: { kind: 'owner' } })
  const signal = new AbortController().signal
  const invocation: RemoteInvocation = {
    peer, request: { namespace: 'feeds', method: 'readInput', args: {} },
    service: 'feedController', signal, uplink: async function* () {},
  }
  const read = vi.fn<DesktopFeedProvider['read']>(async (selected, flow, input, cancellation, key) => {
    expect([selected, flow, input]).toEqual([source.id, 'F5', store])
    if (!key) throw new Error('Expected a browser account fence')
    const items = await runFeedCommand(source, command, current.page, 40, 4096, input,
      { signal: cancellation ?? signal, timeoutMs: 5000, accountKey: key })
    return { status: 'ok', items: [...items], fetchedAt: '2026-11-07T00:00:00.000Z' }
  })
  ctx.provide('desktopFeedProvider', {
    catalog: () => [{ id: source.id, flows: ['F5'], inputFlows: { F5: 'account' }, autoFlows: ['F5'], loginFlows: ['F5'],
      canConnect: true, nativeDetail: false, nativeSearch: false }],
    accountKey: async () => {
      await current.goto(command.authPage!.url)
      return feedPageActorKey(source.id, command.authPage!, current.page)
    },
    read, search: async () => ({ status: 'unavailable' }), readItem: async () => ({ status: 'unavailable' }),
  })
  try {
    const host = new FeedController(ctx.extend({ invocation }), FeedController.Config({}))
    const result = await host.readInput(source.id, 'F5', store)
    expect(result).toMatchObject({ status: 'ok', items: [{ id: product.id, title: product.subject }] })
    if (result.status !== 'ok' || !result.items[0]?.ref) throw new Error('Expected retained seller item')
    expect(read).toHaveBeenCalledTimes(1)
    expect(await host.search({ mode: 'collected', query: 'Newest', source: source.id }))
      .toMatchObject({ status: 'ok', items: [{ ref: result.items[0].ref, item: { id: product.id } }] })
    expect(await host.readItem(result.items[0].ref)).toMatchObject({ status: 'ok', hit: { item: { id: product.id } },
      content: { kind: 'summary', text: `AliExpress · Store ${store} · New arrivals` } })
  } finally { current.close(); await peer.dispose(); await ctx.fiber.dispose() }
})

it('accepts the internal store number only when the selected document identifies it', async () => {
  const current = browser([response({ ...request, storeNumber: '2498059' })])
  try { await expect(read(current)).resolves.toHaveLength(1) }
  finally { current.close() }
})

it.each([
  { sellerId: '999' }, { storeNumber: '999' }, { sortType: 'bestmatch_sort' }, { currentPage: 2 },
  { searchText: 'other' }, { productGroupId: 'restricted' }, { filterType: 'sale' },
])('rejects a captured response from another storefront selection: %j', async (other) => {
  const current = browser([response({ ...request, ...other })])
  try { await expect(read(current)).rejects.toThrow('no recognizable platform response') }
  finally { current.close() }
})

it.each([
  { ...product, id: '1005006608356667' },
  { ...product, pcDetailUrl: 'https://other.example/item/' + product.id + '.html' },
  { ...product, subject: '' },
])('rejects a product whose native identity or title is missing: %j', async (item) => {
  const current = browser([response(request, { ret: ['SUCCESS'], data: { data: [item] } })])
  try { await expect(read(current)).rejects.toBeInstanceOf(FeedUnavailableError) }
  finally { current.close() }
})

it('does not report empty/error responses as collected arrivals', async () => {
  for (const payload of [{ ret: ['SUCCESS'], data: { data: [], totalCount: 0 } }, { ret: ['FAIL_BIZ_ERROR'] }]) {
    const current = browser([response(request, payload)])
    try { await expect(read(current)).rejects.toBeInstanceOf(FeedUnavailableError) }
    finally { current.close() }
  }
})

it('classifies the native login redirect and expired account response as authentication failures', async () => {
  const redirected = browser([], { url: origin + '/p/ug-login-page/login.html' })
  const expired = browser([response(request, { ret: ['FAIL_SYS_NEED_LOGIN'] })])
  try {
    await expect(read(redirected)).rejects.toBeInstanceOf(FeedAuthRequiredError)
    await expect(read(expired)).rejects.toBeInstanceOf(FeedAuthRequiredError)
  } finally { redirected.close(); expired.close() }
})

it('rejects missing store ownership evidence and a redirected provider document', async () => {
  const missing = browser([response()], { config: {} })
  const other = browser([response()], { url: origin + '/store/999/pages/all-items.html?shop_sortType=new_desc' })
  try {
    await expect(read(missing)).rejects.toBeInstanceOf(FeedUnavailableError)
    await expect(read(other)).rejects.toThrow('opened a different page')
  } finally { missing.close(); other.close() }
})
