import { expect, it, vi } from 'vitest'
import { runInNewContext } from 'node:vm'
import { FeedCollection } from '@moonweaveai/cantilune-feed-collector/collection'
import { openCliFeedDescriptors, readOpenCliFeed, runFeedCommand } from '../../src/feed-adapters.ts'
import { FeedAuthRequiredError } from '../../src/feed-descriptor.ts'
import { d06PddFeed } from '../../src/feed-sources/wave4/d06-pdd.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'

const origin = 'https://mobile.yangkeduo.com'
const store = '285489347'
const product = { goods_id: '373913035272', goods_name: 'Official product' }

function capture(path: string, response: unknown, body?: object) {
  return {
    url: origin + path, captureComplete: true, responseStatus: 200,
    ...(body && { requestBodyPreview: JSON.stringify(body) }), responsePreview: JSON.stringify(response),
  }
}

function browser(batches: readonly unknown[][], navigate: (url: string) => string = url => url, rawData?: object, actors = ['12345']) {
  let url = `${origin}/personal.html`
  const goto = vi.fn(async (target: string) => { url = navigate(target) })
  const readNetworkCapture = vi.fn(async () => batches[readNetworkCapture.mock.calls.length - 1] ?? [])
  const startNetworkCapture = vi.fn(async () => true)
  let actorRead = 0
  const page = feedPageFixture({ goto, startNetworkCapture, readNetworkCapture, wait: async () => {},
    evaluate: async (script: string | ((arg: unknown) => unknown), args?: unknown) => {
      if (script === 'location.href') return url
      if (rawData && typeof script === 'function' && (url.endsWith('/index.html') || url.includes('/psnl_mall_collection.html?'))) {
        const value: unknown = runInNewContext(`(${script})(args)`, { args, URL, location: { href: url }, window: { rawData } })
        return value
      }
      return actors[Math.min(actorRead++, actors.length - 1)]
    },
  })
  return { page, goto, startNetworkCapture, args: {}, fetch }
}

function reader(flow: 'F1' | 'F2' | 'F4' | 'F5' | 'F6') {
  const command = d06PddFeed.commands[flow]
  if (command?.driver !== 'local') throw new Error('Missing Pinduoduo reader')
  return command.read
}

it('reads only native product cards from the Pinduoduo home recommendation tab', async () => {
  const home = (currentTabItemID: number) => ({ stores: { store: {
    currentTabItemID, operations: [{ optID: 0, tabName: '推荐' }],
    mainListProps: { cardBack: false, goodsList: [{ type: 0, data: product }, { type: 2, data: { ...product, goods_id: 51 } }] },
  } } })
  const context = browser([], url => url, home(0))
  await expect(reader('F1')(context)).resolves.toEqual([
    { id: product.goods_id, title: product.goods_name, url: `${origin}/goods.html?goods_id=${product.goods_id}`, summary: '首页推荐' },
  ])
  await expect(reader('F1')(browser([], url => url, home(1)))).rejects.toThrow('initial home recommendation list')
})

it('reads the first page of native Pinduoduo product search for the exact keyword and account', async () => {
  const path = '/proxy/api/search'
  const request = { q: '香水', page: 1, is_new_query: 1, sort: 'default' }
  const searchResult = { items: [
    { item_type: 0, item_data: { goods_model: product } },
    { item_type: 1, item_data: { goods_model: { ...product, goods_id: '12345', goods_name: 'Advertisement' } } },
  ] }
  const batches = [[
    capture(path, { error_code: 40001 }, { ...request, q: '无关商品' }),
    capture(path, { error_code: 40001 }, { ...request, page: 2 }),
    capture(path, searchResult, request),
  ]]
  const registered = openCliFeedDescriptors.find(source => source.sourceName === '拼多多')
  if (!registered?.search) throw new Error('Missing registered Pinduoduo search')
  const context = browser(batches)
  const search = registered.search.command
  await expect(runFeedCommand(registered, search, context.page, 20, 32_768, '香水')).resolves.toEqual([{
    id: product.goods_id, title: product.goods_name, summary: '商品搜索', url: origin + '/goods.html?goods_id=' + product.goods_id,
  }])
  expect(context.goto).toHaveBeenCalledWith(origin + '/search_result.html?search_key=' + encodeURIComponent('香水'))
  const switched = browser(batches, url => url, undefined, ['12345', '67890'])
  await expect(runFeedCommand(registered, search, switched.page, 20, 32_768, '香水')).rejects.toBeInstanceOf(FeedAuthRequiredError)
})

it('collects the initial native followed-store updates and roster without suggested shops', async () => {
  const updates = '/api/light/feeds/integration/render'
  const roster = '/api/light/mall/fav/integration/render'
  const request = { offset: 0, count: 5, list_id: 12345, page_version: 27, source_type: 2, refresh_type: 0 }
  const card = { feeds_id: '9083', publisher_id: store, publisher_name: 'My store', date_pt: 1700000000000,
    data: { goods_list: [product] } }
  const rows = { favMallList: { list: [{ publisherId: store, publisherName: 'My store', publisherLink: `mall_page.html?mall_id=${store}` }] } }
  const batches = [[
    capture(updates, { feeds: { list: [] } }, { ...request, source_type: 3 }),
    capture(updates, { feeds: { list: [card] }, rec: { list: [{ ...card, feeds_id: '9091' }] } }, request),
  ], [
    capture(roster, { favMallList: { list: [] } }, { page_no: 1, source_type: 2, cate_id: -1 }),
    capture(roster, rows, { page_no: 1, source_type: 1, cate_id: -1 }),
  ]]
  const context = browser(batches)
  await expect(reader('F2')(context)).resolves.toEqual([
    { id: 'update:9083', title: 'My store · Official product', url: `${origin}/goods.html?goods_id=${product.goods_id}`,
      summary: '关注动态', time: '2023-11-14T22:13:20.000Z' },
    { id: store, title: 'My store', url: `${origin}/mall_page.html?mall_id=${store}` },
  ])
  expect(context.goto.mock.calls).toEqual([
    [`${origin}/psnl_mall_collection.html?from_self_center=1`], [`${origin}/shop_collection_list.html`], [`${origin}/personal.html`],
  ])
  await expect(reader('F2')(browser(batches, url => url, undefined, ['12345', '67890']))).rejects.toBeInstanceOf(FeedAuthRequiredError)
  const guest = browser([], () => `${origin}/login.html`)
  await expect(reader('F2')(guest)).rejects.toBeInstanceOf(FeedAuthRequiredError)
})

it('does not read Pinduoduo suggestions when the provider reports no followed-store updates', async () => {
  const context = browser([[
    capture('/api/light/feeds/integration/render', { global: { is_all_empty: true }, rec: { list: [product] } },
      { offset: 0, count: 5, list_id: 12345, page_version: 27, source_type: 2, refresh_type: 0 }),
  ], [
    capture('/api/light/mall/fav/integration/render', { favMallList: { list: [] } }, { page_no: 1, source_type: 1, cate_id: -1 }),
  ]])
  await expect(reader('F2')(context)).resolves.toEqual([])
})

it('reads only the first-screen followed activity from server-rendered account state', async () => {
  const activity = { feedsId: '9083', publisherId: store, publisherName: 'My store',
    data: { redPacketTitle: 'Store offer' } }
  const state = { stores: { store: {
    isFromSelfCenter: true, activedTabType: 0, tabList: [{ type: 0, title: '关注动态' }], mallNewsStatus: 2,
    mallNewsList: [activity], recList: [{ ...activity, feedsId: '9084' }],
  } } }
  const batches = [[capture('/api/light/mall/fav/integration/render', { favMallList: { list: [] } },
    { page_no: 1, source_type: 1, cate_id: -1 })]]
  await expect(reader('F2')(browser(batches, url => url, state))).resolves.toEqual([{
    id: 'update:9083', title: 'My store · Store offer', url: `${origin}/mall_page.html?mall_id=${store}`, summary: '关注动态 · Store offer',
  }])
  state.stores.store.activedTabType = 1
  await expect(reader('F2')(browser(batches, url => url, state))).rejects.toThrow('returned no recognizable platform response')
})

it('preserves the selected Pinduoduo store’s native bestselling positions', async () => {
  const path = '/api/turing/mall/query_hot_sale_goods'
  const request = (id: string, page: number) => `${path}?mall_id=${id}&page_from=39&query_scene=0&page_no=${page}`
  const ranking = { goods: { description: '热卖排行', goods_list: [product, {}, { goods_id: '91', goods_name: 'Another product' }] } }
  const context = browser([[
    capture(request('4444', 1), { goods: { goods_list: [] } }),
    capture(request(store, 2), { goods: { goods_list: [] } }),
    capture(request(store, 1), ranking),
  ]])
  await expect(reader('F4')({ ...context, args: { store } })).resolves.toMatchObject([
    { id: product.goods_id, summary: '店铺热卖排行 · 第 1 位' },
    { id: '91', summary: '店铺热卖排行 · 第 3 位' },
  ])
  expect(context.goto.mock.calls[0]?.[0]).toBe(`${origin}/mall_page.html?mall_id=${store}`)
})

it('retains only the requested Pinduoduo store’s native newest-order goods response', async () => {
  const path = '/api/turing/mall/query_cat_goods'
  const context = browser([[
    capture(`${path}?mall_id=${store}&sort_type=default`, { goods_list: [] }),
    capture(`${path}?mall_id=4444&sort_type=id`, { goods_list: [] }),
    capture(`${path}?mall_id=${store}&sort_type=id`, { goods_list: [product] }),
  ]])
  await expect(reader('F5')({ ...context, args: { store } })).resolves.toEqual([
    { id: product.goods_id, title: product.goods_name, url: `${origin}/goods.html?goods_id=${product.goods_id}`, summary: '店铺上新' },
  ])
  expect(context.goto.mock.calls[0]?.[0]).toBe(`${origin}/mall_page.html?mall_id=${store}&mall_tab_key=mall_goods&sort_type=2`)
})

it('retains shop-authored moments and promotions from the selected Pinduoduo store across pages', async () => {
  const path = '/api/social/mall/home/tab/rec/broadcast'
  const request = { mall_id: store, page_index: 0, page_size: 20, from_h5: true, list_id: 'mall_broadcast_test01' }
  const post = (broadcast_sn: string, type: number, text: string) => ({
    broadcast: { broadcast_sn, type, mall_info: { mall_id: store }, main_text: { content: [{ type: 'text', text }] } },
  })
  const first = { has_more: true, broadcast_list: [post('arrival_01', 503, 'New fabric in stock'), post('review_01', 1001, 'Buyer review')] }
  const second = { has_more: false, broadcast_list: [post('sale_01', 507, 'Shop offer')] }
  const batches = [[
    capture(path, second, { ...request, mall_id: '666666' }),
    capture(path, first, request),
  ], [
    capture(path, second, { ...request, list_id: 'mall_broadcast_wrong1', page_index: 1 }),
    capture(path, second, { ...request, page_index: 1 }),
  ]]
  const context = browser(batches)
  await expect(reader('F5')({ ...context, args: { store: store + '/moments' } })).resolves.toEqual([
    { id: 'moment:arrival_01', title: 'New fabric in stock', content: 'New fabric in stock',
      url: `${origin}/mall_subject.html?mall_id=${store}&broadcast_sn=arrival_01`, summary: '店铺动态' },
    { id: 'moment:sale_01', title: 'Shop offer', content: 'Shop offer',
      url: `${origin}/mall_subject.html?mall_id=${store}&broadcast_sn=sale_01`, summary: '店铺优惠' },
  ])
  await expect(reader('F5')({ ...browser(batches, url => url, undefined, ['12345', '67890']),
    args: { store: store + '/moments' } })).rejects.toBeInstanceOf(FeedAuthRequiredError)

  const registered = openCliFeedDescriptors.find(source => source.sourceName === '拼多多')
  if (!registered) throw new Error('Missing registered Pinduoduo adapter')
  const selection = store + '/moments'
  const items = await readOpenCliFeed(registered, 'F5', browser(batches).page, 20, 32_768, selection)
  const retained = new FeedCollection(65_536)
  retained.retain(registered.id, 'F5', selection, { status: 'ok', items: [...items], fetchedAt: '2026-11-06T12:00:00Z' }, 'test-account')
  const query = { mode: 'collected', source: registered.id, flow: 'F5', query: 'shop offer' } as const
  expect(retained.search(query)).toMatchObject({ status: 'ok', items: [] })
  const visible = retained.snapshots().filter(snapshot => snapshot.accountKey === 'test-account')
  const results = retained.search(query, visible)
  const result = results.status === 'ok' && results.items[0]
  if (!result) throw new Error('Missing retained Pinduoduo offer')
  expect(retained.readItem(result.ref, visible)).toMatchObject({
    status: 'ok', hit: { item: { id: 'moment:sale_01' } }, content: { kind: 'full', text: 'Shop offer' },
  })
})

it('reads Pinduoduo wishlist and browsing history from their own native lists', async () => {
  const saved = '/api/zenon/merge_pay_list/common'
  const history = '/api/epiktetos/footprint/list_by_opt'
  const context = browser([[
    capture(saved, { goods_list: [] }, { scene_id: 'fav_more_rec', page: 1 }),
    capture(saved, { goods_list: [product] }, { scene_id: 'fav_list', page: 1 }),
  ], [capture(history, { goods_list: [product] }, { is_h5: true, size: 20 })]])
  await expect(reader('F6')(context)).resolves.toEqual(['wishlist', 'history'].map((type, index) => ({
    id: `${type}:${product.goods_id}`, title: product.goods_name, url: `${origin}/goods.html?goods_id=${product.goods_id}`,
    summary: index ? '历史浏览' : '商品收藏',
  })))
  expect(context.startNetworkCapture.mock.calls).toEqual([[saved], [history]])
})
