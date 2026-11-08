/** Public active listings from a selected Etsy shop using the publisher's approved API application. */

const PAGE_SIZE = 20
const ORIGIN = 'https://openapi.etsy.com'
const SHOP_ID = /^[1-9]\d{0,15}$/

function identifier(value) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? String(value) : undefined
}

function listingUrl(value, listingId) {
  const url = typeof value === 'string' ? URL.parse(value) : null
  if (!url || url.origin !== 'https://www.etsy.com' || url.username || url.password
    || !url.pathname.startsWith('/listing/') || url.pathname.split('/')[2] !== listingId) return undefined
  url.search = ''
  url.hash = ''
  return url.href
}

function publishedAt(value) {
  return Number.isSafeInteger(value) && value > 0 && value < 253402300799
    ? new Date(value * 1000).toISOString() : undefined
}

/** Read one page of active Etsy listings, in Etsy's default newest creation order.
 * @param {string} shopId - Selected numeric Etsy shop ID.
 * @param {object} env - Server-side Etsy app configuration.
 * @param {typeof fetch} upstream - Bounded fetch to the fixed API origin.
 * @returns {Promise<object[]>} The selected shop's active public listing metadata.
 */
export async function readEtsyShop(shopId, env, upstream) {
  if (typeof shopId !== 'string' || !SHOP_ID.test(shopId) || !Number.isSafeInteger(Number(shopId))) {
    throw new Response(null, { status: 400 })
  }
  const key = env.FEED_ETSY_KEYSTRING
  const secret = env.FEED_ETSY_SHARED_SECRET
  if (typeof key !== 'string' || !/^[A-Za-z0-9_-]{3,256}$/.test(key)
    || typeof secret !== 'string' || !/^[A-Za-z0-9_-]{3,256}$/.test(secret)) {
    throw new Response(null, { status: 503 })
  }
  const url = new URL(`/v3/application/shops/${shopId}/listings/active`, ORIGIN)
  url.searchParams.set('limit', String(PAGE_SIZE))
  const response = await upstream(url.href, {
    method: 'GET',
    redirect: 'error',
    headers: { accept: 'application/json', 'x-api-key': `${key}:${secret}` },
  })
  if (!response.ok) {
    const status = [401, 403, 404, 429].includes(response.status) ? response.status : 502
    const retryAfter = response.headers.get('retry-after')
    throw new Response(null, { status, ...(retryAfter && { headers: { 'retry-after': retryAfter } }) })
  }
  const body = await response.text()
  if (!body || body.length > 1_048_576) throw new Response(null, { status: 502 })
  let result
  try {
    result = JSON.parse(body)
  } catch {
    throw new Response(null, { status: 502 })
  }
  if (!Array.isArray(result?.results) || result.results.length > PAGE_SIZE
    || !Number.isSafeInteger(result.count) || result.count < result.results.length
    || (!result.results.length && result.count !== 0)) throw new Response(null, { status: 502 })
  const items = new Map()
  for (const row of result.results) {
    const id = identifier(row?.listing_id)
    const title = typeof row?.title === 'string' ? row.title.trim().slice(0, 512) : ''
    const url = id && listingUrl(row.url, id)
    const time = publishedAt(row?.original_creation_timestamp) ?? publishedAt(row?.creation_timestamp)
    if (identifier(row?.shop_id) !== shopId || row.state !== 'active' || !id || !title || !url || !time) {
      throw new Response(null, { status: 502 })
    }
    items.set(id, { id, title, url, publishedAt: time, ...(typeof row.description === 'string' && row.description.trim()
      && { summary: row.description.trim().slice(0, 2048) }) })
  }
  return [...items.values()]
}
