/** Public feeds for wave 3 group c05. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/dsh-web-fetch-http'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { FeedRoute } from '../../routes.ts'
import type { ParsedFeedItem } from '../../types.ts'

const ITEM_LIMIT = 30
const POST_ID = /^[1-9]\d{0,19}$/
const BINANCE_TRENDING = 'https://www.binance.com/bapi/composite/v3/friendly/pgc/content/article/list?pageIndex=1&pageSize=20&type=1'
const AIERA_TOP = 'https://aiera.com.cn/asi-articles.html'

function record(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  return Object.fromEntries(Object.entries(value))
}

function text(value: unknown): string | undefined {
  const raw = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : ''
  return raw || undefined
}

function plain(value: string): string {
  return value.replaceAll('&quot;', '"').replaceAll('&#39;', "'").replaceAll('&apos;', "'")
    .replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&').replace(/\s+/g, ' ').trim()
}

function postId(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 1) return POST_ID.test(String(value)) ? String(value) : undefined
  return typeof value === 'string' && POST_ID.test(value) ? value : undefined
}

function unixTime(value: unknown): string | undefined {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) return undefined
  const millis = value >= 1_000_000_000_000 && value <= 10_000_000_000_000 ? value
    : value >= 1_000_000_000 && value <= 10_000_000_000 ? value * 1000 : undefined
  return millis === undefined ? undefined : new Date(millis).toISOString()
}

/** Square trending posts in the platform type=1 response order. */
function parseBinanceTrending(body: string): readonly ParsedFeedItem[] {
  let payload: unknown
  try {
    payload = JSON.parse(body)
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error('Invalid Binance Square trending')
    throw error
  }
  const parsed = record(payload)
  const posts = record(parsed?.data)?.vos
  if (parsed?.code !== '000000' || !Array.isArray(posts)) throw new Error('Invalid Binance Square trending')
  return posts.flatMap((value): ParsedFeedItem[] => {
    const post = record(value)
    const id = postId(post?.id)
    const title = text(post?.title) ?? text(post?.content)
    if (!id || !title) return []
    const publishedAt = unixTime(post?.date)
    return [{ id, title, url: `https://www.binance.com/en/square/post/${id}`, ...(publishedAt && { publishedAt }) }]
  }).slice(0, ITEM_LIMIT)
}

/** 新智元 Top 10 articles in the page's 30-day read order. */
function parseAieraTop(body: string): readonly ParsedFeedItem[] {
  const rail = [...body.matchAll(/<aside class="rail">[\s\S]*?<\/aside>/g)]
    .map(match => match[0])
    .find(section => /<h2>\s*Top\s*<i>\s*10\s*<\/i>\s*热文\s*<\/h2>/.test(section) && section.includes('累计阅读量'))
  if (!rail) throw new Error('Invalid 新智元 Top 10')
  const seen = new Set<string>()
  const items = [...rail.matchAll(new RegExp(
    String.raw`<a class="top" href="(?:https:\/\/(?:www\.)?aiera\.com\.cn\/)?asi-post\.html\?id=([1-9]\d{`
    + String.raw`0,11})">\s*<span class="no">([1-9]\d?)<\/span>\s*<h4>([^<]*)<\/h4>\s*<\/a>`,
    'g',
  ))]
    .flatMap((match): ParsedFeedItem[] => {
      const id = match[1]
      const rank = Number(match[2])
      const title = plain(match[3] ?? '')
      if (!id || !title || rank < 1 || rank > ITEM_LIMIT || seen.has(id)) return []
      seen.add(id)
      return [{ id, title, url: `https://aiera.com.cn/asi-post.html?id=${id}` }]
    })
  if (rail.includes('class="top"') && items.length === 0) throw new Error('Invalid 新智元 Top 10')
  return items.slice(0, ITEM_LIMIT)
}

/** Fixed public endpoints for this group. */
export const publicRoutes: readonly FeedRoute[] = [
  { sourceName: 'Binance Square', flow: 'F4', url: BINANCE_TRENDING, userAgent: DEFAULT_USER_AGENT, parse: parseBinanceTrending },
  { sourceName: '新智元', flow: 'F4', url: AIERA_TOP, userAgent: DEFAULT_USER_AGENT, parse: parseAieraTop },
]

/** Resource-selected endpoints for this group. */
export const inputSources: ReadonlyMap<string, FeedInputAdapter> = new Map()
