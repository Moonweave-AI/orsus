/** Public feeds for wave 3 group c11. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/cantilune-web-fetch-http'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { FeedRoute } from '../../routes.ts'
import type { ParsedFeedItem } from '../../types.ts'

const userAgent = DEFAULT_USER_AGENT
const itemLimit = 30

function decodeHtml(value: string): string {
  return value
    .replace(/&#(\d+);/g, (_, digits: string) => {
      const code = Number(digits)
      return Number.isInteger(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''
    })
    .replace(/&#x([0-9a-f]+);/gi, (_, digits: string) => {
      const code = Number.parseInt(digits, 16)
      return Number.isInteger(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''
    })
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
}

function plexDocument(body: string): string {
  return body
    .replace(/\\"/g, '"')
    .replace(/\\\//g, '/')
    .replace(/\\u([0-9a-fA-F]{4})/g, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)))
}

function parsePlexTrending(body: string): readonly ParsedFeedItem[] {
  const message = 'Invalid Plex trending list'
  const document = plexDocument(body)
  const at = document.indexOf('metricsID":"trending-plex"')
  const contentAt = at < 0 ? -1 : document.indexOf('"content":[', at)
  if (contentAt < 0 || contentAt - at > 1500) throw new Error(message)
  const seen = new Set<string>()
  const ranked: { index: number; item: ParsedFeedItem }[] = []
  const pattern = new RegExp(
    String.raw`"id":"tv\.plex\.provider\.discover-([0-9a-f]{16,40})","link":\{"url":"(\/(?:movie|show)\/[`
    + String.raw`a-z0-9-]{1,80})"[\s\S]{0,900}?"itemIndex":(\d+)[\s\S]{0,500}?"groupId":"trending-plex"[\s`
    + String.raw`\S]{0,300}?"label":"([^"]+)"`,
    'g',
  )
  for (const match of document.slice(contentAt).matchAll(pattern)) {
    const id = match[1] ?? ''
    const path = match[2] ?? ''
    const index = Number(match[3])
    const title = decodeHtml(match[4] ?? '')
    if (!id || !title || !Number.isSafeInteger(index) || index < 0 || index > 200 || seen.has(id)) continue
    seen.add(id)
    ranked.push({ index, item: { id, title, url: `https://watch.plex.tv${path}` } })
  }
  const items = ranked.sort((left, right) => left.index - right.index).slice(0, itemLimit).map(row => row.item)
  if (items.length === 0) throw new Error(message)
  return items
}

function entryDate(pathname: string): string | undefined {
  const match = /\/entry\/(\d{4})\/(\d{2})\/(\d{2})\//.exec(pathname)
  if (!match) return undefined
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (year < 2000 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return undefined
  return `${match[1]}-${match[2]}-${match[3]}`
}

function parseHatenaRanking(body: string): readonly ParsedFeedItem[] {
  const message = 'Invalid Hatena Blog ranking'
  const start = body.indexOf('ranking-entry-list')
  if (!body.includes('週間人気記事ランキング') || start < 0) throw new Error(message)
  const seen = new Set<string>()
  const items: ParsedFeedItem[] = []
  const pattern = new RegExp(
    String.raw`class="entry-link"[\s\S]*?href="(https:\/\/[^"]+)"[\s\S]*?id="entry-title-(\d+)"[^>]*>\s*(`
    + String.raw`[^<]+?)\s*<\/h3>[\s\S]*?class="blog-name">\s*([^<]+?)\s*<`,
    'g',
  )
  for (const match of body.slice(start).matchAll(pattern)) {
    const href = match[1] ?? ''
    const id = match[2] ?? ''
    const title = decodeHtml(match[3] ?? '')
    const blog = decodeHtml(match[4] ?? '')
    const url = URL.parse(href)
    if (!url || url.protocol !== 'https:' || url.username || url.password || url.port) continue
    if (!/^[1-9]\d{15,24}$/.test(id) || !title || seen.has(id)) continue
    seen.add(id)
    const publishedAt = entryDate(url.pathname)
    items.push({ id, title, url: url.href, ...(publishedAt && { publishedAt }), ...(blog && { summary: blog }) })
    if (items.length === itemLimit) break
  }
  if (items.length === 0) throw new Error(message)
  return items
}

/** Fixed public endpoints for this group. */
export const publicRoutes: readonly FeedRoute[] = [
  { sourceName: 'Plex Discover', flow: 'F4', url: 'https://watch.plex.tv/discover/list/trending-plex', userAgent, parse: parsePlexTrending },
  { sourceName: 'Hatena Blog', flow: 'F4', url: 'https://hatena.blog/ranking', userAgent, parse: parseHatenaRanking },
]

/** Resource-selected endpoints for this group. */
export const inputSources: ReadonlyMap<string, FeedInputAdapter> = new Map()
