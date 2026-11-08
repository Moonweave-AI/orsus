/** Public feeds for wave 3 group c02. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/dsh-web-fetch-http'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { FeedRoute } from '../../routes.ts'
import type { ParsedFeedItem } from '../../types.ts'

const CNBLOGS_TOPVIEWS = 'https://www.cnblogs.com/aggsite/topviews'
const TIKTOK_HASHTAGS = 'https://ads.tiktok.com/CreativeOne/KnowledgeAPI/GetHashtagList'
const TIKTOK_HASHTAG_LIMIT = 20
const TIKTOK_HASHTAG_QUERY = JSON.stringify({ timeRange: 7, countryCode: 'US', page: 1, limit: TIKTOK_HASHTAG_LIMIT })
const YANGSHIPIN_ORIGIN = 'https://m.yangshipin.cn'
const COLUMN_ID = /^[1-9][0-9]{9,19}$/
const POST_HREF = /^https:\/\/www\.cnblogs\.com\/[A-Za-z0-9][A-Za-z0-9_-]{0,63}\/p\/([1-9][0-9]{0,11})(?:\/[A-Za-z0-9_-]{1,120})?$/
const VIDEO_ID = /^[a-z][a-z0-9]{6,24}$/

function decodeHtml(value: string): string {
  return value
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&')
    .replace(/\s+/g, ' ')
    .trim()
}

function record(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  return Object.fromEntries(Object.entries(value))
}

function jsonValue(body: string, message: string): unknown {
  try {
    return JSON.parse(body)
  } catch (error) {
    throw new Error(message, { cause: error })
  }
}

function sliceJson(body: string, start: number, message: string): string {
  let depth = 0
  let quote = false
  let escape = false
  for (let index = start; index < body.length; index++) {
    const char = body.charAt(index)
    if (quote) {
      if (escape) escape = false
      else if (char === '\\') escape = true
      else if (char === '"') quote = false
      continue
    }
    if (char === '"') {
      quote = true
      continue
    }
    if (char === '{') depth++
    else if (char === '}') {
      depth--
      if (depth === 0) return body.slice(start, index + 1)
    }
  }
  throw new Error(message)
}

/** Articles on the 博客园 48-hour reading rank, in page order. */
function parseCnblogsTopViews(body: string): readonly ParsedFeedItem[] {
  const start = body.indexOf('id="post_list"')
  if (!body.includes('48小时阅读排行') || start < 0) throw new Error('Invalid CNBlogs 48-hour ranking')
  const end = body.indexOf('id="pager_bottom"', start)
  const section = body.slice(start, end > start ? end : body.length)
  const seen = new Set<string>()
  const items: ParsedFeedItem[] = []
  for (const block of section.split('class="post-item"').slice(1)) {
    const id = /data-post-id="([1-9][0-9]{0,11})"/.exec(block)?.[1]
    const link = /<a class="post-item-title" href="([^"]*)"[^>]*>([^<]*)<\/a>/.exec(block)
    const href = link?.[1]
    const rawTitle = link?.[2]
    if (!id || !href || !rawTitle) continue
    const title = decodeHtml(rawTitle)
    const pathId = POST_HREF.exec(href)?.[1]
    if (!title || pathId !== id || seen.has(id)) continue
    seen.add(id)
    items.push({ id, title, url: href })
  }
  if (items.length === 0) throw new Error('Invalid CNBlogs 48-hour ranking')
  return items
}

/** United States Creative Center hashtags over seven days, ordered by rank. */
function parseTikTokHashtags(body: string): readonly ParsedFeedItem[] {
  const message = 'Invalid TikTok hashtag ranking'
  const result = record(jsonValue(body, message))
  if (record(result?.BaseResp)?.StatusCode !== 0 || record(result?.pagination)?.page !== 1 || !Array.isArray(result?.items)) {
    throw new Error(message)
  }
  const ranked: { rank: number; item: ParsedFeedItem }[] = []
  const seen = new Set<string>()
  for (const value of result.items) {
    const row = record(value)
    const id = row?.hashtagID
    const name = typeof row?.hashtagName === 'string' ? row.hashtagName.trim() : ''
    const rawRank = row?.rankIndex
    const rank = typeof rawRank === 'number' ? rawRank : typeof rawRank === 'string' && /^\d+$/.test(rawRank) ? Number(rawRank) : 0
    if (typeof id !== 'string' || !/^[1-9][0-9]{0,23}$/.test(id) || !name || !Number.isSafeInteger(rank) || rank < 1 || seen.has(id)) continue
    seen.add(id)
    ranked.push({ rank, item: { id, title: name, url: `https://www.tiktok.com/tag/${encodeURIComponent(name)}` } })
  }
  if (ranked.length === 0) throw new Error(message)
  ranked.sort((left, right) => left.rank - right.rank)
  return ranked.slice(0, TIKTOK_HASHTAG_LIMIT).map(row => row.item)
}

function columnState(body: string): unknown {
  const marker = 'window.__STATE_user__='
  const markerAt = body.indexOf(marker)
  const start = markerAt < 0 ? -1 : body.indexOf('{', markerAt)
  if (start < 0) throw new Error('Invalid Yangshipin column')
  return jsonValue(sliceJson(body, start, 'Invalid Yangshipin column'), 'Invalid Yangshipin column')
}

/** Videos on one 央视频 column page. Rows without a vid or title are dropped. */
function parseYangshipinColumn(body: string): readonly ParsedFeedItem[] {
  const share = record(record(record(columnState(body))?.payloads)?.userShareData)
  const list = share?.video_list
  if (!Array.isArray(list)) throw new Error('Invalid Yangshipin column')
  const seen = new Set<string>()
  const items = list.flatMap((value): ParsedFeedItem[] => {
    const video = record(value)
    const id = typeof video?.vid === 'string' && VIDEO_ID.test(video.vid) ? video.vid : undefined
    const title = typeof video?.title === 'string' ? video.title.replace(/\s+/g, ' ').trim() : undefined
    if (!id || !title || seen.has(id)) return []
    seen.add(id)
    return [{ id, title, url: `${YANGSHIPIN_ORIGIN}/portrait_video?vid=${id}` }]
  })
  if (items.length === 0) throw new Error('Invalid Yangshipin column')
  return items
}

async function readYangshipinColumn(url: URL, fetcher: typeof fetch): Promise<readonly ParsedFeedItem[]> {
  const response = await fetcher(url, { headers: { accept: 'text/html', 'user-agent': DEFAULT_USER_AGENT } })
  if (!response.ok) throw new Error(`Yangshipin returned HTTP ${response.status}`)
  return parseYangshipinColumn(await response.text())
}

/** Fixed public endpoints for this group. */
export const publicRoutes: readonly FeedRoute[] = [
  { sourceName: '博客园', flow: 'F4', url: CNBLOGS_TOPVIEWS, userAgent: DEFAULT_USER_AGENT, parse: parseCnblogsTopViews },
  { sourceName: 'TikTok', flow: 'F4', url: TIKTOK_HASHTAGS, postJson: TIKTOK_HASHTAG_QUERY, userAgent: DEFAULT_USER_AGENT, parse: parseTikTokHashtags },
]

/** Resource-selected endpoints for this group. */
export const inputSources: ReadonlyMap<string, FeedInputAdapter> = new Map([
  ['央视频', {
    input: 'channel',
    flows: ['F5'],
    format: 'xml',
    fixedOrigin: YANGSHIPIN_ORIGIN,
    maxRequests: 1,
    resolve(input, flow) {
      if (flow !== 'F5' || !COLUMN_ID.test(input)) return undefined
      const url = new URL('/user', YANGSHIPIN_ORIGIN)
      url.searchParams.set('cpid', input)
      return url
    },
    parse: parseYangshipinColumn,
    readFixed: readYangshipinColumn,
  }],
])
