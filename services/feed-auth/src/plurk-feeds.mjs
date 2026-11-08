/** Plurk's OAuth 1.0a followed-author timeline. */
import { invalidWorkspaceResponse, readWorkspaceJson, workspaceItem, workspaceRows } from './workspace-request.mjs'

const ORIGIN = 'https://www.plurk.com'
const TOKEN = /^[!-~]{1,512}$/
const encoder = new TextEncoder()

function app(env) {
  const key = env.FEED_PLURK_CONSUMER_KEY
  const secret = env.FEED_PLURK_CONSUMER_SECRET
  if (typeof key !== 'string' || !TOKEN.test(key) || typeof secret !== 'string' || !TOKEN.test(secret)) {
    throw new Response(null, { status: 503 })
  }
  return { key, secret }
}

function encode(value) {
  return encodeURIComponent(value).replace(/[!'()*]/g, character => '%' + character.charCodeAt(0).toString(16).toUpperCase())
}

/** Sign a fixed-origin GET using RFC 5849 parameter normalization.
 * @param {URL} url - Exact Plurk GET URL.
 * @param {{key: string, secret: string}} client - Broker publisher key and secret.
 * @param {{key: string, secret: string} | undefined} token - OAuth credential for this request.
 * @param {Record<string, string>} oauth - Additional OAuth parameters for this step.
 * @returns {Promise<string>} Authorization header.
 */
export async function signPlurkRequest(url, client, token, oauth) {
  const parameters = {
    oauth_consumer_key: client.key,
    oauth_signature_method: 'HMAC-SHA1',
    ...oauth,
    ...(token && { oauth_token: token.key }),
  }
  const normalized = [...url.searchParams, ...Object.entries(parameters)]
    .map(([key, value]) => [encode(key), encode(value)])
    .sort(([aKey, aValue], [bKey, bValue]) => aKey === bKey ? (aValue < bValue ? -1 : Number(aValue > bValue)) : (aKey < bKey ? -1 : 1))
    .map(([key, value]) => key + '=' + value).join('&')
  const base = 'GET&' + encode(url.origin + url.pathname) + '&' + encode(normalized)
  const signingKey = encoder.encode(encode(client.secret) + '&' + encode(token?.secret ?? ''))
  const key = await crypto.subtle.importKey('raw', signingKey, { name: 'HMAC', hash: 'SHA-1' }, false, ['sign'])
  const digest = await crypto.subtle.sign('HMAC', key, encoder.encode(base))
  const header = { ...parameters, oauth_signature: btoa(String.fromCharCode(...new Uint8Array(digest))) }
  return 'OAuth ' + Object.entries(header).map(([name, value]) => `${name}="${encode(value)}"`).join(', ')
}

function requester(client, upstream) {
  const signal = AbortSignal.timeout(10_000)
  return async (path, { query = {}, token, oauth } = {}) => {
    const url = new URL(ORIGIN + path)
    for (const [name, value] of Object.entries(query)) url.searchParams.set(name, String(value))
    const authorization = await signPlurkRequest(url, client, token, {
      oauth_nonce: crypto.randomUUID(),
      oauth_timestamp: String(Math.floor(Date.now() / 1000)),
      oauth_version: '1.0',
      ...oauth,
    })
    const response = await upstream(url, { signal, headers: { authorization, accept: path.startsWith('/APP/') ? 'application/json' : 'application/x-www-form-urlencoded' } })
    if (!response.ok) {
      const status = [401, 403, 429].includes(response.status) ? response.status : 502
      const retry = status === 429 ? response.headers.get('retry-after') : undefined
      try { await response.body?.cancel() } catch (error) { void error }
      throw new Response(null, { status, ...(retry && { headers: { 'retry-after': retry } }) })
    }
    return response
  }
}

async function readCredential(response, callbackRequired = false) {
  const reader = response.body?.getReader()
  if (!reader) throw invalidWorkspaceResponse()
  const decoder = new TextDecoder()
  let body = ''
  let size = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > 4096) throw invalidWorkspaceResponse()
      body += decoder.decode(value, { stream: true })
    }
    const fields = new URLSearchParams(body + decoder.decode())
    const [key] = fields.getAll('oauth_token')
    const [secret] = fields.getAll('oauth_token_secret')
    if (!TOKEN.test(key ?? '') || !TOKEN.test(secret ?? '') || fields.getAll('oauth_token').length !== 1
      || fields.getAll('oauth_token_secret').length !== 1
      || (callbackRequired && (fields.getAll('oauth_callback_confirmed').length !== 1 || fields.get('oauth_callback_confirmed') !== 'true'))) {
      throw invalidWorkspaceResponse()
    }
    return { key, secret }
  } finally {
    await reader.cancel().catch(error => { void error })
    reader.releaseLock()
  }
}

/** Bind Plurk temporary credentials to the broker callback state.
 * @param {string} state - Existing broker state.
 * @param {string} callback - Exact broker callback URL.
 * @param {object} env - Publisher app credentials.
 * @param {typeof fetch} upstream - Redirect-blocking broker fetch.
 * @returns {Promise<{url: string, record: object}>} Consent URL and pending state.
 */
export async function startPlurkConsent(state, callback, env, upstream) {
  const request = requester(app(env), upstream)
  const destination = new URL(callback)
  destination.searchParams.set('state', state)
  const temporary = await readCredential(await request('/OAuth/request_token', { oauth: { oauth_callback: destination.href } }), true)
  const authorize = new URL(ORIGIN + '/OAuth/authorize')
  authorize.searchParams.set('oauth_token', temporary.key)
  authorize.searchParams.set('deviceid', crypto.randomUUID().replaceAll('-', ''))
  authorize.searchParams.set('model', 'Cantilune Feeds')
  return { url: authorize.href, record: { kind: 'pending', temporary } }
}

function positiveId(value) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

/** Verify the OAuth callback and exchange its original temporary credentials.
 * @param {URL} callback - Broker callback with state, temporary token and verifier.
 * @param {object} pending - Matching stored temporary credentials.
 * @param {object} env - Publisher app credentials.
 * @param {typeof fetch} upstream - Redirect-blocking broker fetch.
 * @returns {Promise<object>} Verified connected grant.
 */
export async function exchangePlurkConsent(callback, pending, env, upstream) {
  const token = callback.searchParams.getAll('oauth_token')
  const verifier = callback.searchParams.getAll('oauth_verifier')
  if (callback.searchParams.getAll('state').length !== 1 || token.length !== 1 || !pending.temporary || token[0] !== pending.temporary.key
    || verifier.length !== 1 || !TOKEN.test(verifier[0])) throw new Response(null, { status: 403 })
  const request = requester(app(env), upstream)
  const grant = await readCredential(await request('/OAuth/access_token', {
    token: pending.temporary, oauth: { oauth_verifier: verifier[0] },
  }))
  const actor = await readWorkspaceJson(await request('/APP/Users/me', { token: grant }))
  if (!positiveId(actor?.id) || typeof actor.nick_name !== 'string' || !actor.nick_name.trim()) throw invalidWorkspaceResponse()
  return { kind: 'session', account: actor.nick_name.trim().slice(0, 128), token: grant.key, extra: { tokenSecret: grant.secret, actorId: actor.id } }
}

/** Filter the bounded home timeline to original posts by the verified following roster.
 * @param {object} session - Active account's broker OAuth credentials.
 * @param {object} env - Publisher app credentials.
 * @param {typeof fetch} upstream - Redirect-blocking broker fetch.
 * @returns {Promise<object[]>} Followed author posts in native order.
 */
export async function readPlurkFollowing(session, env, upstream) {
  if (!TOKEN.test(session.token ?? '') || !TOKEN.test(session.extra?.tokenSecret ?? '') || !positiveId(session.extra?.actorId)) {
    throw new Response(null, { status: 401 })
  }
  const request = requester(app(env), upstream)
  const token = { key: session.token, secret: session.extra.tokenSecret }
  const followed = new Set()
  for (let offset = 0; offset < 30; offset += 10) {
    const roster = await readWorkspaceJson(await request('/APP/FriendsFans/getFollowingByOffset', { token, query: { offset, limit: 10 } }))
    for (const user of workspaceRows(roster, 10)) {
      if (!positiveId(user?.id)) throw invalidWorkspaceResponse()
      if (user.id !== session.extra.actorId) followed.add(user.id)
    }
    if (roster.length < 10) break
  }
  if (followed.size === 0) return []
  const data = await readWorkspaceJson(await request('/APP/Timeline/getPlurks', { token, query: { limit: 20 } }))
  const items = new Map()
  for (const row of workspaceRows(data?.plurks, 20)) {
    if (!followed.has(row?.owner_id) || row.owner_id !== row.user_id || row.replurker_id != null) continue
    if (!positiveId(row.plurk_id) || typeof row.content_raw !== 'string' || !row.content_raw.trim()) continue
    const id = String(row.plurk_id)
    if (items.has(id)) continue
    const date = typeof row.posted === 'string' ? Date.parse(row.posted) : NaN
    const body = row.content_raw.trim()
    items.set(id, workspaceItem(id, body.split(/\r?\n/, 1)[0], ORIGIN + '/p/' + row.plurk_id.toString(36),
      Number.isFinite(date) ? new Date(date).toISOString() : undefined, body))
  }
  return [...items.values()]
}
