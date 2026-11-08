/** AliExpress's official Bestsellers and signed-in product wishlist. */
import { defineFeedSource, FeedAuthRequiredError, type LocalFeedReader } from '../../feed-descriptor.ts'
import { capturePage } from './d06.ts'

const commerceOrigin = 'https://www.aliexpress.com'
const bestsellers = `${commerceOrigin}/ssr/300001995/N3KsYt2f3a?disableNav=YES&pha_manifest=ssr&_immersiveMode=true`
const wishlist = `${commerceOrigin}/p/wish-manage/index.html`
const wishlistLogin = '/p/ug-login-page/login.html'

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
}

function wishlistRows(payload: unknown) {
  const response = record(payload)
  const code = Array.isArray(response?.ret) && typeof response.ret[0] === 'string' ? response.ret[0].split('::')[0] : ''
  if (code === 'FAIL_SYS_TOKEN_EMPTY' || code === 'FAIL_SYS_TOKEN_EXOIRED') return undefined
  if (code === 'FAIL_SYS_SESSION_EXPIRED' || code === 'FAIL_SYS_USER_NOT_LOGIN' || code === 'FAIL_SYS_NEED_LOGIN') {
    throw new FeedAuthRequiredError()
  }
  const data = record(response?.data)
  if (code !== 'SUCCESS' || data?.succeed !== true) throw new Error('AliExpress did not return a signed-in wishlist')
  const content = record(record(data.mods)?.itemList)?.content
  if (content === undefined && record(data.pageInfo)?.totalResults === 0) return { rows: [], more: false }
  if (!Array.isArray(content)) throw new Error('AliExpress wishlist is missing its product cards')
  const rows = []
  for (const entry of content) {
    const card = record(entry)
    const item = record(card?.data) ?? card
    const title = record(item?.title)?.displayTitle
    const id = typeof item?.productId === 'number' && Number.isSafeInteger(item.productId) ? String(item.productId) : item?.productId
    const rawUrl = typeof item?.productDetailUrl === 'string' ? item.productDetailUrl : ''
    const link = URL.parse(rawUrl, commerceOrigin)
    if (typeof id !== 'string' || !/^\d{10,20}$/.test(id) || typeof title !== 'string' || !title.trim()
      || !link || link.origin !== commerceOrigin || link.username || link.password || link.pathname !== `/item/${id}.html`) continue
    rows.push({ id, title: title.trim(), url: link.origin + link.pathname })
  }
  if (content.length > 0 && !rows.length) throw new Error('AliExpress wishlist had no recognizable products')
  return { rows, more: false }
}

const readWishlist: LocalFeedReader = async ({ page, args }) => {
  if (!page) throw new Error('AliExpress wishlist requires the signed-in browser')
  const limit = typeof args.limit === 'number' ? args.limit : 20
  return capturePage(page, {
    pageUrl: wishlist, apiOrigin: 'https://acs.aliexpress.com', apiPath: '/h5/mtop.ae.wishlist.allitems.render/1.0/',
    label: 'AliExpress wishlist', auth: true, authPath: wishlistLogin, jsonp: true,
    matches: (url, body) => {
      const raw = url.searchParams.get('data') ?? new URLSearchParams(body).get('data')
      if (!raw) return false
      const request = record(JSON.parse(raw))
      return String(request?.wishGroupId) === '0' && String(request?.pageIndex) === '1' && !request?.spreadId
    },
    parse: wishlistRows,
  }, limit)
}

function bestsellersUrl(value: unknown): boolean {
  if (typeof value !== 'string' || !URL.canParse(value)) return false
  const actual = new URL(value)
  const expected = new URL(bestsellers)
  return actual.origin === expected.origin && actual.pathname === expected.pathname && !actual.username && !actual.password
    && [...expected.searchParams].every(([key, setting]) => actual.searchParams.get(key) === setting)
}

const readBestsellers: LocalFeedReader = async ({ page, args }) => {
  if (!page) throw new Error('AliExpress Bestsellers requires the platform browser')
  const limit = typeof args.limit === 'number' ? args.limit : 30

  // The provider's Bestsellers link loads in Chromium, while direct HTTP returns its error page.
  await page.goto(bestsellers)
  const result: unknown = await page.evaluate(`(() => {
    const rows = [];
    const seen = new Set();
    if (document.title.trim() !== 'Bestsellers') return { url: location.href, rows };
    for (const card of document.querySelectorAll('a.productContainer[id][href]')) {
      const url = new URL(card.href);
      if (url.origin !== ${JSON.stringify(commerceOrigin)} || url.username || url.password) continue;
      const id = /^\\/item\\/(\\d{10,20})\\.html$/.exec(url.pathname)?.[1];
      const title = card.querySelector('[aria-label]')?.getAttribute('aria-label')?.trim();
      if (!id || card.id !== id || !title || seen.has(id)) continue;
      seen.add(id);
      rows.push({ id, title: title.slice(0, 512), url: url.origin + url.pathname });
      if (rows.length >= ${limit}) break;
    }
    return { url: location.href, rows };
  })()`)
  if (!result || typeof result !== 'object' || !('url' in result) || !bestsellersUrl(result.url)
    || !('rows' in result) || !Array.isArray(result.rows) || !result.rows.length) {
    throw new Error('AliExpress did not show a recognizable Bestsellers list')
  }
  const values: readonly unknown[] = result.rows
  return values.map((value) => {
    const row = record(value)
    if (typeof row?.id !== 'string' || typeof row.title !== 'string' || typeof row.url !== 'string') {
      throw new Error('AliExpress did not show a recognizable Bestsellers list')
    }
    return { id: row.id, title: row.title, url: row.url }
  })
}

/** Browser-backed AliExpress flows. */
export const wave4D20Feeds = [defineFeedSource('AliExpress', commerceOrigin, {
  F4: {
    driver: 'local', browser: true, authentication: 'anonymous', args: { limit: 30 },
    parameters: [{ name: 'limit' }], read: readBestsellers,
  },
  F6: {
    driver: 'local', browser: true, authentication: 'required', args: { limit: 20 },
    origin: wishlist,
    authPage: {
      url: wishlist,
      async verifyActor(page) {
        const actor = await page.evaluate<unknown>(`(() => {
          if (location.pathname === ${JSON.stringify(wishlistLogin)}) return null;
          if (location.pathname !== '/p/wish-manage/index.html') throw new Error('Unexpected AliExpress account page');
          const cookies = document.cookie.split(';').map(cookie => cookie.trim());
          const values = name => new URLSearchParams(cookies.find(cookie => cookie.startsWith(name + '='))?.slice(name.length + 1));
          if (values('xman_us_t').get('sign') !== 'y') return null;
          return values('xman_us_f').get('x_user')?.split('|')[4];
        })()`)
        if (actor === null) return null
        if (typeof actor !== 'string' || !/^[1-9][0-9]{0,19}$/.test(actor)) throw new Error('AliExpress did not verify the current account')
        return actor
      },
    },
    parameters: [{ name: 'limit' }], read: readWishlist,
  },
}, { loginUrl: wishlist })]
