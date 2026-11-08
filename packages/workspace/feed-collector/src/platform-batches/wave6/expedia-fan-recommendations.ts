/** Expedia E Studio destination recommendations from its public soccer campaign. */
import { parse } from 'parse5'
import type { ParsedFeedItem } from '../../types.ts'
import { attribute, element, elements, text } from '../wave4/d11-html.ts'

const ORIGIN = 'https://summerofsoccer.expedia.com'
const API = 'https://hotel-listing.expedia.pulselive.com'
const PATH = /^\/fan-experience\/[a-z]+(?:-[a-z]+)*$/u
const HOTEL_ID = /^[1-9][0-9]{0,11}$/u

/** Resolve only a destination page in Expedia's public soccer campaign.
 * @param input - Exact first-party destination URL.
 * @returns The trusted destination URL, or no match.
 */
export function resolveExpediaFanDestination(input: string): URL | undefined {
  const url = URL.parse(input)
  return url && url.origin === ORIGIN && !url.username && !url.password && !url.search && !url.hash
    && PATH.test(url.pathname) ? url : undefined
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
}

/** Read the campaign's declared recommendation order and resolve its first-party hotel metadata.
 * @param input - Exact public campaign destination URL.
 * @param fetcher - Bounded transport allowing only the campaign and hotel listing origins.
 * @returns The complete finite Recommended stays playlist as metadata summaries; this is sponsored editorial scope.
 */
export async function readExpediaFanRecommendations(input: string, fetcher: typeof fetch): Promise<readonly ParsedFeedItem[]> {
  const destination = resolveExpediaFanDestination(input)
  if (!destination) throw new Error('Select an Expedia soccer campaign destination URL')
  const response = await fetcher(destination, { headers: { accept: 'text/html' } })
  if (!response.ok) throw new Error(`Expedia campaign returned HTTP ${response.status}`)
  const doc = parse(await response.text())
  const canonical = element(doc, node => node.tagName === 'meta' && attribute(node, 'property') === 'og:url')
  const reported = canonical && attribute(canonical, 'content')
  if (reported !== destination.host + destination.pathname && reported !== destination.href) {
    throw new Error('Expedia returned another campaign destination')
  }
  const heading = element(doc, node => node.tagName === 'h1')
  const title = heading && text(heading)
  const modules = [...elements(doc)].filter(node => node.tagName === 'section'
    && attribute(node, 'data-widget') === 'hotel-listing/hotel-listing-root' && attribute(node, 'data-title') === 'Recommended stays')
  const module = modules[0]
  if (!title || !module || modules.length !== 1 || attribute(module, 'data-randomize-hotels') !== 'false') {
    throw new Error('Expedia destination Recommended stays module unavailable')
  }
  const playlist: unknown = JSON.parse(attribute(module, 'data-playlist') ?? 'null')
  if (!Array.isArray(playlist) || playlist.length === 0 || playlist.length > 50) throw new Error('Invalid Expedia destination hotel playlist')
  const ids = playlist.map(row => record(row)?.hotel)
  if (!ids.every((id): id is string => typeof id === 'string' && HOTEL_ID.test(id)) || new Set(ids).size !== ids.length) {
    throw new Error('Invalid Expedia recommended hotel identities')
  }
  const endpoint = new URL('/hotellisting/hotels', API)
  endpoint.searchParams.set('ids', ids.join(','))
  endpoint.searchParams.set('country', 'us')
  endpoint.searchParams.set('pos', 'expedia')
  const hotels = await fetcher(endpoint, { headers: { accept: 'application/json' } })
  if (!hotels.ok) throw new Error(`Expedia hotel listing returned HTTP ${hotels.status}`)
  const data = record(await hotels.json())
  if (!Array.isArray(data?.hotels) || data.numberOfHotels !== data.hotels.length || data.hotels.length !== ids.length) {
    throw new Error('Incomplete Expedia Recommended stays metadata')
  }
  const entries = new Map<string, ParsedFeedItem>()
  for (const value of data.hotels) {
    const row = record(value)
    const id = row?.id
    const url = typeof row?.url === 'string' ? URL.parse(row.url) : null
    const name = typeof row?.name === 'string' ? row.name.trim() : ''
    if (typeof id !== 'string' || !ids.includes(id) || entries.has(id) || !name || name.length > 512
      || !url || url.origin !== 'https://www.expedia.com' || url.username || url.password
      || url.pathname !== '/Hotel-Search' || url.searchParams.get('selected') !== id) {
      throw new Error('Invalid Expedia recommended hotel metadata')
    }
    const address = [row?.address, row?.city, row?.province, row?.country].filter((part): part is string => typeof part === 'string' && part.trim().length > 0).join(', ')
    // The listing service supplies metadata and date-sensitive quotes, not the hotel description.
    entries.set(id, { id, title: name, url: url.href, summary: `Expedia E Studio sponsored destination recommendations · ${title} · Recommended stays${address ? ` · ${address}` : ''}` })
  }
  return ids.map((id) => {
    const item = entries.get(id)
    if (!item) throw new Error('Incomplete Expedia Recommended stays metadata')
    return item
  })
}
