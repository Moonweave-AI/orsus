/** eBay US account consent, Follow, Watch List, and selected seller listings. */
import { readWorkspaceJson, workspaceItem, workspaceRequest } from './workspace-request.mjs'

const AUTHORIZE = 'https://auth.ebay.com/oauth2/authorize'
const TOKEN = 'https://api.ebay.com/identity/v1/oauth2/token'
const GRAPHQL = 'https://graphqlapi.ebay.com/graphql'
const BROWSE_SEARCH = 'https://api.ebay.com/buy/browse/v1/item_summary/search'
const BROWSE_SCOPE = 'https://api.ebay.com/oauth/api_scope'
const SELLER_CATEGORY = /^([A-Za-z0-9_.-]{1,100})\/([1-9]\d{0,9})$/
const LISTING_LIMIT = 20
const SCOPE = ['buy.follow.read', 'buy.watchlist.read', 'commerce.identity.readonly']
  .map(scope => `https://api.ebay.com/oauth/api_scope/${scope}`).join(' ')
const PAGE_SIZE = 15
const MAX_PAGES = 2
const MAX_CUSTOM_LISTS = 3
const CUSTOM_PAGE_SIZE = 10
const PAGINATION = 'pagination { nextCursor }'
const ITEM = 'item { itemId itemIdRestReference }'

function reject(status) {
  throw new Response(null, { status })
}

function identifier(value) {
  return typeof value === 'string' && /^[^\u0000-\u0020\u007f]{1,512}$/.test(value) ? value : undefined
}

function label(value) {
  return typeof value === 'string' ? value.trim().slice(0, 512) : ''
}

function instant(value) {
  const parsed = typeof value === 'string' ? Date.parse(value) : NaN
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : undefined
}

async function accountDigest(id) {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(id)))
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
}

function credentials(env) {
  const clientId = env.FEED_EBAY_CLIENT_ID
  const clientSecret = env.FEED_EBAY_CLIENT_SECRET
  const ruName = env.FEED_EBAY_RUNAME
  if (typeof clientId !== 'string' || !/^[A-Za-z0-9_.-]{3,256}$/.test(clientId)
    || typeof clientSecret !== 'string' || !/^[\x21-\x7e]{3,512}$/.test(clientSecret)
    || typeof ruName !== 'string' || !/^[A-Za-z0-9_.-]{3,256}$/.test(ruName)) reject(503)
  return { clientId, clientSecret, ruName }
}

/** Build a single-use consent URL with the publisher's configured eBay RuName. */
export function startEbayConsent(state, env) {
  const { clientId, ruName } = credentials(env)
  const url = new URL(AUTHORIZE)
  url.search = new URLSearchParams({ client_id: clientId, redirect_uri: ruName, response_type: 'code', scope: SCOPE, state }).toString()
  return { url: url.href, record: { kind: 'pending' } }
}

async function payload(response) {
  if (!response.ok) {
    const status = [401, 403, 429].includes(response.status) ? response.status : 502
    const retryAfter = response.headers.get('retry-after')
    throw new Response(null, { status, ...(retryAfter && { headers: { 'retry-after': retryAfter } }) })
  }
  return readWorkspaceJson(response)
}

async function graphql(token, query, variables, upstream) {
  const data = await payload(await upstream(GRAPHQL, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'x-ebay-c-marketplace-id': 'EBAY_US' },
    body: JSON.stringify({ query, variables }),
  }))
  if (Array.isArray(data?.errors) && data.errors.length) {
    const codes = data.errors.map(error => error?.extensions?.errorCode ?? error?.extensions?.code)
    if (codes.includes('RATE_LIMITED')) reject(429)
    if (codes.includes('UNAUTHENTICATED')) reject(401)
    if (codes.includes('FORBIDDEN')) reject(403)
    reject(502)
  }
  if (!data?.data || typeof data.data !== 'object' || Array.isArray(data.data)) reject(502)
  return data.data
}

async function tokenRequest(fields, env, upstream) {
  const { clientId, clientSecret, ruName } = credentials(env)
  const body = new URLSearchParams(fields)
  if (fields.grant_type === 'authorization_code') body.set('redirect_uri', ruName)
  const response = await upstream(TOKEN, {
    method: 'POST',
    headers: { authorization: `Basic ${btoa(`${clientId}:${clientSecret}`)}`, 'content-type': 'application/x-www-form-urlencoded' },
    body,
  })
  if (response.status === 400) {
    const error = await response.json()
    reject(error?.error === 'invalid_grant' ? 401 : 502)
  }
  const result = await payload(response)
  if (typeof result?.access_token !== 'string' || !/^[\x21-\x7e]{1,16384}$/.test(result.access_token)
    || !Number.isSafeInteger(result.expires_in) || result.expires_in <= 0 || result.expires_in > 604_800) reject(502)
  const refresh = typeof result.refresh_token === 'string' && /^[\x21-\x7e]{1,16384}$/.test(result.refresh_token) ? result.refresh_token : undefined
  return { token: result.access_token, expiresAt: Date.now() + result.expires_in * 1000, ...(refresh && { refresh }) }
}

/** Exchange the eBay code and identify its authenticated actor without private profile fields. */
export async function exchangeEbayConsent(code, env, upstream) {
  if (typeof code !== 'string' || !/^[\x21-\x7e]{1,1024}$/.test(code)) reject(400)
  const grant = await tokenRequest({ grant_type: 'authorization_code', code }, env, upstream)
  if (!grant.refresh) reject(502)
  const actor = await ebayActor(grant.token, upstream)
  return { kind: 'session', ...grant, account: 'eBay', extra: { actor } }
}

async function ebayActor(token, upstream) {
  const user = (await graphql(token, 'query CantiluneUser { user { userId } }', undefined, upstream)).user
  const id = identifier(user?.userId)
  if (!id) reject(502)
  return accountDigest(id)
}

/** Refresh the existing account grant with the same read-only publisher configuration. */
export async function refreshEbayGrant(session, env, upstream) {
  if (!session.refresh) reject(401)
  const updated = await tokenRequest({ grant_type: 'refresh_token', refresh_token: session.refresh, scope: SCOPE }, env, upstream)
  const actor = await ebayActor(updated.token, upstream)
  const expected = session.extra?.actor ?? await accountDigest(session.account)
  if (expected !== actor) reject(401)
  return { ...session, ...updated, account: 'eBay', extra: { actor } }
}

/** Resolve an exact seller and category without accepting search operators.
 * @param resource - Seller username and eBay category ID separated by a slash.
 * @returns The selected seller and category, or undefined for an invalid selection.
 */
export function ebaySellerSelector(resource) {
  const selected = typeof resource === 'string' && SELLER_CATEGORY.exec(resource)
  return selected ? { seller: selected[1], category: selected[2] } : undefined
}

/** Read newly listed US items for the selected seller and category using the app's Browse grant.
 * @param resource - Seller username and eBay category ID separated by a slash.
 * @param env - Publisher application configuration.
 * @param upstream - Restricted broker transport.
 * @returns The provider-ordered first page of matching listings.
 */
export async function readEbaySellerListings(resource, env, upstream) {
  const selected = ebaySellerSelector(resource)
  if (!selected) reject(400)
  const { seller, category } = selected
  const grant = await tokenRequest({ grant_type: 'client_credentials', scope: BROWSE_SCOPE }, env, upstream)
  const url = new URL(BROWSE_SEARCH)
  url.search = new URLSearchParams({
    category_ids: category,
    filter: `sellers:{${seller}},buyingOptions:{FIXED_PRICE|AUCTION}`,
    sort: 'newlyListed', limit: String(LISTING_LIMIT), offset: '0',
  }).toString()
  const result = await payload(await upstream(url, {
    headers: { authorization: `Bearer ${grant.token}`, 'x-ebay-c-marketplace-id': 'EBAY_US', accept: 'application/json' },
  }))
  if (!Number.isSafeInteger(result?.total) || result.total < 0 || result.offset !== 0) reject(502)
  if (result.total === 0 && result.itemSummaries === undefined) return []
  const rows = result.itemSummaries
  if (!Array.isArray(rows) || rows.length > Math.min(result.total, LISTING_LIMIT) || !rows.length && result.total > 0) reject(502)
  const listings = new Map()
  for (const row of rows) {
    const match = typeof row?.itemId === 'string' && /^v1\|([1-9]\d{5,19})\|\d{1,20}$/.exec(row.itemId)
    const title = label(row?.title)
    const publishedAt = instant(row?.itemOriginDate)
    const username = row?.seller?.username
    if (!match || !title || !publishedAt || typeof username !== 'string' || username.toLowerCase() !== seller.toLowerCase()
      || row.listingMarketplaceId !== 'EBAY_US' || !Array.isArray(row.categories)
      || !row.categories.some(value => value?.categoryId === category)) reject(502)
    const id = match[1]
    if (!listings.has(id)) listings.set(id, {
      id, title, publishedAt, url: `https://www.ebay.com/itm/${id}`, summary: 'eBay US · Newly listed',
    })
  }
  return [...listings.values()]
}

/** Open one retained listing using the original seller, US category, and publisher authorization.
 * @param resource - Retained seller/category selection.
 * @param id - Native legacy listing ID retained by the Browse feed.
 * @param env - Publisher Browse configuration.
 * @param upstream - Restricted broker transport.
 * @returns One item with its bounded seller-written description.
 */
export async function readEbaySellerDetail(resource, id, env, upstream) {
  const selected = ebaySellerSelector(resource)
  if (!selected || !/^[1-9]\d{5,19}$/.test(id)) reject(400)
  const grant = await tokenRequest({ grant_type: 'client_credentials', scope: BROWSE_SCOPE }, env, upstream)
  const request = workspaceRequest(grant.token, upstream, { 'x-ebay-c-marketplace-id': 'EBAY_US' })
  const url = new URL('https://api.ebay.com/buy/browse/v1/item/get_item_by_legacy_id')
  url.searchParams.set('legacy_item_id', id)
  const listing = await request(url)
  const categories = typeof listing?.categoryIdPath === 'string' ? listing.categoryIdPath.split('|') : []
  const seller = listing?.seller?.username
  if (listing?.legacyItemId !== id || listing?.listingMarketplaceId !== 'EBAY_US'
    || typeof seller !== 'string' || seller.toLowerCase() !== selected.seller.toLowerCase()
    || (listing.categoryId !== selected.category && !categories.includes(selected.category))) reject(404)
  const description = listing.description
  if (typeof description !== 'string' || !description.trim()) return [workspaceItem(id, listing.title)]
  const format = /<\/?[A-Za-z][^>]*>/.test(description) ? 'html' : 'text'
  return [workspaceItem(id, listing.title, 'https://www.ebay.com/itm/' + id, undefined, description, format)]
}

function ebayLink(value, path) {
  const url = typeof value === 'string' ? URL.parse(value) : null
  if (!url || url.origin !== 'https://www.ebay.com' || url.username || url.password || !path.test(url.pathname)) return undefined
  return url.href
}

function entry(id, title, summary, url, time) {
  const publishedAt = instant(time)
  return { id, title, summary, ...(url && { url }), ...(publishedAt && { publishedAt }) }
}

async function pages(token, upstream, field, listField, query) {
  const rows = []
  let pageCursor
  for (let page = 0; page < MAX_PAGES; page++) {
    const data = (await graphql(token, query, { pagination: { maxPageSize: PAGE_SIZE, ...(pageCursor && { pageCursor }) } }, upstream))[field]
    const values = data?.[listField]
    if (!Array.isArray(values) || values.length > PAGE_SIZE) reject(502)
    rows.push(...values)
    const next = data.pagination?.nextCursor
    if (next === undefined || next === null || next === '') break
    if (!identifier(next) || next === pageCursor || !values.length) reject(502)
    pageCursor = next
  }
  return rows
}

function savedSearch(row) {
  const id = identifier(row?.savedSearchId)
  const title = label(row?.savedSearchName)
  if (!id || !title) reject(502)
  return entry(`saved-search:${id}`, title, 'eBay · Saved search', ebayLink(row.savedSearchUrl, /^\/sch\//), row.savedAt)
}

async function savedSeller(row) {
  const id = identifier(row?.seller?.userId)
  const username = label(row?.seller?.username)
  if (!id) reject(502)
  const url = /^[A-Za-z0-9_.-]{1,100}$/.test(username) ? `https://www.ebay.com/usr/${username}` : undefined
  return entry(`saved-seller:${await accountDigest(id)}`, username || 'eBay seller', 'eBay · Saved seller', url, row.savedAt)
}

function watched(row, group, summary, time) {
  const item = row?.item
  const id = identifier(item?.itemId)
  if (!id) reject(502)
  const listingId = typeof item.itemIdRestReference === 'string' ? /^v1\|([1-9]\d{5,19})\|\d{1,20}$/.exec(item.itemIdRestReference)?.[1] : undefined
  return entry(`${group}:${id}`, `eBay listing ${listingId ?? id}`, summary, listingId && `https://www.ebay.com/itm/${listingId}`, row[time])
}

function customLists(data) {
  const result = data.userCustomLists
  if (result?.__typename !== 'UserCustomListsSuccess' || !Array.isArray(result.customLists)) reject(502)
  return result.customLists
}

/** Read the connected account's saved searches/sellers or default and custom watch lists. */
export async function readEbayFeed(flow, token, upstream) {
  let items
  if (flow === 'F2') {
    const searches = await pages(token, upstream, 'userSavedSearches', 'savedSearches',
      `query CantiluneSavedSearches($pagination: PageInfoInput!) { userSavedSearches(input: { pagination: $pagination }) { ${PAGINATION} savedSearches { savedSearchId savedSearchName savedSearchUrl savedAt } } }`)
    const sellers = await pages(token, upstream, 'userSavedSellers', 'savedSellers',
      `query CantiluneSavedSellers($pagination: PageInfoInput!) { userSavedSellers(input: { pagination: $pagination, sort: DATE_ADDED_DESC }) { ${PAGINATION} savedSellers { seller { userId username } savedAt } } }`)
    items = [...searches.map(savedSearch), ...await Promise.all(sellers.map(savedSeller))]
  } else if (flow === 'F6') {
    const defaults = await pages(token, upstream, 'userWatchList', 'items',
      `query CantiluneWatchList($pagination: PageInfoInput!) { userWatchList(input: { pagination: $pagination }) { ${PAGINATION} items { ${ITEM} startedWatchingAt } } }`)
    const lists = customLists(await graphql(token,
      'query CantiluneCustomLists { userCustomLists { __typename ... on UserCustomListsSuccess { customLists { customListId name } } } }', undefined, upstream))
    const selected = lists.slice(0, MAX_CUSTOM_LISTS)
    const names = new Map(selected.map(row => [identifier(row?.customListId), label(row?.name)]))
    if (names.size !== selected.length || names.has(undefined) || [...names.values()].some(name => !name)) reject(502)
    const grouped = names.size ? customLists(await graphql(token,
      `query CantiluneCustomItems($ids: [ID!]!) { userCustomLists(input: { filter: { customListIds: $ids } }) { __typename ... on UserCustomListsSuccess { customLists { customListId items(input: { pagination: { maxPageSize: ${CUSTOM_PAGE_SIZE} } }) { results { ${ITEM} addedAt } } } } } }`,
      { ids: [...names.keys()] }, upstream)) : []
    if (grouped.length !== names.size || new Set(grouped.map(list => list?.customListId)).size !== names.size) reject(502)
    items = [...defaults.map(row => watched(row, 'watch', 'eBay · Default watch list', 'startedWatchingAt'))]
    for (const list of grouped) {
      const name = names.get(list?.customListId)
      const rows = list?.items?.results
      if (!name || !Array.isArray(rows) || rows.length > CUSTOM_PAGE_SIZE) reject(502)
      items.push(...rows.map(row => watched(row, `custom:${list.customListId}`, `eBay · ${name}`, 'addedAt')))
    }
  } else {
    reject(400)
  }
  const ordered = new Map(items.map(item => [item.id, item]))
  return [...ordered.values()].sort((left, right) => (right.publishedAt ?? '').localeCompare(left.publishedAt ?? '')).slice(0, 30)
}
