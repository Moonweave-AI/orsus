/** Confidential OAuth and the connected user's home timeline on supported Pleroma and Akkoma instances. */
import { readWorkspaceJson, workspaceItem, workspaceRequest, workspaceRows } from './workspace-request.mjs'

const INSTANCES = new Map([
  ['https://pleroma.soykaf.com', '/oauth/feeds/pleroma/soykaf/callback'],
  ['https://akko.wtf', '/oauth/feeds/pleroma/akko/callback'],
])
const SCOPES = 'read:accounts read:statuses'
const TOKEN = /^[A-Za-z0-9._~+/=-]{1,2048}$/
const ACCOUNT_ID = /^[A-Za-z0-9]{1,64}$/

function callbackFor(origin, callbackOrigin) {
  const path = INSTANCES.get(origin)
  if (!path) throw new Response(null, { status: 400 })
  return new URL(path, callbackOrigin).href
}

/**
 * Recognize a broker callback path assigned to one supported issuer.
 * @param {string} path - Request pathname.
 * @returns {boolean} Whether this is a Pleroma/Akkoma callback.
 */
export function isPleromaCallback(path) {
  return [...INSTANCES.values()].includes(path)
}

/**
 * Check the returned redirect URI against the issuer selected before consent.
 * @param {URL} url - Browser callback URL.
 * @param {object} pending - Stored consent attempt.
 * @returns {boolean} Whether the callback belongs to this attempt's issuer.
 */
export function matchesPleromaCallback(url, pending) {
  const issuer = url.searchParams.get('iss')
  return url.origin + url.pathname === pending.callback && (issuer === null || issuer === pending.instance)
}

async function formRequest(url, form, upstream) {
  const response = await upstream(url, { method: 'POST', body: form, headers: { accept: 'application/json' } })
  if (!response.ok) {
    const status = [400, 401, 403, 429].includes(response.status) ? response.status : 502
    const retry = response.headers.get('retry-after')
    await response.body?.cancel()
    throw new Response(null, { status, ...(retry && { headers: { 'retry-after': retry } }) })
  }
  return response
}

/**
 * Register a fresh confidential client and request read-only consent on the selected server.
 * @param {string} origin - Exact supported HTTPS instance origin.
 * @param {string} state - Broker attempt identifier.
 * @param {string} callbackOrigin - Broker origin.
 * @param {typeof fetch} upstream - Redirect-blocking broker transport.
 * @returns {Promise<object>} Browser URL and broker-only pending state.
 */
export async function startPleromaConsent(origin, state, callbackOrigin, upstream) {
  const callback = callbackFor(origin, callbackOrigin)
  const data = await readWorkspaceJson(await formRequest(new URL('/api/v1/apps', origin), new URLSearchParams({
    client_name: 'Cantilune Feeds', redirect_uris: callback, scopes: SCOPES,
  }), upstream))
  if (typeof data?.client_id !== 'string' || !TOKEN.test(data.client_id)
    || typeof data.client_secret !== 'string' || !TOKEN.test(data.client_secret)) throw new Response(null, { status: 502 })
  const url = new URL('/oauth/authorize', origin)
  url.search = new URLSearchParams({ client_id: data.client_id, redirect_uri: callback, response_type: 'code', scope: SCOPES, state })
  return { url: url.href, record: { kind: 'pending', instance: origin, callback, clientId: data.client_id, clientSecret: data.client_secret } }
}

function validateClient(client) {
  if (!INSTANCES.has(client?.instance) || typeof client.clientId !== 'string' || !TOKEN.test(client.clientId)
    || typeof client.clientSecret !== 'string' || !TOKEN.test(client.clientSecret)) {
    throw new Response(null, { status: 401 })
  }
}

async function tokenRequest(client, fields, upstream) {
  validateClient(client)
  const token = await readWorkspaceJson(await formRequest(new URL('/oauth/token', client.instance), new URLSearchParams({
    client_id: client.clientId, client_secret: client.clientSecret, ...fields,
  }), upstream))
  const scopes = typeof token?.scope === 'string' ? new Set(token.scope.trim().split(/\s+/)) : new Set()
  if (!token || typeof token.access_token !== 'string' || !TOKEN.test(token.access_token)
    || typeof token.token_type !== 'string' || token.token_type.toLowerCase() !== 'bearer'
    || typeof token.refresh_token !== 'string' || !TOKEN.test(token.refresh_token)
    || !Number.isSafeInteger(token.expires_in) || token.expires_in <= 0 || token.expires_in > 31_536_000) {
    throw new Response(null, { status: 502 })
  }
  if (scopes.size !== 2 || SCOPES.split(' ').some(scope => !scopes.has(scope))) {
    await revokePleromaGrant({ token: token.access_token, extra: client }, upstream).catch(revokeError => {
      void revokeError // A rejected scope cannot install a grant.
    })
    throw new Response(null, { status: 403 })
  }
  return { token: token.access_token, refresh: token.refresh_token, expiresAt: Date.now() + token.expires_in * 1000 }
}

async function accountFor(client, token, upstream) {
  const user = await workspaceRequest(token, upstream)(new URL('/api/v1/accounts/verify_credentials', client.instance))
  if (typeof user?.id !== 'string' || !ACCOUNT_ID.test(user.id)
    || typeof user.acct !== 'string' || !/^[a-z0-9_.-]{1,128}$/i.test(user.acct)) throw new Response(null, { status: 502 })
  return { id: user.id, name: `${user.acct}@${new URL(client.instance).hostname}` }
}

async function verifiedSession(client, tokens, upstream, expectedId) {
  try {
    const account = await accountFor(client, tokens.token, upstream)
    if (expectedId !== undefined && account.id !== expectedId) throw new Response(null, { status: 403 })
    return { kind: 'session', ...tokens, account: account.name, extra: { ...client, accountId: account.id } }
  } catch (error) {
    await revokePleromaGrant({ ...tokens, extra: client }, upstream).catch(revokeError => {
      void revokeError // The rejected credential is never installed as the current grant.
    })
    throw error
  }
}

/**
 * Exchange the code on the selected instance and verify the owner before committing a grant.
 * @param {string} code - Single-use OAuth code.
 * @param {object} pending - Broker-held registration for the attempt.
 * @param {typeof fetch} upstream - Redirect-blocking broker transport.
 * @returns {Promise<object>} Verified broker-only grant.
 */
export async function exchangePleromaConsent(code, pending, upstream) {
  const { instance, clientId, clientSecret } = pending
  const client = { instance, clientId, clientSecret }
  const tokens = await tokenRequest(client, { grant_type: 'authorization_code', code, redirect_uri: pending.callback }, upstream)
  return verifiedSession(client, tokens, upstream)
}

/**
 * Refresh a grant through its original client and verify the original account.
 * @param {object} session - Verified broker grant.
 * @param {typeof fetch} upstream - Redirect-blocking broker transport.
 * @returns {Promise<object>} Refreshed grant for the same account.
 */
export async function refreshPleromaGrant(session, upstream) {
  try {
    const tokens = await tokenRequest(session.extra, { grant_type: 'refresh_token', refresh_token: session.refresh }, upstream)
    return await verifiedSession(session.extra, tokens, upstream, session.extra.accountId)
  } catch (error) {
    if (error instanceof Response && error.status === 400) throw new Response(null, { status: 401 })
    throw error
  }
}

/**
 * Revoke the token using the confidential client that obtained it.
 * @param {object} session - Broker grant to revoke.
 * @param {typeof fetch} upstream - Redirect-blocking broker transport.
 */
export async function revokePleromaGrant(session, upstream) {
  const client = session.extra
  validateClient(client)
  const response = await formRequest(new URL('/oauth/revoke', client.instance), new URLSearchParams({
    client_id: client.clientId, client_secret: client.clientSecret, token: session.token,
  }), upstream)
  await response.body?.cancel()
}

/**
 * Read a bounded home timeline with the connected owner's visibility.
 * @param {object} session - Verified broker grant.
 * @param {typeof fetch} upstream - Redirect-blocking broker transport.
 * @returns {Promise<object[]>} Provider-ordered posts and supplied HTML.
 */
export async function readPleromaHome(session, upstream) {
  validateClient(session.extra)
  const url = new URL('/api/v1/timelines/home?limit=30', session.extra.instance)
  const rows = workspaceRows(await workspaceRequest(session.token, upstream)(url))
  const seen = new Set()
  return rows.flatMap(row => {
    const post = row?.reblog ?? row
    if (!['public', 'unlisted', 'private'].includes(post?.visibility) || post.sensitive === true
      || (typeof post.spoiler_text === 'string' && post.spoiler_text.trim())) return []
    const link = typeof post.url === 'string' && URL.parse(post.url)
    if (!link || link.protocol !== 'https:' || link.port || link.username || link.password || seen.has(link.href)) return []
    const html = typeof post.content === 'string' ? post.content : undefined
    const title = html?.slice(0, 4096).replace(/<[^<>]*>/g, ' ').replace(/\s+/g, ' ').trim() || link.href
    seen.add(link.href)
    return [workspaceItem(link.href, title, link.href, post.created_at, html, 'html')]
  })
}
