/** Trustpilot public business-unit reviews and the review deletion cursor. */

const ORIGIN = 'https://api.trustpilot.com'
const ID = /^[a-f0-9]{24}$/
const PAGE_SIZE = 20
const DAY = /^\d{4}-\d{2}-\d{2}$/

async function get(path, params, apiKey, upstream) {
  if (typeof apiKey !== 'string' || !/^[\x21-\x7e]{3,512}$/.test(apiKey)) throw new Response(null, { status: 503 })
  const url = new URL(path, ORIGIN)
  url.search = new URLSearchParams(params).toString()
  const response = await upstream(url.href, { method: 'GET', redirect: 'error', headers: { accept: 'application/json', apikey: apiKey } })
  if (!response.ok) {
    const status = [401, 403, 404, 429].includes(response.status) ? response.status : 502
    const retryAfter = response.headers.get('retry-after')
    throw new Response(null, { status, ...(retryAfter && { headers: { 'retry-after': retryAfter } }) })
  }
  const body = await response.text()
  if (!body || body.length > 1_048_576) throw new Response(null, { status: 502 })
  try {
    return JSON.parse(body)
  } catch {
    throw new Response(null, { status: 502 })
  }
}

function instant(value) {
  const time = typeof value === 'string' ? Date.parse(value) : NaN
  return Number.isFinite(time) ? new Date(time).toISOString() : undefined
}

function text(value, limit) {
  return typeof value === 'string' ? value.trim().slice(0, limit) : ''
}

/** Read a selected business unit's public reviews and its replies. Omit reviewer account fields.
 * @param {string} unitId - Trustpilot business-unit ID.
 * @param {string} apiKey - Key for an approved Trustpilot application.
 * @param {typeof fetch} upstream - Bounded fetch to the fixed Trustpilot API origin.
 * @returns {Promise<object[]>} The newest review threads and reply activity.
 */
export async function readTrustpilotReviews(unitId, apiKey, upstream) {
  if (typeof unitId !== 'string' || !ID.test(unitId)) throw new Response(null, { status: 400 })
  const result = await get(`/v1/business-units/${unitId}/reviews`, {
    page: '1', perPage: String(PAGE_SIZE), orderBy: 'createdat.desc', includeReportedReviews: 'false',
  }, apiKey, upstream)
  if (!Array.isArray(result?.reviews) || result.reviews.length > PAGE_SIZE) throw new Response(null, { status: 502 })
  const items = new Map()
  for (const review of result.reviews) {
    if (review?.reportData?.reviewVisibility === 'hidden') continue
    const id = review?.id
    const title = text(review?.title, 512)
    const content = text(review?.text, 8192)
    const createdAt = instant(review?.createdAt)
    if (typeof id !== 'string' || !ID.test(id) || review.businessUnit?.id !== unitId
      || !title || !content || !createdAt || !Number.isInteger(review.stars) || review.stars < 1 || review.stars > 5) {
      throw new Response(null, { status: 502 })
    }
    const reply = text(review.companyReply?.text, 4096)
    const replyAt = reply && (instant(review.companyReply.updatedAt) ?? instant(review.companyReply.createdAt))
    if (reply && !replyAt) throw new Response(null, { status: 502 })
    const url = `https://www.trustpilot.com/reviews/${id}`
    const publishedAt = [createdAt, instant(review.updatedAt), replyAt].sort().filter(Boolean).at(-1)
    const summary = reply ? `${review.stars}/5 · ${content}\n\nBusiness reply: ${reply}` : `${review.stars}/5 · ${content}`
    items.set(id, { id, title, url, publishedAt, summary })
  }
  return [...items.values()].sort((left, right) => right.publishedAt.localeCompare(left.publishedAt))
}

/** Read a page of official review deletions. Complete the cursor before advancing the caller's purge checkpoint.
 * @param {object} selection - Inclusive ISO date bounds and optional provider cursor.
 * @param {string} apiKey - Key for an approved Trustpilot application.
 * @param {typeof fetch} upstream - Bounded fetch to the fixed Trustpilot API origin.
 * @returns {Promise<{ids: string[], nextToken?: string}>} Review IDs to remove from retained storage.
 */
export async function readTrustpilotReviewDeletions({ startDate, endDate, nextToken }, apiKey, upstream) {
  const validCursor = value => typeof value === 'string' && /^[A-Za-z0-9_+/=-]{1,2048}$/.test(value)
  if (!DAY.test(startDate) || !DAY.test(endDate) || !instant(startDate) || !instant(endDate) || startDate > endDate
    || (nextToken !== undefined && !validCursor(nextToken))) throw new Response(null, { status: 400 })
  const result = await get('/v1/reviews/deletions', { startDate, endDate, limit: '100', ...(nextToken && { nextToken }) }, apiKey, upstream)
  if (!Array.isArray(result?.reviews) || result.reviews.length > 100 || (result.nextToken !== undefined && result.nextToken !== null
    && (!validCursor(result.nextToken) || result.nextToken === nextToken))) throw new Response(null, { status: 502 })
  const ids = result.reviews.map(row => row?.reviewId)
  if (ids.some(id => typeof id !== 'string' || !ID.test(id))) throw new Response(null, { status: 502 })
  return { ids: [...new Set(ids)], ...(result.nextToken && { nextToken: result.nextToken }) }
}
