/** OAuth 2.1 PKCE sign-in against an in-process authorization server. */
import { createHash } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import {
  beginMcpOAuth, completeMcpOAuth, createOAuthProvider, credentialOAuthStore, mcpOAuthStatus, revokeMcpOAuth,
  type McpOAuthOptions, type McpOAuthRecord, type McpOAuthStore,
} from '@moonweaveai/cantilune-mcp-client'

const servers: Server[] = []
afterEach(async () => { await Promise.all(servers.splice(0).map(server => new Promise(resolve => server.close(resolve)))) })

async function body(request: IncomingMessage): Promise<URLSearchParams> {
  const chunks: Buffer[] = []
  for await (const chunk of request) chunks.push(chunk as Buffer)
  return new URLSearchParams(Buffer.concat(chunks).toString('utf8'))
}

/** Authorization server and protected resource on one origin; `revocation` controls whether it advertises revocation. */
async function authorizationServer(revocation = true, metadataDocuments = false) {
  const seen = { revoked: [] as string[], tokenRequests: [] as URLSearchParams[], registrations: 0, challenge: '' }
  const server = createServer((request, response) => {
    void (async () => {
      const origin = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`
      const json = (value: unknown, status = 200): ServerResponse => {
        response.writeHead(status, { 'content-type': 'application/json' })
        return response.end(JSON.stringify(value))
      }
      const path = new URL(request.url ?? '/', origin).pathname
      if (path.startsWith('/.well-known/oauth-protected-resource')) return json({ resource: `${origin}/mcp`, authorization_servers: [origin] })
      if (path.startsWith('/.well-known/oauth-authorization-server')) {
        return json({
          issuer: origin, authorization_endpoint: `${origin}/authorize`, token_endpoint: `${origin}/token`,
          registration_endpoint: `${origin}/register`, ...revocation ? { revocation_endpoint: `${origin}/revoke` } : {},
          ...metadataDocuments ? { client_id_metadata_document_supported: true } : {},
          response_types_supported: ['code'], grant_types_supported: ['authorization_code', 'refresh_token'],
          code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none'],
        })
      }
      if (path === '/register') { seen.registrations += 1; return json({ client_id: 'client-1', redirect_uris: ['http://127.0.0.1/callback'] }, 201) }
      if (path === '/token') {
        const form = await body(request)
        seen.tokenRequests.push(form)
        if (form.get('grant_type') === 'authorization_code') {
          const challenge = createHash('sha256').update(form.get('code_verifier') ?? '').digest('base64url')
          if (challenge !== seen.challenge) return json({ error: 'invalid_grant' }, 400)
        }
        return json({ access_token: 'access-1', token_type: 'Bearer', refresh_token: 'refresh-1', expires_in: 3600, scope: 'read write' })
      }
      if (path === '/revoke') {
        const form = await body(request)
        seen.revoked.push(`${form.get('token_type_hint')}:${form.get('token')}`)
        response.writeHead(200); return response.end()
      }
      response.writeHead(404); response.end()
    })()
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  servers.push(server)
  const origin = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`
  return { origin, seen }
}

function memoryStore(initial: McpOAuthRecord = {}): McpOAuthStore & { current: () => McpOAuthRecord | undefined } {
  let record: McpOAuthRecord | undefined = Object.keys(initial).length === 0 ? undefined : initial
  return {
    read: () => Promise.resolve(record),
    update(change) { record = change(record ?? {}); return Promise.resolve() },
    clear() { record = undefined; return Promise.resolve() },
    current: () => record,
  }
}

function options(origin: string, store: McpOAuthStore, extra: Partial<McpOAuthOptions> = {}): McpOAuthOptions {
  return { serverUrl: `${origin}/mcp`, store, redirectUrl: 'http://127.0.0.1/callback', ...extra }
}

describe('PKCE sign-in', () => {
  it('registers a client, returns the authorization URL, and exchanges the code with the stored verifier', async () => {
    const { origin, seen } = await authorizationServer()
    const store = memoryStore()
    const begun = await beginMcpOAuth(options(origin, store, { scope: 'read write', clientName: 'Cantilune test' }))
    if (begun.status !== 'redirect') throw new Error('expected a redirect')
    const url = new URL(begun.authorizationUrl)
    expect(url.origin + url.pathname).toBe(`${origin}/authorize`)
    expect(url.searchParams.get('code_challenge_method')).toBe('S256')
    expect(url.searchParams.get('client_id')).toBe('client-1')
    expect(url.searchParams.get('scope')).toBe('read write')
    seen.challenge = url.searchParams.get('code_challenge') ?? ''
    expect(seen.registrations).toBe(1)
    expect(await mcpOAuthStatus(store)).toEqual({ signedIn: false, refreshable: false })

    await completeMcpOAuth(options(origin, store), { code: 'code-1', state: url.searchParams.get('state') ?? '' })
    expect(await mcpOAuthStatus(store)).toMatchObject({ signedIn: true, refreshable: true, scope: 'read write' })
    expect((await mcpOAuthStatus(store)).expiresAt).toBeGreaterThan(Date.now())
    expect(store.current()).not.toHaveProperty('codeVerifier')
    expect(store.current()).not.toHaveProperty('state')
    expect(JSON.stringify(await mcpOAuthStatus(store))).not.toContain('access-1')
  })

  it('identifies the client by its metadata document URL without registering', async () => {
    const { origin, seen } = await authorizationServer(true, true)
    const store = memoryStore()
    const clientMetadataUrl = 'https://client.example/cantilune/client.json'
    const begun = await beginMcpOAuth(options(origin, store, { clientMetadataUrl }))
    if (begun.status !== 'redirect') throw new Error('expected a redirect')
    expect(new URL(begun.authorizationUrl).searchParams.get('client_id')).toBe(clientMetadataUrl)
    expect(seen.registrations).toBe(0)
  })

  it('registers dynamically when the authorization server lacks metadata document support', async () => {
    const { origin, seen } = await authorizationServer()
    const begun = await beginMcpOAuth(options(origin, memoryStore(), { clientMetadataUrl: 'https://client.example/cantilune/client.json' }))
    if (begun.status !== 'redirect') throw new Error('expected a redirect')
    expect(new URL(begun.authorizationUrl).searchParams.get('client_id')).toBe('client-1')
    expect(seen.registrations).toBe(1)
  })

  it('refuses a callback whose state this server did not issue and discards the request', async () => {
    const { origin } = await authorizationServer()
    const store = memoryStore()
    await beginMcpOAuth(options(origin, store))
    await expect(completeMcpOAuth(options(origin, store), { code: 'c', state: 'forged' })).rejects.toThrow('does not match')
    expect(store.current()).not.toHaveProperty('state')
    await expect(completeMcpOAuth(options(origin, store), { code: 'c', state: 'forged' })).rejects.toThrow('does not match')
  })

  it('sends the callback issuer and uses the supplied fetch for every request', async () => {
    const { origin, seen } = await authorizationServer()
    const store = memoryStore()
    const requested: string[] = []
    const fetchFn: McpOAuthOptions['fetchFn'] = async (url, init) => { requested.push(String(url)); return await fetch(url, init) }
    const begun = await beginMcpOAuth(options(origin, store, { fetchFn }))
    if (begun.status !== 'redirect') throw new Error('expected a redirect')
    const url = new URL(begun.authorizationUrl)
    seen.challenge = url.searchParams.get('code_challenge') ?? ''
    await completeMcpOAuth(options(origin, store, { fetchFn }), { code: 'code-1', state: url.searchParams.get('state') ?? '', iss: origin })
    expect(requested.some(item => item.endsWith('/token'))).toBe(true)
    expect(seen.tokenRequests).toHaveLength(1)
  })

  it('refuses to exchange a code before any authorization request is in progress', async () => {
    const provider = createOAuthProvider(options('http://127.0.0.1:9', memoryStore()))
    await expect(provider.codeVerifier()).rejects.toThrow('No authorization request is in progress')
  })

  it('reports a bare token as signed in without scope, expiry, or refresh', async () => {
    expect(await mcpOAuthStatus(memoryStore({ tokens: { access_token: 'a', token_type: 'Bearer' } })))
      .toEqual({ signedIn: true, refreshable: false })
  })

  it('reports an authorization the stored tokens already satisfy without redirecting', async () => {
    const { origin, seen } = await authorizationServer()
    const store = memoryStore()
    const first = await beginMcpOAuth(options(origin, store))
    if (first.status !== 'redirect') throw new Error('expected a redirect')
    const url = new URL(first.authorizationUrl)
    seen.challenge = url.searchParams.get('code_challenge') ?? ''
    await completeMcpOAuth(options(origin, store), { code: 'code-1', state: url.searchParams.get('state') ?? '' })
    expect(await beginMcpOAuth(options(origin, store))).toEqual({ status: 'authorized' })
  })
})

describe('revocation', () => {
  async function signedIn(revocation = true) {
    const server = await authorizationServer(revocation)
    const store = memoryStore()
    const first = await beginMcpOAuth(options(server.origin, store))
    if (first.status !== 'redirect') throw new Error('expected a redirect')
    const url = new URL(first.authorizationUrl)
    server.seen.challenge = url.searchParams.get('code_challenge') ?? ''
    await completeMcpOAuth(options(server.origin, store), { code: 'code-1', state: url.searchParams.get('state') ?? '' })
    return { ...server, store }
  }

  it('revokes the refresh and access tokens at the server, then forgets them', async () => {
    const { origin, seen, store } = await signedIn()
    expect(await revokeMcpOAuth(options(origin, store))).toEqual({ revoked: true })
    expect(seen.revoked).toEqual(['refresh_token:refresh-1', 'access_token:access-1'])
    expect(store.current()).toBeUndefined()
  })

  it('forgets the tokens locally and says why when the server offers no revocation', async () => {
    const { origin, store } = await signedIn(false)
    expect(await revokeMcpOAuth(options(origin, store))).toEqual({ revoked: false, reason: 'the authorization server offers no revocation endpoint' })
    expect(store.current()).toBeUndefined()
  })

  it('reports an unreachable server and a refusing endpoint, and clears either way', async () => {
    const { origin, store } = await signedIn()
    const refusing = await revokeMcpOAuth(options(origin, store, { fetchFn: async (url, init) =>
      String(url).endsWith('/revoke') ? new Response(null, { status: 503 }) : await fetch(url, init) }))
    expect(refusing).toEqual({ revoked: false, reason: 'the revocation endpoint answered HTTP 503' })
    const again = memoryStore({ tokens: { access_token: 'a', token_type: 'Bearer' } })
    const down = await revokeMcpOAuth(options(origin, again, { fetchFn: () => Promise.reject(new Error('offline')) }))
    expect(down).toEqual({ revoked: false, reason: 'offline' })
    const failing = memoryStore({ tokens: { access_token: 'a', token_type: 'Bearer' } })
    // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- A non-Error rejection reason is the case under test.
    expect(await revokeMcpOAuth(options(origin, failing, { fetchFn: () => Promise.reject('plain') }))).toEqual({ revoked: false, reason: 'plain' })
    expect(await revokeMcpOAuth(options(origin, memoryStore()))).toEqual({ revoked: false, reason: 'not signed in' })
  })

  it('revokes only the access token of an unregistered sign-in without a refresh token', async () => {
    const { origin, seen } = await signedIn()
    const bare = memoryStore({ tokens: { access_token: 'bare', token_type: 'Bearer' } })
    expect(await revokeMcpOAuth(options(origin, bare))).toEqual({ revoked: true })
    expect(seen.revoked).toEqual(['access_token:bare'])
  })
})

describe('credential store adapter', () => {
  it('keeps the sign-in as a grant record under mcp-client and removes it on clear', async () => {
    const records = new Map<string, unknown>()
    const credentials = {
      readRecord: (key: string) => Promise.resolve(records.get(key)),
      modifyRecord: async (key: string, mutate: (current: unknown) => Promise<unknown>) => {
        const next = await mutate(records.get(key))
        records.set(key, next)
        return next
      },
      deleteRecord: (key: string) => { records.delete(key); return Promise.resolve() },
    }
    const store = credentialOAuthStore(credentials as never, 'srv')
    expect(await store.read()).toBeUndefined()
    await store.update(current => ({ ...current, codeVerifier: 'v' }))
    expect(records.get('mcp-client/srv')).toEqual({ kind: 'grant', payload: { codeVerifier: 'v' } })
    expect(await store.read()).toEqual({ codeVerifier: 'v' })
    await store.update(current => ({ ...current, state: 'kept' }))
    expect(await store.read()).toEqual({ codeVerifier: 'v', state: 'kept' })
    records.set('mcp-client/srv', { kind: 'api-key', key: 'x' })
    expect(await store.read()).toBeUndefined()
    await store.update(current => ({ ...current, state: 's' }))
    expect(await store.read()).toEqual({ state: 's' })
    await store.clear()
    expect(records.has('mcp-client/srv')).toBe(false)
  })
})
