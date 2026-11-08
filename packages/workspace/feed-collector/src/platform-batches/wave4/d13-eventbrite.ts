/** Eventbrite’s public location shelves and organizer event listings. */
import { defaultTreeAdapter, parse, serialize, type DefaultTreeAdapterTypes } from 'parse5'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { NativeFeedDetailRoute, NativeFeedSearchRoute } from '../../public-api.ts'
import type { FeedRoute } from '../../routes.ts'
import type { ParsedFeedItem } from '../../types.ts'

const ORIGIN = 'https://www.eventbrite.com'
const US = '/d/united-states/events/'
const PLACE = /^\/d\/([a-z0-9][a-z0-9-]{1,79})\/events\/$/
const ORGANIZER = /^\/api\/v3\/organizers\/([1-9][0-9]{0,19})\/events\/$/
const ORGANIZER_PAGE = /^\/o\/(?:[a-z0-9-]+-)?([1-9][0-9]{0,19})\/?$/
const EVENT_ID = /^[1-9][0-9]{0,19}$/
const EVENT_PAGE = /^\/e\/[a-z0-9-]+-tickets-([1-9][0-9]{0,19})\/?$/
const BROWSER = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/140.0.0.0 Safari/537.36'
type Node = DefaultTreeAdapterTypes.Node
type Element = DefaultTreeAdapterTypes.Element

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {}
}

function attr(node: Element, name: string): string | undefined {
  return node.attrs.find(item => item.name === name)?.value
}

function* elements(node: Node, match: (element: Element) => boolean): Generator<Element, void> {
  if (defaultTreeAdapter.isElementNode(node) && match(node)) yield node
  if ('childNodes' in node) for (const child of node.childNodes) yield* elements(child, match)
}

function text(value: unknown, max = 512): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

function date(value: unknown): string | undefined {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value)) return undefined
  const stamp = Date.parse(value)
  return Number.isFinite(stamp) ? new Date(stamp).toISOString() : undefined
}

function eventPage(value: unknown, id: string): URL | undefined {
  const url = typeof value === 'string' ? URL.parse(value) : null
  if (!url || url.origin !== ORIGIN || url.username || url.password || EVENT_PAGE.exec(url.pathname)?.[1] !== id) return undefined
  return new URL(url.pathname, ORIGIN)
}

function item(id: unknown, urlValue: unknown, titleValue: unknown, time: unknown, summaryValue: unknown): ParsedFeedItem | undefined {
  if (typeof id !== 'string' || !EVENT_ID.test(id)) return undefined
  const url = eventPage(urlValue, id)
  const title = text(titleValue)
  if (!url || !title) return undefined
  const publishedAt = date(time)
  const summary = text(summaryValue)
  return { id, title, url: url.href, ...(publishedAt && { publishedAt }), ...(summary && { summary }) }
}

function serverData(body: string): Record<string, unknown> {
  const json = /^\s*window\.__SERVER_DATA__\s*=\s*(\{[^\r\n]+\});[ \t]*$/m.exec(body)?.[1]
  if (!json) throw new Error('Eventbrite page did not supply event data')
  return record(JSON.parse(json))
}

function destinationEvents(events: unknown): readonly ParsedFeedItem[] {
  if (!Array.isArray(events) || events.length > 30) throw new Error('Eventbrite event results are unavailable')
  const items = new Map<string, ParsedFeedItem>()
  for (const value of events) {
    const event = record(value)
    if (event.is_protected_event !== false || event.is_cancelled === true || event._type !== 'destination_event' || event.id !== event.eventbrite_event_id) continue
    const result = item(event.id, event.url, event.name, event.published, event.summary)
    if (result && !items.has(result.id)) items.set(result.id, result)
  }
  if (events.length && !items.size) throw new Error('Eventbrite results did not contain a public event')
  return [...items.values()]
}

function popular(body: string, path: string): readonly ParsedFeedItem[] {
  const place = PLACE.exec(path)?.[1]
  const data = serverData(body)
  if (!place || data.location_slug !== place || data.canonical_url !== path || data.countrySlug !== 'united-states' || !Array.isArray(data.buckets)) {
    throw new Error('Eventbrite public location did not match the selected U.S. location')
  }
  const shelves = data.buckets.map(record).filter(bucket => bucket.key === 'popular_events')
  if (shelves.length !== 1) throw new Error('Eventbrite Popular shelf is unavailable')
  return destinationEvents(shelves[0]?.events)
}

function organizerUrl(id: string, page?: number): URL {
  const url = new URL(`/api/v3/organizers/${id}/events/`, ORIGIN)
  url.search = new URLSearchParams({ status: 'live', order_by: 'start_desc', ...(page && { page: String(page) }) }).toString()
  return url
}

/** Eventbrite’s own Popular shelf for the United States, in displayed order. */
export const eventbritePopular: FeedRoute = {
  sourceName: 'Eventbrite', flow: 'F4', url: ORIGIN + US, userAgent: BROWSER, parse: body => popular(body, US),
}

/** Selected U.S. Popular shelf and active public events from a selected organizer. */
export const eventbritePublicInputs: FeedInputAdapter = {
  input: 'account', inputByFlow: { F4: 'site' }, flows: ['F4', 'F5'], format: 'json', fixedOrigin: ORIGIN, maxRequests: 2,
  resolve(input, flow) {
    const url = URL.parse(input)
    const owned = url && url.origin === ORIGIN && !url.username && !url.password && !url.search && !url.hash ? url.pathname : undefined
    if (flow === 'F4') {
      const path = owned ?? `/d/${input}/events/`
      return PLACE.test(path) ? new URL(path, ORIGIN) : undefined
    }
    if (flow !== 'F5') return undefined
    const id = owned ? ORGANIZER_PAGE.exec(owned)?.[1] : input
    return id && EVENT_ID.test(id) ? organizerUrl(id) : undefined
  },
  async readFixed(url, fetcher) {
    if (url.origin !== ORIGIN || url.username || url.password || url.hash) throw new Error('Invalid Eventbrite selection')
    if (PLACE.test(url.pathname) && !url.search) {
      const response = await fetcher(url, { headers: { 'user-agent': BROWSER, accept: 'text/html' } })
      if (!response.ok) throw new Error(`Eventbrite location returned HTTP ${response.status}`)
      return popular(await response.text(), url.pathname)
    }
    const id = ORGANIZER.exec(url.pathname)?.[1]
    if (!id) throw new Error('Invalid Eventbrite organizer selection')
    const items = new Map<string, ParsedFeedItem>()
    for (const page of [1, 2]) {
      const response = await fetcher(organizerUrl(id, page === 1 ? undefined : page), { headers: { accept: 'application/json' } })
      if (!response.ok) throw new Error(`Eventbrite organizer returned HTTP ${response.status}`)
      const data = record(await response.json())
      const paging = record(data.pagination)
      if (!Array.isArray(data.events) || data.events.length > 50 || paging.page_number !== page || typeof paging.has_more_items !== 'boolean') {
        throw new Error('Invalid Eventbrite organizer events')
      }
      for (const value of data.events) {
        const event = record(value)
        if (event.organizer_id !== id) throw new Error('Eventbrite event belongs to another organizer')
        if (event.listed !== true || event.status !== 'live' || event.is_locked === true
          || (event.privacy_setting != null && event.privacy_setting !== 'unlocked')) continue
        const result = item(event.id, event.url, record(event.name).text, event.changed ?? event.published, event.summary)
        if (result && !items.has(result.id)) items.set(result.id, result)
      }
      if (!paging.has_more_items) break
    }
    return [...items.values()].sort((a, b) => (b.publishedAt ?? '').localeCompare(a.publishedAt ?? '')).slice(0, 30)
  },
}

function queryKey(query: string): string {
  return query.trim().replace(/\s+/g, ' ').toLowerCase()
}

/** Eventbrite’s native keyword search for public U.S. events. */
export const eventbritePublicSearch: NativeFeedSearchRoute = {
  sourceName: 'Eventbrite', flow: 'F4', userAgent: BROWSER, accept: 'text/html',
  resolve(query) {
    const slug = queryKey(query).normalize('NFKD').replace(/\p{Mark}+/gu, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
    if (!slug || slug.length > 160) throw new Error('Invalid Eventbrite search query')
    const url = new URL(`/d/united-states/${slug}/`, ORIGIN)
    url.searchParams.set('q', query)
    return url
  },
  parse(body, query) {
    const data = serverData(body)
    const search = record(data.search_data)
    const actual = record(search.event_search).q
    if (!query || typeof actual !== 'string' || queryKey(actual) !== queryKey(query)
      || data.current_page !== 'search' || data.location_slug !== 'united-states') throw new Error('Eventbrite search did not match the query')
    return destinationEvents(record(search.events).results)
  },
}

/** Full public Eventbrite overview for a retained event's canonical page. */
export const eventbritePublicDetail: NativeFeedDetailRoute = {
  sourceName: 'Eventbrite', userAgent: BROWSER, accept: 'text/html', resolve: item => eventPage(item.url, item.id),
  parse(body, item) {
    const document = parse(body)
    const canonical = elements(document, node => node.tagName === 'link' && attr(node, 'rel') === 'canonical').next().value
    if (!canonical || !eventPage(attr(canonical, 'href'), item.id)) return undefined
    const main = elements(document, node => node.tagName === 'main').next().value
    if (!main || !elements(main, node => attr(node, 'data-testid') === 'event-details').next().value) return undefined
    const overview = elements(main, node => attr(node, 'data-testid') === 'section-wrapper-overview').next().value
    const content = overview && elements(overview, node => attr(node, 'class')?.split(/\s+/).some(name => name.startsWith('Overview-') && name.endsWith('__summary')) === true).next().value
    if (!content) return undefined
    const html = serialize(content).trim()
    return html ? { text: html, format: 'html' } : undefined
  },
}
