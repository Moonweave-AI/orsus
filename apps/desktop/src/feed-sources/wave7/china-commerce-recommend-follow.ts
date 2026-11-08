/** Native AliExpress recommendations and selected followed-store updates in separate browser sessions. */
import { defineFeedSource, FeedAuthRequiredError, FeedUnavailableError, type FeedCommand, type LocalFeedReader } from '../../feed-descriptor.ts'
import { aliExpressSellerArrivals } from '../wave6/commerce-account-providers.ts'
import { capturePage } from '../wave4/d06-capture.ts'
import { aliExpressActorPage } from './ali-express-actor.ts'

const origin = 'https://www.aliexpress.com'
const selection = /^(?:https:\/\/www\.aliexpress\.com\/store\/)?([1-9][0-9]{0,19})\/?$/u

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value)) : undefined
}

const readRecommendations: LocalFeedReader = async ({ page }) => {
  if (!page) throw new FeedUnavailableError('AliExpress recommendations require the anonymous browser')
  const rows = await capturePage(page, {
    pageUrl: 'https://best.aliexpress.com/', apiOrigin: 'https://recom-acs.aliexpress.com',
    apiPath: '/h5/mtop.relationrecommend.aliexpressrecommend.recommend/1.0/',
    label: 'AliExpress More to love recommendations', auth: true, authOrigin: 'https://login.aliexpress.com',
    initialize: async (current) => {
      const value: unknown = await current.evaluate(`(() => {
        if (Reflect.get(window, 'runParams')?._pageName_ !== 'affHome') return null;
        const values = name => new URLSearchParams(document.cookie.split(';').map(value => value.trim())
          .find(value => value.startsWith(name + '='))?.slice(name.length + 1));
        return values('xman_us_t').get('sign') === 'y' || values('xman_us_f').get('x_user')?.split('|')[4] ? 'signed-in' : 'guest';
      })()`)
      if (value !== 'guest') throw new FeedUnavailableError('AliExpress public recommendations require a signed-out browser')
    },
    matches: (url, body) => {
      const raw = url.searchParams.get('data') ?? new URLSearchParams(body).get('data')
      if (!raw) return false
      const data = record(JSON.parse(raw))
      const params = typeof data?.params === 'string' ? record(JSON.parse(data.params)) : undefined
      return data?.appId === 668 && params?.page === 1 && params.pageSize === 60
        && params.buyerAliId === '' && params.memberSeq === '' && params.alimid === ''
        && params.platform === 'pc' && params.scenario === 'affPcJustForYou'
    },
    parse: (value) => {
      const payload = record(value)
      const code = Array.isArray(payload?.ret) && typeof payload.ret[0] === 'string' ? payload.ret[0].split('::')[0] : undefined
      if (code === 'FAIL_SYS_TOKEN_EMPTY' || code === 'FAIL_SYS_TOKEN_EXOIRED') return undefined
      if (code === 'FAIL_SYS_SESSION_EXPIRED' || code === 'FAIL_SYS_USER_NOT_LOGIN' || code === 'FAIL_SYS_NEED_LOGIN') {
        throw new FeedAuthRequiredError()
      }
      const result = record(payload?.data)?.result
      const list = Array.isArray(result) && result.length === 1 ? record(record(result[0])?.mods)?.listItems : undefined
      if (code !== 'SUCCESS' || !Array.isArray(list) || list.length === 0) {
        throw new FeedUnavailableError('AliExpress returned no More to love recommendations')
      }
      const rows = list.map((value) => {
        const item = record(value)
        const nativeId = typeof item?.productId === 'number' && Number.isSafeInteger(item.productId) ? String(item.productId) : item?.productId
        const name = record(item?.title)?.displayTitle
        const title = typeof name === 'string' ? name.trim() : ''
        const url = typeof item?.productDetailUrl === 'string' ? URL.parse(item.productDetailUrl, origin) : undefined
        const id = url ? /^\/item\/([1-9][0-9]{9,19})\.html$/u.exec(url.pathname)?.[1] : undefined
        const detailTrace = record(record(item?.trace)?.pdpParams)?.pdp_cdi
        const trace = typeof detailTrace === 'string' ? record(JSON.parse(decodeURIComponent(detailTrace))) : undefined
        // The native card can carry a different productId; pdp_cdi identifies its canonical detail item.
        if (typeof nativeId !== 'string' || !/^[1-9][0-9]{9,19}$/u.test(nativeId) || !id || !title || !url || url.origin !== origin
          || url.username || url.password || (nativeId !== id && trace?.itemId !== id)) {
          throw new FeedUnavailableError('AliExpress returned an invalid recommendation product')
        }
        return { id, title, url: origin + url.pathname, summary: 'AliExpress · More to love' }
      })
      return { rows, more: false }
    },
  }, 60)
  return rows
}

const readFollowedStore: LocalFeedReader = async (context) => {
  const { page, args, actor } = context
  const store = typeof args.store === 'string' ? selection.exec(args.store)?.[1] : undefined
  if (!page || !actor) throw new FeedAuthRequiredError()
  if (!store) throw new FeedUnavailableError('Select a followed AliExpress store number or canonical store URL')
  await page.goto(`${origin}/store/${store}`)
  let membership: Record<string, unknown> | undefined
  for (let poll = 0; poll < 8; poll++) {
    const value: unknown = await page.evaluate(`(() => {
      if (location.origin !== ${JSON.stringify(origin)} || !/^\\/store\\/${store}\\/?$/.test(location.pathname)) return null;
      const values = name => new URLSearchParams(document.cookie.split(';').map(value => value.trim())
        .find(value => value.startsWith(name + '='))?.slice(name.length + 1));
      const actor = values('xman_us_t').get('sign') === 'y' ? values('xman_us_f').get('x_user')?.split('|')[4] : null;
      if (actor !== ${JSON.stringify(actor)}) return { actor };
      const config = Reflect.get(window, 'pageConfig');
      if (!config?.storeId || !config?.ownerMemberId) return null;
      const candidates = [];
      const visited = new Set();
      for (const element of document.querySelectorAll('[data-modulename="pcShopHead"], [data-modulename="pcShopHead"] *')) {
        const key = Object.getOwnPropertyNames(element).find(name => name.startsWith('__reactInternalInstance$') || name.startsWith('__reactFiber$'));
        for (let fiber = key && element[key]; fiber && !visited.has(fiber); fiber = fiber.return) {
          visited.add(fiber);
          for (const props of [fiber.memoizedProps, fiber.stateNode?.props, fiber.stateNode?.state]) {
            const shop = props?.shopInfo;
            if (props?.isLogin === true && String(shop?.sellerId) === String(config.ownerMemberId)
              && String(shop?.shopId) === String(config.storeId) && typeof shop.isFollowed === 'boolean') {
              candidates.push(shop.isFollowed);
            }
          }
        }
      }
      return candidates.length ? { actor, followed: candidates.every(value => value === true) } : null;
    })()`)
    membership = record(value)
    if (membership) break
    if (poll < 7) await page.wait(0.5)
  }
  if (!membership) throw new FeedUnavailableError('AliExpress did not show the selected store follow status')
  if (membership.actor !== actor) throw new FeedAuthRequiredError()
  if (membership.followed !== true) throw new FeedUnavailableError('AliExpress did not confirm that the selected store is followed')
  const items: unknown = await aliExpressSellerArrivals.read(context)
  await page.goto(aliExpressActorPage.url)
  if (!Array.isArray(items) || items.length === 0) throw new FeedUnavailableError('AliExpress returned no followed-store updates')
  return items.map((value) => {
    const item = record(value)
    if (!item) throw new FeedUnavailableError('AliExpress returned an invalid followed-store update')
    return { ...item, summary: `AliExpress · Followed store ${store} · New arrivals` }
  })
}

/** The selected native followed store's first newest-product page; membership is checked before reading updates. */
export const aliExpressFollowedStoreUpdates = {
  ...aliExpressSellerArrivals,
  authPage: aliExpressActorPage,
  origin: aliExpressActorPage.url,
  read: readFollowedStore,
} satisfies FeedCommand

/** The anonymous browser's first native sixty-product More to love recommendation page. */
export const aliExpressHomeRecommendations = {
  driver: 'local', browser: true, authentication: 'anonymous', origin: 'https://best.aliexpress.com/',
  networkOrigins: [origin, 'https://best.aliexpress.com', 'https://recom-acs.aliexpress.com'],
  args: {}, parameters: [], read: readRecommendations,
} satisfies FeedCommand

/** Ordinary-browser additions whose items preserve the platform's product IDs. */
export const chinaCommerceRecommendFollowFeeds = [defineFeedSource('AliExpress', origin, {
  F1: aliExpressHomeRecommendations, F2: aliExpressFollowedStoreUpdates,
})]
