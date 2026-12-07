/** Host-owned Mastodon OAuth and authorized feed reads. */
import { createHash, randomBytes } from 'node:crypto'
import { accountHttpError, FeedAccountError } from './account-errors.ts'
import { brandString } from '@moonweaveai/cantilune-brand'
import { credentialKey, type CredentialProvider } from '@moonweaveai/cantilune-credentials'
import type { HttpFetchProvider } from '@moonweaveai/cantilune-web-fetch-http'
import {
  mastodonAuthorizeUrl, mastodonEndpoint, mastodonOrigin,
  mastodonRegistrationFields, mastodonRevokeFields, mastodonTokenFields, parseMastodonAccountId,
  parseMastodonRegistration, parseMastodonStatuses, parseMastodonToken, requireMastodonOAuthMetadata,
} from './routes/mastodon-account.ts'
import type { FeedAccountResult, MastodonAttemptId, MastodonAuthorization, MastodonConnection, ParsedFeedItem } from './types.ts'

const KEY = credentialKey('feed-collector', 'mastodon')
const REDIRECT = 'urn:ietf:wg:oauth:2.0:oob'

interface Grant extends MastodonConnection {
  version: 1
  clientId: string
  clientSecret: string
  accessToken: string
}

interface Attempt {
  view: MastodonAuthorization
  origin: string
  clientId: string
  clientSecret: string
  verifier: string
  deadline: number
  previous: Grant | undefined
  redirectUri: string
  scopes: string
  relay?: { state: string; proof: string }
}

interface Relay {
  broker: string
  fetchImpl: typeof fetch
  timeoutMs: number
}

function grantOf(value: unknown): Grant | undefined {
  if (!value || typeof value !== 'object' || !('version' in value) || value.version !== 1
    || !('origin' in value) || typeof value.origin !== 'string'
    || !('accountId' in value) || typeof value.accountId !== 'string' || !value.accountId
    || !('clientId' in value) || typeof value.clientId !== 'string' || !value.clientId
    || !('clientSecret' in value) || typeof value.clientSecret !== 'string' || !value.clientSecret
    || !('accessToken' in value) || typeof value.accessToken !== 'string' || !value.accessToken) return undefined
  if (mastodonOrigin(value.origin) !== value.origin) throw new Error('Invalid stored Mastodon origin')
  return {
    version: 1, origin: value.origin, accountId: value.accountId,
    clientId: value.clientId, clientSecret: value.clientSecret, accessToken: value.accessToken,
  }
}

function grantKey(grant: Grant): string {
  return createHash('sha256').update(grant.accessToken).digest('base64url')
}

/** One credential-backed Mastodon account per Host owner. */
export class MastodonAccount {
  private attempt: Attempt | undefined
  private busy = false
  private generation = 0

  constructor(
    private readonly store: Pick<CredentialProvider, 'readRecord' | 'modifyRecord'>,
    private readonly fetcher: Pick<HttpFetchProvider, 'fetchPinned'>,
    private readonly lifetime: AbortSignal,
    private readonly authorizationTimeoutMs: number,
    private readonly relay?: Relay,
  ) {}

  /** Get the safe account identity.
   * @returns Connected account identity, or null before consent.
   */
  async connection(): Promise<MastodonConnection | null> {
    const grant = await this.grant()
    return grant ? { origin: grant.origin, accountId: grant.accountId } : null
  }

  /** Partition retained statuses by credential generation.
   * @returns An opaque revision for the current grant, or null while it changes.
   */
  async accountKey(): Promise<string | null> {
    if (this.busy) return null
    const grant = await this.grant()
    return grant && !this.isBusy() ? grantKey(grant) : null
  }

  /** Register an application and create a PKCE authorization request.
   * @param site - HTTPS Mastodon instance origin.
   * @param reconnect - Allow replacement of an existing grant after verification.
   * @returns Browser authorization view, or null when an operation cannot start.
   */
  async begin(site: string, reconnect = false): Promise<MastodonAuthorization | null> {
    if (this.busy || site.length > 2048) return null
    this.busy = true
    try {
      const origin = mastodonOrigin(site.trim())
      const previous = await this.grant()
      if (previous && !reconnect) return null
      if (this.attempt?.origin === origin && this.attempt.previous?.accessToken === previous?.accessToken
        && this.attempt.deadline > Date.now()) return this.attempt.view
      this.attempt = undefined
      const scopes = requireMastodonOAuthMetadata(await this.request(origin, 'metadata'), origin)
      const redirectUri = this.relay ? new URL('/oauth/feeds/callback', this.relay.broker).href : REDIRECT
      const registration = await this.request(origin, 'registration', mastodonRegistrationFields('Cantilune', redirectUri, scopes))
      const credentials = parseMastodonRegistration(registration)
      const verifier = randomBytes(32).toString('base64url')
      const challenge = createHash('sha256').update(verifier).digest('base64url')
      const id = brandString<MastodonAttemptId>(randomBytes(32).toString('base64url'))
      const deadline = Date.now() + this.authorizationTimeoutMs
      const relay = this.relay ? { state: `mastodon.${id}`, proof: randomBytes(32).toString('base64url') } : undefined
      if (relay) {
        const response = await this.relayRequest('prepare', relay)
        if (!response.ok) return null
        const prepared: unknown = await response.json()
        if (!prepared || typeof prepared !== 'object' || !('proofRequired' in prepared) || prepared.proofRequired !== true) return null
      }
      const url = mastodonAuthorizeUrl(origin, credentials.clientId, redirectUri, relay?.state ?? id, challenge, scopes)
      this.lifetime.throwIfAborted()
      const view: MastodonAuthorization = { id, url: url.href, expiresAt: new Date(deadline).toISOString(), ...(relay && { completion: 'automatic' as const }) }
      this.attempt = { view, origin, ...credentials, verifier, deadline, previous, redirectUri, scopes, ...(relay && { relay }) }
      return view
    } catch {
      return null
    } finally {
      this.busy = false
    }
  }

  /** Complete an older out-of-band authorization that displays its code in the browser.
   * @param id - Pending authorization identifier.
   * @param code - Single-use authorization code shown to the owner.
   * @returns Verified identity after the credential commits, or null on failure.
   */
  async finish(id: MastodonAttemptId, code: string): Promise<MastodonConnection | null> {
    const attempt = this.attempt
    if (this.busy || attempt?.view.id !== id || attempt.relay || attempt.deadline <= Date.now() || !code.trim()
      || code.length > 2048) return null
    this.busy = true
    this.attempt = undefined
    try {
      const result = await this.redeem(attempt, code.trim())
      return result.ok ? result.value : null
    } finally {
      this.busy = false
    }
  }

  /** Claim the browser callback and exchange it directly with the selected Mastodon instance.
   * @param id - Pending automatic authorization identifier.
   * @returns Verified identity or a typed outcome. Poll again only while consent is pending.
   */
  async finishResult(id: MastodonAttemptId): Promise<FeedAccountResult<MastodonConnection>> {
    const attempt = this.attempt
    if (attempt?.view.id !== id || attempt.deadline <= Date.now()) return { ok: false, code: 'expired' }
    if (!attempt.relay) return { ok: false, code: 'invalid-input' }
    if (this.busy) return { ok: false, code: 'busy' }
    this.busy = true
    try {
      const response = await this.relayRequest('claim', attempt.relay)
      if (response.status === 202) return { ok: false, code: 'pending' }
      this.attempt = undefined
      if (response.status === 410) return { ok: false, code: 'expired' }
      if (!response.ok) return { ok: false, code: accountHttpError(response.status) }
      const value: unknown = await response.json()
      if (!value || typeof value !== 'object' || !('code' in value) || typeof value.code !== 'string'
        || !value.code || value.code.length > 4096) return { ok: false, code: 'protocol' }
      return await this.redeem(attempt, value.code)
    } catch {
      this.attempt = undefined
      return { ok: false, code: 'unavailable' }
    } finally {
      this.busy = false
    }
  }

  private isBusy(): boolean { return this.busy }

  private async redeem(attempt: Attempt, code: string): Promise<FeedAccountResult<MastodonConnection>> {
    const { origin, clientId, clientSecret, redirectUri } = attempt
    let accessToken: string | undefined
    try {
      const response = await this.request(origin, 'token', mastodonTokenFields(clientId, clientSecret, redirectUri, code, attempt.verifier))
      const token = parseMastodonToken(response)
      accessToken = token.accessToken
      const expected = attempt.scopes.split(' ')
      if (token.scopes.length !== expected.length || expected.some(scope => !token.scopes.includes(scope))) {
        throw new FeedAccountError('denied')
      }
      const accountId = parseMastodonAccountId(await this.request(origin, 'verify', undefined, accessToken))
      const grant: Grant = { version: 1, origin, clientId, clientSecret, accessToken, accountId }
      const saved = await this.store.modifyRecord(KEY, async (current) => {
        this.lifetime.throwIfAborted()
        const stored = current?.kind === 'grant' ? grantOf(current.payload) : undefined
        if (stored?.accessToken !== attempt.previous?.accessToken) return undefined
        if (stored && stored.accessToken !== accessToken) {
          await this.revoke(stored.origin, stored.clientId, stored.clientSecret, stored.accessToken)
        }
        return { kind: 'grant', payload: grant }
      })
      if (saved?.kind !== 'grant' || grantOf(saved.payload)?.accessToken !== accessToken) throw new FeedAccountError('already-connected')
      accessToken = undefined
      this.generation++
      return { ok: true, value: { origin, accountId } }
    } catch (error) {
      if (accessToken && accessToken !== attempt.previous?.accessToken) {
        try { await this.revoke(origin, clientId, clientSecret, accessToken) }
        catch (revokeError) { void revokeError /* No local grant exists for this token. */ }
      }
      return { ok: false, code: error instanceof FeedAccountError ? error.code : 'unavailable' }
    }
  }

  private async relayRequest(operation: 'prepare' | 'claim', { state, proof }: NonNullable<Attempt['relay']>): Promise<Response> {
    const relay = this.relay
    if (!relay) throw new FeedAccountError('unavailable')
    return relay.fetchImpl(new URL(`/oauth/feeds/${operation}`, relay.broker), {
      method: 'POST',
      headers: { authorization: `Bearer ${proof}`, 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ state }),
      redirect: 'error',
      signal: AbortSignal.any([this.lifetime, AbortSignal.timeout(relay.timeoutMs)]),
    })
  }

  /** Revoke the connected account and atomically replace its local secret with an empty marker.
   * @returns Whether the stored account is disconnected.
   */
  async disconnect(): Promise<boolean> {
    if (this.busy) return false
    this.busy = true
    this.attempt = undefined
    this.generation++
    try {
      const grant = await this.grant()
      if (!grant) return true
      await this.revoke(grant.origin, grant.clientId, grant.clientSecret, grant.accessToken)
      const saved = await this.store.modifyRecord(KEY, current =>
        Promise.resolve(current?.kind === 'grant' && grantOf(current.payload)?.accessToken === grant.accessToken
          ? { kind: 'grant', payload: { version: 1, disconnected: true } }
          : undefined))
      return saved?.kind !== 'grant' || !grantOf(saved.payload)
    } catch {
      return false
    } finally {
      this.busy = false
    }
  }

  /** Read an authorized feed without caching the returned statuses.
   * @param flow - Authorized home timeline or bookmarks flow.
   * @param signal - Optional cancellation for this read.
   * @returns Items, or null when no grant is current.
   */
  async read(flow: 'F2' | 'F6', signal?: AbortSignal): Promise<readonly ParsedFeedItem[] | null> {
    const generation = this.generation
    if (this.busy) return null
    const grant = await this.grant()
    if (!grant || generation !== this.generation) return null
    const items = parseMastodonStatuses(await this.request(grant.origin, flow === 'F2' ? 'home' : 'bookmarks', undefined, grant.accessToken, signal), 'owner')
    const current = await this.grant()
    return generation === this.generation && current?.accessToken === grant.accessToken ? items : null
  }

  /** Search public posts indexed by the connected instance under its authorized grant.
   * @param query - Exact search terms to send to the provider.
   * @param origin - Connected instance selected before the operation was authorized.
   * @param accountKey - Grant revision sampled before the operation was authorized.
   * @param signal - Cancellation for the search.
   * @returns Public search results, or null when the same grant is no longer current.
   */
  async search(query: string, origin: string, accountKey: string, signal: AbortSignal): Promise<readonly ParsedFeedItem[] | null> {
    const grant = await this.grant()
    if (!grant || this.busy || grant.origin !== origin || grantKey(grant) !== accountKey) return null
    const url = new URL('/api/v2/search', grant.origin)
    url.search = new URLSearchParams({ q: query, type: 'statuses', limit: '20' }).toString()
    const value = await this.requestJson(url, undefined, grant.accessToken, signal)
    const current = await this.grant()
    if (!current || this.isBusy() || current.origin !== origin || grantKey(current) !== accountKey) return null
    if (!value || typeof value !== 'object' || !('statuses' in value) || !Array.isArray(value.statuses)) {
      throw new FeedAccountError('protocol', 'Invalid Mastodon search response')
    }
    const posts = value.statuses.filter((status: unknown) => status && typeof status === 'object'
      && 'visibility' in status && status.visibility === 'public' && (!('reblog' in status) || !status.reblog))
    return parseMastodonStatuses(posts, 'public')
  }

  private async grant(): Promise<Grant | undefined> {
    const record = await this.store.readRecord(KEY)
    return record?.kind === 'grant' ? grantOf(record.payload) : undefined
  }

  private async revoke(origin: string, clientId: string, clientSecret: string, accessToken: string): Promise<void> {
    await this.request(origin, 'revoke', mastodonRevokeFields(clientId, clientSecret, accessToken))
  }

  private async request(
    origin: string, endpoint: Parameters<typeof mastodonEndpoint>[1], form?: URLSearchParams, token?: string, signal?: AbortSignal,
  ): Promise<unknown> {
    return this.requestJson(mastodonEndpoint(origin, endpoint), form, token, signal, endpoint === 'revoke')
  }

  private async requestJson(url: URL, form?: URLSearchParams, token?: string, signal?: AbortSignal, allowEmpty = false): Promise<unknown> {
    const result = await this.fetcher.fetchPinned({
      url: url.href,
      method: form ? 'POST' : 'GET',
      ...(form && { body: form.toString() }),
      ...(token && { authorization: `Bearer ${token}` }),
    }, signal ? AbortSignal.any([this.lifetime, signal]) : this.lifetime)
    if (result.statusCode < 200 || result.statusCode >= 300) throw new FeedAccountError(accountHttpError(result.statusCode), 'Mastodon request failed')
    if (result.truncated) throw new FeedAccountError('protocol', 'Mastodon response exceeded the read limit')
    if (allowEmpty) return undefined
    if (result.body.kind !== 'text') throw new Error('Invalid Mastodon response type')
    return JSON.parse(result.body.content)
  }
}
