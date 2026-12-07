/** Host-side issuer OAuth. The broker exchanges codes and stores provider tokens. */
import { createHash, randomBytes } from 'node:crypto'
import { credentialKey, type CredentialProvider } from '@moonweaveai/cantilune-credentials'
import { accountHttpError, FeedAccountError } from './account-errors.ts'
import { FeishuOpenAccount } from './feishu-open-account.ts'
import { feishuWorkspaceSelection } from './feishu-selection.ts'
import { issuerNativeSource, issuerProvider, issuerReadSource, issuerSearchResource, type IssuerProvider } from './issuer-providers.ts'
import { openIssuerLoopback, type IssuerLoopback } from './issuer-loopback.ts'
import { KugouNativeAccount } from './kugou-native-account.ts'
import type { KugouReadLimits } from './kugou-native-feeds.ts'
import type { FeedAccountResult, FeedFlow, IssuerAuthorization, IssuerCompletionResult, IssuerConnection, IssuerProviderId, ParsedFeedItem, FeedItemBody } from './types.ts'

const KEY = credentialKey('feed-collector', 'issuer')
const SESSION_KEY = /^[A-Za-z0-9_-]{43}$/

interface StoredGrant {
  state: string
  account: string
  proof?: string
  broker?: string
}

interface StoredIssuers {
  version: 1
  grants: Partial<Record<IssuerProviderId, StoredGrant>>
}

interface Pending {
  view: IssuerAuthorization
  hint: string | undefined
  deadline: number
  previous: StoredGrant | undefined
  proof: string
  loopback?: IssuerLoopback
}

function keyOf(grant: StoredGrant): string {
  return createHash('sha256').update(grant.proof ?? grant.state).digest('base64url')
}

function grantOf(value: unknown): StoredIssuers | undefined {
  if (!value || typeof value !== 'object' || !('version' in value) || value.version !== 1 || !('grants' in value) || !value.grants || typeof value.grants !== 'object' || Array.isArray(value.grants)) return undefined
  const grants: StoredIssuers['grants'] = {}
  for (const [id, grant] of Object.entries(value.grants as Record<string, unknown>)) {
    const spec = issuerProvider(id)
    if (!spec || !grant || typeof grant !== 'object') return undefined
    if (!('state' in grant) || typeof grant.state !== 'string' || !('account' in grant) || typeof grant.account !== 'string') return undefined
    const proof = 'proof' in grant ? grant.proof : undefined
    const broker = 'broker' in grant ? grant.broker : undefined
    if (proof !== undefined && (typeof proof !== 'string' || !SESSION_KEY.test(proof))) return undefined
    if (broker !== undefined && typeof broker !== 'string') return undefined
    grants[spec.id] = { state: grant.state, account: grant.account, ...(proof && { proof }), ...(broker && { broker }) }
  }
  return { version: 1, grants }
}

function itemsOf(value: unknown): ParsedFeedItem[] {
  if (!value || typeof value !== 'object' || !('items' in value) || !Array.isArray(value.items)) throw new FeedAccountError('protocol')
  return value.items.map((item: unknown) => {
    if (!item || typeof item !== 'object' || !('id' in item) || typeof item.id !== 'string' || !('title' in item) || typeof item.title !== 'string') throw new FeedAccountError('protocol')
    const content = 'content' in item ? item.content : undefined
    const detail: FeedItemBody | undefined = content && typeof content === 'object'
      && 'format' in content && (content.format === 'text' || content.format === 'html')
      && 'text' in content && typeof content.text === 'string'
      ? { text: content.text, format: content.format, ...('truncated' in content && content.truncated === true && { truncated: true as const }) }
      : undefined
    return {
      id: item.id,
      ...(detail && { content: detail }),
      title: item.title,
      ...('summary' in item && typeof item.summary === 'string' ? { summary: item.summary } : {}),
      ...('url' in item && typeof item.url === 'string' ? { url: item.url } : {}),
      ...('publishedAt' in item && typeof item.publishedAt === 'string' ? { publishedAt: item.publishedAt } : {}),
    }
  })
}

function failure(error: unknown): FeedAccountResult<never> {
  return { ok: false, code: error instanceof FeedAccountError ? error.code : 'unavailable' }
}

function valueOf<T>(result: FeedAccountResult<T>): T | null {
  return result.ok ? result.value : null
}

/** One credential-backed connection per issuer. Only the Host can use the broker session. */
export class IssuerAccounts {
  private readonly pending = new Map<IssuerProviderId, Pending>()
  private readonly busy = new Set<IssuerProviderId>()
  private readonly broker: string
  private readonly feishuWorkspace: FeishuOpenAccount
  private readonly kugouNative: KugouNativeAccount

  constructor(
    private readonly store: Pick<CredentialProvider, 'readRecord' | 'modifyRecord'>,
    broker: string,
    private readonly lifetime: AbortSignal,
    private readonly authorizationTimeoutMs: number,
    private readonly fetchImpl: typeof fetch,
    private readonly requestTimeoutMs: number,
    kugouLimits: KugouReadLimits,
  ) {
    this.broker = new URL(broker).origin
    this.feishuWorkspace = new FeishuOpenAccount(store, lifetime, authorizationTimeoutMs, requestTimeoutMs, fetchImpl)
    this.kugouNative = new KugouNativeAccount(store, lifetime, requestTimeoutMs, fetchImpl, kugouLimits)
  }

  /** List connected issuer accounts without their session keys.
   * @returns Connected accounts from the configured broker.
   */
  async connections(): Promise<IssuerConnection[]> {
    const stored = await this.stored()
    const connections = Object.entries(stored.grants).flatMap(([id, grant]) => {
      const spec = issuerProvider(id)
      return spec && this.matchesBroker(grant) ? [{ provider: spec.id, account: grant.account }] : []
    })
    const locals = await Promise.all([this.feishuWorkspace.connection(), this.kugouNative.connection()].map(value =>
      value.catch((error: unknown) => {
        if (error instanceof FeedAccountError && error.code === 'storage') return undefined
        throw error
      })))
    return [...connections, ...locals.filter(value => value !== undefined)]
  }

  /** Partition collected items by credential generation.
   * @param provider - Issuer application id.
   * @param flow - Requested feed flow when the connection depends on the selection.
   * @param resource - Exact feed resource used to choose a Feishu grant.
   * @returns An opaque revision for the local grant, or null.
   */
  async accountKey(provider: IssuerProviderId, flow?: FeedFlow, resource?: string): Promise<string | null> {
    if (provider === 'kugou') return this.kugouNative.accountKey()
    const feishu = provider === 'feishu' && flow && feishuWorkspaceSelection(flow, resource)
    if (feishu) return this.feishuWorkspace.accountKey(feishu)
    const grant = (await this.stored()).grants[provider]
    if (this.busy.has(provider) || !this.matchesBroker(grant)) return null
    return keyOf(grant)
  }

  /** Start consent for one issuer application.
   * @param provider - Issuer application id.
   * @param hint - Account handle or supported server origin required before consent.
   * @returns Authorization view or null when consent cannot start.
   */
  async begin(provider: IssuerProviderId, hint?: string): Promise<IssuerAuthorization | null> {
    return valueOf(await this.beginResult(provider, hint))
  }

  /** Start consent, optionally keeping the previous grant until a verified replacement commits.
   * @param provider - Issuer application id.
   * @param hint - Bluesky handle, supported Pleroma/Akkoma origin, or Feishu workspace mode for a selected resource.
   * @param reconnect - Allow replacement of a saved grant.
   * @returns Browser-safe authorization view or a failure reason.
   */
  async beginResult(provider: IssuerProviderId, hint?: string, reconnect = false): Promise<FeedAccountResult<IssuerAuthorization>> {
    if (provider === 'kugou') return hint === undefined ? this.kugouNative.begin(reconnect) : { ok: false, code: 'invalid-input' }
    if (provider === 'feishu' && hint === 'workspace') return this.feishuWorkspace.begin(reconnect)
    const spec = issuerProvider(provider)
    if (!spec || (spec.hint === 'handle' && (!hint || !/^[A-Za-z0-9](?:[A-Za-z0-9.-]{0,88}[A-Za-z0-9])?$/.test(hint)))
      || (spec.sites && (!hint || !spec.sites.includes(hint)))) return { ok: false, code: 'invalid-input' }
    if (this.busy.has(provider)) return { ok: false, code: 'busy' }
    this.busy.add(provider)
    try {
      const previous = (await this.stored()).grants[provider]
      if (this.matchesBroker(previous) && !reconnect) return { ok: false, code: 'already-connected' }
      const current = this.pending.get(provider)
      if (current && current.deadline > Date.now() && current.hint === hint && current.previous?.state === previous?.state) {
        return { ok: true, value: current.view }
      }
      const state = `${provider}.${randomBytes(32).toString('base64url')}`
      const proof = randomBytes(32).toString('base64url')
      const deadline = Date.now() + this.authorizationTimeoutMs
      current?.loopback?.close()
      const loopback = spec.loopback ? await openIssuerLoopback(state,
        AbortSignal.any([this.lifetime, AbortSignal.timeout(this.authorizationTimeoutMs)]), async (callback) => {
          const response = await this.request('complete', { state, code: callback.code, ...(callback.denied && { denied: 'true' }) }, proof)
          await response.body?.cancel()
          return response.ok || response.status === 403
        }) : undefined
      try {
        const url = await this.authorizationUrl(spec, state, proof, hint, loopback?.port)
        this.lifetime.throwIfAborted()
        const view = { provider, state, url, expiresAt: new Date(deadline).toISOString() }
        this.pending.set(provider, { view, hint, deadline, previous, proof, ...(loopback && { loopback }) })
        return { ok: true, value: view }
      } catch (error) {
        loopback?.close()
        throw error
      }
    } catch (error) {
      return failure(error)
    } finally {
      this.busy.delete(provider)
    }
  }

  /** Confirm consent and commit the broker session locally.
   * @param state - Pending state returned by begin.
   * @returns Connected account, or null before consent or on failure.
   */
  async finish(state: string): Promise<IssuerConnection | null> {
    return valueOf(await this.finishResult(state))
  }

  /** Confirm consent without consuming an attempt while the browser is still open.
   * @param state - Pending state returned by begin.
   * @returns Verified account or a failure reason. A pending result can be retried.
   */
  async finishResult(state: string): Promise<IssuerCompletionResult> {
    if (KugouNativeAccount.uses(state)) return this.kugouNative.finish(state)
    if (FeishuOpenAccount.uses(state)) return this.feishuWorkspace.finish(state)
    const spec = issuerProvider(state.split('.', 1)[0] ?? '')
    if (!spec) return { ok: false, code: 'invalid-input' }
    const provider = spec.id
    const pending = this.pending.get(provider)
    if (!pending || pending.view.state !== state || pending.deadline <= Date.now()) return { ok: false, code: 'expired' }
    if (this.busy.has(provider)) return { ok: false, code: 'busy' }
    this.busy.add(provider)
    try {
      const account = await this.accountStatus(state, pending.proof)
      if (this.matchesBroker(pending.previous)) await this.drop(pending.previous.state, pending.previous.proof, true)
      const saved = await this.modify((stored) => {
        if (stored.grants[provider]?.state !== pending.previous?.state) return
        stored.grants[provider] = { state, account, proof: pending.proof, broker: this.broker }
        return stored
      })
      if (saved?.grants[provider]?.state !== state) return { ok: false, code: 'already-connected' }
      pending.loopback?.close()
      this.pending.delete(provider)
      return { ok: true, value: { provider, account } }
    } catch (error) {
      if (error instanceof FeedAccountError && (error.code === 'denied' || error.code === 'expired')) this.pending.delete(provider)
      return failure(error)
    } finally {
      this.busy.delete(provider)
    }
  }

  /** Drop the broker session before clearing the local grant. Failed remote revocation is retryable.
   * @param provider - Issuer application id.
   * @param mode - Workspace mode removes the Feishu OpenAPI user grant.
   * @returns Whether the local connection is gone.
   */
  async disconnect(provider: IssuerProviderId, mode?: 'workspace'): Promise<boolean> {
    if (mode === 'workspace') return provider === 'feishu' && this.feishuWorkspace.disconnect()
    if (provider === 'kugou') return this.kugouNative.disconnect()
    if (this.busy.has(provider)) return false
    this.busy.add(provider)
    try {
      const grant = (await this.stored()).grants[provider]
      const pending = this.pending.get(provider)
      if (pending) {
        pending.loopback?.close()
        await this.drop(pending.view.state, pending.proof, true)
        this.pending.delete(provider)
      }
      if (!grant) return true
      if (this.matchesBroker(grant)) await this.drop(grant.state, grant.proof)
      const saved = await this.modify((stored) => {
        if (stored.grants[provider]?.state !== grant.state) return
        const { [provider]: _removed, ...grants } = stored.grants
        return { ...stored, grants }
      })
      return !saved?.grants[provider]
    } catch {
      return false
    } finally {
      this.busy.delete(provider)
    }
  }

  /** Read an authorized issuer flow. The broker returns items and handles token refresh.
   * @param provider - Issuer application id.
   * @param flow - Flow supported by that application.
   * @param signal - Cancellation for this read. Host disposal always cancels it.
   * @param resource - Selected channel, project, sender, or file for resource flows.
   * @param sourceName - Exact catalog source.
   * @param expectedKey - Account generation selected by the caller for this read.
   * @returns Items, or null when the grant is absent or replaced while reading.
   */
  async read(provider: IssuerProviderId, flow: FeedFlow, signal?: AbortSignal, resource?: string, sourceName?: string,
    expectedKey?: string): Promise<readonly ParsedFeedItem[] | null> {
    const spec = issuerProvider(provider)
    if (!spec) return null
    const selected = sourceName ?? (spec.sourceNames.length === 1 ? spec.sourceName : undefined)
    if (selected === undefined || !spec.flowsBySource[selected]?.includes(flow)) return null
    if (provider === 'kugou') {
      return (flow === 'F2' && resource === undefined || flow === 'F6' && resource === 'history')
        ? this.kugouNative.read(flow, signal, expectedKey) : null
    }
    const feishu = provider === 'feishu' && feishuWorkspaceSelection(flow, resource)
    if (feishu) return this.feishuWorkspace.read(feishu, signal, expectedKey)
    const source = issuerReadSource(selected)
    return this.readAuthenticated(provider, 'read', { flow, ...(resource && { resource }), ...(source && { source }) }, signal, expectedKey)
  }

  /** Search the issuer's native index with the current owner grant.
   * @param provider - Issuer application id with native search.
   * @param sourceName - Exact catalog source with native search.
   * @param query - Bounded search text.
   * @param signal - Cancellation for this search.
   * @param expectedKey - Account generation authorized by the caller, or absent for an unconstrained local caller.
   * @param resource - Exact provider scope for a search that requires one.
   * @returns Items, or null when there is no current grant or search operation.
   */
  async search(provider: IssuerProviderId, sourceName: string, query: string, signal: AbortSignal, expectedKey?: string,
    resource?: string): Promise<readonly ParsedFeedItem[] | null> {
    const spec = issuerProvider(provider)
    const native = spec && issuerNativeSource(spec, sourceName)
    if (!native?.searchFlow) return null
    const selected = issuerSearchResource(native, resource)
    if (selected === null) return null
    return this.readAuthenticated(provider, 'search', { query, source: native.source, ...(selected && { resource: selected }) }, signal, expectedKey)
  }

  /** Read the native body of one retained issuer item.
   * @param provider - Issuer application id with native detail.
   * @param sourceName - Exact catalog source with native detail.
   * @param id - Item identifier from a previous feed response.
   * @param signal - Cancellation for this read.
   * @param expectedKey - Account generation that supplied the item, or absent for an unconstrained local caller.
   * @param resource - Original exact feed selector for providers whose detail access is scoped to that selection.
   * @returns Item body when the grant and item are current, or null.
   */
  async detail(provider: IssuerProviderId, sourceName: string, id: string, signal: AbortSignal, expectedKey?: string,
    resource?: string): Promise<FeedItemBody | null> {
    const spec = issuerProvider(provider)
    const native = spec && issuerNativeSource(spec, sourceName)
    if (!native?.detail || (native.detailSelection && resource === undefined)) return null
    const items = await this.readAuthenticated(provider, 'detail', { id, source: native.source,
      ...(native.detailSelection && resource !== undefined && { resource }) }, signal, expectedKey)
    if (items === null) return null
    const item = items[0]
    if (items.length !== 1 || item?.id !== id) throw new FeedAccountError('protocol')
    if (native.detail === 'summary') return item.summary ? { text: item.summary, format: 'text' } : null
    return item.content ?? null
  }

  private async readAuthenticated(
    provider: IssuerProviderId, operation: 'read' | 'search' | 'detail', body: Record<string, string>, signal?: AbortSignal,
    expectedKey?: string,
  ): Promise<readonly ParsedFeedItem[] | null> {
    if (this.busy.has(provider)) return null
    const grant = (await this.stored()).grants[provider]
    if (!this.matchesBroker(grant) || (expectedKey !== undefined && expectedKey !== keyOf(grant))) return null
    const response = await this.request(operation, { state: grant.state, ...body }, grant.proof, signal)
    if (response.status === 404 && operation === 'read') throw new FeedAccountError('reconnect-required')
    const items = itemsOf(await this.json(response))
    const current = (await this.stored()).grants[provider]
    signal?.throwIfAborted()
    this.lifetime.throwIfAborted()
    return !this.busy.has(provider) && this.matchesBroker(current) && current.state === grant.state
      && keyOf(current) === keyOf(grant) ? items : null
  }

  private async authorizationUrl(spec: IssuerProvider, state: string, proof: string, hint?: string,
    loopbackPort?: number): Promise<string> {
    const verifier = randomBytes(32).toString('base64url')
    if (spec.brokerStart) {
      const fields = spec.hint === 'handle' ? { state, handle: hint, verifier }
        : { state, ...(spec.sites && { site: hint }), ...(loopbackPort && { redirectPort: String(loopbackPort) }) }
      const body = await this.json(await this.request('start', fields, proof))
      if (!body || typeof body !== 'object' || !('url' in body) || typeof body.url !== 'string' || !('proofRequired' in body) || body.proofRequired !== true) throw new FeedAccountError('protocol')
      const url = new URL(body.url)
      const allowed = spec.id === 'bluesky'
        ? url.hostname === 'bsky.social' || url.hostname.endsWith('.bsky.social') || url.hostname.endsWith('.bsky.network')
        : url.origin === (spec.sites ? hint : new URL(spec.authorize).origin) && url.pathname === new URL(spec.authorize).pathname
      if (url.protocol !== 'https:' || url.username || url.password || url.port || !allowed
        || (loopbackPort !== undefined && url.searchParams.get('redirect_uri') !== `http://127.0.0.1:${loopbackPort}/oauth/callback`)) {
        throw new FeedAccountError('protocol')
      }
      return url.href
    }
    const prepared = await this.json(await this.request('prepare', { state, verifier }, proof))
    if (!prepared || typeof prepared !== 'object' || !('ok' in prepared) || prepared.ok !== true || !('proofRequired' in prepared) || prepared.proofRequired !== true) throw new FeedAccountError('protocol')
    const url = new URL(spec.authorize)
    const clientId = 'clientId' in prepared && typeof prepared.clientId === 'string' ? prepared.clientId : spec.clientId
    if (!clientId || !/^[A-Za-z0-9_.-]{1,256}$/.test(clientId)) throw new FeedAccountError('protocol')
    url.searchParams.set('client_id', clientId)
    url.searchParams.set('redirect_uri', new URL('/oauth/feeds/callback', this.broker).href)
    url.searchParams.set('response_type', 'code')
    if (spec.scope) url.searchParams.set(spec.userScope ? 'user_scope' : 'scope', spec.scope)
    url.searchParams.set('state', state)
    for (const [key, value] of Object.entries(spec.extra ?? {})) url.searchParams.set(key, value)
    if (spec.pkce) {
      url.searchParams.set('code_challenge', createHash('sha256').update(verifier).digest('base64url'))
      url.searchParams.set('code_challenge_method', 'S256')
    }
    return url.href
  }

  private matchesBroker(grant: StoredGrant | undefined): grant is StoredGrant {
    // Legacy sessions lack an origin and were issued through the shipped broker.
    return !!grant && (grant.broker ?? 'https://auth.moonweaveai.org') === this.broker
  }

  private async stored(): Promise<StoredIssuers> {
    try {
      const record = await this.store.readRecord(KEY)
      if (!record) return { version: 1, grants: {} }
      const stored = record.kind === 'grant' && grantOf(record.payload)
      if (!stored) throw new FeedAccountError('storage')
      return stored
    } catch {
      throw new FeedAccountError('storage')
    }
  }

  private async modify(mutate: (stored: StoredIssuers) => StoredIssuers | undefined): Promise<StoredIssuers | undefined> {
    try {
      const saved = await this.store.modifyRecord(KEY, (current) => {
        this.lifetime.throwIfAborted()
        const stored = current ? (current.kind === 'grant' && grantOf(current.payload)) : { version: 1 as const, grants: {} }
        if (!stored) throw new FeedAccountError('storage')
        const next = mutate(stored)
        return Promise.resolve(next && { kind: 'grant', payload: { version: next.version, grants: next.grants } })
      })
      return saved?.kind === 'grant' ? grantOf(saved.payload) : undefined
    } catch {
      throw new FeedAccountError('storage')
    }
  }

  private async accountStatus(state: string, proof: string): Promise<string> {
    const response = await this.request('status', { state }, proof)
    if (response.status === 410) throw new FeedAccountError('expired')
    if (response.status === 202) throw new FeedAccountError('pending')
    const body = await this.json(response)
    if (!body || typeof body !== 'object' || !('account' in body) || typeof body.account !== 'string' || !body.account) throw new FeedAccountError('protocol')
    return body.account
  }

  private async drop(state: string, proof: string | undefined, retireOnly = false): Promise<void> {
    const response = await this.request('disconnect', { state, ...(retireOnly && { retireOnly: 'true' }) }, proof)
    if (!response.ok && response.status !== 404) throw new FeedAccountError(accountHttpError(response.status))
  }

  private async request(endpoint: string, body: Record<string, string | undefined>, proof?: string,
    signal?: AbortSignal): Promise<Response> {
    const headers = { 'content-type': 'application/json', accept: 'application/json', ...(proof && { authorization: `Bearer ${proof}` }) }
    // The deployed legacy status endpoint uses GET. A broker supporting proof must
    // also check the authorization header before returning the account identity.
    const url = new URL(`/oauth/feeds/${endpoint}`, this.broker)
    if (endpoint === 'status' && body.state) url.searchParams.set('state', body.state)
    return this.fetchImpl(url, {
      method: endpoint === 'status' ? 'GET' : 'POST',
      headers,
      ...(endpoint !== 'status' && { body: JSON.stringify(body) }),
      redirect: 'error',
      signal: AbortSignal.any([this.lifetime, AbortSignal.timeout(this.requestTimeoutMs), ...(signal ? [signal] : [])]),
    })
  }

  private async json(response: Response): Promise<unknown> {
    if (!response.ok) throw new FeedAccountError(accountHttpError(response.status))
    const reader = response.body?.getReader()
    if (!reader) throw new FeedAccountError('protocol')
    const decoder = new TextDecoder()
    let size = 0
    let text = ''
    let body: unknown
    try {
      for (;;) {
        const chunk = await reader.read()
        if (chunk.done) break
        size += chunk.value.byteLength
        if (size > 524_288) throw new FeedAccountError('protocol')
        text += decoder.decode(chunk.value, { stream: true })
      }
      body = JSON.parse(text + decoder.decode())
    } catch {
      throw new FeedAccountError('protocol')
    } finally {
      await reader.cancel()
    }
    if (body && typeof body === 'object' && ('access_token' in body || 'token' in body || 'refresh_token' in body)) throw new FeedAccountError('protocol')
    return body
  }
}
