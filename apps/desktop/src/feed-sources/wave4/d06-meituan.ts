/** Signed-in Meituan Waimai recommendations at the account's selected location. */
import type { IPage } from '@jackwener/opencli/types'
import { defineFeedSource, FeedAuthRequiredError, type FeedCommand, type FeedPageActor, type LocalFeedReader } from '../../feed-descriptor.ts'
import { capturePage } from './d06.ts'

const waimai = 'https://h5.waimai.meituan.com'
const merchantApi = 'https://i.waimai.meituan.com'
const mine = waimai + '/waimai/mindex/mine'
const home = waimai + '/waimai/mindex/home'
const menuPath = '/waimai/mindex/menu'
const idPattern = /^[1-9]\d{0,19}$/
const encodedId = /^[A-Za-z0-9_+=/-]{1,160}$/
const queryPattern = '[^\\r\\n]{1,100}'
const menuPattern = `https://h5\\.waimai\\.meituan\\.com${menuPath}\\?[^#\\r\\n]{1,1000}`

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

const waimaiActor: FeedPageActor = {
  url: mine,
  async verifyActor(page) {
    const actor: unknown = await page.evaluate(`(async () => {
      const expected = ${JSON.stringify(mine)};
      const deadline = performance.now() + 2200;
      while (location.href === expected) {
        const section = document.querySelector('section[class^="myBottom_"]');
        const key = section && Object.getOwnPropertyNames(section).find(name => name.startsWith('__reactFiber$'));
        for (let fiber = key && section[key], depth = 0; fiber && depth < 10; fiber = fiber.return, depth++) {
          if (fiber.memoizedState?.loginState !== true || !fiber.memoizedState.userName) continue;
          const actor = document.cookie.split(';').map(value => value.trim()).find(value => value.startsWith('userId='));
          return actor?.slice('userId='.length) ?? null;
        }
        if (performance.now() >= deadline) return null;
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      return null;
    })()`)
    return typeof actor === 'string' && idPattern.test(actor) ? actor : null
  },
}

function shopId(value: unknown): string | undefined {
  const id = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : text(value)
  return id && idPattern.test(id) ? id : undefined
}

function menuUrl(id: string, encryptedId?: string): URL {
  const url = new URL(menuPath, waimai)
  url.searchParams.set('mtShopId', id)
  if (encryptedId && encodedId.test(encryptedId)) url.searchParams.set('poi_id_str', encryptedId)
  return url
}

function moduleContent(value: unknown): Record<string, unknown> | undefined {
  const serialized = text(record(value)?.string_data)
  return serialized ? record(JSON.parse(serialized)) : undefined
}

function recommendation(value: unknown) {
  const card = moduleContent(value)
  const id = shopId(card?.wm_poi_id)
  const title = text(card?.poi_name)
  if (!id || !title) return undefined
  const scheme = text(card?.scheme)
  if (scheme) {
    const url = URL.parse(scheme, waimai)
    if (!url || ![waimai, 'http://h5.waimai.meituan.com'].includes(url.origin) || url.pathname !== menuPath || url.username || url.password
      || url.searchParams.get('mtShopId') !== id || url.searchParams.getAll('mtShopId').length !== 1) return undefined
  }
  const summary = text(card?.delivery_time_tip)
  return { id, title, url: menuUrl(id, text(card?.poi_id_str)).href, ...(summary && { summary }) }
}

async function currentActor(page: IPage): Promise<string> {
  await page.goto(mine)
  const actor = await waimaiActor.verifyActor(page)
  if (!actor) throw new FeedAuthRequiredError()
  return actor
}

const readRecommendations: LocalFeedReader = async ({ page, args }) => {
  if (!page) throw new Error('Meituan recommendations require the signed-in browser')
  const actor = await currentActor(page)
  const rows = await capturePage(page, {
    pageUrl: home, apiOrigin: merchantApi, apiPath: '/tsp/open/openh5/home/shopList',
    label: 'Meituan personalized merchant recommendations', auth: true, authPath: '/login',
    async initialize(browser) {
      const selected = await browser.evaluate<unknown>(`(() => {
        if (location.href !== ${JSON.stringify(home)}) return false;
        let choice;
        try { choice = JSON.parse(localStorage.getItem('param') ?? '{}')?.pickedPOI; } catch (_storageError) { return false; }
        return Boolean(choice?.poi && Number(choice.lat) && Number(choice.lng));
      })()`)
      if (selected !== true) throw new Error('Choose a delivery location in the Meituan browser first')
    },
    matches(_url, body) {
      const request = new URLSearchParams(body)
      return request.get('page_index') === '0' && request.get('offset') === '0'
        && request.get('content_personalized_switch') === '1'
        && !!request.get('wm_latitude') && !!request.get('wm_longitude')
    },
    parse(payload) {
      const response = record(payload)
      if (response?.code === '401') throw new FeedAuthRequiredError()
      const serialized = text(response?.data)
      if (response?.code !== '0' || !serialized) throw new Error('Meituan rejected the personalized merchant request')
      const groups = record(JSON.parse(serialized))?.module_list
      const block = Array.isArray(groups) ? record(groups[0]) : undefined
      const list = block?.module_list
      const more = record(record(block?.json_data)?.page)?.has_next_page
      if (!Array.isArray(list) || typeof more !== 'boolean') throw new Error('Meituan did not show a merchant list')
      const rows = list.flatMap((value) => {
        const row = recommendation(value)
        return row ? [row] : []
      })
      if (!rows.length && (list.length || more)) throw new Error('Meituan did not show identifiable delivery merchants')
      return { rows, more: false }
    },
  }, typeof args.limit === 'number' ? args.limit : 20)
  if (await currentActor(page) !== actor) throw new FeedAuthRequiredError()
  return rows
}

const readSearch: LocalFeedReader = async ({ page, args }) => {
  const query = text(args.query)
  if (!query || !new RegExp(`^${queryPattern}$`).test(query)) throw new Error('Invalid Meituan merchant keyword')
  if (!page) throw new Error('Meituan merchant search requires the signed-in browser')
  const actor = await currentActor(page)
  const search = new URL('/waimai/mindex/searchresults', waimai)
  search.search = new URLSearchParams({ queryType: '0', entranceId: '0', qwTypeId: '11002', mode: 'search', keyword: query }).toString()
  const rows = await capturePage(page, {
    pageUrl: search.href, apiOrigin: merchantApi, apiPath: '/openh5/search/globalpage',
    label: 'Meituan Waimai merchant search', auth: true, authPath: '/login',
    matches(_url, body) {
      const request = new URLSearchParams(body)
      return request.get('keyword') === query && request.get('page_index') === '0'
    },
    parse(payload) {
      const response = record(payload)
      const modules = record(response?.data)?.module_list
      if (response?.code === '401' || response?.code === 401) throw new FeedAuthRequiredError()
      if (![0, 200, '0', '200'].some(code => response?.code === code) || !Array.isArray(modules)) {
        throw new Error('Meituan did not show merchant search results')
      }
      const rows = modules.flatMap((value) => {
        const entry = record(value)
        if (entry?.module_id !== 'poi_mode' || entry.mach_template_id !== 'wm_search_category_template_v2') return []
        const content = moduleContent(entry)
        const item = record(content?.wm_poi) ?? content
        const id = shopId(item?.id)
        const title = text(item?.name)
        const summary = text(item?.delivery_time_tip)
        if (!id || !title) throw new Error('Meituan search result has no merchant identity')
        return [{ id, title, url: menuUrl(id, text(item?.poi_id_str)).href, ...(summary && { summary }) }]
      })
      if (!rows.length && !modules.some(value => record(value)?.module_id === 'mixed_search_pass_through'
        && record(moduleContent(value)?.no_result_remind_additional_context))) {
        throw new Error('Meituan did not confirm a merchant result or an empty search')
      }
      return { rows, more: false }
    },
  }, typeof args.limit === 'number' ? args.limit : 20)
  if (await currentActor(page) !== actor) throw new FeedAuthRequiredError()
  return rows
}

const readDetail: LocalFeedReader = async ({ page, args }) => {
  const input = typeof args.url === 'string' && URL.parse(args.url)
  const id = input && shopId(input.searchParams.get('mtShopId'))
  const encryptedId = input && input.searchParams.get('poi_id_str')
  if (!input || input.origin !== waimai || input.pathname !== menuPath || input.username || input.password || input.hash || !id
    || input.searchParams.getAll('mtShopId').length !== 1 || input.searchParams.getAll('poi_id_str').length > 1
    || encryptedId && !encodedId.test(encryptedId)) throw new Error('Invalid Meituan merchant URL')
  if (!page) throw new Error('Meituan merchant details require the signed-in browser')
  const actor = await currentActor(page)
  const target = menuUrl(id, encryptedId || undefined).href
  const rows = await capturePage(page, {
    pageUrl: target, apiOrigin: merchantApi, apiPath: '/openh5/poi/info',
    label: 'Meituan Waimai merchant details', auth: true, authPath: '/login',
    matches(_url, body) {
      const request = new URLSearchParams(body)
      return request.get('mtWmPoiId') === id && (!encryptedId || request.get('poi_id_str') === encryptedId)
    },
    parse(payload) {
      const response = record(payload)
      if (response?.code === '401' || response?.code === 401) throw new FeedAuthRequiredError()
      const info = record(record(response?.data)?.poi_info)
      const title = text(info?.name)
      if ((response?.code !== 0 && response?.code !== '0') || !title || shopId(info?.id) !== id) {
        throw new Error('Meituan did not return the selected merchant')
      }
      const content = [text(info?.bulletin), text(info?.shipping_time), text(info?.delivery_time_tip), text(info?.shipping_fee_tip)]
        .filter(Boolean).join('\n')
      if (!content) throw new Error('Meituan did not return readable merchant information')
      return { rows: [{ id, title, url: target, content }], more: false }
    },
  }, 1)
  if (await currentActor(page) !== actor) throw new FeedAuthRequiredError()
  return rows
}

const signedIn = {
  driver: 'local', browser: true, authentication: 'required', authPage: waimaiActor, origin: mine,
  networkOrigins: [waimai, merchantApi],
} as const
const recommendations: FeedCommand = {
  ...signedIn, args: { limit: 20 }, parameters: [{ name: 'limit' }], read: readRecommendations,
}

/** Meituan Waimai recommendations, keyword matches, and merchant details. */
export const wave4D06MeituanFeeds = [
  defineFeedSource('美团', 'https://www.meituan.com', { F1: recommendations }, {
    loginUrl: mine,
    search: { flow: 'F1', command: {
      ...signedIn, args: { limit: 20 }, parameters: [{ name: 'limit' }, { name: 'query', required: true }],
      input: { kind: 'query', argument: 'query', pattern: queryPattern }, read: readSearch,
    } },
    detail: { input: 'url', command: {
      ...signedIn, args: {}, parameters: [{ name: 'url', required: true }],
      input: { kind: 'url', argument: 'url', pattern: menuPattern }, fields: { content: 'content' }, read: readDetail,
    } },
  }),
]
