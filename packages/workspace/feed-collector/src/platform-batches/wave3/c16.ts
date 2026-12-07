/** Public feeds for wave 3 group c16. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/cantilune-web-fetch-http'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { FeedRoute } from '../../routes.ts'
import type { FeedFlow, ParsedFeedItem } from '../../types.ts'

const GAME_ID = /^[1-9]\d{0,8}$/
const ITEM_ID = /^\d{10,20}$/
const LIMIT = 30
const ALIEXPRESS_BESTSELLERS = 'https://www.aliexpress.com/ssr/300001995/N3KsYt2f3a?disableNav=YES'

function character(code: number): string {
  if (!Number.isInteger(code) || code < 1 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return ''
  return String.fromCodePoint(code)
}

function decode(value: string): string {
  return value
    .replace(/&#(\d+);/g, (_, digits: string) => character(Number(digits)))
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => character(Number.parseInt(hex, 16)))
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
}

function plain(value: string): string {
  return decode(value.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim()
}

function digest(value: string): string {
  let hash = 5381
  for (let index = 0; index < value.length; index++) hash = Math.imul(hash, 33) ^ value.charCodeAt(index)
  return (hash >>> 0).toString(16)
}

function day(value: string): string | undefined {
  const match = /^(20\d{2})-(\d{2})-(\d{2})$/.exec(value.trim())
  if (!match?.[1] || !match[2] || !match[3]) return undefined
  const year = Number(match[1])
  const month = Number(match[2])
  const date = Number(match[3])
  const utc = new Date(Date.UTC(year, month - 1, date))
  if (utc.getUTCFullYear() !== year || utc.getUTCMonth() !== month - 1 || utc.getUTCDate() !== date) return undefined
  return `${match[1]}-${match[2]}-${match[3]}`
}

function parseHykbRecommendations(body: string): readonly ParsedFeedItem[] {
  const tabStart = body.indexOf('class="riliTabList"')
  const tabEnd = body.indexOf('class="riliCon"')
  if (tabStart < 0 || tabEnd < tabStart) throw new Error('Invalid 3839 recommendations')
  const index = body.slice(tabStart, tabEnd).split('<li class="swiper-slide').slice(1)
    .findIndex(tab => tab.includes('<div class="item">推荐</div>'))
  if (index < 0) throw new Error('Invalid 3839 recommendations')
  const items: ParsedFeedItem[] = []
  const seen = new Set<string>()
  const region = body.slice(tabEnd, tabEnd + 120_000)
  for (const chunk of region.split('<ul class="swiper-slide" ').slice(1)) {
    if (!chunk.startsWith(`data-item="${index}"`)) continue
    const list = chunk.split('</ul>')[0] ?? ''
    for (const match of list.matchAll(/href="(?:https?:)?\/\/www\.3839\.com\/a\/([1-9]\d{0,8})\.htm"[\s\S]*?<em>([^<]+)<\/em>/g)) {
      const id = match[1]
      const title = plain(match[2] ?? '')
      if (!id || !title || seen.has(id)) continue
      seen.add(id)
      items.push({ id, title, url: `https://www.3839.com/a/${id}.htm` })
      if (items.length === LIMIT) return items
    }
  }
  if (items.length === 0) throw new Error('Invalid 3839 recommendations')
  return items
}

function parseHykbUpdates(body: string, gameId: string): readonly ParsedFeedItem[] {
  const start = body.indexOf('class="log-bd"')
  const end = start < 0 ? -1 : body.indexOf('</ul>', start)
  if (start < 0 || end < 0) throw new Error('Invalid 3839 game updates')
  const block = body.slice(start, end)
  if (!block.includes('<li')) throw new Error('Invalid 3839 game updates')
  const items: ParsedFeedItem[] = []
  const seen = new Set<string>()
  for (const match of block.matchAll(/<li>\s*<span>([^<]+)<\/span>\s*<p>([\s\S]*?)<\/p>/g)) {
    const publishedAt = day(match[1] ?? '')
    const title = plain(match[2] ?? '')
    if (!publishedAt || !title) continue
    const id = `${gameId}-${publishedAt}-${digest(title)}`
    if (seen.has(id)) continue
    seen.add(id)
    items.push({ id, title, url: `https://www.3839.com/a/${gameId}.htm`, publishedAt })
    if (items.length === LIMIT) break
  }
  if (items.length === 0) throw new Error('Invalid 3839 game updates')
  return items
}

function parseAliBestsellers(body: string): readonly ParsedFeedItem[] {
  if (!/<title>\s*Bestsellers\s*<\/title>/.test(body)) throw new Error('Invalid AliExpress bestsellers')
  const items: ParsedFeedItem[] = []
  const seen = new Set<string>()
  for (const chunk of body.split('class="productContainer ').slice(1)) {
    const id = /\/item\/(\d+)\.html/.exec(chunk)?.[1]
    const title = plain(/aria-label="([^"]*)"/.exec(chunk)?.[1] ?? '')
    if (!id || !ITEM_ID.test(id) || !chunk.slice(0, 4000).includes(`id="${id}"`) || !title || seen.has(id)) continue
    seen.add(id)
    items.push({ id, title, url: `https://www.aliexpress.com/item/${id}.html` })
    if (items.length === LIMIT) break
  }
  if (items.length === 0) throw new Error('Invalid AliExpress bestsellers')
  return items
}

function hykbGame(input: string, flow: FeedFlow): URL | undefined {
  if (flow !== 'F5' || !GAME_ID.test(input)) return undefined
  return new URL(`https://www.3839.com/a/${input}.htm`)
}

async function readHykbGame(url: URL, get: (url: URL) => Promise<string>): Promise<readonly ParsedFeedItem[]> {
  const gameId = /^\/a\/([1-9]\d{0,8})\.htm$/.exec(url.pathname)?.[1]
  if (!gameId) throw new Error('Invalid 3839 game updates')
  return parseHykbUpdates(await get(url), gameId)
}

/** Fixed public endpoints for this group. */
export const publicRoutes: readonly FeedRoute[] = [
  { sourceName: '好游快爆', flow: 'F1', url: 'https://www.3839.com/', userAgent: DEFAULT_USER_AGENT, parse: parseHykbRecommendations },
  { sourceName: 'AliExpress', flow: 'F4', url: ALIEXPRESS_BESTSELLERS, userAgent: DEFAULT_USER_AGENT, parse: parseAliBestsellers },
]

/** Resource-selected endpoints for this group. */
export const inputSources: ReadonlyMap<string, FeedInputAdapter> = new Map([
  ['好游快爆', {
    input: 'account', flows: ['F5'], format: 'xml', maxRequests: 1,
    resolve: hykbGame, read: readHykbGame,
  }],
])
