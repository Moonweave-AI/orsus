/** Browser OAuth for Google, GitHub, and Apple. The platform grant is obtained after this proof. */
import { createSign } from 'node:crypto'
import { z } from 'zod'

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
}

const googleToken = z.object({ access_token: z.string().min(1) })
const googleProfile = z.object({
  sub: z.string().min(1), email: z.string().min(1), email_verified: z.boolean().optional(), name: z.string().optional(),
})
const githubToken = z.object({ access_token: z.string().min(1) })
const githubProfile = z.object({
  id: z.number().int(), email: z.string().nullable().optional(), name: z.string().nullable().optional(), login: z.string(),
})
const githubEmail = z.object({ email: z.string(), primary: z.boolean(), verified: z.boolean() })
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
  const url = new URL(authorizeEndpoint(provider))
  url.searchParams.set('client_id', client.clientId)
  url.searchParams.set('redirect_uri', redirectUri)
  url.searchParams.set('state', state)
  url.searchParams.set('code_challenge', challenge)
  url.searchParams.set('code_challenge_method', 'S256')
  if (provider === 'google') {
    url.searchParams.set('response_type', 'code')
    url.searchParams.set('scope', 'openid email profile')
    url.searchParams.set('prompt', 'select_account')
  } else if (provider === 'github') {
    url.searchParams.set('scope', 'read:user user:email')
  } else {
    url.searchParams.set('response_type', 'code')
    url.searchParams.set('response_mode', 'form_post')
    url.searchParams.set('scope', 'name email')
  }
  return url.href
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

function authorizeEndpoint(provider: OAuthProvider): string {
  if (provider === 'google') return 'https://accounts.google.com/o/oauth2/v2/auth'
  if (provider === 'github') return 'https://github.com/login/oauth/authorize'
  return 'https://appleid.apple.com/auth/authorize'
}

async function redeemGoogle(
  client: OAuthClient, redirectUri: string, code: string, verifier: string, signal: AbortSignal,
): Promise<OAuthIdentity> {
  const body = new URLSearchParams({ code, client_id: client.clientId, redirect_uri: redirectUri, grant_type: 'authorization_code', code_verifier: verifier })
  if (client.clientSecret !== '') body.set('client_secret', client.clientSecret)
  const token = googleToken.parse(await postForm('https://oauth2.googleapis.com/token', body, signal))
  const profile = googleProfile.parse(await getJson('https://openidconnect.googleapis.com/v1/userinfo', token.access_token, signal))
  if (profile.email_verified === false) throw new Error('oauth: email')
  return { subject: profile.sub, email: profile.email, name: profile.name ?? '' }
}

async function redeemGitHub(
  client: OAuthClient, redirectUri: string, code: string, verifier: string, signal: AbortSignal,
): Promise<OAuthIdentity> {
  if (client.clientSecret === '') throw new Error('oauth: client')
  const token = githubToken.parse(await postForm('https://github.com/login/oauth/access_token', new URLSearchParams({
    code, client_id: client.clientId, client_secret: client.clientSecret, redirect_uri: redirectUri, code_verifier: verifier,
  }), signal))
  const profile = githubProfile.parse(await getJson('https://api.github.com/user', token.access_token, signal, { 'user-agent': 'cantilune' }))
  const email = profile.email ?? await githubPrimaryEmail(token.access_token, signal)
  return { subject: String(profile.id), email, name: profile.name ?? profile.login }
}

async function githubPrimaryEmail(token: string, signal: AbortSignal): Promise<string> {
  const emails = z.array(githubEmail).parse(await getJson('https://api.github.com/user/emails', token, signal, { 'user-agent': 'cantilune' }))
  const primary = emails.find(item => item.primary && item.verified) ?? emails.find(item => item.verified)
  if (primary === undefined) throw new Error('oauth: email')
  return primary.email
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
