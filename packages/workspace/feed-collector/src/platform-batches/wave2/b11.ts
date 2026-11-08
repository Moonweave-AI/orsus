/** Public feeds for wave 2 group b11. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/dsh-web-fetch-http'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { FeedRoute } from '../../routes.ts'
import type { ParsedFeedItem } from '../../types.ts'

const userAgent = DEFAULT_USER_AGENT

function record(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  return Object.fromEntries(Object.entries(value))
}

function jsonDocument(body: string, invalid: string): unknown {
  try {
    return JSON.parse(body)
  } catch (error) {
    throw new Error(invalid, { cause: error })
  }
}

function decodeHtml(value: string): string {
  return value.replaceAll('&quot;', '"').replaceAll('&#39;', "'").replaceAll('&apos;', "'").replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&')
}

function text(value: string): string {
  return decodeHtml(value).replace(/\s+/g, ' ').trim()
}

function pixivId(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return String(value)
  if (typeof value === 'string' && /^[1-9][0-9]{0,15}$/.test(value)) return value
  return undefined
}

function artwork(id: string, title: string, publishedAt?: string): ParsedFeedItem {
  return { id, title, url: `https://www.pixiv.net/artworks/${id}`, ...(publishedAt && { publishedAt }) }
}

function uploadedAt(value: unknown, fallback: unknown): string | undefined {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 1_000_000_000 && value < 4_000_000_000) {
    return new Date(value * 1000).toISOString()
  }
  return typeof fallback === 'string' && fallback.trim() ? fallback.trim() : undefined
}

/** Homepage product cards embedded in the Taobao document. */
function parseTaobaoHome(body: string): readonly ParsedFeedItem[] {
  if (!body.includes('"shortTitle"') || !body.includes('"itemId"')) throw new Error('Invalid Taobao homepage')
  const seen = new Set<string>()
  const items: ParsedFeedItem[] = []
  for (const match of body.matchAll(/"shortTitle":"([^"\\]{1,120})"[\s\S]{0,80}?"itemId":"(\d{6,16})"/g)) {
    const title = text(match[1] ?? '')
    const id = match[2] ?? ''
    if (!title || seen.has(id)) continue
    seen.add(id)
    items.push({ id, title, url: `https://item.taobao.com/item.htm?id=${id}` })
  }
  return items
}

/** Pixiv's public discovery illustration list. */
function parsePixivDiscovery(body: string): readonly ParsedFeedItem[] {
  const root = record(jsonDocument(body, 'Invalid Pixiv discovery'))
  if (!root || root.error !== false) throw new Error('Invalid Pixiv discovery')
  const illusts = record(root.body)?.illusts
  if (!Array.isArray(illusts)) throw new Error('Invalid Pixiv discovery')
  return illusts.flatMap((value): ParsedFeedItem[] => {
    const illust = record(value)
    const id = pixivId(illust?.id)
    const title = typeof illust?.title === 'string' ? illust.title.trim() : ''
    if (!id || !title) return []
    return [artwork(id, title)]
  })
}

/** Pixiv daily illustration ranking. */
function parsePixivRanking(body: string): readonly ParsedFeedItem[] {
  const contents = record(jsonDocument(body, 'Invalid Pixiv ranking'))?.contents
  if (!Array.isArray(contents)) throw new Error('Invalid Pixiv ranking')
  return contents.flatMap((value): ParsedFeedItem[] => {
    const illust = record(value)
    const id = pixivId(illust?.illust_id)
    const title = typeof illust?.title === 'string' ? illust.title.trim() : ''
    if (!id || !title) return []
    return [artwork(id, title, uploadedAt(illust?.illust_upload_timestamp, illust?.date))]
  })
}

/** Recent illustrations on a Pixiv member profile. */
function parsePixivWorks(body: string): readonly ParsedFeedItem[] {
  const root = record(jsonDocument(body, 'Invalid Pixiv works'))
  if (!root || root.error !== false) throw new Error('Invalid Pixiv works')
  const illusts = record(root.body)?.illusts
  if (!illusts || typeof illusts !== 'object' || Array.isArray(illusts)) throw new Error('Invalid Pixiv works')
  return Object.values(illusts).flatMap((value): ParsedFeedItem[] => {
    const illust = record(value)
    const id = pixivId(illust?.id)
    const title = typeof illust?.title === 'string' ? illust.title.trim() : ''
    if (!id || !title) return []
    const publishedAt = typeof illust?.createDate === 'string' && illust.createDate.trim() ? illust.createDate : undefined
    return [artwork(id, title, publishedAt)]
  })
}

/** Amazon bestseller and new-release grids. Rows without a product title are dropped. */
function parseAmazonRanking(body: string): readonly ParsedFeedItem[] {
  if (!body.includes('data-asin="')) throw new Error('Invalid Amazon ranking')
  const seen = new Set<string>()
  const items: ParsedFeedItem[] = []
  for (const part of body.split('data-asin="').slice(1)) {
    const asin = /^([A-Z0-9]{10})"/.exec(part)?.[1]
    const title = text(/<img\b[^>]*\salt="([^"]+)"/.exec(part.slice(0, 4000))?.[1] ?? '')
    if (!asin || title.length < 2 || seen.has(asin)) continue
    seen.add(asin)
    items.push({ id: asin, title, url: `https://www.amazon.com/dp/${asin}` })
  }
  return items
}

/** LinkedIn guest job cards. */
function parseLinkedInJobs(body: string): readonly ParsedFeedItem[] {
  if (!body.includes('urn:li:jobPosting:')) throw new Error('Invalid LinkedIn jobs')
  const seen = new Set<string>()
  const items: ParsedFeedItem[] = []
  for (const card of body.split('<li').slice(1)) {
    const id = /urn:li:jobPosting:(\d+)/.exec(card)?.[1]
    const title = text(/base-search-card__title[^>]*>\s*([^<]+)/.exec(card)?.[1] ?? '')
    const url = /href="(https:\/\/www\.linkedin\.com\/jobs\/view\/[^"]+)"/.exec(card)?.[1]?.replaceAll('&amp;', '&')
    if (!id || !title || seen.has(id)) continue
    seen.add(id)
    items.push({ id, title, ...(url && { url }) })
  }
  return items
}

const pixivUser = /^[1-9][0-9]{0,15}$/

/** Fixed public endpoints for this group. */
export const publicRoutes: readonly FeedRoute[] = [
  { sourceName: '淘宝', flow: 'F1', url: 'https://www.taobao.com/', userAgent, parse: parseTaobaoHome },
  { sourceName: 'Product Hunt商店发现', flow: 'F1', url: 'https://www.producthunt.com/feed?category=shopping', userAgent },
  { sourceName: 'Product Hunt商店发现', flow: 'F5', url: 'https://www.producthunt.com/feed?category=e-commerce', userAgent },
  { sourceName: 'Pixiv', flow: 'F1', url: 'https://www.pixiv.net/ajax/illust/discovery?mode=all', userAgent, parse: parsePixivDiscovery },
  { sourceName: 'Pixiv', flow: 'F4', url: 'https://www.pixiv.net/ranking.php?mode=daily&p=1&format=json', userAgent, parse: parsePixivRanking },
  { sourceName: 'Amazon', flow: 'F4', url: 'https://www.amazon.com/gp/bestsellers/electronics', userAgent, parse: parseAmazonRanking },
  { sourceName: 'Amazon', flow: 'F5', url: 'https://www.amazon.com/gp/new-releases/electronics', userAgent, parse: parseAmazonRanking },
  { sourceName: 'LinkedIn Jobs', flow: 'F1', url: 'https://www.linkedin.com/jobs-guest/jobs/api/seeMoreJobPostings/search?location=United%20States&start=0', userAgent, parse: parseLinkedInJobs },
  { sourceName: 'LinkedIn Jobs', flow: 'F5', url: 'https://www.linkedin.com/jobs-guest/jobs/api/seeMoreJobPostings/search?location=United%20States&f_TPR=r86400&start=0', userAgent, parse: parseLinkedInJobs },
]

/** Resource-selected endpoints for this group. */
export const inputSources: ReadonlyMap<string, FeedInputAdapter> = new Map([
  ['Pixiv', {
    input: 'account', flows: ['F5'], format: 'json', fixedOrigin: 'https://www.pixiv.net', parse: parsePixivWorks,
    resolve: (input, flow) => flow === 'F5' && pixivUser.test(input) ? new URL(`https://www.pixiv.net/ajax/user/${input}/profile/top?lang=en`) : undefined,
    async readFixed(url, fetcher) {
      const id = url.pathname.split('/')[3] ?? ''
      if (!pixivUser.test(id)) throw new Error('Invalid Pixiv user')
      const response = await fetcher(url, { headers: { accept: 'application/json', 'user-agent': userAgent } })
      if (!response.ok) throw new Error(`Pixiv returned HTTP ${response.status}`)
      return parsePixivWorks(await response.text())
    },
  }],
])
