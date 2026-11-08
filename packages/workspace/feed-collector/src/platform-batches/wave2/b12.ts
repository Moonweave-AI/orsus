/** Public feeds for wave 2 group b12. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/dsh-web-fetch-http'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { FeedRoute } from '../../routes.ts'
import type { ParsedFeedItem } from '../../types.ts'

const MIYOUSHE_GAME: Readonly<Record<string, string>> = {
  '1': 'bh3',
  '2': 'ys',
  '3': 'bh2',
  '4': 'wd',
  '5': 'dby',
  '6': 'sr',
  '8': 'zzz',
}

function record(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  return Object.fromEntries(Object.entries(value))
}

function readJson(body: string, message: string): unknown {
  try {
    return JSON.parse(body)
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error(message)
    throw error
  }
}

function digits(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return String(value)
  if (typeof value === 'string' && /^[1-9][0-9]*$/.test(value)) return value
  return undefined
}

function uuid(value: unknown): string | undefined {
  return typeof value === 'string' && /^[0-9a-f]{32}$/i.test(value) ? value.toLowerCase() : undefined
}

function plain(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const text = value.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()
  return text || undefined
}

function decodeHtml(value: string): string {
  return value
    .replace(/&#(\d+);/g, (match, code: string) => {
      const point = Number(code)
      return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : match
    })
    .replace(/&#x([0-9a-f]+);/gi, (match, code: string) => {
      const point = Number.parseInt(code, 16)
      return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : match
    })
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&apos;', "'")
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&')
}

function unixTime(value: unknown): string | undefined {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) return undefined
  const millis = value > 10_000_000_000 ? value : value * 1000
  const date = new Date(millis)
  return Number.isFinite(date.getTime()) ? date.toISOString() : undefined
}

function nowcoderRows(body: string, message: string, key: 'records' | 'result'): unknown[] {
  const root = record(readJson(body, message))
  const data = record(root?.data)
  if (!root || root.success !== true || !data || !Array.isArray(data[key])) throw new Error(message)
  return data[key]
}

function nowcoderPost(value: unknown): ParsedFeedItem[] {
  const row = record(value)
  if (!row) return []
  if (row.contentType === 250) {
    const post = record(row.contentData)
    const id = digits(post?.id)
    const title = plain(post?.title)
    const identity = uuid(post?.uuid)
    if (!post || !id || !title || !identity || (row.contentId !== undefined && digits(row.contentId) !== id)) return []
    const publishedAt = unixTime(post.createTime)
    return [{ id, title, url: `https://www.nowcoder.com/discuss/${id}`, ...(publishedAt && { publishedAt }) }]
  }
  if (row.contentType === 74) {
    const post = record(row.momentData)
    const id = uuid(post?.uuid)
    const title = plain(post?.title)
    if (!post || !id || !title) return []
    const publishedAt = unixTime(post.createdAt)
    return [{ id, title, url: `https://www.nowcoder.com/feed/main/detail/${id}`, ...(publishedAt && { publishedAt }) }]
  }
  return []
}

function parseNowcoderRecommend(body: string): readonly ParsedFeedItem[] {
  return nowcoderRows(body, 'Invalid Nowcoder recommendations', 'records').flatMap(nowcoderPost)
}

function parseNowcoderTopics(body: string): readonly ParsedFeedItem[] {
  return nowcoderRows(body, 'Invalid Nowcoder topics', 'result').flatMap((value): ParsedFeedItem[] => {
    const topic = record(value)
    const id = uuid(topic?.uuid)
    const title = plain(topic?.content)
    if (!id || !title) return []
    return [{ id, title, url: `https://www.nowcoder.com/creation/subject/${id}` }]
  })
}

function parseNowcoderTrending(body: string): readonly ParsedFeedItem[] {
  return nowcoderRows(body, 'Invalid Nowcoder trending', 'result').flatMap((value): ParsedFeedItem[] => {
    const post = record(value)
    const title = plain(post?.title)
    const id = digits(post?.id)
    const identity = uuid(post?.uuid)
    if (!post || !title || !id || !identity) return []
    if (post.type === 0) return [{ id, title, url: `https://www.nowcoder.com/discuss/${id}` }]
    if (post.type === 74) return [{ id: identity, title, url: `https://www.nowcoder.com/feed/main/detail/${identity}` }]
    return []
  })
}

function miyousheList(body: string, message: string): unknown[] {
  const root = record(readJson(body, message))
  const data = record(root?.data)
  if (!root || root.retcode !== 0 || !data || !Array.isArray(data.list)) throw new Error(message)
  return data.list
}

function miyoushePost(value: unknown): ParsedFeedItem[] {
  const post = record(record(value)?.post)
  const id = digits(post?.post_id)
  const title = plain(post?.subject)
  const game = typeof post?.game_id === 'number' ? MIYOUSHE_GAME[String(post.game_id)] : undefined
  if (!id || !title || !game) return []
  const publishedAt = unixTime(post?.created_at)
  return [{ id, title, url: `https://www.miyoushe.com/${game}/article/${id}`, ...(publishedAt && { publishedAt }) }]
}

function parseMiyousheForum(body: string): readonly ParsedFeedItem[] {
  return miyousheList(body, 'Invalid Miyoushe forum').flatMap(miyoushePost)
}

function parseMiyousheOfficial(body: string): readonly ParsedFeedItem[] {
  return miyousheList(body, 'Invalid Miyoushe official posts').flatMap((value): ParsedFeedItem[] => {
    const post = record(value)
    const id = digits(post?.post_id)
    const title = plain(post?.subject)
    if (!id || !title) return []
    return [{ id, title, url: `https://www.miyoushe.com/ys/article/${id}` }]
  })
}

function huodongxingEvents(body: string, medium: string): readonly ParsedFeedItem[] {
  const items: ParsedFeedItem[] = []
  const seen = new Set<string>()
  for (const match of body.matchAll(/<a\b[^>]*href="([^"]*\/event\/(\d+)[^"]*)"[^>]*>([\s\S]*?)<\/a>/gi)) {
    const href = decodeHtml(match[1] ?? '')
    const id = match[2] ?? ''
    const url = URL.parse(href, 'https://www.huodongxing.com')
    if (!/^[1-9][0-9]{5,20}$/.test(id) || !url || url.searchParams.get('utm_medium') !== medium || seen.has(id)) continue
    const inner = match[3] ?? ''
    const alt = /alt="([^"]*)"/.exec(inner)?.[1]
    const title = decodeHtml(alt && alt.trim() ? alt : inner.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim()
    if (!title) continue
    seen.add(id)
    items.push({ id, title, url: `https://www.huodongxing.com/event/${id}` })
  }
  if (items.length === 0) throw new Error('Invalid Huodongxing events')
  return items
}

function ctripCards(body: string, kind: 'tour' | 'flight'): readonly ParsedFeedItem[] {
  const items: ParsedFeedItem[] = []
  const seen = new Set<string>()
  for (const match of body.matchAll(/<a\b([^>]*)>/gi)) {
    const attrs = match[1] ?? ''
    const href = decodeHtml(/href="([^"]*)"/.exec(attrs)?.[1] ?? '')
    const label = decodeHtml(/aria-label="([^"]*)"/.exec(attrs)?.[1] ?? '')
    const url = URL.parse(href)
    if (!url || url.protocol !== 'https:' || url.username || url.password) continue
    if (kind === 'tour' && url.hostname === 'vacations.ctrip.com') {
      const id = /^\/tour\/detail\/(p[0-9]+s[0-9]+)\.html$/.exec(url.pathname)?.[1]
      const title = /^跟团游名称:([^,]+),价格/.exec(label)?.[1]?.trim()
      if (!id || !title || seen.has(id)) continue
      seen.add(id)
      items.push({ id, title, url: `https://vacations.ctrip.com/tour/detail/${id}.html` })
    }
    if (kind === 'flight' && url.hostname === 'flights.ctrip.com') {
      const id = /^\/itinerary\/roundtrip\/([A-Z]{3}-[A-Z]{3})$/.exec(url.pathname)?.[1]
      const title = /^(.+?),价格/.exec(label)?.[1]?.trim()
      if (!id || !title || seen.has(id)) continue
      seen.add(id)
      items.push({ id, title, url: `https://flights.ctrip.com/itinerary/roundtrip/${id}` })
    }
  }
  if (items.length === 0) throw new Error(kind === 'tour' ? 'Invalid Ctrip tours' : 'Invalid Ctrip flight deals')
  return items
}

function route(sourceName: string, flow: FeedRoute['flow'], url: string, parse: NonNullable<FeedRoute['parse']>): FeedRoute {
  return { sourceName, flow, url, userAgent: DEFAULT_USER_AGENT, parse }
}

/** Fixed public endpoints for this group. */
export const publicRoutes: readonly FeedRoute[] = [
  route('牛客求职讨论流', 'F1', 'https://gw-c.nowcoder.com/api/sparta/home/recommend?page=1&size=20', parseNowcoderRecommend),
  route('牛客求职讨论流', 'F3', 'https://gw-c.nowcoder.com/api/sparta/subject/hot-subject', parseNowcoderTopics),
  route('牛客求职讨论流', 'F4', 'https://gw-c.nowcoder.com/api/sparta/hot-search/top-hot-pc', parseNowcoderTrending),
  route('米游社', 'F3', 'https://bbs-api.miyoushe.com/post/wapi/getForumPostList?forum_id=26&is_good=false&is_hot=false&page_size=20&sort_type=1', parseMiyousheForum),
  route('米游社', 'F4', 'https://bbs-api.miyoushe.com/post/wapi/getForumPostList?forum_id=26&is_good=false&is_hot=true&page_size=20&sort_type=1', parseMiyousheForum),
  route('米游社', 'F5', 'https://bbs-api.miyoushe.com/post/wapi/getOfficialRecommendedPosts?gids=2&page_size=20', parseMiyousheOfficial),
  route('活动行', 'F1', 'https://www.huodongxing.com/', body => huodongxingEvents(body, '猜你喜欢')),
  route('活动行', 'F4', 'https://www.huodongxing.com/ranklist', body => huodongxingEvents(body, '活动人气排行榜')),
  route('携程', 'F1', 'https://www.ctrip.com/', body => ctripCards(body, 'tour')),
  route('携程', 'F4', 'https://www.ctrip.com/', body => ctripCards(body, 'flight')),
]

/** Resource-selected endpoints for this group. */
export const inputSources: ReadonlyMap<string, FeedInputAdapter> = new Map()
