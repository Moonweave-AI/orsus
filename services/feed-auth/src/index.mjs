/** OAuth exchange and authenticated feed reads for the bundled Cantilune Feed clients. */
import { DurableObject } from 'cloudflare:workers'
import { readNativeWorkProjects, readWorkProjects } from './work-projects.mjs'
import { readNativeWorkspace, readWorkspaceFeed, resolveWorkspaceRead } from './workspace-feeds.mjs'
import { readNotion } from './notion-feeds.mjs'
import { readZoho, zohoAccountName } from './zoho-feeds.mjs'
import { readTumblrFeed } from './tumblr-feeds.mjs'
import { exchangeMcpConsent, refreshMcpGrant, revokeRoboflowGrant, startMcpConsent } from './mcp-oauth.mjs'
import { assertRoboflowSearch, searchRoboflow } from './roboflow-search.mjs'
import { readBlockworksReport } from './blockworks-reports.mjs'
import { assertClickupTools, clickupSelector, readClickup } from './clickup-feeds.mjs'
import { publisherSelection, readPublisherSelection } from './publisher-feeds.mjs'
import { discordSelector, readDiscordFeed } from './discord-announcements.mjs'
import { aliExpressSellerSelector, exchangeAliExpressSellerConsent, readAliExpressSellerFeed, refreshAliExpressSellerGrant, startAliExpressSellerConsent } from './aliexpress-seller-feeds.mjs'
import { assertConfluenceTools, confluenceSelector, readConfluence } from './confluence-feeds.mjs'
import { assertFeishuTools, feishuSelector, readFeishuComments, readFeishuDocument } from './feishu-feeds.mjs'
import { ebaySellerSelector, exchangeEbayConsent, readEbayFeed, readEbaySellerDetail, readEbaySellerListings, refreshEbayGrant, startEbayConsent } from './ebay-feeds.mjs'
import { readWordPressFollowing, requireWordPressReaderGrant, wordpressReaderProfile } from './wordpress-reader.mjs'
import { eventbriteProfile, eventbriteSelector, readEventbriteDetail, readEventbriteEvents } from './eventbrite-events.mjs'
import { appleMusicDevicePage } from './apple-music.mjs'
import { exchangePlurkConsent, readPlurkFollowing, startPlurkConsent } from './plurk-feeds.mjs'
import { productHuntAccountName, readProductHuntFeed } from './product-hunt-feeds.mjs'
import { readRoboflowProjectVersions, roboflowProjectSelector } from './roboflow-feeds.mjs'
import { assertStocktwitsTools, readStocktwitsTrending } from './stocktwits-reader.mjs'
import { BLUESKY_FEED_SCOPE, blueskyFeedScope, readBlueskyTimeline, requireBlueskyFeedScope } from './bluesky-timeline.mjs'
import { exchangePleromaConsent, isPleromaCallback, matchesPleromaCallback, readPleromaHome, refreshPleromaGrant, revokePleromaGrant, startPleromaConsent } from './pleroma-feeds.mjs'
import { exchangeVkConsent, readVkFeed, refreshVkGrant, revokeVkGrant, startVkConsent, vkSelector } from './vk-feeds.mjs'
import { exchangeNextdoorConsent, nextdoorOwnSelection, readNextdoorOwnPosts, refreshNextdoorGrant, startNextdoorConsent } from './nextdoor-feeds.mjs'
import { assertMediaEnabled, exchangeMediaConsent, mediaOAuthProviders, mediaSelector, readMediaFeed, readNativeMedia, refreshMediaGrant, revokeMediaGrant, startMediaConsent } from './media-oauth.mjs'

const CALLBACK = 'https://auth.moonweaveai.org/oauth/feeds/callback'
const SESSION_TTL = 60 * 60 * 24 * 90
const PENDING_TTL = 600

const providers = {
  discord: { exchange: 'basic', token: 'https://discord.com/api/v10/oauth2/token', pkce: true, clientIdBinding: 'FEED_DISCORD_CLIENT_ID', secret: 'FEED_DISCORD_CLIENT_SECRET' },
  producthunt: { pkce: true, exchange: 'pkce', token: 'https://api.producthunt.com/v2/oauth/token', clientIdBinding: 'FEED_PRODUCTHUNT_CLIENT_ID' },
  github: { pkce: true, exchange: 'json', token: 'https://github.com/login/oauth/access_token', clientIdBinding: 'FEED_GITHUB_CLIENT_ID', secret: 'FEED_GITHUB_CLIENT_SECRET' },
  codeberg: { pkce: true, exchange: 'form', token: 'https://codeberg.org/login/oauth/access_token', clientIdBinding: 'FEED_CODEBERG_CLIENT_ID', secret: 'FEED_CODEBERG_CLIENT_SECRET' },
  spotify: { exchange: 'basic', token: 'https://accounts.spotify.com/api/token', clientIdBinding: 'FEED_SPOTIFY_CLIENT_ID', secret: 'FEED_SPOTIFY_CLIENT_SECRET' },
  vimeo: { exchange: 'basic', token: 'https://api.vimeo.com/oauth/access_token', clientIdBinding: 'FEED_VIMEO_CLIENT_ID', secret: 'FEED_VIMEO_CLIENT_SECRET' },
  google: { exchange: 'form', token: 'https://oauth2.googleapis.com/token', clientIdBinding: 'FEED_GOOGLE_CLIENT_ID', secret: 'FEED_GOOGLE_CLIENT_SECRET' },
  jira: { exchange: 'json', token: 'https://auth.atlassian.com/oauth/token', clientIdBinding: 'FEED_JIRA_CLIENT_ID', secret: 'FEED_JIRA_CLIENT_SECRET' },
  slack: { exchange: 'form', token: 'https://slack.com/api/oauth.v2.access', clientIdBinding: 'FEED_SLACK_CLIENT_ID', secret: 'FEED_SLACK_CLIENT_SECRET' },
  microsoft: { pkce: true, exchange: 'pkce', token: 'https://login.microsoftonline.com/common/oauth2/v2.0/token', clientIdBinding: 'FEED_MICROSOFT_CLIENT_ID' },
  outlook: { pkce: true, exchange: 'pkce', token: 'https://login.microsoftonline.com/consumers/oauth2/v2.0/token', clientIdBinding: 'FEED_MICROSOFT_CLIENT_ID' },
  zoho: { exchange: 'form', token: 'https://accounts.zoho.com/oauth/v2/token', clientIdBinding: 'FEED_ZOHO_CLIENT_ID', secret: 'FEED_ZOHO_CLIENT_SECRET' },
  notion: { exchange: 'notion', token: 'https://api.notion.com/v1/oauth/token', clientIdBinding: 'FEED_NOTION_CLIENT_ID', secret: 'FEED_NOTION_CLIENT_SECRET' },
  linear: { exchange: 'form', token: 'https://api.linear.app/oauth/token', clientIdBinding: 'FEED_LINEAR_CLIENT_ID', secret: 'FEED_LINEAR_CLIENT_SECRET' },
  asana: { exchange: 'form', token: 'https://app.asana.com/-/oauth_token', clientIdBinding: 'FEED_ASANA_CLIENT_ID', secret: 'FEED_ASANA_CLIENT_SECRET' },
  tumblr: { exchange: 'multipart', token: 'https://api.tumblr.com/v2/oauth2/token', clientIdBinding: 'FEED_TUMBLR_CLIENT_ID', secret: 'FEED_TUMBLR_CLIENT_SECRET' },
  disqus: { exchange: 'form', token: 'https://disqus.com/api/oauth/2.0/access_token/', clientIdBinding: 'FEED_DISQUS_CLIENT_ID', secret: 'FEED_DISQUS_CLIENT_SECRET' },
  bluesky: { exchange: 'bluesky', token: '' },
  pleroma: { exchange: 'pleroma' },
  stocktwits: { exchange: 'mcp' },
  roboflow: { exchange: 'mcp' },
  blockworks: { exchange: 'mcp' },
  clickup: { exchange: 'mcp' },
  confluence: { exchange: 'mcp' },
  feishu: { exchange: 'mcp' },
  ebay: { exchange: 'ebay' },
  wordpress: { exchange: 'form', token: 'https://public-api.wordpress.com/oauth2/token', clientIdBinding: 'FEED_WORDPRESS_CLIENT_ID', secret: 'FEED_WORDPRESS_CLIENT_SECRET' },
  eventbrite: { exchange: 'form', token: 'https://www.eventbrite.com/oauth/token', clientIdBinding: 'FEED_EVENTBRITE_CLIENT_ID', secret: 'FEED_EVENTBRITE_CLIENT_SECRET' },
  plurk: { exchange: 'plurk' },
  aliexpress: { exchange: 'aliexpress' },
  vk: { exchange: 'vk' },
  nextdoor: { exchange: 'nextdoor' },
  mastodon: { exchange: 'relay' },
  ...mediaOAuthProviders,
}

const STATE = /^([a-z]+)\.[A-Za-z0-9_-]{43}$/
const SECRET = /^[A-Za-z0-9_-]{43}$/

function providerOf(state) {
  const id = STATE.exec(state)?.[1]
  return id && Object.hasOwn(providers, id) ? { id, ...providers[id] } : undefined
}

async function upstream(url, init) {
  const timeout = AbortSignal.timeout(10_000)
  const supplied = init?.signal ?? (url instanceof Request ? url.signal : undefined)
  const signal = supplied ? AbortSignal.any([supplied, timeout]) : timeout
  const result = await fetch(url, { ...init, redirect: 'manual', signal })
  if (result.status >= 300 && result.status < 400) {
    await result.body?.cancel()
    throw new Response(null, { status: 502 })
  }
  return result
}

function requireOk(response) {
  if (response.ok) return
  const status = [401, 403, 429].includes(response.status) ? response.status : 502
  const retryAfter = response.headers.get('retry-after')
  throw new Response(null, { status, headers: retryAfter ? { 'retry-after': retryAfter } : undefined })
}

function requireResource(valid) {
  if (!valid) throw new Response(null, { status: 400 })
}

async function proofHash(value) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)))
}

function presentedProof(request) {
  const header = request.headers.get('authorization') ?? ''
  const value = header.startsWith('Bearer ') ? header.slice(7) : ''
  return SECRET.test(value) ? value : undefined
}

async function verifyProof(expected, request) {
  if (!expected) return true // Existing broker sessions predate proof binding.
  const value = presentedProof(request)
  return !!value && crypto.subtle.timingSafeEqual(new Uint8Array(expected), await proofHash(value))
}

function base64url(value) {
  const bytes = value instanceof Uint8Array ? value : new TextEncoder().encode(value)
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
}

async function signJwt(jwk, header, payload) {
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign'])
  const encoded = `${base64url(JSON.stringify(header))}.${base64url(JSON.stringify(payload))}`
  const signature = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, new TextEncoder().encode(encoded)))
  return `${encoded}.${base64url(signature)}`
}

async function tokenRequest(provider, fields, env) {
  const clientId = provider.clientIdBinding ? env[provider.clientIdBinding] : undefined
  const clientSecret = provider.secret ? env[provider.secret] : undefined
  if (!clientId || (provider.secret && !clientSecret)) throw new Response(null, { status: 503 })
  const headers = { accept: 'application/json' }
  let body
  if (provider.exchange === 'basic') {
    headers.authorization = `Basic ${btoa(`${clientId}:${clientSecret}`)}`
    headers['content-type'] = 'application/x-www-form-urlencoded'
    body = new URLSearchParams({ ...fields })
  } else if (provider.exchange === 'notion') {
    headers.authorization = `Basic ${btoa(`${clientId}:${clientSecret}`)}`
    headers['content-type'] = 'application/json'
    body = JSON.stringify({ ...fields })
  } else if (provider.exchange === 'pkce') {
    headers['content-type'] = 'application/x-www-form-urlencoded'
    body = new URLSearchParams({ ...fields, client_id: clientId })
  } else if (provider.exchange === 'multipart') {
    body = new FormData()
    for (const [key, value] of Object.entries({ ...fields, client_id: clientId, client_secret: clientSecret })) body.set(key, value)
  } else if (provider.exchange === 'form') {
    headers['content-type'] = 'application/x-www-form-urlencoded'
    body = new URLSearchParams({ ...fields, client_id: clientId, client_secret: clientSecret })
  } else {
    headers['content-type'] = 'application/json'
    body = JSON.stringify({ ...fields, client_id: clientId, client_secret: clientSecret })
  }
  if (provider.id === 'vimeo') headers.accept = 'application/vnd.vimeo.*+json;version=3.4'
  const response = await upstream(provider.token, { method: 'POST', headers, body })
  const payload = await response.json()
  if (['invalid_grant', 'invalid_refresh_token', 'invalid_refresh_token_auth'].includes(payload?.error)) throw new Response(null, { status: 401 })
  requireOk(response)
  if (payload?.error || payload?.ok === false) throw new Response(null, { status: 502 })
  return payload
}

function tokenOf(providerId, payload) {
  if (providerId === 'wordpress') requireWordPressReaderGrant(payload)
  if (providerId === 'slack') {
    const token = payload?.authed_user?.access_token
    if (typeof token !== 'string') throw new Error('Slack user token missing')
    return token
  }
  if (providerId === 'discord') {
    const scopes = new Set(typeof payload?.scope === 'string' ? payload.scope.trim().split(/\s+/) : [])
    if (scopes.size !== 2 || !scopes.has('identify') || !scopes.has('guilds.members.read')
      || payload?.token_type?.toLowerCase() !== 'bearer') throw new Response(null, { status: 403 })
  }
  if (providerId === 'outlook') {
    const scopes = typeof payload?.scope === 'string'
      ? payload.scope.toLowerCase().trim().split(/\s+/).map(scope => scope.replace(/^https:\/\/graph\.microsoft\.com\//, ''))
      : []
    if (!scopes.includes('mail.read') || !scopes.includes('user.read')
      || scopes.some(scope => !['mail.read', 'user.read', 'openid', 'profile', 'email', 'offline_access'].includes(scope))
      || payload?.token_type?.toLowerCase() !== 'bearer') {
      throw new Response(null, { status: 403 })
    }
  }
  if (typeof payload?.access_token !== 'string') throw new Error('token')
  return payload.access_token
}

function sessionFrom(providerId, payload, account, extra) {
  const tokenFields = providerId === 'slack' ? payload.authed_user : payload
  const refresh = typeof tokenFields?.refresh_token === 'string' ? tokenFields.refresh_token : undefined
  const expiresAt = typeof tokenFields?.expires_in === 'number' ? Date.now() + tokenFields.expires_in * 1000 : undefined
  return { kind: 'session', token: tokenOf(providerId, payload), account, ...(refresh && { refresh }), ...(expiresAt && { expiresAt }), ...(extra && { extra }) }
}

async function stableProfile(providerId, token) {
  const discord = providerId === 'discord'
  const url = discord ? 'https://discord.com/api/v10/users/@me'
    : 'https://graph.microsoft.com/v1.0/me?$select=id,displayName,userPrincipalName'
  const result = await upstream(url, { headers: { authorization: `Bearer ${token}` } })
  requireOk(result)
  const profile = await result.json()
  const id = profile?.id
  const name = discord ? profile?.username : profile?.displayName || profile?.userPrincipalName
  if (!matches(id, discord ? /^[1-9][0-9]{15,21}$/ : /^[A-Za-z0-9_-]{8,128}$/)
    || typeof name !== 'string' || !name.trim()) throw new Response(null, { status: 502 })
  return { id, name: name.trim().slice(0, 128) }
}

async function accountName(providerId, token, payload) {
  if (providerId === 'disqus') {
    if (typeof payload.username !== 'string' || !payload.username) throw new Error('Disqus account missing')
    return payload.username
  }
  if (providerId === 'zoho') return zohoAccountName(token, upstream)
  if (providerId === 'producthunt') return productHuntAccountName(token, upstream)
  if (providerId === 'slack') {
    const id = payload?.authed_user?.id
    if (typeof id !== 'string') throw new Error('account')
    return id
  }
  if (providerId === 'notion') {
    const name = payload?.workspace_name || payload?.owner?.user?.name
    if (typeof name !== 'string' || !name) throw new Error('account')
    return name
  }
  if (providerId === 'asana') {
    const name = payload?.data?.name || payload?.data?.gid
    if (typeof name !== 'string' && typeof name !== 'number') throw new Error('account')
    return String(name)
  }
  const headers = { authorization: `Bearer ${token}`, accept: 'application/json', 'user-agent': 'Cantilune-Feeds' }
  if (providerId === 'vimeo') headers.accept = 'application/vnd.vimeo.*+json;version=3.4'
  const url = {
    github: 'https://api.github.com/user',
    codeberg: 'https://codeberg.org/api/v1/user',
    spotify: 'https://api.spotify.com/v1/me',
    vimeo: 'https://api.vimeo.com/me',
    google: 'https://www.googleapis.com/calendar/v3/users/me/calendarList?maxResults=1',
    jira: 'https://api.atlassian.com/me',
    microsoft: 'https://graph.microsoft.com/v1.0/me?$select=displayName,userPrincipalName',
    linear: 'https://api.linear.app/graphql',
    tumblr: 'https://api.tumblr.com/v2/user/info',
  }[providerId]
  if (providerId === 'linear') {
    const response = await upstream(url, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: '{"query":"query { viewer { name id } }"}' })
    const body = await response.json()
    const name = body?.data?.viewer?.name || body?.data?.viewer?.id
    if (!response.ok || typeof name !== 'string') throw new Error('account')
    return name
  }
  const response = await upstream(url, { headers })
  requireOk(response)
  const body = await response.json()
  if (providerId === 'tumblr') {
    const name = body?.response?.user?.name
    if (typeof name !== 'string' || !name) throw new Error('Tumblr account missing')
    return name
  }
  if (providerId === 'google') {
    const calendar = Array.isArray(body.items) ? body.items[0] : undefined
    const name = calendar && (calendar.summary || calendar.id)
    if (typeof name !== 'string' || !name) throw new Error('account')
    return name
  }
  const name = body.login || body.display_name || body.displayName || body.userPrincipalName || body.name || body.account_id || body.id
  if (typeof name !== 'string' && typeof name !== 'number') throw new Error('account')
  return String(name)
}

async function exchange(provider, code, env, pending) {
  if (provider.id === 'bluesky') return exchangeBluesky(code, env, pending)
  if (provider.id === 'eventbrite' && env.FEED_EVENTBRITE_APPROVED !== 'true') throw new Response(null, { status: 503 })
  const fields = { grant_type: 'authorization_code', code, redirect_uri: CALLBACK }
  if (provider.pkce) fields.code_verifier = pending.verifier
  const payload = await tokenRequest(provider, fields, env)
  if (provider.id === 'producthunt' && typeof payload.scope === 'string') {
    const granted = new Set(payload.scope.trim().split(/\s+/))
    if (granted.size !== 2 || !granted.has('public') || !granted.has('private')) throw new Response(null, { status: 403 })
  }
  const token = tokenOf(provider.id, payload)
  if (provider.id === 'wordpress') {
    const profile = await wordpressReaderProfile(token, upstream)
    return sessionFrom(provider.id, { ...payload, refresh_token: undefined }, profile.name, { actorId: profile.id })
  }
  if (provider.id === 'eventbrite') {
    const profile = await eventbriteProfile(token, upstream)
    return sessionFrom(provider.id, { ...payload, refresh_token: undefined }, profile.name, { actorId: profile.id })
  }
  if (provider.id === 'discord' || provider.id === 'outlook') {
    const profile = await stableProfile(provider.id, token)
    return sessionFrom(provider.id, payload, profile.name, { actorId: profile.id })
  }
  const account = await accountName(provider.id, token, payload)
  const extra = provider.id === 'zoho' && typeof payload.api_domain === 'string' ? { apiDomain: payload.api_domain } : undefined
  return sessionFrom(provider.id, payload, account, extra)
}

async function revokeSession(provider, session, env) {
  if (provider.exchange === 'media') return revokeMediaGrant(provider.id, session, env, upstream)
  if (provider.id === 'vk') return revokeVkGrant(session, env, upstream)
  if (provider.id === 'pleroma') return revokePleromaGrant(session, upstream)
  if (provider.id === 'roboflow') return revokeRoboflowGrant(session, upstream)
  const clientId = provider.clientIdBinding && env[provider.clientIdBinding]
  const secret = provider.secret && env[provider.secret]
  if (provider.id === 'discord') {
    if (!clientId || !secret) throw new Response(null, { status: 503 })
    const response = await upstream('https://discord.com/api/v10/oauth2/token/revoke', {
      method: 'POST', headers: { authorization: 'Basic ' + btoa(clientId + ':' + secret) },
      body: new URLSearchParams({ token: session.refresh ?? session.token, token_type_hint: session.refresh ? 'refresh_token' : 'access_token' }),
    })
    requireOk(response)
    return
  }
  if (provider.id === 'slack') {
    const response = await upstream('https://slack.com/api/auth.revoke', { headers: { authorization: 'Bearer ' + session.token } })
    requireOk(response)
    const body = await response.json()
    if (body.ok !== true && !['invalid_auth', 'token_revoked', 'token_expired'].includes(body.error)) throw new Response(null, { status: 502 })
    return
  }
  if (provider.id === 'google') {
    const response = await upstream('https://oauth2.googleapis.com/revoke', {
      method: 'POST', body: new URLSearchParams({ token: session.refresh ?? session.token }),
    })
    if (response.status === 400 && (await response.clone().json())?.error === 'invalid_token') return
    requireOk(response)
    return
  }
  if (provider.id === 'github' || provider.id === 'notion') {
    if (!clientId || !secret) throw new Response(null, { status: 503 })
    const headers = { authorization: 'Basic ' + btoa(clientId + ':' + secret), 'content-type': 'application/json', 'user-agent': 'Cantilune-Feeds' }
    const github = provider.id === 'github'
    const endpoint = github ? 'https://api.github.com/applications/' + encodeURIComponent(clientId) + '/token' : 'https://api.notion.com/v1/oauth/revoke'
    const response = await upstream(endpoint, {
      method: github ? 'DELETE' : 'POST',
      headers: github ? { ...headers, accept: 'application/vnd.github+json' } : { ...headers, 'notion-version': '2025-09-03' },
      body: JSON.stringify(github ? { access_token: session.token } : { token: session.token }),
    })
    if (github && response.status === 404) return
    requireOk(response)
    return
  }
  if (provider.id === 'asana' && session.refresh) {
    if (!clientId || !secret) throw new Response(null, { status: 503 })
    const response = await upstream('https://app.asana.com/-/oauth_revoke', {
      method: 'POST', body: new URLSearchParams({ client_id: clientId, client_secret: secret, token: session.refresh }),
    })
    if (response.status === 400 && (await response.clone().json())?.error === 'invalid_grant') return
    requireOk(response)
  }
}

async function refreshSession(provider, session, env) {
  if (!session.expiresAt || session.expiresAt > Date.now() + 60_000) return session
  if (provider.id === 'nextdoor') return refreshNextdoorGrant(session, env, upstream)
  if (!session.refresh) {
    if (session.expiresAt <= Date.now()) throw new Response(null, { status: 401 })
    return session
  }
  if (provider.id === 'bluesky') return refreshBluesky(session, env)
  if (provider.id === 'pleroma') return refreshPleromaGrant(session, upstream)
  if (provider.id === 'ebay') return refreshEbayGrant(session, env, upstream)
  if (provider.id === 'aliexpress') return refreshAliExpressSellerGrant(session, env, upstream)
  if (provider.id === 'vk') return refreshVkGrant(session, env, upstream)
  if (provider.exchange === 'media') return refreshMediaGrant(provider.id, session, env, upstream)
  if (provider.exchange === 'mcp') return refreshMcpGrant(provider.id, session, upstream)
  const payload = await tokenRequest(provider, { grant_type: 'refresh_token', refresh_token: session.refresh }, env)
  const normalized = provider.id === 'slack' && !payload.authed_user ? { authed_user: payload }
    : provider.id === 'discord' && payload.scope === undefined ? { ...payload, scope: 'identify guilds.members.read' }
      : provider.id === 'outlook' && payload.scope === undefined ? { ...payload, scope: 'Mail.Read User.Read' }
        : payload
  const next = sessionFrom(provider.id, normalized, session.account, session.extra)
  if (provider.id === 'discord' || provider.id === 'outlook') {
    const profile = await stableProfile(provider.id, next.token)
    if (profile.id !== session.extra?.actorId) throw new Response(null, { status: 403 })
  }
  if (!next.refresh) next.refresh = session.refresh
  return next
}

async function refreshBluesky(session, env) {
  const extra = session.extra ?? {}
  if (!extra.tokenEndpoint || !extra.dpopPrivate || !extra.issuer) throw new Response(null, { status: 401 })
  const assertion = await clientAssertion(env, extra.issuer)
  const form = new URLSearchParams({
    grant_type: 'refresh_token', refresh_token: session.refresh,
    client_id: 'https://auth.moonweaveai.org/oauth/feeds/bsky-client-metadata.json',
    client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer', client_assertion: assertion,
  })
  const exchanged = await authorizedFetch(blueskyUrl(extra.tokenEndpoint), 'POST', undefined, extra.dpopPrivate, extra.nonce, form)
  const payload = await exchanged.response.json()
  if (payload?.error === 'invalid_grant') throw new Response(null, { status: 401 })
  requireOk(exchanged.response)
  if (typeof payload.access_token !== 'string') throw new Error('Invalid Bluesky token response')
  if (extra.subject && (payload.sub !== extra.subject || payload.token_type?.toLowerCase() !== 'dpop')) throw new Response(null, { status: 401 })
  const scope = extra.scope === undefined ? undefined : blueskyFeedScope(payload.scope, extra.scope)
  return {
    ...session,
    token: payload.access_token,
    refresh: typeof payload.refresh_token === 'string' ? payload.refresh_token : session.refresh,
    ...(typeof payload.expires_in === 'number' && { expiresAt: Date.now() + payload.expires_in * 1000 }),
    extra: { ...extra, scope, nonce: exchanged.nonce },
  }
}

function textItem(id, title, url, publishedAt) {
  if (!id || !title) return undefined
  return { id: String(id), title: String(title).slice(0, 512), ...(typeof url === 'string' && { url }), ...(typeof publishedAt === 'string' && { publishedAt }) }
}

function newestFirst(left, right) {
  return String(right.publishedAt ?? '').localeCompare(String(left.publishedAt ?? ''))
}

function dateOf(milliseconds) {
  if (!Number.isFinite(milliseconds) || Math.abs(milliseconds) > 8.64e15) return undefined
  return new Date(milliseconds).toISOString()
}

function withContent(item, content, format) {
  if (!item || typeof content !== 'string' || !content.trim()) return item
  return { ...item, content: { text: content.slice(0, 8_192), format, ...(content.length > 8_192 && { truncated: true }) } }
}

function itemsFrom(providerId, flow, body) {
  const items = []
  const push = (item) => { if (item && items.length < 30) items.push(item) }
  if (providerId === 'spotify' && flow === 'F6' && Array.isArray(body?.items)) {
    for (const saved of body.items) push(textItem(saved?.track?.id, saved?.track?.name, saved?.track?.external_urls?.spotify, saved?.added_at))
  } else if (providerId === 'jira' && Array.isArray(body?.issues)) {
    for (const issue of body.issues) push(textItem(issue?.key, issue?.fields?.summary, issue?.self, issue?.fields?.updated))
  } else if (providerId === 'github' && flow === 'F6' && Array.isArray(body)) {
    for (const value of body) push(textItem(value?.id, value?.full_name, value?.html_url, value?.updated_at))
  } else {
    throw new Error('Invalid feed response')
  }
  return items
}

function matches(value, pattern) {
  return typeof value === 'string' && pattern.test(value)
}

async function jiraSearch(token, jql) {
  const headers = { authorization: `Bearer ${token}`, accept: 'application/json', 'user-agent': 'Cantilune-Feeds' }
  const resources = await upstream('https://api.atlassian.com/oauth/token/accessible-resources', { headers })
  requireOk(resources)
  const sites = await resources.json()
  const granted = Array.isArray(sites) ? sites.filter(site => site?.scopes?.includes('read:jira-work') && typeof site.id === 'string') : []
  if (granted.length !== 1) throw new Response(null, { status: granted.length === 0 ? 403 : 409 })
  const cloudId = encodeURIComponent(granted[0].id)
  const response = await upstream(`https://api.atlassian.com/ex/jira/${cloudId}/rest/api/3/search/jql?jql=${encodeURIComponent(jql)}&maxResults=30&fields=summary,updated`, { headers })
  requireOk(response)
  return itemsFrom('jira', 'F2', await response.json())
}

async function readDisqus(flow, resource, clientId) {
  if (!clientId) throw new Response(null, { status: 503 })
  const popular = flow === 'F4'
  requireResource(popular ? matches(resource, /^[a-z0-9-]{1,64}$/i) : flow === 'F5' && matches(resource, /^(?:[1-9][0-9]{0,19}|@[a-z0-9_-]{1,64})$/i))
  const url = new URL(popular ? 'https://disqus.com/api/3.0/threads/listPopular.json' : 'https://disqus.com/api/3.0/users/listPosts.json')
  url.searchParams.set('api_key', clientId)
  url.searchParams.set('limit', '30')
  if (popular) {
    url.searchParams.set('forum', resource)
    url.searchParams.set('interval', '7d')
  } else {
    if (resource.startsWith('@')) url.searchParams.set('user:username', resource.slice(1))
    else url.searchParams.set('user', resource)
    url.searchParams.set('related', 'thread')
  }
  const result = await upstream(url)
  requireOk(result)
  const body = await result.json()
  if (body?.code !== 0 || !Array.isArray(body.response)) throw new Error('Invalid Disqus feed')
  return body.response.slice(0, 30).flatMap(row => {
    const id = row?.id
    if (typeof id !== 'string' || !/^[0-9]+$/.test(id)) return []
    const item = textItem(id, popular ? row.clean_title || row.title : row.raw_message, popular ? row.link : row.thread?.link, row.createdAt)
    return item ? [withContent(item, popular ? row.message : row.raw_message, popular ? 'html' : 'text')] : []
  })
}

async function githubReceivedEvents(account, headers) {
  requireResource(matches(account, /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/))
  const response = await upstream('https://api.github.com/users/' + account + '/received_events?per_page=30', {
    headers: { ...headers, accept: 'application/vnd.github+json', 'x-github-api-version': '2026-03-10' },
  })
  requireOk(response)
  const events = await response.json()
  if (!Array.isArray(events)) throw new Error('Invalid GitHub received events')
  return events.slice(0, 30).map(event => {
    const actor = event?.actor?.login
    const repository = event?.repo?.name
    if (typeof event?.id !== 'string' || typeof actor !== 'string' || typeof repository !== 'string' || typeof event.type !== 'string') {
      throw new Error('Invalid GitHub event')
    }
    const payload = event.payload
    const subject = payload?.pull_request ?? payload?.issue ?? payload?.release
    const label = event.type.replace(/Event$/, '').replace(/([a-z])([A-Z])/g, '$1 $2')
    const title = actor + ' · ' + label + ' · ' + (subject?.title || subject?.name || repository)
    const segments = repository.split('/')
    const repositoryUrl = segments.length === 2 ? 'https://github.com/' + segments.map(encodeURIComponent).join('/') : undefined
    const before = payload?.before
    const head = payload?.head
    const comparison = repositoryUrl && /^[a-f0-9]{40}$/.test(before ?? '') && /^[a-f0-9]{40}$/.test(head ?? '')
      ? repositoryUrl + '/compare/' + before + '...' + head : repositoryUrl
    const content = payload?.comment?.body ?? subject?.body ?? payload?.commits?.at(-1)?.message ?? payload?.ref
    return withContent(textItem(event.id, title, subject?.html_url ?? payload?.comment?.html_url ?? comparison, event.created_at), content, 'text')
  })
}

function codebergActivityContent(event) {
  if (typeof event.comment?.body === 'string') return event.comment.body
  if (typeof event.content !== 'string' || !event.content) return event.ref_name
  if (event.content.startsWith('[') || event.content.startsWith('{')) {
    let value
    try { value = JSON.parse(event.content) }
    catch { return event.ref_name }
    if (Array.isArray(value)) return typeof value[1] === 'string' ? value[1] : undefined
    // Forgejo commit JSON also contains email addresses and signatures.
    return typeof value?.HeadCommit?.Message === 'string' ? value.HeadCommit.Message : event.ref_name
  }
  return event.content.replace(/^[0-9]+\|/, '')
}

async function codebergActivity(account, headers) {
  const validUser = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/
  requireResource(matches(account, validUser))
  const api = 'https://codeberg.org/api/v1/'
  const get = async path => {
    const response = await upstream(api + path, { headers })
    requireOk(response)
    const rows = await response.json()
    if (!Array.isArray(rows)) throw new Error('Invalid Codeberg activity response')
    return rows
  }
  const activities = (login, limit, authorOnly) => get('users/' + encodeURIComponent(login)
    + '/activities/feeds?limit=' + limit + (authorOnly ? '&only-performed-by=true' : ''))
  const [dashboard, following] = await Promise.all([activities(account, 30, false), get('user/following?limit=6')])
  const followedNames = [...new Set(following.slice(0, 6).map(profile => {
    if (!matches(profile?.login, validUser)) throw new Error('Invalid Codeberg followed account')
    return profile.login
  }))].filter(login => login.toLowerCase() !== account.toLowerCase())
  const followed = await Promise.all(followedNames.map(login => activities(login, 6, true)))
  const distinct = new Map()
  for (const event of [...dashboard, ...followed.flat()]) {
    const actor = event?.act_user?.login
    const repo = event?.repo?.full_name
    if (!Number.isSafeInteger(event?.id) || typeof actor !== 'string' || typeof repo !== 'string'
      || typeof event.op_type !== 'string' || typeof event.created !== 'string') throw new Error('Invalid Codeberg event')
    const detail = codebergActivityContent(event)
    const signature = JSON.stringify([actor, repo, event.op_type, event.created, event.ref_name, detail])
    if (distinct.has(signature)) continue
    const title = actor + ' · ' + event.op_type.replaceAll('_', ' ') + ' · ' + repo
    const link = event.comment?.html_url ?? event.repo.html_url
    const published = Date.parse(event.created)
    distinct.set(signature, withContent(textItem(event.id, title, link, dateOf(published)), detail, 'text'))
  }
  return [...distinct.values()].sort(newestFirst).slice(0, 30)
}

async function vimeoFollowedVideos(headers) {
  const response = await upstream('https://api.vimeo.com/me/feed?type=following&per_page=30', { headers })
  requireOk(response)
  const body = await response.json()
  const activities = Array.isArray(body) ? body : body?.data
  if (!Array.isArray(activities)) throw new Error('Invalid Vimeo feed')
  return activities.slice(0, 30).map(activity => {
    const video = activity?.clip
    if (!matches(video?.uri, /^\/videos\/[0-9]+$/) || typeof video.name !== 'string' || !video.name.trim()) {
      throw new Error('Invalid Vimeo feed video')
    }
    return withContent(textItem(video.uri, video.name, video.link, activity.time), video.description, 'text')
  })
}

async function spotifyFollowedReleases(headers) {
  const api = 'https://api.spotify.com/v1/'
  const response = await upstream(api + 'me/following?type=artist&limit=8', { headers })
  requireOk(response)
  const roster = await response.json()
  if (!Array.isArray(roster?.artists?.items)) throw new Error('Invalid Spotify followed artists')
  const artistIds = [...new Set(roster.artists.items.slice(0, 8).map(artist => {
    if (!matches(artist?.id, /^[A-Za-z0-9]{22}$/)) throw new Error('Invalid Spotify artist')
    return artist.id
  }))]
  const groups = await Promise.all(artistIds.map(async id => {
    const albums = await upstream(api + 'artists/' + id + '/albums?include_groups=album%2Csingle&limit=10', { headers })
    requireOk(albums)
    const body = await albums.json()
    if (!Array.isArray(body?.items)) throw new Error('Invalid Spotify artist releases')
    return body.items.slice(0, 10)
  }))
  const today = new Date().toISOString().slice(0, 10)
  const cutoff = new Date(Date.now() - 90 * 86_400_000).toISOString().slice(0, 10)
  const distinct = new Map()
  for (const album of groups.flat()) {
    if (!matches(album?.id, /^[A-Za-z0-9]{22}$/) || typeof album.name !== 'string') throw new Error('Invalid Spotify release')
    if (album.album_type !== 'album' && album.album_type !== 'single') continue
    const date = album.release_date
    if (!matches(date, /^\d{4}-\d{2}(?:-\d{2})?$/) || date > today || date < cutoff.slice(0, date.length)) continue
    if (distinct.has(album.id)) continue
    const names = Array.isArray(album.artists) ? album.artists.flatMap(artist => typeof artist?.name === 'string' ? [artist.name] : []) : []
    const title = names.length > 0 ? names.join(', ') + ' · ' + album.name : album.name
    distinct.set(album.id, textItem(album.id, title, album.external_urls?.spotify ?? 'https://open.spotify.com/album/' + album.id, date))
  }
  return [...distinct.values()].sort(newestFirst).slice(0, 30)
}

const nativeSources = {
  google: ['google-calendar', 'google-drive'],
  microsoft: ['exchange'],
  outlook: ['outlook'],
  notion: ['notion'],
  zoho: ['zoho'],
  roboflow: ['roboflow'],
  blockworks: ['blockworks'],
  linear: ['linear'],
  jira: ['jira'],
  confluence: ['confluence'],
  eventbrite: ['eventbrite'],
  ebay: ['ebay'],
  ...Object.fromEntries(Object.keys(mediaOAuthProviders).map(id => [id, [id]])),
}

function nativeSource(providerId, source, operation) {
  requireResource((providerId !== 'roboflow' && providerId !== 'confluence') || operation === 'search')
  requireResource((providerId !== 'eventbrite' && providerId !== 'ebay' && providerId !== 'blockworks') || operation === 'detail')
  const legacyProject = source === undefined && (providerId === 'linear' || providerId === 'jira')
  const selected = legacyProject ? providerId : source
  requireResource(typeof selected === 'string' && Object.hasOwn(nativeSources, providerId) && nativeSources[providerId].includes(selected))
  return selected
}

function nativeValue(operation, body) {
  const value = operation === 'search' ? body.query : body.id
  requireResource(typeof value === 'string' && value.trim() && value.length <= (operation === 'search' ? 512 : 2048)
    && !/[\x00-\x1f\x7f]/.test(value))
  return value.trim()
}

function readNativeFeed(providerId, source, operation, value, token) {
  if (source === 'roboflow') return searchRoboflow(value, token, upstream)
  if (source === 'notion') return readNotion(operation, value, token, upstream)
  if (source === 'zoho') return readZoho(operation, value, undefined, token, upstream)
  if (source === 'jira' || source === 'linear') return readNativeWorkProjects(providerId, operation, value, token, upstream)
  return readNativeWorkspace(source, operation, value, token, upstream)
}

async function readFeed(providerId, flow, token, resource, env) {
  const headers = { authorization: `Bearer ${token}`, accept: 'application/json', 'user-agent': 'Cantilune-Feeds' }
  if (providerId === 'tumblr') return readTumblrFeed(flow, headers, upstream)
  if (providerId === 'disqus') return readDisqus(flow, resource, env.FEED_DISQUS_CLIENT_ID)
  if (providerId === 'vimeo') headers.accept = 'application/vnd.vimeo.*+json;version=3.4'
  if (flow === 'F2') {
    if (providerId === 'producthunt') return readProductHuntFeed(token, upstream)
    if (providerId === 'github' || providerId === 'codeberg') {
      // A username can change or be reassigned after consent.
      const login = await accountName(providerId, token)
      return providerId === 'github' ? githubReceivedEvents(login, headers) : codebergActivity(login, headers)
    }
    if (providerId === 'vimeo') return vimeoFollowedVideos(headers)
    if (providerId === 'spotify') return spotifyFollowedReleases(headers)
  }
  if (providerId === 'linear' || providerId === 'asana' || providerId === 'jira' && flow === 'F5') {
    return readWorkProjects(providerId, flow, token, resource, upstream)
  }
  if (providerId === 'jira' && flow === 'F2') return jiraSearch(token, 'watcher = currentUser() ORDER BY updated DESC')
  if (providerId === 'jira' && flow === 'F3') {
    requireResource(matches(resource, /^[A-Z][A-Z0-9]{1,10}$/))
    return jiraSearch(token, `project = "${resource}" ORDER BY updated DESC`)
  }
  if (providerId === 'zoho') return readZoho('read', resource, flow, token, upstream)
  if (providerId === 'notion' && (flow === 'F2' || flow === 'F5')) return readNotion('read', resource, token, upstream)
  const target = {
    github: { F6: 'https://api.github.com/user/starred?per_page=30' },
    spotify: { F6: 'https://api.spotify.com/v1/me/tracks?limit=30' },
  }[providerId]?.[flow]
  requireResource(target)
  const response = await upstream(target, { headers })
  requireOk(response)
  return itemsFrom(providerId, flow, await response.json())
}

async function clientAssertion(env, audience) {
  const jwk = JSON.parse(env.FEED_BLUESKY_PRIVATE_JWK)
  const now = Math.floor(Date.now() / 1000)
  return signJwt(jwk, { alg: 'ES256', kid: '5b33cf5a-d6be-403d-8b82-34887ec234dd' }, {
    iss: 'https://auth.moonweaveai.org/oauth/feeds/bsky-client-metadata.json',
    sub: 'https://auth.moonweaveai.org/oauth/feeds/bsky-client-metadata.json',
    aud: audience, jti: crypto.randomUUID(), iat: now, exp: now + 60,
  })
}

async function dpopProof(privateJwk, method, url, nonce, token) {
  const publicJwk = { kty: privateJwk.kty, crv: privateJwk.crv, x: privateJwk.x, y: privateJwk.y }
  const target = new URL(url)
  const payload = { jti: crypto.randomUUID(), htm: method, htu: target.origin + target.pathname, iat: Math.floor(Date.now() / 1000), ...(nonce && { nonce }) }
  if (token) payload.ath = base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))))
  return signJwt(privateJwk, { typ: 'dpop+jwt', alg: 'ES256', jwk: publicJwk }, payload)
}

async function authorizedFetch(url, method, token, privateJwk, nonce, body, extraHeaders) {
  let currentNonce = nonce
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const proof = await dpopProof(privateJwk, method, url, currentNonce, token)
    const response = await upstream(url, {
      method,
      headers: { ...(token ? { authorization: `DPoP ${token}` } : {}), dpop: proof, accept: 'application/json', ...(body && { 'content-type': 'application/x-www-form-urlencoded' }), ...extraHeaders },
      ...(body && { body }),
    })
    const nextNonce = response.headers.get('dpop-nonce')
    if (nextNonce) currentNonce = nextNonce
    if ((response.status === 400 || response.status === 401) && nextNonce && attempt === 0) {
      await response.body?.cancel()
      continue
    }
    return { response, nonce: currentNonce }
  }
  throw new Error('dpop')
}

function blueskyUrl(value) {
  if (typeof value !== 'string') throw new Error('Invalid Bluesky URL')
  const url = new URL(value)
  if (url.protocol !== 'https:' || url.port || url.username || url.password || url.hash || url.search
    || !(url.hostname === 'bsky.social' || url.hostname.endsWith('.bsky.network') || url.hostname.endsWith('.bsky.social'))) {
    throw new Response(null, { status: 403 })
  }
  return url.href.replace(/\/$/, '')
}

async function startBluesky(env, state, handle, verifier) {
  if (!/^[A-Za-z0-9](?:[A-Za-z0-9.-]{0,88}[A-Za-z0-9])?$/.test(handle)) throw new Error('handle')
  const resolved = await upstream(`https://public.api.bsky.app/xrpc/com.atproto.identity.resolveHandle?handle=${encodeURIComponent(handle)}`)
  const identity = await resolved.json()
  if (!resolved.ok || typeof identity.did !== 'string') throw new Error('handle')
  if (!/^did:plc:[a-z2-7]{24}$/.test(identity.did)) throw new Response(null, { status: 403 })
  const didDocument = await upstream('https://plc.directory/' + identity.did)
  const document = await didDocument.json()
  const services = Array.isArray(document?.service) ? document.service : document?.service ? [document.service] : []
  requireOk(didDocument)
  const pds = blueskyUrl(services.find(service => service?.id === '#atproto_pds' && service?.type === 'AtprotoPersonalDataServer')?.serviceEndpoint)
  const resource = await upstream(`${pds}/.well-known/oauth-protected-resource`)
  const resourceBody = await resource.json()
  requireOk(resource)
  const issuer = blueskyUrl(Array.isArray(resourceBody.authorization_servers) ? resourceBody.authorization_servers[0] : undefined)
  const metadataResponse = await upstream(`${issuer}/.well-known/oauth-authorization-server`)
  const metadata = await metadataResponse.json()
  requireOk(metadataResponse)
  if (blueskyUrl(metadata.issuer) !== issuer) throw new Error('Invalid Bluesky issuer')
  const parEndpoint = blueskyUrl(metadata.pushed_authorization_request_endpoint)
  const tokenEndpoint = blueskyUrl(metadata.token_endpoint)
  const authorizationEndpoint = blueskyUrl(metadata.authorization_endpoint)
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign'])
  const dpopPrivate = await crypto.subtle.exportKey('jwk', pair.privateKey)
  const challenge = base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))))
  const assertion = await clientAssertion(env, issuer)
  const form = new URLSearchParams({
    client_id: 'https://auth.moonweaveai.org/oauth/feeds/bsky-client-metadata.json',
    response_type: 'code', redirect_uri: CALLBACK, state, scope: BLUESKY_FEED_SCOPE, login_hint: handle,
    code_challenge: challenge, code_challenge_method: 'S256',
    client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer', client_assertion: assertion,
  })
  const par = await authorizedFetch(parEndpoint, 'POST', undefined, dpopPrivate, undefined, form)
  const parBody = await par.response.json()
  if (!par.response.ok || typeof parBody.request_uri !== 'string') throw new Error('par')
  const url = new URL(authorizationEndpoint)
  url.searchParams.set('client_id', 'https://auth.moonweaveai.org/oauth/feeds/bsky-client-metadata.json')
  url.searchParams.set('request_uri', parBody.request_uri)
  return { url: url.href, record: { kind: 'pending', verifier, dpopPrivate, tokenEndpoint, issuer, pds, subject: identity.did, account: handle, nonce: par.nonce } }
}

async function exchangeBluesky(code, env, pending) {
  if (!pending?.tokenEndpoint || !pending.dpopPrivate || !pending.verifier) throw new Error('pending')
  const assertion = await clientAssertion(env, pending.issuer)
  const form = new URLSearchParams({
    grant_type: 'authorization_code', code, redirect_uri: CALLBACK,
    client_id: 'https://auth.moonweaveai.org/oauth/feeds/bsky-client-metadata.json', code_verifier: pending.verifier,
    client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer', client_assertion: assertion,
  })
  const exchanged = await authorizedFetch(blueskyUrl(pending.tokenEndpoint), 'POST', undefined, pending.dpopPrivate, pending.nonce, form)
  const payload = await exchanged.response.json()
  requireOk(exchanged.response)
  if (typeof payload.access_token !== 'string' || payload.sub !== pending.subject || payload.token_type?.toLowerCase() !== 'dpop') throw new Error('Invalid Bluesky token response')
  return {
    kind: 'session', token: payload.access_token, account: pending.account,
    ...(typeof payload.refresh_token === 'string' && { refresh: payload.refresh_token }),
    ...(typeof payload.expires_in === 'number' && { expiresAt: Date.now() + payload.expires_in * 1000 }),
    extra: { dpopPrivate: pending.dpopPrivate, pds: pending.pds, tokenEndpoint: pending.tokenEndpoint,
      issuer: pending.issuer, subject: pending.subject, scope: blueskyFeedScope(payload.scope), nonce: exchanged.nonce },
  }
}

async function readBluesky(session, flow) {
  requireBlueskyFeedScope(session.extra?.scope, flow)
  const pds = session.extra?.pds && blueskyUrl(session.extra.pds)
  const privateJwk = session.extra?.dpopPrivate
  if (!pds || !privateJwk) throw new Response(null, { status: 401 })
  const get = (url, headers) => authorizedFetch(url, 'GET', session.token, privateJwk, session.extra?.pdsNonce, undefined, headers)
  if (flow === 'F2') return readBlueskyTimeline(pds, get)
  const listed = await get(`${pds}/xrpc/app.bsky.bookmark.getBookmarks?limit=30`)
  const body = await listed.response.json()
  requireOk(listed.response)
  if (!Array.isArray(body.bookmarks)) throw new Error('Invalid Bluesky bookmarks response')
  const bookmarks = Array.isArray(body.bookmarks) ? body.bookmarks : []
  const uris = bookmarks.map(bookmark => bookmark?.subject?.uri || bookmark?.uri).filter(uri => typeof uri === 'string').slice(0, 30)
  if (uris.length === 0) return { items: [], nonce: listed.nonce }
  const query = uris.map(uri => `uris=${encodeURIComponent(uri)}`).join('&')
  const posts = await upstream(`https://public.api.bsky.app/xrpc/app.bsky.feed.getPosts?${query}`)
  requireOk(posts)
  const postBody = await posts.json()
  const byUri = new Map((Array.isArray(postBody.posts) ? postBody.posts : []).map(post => [post.uri, post]))
  const items = uris.flatMap(uri => {
    const post = byUri.get(uri)
    const parts = uri.split('/')
    const rkey = parts.at(-1)
    const did = parts[2]
    const title = post?.record?.text || uri
    if (!rkey || !did) return []
    return [textItem(uri, title, `https://bsky.app/profile/${did}/post/${rkey}`, post?.indexedAt)]
  })
  return { items, nonce: listed.nonce }
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' } })
}

function page(message, status = 200) {
  return new Response(message, { status, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' } })
}

const blueskyClientMetadata = {
  client_id: 'https://auth.moonweaveai.org/oauth/feeds/bsky-client-metadata.json',
  application_type: 'web', client_name: 'Cantilune Feeds',
  grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], redirect_uris: [CALLBACK],
  scope: BLUESKY_FEED_SCOPE, token_endpoint_auth_method: 'private_key_jwt',
  token_endpoint_auth_signing_alg: 'ES256', dpop_bound_access_tokens: true,
  jwks: { keys: [{ kty: 'EC', crv: 'P-256', x: '8I74X1vwu-1rU4Jz-p5u2Y97QEc5lmVJhz17CbvfIoQ', y: 'aXVPzM2kRBiM2BAoN5lF-T4IfqnPkwCmlNh_nVVtvso', kid: '5b33cf5a-d6be-403d-8b82-34887ec234dd', alg: 'ES256', use: 'sig' }] },
}

const NO_STORE = { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' }
const OPERATIONS = new Map([
  ['/oauth/feeds/prepare', 'POST'], ['/oauth/feeds/start', 'POST'], ['/oauth/feeds/status', 'GET'],
  ['/oauth/feeds/disconnect', 'POST'], ['/oauth/feeds/read', 'POST'], ['/oauth/feeds/callback', 'GET'],
  ['/oauth/feeds/publisher', 'POST'], ['/oauth/feeds/claim', 'POST'], ['/oauth/feeds/complete', 'POST'], ['/oauth/feeds/search', 'POST'], ['/oauth/feeds/detail', 'POST'],
])

async function readBody(request) {
  const reader = request.body?.getReader()
  if (!reader) return undefined
  const decoder = new TextDecoder()
  let size = 0
  let body = ''
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) return JSON.parse(body + decoder.decode())
      size += value.byteLength
      if (size > 8_192) return undefined
      body += decoder.decode(value, { stream: true })
    }
  } catch {
    return undefined
  } finally {
    await reader.cancel()
  }
}

/** Serializes callbacks, refresh, and disconnect for one OAuth state across worker instances. */
export class FeedSession extends DurableObject {
  tail = Promise.resolve()

  async fetch(request) {
    const previous = this.tail
    let release
    this.tail = new Promise(resolve => { release = resolve })
    await previous
    try {
      return await this.operate(request)
    } catch (error) {
      const status = error instanceof Response ? error.status : 502
      const headers = new Headers(NO_STORE)
      const retry = error instanceof Response && error.headers.get('retry-after')
      if (retry) headers.set('retry-after', retry)
      if (new URL(request.url).pathname.endsWith('/callback')) {
        return page('Authorization could not be completed. Return to Cantilune to try again.', status)
      }
      return new Response(null, { status, headers })
    } finally {
      release()
    }
  }

  async alarm() {
    const record = await this.ctx.storage.get('record')
    if (record?.deadline && record.deadline <= Date.now()) await this.ctx.storage.delete('record')
  }

  async load(state) {
    const record = await this.ctx.storage.get('record')
    if (record) return record.deadline > Date.now() ? record : undefined
    // Move each active legacy session into its state object on first use.
    const legacy = await this.env.SESSIONS.get('session:' + state, 'json')
    if (legacy?.kind !== 'session') return undefined
    return this.save({ ...legacy, legacy: true }, SESSION_TTL)
  }

  async save(record, ttlSeconds) {
    const deadline = Date.now() + ttlSeconds * 1_000
    const stored = { ...record, deadline }
    await this.ctx.storage.setAlarm(deadline)
    await this.ctx.storage.put('record', stored)
    return stored
  }

  async operate(request) {
    const url = new URL(request.url)
    const operation = url.pathname.split('/').at(-1)
    const body = request.method === 'POST' ? await readBody(request) : undefined
    if (operation === 'publisher') {
      const selection = await publisherSelection(request, body, this.env)
      const items = await readPublisherSelection(selection, this.ctx.storage, this.env, upstream)
      await publisherSelection(request, body, this.env)
      return json({ items })
    }
    const state = body?.state ?? url.searchParams.get('state')
    const provider = typeof state === 'string' && providerOf(state)
    if (!provider) return json({ error: 'invalid-state' }, 400)
    const session = await this.load(state)
    if (operation !== 'callback' && session && !await verifyProof(session.proof, request)) {
      return json({ error: 'unknown-session' }, 404)
    }
    if (operation === 'prepare' || operation === 'start') {
      if (session) return json({ error: 'state-in-use' }, 409)
      const proof = presentedProof(request)
      const relay = provider.id === 'mastodon'
      const dynamic = ['mcp', 'ebay', 'pleroma', 'plurk', 'aliexpress', 'vk', 'nextdoor', 'media'].includes(provider.exchange)
      if (!proof || (!relay && !dynamic && !SECRET.test(body?.verifier ?? ''))) return json({ error: 'invalid-request' }, 400)
      if ((provider.clientIdBinding && (!this.env[provider.clientIdBinding] || provider.secret && !this.env[provider.secret]))
        || (provider.id === 'eventbrite' && this.env.FEED_EVENTBRITE_APPROVED !== 'true')
        || (provider.id === 'discord' && (typeof this.env.DISCORD_BOT_TOKEN !== 'string' || !this.env.DISCORD_BOT_TOKEN
          || this.env.DISCORD_MESSAGE_CONTENT_ENABLED !== 'true'))) {
        return json({ error: 'issuer-unavailable' }, 503)
      }
      const binding = Array.from(await proofHash(proof))
      if (operation === 'start') {
        if (!dynamic && provider.id !== 'bluesky') return json({ error: 'invalid-request' }, 400)
        const loopback = provider.id === 'feishu'
        const port = body?.redirectPort
        if (loopback && (typeof port !== 'string' || !/^[1-9][0-9]{0,4}$/.test(port) || Number(port) > 65535)) {
          return json({ error: 'invalid-request' }, 400)
        }
        const callback = loopback ? `http://127.0.0.1:${port}/oauth/callback` : CALLBACK
        let started
        switch (provider.exchange) {
          case 'pleroma': started = await startPleromaConsent(body.site, state, new URL(CALLBACK).origin, upstream); break
          case 'ebay': started = startEbayConsent(state, this.env); break
          case 'plurk': started = await startPlurkConsent(state, callback, this.env, upstream); break
          case 'aliexpress': started = startAliExpressSellerConsent(state, callback, this.env); break
          case 'vk': started = await startVkConsent(state, callback, this.env); break
          case 'nextdoor': started = startNextdoorConsent(state, callback, this.env); break
          case 'media': started = await startMediaConsent(provider.id, state, callback, this.env); break
          case 'mcp': started = await startMcpConsent(provider.id, state, callback, upstream); break
          default: started = await startBluesky(this.env, state, body.handle, body.verifier)
        }
        await this.save({ ...started.record, proof: binding, ...(loopback && { callback }) }, PENDING_TTL)
        return json({ url: started.url, proofRequired: true })
      }
      if (relay) {
        await this.save({ kind: 'pending-relay', proof: binding }, PENDING_TTL)
        return json({ ok: true, proofRequired: true })
      }
      if (provider.id === 'bluesky' || dynamic) return json({ error: 'invalid-request' }, 400)
      await this.save({ kind: 'pending', verifier: body.verifier, proof: binding }, PENDING_TTL)
      return json({ ok: true, proofRequired: true, clientId: this.env[provider.clientIdBinding] })
    }
    if (operation === 'complete') {
      if (provider.id !== 'feishu' || session?.kind !== 'pending' || !session.proof || !session.callback) {
        return json({ error: 'authorization-expired' }, 410)
      }
      if (body.denied === 'true') {
        await this.save({ kind: 'denied', proof: session.proof }, PENDING_TTL)
        return json({ error: 'consent-denied' }, 403)
      }
      if (typeof body.code !== 'string' || !body.code || body.code.length > 4096) return json({ error: 'invalid-request' }, 400)
      try {
        const connected = await exchangeMcpConsent(provider.id, state, session.callback, body.code, session, upstream)
        await assertFeishuTools(connected.token, upstream)
        await this.save({ ...connected, proof: session.proof }, SESSION_TTL)
        return json({ ok: true })
      } catch (error) {
        const status = error instanceof Response && [403, 429].includes(error.status) ? error.status : 410
        await this.save({ kind: 'failed', proof: session.proof, status }, PENDING_TTL)
        throw new Response(null, { status })
      }
    }
    if (operation === 'callback') {
      if (provider.id === 'feishu') return page('Return to Cantilune on the device that started authorization.', 400)
      if (session?.kind !== 'pending' && session?.kind !== 'pending-relay') return page('This authorization attempt expired. Start again in Cantilune.', 410)
      if (provider.id === 'pleroma' && !matchesPleromaCallback(url, session)) return page('Unexpected authorization issuer.', 400)
      const issuers = url.searchParams.getAll('iss')
      if ((provider.id === 'discord' && (issuers.length !== 1 || issuers[0] !== 'https://discord.com'))
        || (provider.id !== 'discord' && issuers.includes('https://discord.com'))) {
        return page('Unexpected authorization issuer.', 400)
      }
      const code = url.searchParams.get(provider.id === 'plurk' ? 'oauth_verifier' : 'code')
      if (url.searchParams.has('error')) {
        await this.save({ kind: 'denied', proof: session.proof }, PENDING_TTL)
        return page('Authorization was declined. Return to Cantilune.', 403)
      }
      if (!code || code.length > 4_096) return page('The authorization code is missing.', 400)
      if (session.kind === 'pending-relay') {
        await this.save({ kind: 'callback-code', proof: session.proof, code }, 120)
        return page('Return to Cantilune to complete the authorization.')
      }
      if (provider.id === 'bluesky' && url.searchParams.get('iss') !== session.issuer) return page('Unexpected authorization issuer.', 400)
      const callbackIssuer = url.searchParams.get('iss')
      if ((provider.id === 'roboflow' && callbackIssuer !== 'https://app.roboflow.com')
        || (provider.id === 'blockworks' && (issuers.length > 1 || (callbackIssuer !== null && callbackIssuer !== 'https://mcp.blockworks.com')))
        || (provider.id === 'clickup' && callbackIssuer !== null && callbackIssuer !== 'https://mcp.clickup.com')) {
        return page('Unexpected authorization issuer.', 400)
      }
      try {
        let connected
        switch (provider.exchange) {
          case 'pleroma': connected = await exchangePleromaConsent(code, session, upstream); break
          case 'ebay': connected = await exchangeEbayConsent(code, this.env, upstream); break
          case 'plurk': connected = await exchangePlurkConsent(url, session, this.env, upstream); break
          case 'aliexpress': connected = await exchangeAliExpressSellerConsent(code, this.env, upstream); break
          case 'vk': connected = await exchangeVkConsent(code, url, session, this.env, upstream); break
          case 'nextdoor': connected = await exchangeNextdoorConsent(code, url, session, this.env, upstream); break
          case 'media': connected = await exchangeMediaConsent(provider.id, code, session, this.env, upstream, callbackIssuer); break
          case 'mcp': connected = await exchangeMcpConsent(provider.id, state, CALLBACK, code, session, upstream); break
          default: connected = await exchange(provider, code, this.env, session)
        }
        if (provider.id === 'stocktwits') await assertStocktwitsTools(connected.token, upstream)
        if (provider.id === 'roboflow') await assertRoboflowSearch(connected.token, upstream)
        if (provider.id === 'clickup') await assertClickupTools(connected.token, upstream)
        if (provider.id === 'confluence') await assertConfluenceTools(connected.token, upstream)
        await this.save({ ...connected, proof: session.proof }, SESSION_TTL)
      } catch (error) {
        const status = error instanceof Response && [403, 429].includes(error.status) ? error.status : 410
        await this.save({ kind: 'failed', proof: session.proof, status }, PENDING_TTL)
        throw new Response(null, { status })
      }
      return page('Cantilune Feeds connected. Return to the app to finish.')
    }
    if (operation === 'claim') {
      if (provider.id !== 'mastodon') return json({ error: 'invalid-request' }, 400)
      if (session?.kind === 'pending-relay') return json({ pending: true }, 202)
      if (session?.kind === 'denied') return json({ error: 'consent-denied' }, 403)
      if (session?.kind !== 'callback-code') return json({ error: 'authorization-expired' }, 410)
      await this.save({ kind: 'consumed', proof: session.proof }, PENDING_TTL)
      return json({ code: session.code })
    }
    if (operation === 'disconnect') {
      if (!session) return new Response(null, { status: 204, headers: NO_STORE })
      if (session.kind === 'session' && body?.retireOnly !== 'true') await revokeSession(provider, session, this.env)
      // A tombstone blocks old KV state from being re-imported even when KV deletion propagates slowly.
      await this.save({ kind: 'disconnected', proof: session.proof, legacy: session.legacy }, SESSION_TTL)
      if (session.legacy) await this.env.SESSIONS.delete('session:' + state)
      return new Response(null, { status: 204, headers: NO_STORE })
    }
    if (operation === 'status') {
      if (session?.kind === 'pending') return json({ account: null }, 202)
      if (session?.kind === 'denied') return json({ error: 'consent-denied' }, 403)
      if (session?.kind === 'failed') return json({ error: 'callback-failed' }, session.status)
      if (!session) return json({ error: 'authorization-expired' }, 410)
      return session?.kind === 'session' ? json({ account: session.account }) : json({ account: null }, 404)
    }
    if (session?.kind !== 'session') return json({ error: 'reconnect-required' }, 410)
    const { flow, resource, source } = body
    if (provider.id === 'blockworks') requireResource(operation === 'detail')
    const workspaceSource = operation === 'read' ? resolveWorkspaceRead(provider.id, flow, resource, source) : undefined
    if (operation === 'read' && !workspaceSource && source !== undefined) requireResource(source === provider.id)
    let roboflow
    if (operation === 'read' && provider.id === 'roboflow') {
      roboflow = (flow === 'F2' || flow === 'F5') && roboflowProjectSelector(resource)
      requireResource(roboflow)
    }
    const ebay = operation === 'read' && provider.id === 'ebay'
    if (ebay) requireResource(flow === 'F5' ? ebaySellerSelector(resource) : (flow === 'F2' || flow === 'F6') && resource === undefined)
    const wordpress = operation === 'read' && provider.id === 'wordpress'
    if (wordpress) requireResource(flow === 'F2' && resource === 'reader')
    const eventbrite = provider.id === 'eventbrite' ? eventbriteSelector(operation === 'detail' ? 'F5' : flow, resource) : undefined
    if (provider.id === 'eventbrite' && (operation === 'read' || operation === 'detail')) {
      requireResource(eventbrite)
      if (this.env.FEED_EVENTBRITE_APPROVED !== 'true') throw new Response(null, { status: 503 })
    }
    const aliExpress = operation === 'read' && provider.id === 'aliexpress'
    const sellerStore = aliExpress && flow === 'F5' && typeof resource === 'string' ? aliExpressSellerSelector(resource) : undefined
    if (aliExpress) {
      requireResource(sellerStore)
      if (sellerStore !== session.account) throw new Response(null, { status: 403 })
    }
    const vk = operation === 'read' && provider.id === 'vk'
    if (vk) requireResource(vkSelector(flow, resource))
    const nextdoor = operation === 'read' && provider.id === 'nextdoor'
    if (nextdoor) {
      requireResource(flow === 'F5' && typeof resource === 'string')
      if (!nextdoorOwnSelection(resource, session.account)) throw new Response(null, { status: 403 })
    }
    const media = provider.exchange === 'media'
    if (media) {
      assertMediaEnabled(provider.id, this.env)
      if (operation === 'read') mediaSelector(provider.id, flow, resource)
    }
    if (operation === 'read' && provider.id === 'pleroma') requireResource(flow === 'F2' && resource === undefined)
    const plurk = operation === 'read' && provider.id === 'plurk'
    if (plurk) requireResource(flow === 'F2' && resource === undefined)
    if (operation === 'read' && provider.id === 'bluesky') {
      requireResource((flow === 'F2' || flow === 'F6') && resource === undefined)
      requireBlueskyFeedScope(session.extra?.scope, flow)
    }
    const confluenceFlow = provider.id === 'confluence' && (operation === 'search' ? 'F2' : operation === 'read' ? flow : undefined)
    const confluence = confluenceFlow ? confluenceSelector(confluenceFlow, resource) : undefined
    const feishu = operation === 'read' && provider.id === 'feishu' ? feishuSelector(flow, resource) : undefined
    if (feishu && flow === 'F2' && session.extra?.documentAccess !== true) throw new Response(null, { status: 401 })
    const discord = operation === 'read' && provider.id === 'discord' ? discordSelector(flow, resource) : undefined
    if (operation === 'read' && provider.id === 'discord') requireResource(discord)
    const clickup = operation === 'read' && provider.id === 'clickup' ? clickupSelector(flow, resource) : undefined
    const native = operation === 'search' || operation === 'detail'
      ? { source: nativeSource(provider.id, source, operation), value: nativeValue(operation, body) }
      : undefined
    if (native?.source === 'ebay') requireResource(ebaySellerSelector(resource))
    const refreshed = await refreshSession(provider, session, this.env)
    if (refreshed !== session) await this.save({ ...refreshed, proof: session.proof, legacy: session.legacy }, SESSION_TTL)
    if (roboflow) return json({ items: await readRoboflowProjectVersions(roboflow, refreshed.token, upstream) })
    if (native?.source === 'blockworks') return json({ items: await readBlockworksReport(resource, native.value, refreshed.token, upstream) })
    if (ebay) return json({ items: flow === 'F5' ? await readEbaySellerListings(resource, this.env, upstream)
      : await readEbayFeed(flow, refreshed.token, upstream) })
    if (native?.source === 'ebay') return json({ items: await readEbaySellerDetail(resource, native.value, this.env, upstream) })
    if (wordpress) return json({ items: await readWordPressFollowing(refreshed.token, upstream) })
    if (plurk) return json({ items: await readPlurkFollowing(refreshed, this.env, upstream) })
    if (eventbrite) return json({ items: native ? await readEventbriteDetail(eventbrite, native.value, refreshed.token, upstream)
      : await readEventbriteEvents(eventbrite, refreshed.token, upstream) })
    if (sellerStore) return json({ items: await readAliExpressSellerFeed(sellerStore, refreshed, this.env, upstream) })
    if (vk) return json({ items: await readVkFeed(flow, resource, refreshed, this.env, upstream) })
    if (nextdoor) return json({ items: await readNextdoorOwnPosts(refreshed, this.env, upstream) })
    if (media) return json({ items: native
      ? await readNativeMedia(provider.id, operation, native.value, refreshed, upstream)
      : await readMediaFeed(provider.id, flow, resource, refreshed, upstream) })
    if (operation === 'read' && provider.id === 'pleroma') return json({ items: await readPleromaHome(refreshed, upstream) })
    if (confluence) return json({ items: await readConfluence(confluenceFlow, confluence, refreshed.token, upstream, native?.value) })
    if (feishu) return json({ items: flow === 'F2' ? await readFeishuDocument(feishu.document, refreshed.token, upstream)
      : await readFeishuComments(feishu, refreshed.token, upstream) })
    if (discord) return json({ items: await readDiscordFeed(flow, discord, refreshed.token, this.env, upstream) })
    if (clickup) return json({ items: await readClickup(flow, clickup, refreshed.token, upstream) })
    if (native) return json({ items: await readNativeFeed(provider.id, native.source, operation, native.value, refreshed.token) })
    if (workspaceSource) {
      return json({ items: await readWorkspaceFeed(workspaceSource, flow, resource, refreshed.token, upstream) })
    }
    if (provider.id === 'stocktwits') {
      requireResource(flow === 'F4')
      try {
        return json({ items: await readStocktwitsTrending(refreshed.token, upstream) })
      } catch (error) {
        if (!(error instanceof Response) || error.status !== 401 || refreshed !== session || !session.refresh) throw error
        const next = await refreshMcpGrant(provider.id, session, upstream)
        await this.save({ ...next, proof: session.proof }, SESSION_TTL)
        return json({ items: await readStocktwitsTrending(next.token, upstream) })
      }
    }
    if (provider.id === 'bluesky') {
      const read = await readBluesky(refreshed, flow)
      if (read.nonce && read.nonce !== refreshed.extra?.pdsNonce) {
        await this.save({ ...refreshed, proof: session.proof, legacy: session.legacy, extra: { ...refreshed.extra, pdsNonce: read.nonce } }, SESSION_TTL)
      }
      return json({ items: read.items })
    }
    return json({ items: await readFeed(provider.id, flow, refreshed.token, resource, this.env) })
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    if (request.method === 'GET' && url.pathname === '/oauth/feeds/bsky-client-metadata.json') return json(blueskyClientMetadata)
    if (request.method === 'GET' && url.pathname === '/oauth/feeds/applemusic/device') return appleMusicDevicePage(request, env)
    if (request.method === 'GET' && url.pathname === '/') return page('Cantilune Feeds authorization broker')
    const pleromaCallback = isPleromaCallback(url.pathname)
    if ((pleromaCallback ? 'GET' : OPERATIONS.get(url.pathname)) !== request.method) return page('Unknown Feed authorization operation.', 404)
    const body = request.method === 'POST' ? await readBody(request) : undefined
    if (url.pathname === '/oauth/feeds/publisher') {
      try {
        const selection = await publisherSelection(request, body, env)
        const id = env.FEED_SESSIONS.idFromName(`publisher:${selection.id}`)
        return await env.FEED_SESSIONS.get(id).fetch(new Request(url, {
          method: 'POST', headers: request.headers, body: JSON.stringify(body),
        }))
      } catch (error) {
        return new Response(null, { status: error instanceof Response ? error.status : 502, headers: NO_STORE })
      }
    }
    const state = body?.state ?? url.searchParams.get('state')
    if (typeof state !== 'string' || !providerOf(state)) return json({ error: 'invalid-state' }, 400)
    if (pleromaCallback && providerOf(state).id !== 'pleroma') return json({ error: 'invalid-state' }, 400)
    const target = env.FEED_SESSIONS.get(env.FEED_SESSIONS.idFromName(state))
    return target.fetch(new Request(url, {
      method: request.method,
      headers: request.headers,
      ...(body && { body: JSON.stringify(body) }),
    }))
  },
}
