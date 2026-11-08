/** Read-only Google Business Profile operations for the merchant's own authorized project. */

const ORIGIN = 'https://mybusiness.googleapis.com'
const RESOURCE = /^accounts\/[1-9]\d{0,24}\/locations\/[1-9]\d{0,24}$/
const ROW_ID = /^[A-Za-z0-9_-]{1,256}$/
const PAGE_SIZE = 20

function text(value, size) {
  return typeof value === 'string' ? value.trim().slice(0, size) : ''
}

function instant(value) {
  const parsed = typeof value === 'string' ? Date.parse(value) : NaN
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : undefined
}

function resourceId(name, parent, field) {
  const prefix = `${parent}/${field}/`
  if (typeof name !== 'string' || !name.startsWith(prefix)) return undefined
  const id = name.slice(prefix.length)
  return ROW_ID.test(id) ? id : undefined
}

function reviewEntry(review, parent) {
  const id = resourceId(review?.name, parent, 'reviews')
  const summary = text(review?.comment, 8192)
  const time = instant(review?.updateTime) ?? instant(review?.createTime)
  if (!id || id !== review.reviewId || !time) throw new Response(null, { status: 502 })
  if (!summary) return undefined
  const reply = text(review.reviewReply?.comment, 4096)
  const replyTime = reply ? instant(review.reviewReply.updateTime) : undefined
  return {
    id, title: summary.split(/\n/, 1)[0].slice(0, 160), publishedAt: replyTime && replyTime > time ? replyTime : time,
    summary: reply ? `${summary}\n\nBusiness reply: ${reply}` : summary,
  }
}

function postEntry(post, parent) {
  const id = resourceId(post?.name, parent, 'localPosts')
  if (!id) throw new Response(null, { status: 502 })
  if (!['LIVE', 'RECURRING'].includes(post.state)) return undefined
  const summary = text(post.summary, 8192)
  const title = text(post.event?.title, 160) || summary.split(/\n/, 1)[0].slice(0, 160)
  const publishedAt = instant(post.updateTime) ?? instant(post.createTime)
  if (!title || !publishedAt) throw new Response(null, { status: 502 })
  const url = typeof post.searchUrl === 'string' ? URL.parse(post.searchUrl) : null
  const googleUrl = url && ['https://local.google.com', 'https://www.google.com', 'https://maps.google.com'].includes(url.origin)
    && !url.username && !url.password && url
  return { id, title, publishedAt, ...(summary && { summary }), ...(googleUrl && { url: googleUrl.href }) }
}

/** Read reviews or public posts at one authorized location. Caller enforces project ownership and retention policy.
 * @param {'F3'|'F5'} flow - Reviews and business replies, or published local posts.
 * @param {string} parent - Exact accounts/{id}/locations/{id} selection.
 * @param {string} token - Merchant project OAuth token with Business Profile scope.
 * @param {typeof fetch} upstream - Bounded fetch to the fixed Google Business Profile origin.
 * @returns {Promise<object[]>} A bounded selected-location snapshot.
 */
export async function readGoogleBusiness(flow, parent, token, upstream) {
  if (typeof parent !== 'string' || !RESOURCE.test(parent) || !['F3', 'F5'].includes(flow)) throw new Response(null, { status: 400 })
  if (typeof token !== 'string' || !/^[\x21-\x7e]{1,16384}$/.test(token)) throw new Response(null, { status: 401 })
  const field = flow === 'F3' ? 'reviews' : 'localPosts'
  const url = new URL(`/v4/${parent}/${field}`, ORIGIN)
  url.searchParams.set('pageSize', String(PAGE_SIZE))
  if (flow === 'F3') url.searchParams.set('orderBy', 'updateTime desc')
  const response = await upstream(url.href, { method: 'GET', redirect: 'error', headers: {
    accept: 'application/json', authorization: `Bearer ${token}`,
  } })
  if (!response.ok) {
    const status = [401, 403, 404, 429].includes(response.status) ? response.status : 502
    const retryAfter = response.headers.get('retry-after')
    throw new Response(null, { status, ...(retryAfter && { headers: { 'retry-after': retryAfter } }) })
  }
  const raw = await response.text()
  if (!raw || raw.length > 1_048_576) throw new Response(null, { status: 502 })
  let data
  try {
    data = JSON.parse(raw)
  } catch {
    throw new Response(null, { status: 502 })
  }
  if (!data || typeof data !== 'object' || Array.isArray(data) || data.error) throw new Response(null, { status: 502 })
  const rows = data[field] ?? []
  if (!Array.isArray(rows) || rows.length > PAGE_SIZE || (!rows.length && data.nextPageToken)) throw new Response(null, { status: 502 })
  const decode = flow === 'F3' ? reviewEntry : postEntry
  return rows.map(row => decode(row, parent)).filter(Boolean).sort((left, right) => right.publishedAt.localeCompare(left.publishedAt))
}
