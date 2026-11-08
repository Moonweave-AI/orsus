/** Native Zhihu Salt shelf and chapter search in the signed-in web client. */
import { defineFeedSource, FeedAuthRequiredError, type LocalFeedReader, type OpenCliFeedDescriptor } from '../../feed-descriptor.ts'
import { capture } from './d01-transport.ts'
import { d02ZhihuAuth } from './d02-zhihu.ts'
import { browserFetch, fixedUrl, publicOperation, record, responseJson, text, type D02Item } from './d02-remote.ts'

const ZHIHU = 'https://www.zhihu.com'
const SEARCH_VIEW = '/appview/search/km_general'
const CHAPTER_ID = /^[1-9]\d{15,20}$/
const SHELF_PATH = '/api/vip/pluton/shelves'
const SHELF_PAGES = 3
const SHELF_PAGE_SIZE = 10

function chapterIds(value: unknown): { well: string; id: string } | undefined {
  const source = typeof value === 'string' && value.length <= 2048 ? URL.parse(value) : null
  if (!source || source.username || source.password || source.port || source.hash) return undefined
  if (source.origin === ZHIHU) {
    const canonical = /^\/market\/paid_column\/([1-9]\d{15,20})\/section\/([1-9]\d{15,20})\/?$/.exec(source.pathname)
    if (canonical?.[1] && canonical[2]) return { well: canonical[1], id: canonical[2] }
  }
  const url = source.protocol === 'zhihu:' && source.hostname === 'market' && source.pathname === '/manuscript'
    ? new URL(`/market/manuscript${source.search}`, ZHIHU) : source
  const well = url.searchParams.get('business_id')
  const id = url.searchParams.get('track_id')
  if (url.origin !== ZHIHU || url.pathname !== '/market/manuscript' || url.searchParams.get('sku_type') !== 'paid_column'
    || !well || !id || !CHAPTER_ID.test(well) || !CHAPTER_ID.test(id)
    || !['business_id', 'track_id', 'sku_type'].every(key => url.searchParams.getAll(key).length === 1)) return undefined
  return { well, id }
}

async function searchChapters({ args, page }: Parameters<LocalFeedReader>[0]): Promise<D02Item[]> {
  const query = text(args.resource)
  if (!query || query.length > 200 || !page) throw new Error('Zhihu Salt search query or browser is unavailable')
  const selected = new URL(SEARCH_VIEW, ZHIHU)
  selected.searchParams.set('q', query)
  const result = await capture(page, {
    origin: ZHIHU, path: '/api/v4/search_v3', method: 'GET',
    matches: url => url.searchParams.get('q') === query && url.searchParams.get('t') === 'km_general'
      && url.searchParams.get('offset') === '0',
  }, async (browser) => {
    await browser.goto(selected.href)
    const landed = fixedUrl(await browser.evaluate(() => location.href), ZHIHU)
    if (landed?.pathname === '/signin') throw new FeedAuthRequiredError()
    if (landed?.pathname !== SEARCH_VIEW || landed.searchParams.get('q') !== query) throw new Error('Zhihu Salt search page is unavailable')
  })
  if (!Array.isArray(result.data) || typeof record(result.paging)?.is_end !== 'boolean') throw new Error('Invalid Zhihu Salt search result')
  const items = new Map<string, D02Item>()
  for (const value of result.data) {
    const object = record(record(value)?.object)
    if (object?.commodity_type !== 'paid_column_chapter') continue
    const body = record(object.body)
    const chapter = chapterIds(object.url)
    const title = text(text(body?.title)?.replace(/<[^>]+>/g, ''))
    if (!chapter || !title) throw new Error('Invalid Zhihu Salt search chapter')
    const { well, id } = chapter
    const summary = text(text(body?.description)?.replace(/<[^>]+>/g, ''))
    if (!items.has(id)) items.set(id, { id, title, url: `${ZHIHU}/market/paid_column/${well}/section/${id}`, ...(summary && { summary }) })
  }
  return [...items.values()]
}

async function savedColumns(context: Parameters<LocalFeedReader>[0]): Promise<D02Item[]> {
  const fetcher = browserFetch(context)
  const actor = await d02ZhihuAuth.verifyActor(fetcher)
  const rows = new Map<string, D02Item>()
  for (let page = 0; page < SHELF_PAGES; page++) {
    const offset = page * SHELF_PAGE_SIZE
    const url = new URL(`${SHELF_PATH}?property_type=paid_column&limit=${SHELF_PAGE_SIZE}&offset=${offset}`, ZHIHU)
    const payload = record(await responseJson(fetcher, url))
    const pagination = record(payload?.pagination)
    if (!Array.isArray(payload?.data) || typeof pagination?.is_end !== 'boolean'
      || pagination.offset !== offset || pagination.limit !== SHELF_PAGE_SIZE || payload.data.length > SHELF_PAGE_SIZE
      || typeof pagination.totals !== 'number' || !Number.isSafeInteger(pagination.totals) || pagination.totals < payload.data.length
      || (offset === 0 && !payload.data.length && pagination.totals !== 0)) {
      throw new Error('Invalid Zhihu Salt shelf')
    }
    for (const value of payload.data) {
      const item = record(value)
      const key = text(item?.business_id)
      const title = text(item?.title)
      if (item?.property_type !== 'paid_column' || item.on_shelves !== true || !key || !CHAPTER_ID.test(key) || !title) {
        throw new Error('Invalid Zhihu Salt saved work')
      }
      const id = `well:${key}`
      if (!rows.has(id)) rows.set(id, { id, title, url: `${ZHIHU}/xen/market/remix/paid_column/${key}` })
    }
    if (pagination.is_end || page + 1 === SHELF_PAGES) break
    const next = fixedUrl(pagination.next, ZHIHU)
    if (!payload.data.length || !next || next.pathname !== SHELF_PATH || next.hash || next.searchParams.size !== 3
      || next.searchParams.get('property_type') !== 'paid_column'
      || next.searchParams.get('limit') !== String(SHELF_PAGE_SIZE)
      || next.searchParams.get('offset') !== String(offset + SHELF_PAGE_SIZE)) throw new Error('Invalid Zhihu Salt shelf continuation')
  }
  if (await d02ZhihuAuth.verifyActor(fetcher) !== actor) throw new FeedAuthRequiredError()
  return [...rows.values()]
}

/** The current account's saved Salt columns and native first-page chapter search. */
export const d02SaltFeeds: readonly OpenCliFeedDescriptor[] = [
  defineFeedSource('知乎盐选', ZHIHU, {
    F6: {
      driver: 'local', browser: true, origin: ZHIHU, args: {}, networkOrigins: [ZHIHU],
      maxRequests: SHELF_PAGES + 2, authentication: 'required', authCookies: d02ZhihuAuth, read: savedColumns,
    },
  }, {
    loginUrl: `${ZHIHU}/signin`,
    search: {
      flow: 'F2',
      command: { ...publicOperation(ZHIHU, 'query', searchChapters), browser: true, authentication: 'required', authCookies: d02ZhihuAuth },
    },
  }),
]
