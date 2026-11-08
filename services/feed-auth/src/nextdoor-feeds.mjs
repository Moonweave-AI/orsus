/** Official Nextdoor Displaying Content and read-only Publish API operations. */
import { invalidWorkspaceResponse, readWorkspaceJson, workspaceItem, workspaceRequest, workspaceRows, workspaceUrl } from './workspace-request.mjs'

const TOKEN_URL = 'https://auth.nextdoor.com/v2/token'
const AUTHORIZE_URL = 'https://www.nextdoor.com/v3/authorize/'
const API = 'https://nextdoor.com'
const SEARCH_SCOPE = 'openid content_api.search_post'
const DIGEST_SCOPE = 'openid partner_api'
const NEIGHBOR_SCOPE = 'openid post:read profile:read'
const CITY_ID = /^popular_city_post_v1__[\p{L}\p{M}0-9_-]{1,140}$/u
const CITY_LABEL = /^([\p{L}\p{M}\p{N} .’'-]{1,100}),\s*([A-Za-z0-9-]{1,12}),\s*([A-Za-z]{2})$/u
const AGENCY_ID = /^[1-9][0-9]{0,15}$/
const OPAQUE_ID = /^[A-Za-z0-9_-]{1,128}$/
const COORDINATE = /^-?[0-9]{1,3}(?:\.[0-9]{1,8})?$/
const CONTROL = /[\u0000-\u001f\u007f]/
const POST_LIMIT = 20
const CITY_LIMIT = 100
const DAY = 86_400_000

function deny(status) {
  throw new Response(null, { status })
}

function visibleAscii(value, limit) {
  return typeof value === 'string' && value.length <= limit && /^[\x21-\x7e]+$/.test(value)
}

function configuration(env, kind) {
  const display = kind === 'display'
  const approved = display ? env.FEED_NEXTDOOR_DISPLAY_APPROVED : env.FEED_NEXTDOOR_PUBLISH_APPROVED
  const clientId = display ? env.FEED_NEXTDOOR_DISPLAY_CLIENT_ID : env.FEED_NEXTDOOR_PUBLISH_CLIENT_ID
  const secret = display ? env.FEED_NEXTDOOR_DISPLAY_CLIENT_SECRET : env.FEED_NEXTDOOR_PUBLISH_CLIENT_SECRET
  if (approved !== 'true' || !visibleAscii(clientId, 512) || clientId.includes(':') || !visibleAscii(secret, 4096)) deny(503)
  return { clientId, secret }
}

async function tokenGrant({ clientId, secret }, fields, scope, upstream) {
  const response = await upstream(TOKEN_URL, {
    method: 'POST',
    headers: { accept: 'application/json', authorization: `Basic ${btoa(`${clientId}:${secret}`)}` },
    body: new URLSearchParams(fields),
  })
  if (!response.ok) {
    const status = [400, 401, 403, 429].includes(response.status) ? response.status : 502
    const retry = status === 429 && response.headers.get('retry-after')
    await response.body?.cancel()
    throw new Response(null, { status, ...(retry && { headers: { 'retry-after': retry } }) })
  }
  const data = await readWorkspaceJson(response)
  if (!visibleAscii(data?.access_token, 16384) || typeof data.token_type !== 'string' || data.token_type.toLowerCase() !== 'bearer'
    || !Number.isSafeInteger(data.expires_in) || data.expires_in < 1 || data.expires_in > 365 * 24 * 60 * 60) {
    throw invalidWorkspaceResponse()
  }
  if (data.scope !== undefined) {
    const expected = scope.split(' ').sort().join(' ')
    if (typeof data.scope !== 'string' || data.scope.trim().split(/\s+/).sort().join(' ') !== expected) deny(403)
  }
  return { token: data.access_token, expiresAt: Date.now() + data.expires_in * 1000 }
}

function callbackUrl(value) {
  const url = typeof value === 'string' && URL.parse(value)
  if (!url || url.protocol !== 'https:' || url.port || url.username || url.password || url.search || url.hash) deny(400)
  return url
}

function nextdoorPostUrl(row) {
  for (const value of [row.public_post_url, row.url]) {
    const url = typeof value === 'string' && value.length <= 2048 && URL.parse(value)
    if (!url || (url.origin !== API && url.origin !== 'https://www.nextdoor.com') || url.username || url.password || url.hash) continue
    if (url.pathname === `/p/${row.id}` || url.pathname === `/p/${row.id}/`) return url.href
  }
  throw invalidWorkspaceResponse()
}

function postItem(row, display) {
  if (!row || typeof row.id !== 'string' || !OPAQUE_ID.test(row.id) || typeof row.body !== 'string'
    || typeof row.title !== 'string') throw invalidWorkspaceResponse()
  const seconds = row.creation_date_epoch_seconds
  if (!Number.isFinite(seconds) || seconds <= 0 || seconds > 8.64e12) throw invalidWorkspaceResponse()
  const title = row.title.trim() || row.body.trim().split(/\r?\n/, 1)[0] || 'Nextdoor post'
  const item = workspaceItem(row.id, title, nextdoorPostUrl(row), new Date(seconds * 1000).toISOString(), display ? undefined : row.body)
  return display && row.body.trim() ? { ...item, summary: row.body.slice(0, 1024) } : item
}

function uniquePosts(rows, display) {
  const seen = new Set()
  return rows.map(row => {
    const item = postItem(row, display)
    if (seen.has(item.id)) throw invalidWorkspaceResponse()
    seen.add(item.id)
    return item
  })
}

/**
 * Resolve the exact licensed Displaying Content operation from a user selection.
 * @param {unknown} resource - City label or ID, public agency ID, or geographic topic.
 * @param {object} env - Publisher approval and application bindings.
 * @returns {object | undefined} A validated provider selection, or undefined for malformed input.
 */
export function nextdoorDisplaySelection(resource, env) {
  if (typeof resource !== 'string' || resource.length > 340 || CONTROL.test(resource)) return undefined
  const city = resource.startsWith('city:') ? resource.slice(5) : resource
  const label = resource.startsWith('city:') && CITY_LABEL.exec(city)
  const agency = resource.startsWith('agency:') ? resource.slice(7) : undefined
  const topic = /^topic:([^,]+),([^,]+),([^|]+)\|(.+)$/.exec(resource)
  let selection
  if (CITY_ID.test(city)) selection = { kind: 'city', id: city }
  if (label) {
    const [, name, state, country] = label
    selection = { kind: 'city', city: name.trim(), state: state.toUpperCase(), country: country.toUpperCase() }
  }
  if (agency && AGENCY_ID.test(agency) && Number.isSafeInteger(Number(agency))) selection = { kind: 'agency', agency }
  if (topic) {
    const [, lat, lon, radius, term] = topic
    const query = term.trim()
    if (![lat, lon, radius].every(value => COORDINATE.test(value)) || Math.abs(Number(lat)) > 90
      || Math.abs(Number(lon)) > 180 || Number(radius) <= 0 || Number(radius) > 100
      || !query || query.length > 160 || query.includes('|')) return undefined
    selection = { kind: 'topic', lat, lon, radius, query }
  }
  if (selection) configuration(env, 'display')
  return selection
}

/**
 * Read one authorized Displaying Content selection as a bounded, ordered display result.
 * @param {object} selection - Validated topic, city, or public agency selection.
 * @param {object} env - Publisher approval and application bindings.
 * @param {typeof fetch} upstream - Redirect-blocking broker transport.
 * @returns {Promise<object[]>} Provider post rows in provider order.
 */
export async function readNextdoorDisplay(selection, env, upstream) {
  const scope = selection.kind === 'topic' ? SEARCH_SCOPE : DIGEST_SCOPE
  const { token } = await tokenGrant(configuration(env, 'display'), { grant_type: 'client_credentials', scope }, scope, upstream)
  const get = workspaceRequest(token, upstream)
  if (selection.kind === 'topic') {
    const { lat, lon, radius, query } = selection
    const requestStarted = Date.now()
    const payload = await get(workspaceUrl(`${API}/content_api/v2/search_post`, { lat, lon, radius, query, include_comments: 'false' }))
    const posts = workspaceRows(payload?.posts, POST_LIMIT)
    if (posts.some(row => row?.creation_date_epoch_seconds * 1000 < requestStarted - 7 * DAY)) throw invalidWorkspaceResponse()
    return uniquePosts(posts, true)
  }
  if (selection.kind === 'city') {
    const cities = await get(new URL('/partner_api/v1/city_list', API))
    if (!Array.isArray(cities)) throw invalidWorkspaceResponse()
    const matches = cities.filter(row => selection.id !== undefined ? row?.id === selection.id
      : typeof row?.city === 'string' && row.city.toLowerCase() === selection.city.toLowerCase()
        && row.state === selection.state && row.country === selection.country)
    if (matches.length === 0) deny(404)
    const [city] = matches
    if (matches.length !== 1 || typeof city.id !== 'string' || !CITY_ID.test(city.id)
      || ![city.city, city.state, city.country].every(value => typeof value === 'string' && value.length > 0)) {
      throw invalidWorkspaceResponse()
    }
    const payload = await get(new URL(`/partner_api/v1/city_digest/${encodeURIComponent(city.id)}`, API))
    if (payload?.city !== city.city || payload.state !== city.state || payload.country !== city.country) throw invalidWorkspaceResponse()
    return uniquePosts(workspaceRows(payload.posts, CITY_LIMIT), true)
  }
  if (selection.kind === 'agency') {
    const payload = await get(new URL(`/partner_api/v1/agency_digest/${selection.agency}`, API))
    const posts = workspaceRows(payload?.posts, POST_LIMIT)
    if (posts.some(row => {
      const id = row?.author?.agency_info?.id
      return id !== selection.agency && id !== Number(selection.agency)
    })) deny(403)
    return uniquePosts(posts, true)
  }
  throw invalidWorkspaceResponse()
}

function isTrue(value) {
  return value === true || (typeof value === 'string' && value.toLowerCase() === 'true')
}

async function neighborAccount(token, upstream) {
  const get = workspaceRequest(token, upstream)
  const me = await get(new URL('/external/api/partner/v1/me/', API))
  if (typeof me?.id !== 'string' || !OPAQUE_ID.test(me.id) || typeof me.status !== 'string') throw invalidWorkspaceResponse()
  if (me.status.toLowerCase() !== 'activated' || !isTrue(me.verified) || !isTrue(me.is_neighbor_profile)
    || isTrue(me.is_business_profile) || isTrue(me.is_agency_profile)) deny(403)
  return me.id
}

async function ownPosts(token, account, upstream) {
  const get = workspaceRequest(token, upstream)
  const payload = await get(new URL('/external/api/partner/v1/post/', API))
  const posts = workspaceRows(payload?.posts, POST_LIMIT)
  if (posts.some(row => row?.author_id !== account)) deny(403)
  return uniquePosts(posts, false)
}

/**
 * Start read-only consent for the approved Nextdoor Publish API app.
 * @param {string} state - Single-use broker OAuth state.
 * @param {string} callback - Registered HTTPS callback.
 * @param {object} env - Publisher approval and application bindings.
 * @returns {{url: string, record: object}} Authorization URL and private pending record.
 */
export function startNextdoorConsent(state, callback, env) {
  const { clientId } = configuration(env, 'publish')
  const redirect = callbackUrl(callback)
  if (!visibleAscii(state, 100)) deny(400)
  const url = new URL(AUTHORIZE_URL)
  url.search = new URLSearchParams({ client_id: clientId, redirect_uri: redirect.href, response_type: 'code', scope: NEIGHBOR_SCOPE, state }).toString()
  return { url: url.href, record: { kind: 'pending', state, callback: redirect.href } }
}

/**
 * Exchange the authorization code after exact callback state and origin validation.
 * @param {string} code - One-time Nextdoor authorization code.
 * @param {URL} callback - Received OAuth callback URL.
 * @param {object} pending - Initiating private OAuth record.
 * @param {object} env - Publisher approval and application bindings.
 * @param {typeof fetch} upstream - Redirect-blocking broker transport.
 * @returns {Promise<object>} Grant bound to the active verified neighbor.
 */
export async function exchangeNextdoorConsent(code, callback, pending, env, upstream) {
  const client = configuration(env, 'publish')
  const redirect = callbackUrl(pending.callback)
  if (!visibleAscii(code, 4096) || !visibleAscii(pending.state, 100) || callback.origin !== redirect.origin || callback.pathname !== redirect.pathname
    || callback.searchParams.getAll('state').length !== 1 || callback.searchParams.get('state') !== pending.state
    || callback.searchParams.getAll('code').length !== 1 || callback.searchParams.get('code') !== code) deny(400)
  const grant = await tokenGrant(client, { grant_type: 'authorization_code', code, client_id: client.clientId, redirect_uri: redirect.href },
    NEIGHBOR_SCOPE, upstream)
  const account = await neighborAccount(grant.token, upstream)
  await ownPosts(grant.token, account, upstream)
  return { kind: 'session', ...grant, account }
}

/**
 * Renew a Nextdoor Publish API grant using the current, still-valid access token.
 * @param {object} session - Existing private Nextdoor grant.
 * @param {object} env - Publisher approval and application bindings.
 * @param {typeof fetch} upstream - Redirect-blocking broker transport.
 * @returns {Promise<object>} Refreshed grant for the same neighbor.
 */
export async function refreshNextdoorGrant(session, env, upstream) {
  if (!visibleAscii(session.token, 16384) || !Number.isSafeInteger(session.expiresAt) || session.expiresAt <= Date.now()) deny(401)
  const grant = await tokenGrant(configuration(env, 'publish'), {
    grant_type: 'refresh_token', refresh_token: session.token, scope: NEIGHBOR_SCOPE,
  }, NEIGHBOR_SCOPE, upstream)
  if (await neighborAccount(grant.token, upstream) !== session.account) deny(403)
  return { ...session, ...grant }
}

/**
 * Match a Nextdoor author selection against the current grant's neighbor.
 * @param {unknown} resource - Explicit self selector or exact neighbor ID.
 * @param {string} account - Actor bound to the broker session.
 * @returns {boolean} Whether the grant covers the selection.
 */
export function nextdoorOwnSelection(resource, account) {
  return typeof account === 'string' && OPAQUE_ID.test(account) && (resource === 'self' || resource === `neighbor:${account}`)
}

/**
 * Read the verified neighbor's own recent posts and reject actor drift.
 * @param {object} session - Existing private Nextdoor grant.
 * @param {object} env - Publisher approval and application bindings.
 * @param {typeof fetch} upstream - Redirect-blocking broker transport.
 * @returns {Promise<object[]>} Normalized posts with the provider's text bodies.
 */
export async function readNextdoorOwnPosts(session, env, upstream) {
  configuration(env, 'publish')
  if (await neighborAccount(session.token, upstream) !== session.account) deny(403)
  const posts = await ownPosts(session.token, session.account, upstream)
  if (await neighborAccount(session.token, upstream) !== session.account) deny(403)
  return posts
}
