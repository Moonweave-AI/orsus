/** The JD account's followed storefronts and their publisher-posted arrivals. */
import { FeedAuthRequiredError, type FeedActorVerifier, type FeedCommand, type LocalFeedReader } from '../../feed-descriptor.ts'
import { readJdStoreArrivals } from './d18-commerce-public.ts'

const ACCOUNT = 'https://me-api.jd.com'
const FOLLOW = 'https://t.jd.com'
const STOREFRONT = 'https://mall.jd.com'
const FOLLOW_PATH = '/follow/vender/'
const LEGACY_PATH = '/vender/followVenderList.action'
const SIGN_IN = 'https://passport.jd.com'
const LIMIT = 30
const SHOP_BATCH = 4
const SHOP_LIMIT = 3

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
}

const verifyActor: FeedActorVerifier = async (fetcher) => {
  const response = await fetcher(`${ACCOUNT}/user_new/info/GetJDUserInfoUnion?orgFlag=JD_PinGou_New&callSource=mainorder&channel=4&isHomewhite=0&sceneval=2`)
  if (response.status === 401) throw new FeedAuthRequiredError()
  if (!response.ok) throw new Error(`JD account returned HTTP ${response.status}`)
  const data = record(await response.json())
  if (data?.retcode === '1001') throw new FeedAuthRequiredError()
  const userInfo = record(record(data?.data)?.userInfo)
  const actor = record(userInfo?.baseInfo)?.curPin
  if ((data?.retcode !== '0' && data?.retcode !== 0) || typeof actor !== 'string' || !actor.trim() || actor.length > 256) {
    throw new Error('JD account identity unavailable')
  }
  return actor
}

const followed: LocalFeedReader = async (context) => {
  const { page } = context
  if (!page) throw new Error('JD followed stores require a browser')
  const target = `${FOLLOW}${FOLLOW_PATH}`
  await page.goto(target)
  for (let attempt = 0; attempt < 6; attempt++) {
    const state = await page.evaluate(({ origin, modern, legacy, signIn, limit }) => {
      if (location.origin === signIn) return { kind: 'signed-out' } as const
      if (location.origin !== origin || ![modern, modern.slice(0, -1), legacy].includes(location.pathname)) {
        throw new Error('Unexpected JD followed stores page')
      }
      const legacyRows = document.querySelectorAll('.mf-shop-item')
      const main = document.querySelector('main, [role="main"]')
      const headings = main?.querySelectorAll('h1,h2,[role="heading"]')
      const dedicated = main && headings?.length === 1 && /^(?:我的)?(?:店铺关注|关注的店铺)$/.test(headings[0]?.textContent.trim() ?? '')
      const selector = 'a[href*="mall.jd.com/index-"], a[href*="shop.m.jd.com/"]'
      const links = legacyRows.length ? [...legacyRows].flatMap(card => [...card.querySelectorAll<HTMLAnchorElement>(selector)])
        : dedicated ? [...main.querySelectorAll<HTMLAnchorElement>(selector)] : []
      const rows = new Map<string, { id: string; title: string; url: string }>()
      for (const link of links) {
        const url = URL.parse(link.href)
        if (!url || url.protocol !== 'https:' || url.username || url.password || url.port) continue
        const desktop = url.origin === 'https://mall.jd.com' && /^\/index-([1-9]\d{0,19})\.html$/.exec(url.pathname)?.[1]
        const mobile = url.origin === 'https://shop.m.jd.com' && url.pathname === '/' && url.searchParams.get('shopId')
        const id = desktop || mobile
        const title = (link.getAttribute('title') || link.getAttribute('aria-label') || link.textContent).trim()
        if (!id || !/^[1-9]\d{0,19}$/.test(id) || !title || rows.has(id)) continue
        rows.set(id, { id, title, url: `https://mall.jd.com/index-${id}.html` })
        if (rows.size === limit) break
      }
      return { kind: 'list', rows: [...rows.values()] } as const
    }, { origin: FOLLOW, modern: FOLLOW_PATH, legacy: LEGACY_PATH, signIn: SIGN_IN, limit: LIMIT })
    if (state.kind === 'signed-out') throw new FeedAuthRequiredError()
    if (state.rows.length) {
      const updates = []
      const roster = []
      const rosterIds = new Set(state.rows.map(shop => shop.id))
      for (let start = 0; start < state.rows.length; start += SHOP_BATCH) {
        const batch = state.rows.slice(start, start + SHOP_BATCH)
        const arrivals = await Promise.allSettled(batch.map(shop =>
          readJdStoreArrivals({ ...context, args: { url: shop.url, limit: SHOP_LIMIT } })))
        for (const [index, shop] of batch.entries()) {
          const result = arrivals[index]
          if (result?.status === 'fulfilled') {
            updates.push(...result.value.filter(row => !rosterIds.has(row.id)))
            roster.push(shop)
          } else {
            roster.push({ ...shop, summary: '新品上架暂不可读' })
          }
        }
      }
      return [...updates.slice(0, LIMIT), ...roster]
    }
    if (attempt < 5) await page.wait(0.25)
  }
  throw new Error('JD did not display recognizable followed stores')
}

/** Browser identity shared by JD's native followed stores and recommendation flows. */
export const jdAccountSession = {
  authentication: 'required',
  authCookies: { url: ACCOUNT, names: [['pin', 'pt_pin'], ['thor', 'pt_key']], verifyActor },
} as const

/** Collect the verified account's followed stores and their published New Arrivals items. */
export const jdFollowedStores = {
  driver: 'local', browser: true, args: {}, networkOrigins: [STOREFRONT], maxRequests: LIMIT,
  read: followed, ...jdAccountSession,
} as const satisfies FeedCommand
