/** Tumblr's authenticated dashboard and account likes. */
const ORIGIN = 'https://api.tumblr.com'
const LIMIT = 20
const POST_ID = /^[0-9]+$/

function date(seconds) {
  const milliseconds = Number(seconds) * 1000
  return Number.isFinite(milliseconds) && Math.abs(milliseconds) <= 8.64e15 ? new Date(milliseconds).toISOString() : undefined
}

function text(value) {
  return typeof value === 'string' && value.trim() ? value : undefined
}

function postItem(post) {
  if (!POST_ID.test(post?.id_string ?? '') || typeof post.id_string !== 'string') return undefined
  const title = text(post.title) ?? text(post.summary) ?? text(post.blog_name)
  if (!title) return undefined
  const body = text(post.body) ?? text(post.caption) ?? text(post.description)
  const publishedAt = date(post.timestamp)
  return {
    id: post.id_string, title: title.slice(0, 512),
    ...(typeof post.post_url === 'string' && { url: post.post_url }),
    ...(publishedAt && { publishedAt }),
    ...(body && { content: { format: 'html', text: body.slice(0, 8192), ...(body.length > 8192 && { truncated: true }) } }),
  }
}

/** Read native dashboard posts or likes from the authorized Tumblr account.
 * @param {string} flow - F2 dashboard or F6 own likes.
 * @param {HeadersInit} headers - Headers carrying the account's existing basic-scope token.
 * @param {typeof fetch} fetcher - Transport restricted to the fixed Tumblr API origin.
 * @returns {Promise<object[]>} A bounded list in Tumblr's response order.
 */
export async function readTumblrFeed(flow, headers, fetcher) {
  const resource = flow === 'F2' ? { endpoint: '/v2/user/dashboard', field: 'posts' }
    : flow === 'F6' ? { endpoint: '/v2/user/likes', field: 'liked_posts' } : undefined
  if (!resource) throw new Response(null, { status: 400 })
  const response = await fetcher(ORIGIN + resource.endpoint + '?limit=' + LIMIT, { headers })
  if (!response.ok) {
    const status = [401, 403, 429].includes(response.status) ? response.status : 502
    const retryAfter = response.headers.get('retry-after')
    await response.body?.cancel()
    throw new Response(null, { status, ...(retryAfter && status === 429 && { headers: { 'retry-after': retryAfter } }) })
  }
  const body = await response.json()
  const rows = body?.response?.[resource.field]
  if (!Array.isArray(rows)) throw new Response(null, { status: 502 })
  return rows.slice(0, LIMIT).flatMap(post => {
    const item = postItem(post)
    return item ? [item] : []
  })
}
