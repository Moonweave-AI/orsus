/** Desktop reads for wave 1 group a15. */
import { defineFeedSource, type OpenCliFeedDescriptor } from '../../feed-descriptor.ts'
import { ebayItemDetail, ebayPublicVerification, ebaySellerListings } from './a15-ebay.ts'

const productAgent = 'cantilune/0.0.1 (+https://github.com/deepseek-ai)'

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {}
}

function parseEbayDeals(body: string): readonly { id: string; title: string; url: string }[] {
  const html = record(record(JSON.parse(body)).fulfillmentValue).listingsHtml
  if (typeof html !== 'string') throw new Error('Invalid eBay deals')
  return html.split('data-listing-id=').slice(1).flatMap((tile) => {
    const id = /^(\d+)/.exec(tile)?.[1]
    const title = /class=ebayui-ellipsis-2>([^<]+)/.exec(tile)?.[1]?.trim()
    if (!id || !/^[0-9]{9,15}$/.test(id) || !title) return []
    return [{ id, title, url: `https://www.ebay.com/itm/${id}` }]
  })
}

async function readEbayDeals(fetch: typeof globalThis.fetch, dealType: 'featured' | 'trending'): Promise<unknown> {
  const home = await fetch('https://www.ebay.com/deals', { headers: { 'user-agent': productAgent } })
  if (!home.ok) throw new Error(`eBay deals returned HTTP ${home.status}`)
  const cookie = home.headers.getSetCookie().map(value => value.split(';', 1)[0] ?? '').filter(value => value.includes('=')).join('; ')
  if (!cookie.includes('dp1=')) throw new Error('Missing eBay deals cookie')
  const response = await fetch(`https://www.ebay.com/deals/spoke/ajax/listings?_ofs=0&category_path_seo=all&deal_type=${dealType}`, {
    headers: { accept: 'application/json', cookie, 'user-agent': productAgent },
  })
  if (!response.ok) throw new Error(`eBay deals returned HTTP ${response.status}`)
  return parseEbayDeals(await response.text())
}

async function readDefiLlamaRecent({ fetch }: { fetch: typeof globalThis.fetch }): Promise<unknown> {
  const response = await fetch('https://api.llama.fi/protocols')
  if (!response.ok) throw new Error(`DefiLlama returned HTTP ${response.status}`)
  const protocols: unknown = JSON.parse(await response.text())
  if (!Array.isArray(protocols)) throw new Error('Invalid DefiLlama protocols')
  return protocols.flatMap((value): { slug: string; name: string; listedAt: number }[] => {
    const protocol = record(value)
    if (typeof protocol.slug !== 'string' || !/^[a-z0-9]+(?:[.-][a-z0-9]+)*$/.test(protocol.slug)) return []
    if (typeof protocol.name !== 'string' || !protocol.name.trim()) return []
    if (typeof protocol.listedAt !== 'number' || !Number.isSafeInteger(protocol.listedAt) || protocol.listedAt < 0 || protocol.listedAt > 4_000_000_000) return []
    return [{ slug: protocol.slug, name: protocol.name.trim(), listedAt: protocol.listedAt }]
  }).sort((left, right) => right.listedAt - left.listedAt).map(protocol => ({
    slug: protocol.slug, name: protocol.name, url: `https://defillama.com/protocol/${protocol.slug}`,
    publishedAt: new Date(protocol.listedAt * 1000).toISOString(),
  }))
}

/** Public reads that need the deals cookie or a protocols document above the host byte limit. */
export const feeds: readonly OpenCliFeedDescriptor[] = [
  defineFeedSource('Ebay', 'https://www.ebay.com', {
    F1: {
      driver: 'local', browser: false, authentication: 'anonymous', args: {}, networkOrigins: ['https://www.ebay.com'], maxRequests: 2,
      fields: { id: 'id', title: 'title', url: 'url' },
      read: ({ fetch }) => readEbayDeals(fetch, 'featured'),
    },
    F4: {
      driver: 'local', browser: false, authentication: 'anonymous', args: {}, networkOrigins: ['https://www.ebay.com'], maxRequests: 2,
      fields: { id: 'id', title: 'title', url: 'url' },
      read: ({ fetch }) => readEbayDeals(fetch, 'trending'),
    },
    F5: ebaySellerListings,
  }, {
    publicVerificationRoute: ebayPublicVerification,
    detail: { input: 'id', command: ebayItemDetail },
  }),
  defineFeedSource('DefiLlama', 'https://defillama.com', {
    F5: {
      driver: 'local', browser: false, args: {}, networkOrigins: ['https://api.llama.fi'], maxRequests: 1,
      fields: { id: 'slug', title: 'name', url: 'url', publishedAt: 'publishedAt' },
      read: readDefiLlamaRecent,
    },
  }),
]
