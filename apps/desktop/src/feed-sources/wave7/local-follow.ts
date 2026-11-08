/** Native Fliggy shop following and official publications, with existing product readers preserved. */
import type { IPage } from '@jackwener/opencli/types'
import { defineFeedSource, FeedAuthRequiredError, FeedUnavailableError, type FeedPageActor, type LocalFeedReader } from '../../feed-descriptor.ts'
import { decimal, json, list, record, text, date } from '../wave4/d01-transport.ts'
import { fliggyFeed } from '../wave4/d18-fliggy.ts'

const market = 'https://market.m.taobao.com'
const shopCdn = 'https://fliggyshopcdn.m.taobao.com'
const shopEntry = `${market}/app/fliggy-shop/rax-pi/pages/weex?wh_weex=true&bizCode=FliggyShop&bizId=3504342744&shopId=403516271&pagePath=index.htm&pageRoutePath=index`
const communityPath = '/app/trip/rx-content-community/pages/'
const shopPattern = '(?:[1-9][0-9]{0,19}|https://market\\.m\\.taobao\\.com/app/(?:fliggy-shop/rax-pi/pages/weex|trip/rx-shop-one/pages/index)\\?[^#\\r\\n]{1,1800})'
const contentPattern = `https://(?:market\\.m\\.taobao\\.com|outfliggys\\.m\\.taobao\\.com)${communityPath}(?:detail|video)\\?[^#\\r\\n]{1,1800}`
type Page = Pick<IPage, 'evaluate'>
type Api = 'mtop.user.getUserSimple' | 'mtop.fliggy.miniApp.store.focus.info.get'
  | 'mtop.trip.hotel.mi.contentFeeds.getContentsByType' | 'mtop.fliggy.content.community.content.detail'

async function native(page: Page, api: Api, data: Record<string, string | number | null>): Promise<Record<string, unknown>> {
  const value: unknown = await page.evaluate(async ({ api, data, origin }) => {
    if (location.origin !== origin) throw new Error('Fliggy opened another site')
    const lib: unknown = Reflect.get(window, 'lib')
    const sdk: unknown = lib && typeof lib === 'object' ? Reflect.get(lib, 'mtop') ?? Reflect.get(window, 'mtop') : Reflect.get(window, 'mtop')
    if (!sdk || typeof sdk !== 'object' && typeof sdk !== 'function') throw new Error('Fliggy native request client unavailable')
    const request: unknown = Reflect.get(sdk, 'request')
    if (typeof request !== 'function') throw new Error('Fliggy native request client unavailable')
    let response: unknown
    try {
      response = await Reflect.apply(request, sdk, [{ api, v: '1.0', data,
        ...(api === 'mtop.user.getUserSimple' && { H5Request: true }),
        ...(api === 'mtop.fliggy.content.community.content.detail' && { type: 'GET' }) }])
    } catch (error) {
      // The first-party SDK rejects with its normal JSON error envelope.
      if (error instanceof Error) throw error
      response = error
    }
    if (!response || typeof response !== 'object') throw new Error('Fliggy returned no native response')
    const ret: unknown = Reflect.get(response, 'ret')
    const body: unknown = Reflect.get(response, 'data')
    if (api === 'mtop.user.getUserSimple') {
      if (!body || typeof body !== 'object') return { ret, data: null }
      const userNumId: unknown = Reflect.get(body, 'userNumId')
      return { ret, data: { userNumId } }
    }
    return { ret, data: body }
  }, { api, data, origin: market })
  const response = record(value)
  const result = text(Array.isArray(response.ret) ? response.ret[0] : undefined).split('::')[0]
  if (result === 'FAIL_SYS_SESSION_EXPIRED' || result === 'FAIL_SYS_USER_NOT_LOGIN') throw new FeedAuthRequiredError()
  if (result !== 'SUCCESS') throw new FeedUnavailableError('Fliggy rejected the native publication read')
  return record(response.data)
}

const actor: FeedPageActor = {
  url: shopEntry,
  async verifyActor(page) {
    const current = await native(page, 'mtop.user.getUserSimple', { isSec: 0 })
    const id = decimal(current.userNumId)
    if (!id) throw new FeedAuthRequiredError()
    return id
  },
}

function selectedShop(value: unknown): { id: string; shopId?: string } {
  const raw = text(value)
  if (decimal(raw)) return { id: raw }
  const url = URL.parse(raw)
  const id = decimal(url?.searchParams.get('bizId'))
  if (!url || url.origin !== market || url.username || url.password || url.hash
    || !['/app/fliggy-shop/rax-pi/pages/weex', '/app/trip/rx-shop-one/pages/index'].includes(url.pathname)
    || url.searchParams.get('bizCode') !== 'FliggyShop' || url.searchParams.getAll('bizCode').length !== 1
    || url.searchParams.getAll('bizId').length !== 1 || !id) {
    throw new FeedUnavailableError('Select a native Fliggy shop URL or seller ID')
  }
  const shopId = url.searchParams.get('shopId')
  if (url.searchParams.getAll('shopId').length > 1 || shopId && !decimal(shopId)) throw new FeedUnavailableError('Invalid Fliggy shop identity')
  return { id, ...(shopId && { shopId }) }
}

function pageDataUrl(id: string, path: string, pageId: string): URL {
  const url = new URL('/wireless/h5page/getPageData', shopCdn)
  url.search = new URLSearchParams({ bizId: id, bizCode: 'FliggyShop', pagePath: path, pageId,
    hideShopNavigate: 'false', newFrame: 'true' }).toString()
  return url
}

async function officialModule(fetcher: typeof fetch, selected: { id: string; shopId?: string }): Promise<string> {
  const home = await json(fetcher, pageDataUrl(selected.id, 'index.htm', '0'), 'Fliggy shop')
  const module = record(home.module)
  const global = record(module.globalData)
  const shop = decimal(global.shopId)
  if (home.success !== true || home.status !== 0 || global.bizCode !== 'FliggyShop'
    || decimal(global.sellerId) !== selected.id || decimal(global.bizId) !== selected.id
    || !shop || selected.shopId && shop !== selected.shopId) throw new FeedUnavailableError('Fliggy returned another shop')
  const tabs = list(global.tabs, 'Fliggy shop tabs').map(record).flatMap(tab => [tab, ...list(tab.children ?? [], 'Fliggy child tabs').map(record)])
  const works = tabs.filter(tab => tab.title === '作品').map(tab => URL.parse(text(tab.url)))
  if (works.length !== 1) throw new FeedUnavailableError('This Fliggy shop has no native official works page')
  const url = works[0]
  const path = url?.searchParams.get('pagePath')
  const pageId = decimal(url?.searchParams.get('pageId'))
  if (!url || url.origin !== market || url.pathname !== '/app/trip/rx-shop-one/pages/index' || url.username || url.password || url.hash
    || url.searchParams.get('bizId') !== selected.id || url.searchParams.get('bizCode') !== 'FliggyShop'
    || !path || !/^shop\/page-[1-9][0-9]*\.htm$/.test(path) || !pageId) throw new FeedUnavailableError('Fliggy returned an invalid works page')
  const page = await json(fetcher, pageDataUrl(selected.id, path, pageId), 'Fliggy official works')
  const details = record(page.module)
  const metadata = record(details.globalData)
  const specs = record(record(details.moduleSpecs).whmixedrecommendfeedsstream)
  const content = list(details.moduleList, 'Fliggy works modules').map(record).find(module => module.moduleName === 'whmixedrecommendfeedsstream' && module.isEmpty === 'false')
  if (page.success !== true || page.status !== 0 || metadata.pageName !== '作品' || metadata.path !== path
    || decimal(metadata.sellerId) !== selected.id || decimal(metadata.shopId) !== shop
    || specs.assetsPackageName !== 'fliggyshopmod' || specs.moduleNameAlias !== 'whmixedrecommendfeedsstream' || !content) {
    throw new FeedUnavailableError('This Fliggy shop has no supported native official publication module')
  }
  // This native module hardcodes Marriott's social owner and omits seller identity from its content request.
  if (selected.id !== '3504342744' || shop !== '403516271') throw new FeedUnavailableError('The native Marriott publication module belongs to another shop')
  return text(metadata.title) || '万豪国际集团旗舰店'
}

function publication(value: unknown): { contentId: string; url: string } | undefined {
  const url = URL.parse(text(value))
  const id = decimal(url?.searchParams.get('contentId'))
  if (!url || !id || ![market, 'https://outfliggys.m.taobao.com'].includes(url.origin) || url.username || url.password || url.hash
    || ![`${communityPath}detail`, `${communityPath}video`].includes(url.pathname) || url.searchParams.getAll('contentId').length !== 1) return undefined
  return { contentId: id, url: `${url.origin}${url.pathname}?contentId=${id}` }
}

async function officialRows(page: Page) {
  const data = await native(page, 'mtop.trip.hotel.mi.contentFeeds.getContentsByType', { contentType: '官方', pageNo: 1, sortField: 'score' })
  const module = record(data.module)
  const rows = list(module.items, 'Fliggy official publications')
  if (module.currentPageNo !== 1 || typeof module.hasMore !== 'boolean' || !rows.length || rows.length > 20) throw new FeedUnavailableError('Fliggy returned an invalid official publication page')
  const seen = new Set<string>()
  return rows.map((value) => {
    const row = record(value)
    const selected = publication(row.h5Url)
    const id = decimal(row.contentId)
    const title = text(row.title)
    const publisher = text(row.userNick)
    if (!selected || id !== selected.contentId || seen.has(id) || !title || !publisher || row.tabName !== '官方'
      || row.type !== 1 && row.type !== 2) throw new FeedUnavailableError('Fliggy returned an invalid official publication')
    seen.add(id)
    return { id: `official:3504342744:${id}`, title, url: selected.url, summary: text(row.summary), publisher, contentId: id }
  })
}

async function followed(page: Page) {
  const response = await native(page, 'mtop.fliggy.miniApp.store.focus.info.get', { bizId: '3504342744', bizCode: 'FliggyShop', source: 0 })
  if (response.errCode !== 0 || response.model !== true && response.model !== 'true') throw new FeedUnavailableError('This account does not follow the selected Fliggy shop')
}

const following: LocalFeedReader = async ({ page, actor: current, args, fetch }) => {
  if (!page || !current) throw new FeedAuthRequiredError()
  const selected = selectedShop(args.shop)
  await officialModule(fetch, selected)
  if (await actor.verifyActor(page) !== current) throw new FeedAuthRequiredError()
  await followed(page)
  const rows = await officialRows(page)
  await followed(page)
  if (await actor.verifyActor(page) !== current) throw new FeedAuthRequiredError()
  return rows.map(({ publisher, contentId: _contentId, ...row }) => ({ ...row, summary: `${publisher} · 官方作品\n${row.summary}` }))
}

const oldDetail = fliggyFeed.detail?.command
if (!oldDetail || oldDetail.driver !== 'local' || !oldDetail.input) throw new Error('Missing Fliggy product detail reader')
const productDetail = oldDetail
const productInput = oldDetail.input
const detail: LocalFeedReader = async (context) => {
  const selected = publication(context.args.url)
  if (!selected) return productDetail.read(context)
  if (!context.page) throw new FeedUnavailableError('Fliggy publication details require the native browser')
  await officialModule(context.fetch, { id: '3504342744' })
  await context.page.goto(shopEntry)
  const member = (await officialRows(context.page)).find(row => row.contentId === selected.contentId && row.url === selected.url)
  if (!member) throw new FeedUnavailableError('This publication is absent from the current native official page')
  const payload = await native(context.page, 'mtop.fliggy.content.community.content.detail', { contentId: selected.contentId, platform: null })
  const row = record(payload.data)
  const share = publication(row.shareUrl)
  const body = text(row.text)
  const publishedAt = date(row.publishTime, 1)
  if (payload.code !== 'SUCCESS' || payload.failure !== false || decimal(row.contentId) !== selected.contentId
    || decimal(row.id) !== selected.contentId || share?.url !== selected.url || row.title !== member.title
    || row.userNick !== member.publisher || !text(row.userId) || row.delete !== false || row.operateSecurityStatus !== 1
    || row.status !== 0 || !body || !publishedAt || row.contentType !== 'article' && row.contentType !== 'video') {
    throw new FeedUnavailableError('Fliggy did not return the same public official publication')
  }
  return [{ id: member.id, title: member.title, url: selected.url, publishedAt, summary: member.summary, content: body }]
}

/** Native selected-shop F2 uses server actor/follow checks; official full text includes video captions, with product readers retained. */
export const localFollowFliggyFeed = defineFeedSource('飞猪', fliggyFeed.origin, {
  ...fliggyFeed.commands,
  F2: {
    driver: 'local', browser: true, authentication: 'required', origin: shopEntry, authPage: actor,
    args: {}, input: { kind: 'account', argument: 'shop', pattern: shopPattern }, parameters: [{ name: 'shop', required: true }],
    networkOrigins: [shopCdn, market, 'https://h5api.m.taobao.com'], maxRequests: 2, read: following,
  },
}, {
  ...(fliggyFeed.loginUrl !== undefined && { loginUrl: fliggyFeed.loginUrl }),
  detail: { input: 'url', command: { ...productDetail,
    input: { ...productInput, pattern: `(?:${productInput.pattern}|${contentPattern})` },
    networkOrigins: [...(productDetail.networkOrigins ?? []), shopCdn, market, 'https://h5api.m.taobao.com'], maxRequests: 2,
    fields: { content: 'content', contentFormat: 'html' }, read: detail,
  } },
})
