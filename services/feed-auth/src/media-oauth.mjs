/** Publisher-approved OAuth grants and native media feed reads. */
import { invalidWorkspaceResponse, readWorkspaceJson, workspaceItem, workspaceRequest, workspaceRows, workspaceUrl } from './workspace-request.mjs'

const LIMIT = 30
const SOUNDCLOUD = 'https://api.soundcloud.com'
const MYANIMELIST = 'https://api.myanimelist.net/v2'
const DEVIANTART = 'https://www.deviantart.com/api/v1/oauth2'
const NEXUS = 'https://api.nexusmods.com'
const NEXUS_ISSUER = 'https://users.nexusmods.com'
const DEVIANTART_SCOPE = 'basic browse user'
const NEXUS_SCOPE = 'openid profile'
const TRACK_URN = /^soundcloud:tracks:[1-9]\d{0,18}$/
const SOUNDCLOUD_USER = /^soundcloud:users:[1-9]\d{0,18}$/
const ANIME_ID = /^[1-9]\d{0,14}$/
const DEVIATION_ID = /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i
const MOD_DOMAIN = /^[a-z0-9]{1,80}$/
const VERIFIER = /^[A-Za-z0-9_-]{43}$/
const TAG = /^[\p{L}\p{N}][\p{L}\p{N}\p{M} _-]{0,79}$/u

const configs = {
  soundcloud: {
    authorize: 'https://secure.soundcloud.com/authorize',
    token: 'https://secure.soundcloud.com/oauth/token',
    identity: SOUNDCLOUD + '/me',
    accountField: 'username',
    scheme: 'OAuth',
  },
  myanimelist: {
    authorize: 'https://myanimelist.net/v1/oauth2/authorize',
    token: 'https://myanimelist.net/v1/oauth2/token',
    identity: MYANIMELIST + '/users/@me',
    accountField: 'name',
    challengeMethod: 'plain',
  },
  deviantart: {
    authorize: 'https://www.deviantart.com/oauth2/authorize',
    token: 'https://www.deviantart.com/oauth2/token',
    identity: DEVIANTART + '/user/whoami',
    accountField: 'username',
    scope: DEVIANTART_SCOPE,
  },
  nexusmods: {
    authorize: NEXUS_ISSUER + '/oauth/authorize',
    token: NEXUS_ISSUER + '/oauth/token',
    identity: NEXUS_ISSUER + '/oauth/userinfo',
    accountField: 'name',
    scope: NEXUS_SCOPE,
    issuer: NEXUS_ISSUER,
  },
}

/** Broker provider registrations for publisher-owned OAuth applications. */
export const mediaOAuthProviders = Object.fromEntries(Object.keys(configs).map(id => [id, { exchange: 'media' }]))

function reject(status) {
  throw new Response(null, { status })
}

function configFor(providerId) {
  if (!Object.hasOwn(configs, providerId)) reject(400)
  return configs[providerId]
}

function opaque(value, limit) {
  return typeof value === 'string' && value.length <= limit && /^[\x21-\x7e]+$/.test(value)
}

function matches(value, pattern) {
  return typeof value === 'string' && pattern.test(value)
}

function credentials(providerId, env) {
  const prefix = 'FEED_' + providerId.toUpperCase()
  const clientId = env[prefix + '_CLIENT_ID']
  const secret = env[prefix + '_CLIENT_SECRET']
  if (!opaque(clientId, 1024) || !opaque(secret, 2048)) reject(503)
  return { client_id: clientId, client_secret: secret }
}

/**
 * Require publisher approval for broker access, retention, and intended use before reading.
 * @param {string} providerId - Broker media provider.
 * @param {object} env - Publisher configuration.
 */
export function assertMediaEnabled(providerId, env) {
  configFor(providerId)
  if (env['FEED_' + providerId.toUpperCase() + '_APPROVED'] !== 'true') reject(503)
  credentials(providerId, env)
}

function base64url(bytes) {
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}

/**
 * Start authorization using the provider's documented PKCE mode.
 * @param {string} providerId - Broker media provider.
 * @param {string} state - Broker-generated single-use state.
 * @param {string} callback - Registered HTTPS callback.
 * @param {object} env - Publisher configuration.
 * @returns {Promise<{url: string, record: object}>} Authorization URL and private pending fields.
 */
export async function startMediaConsent(providerId, state, callback, env) {
  assertMediaEnabled(providerId, env)
  const config = configFor(providerId)
  const redirect = typeof callback === 'string' && URL.parse(callback)
  if (!opaque(state, 100) || !redirect || redirect.protocol !== 'https:' || redirect.port
    || redirect.username || redirect.password || redirect.search || redirect.hash) reject(400)
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)))
  const method = config.challengeMethod ?? 'S256'
  const challenge = method === 'plain' ? verifier
    : base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))))
  const { client_id } = credentials(providerId, env)
  const url = workspaceUrl(config.authorize, {
    client_id, response_type: 'code', redirect_uri: redirect.href, state,
    code_challenge: challenge, code_challenge_method: method, ...(config.scope && { scope: config.scope }),
  })
  return { url: url.href, record: { kind: 'pending', mediaProvider: providerId, verifier, callback: redirect.href } }
}

async function checked(response, tokenEndpoint = false) {
  if (response.ok) return response
  if (tokenEndpoint && response.status === 400) {
    const data = await readWorkspaceJson(response)
    if (['invalid_grant', 'invalid_token', 'expired_token'].includes(data?.error)) reject(401)
    if (['access_denied', 'invalid_scope', 'insufficient_scope', 'unauthorized_client'].includes(data?.error)) reject(403)
    throw invalidWorkspaceResponse()
  }
  const status = [401, 403, 404, 429].includes(response.status) ? response.status : 502
  const retry = status === 429 && response.headers.get('retry-after')
  await response.body?.cancel().catch(error => {
    void error // Keep the provider status when cleanup fails.
  })
  throw new Response(null, { status, ...(retry && { headers: { 'retry-after': retry } }) })
}

async function tokenGrant(providerId, fields, env, upstream) {
  assertMediaEnabled(providerId, env)
  const config = configFor(providerId)
  const response = await upstream(config.token, {
    method: 'POST', headers: { accept: 'application/json' },
    body: new URLSearchParams({ ...fields, ...credentials(providerId, env) }),
  })
  const data = await readWorkspaceJson(await checked(response, true))
  const scheme = typeof data?.token_type === 'string' && data.token_type.toLowerCase()
  const refresh = data?.refresh_token === undefined ? fields.refresh_token : data.refresh_token
  if (!scheme || (scheme !== 'bearer' && scheme !== config.scheme?.toLowerCase())
    || !opaque(data?.access_token, 16_384) || !opaque(refresh, 16_384)
    || !Number.isSafeInteger(data.expires_in) || data.expires_in < 1 || data.expires_in > 90 * 86_400) {
    throw invalidWorkspaceResponse()
  }
  if (providerId === 'deviantart' && (data.scope !== undefined || fields.grant_type === 'authorization_code')) {
    const scopes = new Set(typeof data.scope === 'string' ? data.scope.trim().split(/\s+/) : [])
    const expected = DEVIANTART_SCOPE.split(' ')
    if (scopes.size !== expected.length || !expected.every(scope => scopes.has(scope))) reject(403)
  }
  return { token: data.access_token, refresh, expiresAt: Date.now() + data.expires_in * 1000 }
}

function requestFor(providerId, token, upstream) {
  const scheme = configFor(providerId).scheme ?? 'Bearer'
  if (!opaque(token, 16_384)) reject(401)
  return workspaceRequest(token, upstream, { authorization: `${scheme} ${token}` })
}

async function mediaProfile(providerId, token, upstream) {
  const config = configFor(providerId)
  const profile = await requestFor(providerId, token, upstream)(new URL(config.identity))
  const numericId = Number.isSafeInteger(profile?.id) && profile.id > 0 ? String(profile.id) : undefined
  let actorId
  if (providerId === 'soundcloud') actorId = matches(profile?.urn, SOUNDCLOUD_USER) ? profile.urn : numericId && 'soundcloud:users:' + numericId
  else if (providerId === 'myanimelist') actorId = numericId
  else if (providerId === 'deviantart' && matches(profile?.userid, DEVIATION_ID)) actorId = profile.userid.toLowerCase()
  else if (providerId === 'nexusmods' && opaque(profile?.sub, 256)) actorId = profile.sub
  const name = profile?.[config.accountField] ?? (providerId === 'nexusmods' ? profile?.preferred_username ?? actorId : undefined)
  if (!actorId || typeof name !== 'string' || !name.trim()) throw invalidWorkspaceResponse()
  return { actorId, account: name.trim().slice(0, 128) }
}

/**
 * Exchange the broker-validated callback code for a user grant.
 * @param {string} providerId - Broker media provider.
 * @param {string} code - Authorization code for this pending state.
 * @param {object} pending - Private pending fields from consent.
 * @param {object} env - Publisher configuration.
 * @param {typeof fetch} upstream - Redirect-blocking broker transport.
 * @param {string | null} [issuer] - Issuer parameter, when present on the OAuth callback.
 * @returns {Promise<object>} Private grant and verified account display name.
 */
export async function exchangeMediaConsent(providerId, code, pending, env, upstream, issuer) {
  const config = configFor(providerId)
  if (pending?.mediaProvider !== providerId || !matches(pending.verifier, VERIFIER) || !opaque(code, 4096)) reject(400)
  if (issuer != null && config.issuer !== issuer) reject(400)
  const grant = await tokenGrant(providerId, {
    grant_type: 'authorization_code', code, code_verifier: pending.verifier, redirect_uri: pending.callback,
  }, env, upstream)
  const { actorId, account } = await mediaProfile(providerId, grant.token, upstream)
  return { kind: 'session', ...grant, account, extra: { actorId } }
}

/**
 * Rotate an expiring user grant before returning it to the broker transaction.
 * @param {string} providerId - Broker media provider.
 * @param {object} session - Previously verified account grant.
 * @param {object} env - Publisher configuration.
 * @param {typeof fetch} upstream - Redirect-blocking broker transport.
 * @returns {Promise<object>} Refreshed private grant.
 */
export async function refreshMediaGrant(providerId, session, env, upstream) {
  assertMediaEnabled(providerId, env)
  if (!opaque(session.refresh, 16_384)) reject(401)
  if (!opaque(session.extra?.actorId, 256)) reject(401)
  const grant = await tokenGrant(providerId, { grant_type: 'refresh_token', refresh_token: session.refresh }, env, upstream)
  const profile = await mediaProfile(providerId, grant.token, upstream)
  if (profile.actorId !== session.extra.actorId) reject(403)
  return { ...session, ...grant }
}

/**
 * Revoke the provider grant where the issuer documents revocation.
 * @param {string} providerId - Broker media provider.
 * @param {object} session - Private account grant.
 * @param {object} env - Publisher configuration.
 * @param {typeof fetch} upstream - Redirect-blocking broker transport.
 */
export async function revokeMediaGrant(providerId, session, env, upstream) {
  let response
  if (providerId === 'soundcloud') {
    response = await upstream(SOUNDCLOUD + '/disconnect', {
      method: 'POST', headers: { authorization: 'OAuth ' + session.token },
    })
  } else if (providerId === 'deviantart') {
    response = await upstream('https://www.deviantart.com/oauth2/revoke', {
      method: 'POST', body: new URLSearchParams({ token: session.refresh, revoke_refresh_only: 'true' }),
    })
  } else if (providerId === 'nexusmods') {
    response = await upstream(NEXUS_ISSUER + '/oauth/revoke', {
      method: 'POST', body: new URLSearchParams({
        ...credentials(providerId, env), token: session.refresh, token_type_hint: 'refresh_token',
      }),
    })
  }
  if (response && providerId === 'deviantart') {
    const data = await readWorkspaceJson(await checked(response))
    if (data?.success !== true) throw invalidWorkspaceResponse()
  } else if (response) {
    await (await checked(response)).body?.cancel()
  }
}

/**
 * Validate the exact read scope before making an authenticated provider request.
 * @param {string} providerId - Broker media provider.
 * @param {string} flow - Requested feed flow.
 * @param {unknown} resource - User-selected tag for F3.
 * @returns {string | undefined} Tag or no resource.
 */
export function mediaSelector(providerId, flow, resource) {
  configFor(providerId)
  if (flow === 'F3' && (providerId === 'soundcloud' || providerId === 'deviantart')) {
    if (!matches(resource, TAG) || resource !== resource.trim()) reject(400)
    return resource
  }
  if (resource !== undefined || flow !== (providerId === 'myanimelist' ? 'F1' : 'F2')) reject(400)
  return undefined
}

function siteLink(value, domain) {
  const url = typeof value === 'string' && URL.parse(value)
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.port
    || !(url.hostname === domain || url.hostname === 'www.' + domain)) return undefined
  return url.origin + url.pathname
}

function trackItem(track) {
  if (!matches(track?.urn, TRACK_URN)) throw invalidWorkspaceResponse()
  return workspaceItem(track.urn, track.title, siteLink(track.permalink_url, 'soundcloud.com'), track.created_at, track.description)
}

function animeItem(anime) {
  if (!Number.isSafeInteger(anime?.id) || anime.id < 1) throw invalidWorkspaceResponse()
  const id = String(anime.id)
  return workspaceItem(id, anime.title, 'https://myanimelist.net/anime/' + id, anime.start_date, anime.synopsis)
}

function epoch(value) {
  const seconds = typeof value === 'number' || matches(value, /^\d{1,10}$/) ? Number(value) : undefined
  if (!Number.isSafeInteger(seconds) || seconds < 0 || seconds > 253402300799) return undefined
  return new Date(seconds * 1000).toISOString()
}

function deviationItem(deviation) {
  if (!matches(deviation?.deviationid, DEVIATION_ID)) throw invalidWorkspaceResponse()
  const markup = deviation.text_content?.body?.markup
  const fullHtml = deviation.text_content?.body?.type === 'html' && typeof markup === 'string' ? markup : undefined
  const formatted = fullHtml || deviation.formatted_exerpt
  return workspaceItem(deviation.deviationid.toLowerCase(), deviation.title, siteLink(deviation.url, 'deviantart.com'),
    epoch(deviation.published_time) ?? deviation.published_time,
    formatted || deviation.excerpt || deviation.text_content?.excerpt, formatted ? 'html' : 'text')
}

function modReference(domain, id) {
  return matches(domain, MOD_DOMAIN) && Number.isSafeInteger(id) && id > 0
}

function modItem(mod) {
  if (!modReference(mod?.domain_name, mod?.mod_id)) throw invalidWorkspaceResponse()
  const { domain_name: game, mod_id: id } = mod
  return workspaceItem(`${game}:${id}`, mod.name, `https://www.nexusmods.com/${game}/mods/${id}`,
    epoch(mod.updated_timestamp) ?? mod.updated_time, mod.summary)
}

function modUrl(game, id) {
  return new URL(`${NEXUS}/v1/games/${game}/mods/${id}.json`)
}

function distinct(rows, normalize) {
  const unique = new Map()
  for (const row of workspaceRows(rows, LIMIT)) {
    const item = normalize(row)
    if (!unique.has(item.id)) unique.set(item.id, item)
  }
  return [...unique.values()]
}

async function trackedMods(get) {
  const references = workspaceRows(await get(new URL(NEXUS + '/v1/user/tracked_mods.json')), LIMIT)
  const unique = new Map()
  for (const ref of references) {
    if (!modReference(ref?.domain_name, ref?.mod_id)) throw invalidWorkspaceResponse()
    unique.set(`${ref.domain_name}:${ref.mod_id}`, ref)
  }
  // Tracked mod entries contain only IDs. Bound enrichment independently of the full tracked set.
  const mods = await Promise.all([...unique.values()].slice(0, 8).map(async ref => {
    const mod = await get(modUrl(ref.domain_name, ref.mod_id)).catch(error => {
      if (error instanceof Response && error.status === 404) return undefined
      throw error
    })
    if (!mod) return undefined
    if (mod?.mod_id !== ref.mod_id || mod?.domain_name !== ref.domain_name) throw invalidWorkspaceResponse()
    return mod
  }))
  return distinct(mods.filter(mod => mod?.status === 'published' && mod.contains_adult_content === false), modItem)
}

/**
 * Read the exact native provider feed within one bounded refresh window.
 * @param {string} providerId - Broker media provider.
 * @param {string} flow - Requested feed flow.
 * @param {unknown} resource - Selected tag for F3.
 * @param {object} session - Verified user grant.
 * @param {typeof fetch} upstream - Redirect-blocking broker transport.
 * @returns {Promise<object[]>} Normalized provider items in native order.
 */
export async function readMediaFeed(providerId, flow, resource, session, upstream) {
  const tag = mediaSelector(providerId, flow, resource)
  const get = requestFor(providerId, session.token, upstream)
  const page = { limit: String(LIMIT) }
  if (providerId === 'soundcloud') {
    if (flow === 'F2') return distinct(await get(workspaceUrl(SOUNDCLOUD + '/me/followings/tracks', page)), trackItem)
    const result = await get(workspaceUrl(SOUNDCLOUD + '/tracks', { ...page, tags: tag, linked_partitioning: 'true' }))
    return distinct(result?.collection, trackItem)
  }
  if (providerId === 'myanimelist') {
    const result = await get(workspaceUrl(MYANIMELIST + '/anime/suggestions', page))
    return distinct(result?.data, row => animeItem(row?.node))
  }
  if (providerId === 'deviantart') {
    const endpoint = flow === 'F2' ? '/browse/deviantsyouwatch' : '/browse/tags'
    const result = await get(workspaceUrl(DEVIANTART + endpoint, { ...page, ...(tag && { tag }) }))
    return distinct(result?.results, deviationItem)
  }
  return trackedMods(get)
}

const NEXUS_SEARCH = `query FindMods($term: String!) {
  mods(count: 30, filter: {
    name: [{ op: WILDCARD, value: $term }],
    adultContent: [{ op: EQUALS, value: false }],
    status: [{ op: EQUALS, value: "published" }]
  }) { nodes { modId name summary updatedAt adultContent status game { domainName } } }
}`

async function searchMedia(providerId, query, get) {
  const page = { q: query, limit: String(LIMIT) }
  if (providerId === 'soundcloud') {
    const result = await get(workspaceUrl(SOUNDCLOUD + '/tracks', { ...page, linked_partitioning: 'true' }))
    return distinct(result?.collection, trackItem)
  }
  if (providerId === 'myanimelist') {
    const result = await get(workspaceUrl(MYANIMELIST + '/anime', page))
    return distinct(result?.data, row => animeItem(row?.node))
  }
  if (providerId === 'deviantart') {
    const result = await get(workspaceUrl(DEVIANTART + '/browse/home', page))
    return distinct(result?.results, deviationItem)
  }
  const result = await get(new URL(NEXUS + '/v2/graphql'), { query: NEXUS_SEARCH, variables: { term: query } })
  if (result?.errors?.length) throw invalidWorkspaceResponse()
  const rows = workspaceRows(result?.data?.mods?.nodes, LIMIT)
  return distinct(rows.filter(mod => mod?.status === 'published' && mod.adultContent === false), mod =>
    modItem({ domain_name: mod.game?.domainName, mod_id: mod.modId, name: mod.name, updated_time: mod.updatedAt, summary: mod.summary }))
}

async function detailMedia(providerId, id, get) {
  if (providerId === 'soundcloud') {
    if (!matches(id, TRACK_URN)) reject(400)
    const item = trackItem(await get(new URL(SOUNDCLOUD + '/tracks/' + encodeURIComponent(id))))
    if (item.id !== id) throw invalidWorkspaceResponse()
    return item
  }
  if (providerId === 'myanimelist') {
    if (!matches(id, ANIME_ID)) reject(400)
    const item = animeItem(await get(workspaceUrl(MYANIMELIST + '/anime/' + id, { fields: 'synopsis,start_date' })))
    if (item.id !== id) throw invalidWorkspaceResponse()
    return item
  }
  if (providerId === 'deviantart') {
    if (!matches(id, DEVIATION_ID)) reject(400)
    const item = deviationItem(await get(workspaceUrl(DEVIANTART + '/deviation/' + id, { expand: 'deviation.fulltext' })))
    if (item.id !== id.toLowerCase()) throw invalidWorkspaceResponse()
    return item
  }
  const [game, modId, extra] = typeof id === 'string' ? id.split(':') : []
  if (extra !== undefined || !matches(modId, ANIME_ID) || !modReference(game, Number(modId))) reject(400)
  const mod = await get(modUrl(game, modId))
  if (mod?.mod_id !== Number(modId) || mod?.domain_name !== game) throw invalidWorkspaceResponse()
  if (mod.status !== 'published' || mod.contains_adult_content !== false) reject(404)
  return modItem(mod)
}

/**
 * Search provider resources or read one stable provider ID.
 * @param {string} providerId - Broker media provider.
 * @param {'search'|'detail'} operation - Requested native operation.
 * @param {string} value - Search term or stable provider ID.
 * @param {object} session - Verified user grant.
 * @param {typeof fetch} upstream - Redirect-blocking broker transport.
 * @returns {Promise<object[]>} Search hits or one matching detail item.
 */
export async function readNativeMedia(providerId, operation, value, session, upstream) {
  const get = requestFor(providerId, session.token, upstream)
  if (operation === 'detail') return [await detailMedia(providerId, value, get)]
  if (operation !== 'search' || typeof value !== 'string' || !value.trim() || value.length > 512 || /[\x00-\x1f\x7f]/.test(value)) reject(400)
  return searchMedia(providerId, value.trim(), get)
}
