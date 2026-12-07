/** Selected merchant and destination rankings published by Google Maps and Expedia Group. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/cantilune-web-fetch-http'
import { defaultTreeAdapter, parse, type DefaultTreeAdapterTypes } from 'parse5'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { ParsedFeedItem } from '../../types.ts'

const maps = new URL('https://blog.google/products-and-platforms/products/maps/google-maps-fan-favorite-dining-list/')
const expedia = new URL('https://partner.expediagroup.com/en-us/resources/blog/q1-2026-travel-trends-insights')
const expediaQ3 = new URL('https://partner.expediagroup.com/en-us/resources/blog/q3-2026-travel-trends-insights')
const cities = new Map([
  ['atlanta', 'Atlanta'], ['chicago', 'Chicago'], ['new-york', 'New York'], ['san-francisco', 'San Francisco'],
  ['seattle', 'Seattle'], ['london', 'London'], ['melbourne', 'Melbourne'], ['montreal', 'Montréal'],
  ['santiago', 'Santiago'], ['tokyo', 'Tokyo'],
])
const mapsMetrics = new Map([
  ['directions', { heading: '🚗 The most-navigated-to dining spots in every city', label: 'Most navigated to' }],
  ['budget', { heading: '💵Top-reviewed spots for big portions and small checks', label: 'Top reviewed for big portions and small checks' }],
])
const expediaMetrics = new Map([
  ['ski', { heading: 'Ski towns showing strong growth:', count: 5, label: 'Ski towns' }],
  ['beach', { heading: 'Beach destinations showing strong growth:', count: 4, label: 'Beach destinations' }],
])
const expediaRegions = new Set(['apac', 'emea', 'latam', 'noram'])

type Node = DefaultTreeAdapterTypes.Node
type Element = DefaultTreeAdapterTypes.Element

function attribute(node: Element, key: string): string | undefined {
  return node.attrs.find(attr => attr.name === key)?.value
}

function* walk(node: Node): Iterable<Node> {
  const pending = [node]
  while (pending.length) {
    const current = pending.pop()
    if (!current || defaultTreeAdapter.isElementNode(current) && ['script', 'style', 'template'].includes(current.tagName)) continue
    yield current
    if ('childNodes' in current) for (let index = current.childNodes.length - 1; index >= 0; index--) {
      const child = current.childNodes[index]
      if (child) pending.push(child)
    }
  }
}

function elements(node: Node): Element[] {
  return Array.from(walk(node)).filter(node => defaultTreeAdapter.isElementNode(node))
}

function children(node: Element, tag?: string): Element[] {
  return node.childNodes.filter((child): child is Element =>
    defaultTreeAdapter.isElementNode(child) && (tag === undefined || child.tagName === tag))
}

function text(node: Node): string {
  return Array.from(walk(node), child => defaultTreeAdapter.isTextNode(child) ? child.value : '').join('').replace(/\s+/g, ' ').trim()
}

function publication(body: string, source: URL, publisher: string): Element[] {
  const nodes = elements(parse(body))
  const [canonical, ...duplicates] = nodes.filter(node => node.tagName === 'link' && attribute(node, 'rel') === 'canonical')
  if (!canonical || duplicates.length || attribute(canonical, 'href') !== source.href) {
    throw new Error(`${publisher} returned another ranking publication`)
  }
  return nodes
}

function mapLink(value: string | undefined): { url: string; id: string } | undefined {
  const url = value && URL.parse(value)
  if (!url || url.username || url.password || url.hash) return undefined
  const cid = url.searchParams.get('cid')
  if (url.origin === 'https://maps.google.com' && url.pathname === '/maps' && url.searchParams.size === 1
    && cid && /^[1-9]\d{0,19}$/.test(cid)) return { url: url.href, id: cid }
  if (url.origin === 'https://maps.app.goo.gl' && !url.search && /^\/[A-Za-z0-9]{10,32}$/.test(url.pathname)) {
    return { url: url.href, id: url.pathname.slice(1) }
  }
  return undefined
}

function mapsRanking(body: string, cityKey: string, metricKey: string): readonly ParsedFeedItem[] {
  const city = cities.get(cityKey)
  const metric = mapsMetrics.get(metricKey)
  if (!city || !metric) throw new Error('Select a published Google Maps dining city and metric')
  const nodes = publication(body, maps, 'Google Maps')
  const heading = nodes.find(node => node.tagName === 'h2' && text(node) === metric.heading)
  const siblings = heading && heading.parentNode && 'tagName' in heading.parentNode ? children(heading.parentNode) : []
  const list = heading && siblings[siblings.indexOf(heading) + 1]
  if (!list || list.tagName !== 'ul') throw new Error('Google Maps dining list is missing its selected metric')
  const entries = children(list, 'li').filter(node => text(node).startsWith(`${city}: `))
  const row = entries.length === 1 ? entries[0] : undefined
  const anchors = row ? children(row, 'a') : []
  const link = anchors.length === 1 ? anchors[0] : undefined
  const place = link && mapLink(attribute(link, 'href'))
  const title = link && text(link)
  if (!place || !title || !row || text(row) !== `${city}: ${title}`) throw new Error('Google Maps dining list has no valid winner for the selected city')
  const summary = `${city} · ${metric.label} · Google Maps Fan-Favorite Dining List 2026`
  return [{
    id: `2026:${cityKey}:${metricKey}:${place.id}`, title, url: place.url, summary,
    content: { text: `${title}\n${summary}\n${maps.href}`, format: 'text' },
  }]
}

function orderedList(nodes: readonly Element[], label: string, count: number): Element[] {
  const heading = nodes.findIndex(node => /^h[34]$/.test(node.tagName) && text(node) === label)
  let list: Element | undefined
  if (heading !== -1) {
    for (const candidate of nodes.slice(heading + 1)) {
      if (/^h[1-6]$/.test(candidate.tagName)) break
      if (candidate.tagName === 'ol') { list = candidate; break }
    }
  }
  if (!list || attribute(list, 'reversed') !== undefined || (attribute(list, 'start') ?? '1') !== '1') {
    throw new Error('Expedia Group traveler insights ranking is unavailable')
  }
  const entries = children(list, 'li')
  if (entries.length !== count || entries.some((entry, index) => (attribute(entry, 'value') ?? String(index + 1)) !== String(index + 1))) {
    throw new Error('Expedia Group traveler insights ranking is incomplete or out of order')
  }
  return entries
}

function expediaRanking(body: string, key: string): readonly ParsedFeedItem[] {
  const metric = expediaMetrics.get(key)
  if (!metric) throw new Error('Select a published Expedia Group traveler insights list')
  const entries = orderedList(publication(body, expedia, 'Expedia Group'), metric.heading, metric.count)
  const seen = new Set<string>()
  let previous = Infinity
  return entries.map((entry, index) => {
    const value = /^(.+?): \+(\d{1,3})%$/.exec(text(entry))
    const title = value?.[1]
    const growth = Number(value?.[2])
    const rank = index + 1
    const keyTitle = title?.normalize('NFKC').toLowerCase()
    if (!title || !keyTitle || seen.has(keyTitle) || growth > previous) {
      throw new Error('Expedia Group traveler insights ranking has an invalid entry')
    }
    previous = growth
    seen.add(keyTitle)
    const summary = `#${rank} · +${growth}% search growth · ${metric.label} · Expedia Group Q1 2026 Traveler Insights`
    return {
      id: `2026-q1:${key}:${keyTitle}`, title, url: expedia.href, summary,
      content: { text: `${title}\n${summary}`, format: 'text' },
    }
  })
}

function expediaRegionalRanking(body: string, key: string): readonly ParsedFeedItem[] {
  const nodes = publication(body, expediaQ3, 'Expedia Group')
  const start = nodes.findIndex(node => node.tagName === 'h3' && text(node) === 'Top searched destinations by region')
  if (start === -1) throw new Error('Expedia Group regional rankings are unavailable')
  const end = nodes.findIndex((node, index) => index > start && node.tagName === 'h2')
  if (end === -1) throw new Error('Expedia Group regional rankings are incomplete')
  const region = key.toUpperCase()
  const entries = orderedList(nodes.slice(start + 1, end), `For ${region} travelers`, 10)
  const seen = new Set<string>()
  return entries.map((entry, index) => {
    const label = text(entry)
    const title = label.replace(/\*$/, '').trimEnd()
    const keyTitle = title.normalize('NFKC').toLowerCase()
    if (!title || title.length > 160 || seen.has(keyTitle) || title.includes('*')) {
      throw new Error('Expedia Group regional ranking has an invalid destination')
    }
    seen.add(keyTitle)
    const summary = `#${index + 1} · Top searched by ${region} travelers · Expedia Group Q3 2026 Travel Trends${label.endsWith('*') ? ' · New in the top ten' : ''}`
    return {
      id: `2026-q3:${key}:${keyTitle}`, title, url: expediaQ3.href, summary,
      content: { text: `${title}\n${summary}`, format: 'text' },
    }
  })
}

function selection(source: URL, value: string): URL {
  const url = new URL(source)
  url.hash = value
  return url
}

async function document(source: URL, fetcher: typeof fetch): Promise<string> {
  const response = await fetcher(source, { headers: { accept: 'text/html', 'user-agent': DEFAULT_USER_AGENT } })
  if (!response.ok) throw new Error(`Ranking publication returned HTTP ${response.status}`)
  return response.text()
}

/** Read named editions of first-party rankings, without substituting a generic place search. */
export const wave4D11CommerceRankingInputs: readonly (readonly [string, FeedInputAdapter])[] = [
  ['Google Maps商家', {
    input: 'query', flows: ['F4'], format: 'xml', fixedOrigin: maps.origin, maxRequests: 1,
    resolve(input, flow) {
      const match = /^2026\/([a-z-]+)\/(directions|budget)$/.exec(input)
      return flow === 'F4' && match?.[1] && cities.has(match[1]) ? selection(maps, input) : undefined
    },
    async readFixed(url, fetcher) {
      const match = /^#2026\/([a-z-]+)\/(directions|budget)$/.exec(url.hash)
      if (!match?.[1] || !match[2] || !cities.has(match[1]) || selection(maps, url.hash.slice(1)).href !== url.href) {
        throw new Error('Select a published Google Maps dining city and metric')
      }
      return mapsRanking(await document(maps, fetcher), match[1], match[2])
    },
  }],
  ['Expedia', {
    input: 'query', flows: ['F4'], format: 'xml', fixedOrigin: expedia.origin, maxRequests: 1,
    resolve(input, flow) {
      if (flow !== 'F4') return undefined
      if (/^2026-q1\/(ski|beach)$/.test(input)) return selection(expedia, input)
      const region = /^2026-q3\/([a-z]+)$/.exec(input)?.[1]
      if (region && expediaRegions.has(region)) return selection(expediaQ3, input)
    },
    async readFixed(url, fetcher) {
      const metric = /^#2026-q1\/(ski|beach)$/.exec(url.hash)?.[1]
      if (metric && selection(expedia, url.hash.slice(1)).href === url.href) {
        return expediaRanking(await document(expedia, fetcher), metric)
      }
      const region = /^#2026-q3\/([a-z]+)$/.exec(url.hash)?.[1]
      if (region && expediaRegions.has(region) && selection(expediaQ3, url.hash.slice(1)).href === url.href) {
        return expediaRegionalRanking(await document(expediaQ3, fetcher), region)
      }
      throw new Error('Select a published Expedia Group traveler insights list')
    },
  }],
]
