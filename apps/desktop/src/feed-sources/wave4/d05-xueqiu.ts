/** Snowball stock discussions and popularity data from the publisher's browser endpoints. */
import { defineFeedSource, FeedAuthRequiredError, type FeedPageActor, type LocalFeedReader } from '../../feed-descriptor.ts'

const origin = 'https://www.xueqiu.com'
const home = `${origin}/`
const stockOrigin = 'https://stock.xueqiu.com'
const symbolPattern = '(?:[A-Z]{2}[0-9]{5,6}|[0-9]{4,6}|[A-Z]{1,5}(?:[.-][A-Z]{1,2})?)'
const symbolMatcher = new RegExp(`^${symbolPattern}$`, 'i')
const numberId = /^[1-9]\d{0,19}$/
const limit = 20

function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
}

function id(value: unknown): string | undefined {
  const candidate = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : value
  return typeof candidate === 'string' && numberId.test(candidate) ? candidate : undefined
}

function postRows(rows: readonly unknown[]) {
  const items = new Map<string, { id: string; title: string; url: string; publishedAt?: string }>()
  for (const value of rows.slice(0, limit)) {
    const row = object(value)
    const post = id(row?.id)
    const author = id(object(row?.user)?.id)
    const label = typeof row?.title === 'string' && row.title.trim() ? row.title : row?.description
    const title = typeof label === 'string' ? label.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 512) : ''
    if (!post || !author || !title || items.has(post)) continue
    const created = row?.created_at
    const date = typeof created === 'number' && created >= 1_000_000_000_000 && created < 10_000_000_000_000 ? created
      : typeof created === 'string' ? Date.parse(created) : NaN
    items.set(post, { id: post, title, url: `${origin}/${author}/${post}`, ...(Number.isFinite(date) && { publishedAt: new Date(date).toISOString() }) })
  }
  if (rows.length && !items.size) throw new Error('No recognized Snowball posts')
  return [...items.values()]
}

const actor: FeedPageActor = {
  url: home,
  verifyActor: page => page.evaluate(async () => {
    if (location.origin !== 'https://www.xueqiu.com' || location.pathname !== '/') throw new Error('Unexpected Snowball account page')
    const cookie = (name: string) => document.cookie.split(';').map(part => part.trim()).find(part => part.startsWith(name + '='))?.slice(name.length + 1)
    const uid = cookie('u')
    if (!uid || !/^[1-9]\d{0,19}$/.test(uid) || uid === cookie('cookiesu')) return null
    const response = await fetch('https://stock.xueqiu.com/v5/stock/portfolio/stock/list.json?size=1&category=1&pid=-1', {
      credentials: 'include', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(4_000),
    })
    if (response.status === 401) return null
    if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) throw new Error('Snowball identity request unavailable')
    const object = (value: unknown): Record<string, unknown> | undefined => value && typeof value === 'object' && !Array.isArray(value)
      ? value as Record<string, unknown> : undefined
    const payload = object(await response.json())
    const code = payload?.error_code ?? 0
    const status = typeof code === 'number' || typeof code === 'string' ? String(code) : undefined
    if (status === '60201' || status === '400016') return null
    if (status !== '0' || !Array.isArray(object(payload?.data)?.stocks)) throw new Error('Invalid Snowball identity response')
    return uid === cookie('u') && uid !== cookie('cookiesu') ? uid : null
  }),
}

async function request(fetcher: typeof fetch, url: URL): Promise<Record<string, unknown>> {
  const response = await fetcher(url, { headers: { accept: 'application/json', ...(url.origin === origin && { 'x-requested-with': 'XMLHttpRequest' }) } })
  if (response.status === 401) throw new FeedAuthRequiredError()
  if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) throw new Error('Snowball feed response unavailable')
  const payload = object(await response.json())
  if (String(payload?.error_code) === '400016') throw new FeedAuthRequiredError()
  const code = payload?.error_code ?? 0
  if (!payload || (code !== '0' && code !== 0)) throw new Error('Snowball feed request rejected')
  return payload
}

const discussions: LocalFeedReader = async ({ args, sessionFetch }) => {
  if (!sessionFetch) throw new FeedAuthRequiredError()
  const symbol = typeof args.symbol === 'string' ? args.symbol.toUpperCase() : ''
  if (!symbolMatcher.test(symbol)) throw new Error('Invalid Snowball stock symbol')
  const url = new URL('/query/v1/symbol/search/status', origin)
  url.search = new URLSearchParams({ symbol, count: String(limit), page: '1', sort: 'time' }).toString()
  const payload = await request(sessionFetch, url)
  const rows = payload.list ?? object(payload.data)?.list
  if (!Array.isArray(rows)) throw new Error('Invalid Snowball stock discussion')
  return postRows(rows)
}

const recommendations: LocalFeedReader = async ({ sessionFetch }) => {
  if (!sessionFetch) throw new FeedAuthRequiredError()
  const url = new URL('/v4/statuses/public_timeline_by_category.json', origin)
  url.search = new URLSearchParams({ since_id: '-1', max_id: '-1', count: String(limit), category: '200', required_status: '1' }).toString()
  const { list } = await request(sessionFetch, url)
  if (!Array.isArray(list)) throw new Error('Invalid Snowball recommendation list')
  const rows = list.slice(0, limit).map((value): unknown => {
    const row = object(value)
    return row?.original_status ?? (typeof row?.data === 'string' ? JSON.parse(row.data) : undefined)
  })
  return postRows(rows)
}

const favorites: LocalFeedReader = async ({ page, sessionFetch }) => {
  if (!page || !sessionFetch) throw new FeedAuthRequiredError()
  const uid = await actor.verifyActor(page)
  if (!uid) throw new FeedAuthRequiredError()
  const items = new Map<string, ReturnType<typeof postRows>[number]>()
  let cursor = -1
  for (let index = 0; index < 2; index++) {
    const url = new URL('/statuses/favorites.json', origin)
    url.search = new URLSearchParams({ since_id: '-1', max_id: String(cursor), size: String(limit), user_id: uid }).toString()
    const payload = await request(sessionFetch, url)
    if (!Array.isArray(payload.items) || typeof payload.next_max_id !== 'number' || !Number.isSafeInteger(payload.next_max_id)) {
      throw new Error('Invalid Snowball favorites list')
    }
    for (const row of postRows(payload.items)) if (!items.has(row.id)) items.set(row.id, row)
    if (payload.next_max_id <= 0) break
    if (!payload.items.length || (cursor > 0 && payload.next_max_id >= cursor)) throw new Error('Invalid Snowball favorites cursor')
    cursor = payload.next_max_id
  }
  if (await actor.verifyActor(page) !== uid) throw new FeedAuthRequiredError()
  return [...items.values()]
}

const popularity: LocalFeedReader = async ({ sessionFetch }) => {
  if (!sessionFetch) throw new Error('Snowball popularity requires a browser page')
  const url = new URL('/v5/stock/hot_stock/list.json', stockOrigin)
  url.search = new URLSearchParams({ size: String(limit), type: '10' }).toString()
  const rows = object((await request(sessionFetch, url)).data)?.items
  if (!Array.isArray(rows) || !rows.length) throw new Error('Invalid Snowball popularity list')
  const items = new Map<string, { id: string; title: string; url: string; summary: string }>()
  for (const [index, value] of rows.slice(0, limit).entries()) {
    const row = object(value)
    const symbol = row?.symbol
    const title = typeof row?.name === 'string' ? row.name.trim().slice(0, 512) : ''
    if (typeof symbol !== 'string' || !symbolMatcher.test(symbol) || !title || items.has(symbol)) continue
    items.set(symbol, { id: symbol, title, url: `${origin}/S/${symbol}`, summary: `人气榜第 ${index + 1} 名` })
  }
  if (!items.size) throw new Error('No recognized Snowball popularity entries')
  return [...items.values()]
}

const privateHome = {
  driver: 'local', browser: true, authentication: 'required', origin: home, authPage: actor, networkOrigins: [origin], args: {},
} as const

/** Account recommendations and saved posts, selected stock discussions, and the native popularity ranking. */
export const xueqiuStockFeeds = defineFeedSource('雪球', origin, {
  F1: { ...privateHome, read: recommendations },
  F3: {
    ...privateHome, read: discussions,
    input: { kind: 'community', argument: 'symbol', pattern: '[A-Za-z0-9.-]{1,12}' },
    parameters: [{ name: 'symbol', required: true }],
  },
  F4: {
    driver: 'local', browser: true, authentication: 'anonymous', origin: home, networkOrigins: [stockOrigin],
    args: {}, read: popularity,
  },
  F6: { ...privateHome, maxRequests: 2, read: favorites },
}, { loginUrl: home })
