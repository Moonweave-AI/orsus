/** Browser OAuth for Google, GitHub, and Apple. The platform grant is obtained after this proof. */
import { createSign } from 'node:crypto'
import { z } from 'zod'
import { providerAuthorizationUrl } from './authorize-url.ts'

/** Providers the sign-in form can start. */
export type OAuthProvider = 'google' | 'github' | 'apple'
/** Whether this proof creates an account or enters an existing one. */
export type OAuthIntent = 'login' | 'register'

/** Public client configuration. Secrets stay in deployment config and never reach the UI. */
export interface OAuthClient {
  readonly clientId: string
  readonly clientSecret: string
  readonly teamId: string
  readonly keyId: string
  readonly privateKey: string
}

/** Verified identity returned by a provider token response. */
export interface OAuthIdentity {
  readonly subject: string
  readonly email: string
  readonly name: string
  /** Provider profile picture URL when available and HTTPS. */
  readonly picture?: string
}

/** Active GitHub OAuth device-code authorization response. */
export interface GitHubDeviceCode {
  readonly deviceCode: string
  readonly userCode: string
  readonly verificationUri: string
  readonly expiresIn: number
  readonly interval: number
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const googleToken = z.object({ access_token: z.string().min(1) })
const googleProfile = z.object({
  sub: z.string().min(1),
  email: z.string().min(1),
  email_verified: z.boolean().optional(),
  name: z.string().optional(),
  picture: z.string().optional(),
})
const githubToken = z.object({ access_token: z.string().min(1) })
const githubProfile = z.object({
  id: z.number().int().positive(),
  email: z.string().nullable().optional(),
  name: z.string().nullable().optional(),
  login: z.string().min(1),
  avatar_url: z.string().nullable().optional(),
})
const githubEmail = z.object({ email: z.string(), primary: z.boolean(), verified: z.boolean() })
const githubDeviceCodeResponse = z.object({
  device_code: z.string().min(1),
  user_code: z.string().min(1),
  verification_uri: z.string().url(),
  expires_in: z.number().positive(),
  interval: z.number().positive().optional(),
})
const githubDevicePollResponse = z.object({
  access_token: z.string().min(1).optional(),
  error: z.string().optional(),
  interval: z.number().positive().optional(),
})
const appleToken = z.object({ id_token: z.string().min(1) })
const appleProfile = z.object({ sub: z.string().min(1), email: z.string().optional() })

/**
 * Build the provider authorization page.
 * @param provider - selected provider.
 * @param client - deployment client id.
 * @param redirectUri - this Host's loopback callback.
 * @param state - unguessable request binding.
 * @param challenge - S256 PKCE challenge.
 * @returns the page the browser should open.
 */
export function authorizationUrl(
  provider: OAuthProvider, client: OAuthClient, redirectUri: string, state: string, challenge: string,
): string {
  if (client.clientId === '') throw new Error('oauth: client')
  return providerAuthorizationUrl(provider, client.clientId, redirectUri, state, challenge)
}

/**
 * Exchange an authorization code for a verified email identity.
 * @param provider - provider that issued the code.
 * @param client - deployment client.
 * @param redirectUri - the same callback registered with the provider.
 * @param code - one-time authorization code.
 * @param verifier - PKCE verifier for this attempt.
 * @param signal - cancellation and deadline.
 * @returns subject, verified email, and a display name.
 */
export async function redeemOAuth(
  provider: OAuthProvider, client: OAuthClient, redirectUri: string, code: string, verifier: string, signal: AbortSignal,
): Promise<OAuthIdentity> {
  if (provider === 'google') return redeemGoogle(client, redirectUri, code, verifier, signal)
  if (provider === 'github') return redeemGitHub(client, redirectUri, code, verifier, signal)
  return redeemApple(client, redirectUri, code, verifier, signal)
}

/**
 * Sign an Apple client secret valid for five minutes.
 * @param client - team, key identifier, private key, and client identifier.
 * @param now - seconds since the epoch.
 * @returns the signed ES256 client secret.
 */
export function appleClientSecret(client: OAuthClient, now = Math.floor(Date.now() / 1000)): string {
  if (client.teamId === '' || client.keyId === '' || client.privateKey === '' || client.clientId === '') throw new Error('oauth: apple')
  const header = base64url(JSON.stringify({ alg: 'ES256', kid: client.keyId }))
  const payload = base64url(JSON.stringify({
    iss: client.teamId, iat: now, exp: now + 300, aud: 'https://appleid.apple.com', sub: client.clientId,
  }))
  const data = `${header}.${payload}`
  const signature = createSign('SHA256').update(data).sign({ key: client.privateKey, dsaEncoding: 'ieee-p1363' })
  return `${data}.${base64url(signature)}`
}

/**
 * Verify a live Google or GitHub access token directly against the provider's identity API.
 * @param provider - provider that issued the token.
 * @param token - access token or personal access token to verify.
 * @param signal - cancellation and request deadline.
 * @returns verified subject, email, display name, and optional HTTPS picture URL.
 */
export async function verifyProviderToken(
  provider: 'google' | 'github',
  token: string,
  signal: AbortSignal = AbortSignal.timeout(30_000),
): Promise<OAuthIdentity> {
  const trimmed = token.trim()
  if (trimmed === '') throw new Error('oauth: token')
  if (provider === 'google') return fetchGoogleIdentity(trimmed, signal)
  return fetchGitHubIdentity(trimmed, signal, true)
}

/**
 * Request a GitHub OAuth device code for browser-assisted polling login.
 * @param clientId - registered GitHub OAuth app client identifier.
 * @param signal - cancellation and request deadline.
 * @returns user code, verification URL, expiry window, and polling interval.
 */
export async function requestGitHubDeviceCode(clientId: string, signal: AbortSignal): Promise<GitHubDeviceCode> {
  const trimmed = clientId.trim()
  if (trimmed === '') throw new Error('oauth: client')
  const response = githubDeviceCodeResponse.parse(await postForm(
    'https://github.com/login/device/code',
    new URLSearchParams({ client_id: trimmed, scope: 'read:user user:email' }),
    signal,
  ))
  return {
    deviceCode: response.device_code,
    userCode: response.user_code,
    verificationUri: response.verification_uri,
    expiresIn: response.expires_in,
    interval: response.interval ?? 5,
  }
}

/**
 * Poll GitHub's device authorization token endpoint until approval, denial, or expiry.
 * @param clientId - registered GitHub OAuth app client identifier.
 * @param deviceCode - device code returned by {@link requestGitHubDeviceCode}.
 * @param intervalSeconds - minimum polling interval in seconds.
 * @param expiresAt - Unix millisecond deadline for this device code.
 * @param signal - cancellation signal.
 * @returns issued GitHub OAuth access token.
 */
export async function pollGitHubDeviceToken(
  clientId: string,
  deviceCode: string,
  intervalSeconds: number,
  expiresAt: number,
  signal: AbortSignal,
): Promise<string> {
  let delayMs = Math.max(100, Math.round(intervalSeconds * 1000))
  while (!signal.aborted && Date.now() < expiresAt) {
    await abortableDelay(delayMs, signal)
    signal.throwIfAborted()
    if (Date.now() >= expiresAt) throw new Error('oauth: expired')
    const payload = githubDevicePollResponse.parse(await postForm(
      'https://github.com/login/oauth/access_token',
      new URLSearchParams({
        client_id: clientId,
        device_code: deviceCode,
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
      }),
      signal,
    ))
    if (payload.access_token !== undefined) return payload.access_token
    if (payload.error === 'authorization_pending') continue
    if (payload.error === 'slow_down') {
      delayMs = payload.interval !== undefined ? Math.round(payload.interval * 1000) : delayMs + 5_000
      continue
    }
    if (payload.error === 'expired_token') throw new Error('oauth: expired')
    if (payload.error === 'access_denied') throw new Error('oauth: access_denied')
    throw new Error('oauth: token')
  }
  if (signal.aborted) signal.throwIfAborted()
  throw new Error('oauth: expired')
}

async function redeemGoogle(
  client: OAuthClient, redirectUri: string, code: string, verifier: string, signal: AbortSignal,
): Promise<OAuthIdentity> {
  const body = new URLSearchParams({ code, client_id: client.clientId, redirect_uri: redirectUri, grant_type: 'authorization_code', code_verifier: verifier })
  if (client.clientSecret !== '') body.set('client_secret', client.clientSecret)
  const token = googleToken.parse(await postForm('https://oauth2.googleapis.com/token', body, signal))
  return fetchGoogleIdentity(token.access_token, signal)
}

async function fetchGoogleIdentity(accessToken: string, signal: AbortSignal): Promise<OAuthIdentity> {
  const profile = googleProfile.parse(await getJson('https://openidconnect.googleapis.com/v1/userinfo', accessToken, signal))
  const email = usableEmail(profile.email)
  if (email === undefined || profile.email_verified === false) throw new Error('oauth: email')
  const picture = httpsPicture(profile.picture)
  return {
    subject: profile.sub,
    email,
    name: profile.name ?? '',
    ...(picture === undefined ? {} : { picture }),
  }
}

async function redeemGitHub(
  client: OAuthClient, redirectUri: string, code: string, verifier: string, signal: AbortSignal,
): Promise<OAuthIdentity> {
  if (client.clientSecret === '') throw new Error('oauth: client')
  const token = githubToken.parse(await postForm('https://github.com/login/oauth/access_token', new URLSearchParams({
    code, client_id: client.clientId, client_secret: client.clientSecret, redirect_uri: redirectUri, code_verifier: verifier,
  }), signal))
  return fetchGitHubIdentity(token.access_token, signal, false)
}

async function fetchGitHubIdentity(accessToken: string, signal: AbortSignal, preferVerifiedEmails: boolean): Promise<OAuthIdentity> {
  const profile = githubProfile.parse(await getJson('https://api.github.com/user', accessToken, signal, { 'user-agent': 'Cantilune' }))
  const profileEmail = usableEmail(profile.email ?? undefined)
  let email: string | undefined
  if (preferVerifiedEmails) {
    try { email = await githubPrimaryEmail(accessToken, signal) }
    catch { email = profileEmail }
  } else {
    email = profileEmail ?? await githubPrimaryEmail(accessToken, signal)
  }
  if (email === undefined) throw new Error('oauth: email')
  const picture = httpsPicture(profile.avatar_url ?? undefined)
  return {
    subject: String(profile.id),
    email,
    name: profile.name ?? profile.login,
    ...(picture === undefined ? {} : { picture }),
  }
}

async function githubPrimaryEmail(token: string, signal: AbortSignal): Promise<string> {
  const emails = z.array(githubEmail).parse(await getJson('https://api.github.com/user/emails', token, signal, { 'user-agent': 'Cantilune' }))
  const primary = emails.find(item => item.primary && item.verified) ?? emails.find(item => item.verified)
  const email = usableEmail(primary?.email)
  if (email === undefined) throw new Error('oauth: email')
  return email
}

async function redeemApple(
  client: OAuthClient, redirectUri: string, code: string, verifier: string, signal: AbortSignal,
): Promise<OAuthIdentity> {
  const token = appleToken.parse(await postForm('https://appleid.apple.com/auth/token', new URLSearchParams({
    code, client_id: client.clientId, client_secret: appleClientSecret(client), redirect_uri: redirectUri,
    grant_type: 'authorization_code', code_verifier: verifier,
  }), signal))
  const profile = appleProfile.parse(jwtPayload(token.id_token))
  if (profile.email === undefined) throw new Error('oauth: email')
  return { subject: profile.sub, email: profile.email, name: '' }
}

async function postForm(url: string, body: URLSearchParams, signal: AbortSignal): Promise<unknown> {
  const response = await fetch(url, {
    method: 'POST', redirect: 'error', signal, body,
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
  })
  if (!response.ok) throw new Error('oauth: token')
  const payload: unknown = await response.json()
  return payload
}

async function getJson(url: string, token: string, signal: AbortSignal, headers: Record<string, string> = {}): Promise<unknown> {
  const response = await fetch(url, {
    redirect: 'error', signal, headers: { ...headers, accept: 'application/json', authorization: `Bearer ${token}` },
  })
  if (!response.ok) throw new Error('oauth: profile')
  const payload: unknown = await response.json()
  return payload
}

function jwtPayload(token: string): unknown {
  const payload = token.split('.')[1]
  if (payload === undefined) throw new Error('oauth: token')
  const parsed: unknown = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))
  return parsed
}

function base64url(value: string | Buffer): string {
  return Buffer.from(value).toString('base64url')
}

function usableEmail(value: string | undefined): string | undefined {
  if (value === undefined) return undefined
  const email = value.trim().toLowerCase()
  if (email.length > 320 || !EMAIL_PATTERN.test(email)) return undefined
  return email
}

function httpsPicture(value: string | undefined): string | undefined {
  if (value === undefined || value.length > 2_000) return undefined
  try {
    const url = new URL(value)
    if (url.protocol !== 'https:') return undefined
    return url.href
  } catch {
    return undefined
  }
}

function abortableDelay(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(signal.reason)
  return new Promise((resolve, reject) => {
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(signal.reason)
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal.addEventListener('abort', onAbort, { once: true })
  })
}
