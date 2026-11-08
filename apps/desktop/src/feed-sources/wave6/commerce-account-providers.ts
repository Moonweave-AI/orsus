/** Native AliExpress seller arrivals from the ordinary signed-in storefront browser. */
import { defineFeedSource, FeedAuthRequiredError, FeedUnavailableError, type FeedCommand, type LocalFeedReader } from '../../feed-descriptor.ts'
import { capturePage } from '../wave4/d06-capture.ts'
import { wave4D20Feeds } from '../wave4/d20.ts'

const origin = 'https://www.aliexpress.com'
const apiPath = '/h5/mtop.ae.shop.search.product.group/1.0/'
const selection = /^(?:https:\/\/www\.aliexpress\.com\/store\/)?([1-9][0-9]{0,19})\/?$/u
const identifier = /^[1-9][0-9]{0,19}$/u
const account = wave4D20Feeds[0]?.commands.F6?.authPage
if (!account) throw new Error('AliExpress arrivals require the existing browser account verifier')

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
}

function id(value: unknown): string | undefined {
  const text = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : value
  return typeof text === 'string' && identifier.test(text) ? text : undefined
}

const readArrivals: LocalFeedReader = async ({ page, args }) => {
  const store = typeof args.store === 'string' ? selection.exec(args.store)?.[1] : undefined
  if (!page || !store) throw new FeedUnavailableError('Select an AliExpress store number or canonical store URL')
  const pageUrl = `${origin}/store/${store}/pages/all-items.html?shop_sortType=new_desc`
  let owner: { store: string; seller: string } | undefined
  const rows = await capturePage(page, {
    pageUrl, apiOrigin: 'https://acs.aliexpress.com', apiPath, label: 'AliExpress seller arrivals',
    auth: true, authOrigin: 'https://login.aliexpress.com', authPath: '/p/ug-login-page/login.html', jsonp: true,
    initialize: async (current) => {
      const value: unknown = await current.evaluate(`(() => {
        const config = Reflect.get(window, 'pageConfig');
        return config && { store: config.storeId, seller: config.ownerMemberId };
      })()`)
      const config = record(value)
      const selected = id(config?.store)
      const seller = id(config?.seller)
      if (!selected || !seller) throw new FeedUnavailableError('AliExpress did not identify the selected store')
      owner = { store: selected, seller }
    },
    matches: (url, body) => {
      const raw = url.searchParams.get('data') ?? new URLSearchParams(body).get('data')
      if (!raw || !owner) return false
      const request = record(JSON.parse(raw))
      return request?.platform === 'pc' && request.sortType === 'new_desc' && request.currentPage === 1
        && request.pageSize === 40 && request.searchText === '' && request.filterType === '' && request.productGroupId === ''
        && id(request.sellerId) === owner.seller && (id(request.storeNumber) === store || id(request.storeNumber) === owner.store)
    },
    parse: (value) => {
      const payload = record(value)
      const code = Array.isArray(payload?.ret) && typeof payload.ret[0] === 'string' ? payload.ret[0].split('::')[0] : undefined
      if (code === 'FAIL_SYS_TOKEN_EMPTY' || code === 'FAIL_SYS_TOKEN_EXOIRED') return undefined
      if (code === 'FAIL_SYS_SESSION_EXPIRED' || code === 'FAIL_SYS_USER_NOT_LOGIN' || code === 'FAIL_SYS_NEED_LOGIN') {
        throw new FeedAuthRequiredError()
      }
      const data = record(payload?.data)
      if (code !== 'SUCCESS' || !Array.isArray(data?.data) || !data.data.length) {
        throw new FeedUnavailableError('AliExpress returned no seller arrivals')
      }
      const rows = data.data.map((value) => {
        const item = record(value)
        const itemId = id(item?.id)
        const title = typeof item?.subject === 'string' ? item.subject.trim() : undefined
        const link = typeof item?.pcDetailUrl === 'string' ? URL.parse(item.pcDetailUrl, origin) : null
        if (!itemId || !title || !link || link.origin !== origin || link.username || link.password
          || link.pathname !== `/item/${itemId}.html`) throw new FeedUnavailableError('AliExpress returned an invalid seller product')
        return { id: itemId, title, url: origin + link.pathname, summary: `AliExpress · Store ${store} · New arrivals` }
      })
      return { rows, more: false }
    },
  }, 40)
  await page.goto(account.url)
  return rows
}

/** Read the selected store's first native forty-product page in newest-first order, without an issuer application.
 * Product descriptions require the separate same-item detail reader; this stream supplies product titles and links.
 */
export const aliExpressSellerArrivals = {
  driver: 'local', browser: true, authentication: 'required', authPage: account, origin: account.url, args: {}, read: readArrivals,
  input: { kind: 'account', argument: 'store', pattern: '(?:https://www\\.aliexpress\\.com/store/)?[1-9][0-9]{0,19}/?' },
  parameters: [{ name: 'store', required: true }],
} satisfies FeedCommand

/** Additional ordinary-browser commerce account flows for descriptor integration. */
export const commerceAccountProviderFeeds = [defineFeedSource('AliExpress', origin, { F5: aliExpressSellerArrivals })]
