/** Public feeds for wave 3 group c01. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/dsh-web-fetch-http'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { FeedRoute } from '../../routes.ts'
import type { ParsedFeedItem } from '../../types.ts'

const ITEM_LIMIT = 30
const TRAVELERS_HOTELS = 'https://tripadvisor.mediaroom.com/2025-04-29-Tripadvisor-Reveals-2025-Travelers-Choice-Awards-Best-of-the-Best-Hotels-Winners,-Unveiling-the-Worlds-Most-Unforgettable-Stays'

function decodeHtml(value: string): string {
  return value
    .replaceAll('&#x27;', "'")
    .replaceAll('&#039;', "'")
    .replaceAll('&#39;', "'")
    .replaceAll('&quot;', '"')
    .replaceAll('&apos;', "'")
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&nbsp;', ' ')
    .replaceAll('&amp;', '&')
}

function plain(value: string): string {
  return decodeHtml(value.replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim()
}

function hotelHref(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch (error) {
    if (error instanceof URIError) return value
    throw error
  }
}

/** 2025 Travelers' Choice Best of the Best Hotels, reviews from 2024-01-01 through 2024-12-31. */
function parseTravelersChoiceHotels(body: string): readonly ParsedFeedItem[] {
  const message = 'Invalid Tripadvisor hotel ranking'
  if (!body.includes("Travelers' Choice Awards: Best of the Best Hotels")) throw new Error(message)
  if (!body.includes('January 1, 2024') || !body.includes('December 31, 2024')) throw new Error(message)
  const start = body.indexOf('Top Hotels in the World')
  const end = body.indexOf('Top Hotels in the U.S.', start + 1)
  if (start < 0 || end < 0) throw new Error(message)
  const section = body.slice(start, end).replaceAll('&amp;', '&')
  const seen = new Set<string>()
  const items: ParsedFeedItem[] = []
  for (const match of section.matchAll(/<a\b[^>]*\bhref="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g)) {
    const hotel = /Hotel_Review-g(\d+)-d(\d+)/.exec(hotelHref(match[1] ?? ''))
    const title = plain(match[2] ?? '')
    const g = hotel?.[1] ?? ''
    const id = hotel?.[2] ?? ''
    if (!title || !/^[1-9]\d{0,12}$/.test(g) || !/^[1-9]\d{0,12}$/.test(id)) continue
    const previous = items.at(-1)
    if (previous?.id === id) {
      if (!previous.title.includes(title)) previous.title = `${previous.title} ${title}`.slice(0, 512)
      continue
    }
    if (seen.has(id) || items.length >= ITEM_LIMIT) continue
    seen.add(id)
    items.push({ id, title: title.slice(0, 512), url: `https://www.tripadvisor.com/Hotel_Review-g${g}-d${id}` })
  }
  if (items.length === 0) throw new Error(message)
  return items
}

/** Fixed public endpoints for this group. */
export const publicRoutes: readonly FeedRoute[] = [
  { sourceName: 'Tripadvisor', flow: 'F4', url: TRAVELERS_HOTELS, userAgent: DEFAULT_USER_AGENT, parse: parseTravelersChoiceHotels },
]

/** Resource-selected endpoints for this group. */
export const inputSources: ReadonlyMap<string, FeedInputAdapter> = new Map()
