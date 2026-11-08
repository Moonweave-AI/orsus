/** Public-client OAuth for the broker’s official MCP servers. */
import { auth, refreshAuthorization } from '@modelcontextprotocol/sdk/client/auth.js'
import { InvalidGrantError } from '@modelcontextprotocol/sdk/server/auth/errors.js'

const clients = {
  stocktwits: {
    issuer: 'https://mcp.stocktwits.com', resource: 'https://mcp.stocktwits.com/mcp', path: '',
    scope: 'read', account: 'Stocktwits',
  },
  confluence: {
    issuer: 'https://auth.atlassian.com/VCeDsk8ZHncYF1g234fKtc4lNipbBhu3', resource: 'https://mcp.atlassian.com/v2/mcp',
    authorize: 'https://auth.atlassian.com/authorize', token: 'https://auth.atlassian.com/oauth/token',
    registration: 'https://auth.atlassian.com/VCeDsk8ZHncYF1g234fKtc4lNipbBhu3/dcr/register',
    metadata: 'https://auth.atlassian.com/.well-known/oauth-authorization-server/VCeDsk8ZHncYF1g234fKtc4lNipbBhu3',
    scope: 'read:confluence:agent-interface search:confluence:agent-interface offline_access', account: 'Confluence',
    discardIssuedSecret: true,
  },
  feishu: {
    issuer: 'https://accounts.feishu.cn/mcp', resource: 'https://mcp.feishu.cn/mcp',
    authorize: 'https://accounts.feishu.cn/oauth/v2/mcp/authorize',
    token: 'https://accounts.feishu.cn/oauth/v3/token',
    registration: 'https://open.feishu.cn/open-apis/app/v1/dcr',
    metadata: 'https://accounts.feishu.cn/.well-known/oauth-authorization-server/mcp',
    scope: 'mcp-tool:docs:get-comments mcp-tool:docs:fetch-doc offline_access', account: '飞书',
  },
  clickup: {
    issuer: 'https://mcp.clickup.com', resource: 'https://mcp.clickup.com/mcp', path: '/oauth',
    scope: 'read', account: 'ClickUp', grants: ['authorization_code'],
  },
  roboflow: {
    issuer: 'https://app.roboflow.com', resource: 'https://mcp.roboflow.com/mcp', path: '/oauth',
    scope: 'project:read', account: 'Roboflow Universe', identityScopes: ['openid', 'profile', 'email'],
  },
  blockworks: {
    issuer: 'https://mcp.blockworks.com', resource: 'https://mcp.blockworks.com', path: '/oauth',
    resourceMetadataPath: '/.well-known/oauth-protected-resource', account: 'Blockworks Intel',
  },
}

function settingsFor(id, legacyFeishu = false) {
  const settings = clients[id]
  const { issuer, resource, path } = settings
  const resourceMetadata = new URL(settings.resourceMetadataPath ?? '/.well-known/oauth-protected-resource' + new URL(resource).pathname, resource)
  const authorize = settings.authorize ?? issuer + path + '/authorize'
  const token = settings.token ?? issuer + path + '/token'
  const registration = settings.registration ?? issuer + path + '/register'
  const revoke = id === 'roboflow' ? issuer + path + '/revoke' : undefined
  const metadata = settings.metadata ?? issuer + '/.well-known/oauth-authorization-server'
  return {
    ...settings, resourceMetadata, authorize, token, registration, revoke,
    ...(id === 'feishu' && legacyFeishu && { scope: 'mcp-tool:docs:get-comments offline_access' }),
    allowed: new Map([
      [resourceMetadata.href, 'GET'], [metadata, 'GET'], [registration, 'POST'], [token, 'POST'],
      ...(revoke ? [[revoke, 'POST']] : []),
    ]),
  }
}

function allowedScope(settings, scope, required = false) {
  if (!scope) return !required
  if (settings.scope === undefined) return false
  const expected = settings.scope.split(' ')
  const granted = new Set(scope.trim().split(/\s+/))
  return expected.every(value => granted.has(value))
    && [...granted].every(value => expected.includes(value) || settings.identityScopes?.includes(value))
}

function officialTransport(settings, fetcher) {
  return async (input, init) => {
    const url = new URL(input)
    if (settings.allowed.get(url.href) !== (init?.method ?? 'GET')) {
      throw new Response(null, { status: 502 })
    }
    const result = await fetcher(url, init)
    if (result.status === 429 || result.status === 403) {
      const retry = result.headers.get('retry-after')
      throw new Response(null, { status: result.status, headers: retry ? { 'retry-after': retry } : undefined })
    }
    return result
  }
}

function requireMetadata(settings, state) {
  const metadata = state.authorizationServerMetadata
  if (state.resourceMetadata?.resource !== settings.resource || state.resourceMetadata.authorization_servers?.[0] !== settings.issuer
    || metadata?.issuer !== settings.issuer || metadata.registration_endpoint !== settings.registration
    || metadata.authorization_endpoint !== settings.authorize || metadata.token_endpoint !== settings.token
    || !metadata.token_endpoint_auth_methods_supported?.includes('none')
    || !metadata.code_challenge_methods_supported?.includes('S256')
    || settings.scope !== undefined
      && !settings.scope.split(' ').every(scope => (metadata.scopes_supported ?? state.resourceMetadata?.scopes_supported)?.includes(scope))) {
    throw new Response(null, { status: 502 })
  }
}

function providerFor(settings, state, callback, saved) {
  const record = { ...saved }
  let url
  let tokens
  return {
    provider: {
      redirectUrl: callback,
      clientMetadata: {
        client_name: 'Cantilune Feeds',
        redirect_uris: [callback],
        grant_types: settings.grants ?? ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
        ...(settings.scope !== undefined && { scope: settings.scope }),
      },
      state: () => state,
      clientInformation: () => record.client,
      saveClientInformation(client) {
        const issuedUnusedSecret = settings.discardIssuedSecret && client.token_endpoint_auth_method === 'none'
        if (!client.client_id || (client.client_secret && !issuedUnusedSecret)
          || (client.token_endpoint_auth_method && client.token_endpoint_auth_method !== 'none')
          || !allowedScope(settings, client.scope)) {
          throw new Response(null, { status: 502 })
        }
        record.client = { client_id: client.client_id, token_endpoint_auth_method: 'none' }
      },
      tokens: () => undefined,
      saveTokens(value) { tokens = value },
      redirectToAuthorization(value) {
        if (value.origin + value.pathname !== settings.authorize || value.searchParams.get('state') !== state
          || value.searchParams.get('scope') !== (settings.scope ?? null) || value.searchParams.get('code_challenge_method') !== 'S256') {
          throw new Response(null, { status: 502 })
        }
        url = value.href
      },
      saveCodeVerifier(verifier) { record.verifier = verifier },
      codeVerifier: () => record.verifier,
      saveDiscoveryState(discovery) {
        requireMetadata(settings, discovery)
        record.discovery = discovery
      },
      discoveryState: () => record.discovery,
    },
    authorization: () => ({ url, record }),
    tokens: () => tokens,
  }
}

function feedSession(settings, tokens, extra, previousRefresh) {
  if (!tokens?.access_token || tokens.token_type?.toLowerCase() !== 'bearer'
    || !allowedScope(settings, tokens.scope, !!settings.identityScopes && !previousRefresh)) throw new Response(null, { status: 403 })
  return {
    kind: 'session',
    account: settings.account,
    token: tokens.access_token,
    ...((tokens.refresh_token ?? previousRefresh) && { refresh: tokens.refresh_token ?? previousRefresh }),
    ...(tokens.expires_in !== undefined && { expiresAt: Date.now() + tokens.expires_in * 1000 }),
    extra,
  }
}

/** Discover and register a public client, then generate the consent URL and PKCE verifier. */
export async function startMcpConsent(id, state, callback, fetcher) {
  const settings = settingsFor(id)
  const transaction = providerFor(settings, state, callback)
  const result = await auth(transaction.provider, {
    serverUrl: settings.resource, resourceMetadataUrl: settings.resourceMetadata, scope: settings.scope, fetchFn: officialTransport(settings, fetcher),
  })
  const { url, record } = transaction.authorization()
  if (result !== 'REDIRECT' || !url || !record.client || !record.verifier || !record.discovery) throw new Response(null, { status: 502 })
  return { url, record: { ...record, kind: 'pending', ...(id === 'feishu' && { documentAccess: true }) } }
}

/** Complete a consent attempt while its original verifier and registration are current. */
export async function exchangeMcpConsent(id, state, callback, code, pending, fetcher) {
  const settings = settingsFor(id, pending?.documentAccess !== true)
  if (!pending?.verifier || !pending.client || !pending.discovery) throw new Response(null, { status: 410 })
  requireMetadata(settings, pending.discovery)
  const transaction = providerFor(settings, state, callback, pending)
  const result = await auth(transaction.provider, {
    serverUrl: settings.resource, authorizationCode: code, resourceMetadataUrl: settings.resourceMetadata, scope: settings.scope, fetchFn: officialTransport(settings, fetcher),
  })
  if (result !== 'AUTHORIZED') throw new Response(null, { status: 410 })
  return feedSession(settings, transaction.tokens(), {
    client: pending.client, discovery: pending.discovery,
    ...(id === 'feishu' && pending.documentAccess === true && { documentAccess: true }),
  })
}

/** Rotate a refresh token through the original client registration and MCP resource. */
export async function refreshMcpGrant(id, session, fetcher) {
  const settings = settingsFor(id, session.extra?.documentAccess !== true)
  const { client, discovery } = session.extra ?? {}
  if (!client || !discovery || !session.refresh) throw new Response(null, { status: 401 })
  requireMetadata(settings, discovery)
  try {
    const tokens = await refreshAuthorization(settings.issuer, {
      clientInformation: client, metadata: discovery.authorizationServerMetadata,
      refreshToken: session.refresh, resource: settings.resource, fetchFn: officialTransport(settings, fetcher),
    })
    return feedSession(settings, tokens, session.extra, session.refresh)
  } catch (error) {
    if (error instanceof InvalidGrantError) throw new Response(null, { status: 401 })
    throw error
  }
}


/** Revoke the Roboflow grant using its original public client registration. */
export async function revokeRoboflowGrant(session, fetcher) {
  const settings = settingsFor('roboflow')
  const { client, discovery } = session.extra ?? {}
  if (!client?.client_id || !discovery) throw new Response(null, { status: 401 })
  requireMetadata(settings, discovery)
  if (discovery.authorizationServerMetadata.revocation_endpoint !== settings.revoke) throw new Response(null, { status: 502 })
  const response = await officialTransport(settings, fetcher)(settings.revoke, {
    method: 'POST',
    body: new URLSearchParams({
      client_id: client.client_id, token: session.refresh ?? session.token,
      token_type_hint: session.refresh ? 'refresh_token' : 'access_token',
    }),
  })
  if (!response.ok) throw new Response(null, { status: 502 })
}
