/** Public feeds for wave 2 group b09. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/dsh-web-fetch-http'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { FeedRoute } from '../../routes.ts'
import type { FeedFlow, ParsedFeedItem } from '../../types.ts'

const JUEJIN_USER = /^\d{16,20}$/
const JUEJIN_FRONTEND = '6809637767543259144'
const BSKY_HANDLE = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/
const BSKY_TREND = /^\/profile\/(?:did:plc:[a-z2-7]{24}|[A-Za-z0-9.-]{1,80})\/feed\/[A-Za-z0-9._-]{1,64}$/
const BSKY_GENERATOR = /^at:\/\/(did:plc:[a-z2-7]{24})\/app\.bsky\.feed\.generator\/([A-Za-z0-9._-]{1,64})$/
const KUAISHOU_HOT = JSON.stringify({
  operationName: 'visionHotRank',
  variables: {},
  query: 'query visionHotRank { visionHotRank { result items { id name hotValue } } }',
})
const JUEJIN_FRONTEND_FEED = JSON.stringify({ cate_id: JUEJIN_FRONTEND, limit: 20, sort_type: 300, cursor: '0', id_type: 2 })

function record(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  return Object.fromEntries(Object.entries(value))
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function digits(value: unknown, min: number, max: number): string | undefined {
  const raw = typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? String(value) : text(value)
  if (!raw || raw.length < min || raw.length > max || !/^\d+$/.test(raw)) return undefined
  return raw
}

function unixTime(value: unknown): string | undefined {
  const seconds = typeof value === 'number' && Number.isSafeInteger(value) && value > 0
    ? value
    : typeof value === 'string' && /^\d{10}$/.test(value) ? Number(value) : undefined
  if (seconds === undefined) return undefined
  const date = new Date(seconds * 1000)
  return Number.isFinite(date.getTime()) ? date.toISOString() : undefined
}

function clock(value: unknown): string | undefined {
  const time = text(value)
  return time && /^[0-9 :-]{10,32}$/.test(time) ? time : undefined
}

function parseEastmoneyNews(body: string): readonly ParsedFeedItem[] {
  const payload = record(JSON.parse(body))
  const list = record(payload?.data)?.fastNewsList
  if (payload?.code !== '1' || !Array.isArray(list)) throw new Error('Invalid Eastmoney news')
  return list.flatMap((value): ParsedFeedItem[] => {
    const item = record(value)
    const id = digits(item?.code, 16, 20)
    const title = text(item?.title)
    if (!item || !id || !title) return []
    const publishedAt = clock(item.showTime)
    const summary = text(item.summary)
    return [{ id, title, url: `https://finance.eastmoney.com/a/${id}.html`, ...(publishedAt && { publishedAt }), ...(summary && summary !== title && { summary }) }]
  })
}

function parseEastmoneySectors(body: string): readonly ParsedFeedItem[] {
  const payload = record(JSON.parse(body))
  const rows = record(payload?.data)?.diff
  if (payload?.rc !== 0 || !Array.isArray(rows)) throw new Error('Invalid Eastmoney sectors')
  return rows.flatMap((value): ParsedFeedItem[] => {
    const item = record(value)
    const id = text(item?.f12)
    const title = text(item?.f14)
    if (!id || !/^BK\d{3,8}$/.test(id) || !title) return []
    return [{ id, title, url: `https://quote.eastmoney.com/bk/90.${id}.html` }]
  })
}

function parseEastmoneyAnnouncements(body: string): readonly ParsedFeedItem[] {
  const payload = record(JSON.parse(body))
  const list = record(payload?.data)?.list
  if (payload?.success !== 1 || !Array.isArray(list)) throw new Error('Invalid Eastmoney announcements')
  return list.flatMap((value): ParsedFeedItem[] => {
    const item = record(value)
    const id = text(item?.art_code)
    const title = text(item?.title)
    const stock = text(record(Array.isArray(item?.codes) ? item.codes[0] : undefined)?.stock_code)
    if (!id || !/^AN\d{12,24}$/.test(id) || !title || !stock || !/^\d{6}$/.test(stock)) return []
    const publishedAt = clock(item?.notice_date)
    return [{ id, title, url: `https://data.eastmoney.com/notices/detail/${stock}/${id}.html`, ...(publishedAt && { publishedAt }) }]
  })
}

function parseDouyinFeed(body: string): readonly ParsedFeedItem[] {
  const payload = record(JSON.parse(body))
  const list = payload?.aweme_list
  if (payload?.status_code !== 0 || !Array.isArray(list)) throw new Error('Invalid Douyin feed')
  return list.flatMap((value): ParsedFeedItem[] => {
    const item = record(value)
    const id = digits(item?.aweme_id, 15, 22)
    const title = text(item?.desc) ?? text(item?.caption)
    if (!id || !title) return []
    const publishedAt = unixTime(item?.create_time)
    return [{ id, title, url: `https://www.douyin.com/video/${id}`, ...(publishedAt && { publishedAt }) }]
  })
}

function parseDouyinHot(body: string): readonly ParsedFeedItem[] {
  const payload = record(JSON.parse(body))
  const list = record(payload?.data)?.word_list
  if (payload?.status_code !== 0 || !Array.isArray(list)) throw new Error('Invalid Douyin hot list')
  return list.flatMap((value): ParsedFeedItem[] => {
    const item = record(value)
    const id = digits(item?.sentence_id, 1, 20)
    const title = text(item?.word)
    if (!id || !title || title.length > 80) return []
    const publishedAt = unixTime(item?.event_time)
    return [{ id, title, url: `https://www.douyin.com/search/${encodeURIComponent(title)}`, ...(publishedAt && { publishedAt }) }]
  })
}

function parseKuaishouHot(body: string): readonly ParsedFeedItem[] {
  const rank = record(record(record(JSON.parse(body))?.data)?.visionHotRank)
  const items = rank?.items
  if (rank?.result !== 1 || !Array.isArray(items)) throw new Error('Invalid Kuaishou hot rank')
  return items.flatMap((value): ParsedFeedItem[] => {
    const item = record(value)
    const title = text(item?.name)
    const id = text(item?.id) ?? title
    if (!title || !id || title.length > 80 || id.length > 80 || /[\u0000-\u001f]/.test(title)) return []
    return [{ id, title, url: `https://www.kuaishou.com/search/video?searchKey=${encodeURIComponent(title)}` }]
  })
}

function parseBlueskyFollows(body: string): readonly ParsedFeedItem[] {
  const follows = record(JSON.parse(body))?.follows
  if (!Array.isArray(follows)) throw new Error('Invalid Bluesky follows')
  return follows.flatMap((value): ParsedFeedItem[] => {
    const item = record(value)
    const handle = text(item?.handle)?.toLowerCase()
    if (!handle || !BSKY_HANDLE.test(handle)) return []
    const title = text(item?.displayName) ?? handle
    const summary = text(item?.description)
    return [{ id: handle, title, url: `https://bsky.app/profile/${encodeURIComponent(handle)}`, ...(summary && { summary }) }]
  })
}

function parseBlueskyFeeds(body: string): readonly ParsedFeedItem[] {
  const feeds = record(JSON.parse(body))?.feeds
  if (!Array.isArray(feeds)) throw new Error('Invalid Bluesky feeds')
  return feeds.flatMap((value): ParsedFeedItem[] => {
    const item = record(value)
    const uri = text(item?.uri)
    const match = uri ? BSKY_GENERATOR.exec(uri) : undefined
    const handle = text(record(item?.creator)?.handle)?.toLowerCase()
    const rkey = match?.[2]
    if (!uri || !match || !rkey || !handle || !BSKY_HANDLE.test(handle)) return []
    const title = text(item?.displayName) ?? rkey
    const summary = text(item?.description)
    return [{ id: uri, title, url: `https://bsky.app/profile/${encodeURIComponent(handle)}/feed/${encodeURIComponent(rkey)}`, ...(summary && { summary }) }]
  })
}

function parseBlueskyTrends(body: string): readonly ParsedFeedItem[] {
  const topics = record(JSON.parse(body))?.topics
  if (!Array.isArray(topics)) throw new Error('Invalid Bluesky trends')
  return topics.flatMap((value): ParsedFeedItem[] => {
    const item = record(value)
    const link = text(item?.link)
    const title = text(item?.topic) ?? text(item?.displayName)
    if (!link || !BSKY_TREND.test(link) || !title) return []
    const summary = text(item?.description)
    return [{ id: link, title, url: `https://bsky.app${link}`, ...(summary && { summary }) }]
  })
}

function parseJuejinArticles(body: string): readonly ParsedFeedItem[] {
  const payload = record(JSON.parse(body))
  if (!payload || payload.err_no !== 0 || !Array.isArray(payload.data)) throw new Error('Invalid Juejin articles')
  return payload.data.flatMap((value): ParsedFeedItem[] => {
    const item = record(value)
    const info = record(item?.article_info)
    const id = digits(item?.article_id, 16, 20) ?? digits(info?.article_id, 16, 20)
    const title = text(info?.title)
    if (!id || !title) return []
    const publishedAt = unixTime(info?.ctime)
    const summary = text(info?.brief_content)
    return [{ id, title, url: `https://juejin.cn/post/${id}`, ...(publishedAt && { publishedAt }), ...(summary && { summary }) }]
  })
}

function parseJuejinFollows(body: string): readonly ParsedFeedItem[] {
  const payload = record(JSON.parse(body))
  const rows = record(payload?.data)?.data
  if (!payload || payload.err_no !== 0 || !Array.isArray(rows)) throw new Error('Invalid Juejin follows')
  return rows.flatMap((value): ParsedFeedItem[] => {
    const item = record(value)
    const id = digits(item?.user_id, 16, 20)
    const title = text(item?.user_name)
    if (!id || !title) return []
    const summary = text(item?.description)
    return [{ id, title, url: `https://juejin.cn/user/${id}`, ...(summary && { summary }) }]
  })
}

async function readJuejin(url: URL, fetcher: typeof fetch): Promise<readonly ParsedFeedItem[]> {
  const userId = url.searchParams.get('user_id')
  if (!userId || !JUEJIN_USER.test(userId)) throw new Error('Invalid Juejin user')
  const headers = { accept: 'application/json', 'user-agent': DEFAULT_USER_AGENT }
  if (url.pathname === '/user_api/v1/follow/followees') {
    const response = await fetcher(url, { headers })
    if (!response.ok) throw new Error(`Juejin follows returned HTTP ${response.status}`)
    return parseJuejinFollows(await response.text())
  }
  if (url.pathname === '/content_api/v1/article/query_list') {
    const response = await fetcher(url, {
      method: 'POST', headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ cursor: '0', sort_type: 2, user_id: userId }),
    })
    if (!response.ok) throw new Error(`Juejin articles returned HTTP ${response.status}`)
    return parseJuejinArticles(await response.text())
  }
  throw new Error('Invalid Juejin user')
}

function juejinUser(input: string, flow: FeedFlow): URL | undefined {
  if ((flow !== 'F2' && flow !== 'F5') || !JUEJIN_USER.test(input)) return undefined
  if (flow === 'F2') return new URL(`https://api.juejin.cn/user_api/v1/follow/followees?user_id=${input}&cursor=0&limit=20`)
  return new URL(`https://api.juejin.cn/content_api/v1/article/query_list?user_id=${input}`)
}

/** Fixed public endpoints for this group. */
export const publicRoutes: readonly FeedRoute[] = [
  { sourceName: '东方财富', flow: 'F1', url: 'https://np-listapi.eastmoney.com/comm/web/getFastNewsList?client=web&biz=web_724&fastColumn=102&sortEnd=&pageSize=20&req_trace=1', userAgent: DEFAULT_USER_AGENT, parse: parseEastmoneyNews },
  { sourceName: '东方财富', flow: 'F3', url: 'https://push2.eastmoney.com/api/qt/clist/get?pn=1&pz=20&po=1&np=1&fltt=2&invt=2&fid=f3&fs=m:90+t:2&fields=f12,f14,f2,f3', userAgent: DEFAULT_USER_AGENT, parse: parseEastmoneySectors },
  { sourceName: '东方财富', flow: 'F5', url: 'https://np-anotice-stock.eastmoney.com/api/security/ann?page_size=20&page_index=1&ann_type=SHA,SZA,BJA&client_source=web&f_node=0&s_node=0', userAgent: DEFAULT_USER_AGENT, parse: parseEastmoneyAnnouncements },
  { sourceName: '抖音', flow: 'F1', url: 'https://aweme.snssdk.com/aweme/v1/feed/?type=0&max_cursor=0&min_cursor=0&count=6&aid=1128', userAgent: DEFAULT_USER_AGENT, parse: parseDouyinFeed },
  { sourceName: '抖音', flow: 'F4', url: 'https://aweme.snssdk.com/aweme/v1/hot/search/list/?aid=1128', userAgent: DEFAULT_USER_AGENT, parse: parseDouyinHot },
  { sourceName: '快手', flow: 'F4', url: 'https://www.kuaishou.com/graphql', userAgent: DEFAULT_USER_AGENT, postJson: KUAISHOU_HOT, parse: parseKuaishouHot },
  { sourceName: '稀土掘金', flow: 'F3', url: 'https://api.juejin.cn/recommend_api/v1/article/recommend_cate_feed', userAgent: DEFAULT_USER_AGENT, postJson: JUEJIN_FRONTEND_FEED, parse: parseJuejinArticles },
  { sourceName: 'Bluesky', flow: 'F2', url: 'https://public.api.bsky.app/xrpc/app.bsky.graph.getFollows?actor=bsky.app&limit=20', userAgent: DEFAULT_USER_AGENT, parse: parseBlueskyFollows },
  { sourceName: 'Bluesky', flow: 'F3', url: 'https://public.api.bsky.app/xrpc/app.bsky.unspecced.getPopularFeedGenerators?limit=20', userAgent: DEFAULT_USER_AGENT, parse: parseBlueskyFeeds },
  { sourceName: 'Bluesky', flow: 'F4', url: 'https://public.api.bsky.app/xrpc/app.bsky.unspecced.getTrendingTopics', userAgent: DEFAULT_USER_AGENT, parse: parseBlueskyTrends },
]

/** Resource-selected endpoints for this group. */
export const inputSources: ReadonlyMap<string, FeedInputAdapter> = new Map([
  ['稀土掘金', {
    input: 'account', flows: ['F2', 'F5'], format: 'json', fixedOrigin: 'https://api.juejin.cn', maxRequests: 1, readFixed: readJuejin,
    resolve: juejinUser,
  }],
])
