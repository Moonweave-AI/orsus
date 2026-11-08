/** Public feeds for wave 3 group c20. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/dsh-web-fetch-http'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { FeedFlow, ParsedFeedItem } from '../../types.ts'
import type { FeedRoute } from '../../routes.ts'

const ITEM_LIMIT = 30
const KUAISHOU_ORIGIN = 'https://www.kuaishou.com'
const INDIE_ORIGIN = 'https://www.indiehackers.com'
const DUNE_ORIGIN = 'https://dune.com'
const SMZDM_ORIGIN = 'https://zhiyou.smzdm.com'
const PHOTO_ID = /^3x[a-z0-9]{8,24}$/
const PRODUCT_SLUG = /^[a-z0-9]+(?:-[a-z0-9]+){0,6}$/
const MEMBER_ID = /^[1-9]\d{5,15}$/
const MONTH_DATE = /^[A-Z][a-z]+ \d{1,2}, \d{4}$/
const CLOCK = /^(?:\d{4}-\d{2}-\d{2}|\d{2}-\d{2} \d{2}:\d{2})$/
const ISO_TIME = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]+)?Z$/
const DUNE_PATH = /^\/([A-Za-z0-9_-]+)\/([A-Za-z0-9_-]+)\/?$/
const HTML_HEADERS = { accept: 'text/html', 'user-agent': DEFAULT_USER_AGENT }
const KUAISHOU_RECOMMEND = JSON.stringify({
  operationName: 'brilliantTypeDataQuery',
  variables: { pcursor: '', hotChannelId: '00', page: 'brilliant', webPageArea: '' },
  query: `query brilliantTypeDataQuery($pcursor: String, $hotChannelId: String, $page: String, $webPageArea: String) {
    brilliantTypeData(pcursor: $pcursor, hotChannelId: $hotChannelId, page: $page, webPageArea: $webPageArea) {
      result
      feeds { author { id name } photo { ... on PhotoEntity { id caption timestamp } ... on recoPhotoEntity { id caption timestamp } } }
    }
  }`,
})

function record(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  return Object.fromEntries(Object.entries(value))
}

function readJson(body: string, message: string): unknown {
  try {
    return JSON.parse(body)
  } catch (error) {
    throw new Error(message, { cause: error })
  }
}

function text(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed || undefined
}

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

function millis(value: unknown): string | undefined {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1_000_000_000_000 || value > 10_000_000_000_000) return undefined
  return new Date(value).toISOString()
}

function isoTime(value: unknown): string | undefined {
  const time = text(value)
  return time && ISO_TIME.test(time) ? time : undefined
}

function monthDate(value: string): string | undefined {
  if (!MONTH_DATE.test(value)) return undefined
  const date = new Date(`${value} 00:00:00 GMT`)
  return Number.isFinite(date.getTime()) ? date.toISOString() : undefined
}

function take(items: readonly ParsedFeedItem[], message: string): readonly ParsedFeedItem[] {
  const limited = items.slice(0, ITEM_LIMIT)
  if (limited.length === 0) throw new Error(message)
  return limited
}

function withSummary(item: ParsedFeedItem, summary: string | undefined): ParsedFeedItem {
  return summary && summary !== item.title ? { ...item, summary } : item
}

function parseKuaishouRecommendations(body: string): readonly ParsedFeedItem[] {
  const message = 'Invalid Kuaishou recommendations'
  const list = record(record(readJson(body, message))?.data)?.brilliantTypeData
  const rank = record(list)
  const feeds = rank?.feeds
  if (rank?.result !== 1 || !Array.isArray(feeds)) throw new Error(message)
  const seen = new Set<string>()
  const items: ParsedFeedItem[] = []
  for (const value of feeds) {
    const feed = record(value)
    const photo = record(feed?.photo)
    const id = text(photo?.id)
    const title = text(photo?.caption)
    if (!id || !PHOTO_ID.test(id) || !title || seen.has(id)) continue
    seen.add(id)
    const publishedAt = millis(photo?.timestamp)
    items.push(withSummary({
      id, title, url: `${KUAISHOU_ORIGIN}/short-video/${id}`, ...(publishedAt && { publishedAt }),
    }, text(record(feed?.author)?.name)))
  }
  return take(items, message)
}

function parseIndieHackersTop(body: string): readonly ParsedFeedItem[] {
  const message = 'Invalid Indie Hackers ranking'
  if (!body.includes('<h1>Top Posts of All Time</h1>')) throw new Error(message)
  const seen = new Set<string>()
  const items: ParsedFeedItem[] = []
  const pattern = new RegExp(
    '<a class="story__text-link story__link-element" href="(/post/([A-Za-z0-9_-]{8,160}))">'
    + '\\s*<h3 class="story__title">([^<]+)</h3>',
    'g',
  )
  for (const match of body.matchAll(pattern)) {
    // Every story match captures the path, id, and title.
    // oxlint-disable-next-line typescript/no-non-null-assertion
    const path = match[1]!, id = match[2]!, title = decodeHtml(match[3]!)
    if (!title || seen.has(id)) continue
    seen.add(id)
    items.push({ id, title, url: `${INDIE_ORIGIN}${path}` })
  }
  return take(items, message)
}

function productDate(body: string, path: string): string | undefined {
  const marker = `<a class="product-update__date" href="${path}">`
  const start = body.indexOf(marker)
  if (start < 0) return undefined
  const rest = body.slice(start + marker.length)
  const end = rest.indexOf('</a>')
  if (end < 0) return undefined
  return monthDate(decodeHtml(rest.slice(0, end)))
}

function parseIndieHackersProduct(body: string): readonly ParsedFeedItem[] {
  const message = 'Invalid Indie Hackers product'
  const slug = /data-product-id="([^"]+)"/.exec(body)?.[1]
  if (!slug || !PRODUCT_SLUG.test(slug) || !body.includes('product-index__timeline')) throw new Error(message)
  const seen = new Set<string>()
  const items: ParsedFeedItem[] = []
  const pattern = /<a class="product-update__title" href="(\/post\/([A-Za-z0-9_-]{8,160}))">([^<]*)<\/a>/g
  for (const match of body.matchAll(pattern)) {
    // Every update match captures the path, id, and title.
    // oxlint-disable-next-line typescript/no-non-null-assertion
    const path = match[1]!, id = match[2]!, title = decodeHtml(match[3]!)
    if (!title || seen.has(id)) continue
    seen.add(id)
    const publishedAt = productDate(body, path)
    items.push({ id, title, url: `${INDIE_ORIGIN}${path}`, ...(publishedAt && { publishedAt }) })
  }
  return items.slice(0, ITEM_LIMIT)
}

function listedTime(body: string, index: number): string | undefined {
  const matched = /<span class="pandect-content-time">([^<]+)<\/span>/.exec(body.slice(index, index + 1500))
  const time = matched?.[1]?.trim()
  return time && CLOCK.test(time) ? time : undefined
}

function parseSmzdmMember(body: string): readonly ParsedFeedItem[] {
  const message = 'Invalid SMZDM author'
  if (!body.includes('info-stuff-nickname') || !/https:\/\/zhiyou\.smzdm\.com\/member\/[1-9]\d{5,15}\//.test(body)) throw new Error(message)
  const hits: { index: number; id: string; title: string; url: string }[] = []
  const postLink = 'https:\\/\\/post\\.smzdm\\.com\\/p\\/([a-z0-9]{8})\\/'
  const talkLink = 'https:\\/\\/post\\.smzdm\\.com\\/talk\\/p\\/([a-z0-9]{8})\\/'
  const dealLink = 'https:\\/\\/www\\.smzdm\\.com\\/p\\/([1-9]\\d{5,11})\\/'
  const anchors = new RegExp(`<a href="(${postLink}|${talkLink}|${dealLink})"[^>]*>([^<]*)<\\/a>`, 'g')
  for (const match of body.matchAll(anchors)) {
    const url = match[1]
    const id = match[2] ?? match[3] ?? match[4]
    const title = match[5] && decodeHtml(match[5])
    if (!url || !id || !title) continue
    hits.push({ index: match.index, id, title, url })
  }
  const notes = /<a href="https:\/\/post\.smzdm\.com\/talk\/p\/([a-z0-9]{8})\/"[^>]*>[\s\S]{0,500}?<span[^>]*>([^<]+)<\/span>/g
  for (const match of body.matchAll(notes)) {
    const id = match[1]
    const title = match[2] && decodeHtml(match[2])
    if (!id || !title) continue
    hits.push({ index: match.index, id, title, url: `https://post.smzdm.com/talk/p/${id}/` })
  }
  hits.sort((left, right) => left.index - right.index)
  const seen = new Set<string>()
  const items: ParsedFeedItem[] = []
  for (const hit of hits) {
    if (seen.has(hit.id)) continue
    seen.add(hit.id)
    const publishedAt = listedTime(body, hit.index)
    items.push({ id: hit.id, title: hit.title, url: hit.url, ...(publishedAt && { publishedAt }) })
  }
  return items.slice(0, ITEM_LIMIT)
}

function duneDataset(value: unknown): ParsedFeedItem | undefined {
  const row = record(value)
  const title = text(row?.name)
  const href = text(row?.url)
  const parsed = href ? URL.parse(href) : undefined
  const path = parsed && parsed.origin === DUNE_ORIGIN && !parsed.search && !parsed.username ? DUNE_PATH.exec(parsed.pathname) : undefined
  const owner = path?.[1]
  const slug = path?.[2]
  if (!row || row['@type'] !== 'Dataset' || !title || !owner || !slug) return undefined
  const publishedAt = isoTime(row.dateModified)
  return withSummary({
    id: `${owner}/${slug}`, title, url: `${DUNE_ORIGIN}/${owner}/${slug}`, ...(publishedAt && { publishedAt }),
  }, text(record(row.creator)?.name))
}

function parseDuneTrending(body: string): readonly ParsedFeedItem[] {
  const message = 'Invalid Dune trending'
  let catalog: Record<string, unknown> | undefined
  for (const match of body.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)) {
    const raw = match[1]
    if (!raw) continue
    const value = record(readJson(raw, message))
    if (value?.['@type'] === 'DataCatalog' && value.name === 'Trending Dune Analytics Content') {
      catalog = value
      break
    }
  }
  if (!catalog || !Array.isArray(catalog.dataset)) throw new Error(message)
  return take(catalog.dataset.flatMap((value) => {
    const item = duneDataset(value)
    return item ? [item] : []
  }), message)
}

function indieProductUrl(input: string, flow: FeedFlow): URL | undefined {
  if (flow !== 'F5' || !PRODUCT_SLUG.test(input)) return undefined
  return new URL(`/product/${input}`, INDIE_ORIGIN)
}

function smzdmMemberUrl(input: string, flow: FeedFlow): URL | undefined {
  if (flow !== 'F5' || !MEMBER_ID.test(input)) return undefined
  return new URL(`/member/${input}/`, SMZDM_ORIGIN)
}

async function readHtml(
  url: URL, fetcher: typeof fetch, message: string, parse: (body: string) => readonly ParsedFeedItem[],
): Promise<readonly ParsedFeedItem[]> {
  const response = await fetcher(url, { headers: HTML_HEADERS })
  if (!response.ok) throw new Error(`${message} returned HTTP ${response.status}`)
  return parse(await response.text())
}

async function readIndieProduct(url: URL, fetcher: typeof fetch): Promise<readonly ParsedFeedItem[]> {
  const slug = /^\/product\/([a-z0-9]+(?:-[a-z0-9]+){0,6})$/.exec(url.pathname)?.[1]
  if (!slug || url.search || url.username) throw new Error('Invalid Indie Hackers product')
  return readHtml(url, fetcher, 'Indie Hackers product', parseIndieHackersProduct)
}

async function readSmzdmMember(url: URL, fetcher: typeof fetch): Promise<readonly ParsedFeedItem[]> {
  const id = /^\/member\/([1-9]\d{5,15})\/$/.exec(url.pathname)?.[1]
  if (!id || url.search || url.username) throw new Error('Invalid SMZDM author')
  return readHtml(url, fetcher, 'SMZDM author', parseSmzdmMember)
}

/** Fixed public endpoints for this group. */
export const publicRoutes: readonly FeedRoute[] = [
  { sourceName: '快手', flow: 'F1', url: `${KUAISHOU_ORIGIN}/graphql`, userAgent: DEFAULT_USER_AGENT, postJson: KUAISHOU_RECOMMEND, parse: parseKuaishouRecommendations },
  { sourceName: 'Indie Hackers', flow: 'F4', url: `${INDIE_ORIGIN}/top/all-time`, userAgent: DEFAULT_USER_AGENT, parse: parseIndieHackersTop },
  { sourceName: 'Dune', flow: 'F4', url: `${DUNE_ORIGIN}/discover/content/trending`, userAgent: DEFAULT_USER_AGENT, parse: parseDuneTrending },
]

/** Resource-selected endpoints for this group. */
export const inputSources: ReadonlyMap<string, FeedInputAdapter> = new Map([
  ['Indie Hackers', {
    input: 'account', flows: ['F5'], format: 'xml', fixedOrigin: INDIE_ORIGIN, maxRequests: 1,
    resolve: indieProductUrl, parse: parseIndieHackersProduct, readFixed: readIndieProduct,
  }],
  ['什么值得买社区', {
    input: 'account', flows: ['F5'], format: 'xml', fixedOrigin: SMZDM_ORIGIN, maxRequests: 1,
    resolve: smzdmMemberUrl, parse: parseSmzdmMember, readFixed: readSmzdmMember,
  }],
])
