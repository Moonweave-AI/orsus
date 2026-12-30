/**
 * HTTPS sign-in host for Google and GitHub.
 * Client secrets stay here; the desktop receives a short-lived ticket on its loopback callback.
 */
import { randomUUID } from '@moonweaveai/orsus-util-crypto'

import { providerAuthorizationUrl } from './authorize-url.ts'
import { handleCoordinationRequest, issueHubToken, upsertHubOAuthUser, type HubAuthProvider } from './coordination-hub.ts'
import { newResetCode, resetDigest, resetPolicy, sendResetMail } from './password-recovery.ts'
import { httpsPicture, usableEmail } from './profile-fields.ts'

const FLOW_MS = 600_000
const TICKET_MS = 120_000
const PASSWORD_ITERATIONS = 100_000
const CREATE_USERS = 'CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL, salt TEXT NOT NULL, hash TEXT NOT NULL, handle TEXT, avatar_url TEXT, providers_json TEXT, updated_at INTEGER)'
const INSERT_USER = 'INSERT INTO users (id, email, name, salt, hash, handle, avatar_url, providers_json, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
const SELECT_USER = 'SELECT id, email, name, salt, hash, handle, avatar_url, providers_json FROM users WHERE email = ?'
const STATE = /^[A-Za-z0-9_-]{16,128}$/
const CANCELLED = 'Sign-in was cancelled. Return to Orsus and try again.\n登录已取消。请回到 Orsus 再试一次。'

/** One prepared statement against the email-account database. */
export interface AuthBrokerStatement {
  /** @param values - bound SQL parameters. @returns the same statement. */
  bind(...values: (string | number)[]): AuthBrokerStatement
  /** @returns the first row, or null when none match. */
  first<T>(): Promise<T | null>
  /** @returns all matching rows when supported by the database driver. */
  all?(): Promise<{ readonly results: readonly unknown[] }>
  /** @returns the write result. */
  run(): Promise<unknown>
}

/** Database that stores email accounts. Cloudflare D1 satisfies this. */
export interface AuthBrokerDatabase {
  /** @param query - SQL statement. @returns a statement ready to bind. */
  prepare(query: string): AuthBrokerStatement
}

/** Worker variables. PUBLIC_ORIGIN is the registered HTTPS origin; the other values are secret. */
export interface AuthBrokerEnv {
  PUBLIC_ORIGIN: string
  GOOGLE_CLIENT_ID: string
  GOOGLE_CLIENT_SECRET: string
  GITHUB_CLIENT_ID: string
  GITHUB_CLIENT_SECRET: string
  TICKET_KEY: string
  /** Allow plain HTTP PUBLIC_ORIGIN for self-hosted LAN/loopback/Tailscale deployments. */
  allowHttpOrigin?: boolean
  /** Email-account database. Absent disables email registration and password sign-in. */
  DB?: AuthBrokerDatabase
  /** Transactional email API key and verified From address for recovery. */
  RESET_EMAIL_API_KEY?: string
  RESET_EMAIL_FROM?: string
}

/** Email account the broker stored or accepted. */
export interface BrokerEmailAccount {
  readonly id: string
  readonly email: string
  readonly name: string
  readonly handle?: string
  readonly avatarUrl?: string | null
  readonly providers?: readonly HubAuthProvider[]
  readonly hubToken?: string
}

/** Identity the desktop asked the broker to prove. */
export interface BrokerIdentity {
  readonly provider: 'google' | 'github'
  readonly subject: string
  readonly email: string
  readonly name: string
  /** Provider picture URL. Absent when the provider did not send one. */
  readonly picture?: string
  /** Account handle (such as GitHub login or email local-part) when available. */
  readonly handle?: string
  /** Linked authentication providers reported by the Coordination Hub. */
  readonly providers?: readonly HubAuthProvider[]
  /** Stable Coordination Hub user identifier when returned. */
  readonly userId?: string
  /** Signed Coordination Hub bearer token for Space sync. */
  readonly hubToken?: string
}

interface Flow {
  kind: 'flow'
  provider: 'google' | 'github'
  desktopState: string
  returnOrigin: string
  verifier: string
  exp: number
}

interface Ticket extends BrokerIdentity {
  kind: 'ticket'
  state: string
  exp: number
}

/**
 * Answer one request to the public sign-in host.
 * @param request - incoming request.
 * @param env - deployment variables.
 * @param now - milliseconds since the epoch.
 * @returns the broker response.
 */
export async function handleAuthRequest(request: Request, env: AuthBrokerEnv, now = Date.now()): Promise<Response> {
  const origin = brokerOrigin(env.PUBLIC_ORIGIN, env.allowHttpOrigin === true)
  if (origin === undefined || env.TICKET_KEY === '') return text('Auth broker is not configured', 500)
  const url = new URL(request.url)
  if (url.origin !== origin) return text('Bad request', 400)
  if (request.method === 'GET' && url.pathname === '/') return text('Orsus', 200)
  const hubResponse = await handleCoordinationRequest(request, url, env, now)
  if (hubResponse !== null) return hubResponse
  if (request.method === 'POST' && (url.pathname === '/email/request-reset' || url.pathname === '/email/reset')) {
    return recoverEmail(request, env, url.pathname === '/email/request-reset', now)
  }
  if (request.method === 'GET' && url.pathname === '/oauth/start') return start(url, env, origin, now)
  if (request.method === 'GET' && url.pathname === '/oauth/callback') return callback(request, url, env, origin, now)
  if (request.method === 'POST' && url.pathname === '/oauth/redeem') return redeem(request, env, now)
  if (request.method === 'POST' && url.pathname === '/email/register') return emailAccount(request, env, 'register', now)
  if (request.method === 'POST' && url.pathname === '/email/login') return emailAccount(request, env, 'login', now)
  return text('Not found', 404)
}

/**
 * Register or sign in an email account on the broker.
 * @param origin - configured authBrokerOrigin.
 * @param action - create an account or enter an existing one.
 * @param email - address the person typed.
 * @param password - secret they typed or chose.
 * @param signal - cancellation and deadline.
 * @returns the stored account.
 */
export async function brokerEmailAccount(origin: string, action: 'register' | 'login', email: string, password: string, signal: AbortSignal): Promise<BrokerEmailAccount> {
  let response: Response
  try {
    response = await fetch(new URL(action === 'register' ? '/email/register' : '/email/login', origin), {
      method: 'POST', redirect: 'error', signal,
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ email, password }),
    })
  } catch { throw new Error('oauth: email') }
  if (response.status === 500) throw new Error('oauth: storage')
  if (!response.ok) throw new Error('oauth: email')
  let payload: unknown
  try { payload = await response.json() } catch { throw new Error('oauth: email') }
  const account = emailAccountRecord(payload)
  if (account === undefined) throw new Error('oauth: email')
  return account
}

/**
 * Redeem a ticket the broker redirected to the desktop.
 * @param origin - configured authBrokerOrigin.
 * @param ticket - one-time ticket from the loopback callback.
 * @param state - this attempt's state.
 * @param signal - cancellation and deadline.
 * @returns the proved identity.
 */
export async function redeemBrokerTicket(origin: string, ticket: string, state: string, signal: AbortSignal): Promise<BrokerIdentity> {
  const session = await redeemBrokerSession(origin, ticket, state, signal)
  return {
    provider: session.provider, subject: session.subject, email: session.email, name: session.name,
    ...(session.picture === undefined ? {} : { picture: session.picture }),
  }
}

/**
 * Redeem a broker OAuth ticket and retain Coordination Hub profile and bearer session fields.
 * @param origin - configured Coordination Hub or authBrokerOrigin.
 * @param ticket - one-time ticket from the loopback callback.
 * @param state - this attempt's state.
 * @param signal - cancellation and deadline.
 * @returns proved identity with optional handle, providers, userId, and signed hubToken.
 */
export async function redeemBrokerSession(origin: string, ticket: string, state: string, signal: AbortSignal): Promise<BrokerIdentity> {
  let response: Response
  try {
    response = await fetch(new URL('/oauth/redeem', origin), {
      method: 'POST', redirect: 'error', signal,
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ ticket }),
    })
  } catch { throw new Error('oauth: ticket') }
  if (!response.ok) throw new Error('oauth: ticket')
  let payload: unknown
  try { payload = await response.json() } catch { throw new Error('oauth: ticket') }
  const identity = brokerIdentity(payload)
  if (identity === undefined || !sameString(identity.state, state)) throw new Error('oauth: ticket')
  return {
    provider: identity.provider, subject: identity.subject, email: identity.email, name: identity.name,
    ...(identity.picture === undefined ? {} : { picture: identity.picture }),
    ...(identity.handle === undefined ? {} : { handle: identity.handle }),
    ...(identity.providers === undefined ? {} : { providers: identity.providers }),
    ...(identity.userId === undefined ? {} : { userId: identity.userId }),
    ...(identity.hubToken === undefined ? {} : { hubToken: identity.hubToken }),
  }
}

/** Worker entry. Cloudflare calls `fetch`. */
const worker = {
  /**
   * @param request - incoming request.
   * @param env - deployment variables.
   * @returns the broker response.
   */
  fetch(request: Request, env: AuthBrokerEnv): Promise<Response> {
    return handleAuthRequest(request, env)
  },
}
export default worker

/**
 * Encrypt a JSON value with the deployment ticket key.
 * @param secret - ticket key.
 * @param payload - JSON value.
 * @returns base64url ciphertext.
 */
export async function sealJson(secret: string, payload: unknown): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const encoded = new TextEncoder().encode(JSON.stringify(payload))
  const box = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await aesKey(secret), encoded))
  const out = new Uint8Array(iv.length + box.length)
  out.set(iv, 0)
  out.set(box, iv.length)
  return bytesToBase64Url(out)
}

/**
 * Decrypt a value sealed by sealJson.
 * @param secret - ticket key.
 * @param sealed - base64url ciphertext.
 * @returns the JSON value, or undefined when the ciphertext is not authentic.
 */
export async function openJson(secret: string, sealed: string): Promise<unknown> {
  const bytes = base64UrlToBytes(sealed)
  if (bytes === undefined || bytes.length < 12 + 16) return undefined
  try {
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: copyBytes(bytes.subarray(0, 12)) }, await aesKey(secret), copyBytes(bytes.subarray(12)))
    const payload: unknown = JSON.parse(new TextDecoder().decode(plain))
    return payload
  } catch {
    return undefined
  }
}

async function start(url: URL, env: AuthBrokerEnv, origin: string, now: number): Promise<Response> {
  const provider = providerOf(single(url, 'provider'))
  const desktopState = oauthState(single(url, 'state'))
  const returnOrigin = loopbackOrigin(single(url, 'return_origin'))
  const oauth = provider === undefined ? undefined : clientOf(env, provider)
  if (provider === undefined || desktopState === undefined || returnOrigin === undefined || oauth === undefined) return text('Bad request', 400)
  const verifier = bytesToBase64Url(crypto.getRandomValues(new Uint8Array(32)))
  const challenge = bytesToBase64Url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))))
  const flow: Flow = { kind: 'flow', provider, desktopState, returnOrigin, verifier, exp: now + FLOW_MS }
  const location = providerAuthorizationUrl(provider, oauth.id, `${origin}/oauth/callback`, await sealJson(env.TICKET_KEY, flow), challenge)
  return redirect(location)
}

async function callback(request: Request, url: URL, env: AuthBrokerEnv, origin: string, now: number): Promise<Response> {
  if (url.searchParams.getAll('error').length > 1) return text('Bad request', 400)
  const error = oneParam(request.url, url, 'error')
  const code = oneParam(request.url, url, 'code')
  const state = oneParam(request.url, url, 'state')
  if (error !== undefined && error !== 'access_denied') return text(CANCELLED, 400)
  if (state === undefined) return text('Sign-in failed: code', 400)
  if (error === undefined && code === undefined) return text('Sign-in failed: code', 400)
  const flow = parseFlow(await openJson(env.TICKET_KEY, state))
  if (flow === undefined || flow.exp < now) return text('Sign-in failed: state', 400)
  const next = new URL('/oauth/callback', flow.returnOrigin)
  next.searchParams.set('state', flow.desktopState)
  if (error === 'access_denied') {
    if (url.searchParams.has('code')) return text('Bad request', 400)
    next.searchParams.set('error', error)
    return redirect(next.href)
  }
  if (code === undefined) return text('Bad request', 400)
  const oauth = clientOf(env, flow.provider)
  if (oauth === undefined) return text('Sign-in failed: client', 400)
  let identity: Pick<BrokerIdentity, 'subject' | 'email' | 'name' | 'picture' | 'handle'>
  try { identity = await identityOf(flow.provider, oauth, `${origin}/oauth/callback`, code, flow.verifier) }
  catch (error) { return text(signInFailure(error, code.length), 400) }
  const ticket: Ticket = { kind: 'ticket', ...identity, provider: flow.provider, state: flow.desktopState, exp: now + TICKET_MS }
  next.searchParams.set('code', await sealJson(env.TICKET_KEY, ticket))
  return redirect(next.href)
}

async function redeem(request: Request, env: AuthBrokerEnv, now: number): Promise<Response> {
  const body = await request.text()
  if (body.length > 4_000) return text('Bad request', 400)
  let parsed: unknown
  try { parsed = JSON.parse(body) } catch { return text('Bad request', 400) }
  const ticket = stringField(parsed, 'ticket')
  if (ticket === undefined) return text('Bad request', 400)
  const identity = parseTicket(await openJson(env.TICKET_KEY, ticket), now)
  if (identity === undefined) return text('Bad request', 400)
  const fallbackHandle = identity.handle ?? emailLocalPart(identity.email)
  let userId = `${identity.provider}:${identity.subject}`
  let handle = fallbackHandle
  let providers: readonly HubAuthProvider[] = [identity.provider]
  let avatarUrl = identity.picture
  if (env.DB !== undefined) {
    try {
      const stored = await upsertHubOAuthUser(env.DB, {
        provider: identity.provider,
        subject: identity.subject,
        email: identity.email,
        name: identity.name,
        handle: fallbackHandle,
        ...(identity.picture === undefined ? {} : { avatarUrl: identity.picture }),
      }, now)
      userId = stored.userId
      handle = stored.handle ?? fallbackHandle
      providers = stored.providers
      avatarUrl = stored.avatarUrl ?? identity.picture
    } catch {
      // Keep stateless OAuth redemption working even if DB enrichment fails.
    }
  }
  const hubToken = await issueHubToken(env.TICKET_KEY, userId, identity.email, now)
  return json({
    provider: identity.provider, subject: identity.subject, email: identity.email, name: identity.name, state: identity.state,
    handle, providers, userId, hubToken,
    ...(avatarUrl === undefined ? {} : { picture: avatarUrl, avatarUrl }),
  })
}

async function identityOf(provider: 'google' | 'github', client: { id: string; secret: string }, redirectUri: string, code: string, verifier: string): Promise<Pick<BrokerIdentity, 'subject' | 'email' | 'name' | 'picture' | 'handle'>> {
  if (provider === 'google') return googleIdentity(client, redirectUri, code, verifier)
  return githubIdentity(client, redirectUri, code, verifier)
}

async function googleIdentity(client: { id: string; secret: string }, redirectUri: string, code: string, verifier: string): Promise<Pick<BrokerIdentity, 'subject' | 'email' | 'name' | 'picture' | 'handle'>> {
  const body = new URLSearchParams({
    code, client_id: client.id, client_secret: client.secret, redirect_uri: redirectUri,
    grant_type: 'authorization_code', code_verifier: verifier,
  })
  const token = await postForm('https://oauth2.googleapis.com/token', body)
  const idToken = stringField(token, 'id_token')
  const fromToken = idToken === undefined ? undefined : googleIdProfile(idToken, client.id)
  if (fromToken !== undefined) return fromToken
  const access = stringField(token, 'access_token')
  if (access === undefined) throw new Error('oauth: token')
  const profile = await getJson('https://openidconnect.googleapis.com/v1/userinfo', access)
  return googleProfile(profile)
}

function googleIdProfile(token: string, clientId: string): Pick<BrokerIdentity, 'subject' | 'email' | 'name' | 'picture' | 'handle'> | undefined {
  const profile = jwtPayload(token)
  if (!isRecord(profile)) return undefined
  const audience = profile.aud === clientId || (Array.isArray(profile.aud) && profile.aud.includes(clientId))
  if (!audience || (profile.iss !== 'https://accounts.google.com' && profile.iss !== 'accounts.google.com')) return undefined
  try { return googleProfile(profile) }
  catch { return undefined }
}

function googleProfile(profile: unknown): Pick<BrokerIdentity, 'subject' | 'email' | 'name' | 'picture' | 'handle'> {
  const subject = stringField(profile, 'sub')
  const email = usableEmail(stringField(profile, 'email'))
  if (subject === undefined || subject.length > 512 || email === undefined || booleanField(profile, 'email_verified') === false) throw new Error('oauth: email')
  return { subject, email, name: (stringField(profile, 'name') ?? '').slice(0, 200), handle: emailLocalPart(email), ...pictureOf(profile) }
}

async function githubIdentity(client: { id: string; secret: string }, redirectUri: string, code: string, verifier: string): Promise<Pick<BrokerIdentity, 'subject' | 'email' | 'name' | 'picture' | 'handle'>> {
  const body = new URLSearchParams({
    code, client_id: client.id, client_secret: client.secret, redirect_uri: redirectUri, code_verifier: verifier,
  })
  const token = stringField(await postForm('https://github.com/login/oauth/access_token', body), 'access_token')
  if (token === undefined) throw new Error('oauth: token')
  const profile = await getJson('https://api.github.com/user', token)
  const subject = githubId(profile)
  const login = stringField(profile, 'login')
  if (subject === undefined || login === undefined) throw new Error('oauth: profile')
  const email = usableEmail(stringField(profile, 'email')) ?? await githubPrimaryEmail(token)
  return { subject, email, name: (stringField(profile, 'name') ?? login).slice(0, 200), handle: login.slice(0, 64), ...pictureOf(profile, 'avatar_url') }
}

async function githubPrimaryEmail(token: string): Promise<string> {
  const response = await edgeFetch('https://api.github.com/user/emails', {
    headers: { accept: 'application/json', authorization: `Bearer ${token}`, 'user-agent': 'orsus' },
  })
  if (!response.ok) throw new Error('oauth: profile')
  const payload: unknown = await response.json()
  if (!Array.isArray(payload)) throw new Error('oauth: email')
  let fallback: string | undefined
  for (const item of payload) {
    const email = usableEmail(stringField(item, 'email'))
    if (email === undefined || booleanField(item, 'verified') !== true) continue
    if (booleanField(item, 'primary') === true) return email
    fallback ??= email
  }
  if (fallback === undefined) throw new Error('oauth: email')
  return fallback
}

async function postForm(url: string, body: URLSearchParams): Promise<unknown> {
  const response = await edgeFetch(url, {
    method: 'POST', body: body.toString(),
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
  })
  let payload: unknown
  try { payload = await response.json() }
  catch { payload = undefined }
  const error = providerError(payload)
  if (!response.ok || error !== undefined) throw new Error(error === undefined ? 'oauth: token' : `oauth: ${error}`)
  return payload
}

async function getJson(url: string, token: string): Promise<unknown> {
  const response = await edgeFetch(url, {
    headers: { accept: 'application/json', authorization: `Bearer ${token}`, 'user-agent': 'orsus' },
  })
  if (!response.ok) throw new Error('oauth: profile')
  const payload: unknown = await response.json()
  return payload
}

/** Workers reject `redirect: 'error'` before the request is sent. A string body keeps the form content type. */
function edgeFetch(url: string, init: RequestInit): Promise<Response> {
  return fetch(url, { ...init, redirect: 'manual' })
}

function clientOf(env: AuthBrokerEnv, provider: 'google' | 'github'): { id: string; secret: string } | undefined {
  const id = provider === 'google' ? env.GOOGLE_CLIENT_ID : env.GITHUB_CLIENT_ID
  const secret = provider === 'google' ? env.GOOGLE_CLIENT_SECRET : env.GITHUB_CLIENT_SECRET
  if (id === '' || secret === '') return undefined
  return { id, secret }
}

function parseFlow(value: unknown): Flow | undefined {
  if (!isRecord(value) || value.kind !== 'flow') return undefined
  const provider = providerOf(typeof value.provider === 'string' ? value.provider : undefined)
  const desktopState = oauthState(typeof value.desktopState === 'string' ? value.desktopState : undefined)
  const returnOrigin = loopbackOrigin(typeof value.returnOrigin === 'string' ? value.returnOrigin : undefined)
  const verifier = oauthState(typeof value.verifier === 'string' ? value.verifier : undefined)
  if (provider === undefined || desktopState === undefined || returnOrigin === undefined || verifier === undefined) return undefined
  if (typeof value.exp !== 'number') return undefined
  return { kind: 'flow', provider, desktopState, returnOrigin, verifier, exp: value.exp }
}

function parseTicket(value: unknown, now: number): Ticket | undefined {
  const identity = brokerIdentity(value)
  if (identity === undefined || !isRecord(value) || value.kind !== 'ticket') return undefined
  if (typeof value.exp !== 'number' || value.exp < now) return undefined
  return {
    kind: 'ticket', provider: identity.provider, subject: identity.subject, email: identity.email,
    name: identity.name,
    ...(identity.picture === undefined ? {} : { picture: identity.picture }),
    ...(identity.handle === undefined ? {} : { handle: identity.handle }),
    state: identity.state, exp: value.exp,
  }
}

function brokerIdentity(value: unknown): (BrokerIdentity & { state: string }) | undefined {
  const provider = providerOf(stringField(value, 'provider'))
  const subject = stringField(value, 'subject')
  const email = usableEmail(stringField(value, 'email'))
  const name = stringField(value, 'name')
  const state = oauthState(stringField(value, 'state'))
  if (provider === undefined || subject === undefined || subject.length > 512
    || email === undefined || name === undefined || state === undefined) return undefined
  const picture = httpsPicture(stringField(value, 'picture') ?? stringField(value, 'avatarUrl'))
  const handle = normalizeOptionalHandle(stringField(value, 'handle'))
  const providers = parseOptionalProviders(readField(value, 'providers'))
  const userId = stringField(value, 'userId')
  const hubToken = stringField(value, 'hubToken')
  return {
    provider, subject, email, name: name.slice(0, 200),
    ...(picture === undefined ? {} : { picture }),
    ...(handle === undefined ? {} : { handle }),
    ...(providers === undefined ? {} : { providers }),
    ...(userId === undefined ? {} : { userId }),
    ...(hubToken === undefined ? {} : { hubToken }),
    state,
  }
}

function pictureOf(profile: unknown, field = 'picture'): { picture?: string } {
  const picture = httpsPicture(stringField(profile, field))
  return picture === undefined ? {} : { picture }
}

function providerOf(value: string | undefined): 'google' | 'github' | undefined {
  if (value === 'google' || value === 'github') return value
  return undefined
}

function brokerOrigin(value: string, allowHttp = false): string | undefined {
  try {
    const url = new URL(value)
    const validProtocol = allowHttp ? (url.protocol === 'https:' || url.protocol === 'http:') : url.protocol === 'https:'
    if (!validProtocol || url.username || url.password || url.pathname !== '/' || url.search || url.hash) return undefined
    return url.origin
  } catch {
    return undefined
  }
}

function loopbackOrigin(value: string | undefined): string | undefined {
  if (value === undefined) return undefined
  try {
    const url = new URL(value)
    if (url.protocol !== 'http:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) return undefined
    if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || url.port === '') return undefined
    const port = Number(url.port)
    if (port < 1 || port > 65535) return undefined
    return `${url.protocol}//${url.hostname}:${port}`
  } catch {
    return undefined
  }
}

function oauthState(value: string | undefined): string | undefined {
  if (value === undefined || !STATE.test(value)) return undefined
  return value
}

function signInFailure(error: unknown, codeLength: number): string {
  const message = error instanceof Error ? error.message : ''
  const reason = /^oauth: ([a-z0-9_]{1,40})$/.exec(message)?.[1] ?? 'token'
  return reason === 'invalid_grant' ? `Sign-in failed: invalid_grant (${codeLength})` : `Sign-in failed: ${reason}`
}

function providerError(value: unknown): string | undefined {
  const error = stringField(value, 'error')
  if (error === undefined || !/^[a-z0-9_]{1,40}$/.test(error)) return undefined
  return error
}

function jwtPayload(token: string): unknown {
  const part = token.split('.')[1]
  if (part === undefined) return undefined
  const bytes = base64UrlToBytes(part)
  if (bytes === undefined) return undefined
  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes))
    return parsed
  } catch {
    return undefined
  }
}

function oneParam(requestUrl: string, url: URL, key: string): string | undefined {
  const fromUrl = single(url, key)
  const fromRaw = rawParam(requestUrl, key)
  if (fromRaw !== undefined && (fromUrl === undefined || fromRaw.length > fromUrl.length)) return fromRaw
  return fromUrl
}

function rawParam(requestUrl: string, key: string): string | undefined {
  const query = requestUrl.split('?')[1]?.split('#')[0]
  if (query === undefined) return undefined
  const values: string[] = []
  for (const part of query.split('&')) {
    const eq = part.indexOf('=')
    if (eq === -1) continue
    let name: string
    let value: string
    try {
      name = decodeURIComponent(part.slice(0, eq))
      value = decodeURIComponent(part.slice(eq + 1).replaceAll('+', ' '))
    } catch {
      continue
    }
    if (name === key) values.push(value)
  }
  if (values.length !== 1) return undefined
  return values[0]
}

function single(url: URL, key: string): string | undefined {
  const values = url.searchParams.getAll(key)
  if (values.length !== 1) return undefined
  return values.join('')
}

function stringField(value: unknown, key: string): string | undefined {
  const field = readField(value, key)
  return typeof field === 'string' ? field : undefined
}

function booleanField(value: unknown, key: string): boolean | undefined {
  const field = readField(value, key)
  return typeof field === 'boolean' ? field : undefined
}

function githubId(value: unknown): string | undefined {
  const field = readField(value, 'id')
  if (typeof field !== 'number' || !Number.isSafeInteger(field) || field < 1) return undefined
  return String(field)
}

function readField(value: unknown, key: string): unknown {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const field: unknown = Reflect.get(value, key)
  return field
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function sameString(left: string, right: string): boolean {
  if (left.length !== right.length) return false
  let diff = 0
  for (let i = 0; i < left.length; i += 1) diff |= left.charCodeAt(i) ^ right.charCodeAt(i)
  return diff === 0
}

function text(body: string, status: number): Response {
  return new Response(body, {
    status,
    headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
  })
}

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } })
}

function redirect(location: string): Response {
  return new Response(null, {
    status: 302,
    headers: { location, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' },
  })
}

async function aesKey(secret: string): Promise<CryptoKey> {
  const raw = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret))
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt'])
}

async function emailAccount(request: Request, env: AuthBrokerEnv, action: 'register' | 'login', now: number): Promise<Response> {
  const database = env.DB
  if (database === undefined) return text('Auth broker is not configured', 500)
  const body = await request.text()
  if (body.length > 4_000) return text('Bad request', 400)
  let parsed: unknown
  try { parsed = JSON.parse(body) } catch { return text('Bad request', 400) }
  const email = usableEmail(stringField(parsed, 'email'))
  const password = stringField(parsed, 'password')
  if (email === undefined || password === undefined || password.length < 8 || password.length > 128) return text('Bad request', 400)
  try {
    await database.prepare(CREATE_USERS).run()
    if (action === 'register') return await registerEmail(database, env.TICKET_KEY, email, password, now)
    return await loginEmail(database, env.TICKET_KEY, email, password, now)
  } catch { return text('Storage', 500) }
}

async function recoverEmail(request: Request, env: AuthBrokerEnv, issuing: boolean, now: number): Promise<Response> {
  const database = env.DB
  if (!database || !env.RESET_EMAIL_API_KEY || !env.RESET_EMAIL_FROM) return text('Password recovery is unavailable', 503)
  const body = await request.text()
  if (body.length > 4_000) return text('Bad request', 400)
  let parsed: unknown
  try { parsed = JSON.parse(body) } catch (_error) { return text('Invalid JSON', 400) }
  try {
    await database.prepare(CREATE_USERS).run()
    await database.prepare('CREATE TABLE IF NOT EXISTS password_resets (email TEXT PRIMARY KEY, digest TEXT UNIQUE NOT NULL, previous_hash TEXT NOT NULL, issued INTEGER NOT NULL)').run()
    if (issuing) {
      const email = usableEmail(stringField(parsed, 'email'))
      if (!email) return text('Invalid email', 400)
      const code = newResetCode(), digest = await resetDigest(code)
      const inserted = await database.prepare(
        'INSERT INTO password_resets (email, digest, previous_hash, issued) SELECT email, ?, hash, ? FROM users WHERE email = ? '
        + 'ON CONFLICT(email) DO UPDATE SET digest=excluded.digest, previous_hash=excluded.previous_hash, issued=excluded.issued '
        + 'WHERE password_resets.issued <= ? RETURNING email',
      ).bind(digest, now, email, now - resetPolicy.cooldown).first<{ email: string }>()
      if (inserted !== null) {
        try { await sendResetMail(env.RESET_EMAIL_API_KEY, env.RESET_EMAIL_FROM, email, code) }
        catch (_error) {
          await database.prepare('DELETE FROM password_resets WHERE digest = ?').bind(digest).run()
          return text('Mail delivery unavailable', 503)
        }
      }
      return json({ sent: true, cooldownSeconds: resetPolicy.cooldown / 1000 })
    }
    const token = stringField(parsed, 'token'), password = stringField(parsed, 'password')
    if (!token || !/^[a-f0-9]{32}$/i.test(token) || !password || password.length < 8 || password.length > 128) return text('Bad request', 400)
    const digest = await resetDigest(token)
    const challenge = await database.prepare('SELECT email FROM password_resets WHERE digest = ? AND issued > ?')
      .bind(digest, now - resetPolicy.lifetime).first<{ email: string }>()
    if (!challenge) return text('Invalid or expired code', 400)
    const salt = crypto.getRandomValues(new Uint8Array(16)), hash = await passwordHash(password, salt)
    const changed = await database.prepare('UPDATE users SET hash = ?, salt = ? WHERE email = ? AND hash = '
      + '(SELECT previous_hash FROM password_resets WHERE digest = ? AND issued > ?) RETURNING id')
      .bind(hash, bytesToBase64Url(salt), challenge.email, digest, now - resetPolicy.lifetime).first<{ id: string }>()
    if (!changed) return text('Invalid or expired code', 400)
    return json({ reset: true })
  } catch (_error) { return text('Recovery unavailable', 503) }
}

async function registerEmail(
  database: AuthBrokerDatabase,
  ticketKey: string,
  email: string,
  password: string,
  now: number,
): Promise<Response> {
  const salt = crypto.getRandomValues(new Uint8Array(16))
  const hash = await passwordHash(password, salt)
  const id = randomUUID()
  const handle = emailLocalPart(email)
  const name = handle.slice(0, 200)
  const providers: HubAuthProvider[] = ['email']
  try { await database.prepare(INSERT_USER).bind(id, email, name, bytesToBase64Url(salt), hash, handle, '', JSON.stringify(providers), now).run() }
  catch (error) { return text(error instanceof Error && error.message.includes('UNIQUE') ? 'Conflict' : 'Storage', error instanceof Error && error.message.includes('UNIQUE') ? 409 : 500) }
  const hubToken = await issueHubToken(ticketKey, id, email, now)
  return json({ id, email, name, handle, avatarUrl: null, providers, hubToken })
}

async function loginEmail(
  database: AuthBrokerDatabase,
  ticketKey: string,
  email: string,
  password: string,
  now: number,
): Promise<Response> {
  const found = await database.prepare(SELECT_USER).bind(email).first<EmailRow>()
  const row = emailRow(found)
  const salt = row === undefined ? new Uint8Array(16) : base64UrlToBytes(row.salt)
  const actual = await passwordHash(password, salt ?? new Uint8Array(16))
  if (row === undefined || salt === undefined || !sameString(actual, row.hash)) return text('Rejected', 401)
  const handle = normalizeOptionalHandle(row.handle ?? undefined) ?? emailLocalPart(row.email)
  const avatarUrl = typeof row.avatar_url === 'string' && row.avatar_url !== '' ? row.avatar_url : null
  const providers = parseProvidersColumn(row.providers_json)
  const hubToken = await issueHubToken(ticketKey, row.id, row.email, now)
  return json({ id: row.id, email: row.email, name: row.name, handle, avatarUrl, providers, hubToken })
}

async function passwordHash(password: string, salt: Uint8Array): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits'])
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: copyBytes(salt), iterations: PASSWORD_ITERATIONS }, key, 256)
  return bytesToBase64Url(new Uint8Array(bits))
}

interface EmailRow {
  id: string
  email: string
  name: string
  salt: string
  hash: string
  handle?: string | null
  avatar_url?: string | null
  providers_json?: string | null
}

function emailRow(value: EmailRow | null): EmailRow | undefined {
  if (value === null) return undefined
  if (typeof value.id !== 'string' || typeof value.email !== 'string' || typeof value.name !== 'string' || typeof value.salt !== 'string' || typeof value.hash !== 'string') return undefined
  return value
}

function emailAccountRecord(value: unknown): BrokerEmailAccount | undefined {
  const id = stringField(value, 'id')
  const email = usableEmail(stringField(value, 'email'))
  const name = stringField(value, 'name')
  if (id === undefined || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)
    || email === undefined || name === undefined) return undefined
  const handle = normalizeOptionalHandle(stringField(value, 'handle'))
  const avatarUrl = httpsPicture(stringField(value, 'avatarUrl'))
  const providers = parseOptionalProviders(readField(value, 'providers'))
  const hubToken = stringField(value, 'hubToken')
  return {
    id, email, name: name.slice(0, 200),
    ...(handle === undefined ? {} : { handle }),
    ...(avatarUrl === undefined ? {} : { avatarUrl }),
    ...(providers === undefined ? {} : { providers }),
    ...(hubToken === undefined ? {} : { hubToken }),
  }
}

function emailLocalPart(email: string): string {
  const at = email.indexOf('@')
  return (at > 0 ? email.slice(0, at) : email).slice(0, 64)
}

function normalizeOptionalHandle(value: string | undefined): string | undefined {
  if (value === undefined) return undefined
  const cleaned = value.trim().replace(/^@+/u, '').slice(0, 64)
  return cleaned === '' ? undefined : cleaned
}

function parseOptionalProviders(value: unknown): HubAuthProvider[] | undefined {
  if (!Array.isArray(value)) return undefined
  const out = value.filter((item): item is HubAuthProvider =>
    item === 'google' || item === 'github' || item === 'apple' || item === 'email')
  return out.length > 0 ? out : undefined
}

function parseProvidersColumn(raw: string | null | undefined): HubAuthProvider[] {
  if (typeof raw !== 'string' || raw.trim() === '') return ['email']
  try {
    const parsed: unknown = JSON.parse(raw)
    const list = parseOptionalProviders(parsed)
    return list === undefined ? ['email'] : list.includes('email') ? list : [...list, 'email']
  } catch {
    return ['email']
  }
}

function copyBytes(value: Uint8Array): ArrayBuffer {
  const copy = new ArrayBuffer(value.byteLength)
  new Uint8Array(copy).set(value)
  return copy
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/u, '')
}

function base64UrlToBytes(value: string): Uint8Array | undefined {
  if (!/^[A-Za-z0-9_-]+$/u.test(value)) return undefined
  try {
    const padded = value + '='.repeat((4 - (value.length % 4)) % 4)
    const binary = atob(padded.replaceAll('-', '+').replaceAll('_', '/'))
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
    return bytes
  } catch {
    return undefined
  }
}
