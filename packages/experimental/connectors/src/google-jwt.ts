/**
 * Verification of the OpenID Connect token that Google Pub/Sub attaches to push deliveries: RS256 signature
 * against Google's published keys, issuer, audience, service account, and expiry.
 * @module @moonweaveai/cantilune-experimental-connectors/google-jwt
 */

import { createPublicKey, verify, type JsonWebKey } from 'node:crypto'
import type { Clock } from '@moonweaveai/cantilune-util-time'
import { ConnectorError } from './errors.ts'
import { getArray, getString, isObject, parseJson } from './json.ts'
import type { HttpClient } from './types.ts'

/** What a push token must state. */
export interface JwtPolicy {
  /** Required `aud` claim. */
  readonly audience: string
  /** Accepted `iss` claims. */
  readonly issuers: readonly string[]
  /** Required verified `email` claim: the service account the subscription pushes as. */
  readonly email: string
  /** Allowed clock difference in milliseconds. */
  readonly skewMs: number
}

function refuse(): never {
  throw new ConnectorError('push token refused', 'CONNECTOR_PUSH_UNAUTHENTICATED')
}

/** Cache of Google's signing keys, fetched through the injected HTTP client. */
export class GoogleKeys {
  private keys = new Map<string, JsonWebKey>()
  private fetchedAt = Number.NEGATIVE_INFINITY

  /**
   * @param url - JWKS URL.
   * @param http - HTTP client.
   * @param clock - time source.
   * @param refreshMs - minimum time between fetches; an unknown key id or an aged cache fetches again after it.
   */
  constructor(
    private readonly url: string,
    private readonly http: HttpClient,
    private readonly clock: Clock,
    private readonly refreshMs: number,
  ) {}

  /**
   * Find the key for a key id.
   * @param kid - `kid` of the token header.
   * @param signal - cancels a fetch.
   * @returns the key, or `undefined` when Google does not publish it.
   * @throws ConnectorError `CONNECTOR_PROVIDER_FAILED` when the key set cannot be fetched.
   */
  async find(kid: string, signal: AbortSignal): Promise<JsonWebKey | undefined> {
    const known = this.keys.get(kid)
    const now = this.clock.now().getTime()
    if (known !== undefined && now - this.fetchedAt < this.refreshMs) return known
    if (known === undefined && now - this.fetchedAt < this.refreshMs) return undefined
    const response = await this.http({ method: 'GET', url: this.url, headers: { accept: 'application/json' }, signal })
    const body = response.status === 200 ? parseJson(response.body) : undefined
    if (body === undefined) throw new ConnectorError('google signing keys could not be fetched', 'CONNECTOR_PROVIDER_FAILED')
    const next = new Map<string, JsonWebKey>()
    for (const entry of getArray(body, 'keys')) {
      const id = getString(entry, 'kid')
      if (isObject(entry) && id !== '') next.set(id, entry)
    }
    this.keys = next
    this.fetchedAt = now
    return next.get(kid)
  }
}

/**
 * Verify a Pub/Sub push token.
 * @param token - the bearer token.
 * @param keys - signing key source.
 * @param policy - required claims.
 * @param clock - time source.
 * @param signal - cancels a key fetch.
 * @returns resolution when every check passes.
 * @throws ConnectorError `CONNECTOR_PUSH_UNAUTHENTICATED` for any failed check, without saying which;
 *   `CONNECTOR_PROVIDER_FAILED` when keys cannot be fetched.
 */
export async function verifyPushToken(
  token: string,
  keys: GoogleKeys,
  policy: JwtPolicy,
  clock: Clock,
  signal: AbortSignal,
): Promise<void> {
  const parts = token.split('.')
  if (parts.length !== 3) return refuse()
  const [headerPart = '', payloadPart = '', signaturePart = ''] = parts
  const header = parseJson(Buffer.from(headerPart, 'base64url').toString('utf8'))
  const kid = getString(header, 'kid')
  if (getString(header, 'alg') !== 'RS256' || kid === '') return refuse()
  const jwk = await keys.find(kid, signal)
  if (jwk === undefined) return refuse()
  let valid = false
  try {
    valid = verify('RSA-SHA256', Buffer.from(`${headerPart}.${payloadPart}`), createPublicKey({ key: jwk, format: 'jwk' }), Buffer.from(signaturePart, 'base64url'))
  } catch (error: unknown) {
    // A malformed key or signature is the same refusal as a wrong one.
    void error
  }
  if (!valid) return refuse()
  const claims = parseJson(Buffer.from(payloadPart, 'base64url').toString('utf8'))
  if (!isObject(claims)) return refuse()
  const audience = claims.aud
  const now = clock.now().getTime()
  const expires = claims.exp
  if (!policy.issuers.includes(getString(claims, 'iss'))) return refuse()
  if (audience !== policy.audience && !(Array.isArray(audience) && audience.includes(policy.audience))) return refuse()
  if (getString(claims, 'email') !== policy.email || claims.email_verified !== true) return refuse()
  if (typeof expires !== 'number' || expires * 1000 + policy.skewMs <= now) return refuse()
  return undefined
}
