/** Public feeds for wave 3 group c15. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/dsh-web-fetch-http'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { FeedRoute } from '../../routes.ts'
import type { FeedFlow, ParsedFeedItem } from '../../types.ts'

const RESETERA_TRENDING = 'https://www.resetera.com/trending/threads.1/'
const REPLICATE_EXPLORE = 'https://replicate.com/explore'
const NOWCODER_ORIGIN = 'https://gw-c.nowcoder.com'
const NOWCODER_USER = /^[1-9][0-9]{4,17}$/
const THREAD_PATH = /^\/threads\/([a-z0-9]+(?:-[a-z0-9]+)*)\.([1-9][0-9]*)\/$/
const MODEL_OWNER = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/
const MODEL_NAME = /^[a-z0-9](?:[a-z0-9._-]{0,78}[a-z0-9])?$/
const RESERVED_OWNERS = new Set(['account', 'blog', 'collections', 'docs', 'explore', 'pricing'])
const ITEM_LIMIT = 30

function route(sourceName: string, flow: FeedFlow, url: string, parse: (body: string) => readonly ParsedFeedItem[]): FeedRoute {
  return { sourceName, flow, url, userAgent: DEFAULT_USER_AGENT, parse }
}

function record(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  return Object.fromEntries(Object.entries(value))
}

function jsonValue(body: string, message: string): unknown {
  try {
    return JSON.parse(body)
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error(message)
    throw error
  }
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

function plain(value: unknown, limit = 300): string | undefined {
  if (typeof value !== 'string') return undefined
  const text = decodeHtml(value.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim()
  if (!text) return undefined
  return text.length > limit ? text.slice(0, limit) : text
}

function digits(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return String(value)
  if (typeof value === 'string' && /^[1-9][0-9]{0,19}$/.test(value)) return value
  return undefined
}

function millis(value: unknown): string | undefined {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1_000_000_000_000 || value > 10_000_000_000_000) return undefined
  return new Date(value).toISOString()
}

function forumTime(value: string | undefined): string | undefined {
  if (!value || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[+-][0-9]{4}$/.test(value)) return undefined
  const date = new Date(value.replace(/([+-][0-9]{2})([0-9]{2})$/, '$1:$2'))
  return Number.isFinite(date.getTime()) ? date.toISOString() : undefined
}

/** Ranked ResetEra trending threads. A row is kept only when its thread link repeats the row id. */
function parseResetEraTrending(body: string): readonly ParsedFeedItem[] {
  if (!body.includes('data-trending-id="1"') || !/<h1\b[^>]*>\s*Trending threads\s*<\/h1>/.test(body)) {
    throw new Error('Invalid ResetEra trending')
  }
  const ranked: { pos: number; item: ParsedFeedItem }[] = []
  const seen = new Set<string>()
  for (const block of body.split('data-thtrending-thread-id="').slice(1)) {
    const id = /^([1-9][0-9]*)"/.exec(block)?.[1]
    const pos = Number(/^([1-9][0-9]*)"\s+data-thtrending-pos="([1-9][0-9]*)"/.exec(block)?.[2])
    const link = /class="structItem-title"[\s\S]*?<a href="(\/threads\/[^"]+)"[^>]*>([^<]*)<\/a>/.exec(block)
    const path = link?.[1] ?? ''
    const thread = THREAD_PATH.exec(path)
    const title = plain(link?.[2])
    if (!id || !Number.isInteger(pos) || !thread || thread[2] !== id || !title || seen.has(id)) continue
    seen.add(id)
    const publishedAt = forumTime(/class="structItem-startDate"[\s\S]*?<time\b[^>]*datetime="([^"]+)"/.exec(block)?.[1])
    ranked.push({
      pos,
      item: { id, title, url: `https://www.resetera.com${path}`, ...(publishedAt && { publishedAt }) },
    })
  }
  if (ranked.length === 0) throw new Error('Invalid ResetEra trending')
  return ranked.sort((left, right) => left.pos - right.pos).slice(0, ITEM_LIMIT).map(row => row.item)
}

/** Models shown under Replicate's Popular models heading, in page order. */
function parseReplicatePopular(body: string): readonly ParsedFeedItem[] {
  const start = body.indexOf('>Popular models<')
  const end = body.indexOf('>Featured models<', start + 1)
  if (start < 0 || end < 0) throw new Error('Invalid Replicate popular models')
  const section = body.slice(start, end)
  const items: ParsedFeedItem[] = []
  const seen = new Set<string>()
  const pattern = /<a href="\/([a-z0-9-]*)\/([a-z0-9._-]*)"/g
  for (let match = pattern.exec(section); match; match = pattern.exec(section)) {
    const owner = match[1]
    const name = match[2]
    if (!owner || !name || !MODEL_OWNER.test(owner) || !MODEL_NAME.test(name) || RESERVED_OWNERS.has(owner)) continue
    const id = `${owner}/${name}`
    if (seen.has(id)) continue
    seen.add(id)
    const card = section.slice(match.index, match.index + 5000)
    const next = card.slice(1).search(/<a href="/)
    const summary = plain(/class="[^"]*line-clamp-2[^"]*">([^<]*)</.exec(next > 0 ? card.slice(0, next + 1) : card)?.[1], 240)
    items.push({ id, title: id, url: `https://replicate.com/${id}`, ...(summary && { summary }) })
    if (items.length === ITEM_LIMIT) break
  }
  if (items.length === 0) throw new Error('Invalid Replicate popular models')
  return items
}

function nowcoderUser(input: string): string | undefined {
  const trimmed = input.trim()
  if (NOWCODER_USER.test(trimmed)) return trimmed
  const url = URL.parse(trimmed)
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.port || url.search || url.hash) return undefined
  if (url.hostname !== 'www.nowcoder.com') return undefined
  return /^\/users\/([1-9][0-9]{4,17})\/?$/.exec(url.pathname)?.[1]
}

function nowcoderDiscuss(row: Record<string, unknown>, userId: string): ParsedFeedItem | undefined {
  const post = record(row.contentData)
  const id = digits(post?.id)
  const author = digits(post?.authorId)
  const title = plain(post?.title)
  const contentId = digits(row.contentId)
  if (!post || post.beMyOnly === true || post.isAnonymousFlag === true || !id || author !== userId || !title) return undefined
  if (contentId && contentId !== id) return undefined
  const publishedAt = millis(post.createTime)
  return { id, title, url: `https://www.nowcoder.com/discuss/${id}`, ...(publishedAt && { publishedAt }) }
}

/** Read a bounded window of one author's public discussion posts.
 * @param url - Validated author selection from {@link nowcoderDiscussions}.
 * @param fetcher - Fixed-origin fetch.
 * @returns Discussion posts in the platform's order.
 */
async function readNowcoderDiscussions(url: URL, fetcher: typeof fetch): Promise<readonly ParsedFeedItem[]> {
  const userId = url.searchParams.get('userId') ?? ''
  if (url.origin !== NOWCODER_ORIGIN || url.pathname !== '/api/sparta/user/content/my-content'
    || url.searchParams.get('pageNo') !== '1' || !NOWCODER_USER.test(userId)) throw new Error('Invalid Nowcoder author')
  const items = new Map<string, ParsedFeedItem>()
  for (let page = 1; page <= DISCUSSION_PAGES; page++) {
    const next = new URL(url)
    next.searchParams.set('pageNo', String(page))
    const response = await fetcher(next, { headers: { 'user-agent': DEFAULT_USER_AGENT, accept: 'application/json' } })
    if (!response.ok) throw new Error(`Nowcoder discussions returned HTTP ${response.status}`)
    const message = 'Invalid Nowcoder discussions'
    const payload = record(jsonValue(await response.text(), message))
    const data = record(payload?.data)
    const total = data?.totalPage
    if (payload?.success !== true || payload.code !== 0 || !data || !Array.isArray(data.records)
      || typeof total !== 'number' || !Number.isSafeInteger(total) || total < 0) throw new Error(message)
    if (data.current === 0 && page === 1 && total === 0 && data.records.length === 0) break
    if (data.current !== page || (data.records.length > 0 && page > total)) throw new Error(message)
    for (const value of data.records) {
      const row = record(value)
      if (row?.contentType !== 250) continue
      const item = nowcoderDiscuss(row, userId)
      if (item && !items.has(item.id)) {
        const body = plain(record(row.contentData)?.content, 4096)
        items.set(item.id, { ...item, ...(body && { content: { format: 'text', text: body } }) })
      }
      if (items.size >= ITEM_LIMIT) break
    }
    if (page >= total || items.size >= ITEM_LIMIT) break
  }
  return [...items.values()]
}

const DISCUSSION_PAGES = 7

/** Author-selected Nowcoder discussions, excluding short moments and private posts. */
export const nowcoderDiscussions: FeedInputAdapter = {
  input: 'account',
  flows: ['F5'],
  format: 'json',
  fixedOrigin: NOWCODER_ORIGIN,
  maxRequests: DISCUSSION_PAGES,
  resolve: resolveNowcoder,
  readFixed: readNowcoderDiscussions,
}

function nowcoderMoment(row: Record<string, unknown>, userId: string): ParsedFeedItem | undefined {
  const post = record(row.momentData)
  const id = typeof post?.uuid === 'string' && /^[0-9a-f]{32}$/i.test(post.uuid) ? post.uuid.toLowerCase() : undefined
  const author = digits(post?.userId)
  const title = plain(post?.title) ?? plain(post?.content, 160)
  if (!post || post.beMyOnly === true || post.isAnonymousFlag === true || !id || author !== userId || !title) return undefined
  const publishedAt = millis(post.createdAt)
  return { id, title, url: `https://www.nowcoder.com/feed/main/detail/${id}`, ...(publishedAt && { publishedAt }) }
}

/** Posts and moments from one Nowcoder profile. Rows by another author, or marked private, are dropped. */
function parseNowcoderAuthor(body: string, userId: string): readonly ParsedFeedItem[] {
  const payload = record(jsonValue(body, 'Invalid Nowcoder author'))
  const data = record(payload?.data)
  if (!payload || payload.success !== true || payload.code !== 0 || !data || !Array.isArray(data.records)) {
    throw new Error('Invalid Nowcoder author')
  }
  const seen = new Set<string>()
  const items: ParsedFeedItem[] = []
  for (const value of data.records) {
    const row = record(value)
    let item: ParsedFeedItem | undefined
    if (row?.contentType === 250) item = nowcoderDiscuss(row, userId)
    else if (row?.contentType === 74) item = nowcoderMoment(row, userId)
    if (!item || seen.has(item.id)) continue
    seen.add(item.id)
    items.push(item)
    if (items.length === ITEM_LIMIT) break
  }
  return items
}

function resolveNowcoder(input: string, flow: FeedFlow): URL | undefined {
  if (flow !== 'F5') return undefined
  const userId = nowcoderUser(input)
  if (!userId) return undefined
  const url = new URL('/api/sparta/user/content/my-content', NOWCODER_ORIGIN)
  url.searchParams.set('pageNo', '1')
  url.searchParams.set('userId', userId)
  return url
}

async function readNowcoder(url: URL, fetcher: typeof fetch): Promise<readonly ParsedFeedItem[]> {
  const userId = url.searchParams.get('userId') ?? ''
  if (url.pathname !== '/api/sparta/user/content/my-content' || url.searchParams.get('pageNo') !== '1' || !NOWCODER_USER.test(userId)) {
    throw new Error('Invalid Nowcoder author')
  }
  const response = await fetcher(url, { headers: { 'user-agent': DEFAULT_USER_AGENT, accept: 'application/json' } })
  if (!response.ok) throw new Error(`Invalid Nowcoder author returned HTTP ${response.status}`)
  return parseNowcoderAuthor(await response.text(), userId)
}

/** Fixed public endpoints for this group. */
export const publicRoutes: readonly FeedRoute[] = [
  route('ResetEra', 'F4', RESETERA_TRENDING, parseResetEraTrending),
  route('Replicate', 'F4', REPLICATE_EXPLORE, parseReplicatePopular),
]

/** Resource-selected endpoints for this group. */
export const inputSources: ReadonlyMap<string, FeedInputAdapter> = new Map([
  ['牛客', {
    input: 'account',
    flows: ['F5'],
    format: 'json',
    fixedOrigin: NOWCODER_ORIGIN,
    maxRequests: 1,
    resolve: resolveNowcoder,
    readFixed: readNowcoder,
  }],
])
