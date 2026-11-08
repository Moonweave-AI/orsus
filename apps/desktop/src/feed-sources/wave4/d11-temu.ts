/** Native Temu account and catalog lists. */
import { createHash } from 'node:crypto'
import { defineFeedSource, FeedAuthRequiredError, type FeedPageActor, type LocalFeedReader } from '../../feed-descriptor.ts'
import { capturePage } from './d06-capture.ts'

const ORIGIN = 'https://www.temu.com'
const HOME = `${ORIGIN}/`
const LOGIN = `${ORIGIN}/login.html`
const STOREFRONT = '/mall.html'
const STORE_PRODUCTS = '/api/bg/circle/c/mall/newGoodsList'
const STORE_OFFERS = '/api/bg/circle/c/mall/queryMallOffers'
const OFFER_BUTTON = '.offersItemWrap-3E3BE[role="button"][aria-haspopup="true"]'
const RECENT_SORT = '[role="button"][aria-label="Most Recent" i], [role="button"][aria-label="Newest" i]'
const BEST_SELLERS = '/channel/best-sellers.html'
const LIST = '#home_recommend_list[role="tabpanel"]'
const LIMIT = 20
const FOLLOWING = `${ORIGIN}/collect.html?title=Followed%20shops`
const FOLLOWING_PATH = '/api/bg/circle/c/mall/mallFavoriteListWithShopUpdateInfo'
const SAVED = [
  { path: '/wishlist.html', headings: ['Wishlist'], kind: 'wishlist' },
  { path: '/bgp_footprint.html', headings: ['Browsing history'], kind: 'history' },
] as const

const account: FeedPageActor = {
  url: HOME,
  async verifyActor(page) {
    return page.evaluate((origin) => {
      if (location.origin !== origin || location.pathname !== '/') throw new Error('Unexpected Temu account page')
      const state: unknown = Reflect.get(window, 'rawData')
      const store: unknown = state && typeof state === 'object' ? Reflect.get(state, 'store') : undefined
      if (Reflect.get(window, '__ServerRenderSuccess__') !== true
        || !store || typeof store !== 'object' || Reflect.get(store, 'pageSn') !== 10005) throw new Error('Temu account state unavailable')
      if (Reflect.get(store, 'isLogin') !== true) return null
      const profile: unknown = Reflect.get(store, 'userInfo')
      const actor = /(?:^|;\s*)user_uin=([A-Za-z0-9_-]{1,128})(?:;|$)/.exec(document.cookie)?.[1]
      if (!profile || typeof profile !== 'object' || Array.isArray(profile) || !Object.keys(profile).length || !actor) {
        throw new Error('Temu account identity unavailable')
      }
      return actor
    }, ORIGIN)
  },
}

const recommendations: LocalFeedReader = async ({ page }) => {
  if (!page) throw new Error('Temu recommendations require an account browser')
  await page.wait({ selector: `${LIST} .js-goods-list a[href*="-g-"]` })
  const rows = await page.evaluate(({ origin, selector, limit }) => {
    if (location.origin !== origin || location.pathname !== '/' || location.search || location.hash) {
      throw new Error('Unexpected Temu recommendation page')
    }
    const state: unknown = Reflect.get(window, 'rawData')
    const store: unknown = state && typeof state === 'object' ? Reflect.get(state, 'store') : undefined
    if (!store || typeof store !== 'object' || Reflect.get(store, 'pageSn') !== 10005) throw new Error('Temu account state unavailable')
    if (Reflect.get(store, 'isLogin') !== true) return null
    const panel = document.querySelector(selector)
    const tabId = panel?.getAttribute('aria-labelledby')
    const tab = tabId && document.getElementById(tabId)
    if (!panel || !tab || tab.getAttribute('role') !== 'tab' || tab.getAttribute('aria-selected') !== 'true'
      || tab.getAttribute('aria-controls') !== panel.id || !tab.querySelector('[title="Recommended"]')) {
      throw new Error('Temu Recommended tab is unavailable')
    }
    const items = new Map<string, { id: string; title: string; url: string }>()
    for (const link of panel.querySelectorAll<HTMLAnchorElement>('.js-goods-list a[href*="-g-"]')) {
      const url = URL.parse(link.href)
      const id = url?.origin === origin && !url.username && !url.password && /-g-([1-9]\d{0,19})\.html$/.exec(url.pathname)?.[1]
      const title = link.querySelector('h3[aria-label]')?.getAttribute('aria-label')?.replace(/, Open in new tab\.$/, '').trim()
      if (!url || !id || !title || items.has(id)) continue
      items.set(id, { id, title, url: `${origin}${url.pathname}` })
      if (items.size === limit) break
    }
    if (!items.size) throw new Error('Temu did not display recommendation products')
    return [...items.values()]
  }, { origin: ORIGIN, selector: LIST, limit: LIMIT })
  if (!rows) throw new FeedAuthRequiredError()
  return rows
}

const bestSellers: LocalFeedReader = async ({ page }) => {
  if (!page) throw new Error('Temu Best Sellers requires a browser')
  await page.wait({ selector: 'a[href*="-g-"]' })
  return page.evaluate(({ origin, path, limit }) => {
    if (location.origin !== origin || location.pathname !== path || location.search || location.hash) {
      throw new Error('Unexpected Temu Best Sellers page')
    }
    const content = document.querySelector('main, [role="main"]')
    const title = [...content?.querySelectorAll('h1,h2,[role="heading"]') ?? []]
      .find(heading => heading.textContent.trim() === 'Best Sellers')
    if (!content || !title) throw new Error('Temu Best Sellers list was unavailable')
    const items = new Map<string, { id: string; title: string; url: string; summary: string }>()
    for (const link of content.querySelectorAll<HTMLAnchorElement>('a[href*="-g-"]')) {
      const url = URL.parse(link.href)
      const id = url?.origin === origin && !url.username && !url.password && /-g-([1-9]\d{0,19})\.html$/.exec(url.pathname)?.[1]
      const title = link.querySelector('h3[aria-label]')?.getAttribute('aria-label')?.replace(/, Open in new tab\.$/, '').trim()
      if (!url || !id || !title || items.has(id)) continue
      items.set(id, { id, title, url: `${origin}${url.pathname}`, summary: 'Temu Best Sellers' })
      if (items.size === limit) break
    }
    if (!items.size) throw new Error('Temu did not display Best Sellers items')
    return [...items.values()]
  }, { origin: ORIGIN, path: BEST_SELLERS, limit: LIMIT })
}

function accountLists(lists: typeof SAVED): LocalFeedReader {
  return async ({ page }) => {
    if (!page) throw new Error('Temu account lists require a browser')
    const actor = await account.verifyActor(page)
    if (!actor) throw new FeedAuthRequiredError()
    const rows = []
    for (const list of lists) {
      await page.goto(`${ORIGIN}${list.path}`)
      const selector = 'a[href*="-g-"]'
      await page.wait({ selector })
      const items = await page.evaluate(({ origin, list, selector, actor, limit }) => {
        if (location.origin !== origin || location.pathname !== list.path || location.search || location.hash) {
          throw new Error('Unexpected Temu account list page')
        }
        if (/(?:^|;\s*)user_uin=([A-Za-z0-9_-]{1,128})(?:;|$)/.exec(document.cookie)?.[1] !== actor) return null
        const content = document.querySelector('main, [role="main"]')
        const headings: readonly string[] = list.headings
        const titles = [...content?.querySelectorAll('h1,h2,[role="heading"]') ?? []]
        if (!content || titles.length !== 1 || !headings.some(label => label === titles[0]?.textContent.trim())) {
          throw new Error('Temu account list was unavailable')
        }
        const items = new Map<string, { id: string; title: string; url: string; summary: string }>()
        for (const link of content.querySelectorAll<HTMLAnchorElement>(selector)) {
          const url = URL.parse(link.href)
          if (!url || url.origin !== origin || url.username || url.password) continue
          const rawId = /-g-([1-9]\d{0,19})\.html$/.exec(url.pathname)?.[1]
          const label = link.querySelector('h3[aria-label]')?.getAttribute('aria-label')
          const title = label?.replace(/, Open in new tab\.$/, '').trim()
          if (!rawId || !/^[1-9]\d{0,19}$/.test(rawId) || !title || items.has(rawId)) continue
          items.set(rawId, { id: `${list.kind}:${rawId}`, title, url: `${origin}${url.pathname}`,
            summary: list.headings[0] })
          if (items.size === limit) break
        }
        if (!items.size) throw new Error('Temu account list items were unavailable')
        return [...items.values()]
      }, { origin: ORIGIN, list, selector, actor, limit: LIMIT })
      if (!items) throw new FeedAuthRequiredError()
      rows.push(...items)
    }
    await page.goto(HOME)
    if (await account.verifyActor(page) !== actor) throw new FeedAuthRequiredError()
    return rows
  }
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
}

function identifier(value: unknown): string | undefined {
  const id = typeof value === 'string' || typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : ''
  return /^[1-9]\d{0,19}$/.test(id) ? id : undefined
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

const followedStores: LocalFeedReader = async ({ page }) => {
  if (!page) throw new Error('Temu followed-store updates require an account browser')
  const actor = await account.verifyActor(page)
  if (!actor) throw new FeedAuthRequiredError()
  const items = await capturePage(page, {
    pageUrl: FOLLOWING, apiOrigin: ORIGIN, apiPath: FOLLOWING_PATH, auth: true, authPath: '/login.html',
    label: 'Temu followed stores and updates',
    async initialize(current) {
      if (!await current.evaluate(
        expected => /(?:^|;\s*)user_uin=([A-Za-z0-9_-]{1,128})(?:;|$)/.exec(document.cookie)?.[1] === expected, actor,
      )) {
        throw new FeedAuthRequiredError()
      }
    },
    matches: (_url, body) => {
      const request = body ? record(JSON.parse(body)) : undefined
      return request?.scene_code === 'mall_fav' && request.page_size === 10
        && typeof request.list_id === 'string' && /^res_list_collect_[A-Za-z0-9]{6}$/.test(request.list_id)
    },
    parse(value) {
      const envelope = record(value)
      const data = record(envelope?.result)
      const shops = data?.mallFavListGoodsInfoList
      const updated = record(data?.experimentResult)?.shopUpdateGoodsInfoList ?? data?.shopUpdateGoodsInfoList
      if (envelope?.success !== true || !Array.isArray(shops) || !Array.isArray(updated)) {
        throw new Error('Temu did not return the followed stores and update lists')
      }
      const roster = shops.slice(0, 10).map((entry) => {
        const shop = record(entry)
        const id = identifier(shop?.mallId)
        const title = text(shop?.mallName)
        if (!id || !title) throw new Error('Invalid Temu followed store')
        return { id: 'followed:' + id, title, url: `${ORIGIN}/mall.html?mall_id=${id}`, summary: 'Followed stores' }
      })
      const updates = updated.slice(0, 10).flatMap((entry) => {
        const shop = record(entry)
        const mall = identifier(shop?.mallId)
        const publisher = text(shop?.mallName)
        if (!mall || !publisher) throw new Error('Invalid Temu followed-store update')
        const brief = text(shop?.shopUpdateBriefText)
        const time = text(shop?.shopUpdateTimeDiffText)
        const summary = [publisher, brief, time].filter(Boolean).join(' · ')
        const goods = shop?.goodsSimpleInfoList
        if (goods !== undefined && !Array.isArray(goods)) throw new Error('Invalid Temu followed-store products')
        if (Array.isArray(goods) && goods.length) {
          return goods.slice(0, 10).map((entry) => {
            const product = record(entry)
            const id = identifier(product?.goodsId)
            const title = text(product?.goodsName)
            if (!id || !title) throw new Error('Invalid Temu followed-store product')
            return { id: `update:${mall}:${id}`, title, url: `${ORIGIN}/goods.html?goods_id=${id}`, summary }
          })
        }
        return brief ? [{ id: 'update:' + mall, title: brief, url: `${ORIGIN}/mall.html?mall_id=${mall}`, summary }] : []
      })
      return { rows: [...updates.slice(0, LIMIT), ...roster], more: false }
    },
  }, LIMIT + 10)
  await page.goto(HOME)
  if (await account.verifyActor(page) !== actor) throw new FeedAuthRequiredError()
  return items
}

function offerText(value: unknown): string | undefined {
  if (!Array.isArray(value)) return
  const segments = value.flatMap((value) => {
    const fragment = record(value)
    const label = fragment?.type === 'TEXT' && text(fragment.text)
    return label ? [label] : []
  })
  return text(segments.join(' '))
}

async function readStoreOffers(page: NonNullable<Parameters<LocalFeedReader>[0]['page']>, mall: string, actor: string) {
  const pageUrl = `${ORIGIN}${STOREFRONT}?mall_id=${mall}`
  return capturePage(page, {
    pageUrl, apiOrigin: ORIGIN, apiPath: STORE_OFFERS, auth: true, authPath: '/login.html',
    label: 'Temu storefront offers',
    async initialize(current) {
      const state = await current.evaluate(({ expected, button }) => ({
        actor: /(?:^|;\s*)user_uin=([A-Za-z0-9_-]{1,128})(?:;|$)/.exec(document.cookie)?.[1] === expected,
        button: document.querySelector(button) !== null,
      }), { expected: actor, button: OFFER_BUTTON })
      if (!state.actor) throw new FeedAuthRequiredError()
      if (state.button) await current.click(OFFER_BUTTON)
    },
    matches: (_url, body) => {
      const request = body ? record(JSON.parse(body)) : undefined
      return identifier(request?.mall_id) === mall
    },
    parse(value) {
      const envelope = record(value)
      const result = record(envelope?.result)
      if (envelope?.success !== true || !result) throw new Error('Temu did not return the selected store’s offers')
      const popup = record(result.mallOffersPopup)
      const modules = popup?.offerModule
      if (!Array.isArray(modules)) throw new Error('Temu did not return the selected store’s offer modules')
      let offerCount = 0
      const rows = modules.flatMap((value) => {
        const module = record(value)
        const offers = module?.offersList
        if (!Array.isArray(offers)) return []
        offerCount += offers.length
        return offers.flatMap((value) => {
          const offer = record(value)
          const content = record(offer?.offerContent)
          const title = offerText(content?.offerName)
          if (!title) return []
          const terms = [offerText(content?.offerDescription), offerText(content?.offerCondition)].filter(Boolean).join('\n')
          const summary = text(module?.moduleTitle) ?? text(popup?.title) ?? 'Store offers'
          const key = createHash('sha256').update(JSON.stringify([mall, offer?.offerType, title, terms])).digest('hex')
          return [{ id: 'offer:' + key, title, url: pageUrl, summary, ...(terms && { content: terms }) }]
        })
      })
      if (offerCount && !rows.length) {
        throw new Error('Temu store offers contained no readable offer names')
      }
      return { rows, more: false }
    },
  }, LIMIT)
}

const storeUpdates: LocalFeedReader = async ({ page, args }) => {
  const selection = typeof args.store === 'string' ? /^([1-9]\d{0,19})(\/offers)?$/.exec(args.store) : null
  const mall = selection?.[1]
  if (!page || !mall) throw new Error('A Temu store ID is required')
  const actor = await account.verifyActor(page)
  if (!actor) throw new FeedAuthRequiredError()
  const items = selection[2] ? await readStoreOffers(page, mall, actor) : await capturePage(page, {
    pageUrl: `${ORIGIN}${STOREFRONT}?mall_id=${mall}`, apiOrigin: ORIGIN, apiPath: STORE_PRODUCTS,
    auth: true, authPath: '/login.html', label: 'Temu Most Recent storefront',
    initialize: async (current) => {
      await current.wait({ selector: RECENT_SORT })
      await current.click(RECENT_SORT)
    },
    matches: (_url, body) => {
      if (!body) return false
      const request = record(JSON.parse(body))
      return String(request?.mallId) === mall && request?.sceneCode === 'mall_rule'
        && typeof request.filterItems === 'string' && /^3:\d+$/.test(request.filterItems)
    },
    parse: (value) => {
      const envelope = record(value)
      const data = record(record(envelope?.result)?.data)
      const goods = data?.goodsList ?? data?.goods_list
      if (envelope?.success !== true || !Array.isArray(goods)) throw new Error('Temu did not return the selected store’s Most Recent list')
      const rows = goods.slice(0, LIMIT).map((value) => {
        const item = record(value)
        const rawId = item?.goodsId ?? item?.goods_id
        const id = typeof rawId === 'string' || typeof rawId === 'number' && Number.isSafeInteger(rawId) ? String(rawId) : ''
        const title = typeof item?.title === 'string' ? item.title.trim() : ''
        if (!/^[1-9]\d{0,19}$/.test(id) || !title) throw new Error('Invalid Temu storefront product')
        return { id, title, url: `${ORIGIN}/goods.html?goods_id=${id}`, summary: 'Most Recent' }
      })
      return { rows, more: false }
    },
  }, LIMIT)
  await page.goto(HOME)
  if (await account.verifyActor(page) !== actor) throw new FeedAuthRequiredError()
  return items
}

const privateCommand = { driver: 'local', browser: true, authentication: 'required', origin: HOME, args: {}, authPage: account } as const

/** Temu recommendations, followed stores, best sellers, selected storefronts and account lists. */
export const d11TemuFeed = defineFeedSource('Temu', ORIGIN, {
  F1: { ...privateCommand, read: recommendations },
  F2: { ...privateCommand, read: followedStores },
  F4: { driver: 'local', browser: true, authentication: 'anonymous', origin: `${ORIGIN}${BEST_SELLERS}`, args: {}, read: bestSellers },
  F5: {
    ...privateCommand, input: { kind: 'account', argument: 'store', pattern: '[1-9][0-9]{0,19}(?:/offers)?' },
    parameters: [{ name: 'store', required: true }], fields: { content: 'content' }, read: storeUpdates,
  },
  F6: { ...privateCommand, read: accountLists(SAVED) },
}, { loginUrl: LOGIN })
