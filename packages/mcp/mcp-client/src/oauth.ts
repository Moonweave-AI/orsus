/**
 * OAuth 2.1 sign-in for Streamable HTTP MCP servers: PKCE authorization, token refresh through the MCP SDK, and RFC 7009
 * revocation. Client registration, tokens and the PKCE verifier persist as one `grant` credential record per server, so
 * a restart keeps the sign-in and the credential store's access grants decide who may read it.
 *
 * @module
 */

import { randomBytes } from 'node:crypto'
import {
  auth, discoverOAuthServerInfo, type FetchLike, type OAuthClientMetadata, type OAuthClientProvider,
  type OAuthDiscoveryState, type StoredOAuthClientInformation, type StoredOAuthTokens,
} from '@modelcontextprotocol/client'
import { credentialKey, type CredentialProvider } from '@moonweaveai/orsus-credentials'

/** Credential record owner scope of every MCP sign-in. */
const OAUTH_SCOPE = 'mcp-client'

/** Everything one server's sign-in persists. */
export interface McpOAuthRecord {
  /** Client registered with the authorization server (dynamic registration or pre-registered). */
  clientInformation?: StoredOAuthClientInformation
  tokens?: StoredOAuthTokens
  /** PKCE verifier of the authorization request in flight. */
  codeVerifier?: string
  /** `state` of the authorization request in flight, checked when the callback returns. */
  state?: string
  /** SEP-2352 discovery state captured at redirect time and checked on callback. */
  discoveryState?: OAuthDiscoveryState
  /** Unix milliseconds when the tokens were saved, for expiry display. */
  savedAt?: number
}

/** Durable storage of one server's {@link McpOAuthRecord}. */
export interface McpOAuthStore {
  /** @returns the stored record, or undefined before any sign-in. */
  read(): Promise<McpOAuthRecord | undefined>
  /**
   * Replace the record atomically with respect to other writers.
   * @param change - maps the current record (empty when none) to the next one.
   */
  update(change: (current: McpOAuthRecord) => McpOAuthRecord): Promise<void>
  /** Remove the record. */
  clear(): Promise<void>
}

/**
 * Store a server's sign-in as a `grant` record in the credential store, under `mcp-client/<serverName>`.
 * @param credentials - the composition's credential provider.
 * @param serverName - the MCP server's configured namespace.
 * @returns the store; its writes use the provider's serialized read-modify-write,
 * so concurrent token refreshes cannot lose a rotated refresh token.
 */
export function credentialOAuthStore(credentials: CredentialProvider, serverName: string): McpOAuthStore {
  const key = credentialKey(OAUTH_SCOPE, serverName)
  return {
    async read() {
      const record = await credentials.readRecord(key)
      return record?.kind === 'grant' ? record.payload as McpOAuthRecord : undefined
    },
    async update(change) {
      await credentials.modifyRecord(key, async (current) => {
        const before = current?.kind === 'grant' ? current.payload as McpOAuthRecord : {}
        return await Promise.resolve({ kind: 'grant', payload: change(before) })
      })
    },
    clear: () => credentials.deleteRecord(key),
  }
}

/** Where and how one server signs in. */
export interface McpOAuthOptions {
  /** The server's MCP endpoint. */
  serverUrl: string
  store: McpOAuthStore
  /** Callback URL the authorization server returns the person to; the host application serves it. */
  redirectUrl: string
  /** Space-separated scopes to request; absent lets the SDK select from the server's challenge and metadata. */
  scope?: string
  /** Name shown on the consent screen. */
  clientName?: string
  /** HTTPS URL of the Client ID Metadata Document; the SDK validates it and uses it as the client identifier where supported. */
  clientMetadataUrl?: string
  fetchFn?: FetchLike
}

/**
 * The SDK's OAuth provider over a {@link McpOAuthStore}. `redirectToAuthorization` never opens anything: the
 * authorization URL is returned to the caller of {@link beginMcpOAuth}.
 */
class StoreOAuthProvider implements OAuthClientProvider {
  /** Authorization URL the SDK asked to redirect to during the current call. */
  authorizationUrl: URL | undefined

  /** Client ID Metadata Document URL; absent keeps dynamic registration. */
  readonly clientMetadataUrl?: string

  constructor(
    private readonly options: McpOAuthOptions,
    private readonly claimed?: { readonly codeVerifier?: string; readonly discoveryState?: OAuthDiscoveryState },
  ) {
    if (options.clientMetadataUrl !== undefined) this.clientMetadataUrl = options.clientMetadataUrl
  }

  get redirectUrl(): string { return this.options.redirectUrl }

  get clientMetadata(): OAuthClientMetadata {
    return {
      client_name: this.options.clientName ?? 'Orsus',
      redirect_uris: [this.options.redirectUrl],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      ...this.options.scope === undefined ? {} : { scope: this.options.scope },
    }
  }

  async state(): Promise<string> {
    const state = randomBytes(24).toString('base64url')
    await this.options.store.update(current => ({ ...current, state }))
    return state
  }

  async clientInformation(): Promise<StoredOAuthClientInformation | undefined> {
    return (await this.options.store.read())?.clientInformation
  }

  async saveClientInformation(clientInformation: StoredOAuthClientInformation): Promise<void> {
    await this.options.store.update(current => ({ ...current, clientInformation }))
  }

  async tokens(): Promise<StoredOAuthTokens | undefined> {
    return (await this.options.store.read())?.tokens
  }

  async saveTokens(tokens: StoredOAuthTokens): Promise<void> {
    await this.options.store.update(current => ({ ...current, tokens, savedAt: Date.now() }))
  }

  redirectToAuthorization(authorizationUrl: URL): void { this.authorizationUrl = authorizationUrl }

  async saveCodeVerifier(codeVerifier: string): Promise<void> {
    await this.options.store.update(current => ({ ...current, codeVerifier }))
  }

  async codeVerifier(): Promise<string> {
    const verifier = this.claimed !== undefined
      ? this.claimed.codeVerifier
      : (await this.options.store.read())?.codeVerifier
    if (verifier === undefined) throw new Error('No authorization request is in progress for this server')
    return verifier
  }

  async saveDiscoveryState(discoveryState: OAuthDiscoveryState): Promise<void> {
    await this.options.store.update(current => ({ ...current, discoveryState }))
  }

  async discoveryState(): Promise<OAuthDiscoveryState | undefined> {
    return this.claimed !== undefined
      ? this.claimed.discoveryState
      : (await this.options.store.read())?.discoveryState
  }
}

/**
 * Build the SDK provider for a connection, so the transport attaches and refreshes the bearer token itself.
 * @param options - server, store and callback URL.
 * @returns the provider to pass as the transport's `authProvider`.
 */
export function createOAuthProvider(options: McpOAuthOptions): OAuthClientProvider {
  return new StoreOAuthProvider(options)
}

/**
 * Start a sign-in: discover the authorization server, register the client when needed, and build the PKCE
 * authorization request.
 * @param options - server, store and callback URL.
 * @returns `authorized` when stored tokens already work or refresh, else the URL to send the person to.
 */
export async function beginMcpOAuth(options: McpOAuthOptions): Promise<{ status: 'authorized' } | { status: 'redirect'; authorizationUrl: string }> {
  const provider = new StoreOAuthProvider(options)
  const result = await auth(provider, {
    serverUrl: options.serverUrl,
    ...options.scope === undefined ? {} : { scope: options.scope },
    ...options.fetchFn === undefined ? {} : { fetchFn: options.fetchFn },
  })
  if (result === 'AUTHORIZED') return { status: 'authorized' }
  /* v8 ignore next -- the SDK reports REDIRECT only after it called redirectToAuthorization */
  if (provider.authorizationUrl === undefined) throw new Error('The authorization server returned no authorization URL')
  return { status: 'redirect', authorizationUrl: provider.authorizationUrl.href }
}

/**
 * Finish a sign-in from the callback: check `state` against the request in flight, then exchange the code.
 * @param options - the same options the sign-in began with.
 * @param callback - the `code`, `state` and optional RFC 9207 `iss` query parameters of the callback.
 * @throws {Error} when `state` does not match the stored request, which also discards that request.
 */
export async function completeMcpOAuth(
  options: McpOAuthOptions, callback: { code: string; state: string; iss?: string },
): Promise<void> {
  // Atomically validate and consume (state, codeVerifier, discoveryState) inside
  // one serialized store update so concurrent duplicate callbacks cannot both pass
  // and any token-exchange failure leaves no reusable verifier or state behind.
  const claim: {
    matched: boolean
    codeVerifier?: string
    discoveryState?: OAuthDiscoveryState
  } = { matched: false }
  await options.store.update((current) => {
    const { state: storedState, codeVerifier, discoveryState, ...rest } = current
    if (storedState !== undefined && storedState === callback.state) {
      claim.matched = true
      if (codeVerifier !== undefined) claim.codeVerifier = codeVerifier
      if (discoveryState !== undefined) claim.discoveryState = discoveryState
    }
    return rest
  })
  if (!claim.matched) {
    throw new Error('The sign-in callback does not match a request this server started')
  }
  await auth(new StoreOAuthProvider(options, {
    ...claim.codeVerifier === undefined ? {} : { codeVerifier: claim.codeVerifier },
    ...claim.discoveryState === undefined ? {} : { discoveryState: claim.discoveryState },
  }), {
    serverUrl: options.serverUrl, authorizationCode: callback.code,
    ...callback.iss === undefined ? {} : { iss: callback.iss },
    ...options.fetchFn === undefined ? {} : { fetchFn: options.fetchFn },
  })
}

/** The sign-in facts a connector page shows; never a token. */
export interface McpOAuthStatus {
  signedIn: boolean
  /** Scopes the authorization server granted. */
  scope?: string
  /** Unix milliseconds when the access token expires, when the server said. */
  expiresAt?: number
  /** A refresh token is held, so the access token renews without a new sign-in. */
  refreshable: boolean
}

/**
 * Read the sign-in state of one server.
 * @param store - the server's store.
 * @returns the state, without any secret.
 */
export async function mcpOAuthStatus(store: McpOAuthStore): Promise<McpOAuthStatus> {
  const record = await store.read()
  const tokens = record?.tokens
  if (tokens === undefined) return { signedIn: false, refreshable: false }
  const expiresIn = (tokens as { expires_in?: number }).expires_in
  return {
    signedIn: true, refreshable: tokens.refresh_token !== undefined,
    ...tokens.scope === undefined ? {} : { scope: tokens.scope },
    ...expiresIn === undefined || record?.savedAt === undefined ? {} : { expiresAt: record.savedAt + expiresIn * 1000 },
  }
}

/** Outcome of signing out. */
export interface McpOAuthRevocation {
  /** The tokens were revoked at the authorization server. */
  revoked: boolean
  /** Why the server was not asked or refused; the local record is removed regardless. */
  reason?: string
}

/**
 * Sign out: revoke the refresh and access tokens at the authorization server (RFC 7009) when it advertises a
 * revocation endpoint, then remove the local record whether or not the server answered.
 * @param options - server and store; `redirectUrl` is not used.
 * @returns whether the server revoked the tokens, with the reason when it did not.
 */
export async function revokeMcpOAuth(options: McpOAuthOptions): Promise<McpOAuthRevocation> {
  const record = await options.store.read()
  const fetchFn = options.fetchFn ?? fetch
  let outcome: McpOAuthRevocation = { revoked: false, reason: 'not signed in' }
  const tokens = record?.tokens
  if (tokens !== undefined) {
    outcome = await revokeAtServer(options.serverUrl, tokens, record?.clientInformation, fetchFn)
  }
  await options.store.clear()
  return outcome
}

async function revokeAtServer(
  serverUrl: string, tokens: StoredOAuthTokens, client: StoredOAuthClientInformation | undefined, fetchFn: FetchLike,
): Promise<McpOAuthRevocation> {
  try {
    // Follow RFC 9728 Protected Resource Metadata to locate authorization_servers[]
    // before AS metadata discovery so cross-origin authorization servers revoke properly.
    const serverInfo = await discoverOAuthServerInfo(serverUrl, { fetchFn })
    const metadata = serverInfo.authorizationServerMetadata
    const endpoint = (metadata as { revocation_endpoint?: string } | undefined)?.revocation_endpoint
    if (endpoint === undefined) return { revoked: false, reason: 'the authorization server offers no revocation endpoint' }
    const targets: [string, string][] = [
      ...tokens.refresh_token === undefined ? [] : [['refresh_token', tokens.refresh_token] as [string, string]],
      ['access_token', tokens.access_token],
    ]
    for (const [hint, token] of targets) {
      const body = new URLSearchParams({ token, token_type_hint: hint })
      if (client !== undefined) body.set('client_id', client.client_id)
      const response = await fetchFn(endpoint, { method: 'POST', body, headers: { 'content-type': 'application/x-www-form-urlencoded' } })
      if (!response.ok) return { revoked: false, reason: `the revocation endpoint answered HTTP ${String(response.status)}` }
    }
    return { revoked: true }
  } catch (error) {
    return { revoked: false, reason: error instanceof Error ? error.message : String(error) }
  }
}
