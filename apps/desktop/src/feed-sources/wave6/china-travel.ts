/** Fliggy's first native product-search page, using requests made by its normal H5 client. */
import { defineFeedSource, FeedAuthRequiredError, FeedPublicVerificationRequiredError, type LocalFeedReader } from '../../feed-descriptor.ts'
import { capturePage } from '../wave4/d06-capture.ts'

const market = 'https://market.m.taobao.com'
const searchPath = '/app/trip/rx-search-all/pages/list'
const detail = 'https://outfliggys.m.taobao.com/app/trip/rx-travel-detail/pages/index'
const queryPattern = '[^\\r\\n]{1,100}'
const productId = /^[1-9]\d{0,19}$/

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function id(value: unknown): string | undefined {
  const candidate = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : text(value)
  return candidate && productId.test(candidate) ? candidate : undefined
}

function product(value: unknown) {
  const card = record(value)
  if (!['vacation_dx', 'sku_dx', 'scenic_dx'].includes(String(card?.trip_main_busness_type ?? card?.businessType))) return undefined
  const fields = record(card?.fields)
  const selected = id(record(fields?.extendData)?.itemId)
  const title = text(record(fields?.titleStruct)?.text)
  const href = text(record(fields?.jumpInfo)?.url)
  const url = href && URL.parse(href, market)
  if (!selected || !title || !url || url.username || url.password || url.hash
    || !['https://traveldetail.fliggy.com/item.htm', detail].includes(url.origin + url.pathname)
    || url.searchParams.getAll('id').length !== 1 || url.searchParams.get('id') !== selected) return undefined
  return { id: selected, title, url: `${detail}?id=${selected}` }
}

const readSearch: LocalFeedReader = async ({ page, args }) => {
  const query = text(args.query)
  if (!query || !new RegExp(`^${queryPattern}$`).test(query)) throw new Error('Invalid Fliggy product keyword')
  if (!page) throw new Error('Fliggy product search requires the platform browser')
  const target = new URL(searchPath, market)
  target.search = new URLSearchParams({ disableNav: 'YES', keyword: query }).toString()
  try {
    return await capturePage(page, {
      pageUrl: target.href, apiOrigin: 'https://h5api.m.taobao.com', apiPath: '/h5/mtop.trip.search.srp.pattern.render/1.0',
      label: 'Fliggy native product search', auth: true, authOrigin: 'https://login.m.taobao.com', jsonp: true,
      matches(url, body) {
        const serialized = url.searchParams.get('data') ?? (body && new URLSearchParams(body).get('data'))
        const request = serialized && record(JSON.parse(serialized))
        const input = typeof request === 'object' && text(request?.args)
        const search = input && record(JSON.parse(input))
        return !!search && search.keyword === query && search.pageNum === 1 && search.nav === 'AUCTION'
          && !search.conditions && !search.subagg && !search.keywordImg
      },
      parse(payload) {
        const response = record(payload)
        const code = Array.isArray(response?.ret) ? text(response.ret[0])?.split('::')[0] : undefined
        if (code === 'FAIL_SYS_TOKEN_EMPTY' || code === 'FAIL_SYS_TOKEN_EXOIRED') return undefined
        if (['FAIL_SYS_SESSION_EXPIRED', 'FAIL_SYS_USER_NOT_LOGIN', 'FAIL_SYS_NEED_LOGIN'].includes(code ?? '')) {
          throw new FeedAuthRequiredError()
        }
        const data = record(response?.data)
        if (code?.startsWith('RGV') || code?.startsWith('FAIL_SYS_USER_VALIDATE')) {
          const redirect = text(data?.url)
          const login = redirect && URL.parse(redirect)
          if (login && ['https://login.taobao.com', 'https://login.m.taobao.com'].includes(login.origin)) {
            throw new FeedAuthRequiredError()
          }
          throw new FeedPublicVerificationRequiredError()
        }
        if (code !== 'SUCCESS' || !Array.isArray(data?.srps) || typeof data.hasMore !== 'boolean') {
          throw new Error('Fliggy did not return its native product search results')
        }
        const rows = data.srps.flatMap((value) => {
          const group = record(value)
          return Array.isArray(group?.auctions) ? group.auctions.flatMap((value) => {
            const row = product(value)
            return row ? [row] : []
          }) : []
        })
        if (!rows.length) throw new Error('Fliggy did not show identifiable matching products')
        return { rows, more: false }
      },
    }, typeof args.limit === 'number' ? args.limit : 20)
  } catch (error) {
    const current = await page.evaluate<unknown>('location.href')
    const url = typeof current === 'string' && URL.parse(current)
    if (url && ['https://login.taobao.com', 'https://login.m.taobao.com'].includes(url.origin)) throw new FeedAuthRequiredError()
    throw error
  }
}

/** Fliggy search returns first-page travel products readable by its existing same-ID detail command. */
export const wave6ChinaTravelFeeds = [defineFeedSource('飞猪', 'https://www.fliggy.com', {}, {
  search: { flow: 'F1', command: {
    driver: 'local', browser: true, authentication: 'required',
    authCookies: { url: 'https://www.fliggy.com', names: [['_nk_', 'tracknick'], ['_l_g_', 'lgc']] },
    networkOrigins: [market, 'https://h5api.m.taobao.com', 'https://login.taobao.com', 'https://login.m.taobao.com'],
    args: { limit: 20 }, parameters: [{ name: 'limit' }, { name: 'query', required: true }],
    input: { kind: 'query', argument: 'query', pattern: queryPattern }, read: readSearch,
  } },
})]
