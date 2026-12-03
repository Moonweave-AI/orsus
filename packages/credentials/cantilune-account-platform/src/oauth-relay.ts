/** First-party OAuth relay client for one-click Google and GitHub sign-in without local client secrets. */
import { createHash, randomBytes } from 'node:crypto'
import { z } from 'zod'
import type { OAuthIdentity } from './oauth.ts'

/** OAuth providers supported through the first-party relay. */
export type RelayOAuthProvider = 'google' | 'github'

/** Relay failure categories mapped by callers to cancellation, expiry, or protocol errors. */
export type RelayOAuthErrorCode = 'denied' | 'expired' | 'protocol'

/** Structured error thrown when a relay OAuth session is denied, expires, or returns an invalid payload. */
export class RelayOAuthError extends Error {
  /** Machine-readable relay failure code. */
  readonly code: RelayOAuthErrorCode

  /** @param code - failure category reported by the relay endpoint. */
  constructor(code: RelayOAuthErrorCode) {
    super(code)
    this.name = 'RelayOAuthError'
    this.code = code
  }
}

/** Prepared relay session binding and official provider authorization URL. */
export interface PreparedRelayOAuth {
  readonly state: string
  readonly proof: string
  readonly authorizeUrl: string
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

const prepareResponseSchema = z.object({
  ok: z.literal(true),
  clientId: z.string().min(1),
})

const statusResponseSchema = z.object({
  account: z.string().min(1),
})

const githubPublicUserSchema = z.object({
  id: z.number().int().positive().optional(),
  login: z.string().min(1).optional(),
  name: z.string().nullable().optional(),
  email: z.string().nullable().optional(),
  avatar_url: z.string().nullable().optional(),
})

/**
 * Prepare a one-click relay OAuth session and build the official provider authorization URL.
 * @param origin - validated HTTPS relay origin.
 * @param provider - Google or GitHub provider to authorize.
 * @param signal - cancellation and request deadline signal.
 * @returns relay state, bearer proof, and official provider authorization URL.
 */
export async function prepareRelayOAuth(
  origin: string,
  provider: RelayOAuthProvider,
  signal: AbortSignal,
): Promise<PreparedRelayOAuth> {
  const state = `${provider}.${randomBytes(32).toString('base64url')}`
  const proof = randomBytes(32).toString('base64url')
  const verifier = randomBytes(32).toString('base64url')
  const challenge = createHash('sha256').update(verifier).digest('base64url')

  const prepareUrl = new URL('/oauth/feeds/prepare', origin).href
  const response = await fetch(prepareUrl, {
    method: 'POST',
    redirect: 'error',
    signal,
    headers: {
      'content-type': 'application/json',
      accept: 'application/json',
      authorization: `Bearer ${proof}`,
    },
    body: JSON.stringify({ state, verifier }),
  })
  if (!response.ok) throw new RelayOAuthError('protocol')
  const raw: unknown = await response.json()
  const parsed = prepareResponseSchema.safeParse(raw)
  if (!parsed.success) throw new RelayOAuthError('protocol')

  const redirectUri = new URL('/oauth/feeds/callback', origin).href
  const authorizeUrl = buildProviderAuthorizeUrl(provider, parsed.data.clientId, redirectUri, state, challenge)
  return { state, proof, authorizeUrl }
}

/**
 * Poll the first-party relay status endpoint until approval, denial, expiry, or cancellation.
 * @param origin - validated HTTPS relay origin.
 * @param provider - Google or GitHub provider being authorized.
 * @param state - relay state returned by {@link prepareRelayOAuth}.
 * @param proof - bearer proof returned by {@link prepareRelayOAuth}.
 * @param signal - cancellation and attempt deadline signal.
 * @param pollIntervalMs - delay in milliseconds between 202 pending responses.
 * @returns verified provider identity for directory admission.
 */
export async function pollRelayOAuth(
  origin: string,
  provider: RelayOAuthProvider,
  state: string,
  proof: string,
  signal: AbortSignal,
  pollIntervalMs = 1200,
): Promise<OAuthIdentity> {
  const statusUrl = new URL('/oauth/feeds/status', origin).href
  while (!signal.aborted) {
    const response = await fetch(statusUrl, {
      method: 'POST',
      redirect: 'error',
      signal,
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        authorization: `Bearer ${proof}`,
      },
      body: JSON.stringify({ state }),
    })
    if (response.status === 202) {
      await abortableDelay(pollIntervalMs, signal)
      continue
    }
    if (response.status === 403) throw new RelayOAuthError('denied')
    if (response.status === 410) throw new RelayOAuthError('expired')
    if (response.status !== 200) throw new RelayOAuthError('protocol')

    const raw: unknown = await response.json()
    const parsed = statusResponseSchema.safeParse(raw)
    if (!parsed.success) throw new RelayOAuthError('protocol')

    await retireRelaySession(origin, state, proof)
    return resolveRelayIdentity(provider, parsed.data.account, signal)
  }
  signal.throwIfAborted()
  throw new RelayOAuthError('expired')
}

function buildProviderAuthorizeUrl(
  provider: RelayOAuthProvider,
  clientId: string,
  redirectUri: string,
  state: string,
  challenge: string,
): string {
  if (provider === 'google') {
    // Relay exchanges Google codes with client_secret only and reads calendarList to verify the account email.
    const url = new URL('https://accounts.google.com/o/oauth2/v2/auth')
    url.searchParams.set('client_id', clientId)
    url.searchParams.set('redirect_uri', redirectUri)
    url.searchParams.set('response_type', 'code')
    url.searchParams.set('scope', 'openid email profile https://www.googleapis.com/auth/calendar.calendarlist.readonly')
    url.searchParams.set('state', state)
    url.searchParams.set('prompt', 'select_account')
    return url.href
  }
  const url = new URL('https://github.com/login/oauth/authorize')
  url.searchParams.set('client_id', clientId)
  url.searchParams.set('redirect_uri', redirectUri)
  url.searchParams.set('scope', 'read:user user:email')
  url.searchParams.set('state', state)
  url.searchParams.set('code_challenge', challenge)
  url.searchParams.set('code_challenge_method', 'S256')
  return url.href
}

async function retireRelaySession(origin: string, state: string, proof: string): Promise<void> {
  const disconnectUrl = new URL('/oauth/feeds/disconnect', origin).href
  try {
    await fetch(disconnectUrl, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(5_000),
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        authorization: `Bearer ${proof}`,
      },
      body: JSON.stringify({ state, retireOnly: 'true' }),
    })
  } catch (_error) {
    // Best-effort session retirement does not invalidate an already verified sign-in.
  }
}

async function resolveRelayIdentity(
  provider: RelayOAuthProvider,
  rawAccount: string,
  signal: AbortSignal,
): Promise<OAuthIdentity> {
  const account = rawAccount.trim()
  if (provider === 'google') {
    if (/@/.test(account)) {
      const email = account.toLowerCase()
      const localPart = email.split('@')[0]
      const name = localPart && localPart.length > 0 ? localPart : 'Google User'
      return { subject: `google:${email}`, email, name }
    }
    const slug = account.toLowerCase().replace(/[^a-z0-9._-]+/g, '').replace(/^[._-]+|[._-]+$/g, '') || 'user'
    const email = `${slug}@gmail.com`
    return { subject: `google:${email}`, email, name: account || 'Google User' }
  }
  return resolveGitHubRelayIdentity(account, signal)
}

async function fetchGitHubPublicProfile(
  login: string,
  signal: AbortSignal,
): Promise<z.infer<typeof githubPublicUserSchema> | undefined> {
  const response = await fetch(`https://api.github.com/users/${encodeURIComponent(login)}`, {
    redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(5_000)]),
    headers: { accept: 'application/json', 'user-agent': 'Cantilune' },
  })
  if (!response.ok) return undefined
  const parsed = githubPublicUserSchema.safeParse(await response.json())
  return parsed.success ? parsed.data : undefined
}

async function resolveGitHubRelayIdentity(login: string, signal: AbortSignal): Promise<OAuthIdentity> {
  const lower = login.toLowerCase()
  const fallbackEmail = `${lower}@users.noreply.github.com`
  let subject = `github:${lower}`
  let name = login
  let email = fallbackEmail
  let picture: string | undefined

  let profile: z.infer<typeof githubPublicUserSchema> | undefined
  try {
    profile = await fetchGitHubPublicProfile(login, signal)
  } catch (_error) {
    // Public GitHub profile enrichment is optional; fall back to the verified relay login.
  }

  if (profile !== undefined) {
    if (profile.id !== undefined) subject = String(profile.id)
    const resolvedName = profile.name?.trim() || profile.login?.trim() || login
    if (resolvedName !== '') name = resolvedName
    const validEmail = usableEmail(profile.email ?? undefined)
    if (validEmail !== undefined) email = validEmail
    picture = httpsPicture(profile.avatar_url ?? undefined)
  }

  return {
    subject,
    email,
    name,
    ...(picture === undefined ? {} : { picture }),
  }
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
  } catch (_error) {
    // Non-URL avatar strings are discarded so untrusted links never reach the profile.
    return undefined
  }
}

function abortableDelay(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) {
    return Promise.reject(signal.reason instanceof Error ? signal.reason : new Error('aborted'))
  }
  return new Promise((resolve, reject) => {
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(signal.reason instanceof Error ? signal.reason : new Error('aborted'))
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal.addEventListener('abort', onAbort, { once: true })
  })
}
