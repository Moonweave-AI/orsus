import { expect, it, vi } from 'vitest'
import { runInNewContext } from 'node:vm'
import type { IPage } from '@jackwener/opencli/types'
import { FeedCollection } from '@moonweaveai/cantilune-feed-collector/collection'
import { openCliFeedDescriptors, readOpenCliFeed, runFeedCommand } from '../src/feed-adapters.ts'
import { FeedAuthRequiredError, type FeedCommand } from '../src/feed-descriptor.ts'
import { wave4D06Feeds } from '../src/feed-sources/wave4/d06.ts'


function command(source: string, flow: 'F1' | 'F2' | 'F3' | 'F4' | 'F5' | 'F6' | 'detail') {
  const descriptor = wave4D06Feeds.find(item => item.sourceName === source)
  const selected: FeedCommand | undefined = flow === 'detail' ? descriptor?.detail?.command : descriptor?.commands[flow]
  if (selected?.driver !== 'local') throw new Error('Expected a local reader')
  return selected.read
}

function browser(batches: readonly unknown[][], navigate?: (target: string) => string, state?: string) {
  let url = ''
  const goto = vi.fn(async (target: string) => { url = navigate?.(target) ?? target })
  const evaluate = vi.fn(async (script: string): Promise<unknown> => script === 'location.href' ? url
    : script.includes('window.pageData') || script.includes('document.cookie') ? state : undefined)
  const wait = vi.fn(async () => {})
  const click = vi.fn(async () => ({ matches_n: 1, match_level: 'exact' as const }))
  const startNetworkCapture = vi.fn(async () => true)
  const readNetworkCapture = vi.fn(async () => batches[readNetworkCapture.mock.calls.length - 1] ?? [])
  const methods = { goto, evaluate, wait, click, startNetworkCapture, readNetworkCapture }
  const page = new Proxy({} as IPage, {
    get(_target, name): unknown {
      if (!(name in methods)) throw new Error(`Unexpected browser method: ${String(name)}`)
      return Reflect.get(methods, name)
    },
  })
  return { page, goto, evaluate, click, startNetworkCapture, readNetworkCapture }
}

function captured(url: string, payload: unknown, request?: object) {
  return {
    url, captureComplete: true, responseStatus: 200,
    ...(request && { requestBodyPreview: new URLSearchParams({ data: JSON.stringify(request) }).toString() }),
    responsePreview: JSON.stringify(payload),
  }
}

function favorites(payload: unknown, requestType = 'DEFAULT') {
  return captured('https://h5api.m.goofish.com/h5/mtop.taobao.idle.web.favor.item.list/1.0/', payload, { type: requestType })
}

function goofishSuccess(items: unknown[], nextPage: boolean) {
  return { ret: ['SUCCESS::调用成功'], data: { items, nextPage } }
}

it('reads only the Dewu hot section and uses the official card identity and index', async () => {
  const { page, goto, evaluate } = browser([])
  function card(contentId: number, index: number, title: string, dynamicTitle = title) {
    return {
      __reactInternalInstance$fixture: { return: { memoizedProps: { index, item: { contentId, dynamicTitle, authorName: '作者' } } } },
      querySelector: (selector: string) => ({ textContent: selector === '.card-title' ? title : '作者' }),
    }
  }
  const document = { querySelectorAll: () => [
    { querySelector: () => ({ textContent: '为你推荐' }), querySelectorAll: () => [card(9, 0, 'Outside the board')] },
    { querySelector: () => ({ textContent: '热门动态' }), querySelectorAll: () => [
      card(12, 1, 'Second'), card(42, 0, 'First'), card(99, 2, 'Stale card', 'Other data'),
    ] },
  ] }
  evaluate.mockImplementation(async (script): Promise<unknown> => runInNewContext(script, {
    document, location: { origin: 'https://www.dewu.com', pathname: '/community' },
  }))
  await expect(command('得物', 'F4')({ page, fetch, args: {} })).resolves.toEqual([
    { id: '42', title: 'First', url: 'https://m.dewu.com/rn-activity/community-share?trendId=42', summary: '作者' },
    { id: '12', title: 'Second', url: 'https://m.dewu.com/rn-activity/community-share?trendId=12', summary: '作者' },
  ])
  expect(goto).toHaveBeenCalledWith('https://www.dewu.com/community')
  evaluate.mockImplementation(async (script): Promise<unknown> => runInNewContext(script, {
    document, location: { origin: 'https://www.dewu.com', pathname: '/verification' },
  }))
  await expect(command('得物', 'F4')({ page, fetch, args: {} })).rejects.toThrow('recognizable community hot posts')
})

it('uses the selected Dewu author share page and retains only that profile’s posts', async () => {
  const endpoint = 'https://app.dewu.com/sns-rec/v1/common/h5/uhomepage/contents'
  const payload = { code: 200, data: { userInfo: { userName: '作者' }, list: [
    { title: '动态', content: { contentId: 42 }, userInfo: { userName: '作者' } },
    { title: '其他作者', content: { contentId: 44 }, userInfo: { userName: '别的作者' } },
  ] } }
  const context = browser([[captured(endpoint, payload)], [{ ...captured(endpoint, {}), responseStatus: 485 }]])
  context.evaluate.mockImplementation(async script => script === 'location.href'
    ? 'https://m.dewu.com/h5-sociality/community/user-home-page/hybird/h5other/shareMiddle?shareId=o5V01QD&source=homePage&userId=o5V01QD'
    : 1145037097)
  const read = command('得物', 'F5')
  await expect(read({ page: context.page, fetch, args: { author: 'o5V01QD' } })).resolves.toEqual([
    { id: '42', title: '动态', summary: '作者', url: 'https://m.dewu.com/rn-activity/community-share?trendId=42' },
  ])
  await expect(read({ page: context.page, fetch, args: { author: 'o5V01QD' } })).rejects.toThrow('returned HTTP 485')
})

it('reads published cards from the exact selected Dewu topic’s first-party state', async () => {
  const state = (tagId: number) => JSON.stringify({ page: '/h5community/topic', query: { tagId: '1343' }, props: { pageProps: {
    getData: { code: 200, data: { detail: { tagId, tagName: 'Topic' }, hotList: [{ feed: { content: {
      contentId: 42, title: 'Topic post', content: 'Publisher-supplied post text', createAt: 1785472480, showStatus: 3, isSupportShare: true,
    } } }] } },
  } } })
  const target = 'https://m.dewu.com/h5-sociality/h5community/topic?tagId=1343'
  const document = (id: number) => new Response(`<script id="__NEXT_DATA__" type="application/json">${state(id)}</script>`)
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(document(1343)).mockResolvedValueOnce(document(987))
  const read = command('得物', 'F3')
  await expect(read({ page: null, fetch, args: { topic: '1343' } })).resolves.toEqual([
    { id: '42', title: 'Topic post', url: 'https://m.dewu.com/rn-activity/community-share?trendId=42',
      summary: 'Topic', content: 'Publisher-supplied post text', time: new Date(1785472480 * 1000).toISOString() },
  ])
  await expect(read({ page: null, fetch, args: { topic: '1343' } })).rejects.toThrow('did not return the selected topic')
  expect(fetch.mock.calls[0]?.[0]).toBe(target)
})

it('uses the current JD homepage’s native first-page recommendation response', async () => {
  const endpoint = 'https://api.m.jd.com/?functionId=pc_home_feed&body=' + encodeURIComponent(JSON.stringify({
    page: 1, pagesize: 25, source: 'pc-home', kuangjia: 1, notJsonp: true,
  }))
  const payload = { success: true, feedList: [
    { type: 0, sku: 415432, t: 'Home recommendation' },
    { type: 2, sku: 65754, t: 'Advertisement' },
  ] }
  const { page } = browser([[captured(endpoint, payload)], [{ ...captured(endpoint, {}), responseStatus: 403 }]])
  const read = command('京东', 'F1')
  await expect(read({ page, fetch, args: {} })).resolves.toEqual([
    { id: '415432', title: 'Home recommendation', url: 'https://item.jd.com/415432.html' },
  ])
  await expect(read({ page, fetch, args: {} })).rejects.toThrow('returned HTTP 403')
})

it('reads the account’s native Vipshop home recommendation brand and topic cards', async () => {
  const endpoint = 'https://mapi.vip.com/vips-mobile/rest/layout/wx/channel_b/data'
  const value = { code: 1, data: { data: { floor_list: [
    { floor_type: 'pcmp', data: { name: 'Promotion' } },
    { floor_type: 'la_b_topic', data: { topic: { brandId: '103905010', mreTitle: 'Recommended topic',
      href: 'viprouter://productlist/brand?brand_id=103905010&landing_option=product_id%3A6921507280098975319' } } },
    { floor_type: 'la_b_screen_brand', data: { screenBrand: { brandId: '101322487', title: 'Recommended brand',
      href: 'viprouter://productlist/brand?brand_id=101322487' } } },
  ] } } }
  const response = (offset: string, menu: string) => ({ ...captured(endpoint, value), requestBodyPreview: new URLSearchParams({
    menu_code: menu, channel_name: '推荐', tab_id: '53174442', load_more_token: Buffer.from(JSON.stringify({ offset })).toString('base64'),
  }).toString() })
  const context = browser([[response('0', 'wrong'), response('10', 'bigbshouye'), response('0', 'bigbshouye')]])
  context.evaluate.mockImplementation(async script => script === 'location.href' ? context.goto.mock.calls.at(-1)?.[0] : '12345')
  const read = command('唯品会', 'F1')
  await expect(read({ page: context.page, fetch, args: {} })).resolves.toEqual([
    { id: '103905010', title: 'Recommended topic', summary: '推荐专题',
      url: 'https://m.vip.com/v3/index.html#/pages/brand/brand?brandId=103905010&landing_option=product_id%3A6921507280098975319' },
    { id: '101322487', title: 'Recommended brand', summary: '推荐品牌',
      url: 'https://m.vip.com/v3/index.html#/pages/brand/brand?brandId=101322487' },
  ])
  const guest = browser([])
  guest.evaluate.mockResolvedValue(null)
  await expect(read({ page: guest.page, fetch, args: {} })).rejects.toBeInstanceOf(FeedAuthRequiredError)
  expect(guest.startNetworkCapture).not.toHaveBeenCalled()
})

it('preserves positions in the selected Vipshop product ranking and excludes unrelated products', async () => {
  const board = 'https://mst.vip.com/JRgoE3iHuZV9-FaY6xjaGw.php?extra_landing_rule_id=62253069&pick_rank_type=1'
  const endpoint = 'https://mst.vip.com/dp/getGoods'
  const payload = { code: 1, data: { code: 1, data: { dynamicObj: { rankTypeName: '热销榜' }, items: [
    { goodsId: '6922178846505911441', goodsName: 'First product' }, {}, { goodsId: '4510', goodsName: 'Third product' },
  ] } } }
  const response = (salesIds: string, rankingType: string, value: unknown = payload) => ({
    ...captured(endpoint, value), requestBodyPreview: new URLSearchParams({ dataSourceScene: 'GOODS_MAPI_RANKING_LIST', salesIds, rankingType }).toString(),
  })
  const context = browser([[response('1111', '1'), response('62253069', '3'), response('62253069', '1')]])
  context.evaluate.mockImplementation(async script => script === 'location.href' ? context.goto.mock.calls.at(-1)?.[0] : '12345')
  const read = command('唯品会', 'F4')
  await expect(read({ page: context.page, fetch, args: { board } })).resolves.toMatchObject([
    { id: '6922178846505911441', title: 'First product', summary: '热销榜 · 第 1 位' },
    { id: '4510', title: 'Third product', summary: '热销榜 · 第 3 位' },
  ])
  const challenge = browser([[response('62253069', '1', { code: 11000, msg: 'Forbidden by TFS' })]])
  challenge.evaluate.mockImplementation(async script => script === 'location.href' ? challenge.goto.mock.calls.at(-1)?.[0] : '12345')
  await expect(read({ page: challenge.page, fetch, args: { board } })).rejects.toThrow('requires verification')
})

it('reads Vipshop product search and the exact product’s published specifications', async () => {
  const endpoint = 'https://mapi.vip.com/vips-mobile/rest/shopping/wxapp/search/product/list/v1'
  const product = { productId: '6921320111424655708', brandId: '1710617724', title: 'Perfume' }
  const response = (params: Record<string, string>, value: unknown = { code: 1, data: { products: [product] } }) => ({
    ...captured(endpoint, value), requestBodyPreview: new URLSearchParams(params).toString(),
  })
  const signedIn = (batches: unknown[][]) => {
    const context = browser(batches)
    context.evaluate.mockImplementation(async script => script === 'location.href' ? context.goto.mock.calls.at(-1)?.[0] : '12345')
    return context
  }
  const registered = openCliFeedDescriptors.find(source => source.sourceName === '唯品会')
  if (!registered?.search || !registered.detail) throw new Error('Missing registered Vipshop search or detail')
  const search = registered.search.command
  const context = signedIn([[
    response({ keyword: '其他商品' }),
    response({ keyword: '香水', researchParams: '{}' }),
    response({ keyword: '香水', pageToken: 'next' }),
    response({ keyword: '香水' }),
  ]])
  await expect(runFeedCommand(registered, search, context.page, 20, 32_768, '香水')).resolves.toEqual([{
    id: product.productId, title: 'Perfume',
    url: 'https://m.vip.com/v3/index.html#/vipshop/productDetail/pages/productDetail/productDetail?goodsId=6921320111424655708&brandId=1710617724',
  }])
  const gated = signedIn([[response({ keyword: '香水' }, { code: 11000 })]])
  await expect(runFeedCommand(registered, search, gated.page, 20, 32_768, '香水')).rejects.toThrow('requires sign-in or verification')
  const detail = registered.detail.command
  const productDetails = (requested: string, returned: string) => ({
    ...captured('https://mapi.vip.com/vips-mobile/rest/shopping/wx/detail/main/v6', { code: 1, data: {
      productId: returned, products: { [product.productId]: { longTitle: 'Perfume 50 mL' } },
      brandStoreInfo: { brandStoreName: 'Sample brand' }, props: [{ name: '净含量', value: '50 mL' }],
    } }),
    requestBodyPreview: new URLSearchParams({ productId: requested, scene: 'detail' }).toString(),
  })
  const selection = signedIn([[productDetails('11111', '11111'), productDetails(product.productId, product.productId)]])
  await expect(runFeedCommand(registered, detail, selection.page, 20, 32_768, product.productId)).resolves.toEqual([{
    id: product.productId, title: 'Perfume 50 mL', summary: 'Perfume 50 mL\nSample brand\n净含量 · 50 mL',
    url: 'https://m.vip.com/v3/index.html#/vipshop/productDetail/pages/productDetail/productDetail?goodsId=6921320111424655708',
  }])
  const mismatch = signedIn([[productDetails(product.productId, '11111')]])
  await expect(runFeedCommand(registered, detail, mismatch.page, 20, 32_768, product.productId)).rejects.toThrow('selected product')
})

it('retains product and coupon updates from the selected Vipshop store’s Brand Updates tab', async () => {
  const store = '10010067'
  const storefront = `https://m.vip.com/v3/index.html#/vipshop/list/pages/brandStore/brandStore?brandStoreSn=${store}`
  const endpoint = 'https://mapi.vip.com/vips-mobile/rest/fav/wx/brand/subscribe/list'
  const product = { productId: 4510, productName: 'New product' }
  const coupon = { brandInfo: { brandSn: store, typeStyle: 7, couponHref: 'https://mst.vip.com/campaign',
    title: 'Store coupon', timeDesc: '今天', couponFav: '¥30', couponTips: '满199元可用', couponTimeTips: '11月11日有效' } }
  const mixedCoupon = { brandInfo: { ...coupon.brandInfo, title: 'Product coupon', couponHref: 'https://mst.vip.com/other-campaign',
    couponFav: '¥50', couponTips: '满399元可用' }, productInfos: [product] }
  const foreign = { brandInfo: { ...coupon.brandInfo, brandSn: '5555', title: 'Unrelated coupon' } }
  const response = (...updates: unknown[]) => ({ ...captured(endpoint, { code: 1, data: { brandSubList: updates } }),
    requestBodyPreview: 'idsObject=%5B42%2C43%2C44%5D' })
  const mixed = response({ brandInfo: { brandSn: store, title: 'Brand update' }, productInfos: [product] },
    coupon, coupon, mixedCoupon, foreign)
  const context = browser([[mixed]])
  context.evaluate.mockImplementation(async script => script === 'location.href' ? context.goto.mock.calls.at(-1)?.[0] : '12345')
  const registered = openCliFeedDescriptors.find(source => source.sourceName === '唯品会')
  if (!registered) throw new Error('Missing registered Vipshop reader')
  const items = await readOpenCliFeed(registered, 'F5', context.page, 20, 32_768, store)
  const terms = '¥30\n满199元可用\n11月11日有效'
  const couponId: unknown = expect.stringMatching(/^coupon:[0-9a-f]{64}$/)
  expect(items).toEqual([
    { id: '4510', title: 'New product', summary: 'Brand update',
      url: 'https://m.vip.com/v3/index.html#/vipshop/microProductdetail/pages/index?from=index&goodsId=4510' },
    { id: couponId, title: 'Store coupon', summary: 'Store coupon · 今天',
      url: storefront, content: { text: terms, format: 'text' } },
    { id: couponId, title: 'Product coupon', summary: 'Product coupon · 今天',
      url: storefront, content: { text: '¥50\n满399元可用\n11月11日有效', format: 'text' } },
  ])
  expect(context.click.mock.calls).toEqual([['.bottom-bar [data-type="dynamic"][data-track-id="c_onChangeBottomBar"]']])
  const retained = new FeedCollection(65_536)
  retained.retain(registered.id, 'F5', store, { status: 'ok', items: [...items], fetchedAt: '2026-11-06T12:00:00Z' }, 'test-account')
  const query = { mode: 'collected', source: registered.id, flow: 'F5', query: '满199元可用' } as const
  expect(retained.search(query)).toMatchObject({ status: 'ok', items: [] })
  const visible = retained.snapshots().filter(snapshot => snapshot.accountKey === 'test-account')
  const result = retained.search(query, visible)
  const hit = result.status === 'ok' && result.items[0]
  if (!hit) throw new Error('Missing retained Vipshop coupon')
  expect(retained.readItem(hit.ref, visible)).toMatchObject({ status: 'ok', content: { kind: 'full', text: terms } })

  const read = command('唯品会', 'F5')
  const wrongStore = browser([[response(foreign)]])
  wrongStore.evaluate.mockImplementation(async script => script === 'location.href' ? wrongStore.goto.mock.calls.at(-1)?.[0] : '12345')
  await expect(read({ page: wrongStore.page, fetch, args: { brand: store } })).rejects.toThrow('selected brand')
  const switchedAccount = browser([[response(coupon)]])
  switchedAccount.evaluate.mockImplementation(async script => script === 'location.href'
    ? switchedAccount.goto.mock.calls.at(-1)?.[0] : switchedAccount.goto.mock.calls.length < 2 ? '12345' : '67890')
  await expect(read({ page: switchedAccount.page, fetch, args: { brand: store } })).rejects.toBeInstanceOf(FeedAuthRequiredError)
  const guest = browser([], () => 'https://mlogin.vip.com/asserts/login/login.html')
  guest.evaluate.mockImplementation(async script => script === 'location.href' ? 'https://mlogin.vip.com/asserts/login/login.html' : '12345')
  await expect(read({ page: guest.page, fetch, args: { brand: store } })).rejects.toBeInstanceOf(FeedAuthRequiredError)
})

it('requires the Tmall account and reads its actual homepage first-page recommendations', async () => {
  const endpoint = 'https://h5api.m.tmall.com/h5/mtop.relationrecommend.wirelessrecommend.recommend/2.0/'
  const homepage = { appId: '30986', params: JSON.stringify({ pageNum: 0, isFirstPage: true }) }
  const payload = {
    ret: ['SUCCESS::调用成功'],
    data: { result: [
      { nid: '42', title: 'Home card', pcCardType: 'item', click_url: '//item.taobao.com/item.htm?id=42&pvid=tracking' },
      { nid: '75', title: 'Other product', pcCardType: 'item', click_url: '//detail.tmall.com/item.htm?id=76' },
    ] },
  }
  const signedIn = browser([[
    captured(endpoint, { ret: ['FAIL_SYS_SESSION_EXPIRED'] }, { ...homepage, appId: '46976' }),
    captured(endpoint, payload, homepage),
  ]])
  signedIn.evaluate.mockImplementation(async script => script === 'location.href' ? 'https://www.tmall.com/' : 'signed-in')
  const read = command('天猫', 'F1')
  await expect(read({ page: signedIn.page, fetch, args: {} })).resolves.toEqual([
    { id: '42', title: 'Home card', url: 'https://item.taobao.com/item.htm?id=42' },
  ])
  const guest = browser([[captured(endpoint, payload, homepage)]])
  guest.evaluate.mockImplementation(async script => script === 'location.href' ? 'https://www.tmall.com/' : 'signed-out')
  await expect(read({ page: guest.page, fetch, args: {} })).rejects.toBeInstanceOf(FeedAuthRequiredError)
  expect(guest.readNetworkCapture).not.toHaveBeenCalled()
})

it('selects the 1688 native homepage recommendations and matches the offer title and link', async () => {
  const endpoint = 'https://h5api.m.1688.com/h5/mtop.relationrecommend.wirelessrecommend.recommend/2.0/'
  const request = { appId: '42435', params: { serviceName: 'iRecommendService', tab: 'index_smartui_v2', scene: 'index_pc', pageIndex: '1' } }
  const offer = (offerId: string, detailUrl: string) => ({
    offerId, detailUrl, isOffer: true, cardType: 'smartui_home_guess_offer_new_v2', uiList: [
      { type: 'sellerInfoCard', valueList: [{ componentType: 'iconTitleCard', value: { title: 'Supplier' } }] },
      { type: 'iconTitleCard', valueList: [{ componentType: 'iconTitleCard', value: { title: 'Recommended offer' } }] },
    ],
  })
  const result = { ret: ['SUCCESS::调用成功'], data: { result: [
    offer('42', 'https://detail.1688.com/offer/42.html?offerId=42'),
    offer('87', 'https://detail.1688.com/offer/88.html'),
  ] } }
  const { page } = browser([[
    captured(endpoint, { ret: ['FAIL_SYS_SESSION_EXPIRED'] }, { appId: '42435', params: { serviceName: 'HotProductPoolIdService' } }),
    captured(endpoint, result, request),
  ]])
  await expect(command('1688', 'F1')({ page, fetch, args: {} })).resolves.toEqual([
    { id: '42', title: 'Recommended offer', url: 'https://detail.1688.com/offer/42.html' },
  ])
})

it('reads only the requested China and 1688 category in the native ranking', async () => {
  const endpoint = 'https://h5api.m.1688.com/h5/mtop.cbu.global.marketing.ranking.offer.list/1.0/'
  const board = 'https://air.1688.com/kapp/1688-global/sales/ranking?rankingName=Most_Popular&countryCode=CN&platform=cbu&cateId=1044181&cateLevel=2'
  const request = { rankingName: 'Most_Popular', countryCode: 'CN', platform: 'cbu', cateId: '1044181', cateLevel: 2, pageNo: 1 }
  const payload = { ret: ['SUCCESS::调用成功'], data: { failure: 'false', data: [{ offerId: '42', title: 'Ranked offer' }] } }
  const { page } = browser([[
    captured(endpoint, { ret: ['FAIL_SYS_SESSION_EXPIRED'] }, { ...request, platform: 'amazon' }),
    captured(endpoint, { ret: ['FAIL_SYS_SESSION_EXPIRED'] }, { ...request, cateId: '17' }),
    captured(endpoint, payload, request),
  ]])
  const read = command('1688', 'F4')
  await expect(read({ page, fetch, args: { board } })).resolves.toEqual([
    { id: '42', title: 'Ranked offer', url: 'https://detail.1688.com/offer/42.html', summary: '全网销量榜 · 中国 · 第 1 位' },
  ])
  await expect(read({ page, fetch, args: { board: board.replace('cbu', 'amazon') } })).rejects.toThrow('China product ranking')
})

it('keeps the Vipshop account’s subscribed brands separate from brand suggestions', async () => {
  const target = 'https://m.vip.com/v3/index.html#/pages/tabbar/favouriteList/favouriteList?type=1'
  const endpoint = 'https://mapi.vip.com/vips-mobile/rest/fav/wx/brand/subscribe/rank?scene=mySubscriber'
  const payload = { code: 1, data: {
    brandFavInfoList: [{ brandSn: '15123', cnName: '已订阅' }, { brandSn: '15124', cnName: '未订阅', isFav: false }],
    recommendList: [{ brandSn: '93332', cnName: '推荐' }],
  } }
  const account = browser([[captured(endpoint, payload)]])
  const read = command('唯品会', 'F2')
  await expect(read({ page: account.page, fetch, args: {} })).resolves.toEqual([{
    id: '15123', title: '已订阅', url: 'https://m.vip.com/v3/index.html#/vipshop/list/pages/brandStore/brandStore?brandStoreSn=15123',
  }])
  expect(account.goto).toHaveBeenCalledWith(target)
  const guest = browser([[captured(endpoint, payload)]])
  guest.evaluate.mockImplementation(async script => script === 'location.href' ? target : true)
  await expect(read({ page: guest.page, fetch, args: {} })).rejects.toBeInstanceOf(FeedAuthRequiredError)
  const otherTab = browser([[captured(endpoint, payload)]], target => target.replace('type=1', 'type=3'))
  await expect(read({ page: otherTab.page, fetch, args: {} })).rejects.toThrow('opened a different page')
})

it('preserves Goofish favorites order, skips a different tab, and deduplicates overlapping native pages', async () => {
  const a = { id: '123', title: 'A' }
  const b = { id: '456', title: 'B' }
  const { page, goto, evaluate } = browser([
    [favorites(goofishSuccess([{ id: '777', title: 'Different tab' }], false), 'INVALID'), favorites(goofishSuccess([a], true))],
    [favorites(goofishSuccess([a, b], false))],
  ])
  await expect(command('闲鱼', 'F6')({ page, fetch, sessionFetch: null, args: { limit: 20 } })).resolves.toEqual([
    { id: '123', title: 'A', url: 'https://www.goofish.com/item?id=123' },
    { id: '456', title: 'B', url: 'https://www.goofish.com/item?id=456' },
  ])
  expect(goto).toHaveBeenCalledWith('https://www.goofish.com/collection')
  expect(evaluate).toHaveBeenCalledWith('window.scrollTo(0, document.documentElement.scrollHeight)')
})

it('selects Goofish default homepage recommendations instead of another landing module', async () => {
  const path = 'https://h5api.m.goofish.com/h5/mtop.taobao.idlehome.home.webpc.feed/1.0/'
  const payload = { ret: ['SUCCESS::调用成功'], data: { cardList: [
    { cardData: { itemId: '42', titleSummary: { text: 'Home card' }, detailParams: { title: 'Other card text' } } },
    { cardData: { titleSummary: { text: 'Non-product card' } } },
  ], nextPage: false } }
  const { page } = browser([[
    captured(path, { ret: ['FAIL_SYS_USER_NOT_LOGIN'] }, { machId: 'module', pageSize: 5 }),
    captured(path, payload, { machId: '', pageSize: 30 }),
  ]])
  await expect(command('闲鱼', 'F1')({ page, fetch, sessionFetch: null, args: {} })).resolves.toEqual([
    { id: '42', title: 'Home card', url: 'https://www.goofish.com/item?id=42' },
  ])
})

it('reads Goofish seller listings only from the request for the selected seller', async () => {
  const url = 'https://h5api.m.goofish.com/h5/mtop.idle.web.xyh.item.list/1.0'
  const listing = (id: string, title: string) => ({
    ret: ['SUCCESS::调用成功'], data: { cardList: [{ cardData: { itemId: id, title } }], nextPage: false },
  })
  const { page } = browser([[
    captured(url, listing('99', 'Another seller'), { userId: '999' }),
    captured(url, listing('42', 'Selected seller'), { userId: '123' }),
  ]])
  await expect(command('闲鱼', 'F5')({ page, fetch, args: { user: '123' } })).resolves.toEqual([
    { id: '42', title: 'Selected seller', url: 'https://www.goofish.com/item?id=42' },
  ])
})

it('distinguishes a valid empty Goofish collection from a provider session error and a truncated reply', async () => {
  const read = command('闲鱼', 'F6')
  const missing = browser([[favorites({ ret: ['FAIL_SYS_SESSION_EXPIRED::登录失效'] })]])
  const empty = browser([[favorites(goofishSuccess([], false))]])
  const truncated = browser([[{ ...favorites(goofishSuccess([], false)), responseBodyTruncated: true }]])
  await expect(read({ page: missing.page, fetch, sessionFetch: null, args: {} })).rejects.toBeInstanceOf(FeedAuthRequiredError)
  await expect(read({ page: empty.page, fetch, sessionFetch: null, args: {} })).resolves.toEqual([])
  await expect(read({ page: truncated.page, fetch, sessionFetch: null, args: {} })).rejects.toThrow('bounded')
})

it('matches the requested Heybox topic and preserves a recognized post timestamp', async () => {
  const path = 'https://api.xiaoheihe.cn/bbs/app/topic/feeds'
  const { page, goto } = browser([[
    captured(`${path}?topic_id=99`, { status: 'ok', result: { links: [{ linkid: 11, title: 'Wrong' }] } }),
    captured(`${path}?topic_id=7214`, { status: 'ok', result: { links: [{ linkid: 12, title: 'Right', create_at: 1730462400 }] } }),
  ]])
  await expect(command('小黑盒', 'F3')({ page, fetch, sessionFetch: null, args: { resource: '7214', limit: 1 } })).resolves.toEqual([
    { id: '12', title: 'Right', url: 'https://www.xiaoheihe.cn/app/bbs/link/12', time: new Date(1730462400 * 1000).toISOString() },
  ])
  expect(goto).toHaveBeenCalledWith('https://www.xiaoheihe.cn/app/topic/link/7214')
})

it('classifies Heybox signed-out favorites from the provider status', async () => {
  const { page } = browser([[
    captured('https://api.xiaoheihe.cn/bbs/app/profile/fav/folder/v2/links', { status: 'login', msg: '请登录后使用该功能' }),
  ]])
  await expect(command('小黑盒', 'F6')({ page, fetch, sessionFetch: null, args: {} })).rejects.toBeInstanceOf(FeedAuthRequiredError)
})

it('reads articles only from the current Heybox account’s followed authors', async () => {
  const follow = 'https://api.xiaoheihe.cn/bbs/app/profile/following/list'
  const works = 'https://api.xiaoheihe.cn/bbs/app/profile/user/link/list_v2'
  const roster = { status: 'ok', follow_cnt: { follow_num: 2 }, follow_list: [
    { userid: '42', username: 'First author', last_event_at: 1720000000 },
    { userid: '77', username: 'Second author', last_event_at: 1730000000 },
  ] }
  const article = (id: number, title: string, seconds: number) => ({ status: 'ok', result: {
    post_links: [{ linkid: id, title, create_at: seconds }], total_page: 0,
  } })
  const { page, goto } = browser([
    [captured(`${follow}?userid=123`, { status: 'failed' }), captured(`${follow}?userid=991`, roster)],
    [captured(`${works}?userid=123&list_type=article`, article(10, 'Unfollowed', 1800000000)),
      captured(`${works}?userid=77&list_type=article`, article(11, 'Newer post', 1730000000))],
    [captured(`${works}?userid=42&list_type=article`, article(12, 'Earlier post', 1720000000))],
  ], undefined, '991')
  await expect(command('小黑盒', 'F2')({ page, fetch, args: { limit: 20 } })).resolves.toEqual([
    { id: '11', title: 'Newer post', url: 'https://www.xiaoheihe.cn/app/bbs/link/11', time: new Date(1730000000 * 1000).toISOString(), summary: 'Second author' },
    { id: '12', title: 'Earlier post', url: 'https://www.xiaoheihe.cn/app/bbs/link/12', time: new Date(1720000000 * 1000).toISOString(), summary: 'First author' },
  ])
  expect(goto.mock.calls).toEqual([
    ['https://www.xiaoheihe.cn/app/bbs/home'],
    ['https://www.xiaoheihe.cn/app/user/follow/following/991'],
    ['https://www.xiaoheihe.cn/app/user/profile/77'],
    ['https://www.xiaoheihe.cn/app/user/profile/42'],
  ])
  const signedOut = browser([], undefined, '')
  await expect(command('小黑盒', 'F2')({ page: signedOut.page, fetch, args: {} })).rejects.toBeInstanceOf(FeedAuthRequiredError)
  expect(signedOut.startNetworkCapture).not.toHaveBeenCalled()
})

it('reads the original order of the native Heybox default hot list', async () => {
  const { page } = browser([[captured('https://api.xiaoheihe.cn/bbs/app/api/search/welcome_page/v2', {
    status: 'ok', result: { Lists: [
      { tab_type: 'news', is_hot: false, items: [{ text: 'Separate list' }] },
      { tab_type: 'fusion', is_hot: true, items: [{ text: 'Second alphabetically' }, { text: 'First alphabetically' }] },
    ] },
  })]])
  await expect(command('小黑盒', 'F4')({ page, fetch, sessionFetch: null, args: {} })).resolves.toMatchObject([
    { title: 'Second alphabetically' }, { title: 'First alphabetically' },
  ])
})

it('reads followed suppliers from 1688’s native attention tab and reports the official login redirect', async () => {
  const url = 'https://h5api.m.1688.com/h5/mtop.cbu.pc.favorite.api.supplier.queryfavoritesuppliers/1.0/'
  const read = command('1688', 'F2')
  const reply = { ret: ['SUCCESS::调用成功'], data: {
    supplierModelList: [{ memberId: 'b2b-123', companyName: 'Supplier', companyUrl: '//supplier.1688.com/' }], totalCount: 1,
  } }
  const signedIn = browser([[{
    ...captured(url, reply, { relation: 'attention' }), responsePreview: `mtopjsonp1(${JSON.stringify(reply)});`,
  }]])
  const signedOut = browser([], () => 'https://login.taobao.com/')
  await expect(read({ page: signedIn.page, fetch, sessionFetch: null, args: {} })).resolves.toEqual([
    { id: 'b2b-123', title: 'Supplier', url: 'https://supplier.1688.com/' },
  ])
  await expect(read({ page: signedOut.page, fetch, sessionFetch: null, args: {} })).rejects.toBeInstanceOf(FeedAuthRequiredError)
})

it('reads Dianping creator activity with the platform session only after checking the profile', async () => {
  const { page } = browser([])
  const transport = vi.fn(async () => Response.json({ code: 0, data: [
    { feedType: 101, mainId: 7001, content: 'Review body', poi: { name: 'Shop' } },
    { feedType: 4208, mainId: 7001, content: 'Guide body' },
  ] }))
  await expect(command('大众点评', 'F5')({ page, fetch, sessionFetch: transport, args: { user: '808259118' } })).resolves.toEqual([
    { id: '101:7001', title: '发布点评 Shop', url: 'https://m.dianping.com/ugcdetail/7001?sceneType=0&bizType=1', content: 'Review body' },
    { id: '4208:7001', title: '发布攻略 Guide body', url: 'https://m.dianping.com/cityinsight/7001', content: 'Guide body' },
  ])
  expect(transport).toHaveBeenCalledWith('https://m.dianping.com/member/ajax/NobleUserFeeds?userId=808259118')
  const redirected = browser([], () => 'https://m.dianping.com/mlogin/smslogin')
  await expect(command('大众点评', 'F5')({ page: redirected.page, fetch, sessionFetch: transport, args: { user: '808259118' } })).rejects.toBeInstanceOf(FeedAuthRequiredError)
  expect(transport).toHaveBeenCalledTimes(1)
})

it('searches only Heybox posts with the requested keywords', async () => {
  const descriptor = wave4D06Feeds.find(item => item.sourceName === '小黑盒')
  const selected = descriptor?.search?.command
  if (selected?.driver !== 'local') throw new Error('Expected a local search')
  const path = 'https://api.xiaoheihe.cn/bbs/app/api/general/search/v1'
  const payload = { status: 'ok', result: { items: [
    { type: 'space', info: { height: 12 } },
    { type: 'link', info: { linkid: 998, title: 'Native post' } },
  ] } }
  const { page } = browser([[
    captured(`${path}?q=other&search_type=link`, { status: 'login' }),
    captured(`${path}?q=Epic&search_type=link`, payload),
  ]])
  await expect(selected.read({ page, fetch, sessionFetch: null, args: { query: 'Epic', limit: 1 } })).resolves.toEqual([
    { id: '998', title: 'Native post', url: 'https://www.xiaoheihe.cn/app/bbs/link/998' },
  ])
})

it('reads Heybox rich-text body blocks and rejects a verification response', async () => {
  const path = 'https://api.xiaoheihe.cn/bbs/app/link/tree?link_id=42'
  const payload = { status: 'ok', result: { link: {
    linkid: 42, title: 'Native post', text: JSON.stringify([{ type: 'text', text: 'Body paragraph' }, { type: 'img', text: 'Ignored' }]),
  } } }
  const success = browser([[captured(path, payload)]])
  const challenged = browser([[captured(path, { status: 'show_captcha' })]])
  const read = command('小黑盒', 'detail')
  await expect(read({ page: success.page, fetch, sessionFetch: null, args: { item: '42' } })).resolves.toEqual([
    { id: '42', title: 'Native post', url: 'https://www.xiaoheihe.cn/app/bbs/link/42', content: 'Body paragraph' },
  ])
  await expect(read({ page: challenged.page, fetch, sessionFetch: null, args: { item: '42' } })).rejects.toThrow('verification')
})

it('refuses a Ctrip article lookalike before navigating the browser', async () => {
  const { page, goto } = browser([])
  await expect(command('携程', 'detail')({ page, fetch, sessionFetch: null, args: {
    url: 'https://you.ctrip.com.example.org/travels/Chengdu104/3966516.html',
  } })).rejects.toThrow('Invalid Ctrip article URL')
  expect(goto).not.toHaveBeenCalled()
})

it('reads 1688 native new arrivals for the exact supplier and excludes other store modules', async () => {
  const endpoint = 'https://h5api.m.1688.com/h5/mtop.alibaba.alisite.cbu.server.moduleasyncservice/1.0/'
  const memberId = 'b2b-123'
  const makeRequest = (member: string, sort: string) => ({
    componentKey: 'wp_pc_new_product_list',
    params: JSON.stringify({ memberId: member, appdata: { sortType: sort, pageIndex: 1 } }),
  })
  const response = { ret: ['SUCCESS::调用成功'], data: { success: true, data: { offerModuleList: [
    { id: '1096008194016', subject: 'First arrival', gmtCreate: '2026-11-02 18:29:00', offerDetailUrl: 'https://m.1688.com/offer/1096008194016.html?' },
    { id: '1096008194017', subject: 'Other offer', offerDetailUrl: 'https://m.1688.com/offer/1096008194018.html' },
  ], appdata: { hasMore: false } } } }
  const { page, goto } = browser([[
    captured(endpoint, { ret: ['WRONG_STORE'] }, makeRequest('b2b-456', 'gmt_create')),
    captured(endpoint, { ret: ['WRONG_SORT'] }, makeRequest(memberId, 'sales')),
    { ...captured(endpoint, response, makeRequest(memberId, 'gmt_create')), responsePreview: `mtopjsonp1(${JSON.stringify(response)});` },
  ]], undefined, memberId)
  await expect(command('1688', 'F5')({ page, fetch, args: { supplier: 'https://infshop.1688.com' } })).resolves.toEqual([
    { id: '1096008194016', title: 'First arrival', url: 'https://detail.1688.com/offer/1096008194016.html', time: '2026-11-02 18:29:00' },
  ])
  expect(goto).toHaveBeenCalledWith('https://infshop.1688.com/page/newofferlist.htm')
})

it('requires the current 1688 account endpoint to confirm the cookie holder', async () => {
  const source = wave4D06Feeds.find(item => item.sourceName === '1688')
  const cookies = source?.commands.F2?.authCookies
  if (!cookies?.verifyActor) throw new Error('Missing 1688 account endpoint')
  const upstream = vi.fn<typeof fetch>().mockResolvedValueOnce(
    new Response('cantiluneFeedActor({"success":true,"model":{"userId":"42042","loginId":"fixture"}});'),
  ).mockResolvedValueOnce(new Response('cantiluneFeedActor({"success":false,"msgCode":"BASE-SYS-UNKNOWN_ERROR"})'))
    .mockResolvedValueOnce(new Response('otherCallback({"success":true,"model":{"userId":"42042"}})'))
  await expect(cookies.verifyActor(upstream, cookies.url)).resolves.toBe('42042')
  const request = upstream.mock.calls[0]?.[0]
  expect((request instanceof Request ? request.url : request?.toString())).toBe('https://gobuy.1688.com/pc/base/account?callback=cantiluneFeedActor')
  await expect(cookies.verifyActor(upstream, cookies.url)).rejects.toThrow('did not verify the current account')
  await expect(cookies.verifyActor(upstream, cookies.url)).rejects.toThrow('did not verify the current account')
})
