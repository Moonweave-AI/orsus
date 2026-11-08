/** Public Pinterest trend Pins and exact Pin descriptions. */
import type { NativeFeedDetailRoute } from '../public-api.ts'
import type { FeedRoute } from '../routes.ts'
import type { ParsedFeedItem } from '../types.ts'

const PINTEREST = 'https://www.pinterest.com'
const TRENDS = 'https://trends.pinterest.com'
const FEATURED = '/ads/v4/trends/topics/featured/US/SAVE'
const PIN_ID = /^[0-9]{1,24}$/
const TOPICS = 5
const PINS_PER_TOPIC = 4

function record(value: unknown): Record<string, unknown> | undefined {
  if (value && typeof value === 'object' && !Array.isArray(value)) return Object.fromEntries(Object.entries(value))
}

function pinUrl(id: string): string {
  return `${PINTEREST}/pin/${id}/`
}

function trendingPins(payload: unknown): readonly ParsedFeedItem[] {
  const envelope = record(payload)
  const resource = record(envelope?.resource)
  const result = record(envelope?.resource_response)
  if (resource?.name !== 'ApiResource' || record(resource.options)?.url !== FEATURED
    || result?.status !== 'success' || result.endpoint_name !== 'get_featured_topics_handler' || !Array.isArray(result.data)) {
    throw new Error('Invalid Pinterest featured trends')
  }
  const items = new Map<string, ParsedFeedItem>()
  for (const value of result.data.slice(0, TOPICS)) {
    const topic = record(value)
    if (topic?.is_published !== true || typeof topic.name !== 'string' || !topic.name.trim() || !Array.isArray(topic.pins)) continue
    for (const value of topic.pins.slice(0, PINS_PER_TOPIC)) {
      const id = record(value)?.id
      if (typeof id === 'string' && PIN_ID.test(id) && !items.has(id)) {
        items.set(id, { id, title: topic.name.trim(), url: pinUrl(id) })
      }
    }
  }
  return [...items.values()]
}

function featuredUrl(): URL {
  const url = new URL('/resource/ApiResource/get/', TRENDS)
  url.searchParams.set('source_url', '/')
  url.searchParams.set('data', JSON.stringify({
    options: { url: FEATURED, data: { publish_state: 'PUBLISHED', is_curation_automated: true } }, context: {},
  }))
  return url
}

/** Pinterest Trends' published US save trends, with the Pins selected by Pinterest for each topic. */
export const pinterestTrending: FeedRoute = {
  sourceName: 'Pinterest', flow: 'F4', url: featuredUrl().href,
  read: {
    origins: [TRENDS], maxRequests: 1,
    async collect(fetcher) {
      const response = await fetcher(featuredUrl(), { headers: {
        accept: 'application/json', 'x-requested-with': 'XMLHttpRequest', 'x-pinterest-appstate': 'active',
        'x-pinterest-pws-handler': 'trends/index.js', 'x-pinterest-source-url': '/',
      } })
      if (!response.ok) throw new Error('Pinterest featured trends unavailable')
      return trendingPins(await response.json())
    },
  },
}

/** Public Pin text from the exact Pin entity in the provider's server-rendered response. */
export const pinterestDetail: NativeFeedDetailRoute = {
  sourceName: 'Pinterest', accept: 'text/html',
  resolve(item) {
    return PIN_ID.test(item.id) && item.url === pinUrl(item.id) ? new URL(item.url) : undefined
  },
  parse(body, item) {
    const scripts = /<script\b[^>]*\bdata-relay-completed-request="true"[^>]*>([\s\S]*?)<\/script>/g
    for (const script of body.matchAll(scripts)) {
      const args = /^window\.__PWS_RELAY_REGISTER_COMPLETED_REQUEST__\(("(?:[^"\\]|\\.)*"),\s*(\{[\s\S]*\})\);\s*$/.exec(script[1] ?? '')
      if (!args?.[1] || !args[2]) continue
      const encoded: unknown = JSON.parse(args[1])
      if (typeof encoded !== 'string') throw new Error('Invalid Pinterest relay request')
      const request = record(JSON.parse(decodeURIComponent(encoded)))
      if (record(request?.variables)?.pinId !== item.id) continue
      const root = record(JSON.parse(args[2]))
      const result = record(record(root?.data)?.v3GetPinQueryv2)
      const pin = record(result?.data)
      if (result?.__typename !== 'PinResponse' || pin?.__typename !== 'Pin' || pin.entityId !== item.id) continue
      const description = typeof pin.description === 'string' ? pin.description.trim() : ''
      const title = typeof pin.gridTitle === 'string' ? pin.gridTitle.trim() : ''
      const text = description || title
      if (text) return { format: 'text', text }
    }
    return undefined
  },
}
