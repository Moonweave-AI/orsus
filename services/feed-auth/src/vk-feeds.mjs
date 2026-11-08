/** VK ID consent and bounded, read-only VK social API feeds. */
import { invalidWorkspaceResponse, readWorkspaceJson, workspaceItem } from './workspace-request.mjs'

const ID = 'https://id.vk.ru'
const API = 'https://api.vk.ru/method/'
const VERSION = '5.199'
const SCOPE = ['wall', 'friends']
const ALLOWED_SCOPES = new Set([...SCOPE, 'vkid.personal_info'])
const COMMUNITY_TYPES = new Set(['group', 'page', 'event'])
const PROFILE = /^[A-Za-z][A-Za-z0-9_.]{1,63}$/
const PAGE_SIZE = 25
const MAX_PAGES = 2
const SUBSCRIPTION_PAGE_SIZE = 200

function reject(status) {
  throw new Response(null, { status })
}

function clientId(env, requireApproval = true) {
  const id = env.FEED_VK_CLIENT_ID
  if ((requireApproval && env.FEED_VK_SOCIAL_API_APPROVED !== 'true') || typeof id !== 'string' || !/^[1-9]\d{0,15}$/.test(id)) reject(503)
  return id
}

function opaque(value, max) {
  return typeof value === 'string' && value.length <= max && /^[\x21-\x7e]+$/.test(value)
}

function positiveId(value) {
  return Number.isSafeInteger(value) && value > 0
}

function ownerId(value) {
  return Number.isSafeInteger(value) && value !== 0
}

function base64url(bytes) {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function randomState() {
  return base64url(crypto.getRandomValues(new Uint8Array(32)))
}

function redirectUri(input) {
  const url = typeof input === 'string' && URL.parse(input)
  if (!url || url.protocol !== 'https:' || url.port || url.username || url.password || url.search || url.hash) reject(400)
  return url
}

async function json(response, oauth = false) {
  if (response.ok || (oauth && response.status === 400)) return readWorkspaceJson(response)
  const status = [401, 403, 429].includes(response.status) ? response.status : 502
  const retry = status === 429 && response.headers.get('retry-after')
  await response.body?.cancel()
  throw new Response(null, { status, ...(retry && { headers: { 'retry-after': retry } }) })
}

function vkError(code) {
  if ([5, 17, 18].includes(code)) reject(401)
  if ([6, 9, 29].includes(code)) reject(429)
  if ([7, 14, 15, 20, 23, 27, 28, 30, 200, 203, 1051].includes(code)) reject(403)
  throw invalidWorkspaceResponse()
}

async function call(method, token, params, upstream) {
  const body = new URLSearchParams({ ...params, v: VERSION, access_token: token })
  const payload = await json(await upstream(API + method, {
    method: 'POST', headers: { accept: 'application/json' }, body,
  }))
  if (payload?.error !== undefined) vkError(payload.error?.error_code)
  if (!payload || !Object.hasOwn(payload, 'response')) throw invalidWorkspaceResponse()
  return payload.response
}

function requireSocialScope(scope) {
  const granted = new Set(typeof scope === 'string' ? scope.trim().split(/[ ,]+/) : [])
  if (!SCOPE.every(value => granted.has(value)) || [...granted].some(value => !ALLOWED_SCOPES.has(value))) reject(403)
}

/** Start consent for a publisher-approved VK social API application.
 * @param {string} state - Broker-generated, single-use OAuth state.
 * @param {string} callback - Registered broker HTTPS callback.
 * @param {object} env - Publisher application ID and approval gate.
 * @returns {Promise<{url: string, record: object}>} Authorization URL and private pending exchange fields.
 */
export async function startVkConsent(state, callback, env) {
  const app = clientId(env)
  const redirect = redirectUri(callback)
  if (!opaque(state, 100)) reject(400)
  const verifier = randomState()
  const challenge = base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))))
  const url = new URL('/authorize', ID)
  url.search = new URLSearchParams({
    client_id: app, redirect_uri: redirect.href, response_type: 'code', scope: SCOPE.join(' '), state,
    code_challenge: challenge, code_challenge_method: 'S256',
  }).toString()
  return { url: url.href, record: { kind: 'pending', callback: redirect.href, state, verifier } }
}

async function grant(fields, state, callback, device, env, upstream) {
  const app = clientId(env)
  const url = new URL('/oauth2/auth', ID)
  const body = new URLSearchParams({ ...fields, client_id: app, redirect_uri: callback, device_id: device, state })
  const response = await upstream(url, { method: 'POST', headers: { accept: 'application/json' }, body })
  const data = await json(response, true)
  if (data?.error) {
    if (['invalid_grant', 'invalid_token', 'expired_token'].includes(data.error)) reject(401)
    if (['access_denied', 'invalid_scope', 'insufficient_scope', 'unauthorized_client'].includes(data.error)) reject(403)
    throw invalidWorkspaceResponse()
  }
  if (!response.ok || data?.state !== state || !opaque(data.access_token, 16384) || !opaque(data.refresh_token, 16384)
    || !positiveId(data.user_id) || !Number.isSafeInteger(data.expires_in) || data.expires_in < 1 || data.expires_in > 604800
    || typeof data.token_type !== 'string' || data.token_type.toLowerCase() !== 'bearer') throw invalidWorkspaceResponse()
  requireSocialScope(data.scope)
  const users = await call('users.get', data.access_token, {}, upstream)
  if (!Array.isArray(users) || users.length !== 1 || users[0]?.id !== data.user_id) reject(403)
  return { token: data.access_token, refresh: data.refresh_token, expiresAt: Date.now() + data.expires_in * 1000,
    account: String(data.user_id), extra: { device, callback, scope: data.scope } }
}

/** Complete VK ID authorization after the broker verifies its callback state.
 * @param {string} code - One-time VK ID authorization code.
 * @param {URL} callbackURL - VK ID redirect carrying its device ID.
 * @param {object} pending - Private state from startVkConsent.
 * @param {object} env - Publisher application configuration.
 * @param {typeof fetch} upstream - Redirect-blocking broker transport.
 * @returns {Promise<object>} Verified social API grant with a stable actor.
 */
export async function exchangeVkConsent(code, callbackURL, pending, env, upstream) {
  const callback = redirectUri(pending.callback)
  const states = callbackURL.searchParams.getAll('state')
  const devices = callbackURL.searchParams.getAll('device_id')
  const codes = callbackURL.searchParams.getAll('code')
  if (callbackURL.origin !== callback.origin || callbackURL.pathname !== callback.pathname
    || states.length !== 1 || states[0] !== pending.state || devices.length !== 1 || !opaque(devices[0], 256)
    || codes.length !== 1 || codes[0] !== code || !opaque(code, 4096) || !opaque(pending.verifier, 128)) reject(400)
  const connected = await grant({ grant_type: 'authorization_code', code, code_verifier: pending.verifier },
    pending.state, callback.href, devices[0], env, upstream)
  return { kind: 'session', ...connected }
}

/** Rotate the account's VK ID refresh grant and require the same actor.
 * @param {object} session - Existing private VK grant.
 * @param {object} env - Publisher application configuration.
 * @param {typeof fetch} upstream - Redirect-blocking broker transport.
 * @returns {Promise<object>} Rotated grant for the same VK account.
 */
export async function refreshVkGrant(session, env, upstream) {
  if (!opaque(session.refresh, 16384) || !opaque(session.extra?.device, 256)) reject(401)
  const updated = await grant({ grant_type: 'refresh_token', refresh_token: session.refresh }, randomState(),
    redirectUri(session.extra.callback).href, session.extra.device, env, upstream)
  if (updated.account !== session.account) reject(403)
  return { ...session, ...updated }
}

/** Invalidate the current VK ID authorization when disconnecting.
 * @param {object} session - Existing private VK grant.
 * @param {object} env - Publisher application configuration.
 * @param {typeof fetch} upstream - Redirect-blocking broker transport.
 * @returns {Promise<void>} Resolves after VK acknowledges logout.
 */
export async function revokeVkGrant(session, env, upstream) {
  const url = new URL('/oauth2/logout', ID)
  url.searchParams.set('client_id', clientId(env, false))
  const data = await json(await upstream(url, {
    method: 'POST', headers: { accept: 'application/json' }, body: new URLSearchParams({ access_token: session.token }),
  }))
  if (data?.response !== 1 && data?.error !== 'invalid_token') throw invalidWorkspaceResponse()
}

/** Resolve a VK collection request without permitting a caller-chosen host.
 * @param {string} flow - Requested feed flow.
 * @param {string | undefined} resource - Optional screen name or exact VK profile URL.
 * @returns {{screenName?: string} | undefined} Validated selection.
 */
export function vkSelector(flow, resource) {
  if (flow === 'F1' || flow === 'F2' || flow === 'F6') return resource === undefined ? {} : undefined
  if ((flow !== 'F3' && flow !== 'F5') || typeof resource !== 'string' || resource.length > 128) return undefined
  if (PROFILE.test(resource)) return { screenName: resource }
  const url = URL.parse(resource)
  if (!url || (url.origin !== 'https://vk.ru' && url.origin !== 'https://vk.com')
    || url.username || url.password || url.search || url.hash) return undefined
  const name = /^\/([^/]+)\/?$/.exec(url.pathname)?.[1]
  return name && PROFILE.test(name) ? { screenName: name } : undefined
}

function pageItems(page, limit) {
  if (!Array.isArray(page?.items) || page.items.length > limit) throw invalidWorkspaceResponse()
  return page.items
}

function timestamp(seconds) {
  if (!Number.isSafeInteger(seconds) || seconds < 1 || seconds > 8.64e12) throw invalidWorkspaceResponse()
  return new Date(seconds * 1000).toISOString()
}

function postItem(row, owner, addedAt = row?.date) {
  const postId = row?.id ?? row?.post_id
  if (!positiveId(postId) || !ownerId(owner) || typeof row.text !== 'string') throw invalidWorkspaceResponse()
  const id = `wall${owner}_${postId}`
  const content = row.text.trim()
  const title = content.split(/\r?\n/, 1)[0] || `VK post ${id}`
  return workspaceItem(id, title, `https://vk.ru/${id}`, timestamp(addedAt), content)
}

function visiblePost(row) {
  return !row?.is_deleted && !row?.is_archived && (row?.post_type === undefined || ['post', 'copy'].includes(row.post_type))
}

async function subscriptions(token, account, upstream) {
  const sources = new Set()
  for (let page = 0; page < MAX_PAGES; page++) {
    const offset = page * SUBSCRIPTION_PAGE_SIZE
    const data = await call('users.getSubscriptions', token, {
      user_id: account, extended: '1', count: SUBSCRIPTION_PAGE_SIZE, offset,
    }, upstream)
    const items = pageItems(data, SUBSCRIPTION_PAGE_SIZE)
    if (!Number.isSafeInteger(data.count) || data.count < offset + items.length
      || data.count > MAX_PAGES * SUBSCRIPTION_PAGE_SIZE) throw invalidWorkspaceResponse()
    for (const row of items) {
      if (!positiveId(row?.id)) throw invalidWorkspaceResponse()
      const source = COMMUNITY_TYPES.has(row.type) ? -row.id : row.type === 'profile' ? row.id : undefined
      if (source === undefined || sources.has(source)) throw invalidWorkspaceResponse()
      sources.add(source)
    }
    if (sources.size === data.count) return sources
    if (items.length !== SUBSCRIPTION_PAGE_SIZE) throw invalidWorkspaceResponse()
  }
  throw invalidWorkspaceResponse()
}

async function newsfeed(flow, token, account, upstream) {
  const sources = flow === 'F2' ? await subscriptions(token, account, upstream) : undefined
  if (sources?.size === 0) return []
  const method = sources ? 'newsfeed.get' : 'newsfeed.getRecommended'
  const params = { count: PAGE_SIZE, ...(sources && { filters: 'post', source_ids: [...sources].join(',') }) }
  const items = new Map()
  let cursor
  for (let page = 0; page < MAX_PAGES; page++) {
    const data = await call(method, token, { ...params, ...(cursor && { start_from: cursor }) }, upstream)
    const rows = pageItems(data, PAGE_SIZE)
    for (const row of rows) {
      if (typeof row?.type !== 'string') throw invalidWorkspaceResponse()
      if (row.type !== 'post' || !visiblePost(row)) continue
      if (!ownerId(row.source_id) || (row.owner_id !== undefined && !ownerId(row.owner_id))) throw invalidWorkspaceResponse()
      const owner = row.owner_id ?? row.source_id
      if (sources && (!sources.has(row.source_id) || !sources.has(owner))) continue
      const item = postItem(row, owner)
      if (!items.has(item.id)) items.set(item.id, item)
    }
    const next = data.next_from
    if (next === undefined || next === null || next === '') break
    if (!opaque(next, 2048) || next === cursor || !rows.length) throw invalidWorkspaceResponse()
    cursor = next
  }
  return [...items.values()]
}

async function wallOwner(flow, screenName, token, upstream) {
  const result = await call('utils.resolveScreenName', token, { screen_name: screenName }, upstream)
  if (flow === 'F3' ? !COMMUNITY_TYPES.has(result?.type) : result?.type !== 'user') reject(404)
  const id = result.object_id ?? result.group_id
  if (!positiveId(id) || (result.group_id !== undefined && result.group_id !== id)) throw invalidWorkspaceResponse()
  return flow === 'F3' ? -id : id
}

async function offsetPosts(flow, screenName, token, upstream) {
  const owner = screenName ? await wallOwner(flow, screenName, token, upstream) : undefined
  const method = owner ? 'wall.get' : 'fave.get'
  const params = owner ? { domain: screenName, filter: 'owner' } : { item_type: 'post' }
  const items = new Map()
  for (let page = 0; page < MAX_PAGES; page++) {
    const offset = page * PAGE_SIZE
    const data = await call(method, token, { ...params, count: PAGE_SIZE, offset }, upstream)
    const rows = pageItems(data, PAGE_SIZE)
    if (!Number.isSafeInteger(data.count) || data.count < 0) throw invalidWorkspaceResponse()
    for (const row of rows) {
      if (owner) {
        if (row?.owner_id !== owner || !ownerId(row.from_id)) throw invalidWorkspaceResponse()
        if (row.from_id !== owner || !visiblePost(row)) continue
      } else {
        if (typeof row?.type !== 'string') throw invalidWorkspaceResponse()
        if (row.type !== 'post' || !visiblePost(row.post)) continue
      }
      const item = owner ? postItem(row, owner) : postItem(row.post, row.post?.owner_id, row.added_date)
      if (!items.has(item.id)) items.set(item.id, item)
    }
    if (offset + rows.length >= data.count) break
    if (rows.length !== PAGE_SIZE) throw invalidWorkspaceResponse()
  }
  return [...items.values()]
}

/** Read the selected VK dataset under the existing user authorization.
 * @param {string} flow - Recommendations, follows, community, author, or bookmarked posts.
 * @param {string | undefined} resource - Screen name or URL for community and author flows.
 * @param {object} session - Verified user grant belonging to this broker session.
 * @param {object} env - Publisher application configuration.
 * @param {typeof fetch} upstream - Redirect-blocking broker transport.
 * @returns {Promise<object[]>} Deduplicated, bounded provider posts in provider order.
 */
export async function readVkFeed(flow, resource, session, env, upstream) {
  clientId(env)
  const selection = vkSelector(flow, resource)
  if (!selection) reject(400)
  requireSocialScope(session.extra?.scope)
  if (!positiveId(Number(session.account)) || String(Number(session.account)) !== session.account || !opaque(session.token, 16384)) reject(401)
  return flow === 'F1' || flow === 'F2'
    ? newsfeed(flow, session.token, session.account, upstream)
    : offsetPosts(flow, selection.screenName, session.token, upstream)
}
