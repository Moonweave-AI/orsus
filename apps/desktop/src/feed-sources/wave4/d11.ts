/** Selected Shopify stores' public product updates, bestseller lists, and descriptions. */
import { defineFeedSource, type FeedCommand, type LocalFeedReader } from '../../feed-descriptor.ts'
import { d11OkxFeed } from './d11-okx.ts'
import { binanceSquareFeeds } from './d11-finance.ts'
import { d11MubuFeed } from './d11-mubu.ts'
import { d11WereadFeed } from './d11-weread.ts'
import { d11TemuFeed } from './d11-temu.ts'
import { d11SheinFeed } from './d11-shein.ts'

const STORES: readonly [string, ...string[]] = [
  'https://drinkolipop.com',
  'https://shop.bombas.com',
  'https://www.allbirds.com',
  'https://www.deathwishcoffee.com',
  'https://www.tentree.com',
]
const STORE_PATTERN = STORES.map(origin => origin.replaceAll('.', '\\.')).join('|')
const PRODUCT_PATH = /^\/products\/([a-z0-9-]{1,180})\/?$/
const PRODUCT_FIELDS = 'id title handle onlineStoreUrl publishedAt updatedAt'
const SHOP_FIELDS = 'shop { name primaryDomain { url } }'
const PAGE_SIZE = 10

type Read = Parameters<LocalFeedReader>[0]

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
}

function selectedStore(value: unknown): URL {
  const url = typeof value === 'string' ? URL.parse(value) : null
  if (!url || !STORES.includes(url.origin) || url.username || url.password || url.search || url.hash) {
    throw new Error('Unsupported Shopify store')
  }
  return url
}

async function storefront(fetcher: typeof fetch, origin: string, query: string, variables?: { handle: string } | { term: string }) {
  const response = await fetcher(`${origin}/api/2026-07/graphql.json`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ query, variables }),
  })
  if (!response.ok) throw new Error(`Shopify Storefront returned HTTP ${response.status}`)
  const result = record(await response.json())
  const data = record(result?.data)
  const shop = record(data?.shop)
  const shopUrl = record(shop?.primaryDomain)?.url
  if (!data || result?.errors !== undefined || typeof shop?.name !== 'string' || !shop.name.trim()
    || typeof shopUrl !== 'string' || URL.parse(shopUrl)?.href !== `${origin}/`) {
    throw new Error('Invalid Shopify storefront identity or response')
  }
  return { data, shop: shop.name.trim() }
}

async function search({ args, fetch }: Read) {
  const selector = typeof args.search === 'string' ? /^(\S+) ([^\u0000-\u001f\u007f]{1,120})$/.exec(args.search) : null
  const store = selectedStore(selector?.[1])
  const term = selector?.[2]?.trim()
  if (!term || store.pathname !== '/') throw new Error('Expected Shopify storefront and search terms')
  const { data, shop } = await storefront(fetch, store.origin,
    `query ProductSearch($term: String!) { ${SHOP_FIELDS} search(query: $term, first: ${PAGE_SIZE}, types: [PRODUCT]) { nodes { ... on Product { ${PRODUCT_FIELDS} } } } }`, { term })
  const nodes = record(data.search)?.nodes
  if (!Array.isArray(nodes) || nodes.length > PAGE_SIZE) throw new Error('Invalid Shopify product search')
  const items = new Map<string, { id: string; title: string; url: string; summary: string }>()
  for (const node of nodes) {
    const item = product(node, store.origin, 'publishedAt')
    if (item && !items.has(item.id)) items.set(item.id, { id: item.id, title: item.title, url: item.url, summary: `${shop} product search` })
  }
  return [...items.values()]
}

function product(value: unknown, origin: string, time: 'publishedAt' | 'updatedAt') {
  const row = record(value)
  if (!row) throw new Error('Invalid Shopify public product')
  if (row.onlineStoreUrl === null) return undefined
  const id = typeof row.id === 'string' ? /^gid:\/\/shopify\/Product\/([1-9][0-9]{0,17})$/.exec(row.id)?.[1] : undefined
  const url = typeof row.onlineStoreUrl === 'string' ? URL.parse(row.onlineStoreUrl) : null
  const handle = url && PRODUCT_PATH.exec(url.pathname)?.[1]
  const title = typeof row.title === 'string' ? row.title.trim() : ''
  if (!id || !url || url.origin !== origin || url.username || url.password || !title || !handle || handle !== row.handle) {
    throw new Error('Invalid Shopify public product')
  }
  const date = row[time]
  const publishedAt = typeof date === 'string' && Number.isFinite(Date.parse(date)) ? new Date(date).toISOString() : undefined
  const content = typeof row.description === 'string' ? row.description.trim() : ''
  return { id: `${url.hostname}:${id}`, handle, title, url: `${origin}/products/${handle}`, publishedAt, content }
}

function listing(sort: 'best-selling' | 'subscription' | 'updates'): LocalFeedReader {
  return async ({ fetch, args }) => {
    const store = selectedStore(args.store)
    if (store.pathname !== '/') throw new Error('Expected Shopify storefront URL')
    const ranked = sort === 'best-selling'
    const order = ranked ? 'sortKey: BEST_SELLING' : 'sortKey: UPDATED_AT, reverse: true'
    const { data, shop } = await storefront(fetch, store.origin,
      `{ ${SHOP_FIELDS} products(first: ${PAGE_SIZE}, ${order}) { nodes { ${PRODUCT_FIELDS} } } }`)
    const nodes = record(data.products)?.nodes
    if (!Array.isArray(nodes) || nodes.length > PAGE_SIZE) throw new Error('Invalid Shopify product list')
    const items = nodes.flatMap((node, index) => {
      const item = product(node, store.origin, ranked ? 'publishedAt' : 'updatedAt')
      if (!item) return []
      const label = ranked ? `#${index + 1} · ${shop} best sellers`
        : sort === 'subscription' ? `Cantilune store subscription · ${shop}` : `${shop} product updates`
      const { id, title, url, publishedAt } = item
      return [{ id, title, url, publishedAt, summary: label }]
    })
    if (new Set(items.map(item => item.id)).size !== items.length) throw new Error('Duplicate Shopify product entries')
    return items
  }
}

async function detail({ args, fetch }: Read) {
  const store = selectedStore(args.product)
  const handle = PRODUCT_PATH.exec(store.pathname)?.[1]
  if (!handle) throw new Error('Invalid Shopify product URL')
  const { data } = await storefront(fetch, store.origin,
    `query ProductDetail($handle: String!) { ${SHOP_FIELDS} product(handle: $handle) { ${PRODUCT_FIELDS} description } }`, { handle })
  const item = product(data.product, store.origin, 'publishedAt')
  if (!item || item.handle !== handle) throw new Error('Shopify returned another product')
  return [item]
}

const command = { driver: 'local', browser: false, authentication: 'anonymous', args: {}, networkOrigins: STORES, maxRequests: 1 } as const

function flow(read: LocalFeedReader): FeedCommand {
  return {
    ...command, read, parameters: [{ name: 'store', required: true }],
    input: { kind: 'site', argument: 'store', pattern: `(?:${STORE_PATTERN})/?` },
    fields: { publishedAt: 'publishedAt', summary: 'summary' },
  }
}

/** Read only verified real storefronts through the official tokenless product API. */
export const wave4D11Feeds = [d11OkxFeed, binanceSquareFeeds, d11MubuFeed, d11WereadFeed, d11TemuFeed, d11SheinFeed, defineFeedSource('Shopify商店生态', STORES[0], {
  F2: flow(listing('subscription')),
  F4: flow(listing('best-selling')),
  F5: flow(listing('updates')),
}, {
  search: {
    flow: 'F5', command: {
      ...command, read: search, parameters: [{ name: 'search', required: true }],
      input: { kind: 'query', argument: 'search', pattern: `(?:${STORE_PATTERN})/? [^\\u0000-\\u001f\\u007f]{1,120}` },
      fields: { summary: 'summary' },
    },
  },
  detail: {
    input: 'url', command: {
      ...command, read: detail, parameters: [{ name: 'product', required: true }],
      input: { kind: 'url', argument: 'product', pattern: `(?:${STORE_PATTERN})/products/[a-z0-9-]{1,180}/?` },
      fields: { publishedAt: 'publishedAt', content: 'content', contentFormat: 'text' },
    },
  },
})]
