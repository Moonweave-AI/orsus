/** Read the connected owner's Following timeline through their Bluesky PDS. */
import { invalidWorkspaceResponse, readWorkspaceJson, workspaceItem, workspaceRows } from './workspace-request.mjs'

const METHOD = 'app.bsky.feed.getTimeline'
const APP_VIEW = 'did:web:api.bsky.app#bsky_appview'
const AUDIENCE = APP_VIEW.replace('#', '%23')
const TIMELINE_SCOPE = `rpc:${METHOD}?aud=${AUDIENCE}`
const BOOKMARK_SCOPE = `rpc:app.bsky.bookmark.getBookmarks?aud=${AUDIENCE}`
const POST_URI = /^at:\/\/(did:(?:plc:[a-z2-7]{24}|web:[a-zA-Z0-9._%-]+(?::[a-zA-Z0-9._%-]+)*))\/app\.bsky\.feed\.post\/([a-zA-Z0-9_~.-]{1,512})$/

/** OAuth client permissions for the two account feeds. */
export const BLUESKY_FEED_SCOPE = `atproto ${BOOKMARK_SCOPE} ${TIMELINE_SCOPE}`

/**
 * Retain only granted read scopes this broker requested. Legacy bookmark grants have no stored scope.
 * @param {unknown} value - Granted scope string from the provider.
 * @param {string} [requested] - Original or previously granted scopes.
 * @returns {string} Canonical local grant permissions.
 */
export function blueskyFeedScope(value, requested = BLUESKY_FEED_SCOPE) {
  if (typeof value !== 'string') throw new Response(null, { status: 403 })
  const granted = value.split(/\s+/).map(scope => {
    const [method, query, extra] = scope.split('?')
    if (!query || extra !== undefined || !scope.startsWith('rpc:')) return scope
    const params = new URLSearchParams(query)
    return params.size === 1 && params.get('aud') === APP_VIEW ? `${method}?aud=${AUDIENCE}` : scope
  })
  if (!granted.includes('atproto')) throw new Response(null, { status: 403 })
  return requested.split(' ').filter(scope => granted.includes(scope)).join(' ')
}

/**
 * Check that a stored grant can read the selected feed.
 * @param {string | undefined} scope - Verified grant permissions when recorded.
 * @param {'F2'|'F6'} flow - Account feed to read.
 */
export function requireBlueskyFeedScope(scope, flow) {
  if (scope === undefined && flow === 'F6') return
  const scopes = scope?.split(' ')
  if (!scopes?.includes(flow === 'F2' ? TIMELINE_SCOPE : BOOKMARK_SCOPE)) {
    throw new Response(null, { status: 401 })
  }
}

/**
 * Fetch and normalize timeline items. An empty native feed is a successful read.
 * @param {string} pds - Validated account PDS URL.
 * @param {Function} get - DPoP GET using the connected account's access token.
 * @returns {Promise<{items: object[], nonce: string | undefined}>} Feed and the last PDS nonce.
 */
export async function readBlueskyTimeline(pds, get) {
  const { response, nonce } = await get(`${pds}/xrpc/${METHOD}?limit=30`, { 'atproto-proxy': APP_VIEW })
  if (!response.ok) {
    const status = [401, 403, 429].includes(response.status) ? response.status : 502
    const retry = response.headers.get('retry-after')
    await response.body?.cancel()
    throw new Response(null, { status, ...(retry && { headers: { 'retry-after': retry } }) })
  }
  const body = await readWorkspaceJson(response)
  const rows = workspaceRows(body?.feed)
  const seen = new Set()
  const items = rows.flatMap(entry => {
    const post = entry?.post
    const uri = typeof post?.uri === 'string' && POST_URI.exec(post.uri)
    if (!uri || uri[1] !== post.author?.did || ['.', '..'].includes(uri[2]) || post.record?.$type !== 'app.bsky.feed.post') return []
    const text = typeof post.record.text === 'string' ? post.record.text : ''
    if (seen.has(post.uri)) return []
    seen.add(post.uri)
    const author = typeof post.author.handle === 'string' ? post.author.handle.trim() : ''
    const title = text.trim() || author || post.uri
    const url = `https://bsky.app/profile/${uri[1]}/post/${uri[2]}`
    return [workspaceItem(post.uri, title, url, post.record.createdAt, text)]
  })
  if (rows.length && !items.length) throw invalidWorkspaceResponse()
  return { items, nonce }
}
