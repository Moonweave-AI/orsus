/** Epic Games Store Wishlist from the store's own authenticated browser requests. */
import type { IPage } from '@jackwener/opencli/types'
import { defineFeedSource, FeedAuthRequiredError, type FeedActorVerifier } from '../../feed-descriptor.ts'
import { json, record, text } from './d01-transport.ts'

const STORE = 'https://store.epicgames.com'
const IDENTITY = 'https://www.epicgames.com'
const IDENTITY_PATH = '/id/api/account'
const ACCOUNT = IDENTITY + IDENTITY_PATH
const WISHLIST_PATH = '/en-US/wishlist'
const GRAPHQL = '/graphql'
const EPIC_ID = /^[a-f0-9]{32}$/i
const CATALOG_ID = /^[a-zA-Z0-9_-]{1,64}$/
const SLUG = /^[a-z0-9][a-z0-9-]{0,149}$/
const WISHLIST_URL = STORE + WISHLIST_PATH

function accountId(value: unknown): string | undefined {
  const id = text(value).toLowerCase()
  return EPIC_ID.test(id) ? id : undefined
}

const verifyActor: FeedActorVerifier = async (fetch, origin) => {
  const result = await json(fetch, origin + IDENTITY_PATH, 'Epic account', { headers: { accept: 'application/json' } })
  const id = accountId(result.id ?? result.accountId)
  if (!id) throw new Error('Epic account identity unavailable')
  return id
}

async function verifyAccountPage(page: IPage): Promise<string | null> {
  const account = await page.evaluate(({ origin, path }) => {
    if (location.origin !== origin || location.pathname !== path) return undefined
    const body = document.querySelector('body > pre')?.textContent ?? document.body.textContent
    if (!body || body.length > 20_000 || !body.trimStart().startsWith('{')) return undefined
    const value: unknown = JSON.parse(body)
    if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
    const result = value as Record<string, unknown>
    if (result.errorCode === 'errors.com.epicgames.unauthorized') return null
    return result.id ?? result.accountId
  }, { origin: IDENTITY, path: IDENTITY_PATH })
  if (account === null) return null
  const id = accountId(account)
  if (!id) throw new Error('Epic account identity unavailable')
  return id
}

type Observation = { name: string; id?: string; response: Record<string, unknown> }
type WishlistItem = { id: string; title: string; url: string; publishedAt?: string }

function observations(value: unknown): Observation[] {
  const entry = record(value)
  if (entry.captureComplete !== true || typeof entry.url !== 'string') return []
  const url = URL.parse(entry.url)
  if (url?.origin !== STORE || url.pathname !== GRAPHQL || url.username || url.password
    || typeof entry.responseStatus !== 'number' || entry.responseStatus < 200 || entry.responseStatus >= 300
    || entry.responseBodyTruncated !== false || typeof entry.responsePreview !== 'string'
    || typeof entry.responseContentType !== 'string' || !/^application\/json(?:;|$)/i.test(entry.responseContentType)) return []
  let requests: unknown
  if (entry.method === 'GET') {
    const variables: unknown = JSON.parse(url.searchParams.get('variables') ?? '{}')
    requests = [{ operationName: url.searchParams.get('operationName'), variables }]
  } else if (entry.method === 'POST' && entry.requestBodyTruncated === false && typeof entry.requestBodyPreview === 'string') {
    requests = JSON.parse(entry.requestBodyPreview)
  } else {
    return []
  }
  const body = entry.responsePreview.startsWith('base64:')
    ? Buffer.from(entry.responsePreview.slice(7), 'base64').toString('utf8') : entry.responsePreview
  const result: unknown = JSON.parse(body)
  const operations = Array.isArray(requests) ? requests : [requests]
  const responses = Array.isArray(result) ? result : [result]
  if (operations.length !== responses.length || operations.length > 30) return []
  return operations.flatMap((value, index) => {
    const operation = record(value)
    const name = text(operation.operationName)
    if (name !== 'myAccount' && name !== 'getWishlist' && name !== 'getWishlistQuery' && name !== 'getCatalogOffer') return []
    const response = record(responses[index])
    if (Array.isArray(response.errors) && response.errors.length) return []
    const id = accountId(record(operation.variables).accountId)
    return [{ name, ...(id && { id }), response: record(response.data) }]
  })
}

function offerKey(offer: Record<string, unknown>): string {
  const id = text(offer.id)
  const namespace = text(offer.namespace)
  return CATALOG_ID.test(id) && CATALOG_ID.test(namespace) ? `${namespace}:${id}` : ''
}

function wishlist(response: Record<string, unknown>, catalog: ReadonlyMap<string, Record<string, unknown>>): WishlistItem[] | undefined {
  const elements = record(record(response.Wishlist).wishlistItems).elements
  if (!Array.isArray(elements)) return undefined
  const items = new Map<string, WishlistItem>()
  for (const value of elements) {
    const entry = record(value)
    const id = text(entry.offerId)
    const namespace = text(entry.namespace)
    const key = `${namespace}:${id}`
    const offer = entry.offer ? record(entry.offer) : catalog.get(key) ?? {}
    const title = text(offer.title)
    const mappings = record(offer.catalogNs).mappings
    const mapping = Array.isArray(mappings) ? mappings.map(record).find(row => row.pageType === 'productHome') : undefined
    const slug = [text(mapping?.pageSlug), text(offer.productSlug), text(offer.urlSlug)].find(candidate => SLUG.test(candidate))
    if (!CATALOG_ID.test(id) || !CATALOG_ID.test(namespace) || !title || !slug || offer.id !== id || offer.namespace !== namespace) {
      return undefined
    }
    const date = Date.parse(text(entry.created))
    if (!items.has(key)) items.set(key, {
      id: key, title: title.slice(0, 512), url: `${STORE}/en-US/p/${slug}`,
      ...(Number.isFinite(date) && { publishedAt: new Date(date).toISOString() }),
    })
    if (items.size === 25) break
  }
  return [...items.values()]
}

async function captureWishlist(page: IPage, id: string): Promise<WishlistItem[]> {
  if (!page.startNetworkCapture || !page.readNetworkCapture || !await page.startNetworkCapture(GRAPHQL)) {
    throw new Error('Epic Store response capture unavailable')
  }
  await page.goto(WISHLIST_URL)
  let confirmed = false
  let pending: Record<string, unknown> | undefined
  const catalog = new Map<string, Record<string, unknown>>()
  for (let attempt = 0; attempt < 30; attempt++) {
    const responses = await page.readNetworkCapture({ retainIncomplete: true })
    for (const response of responses) {
      let matches: Observation[]
      try {
        matches = observations(response)
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error
        continue
      }
      for (const match of matches) {
        if (match.name === 'myAccount') {
          const viewer = accountId(record(record(match.response.Account).myAccount).id)
          if (viewer && viewer !== id) throw new FeedAuthRequiredError()
          if (viewer === id) confirmed = true
          continue
        }
        if (match.name === 'getCatalogOffer') {
          const offer = record(record(match.response.Catalog).catalogOffer)
          const key = offerKey(offer)
          if (key && catalog.size < 50) catalog.set(key, offer)
          continue
        }
        if (match.id && match.id !== id) throw new FeedAuthRequiredError()
        if (Array.isArray(record(record(match.response.Wishlist).wishlistItems).elements)) {
          pending = match.response
          if (match.id === id) confirmed = true
        }
      }
    }
    const items = confirmed && pending && wishlist(pending, catalog)
    if (items) {
      const onWishlist = await page.evaluate(({ origin, path }) => location.origin === origin && location.pathname === path,
        { origin: STORE, path: WISHLIST_PATH })
      if (!onWishlist) throw new Error('Epic Store opened a different page')
      await page.goto(ACCOUNT)
      if (await verifyAccountPage(page) !== id) throw new FeedAuthRequiredError()
      return items
    }
    await page.sleep(0.25)
  }
  throw new Error('Epic Store did not return an account-bound Wishlist with product details')
}

/** The Epic account's own native Wishlist, including catalog titles when the store supplies them. */
export const epicWishlistCultureFeed = defineFeedSource('Epic Games Store', STORE, {
  F6: {
    driver: 'local', browser: true, authentication: 'required', args: {}, origin: ACCOUNT,
    authCookies: { url: ACCOUNT, names: [['EPIC_SSO', 'EPIC_SSO_RM', 'EPIC_BEARER_TOKEN']], verifyActor },
    networkOrigins: [STORE, IDENTITY], maxRequests: 1,
    async read({ page }) {
      if (!page) throw new FeedAuthRequiredError()
      const id = await verifyAccountPage(page)
      if (!id) throw new FeedAuthRequiredError()
      return captureWishlist(page, id)
    },
  },
}, { loginUrl: WISHLIST_URL })
