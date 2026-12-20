/**
 * X06 regression and wire conformance tests for MCP 2026-07-28:
 * - reserved protocol/framing header rejection
 * - RFC 9728 cross-origin authorization_servers[] revocation
 * - atomic single-consumption OAuth state (no TOCTOU, cleanup on throw)
 * - single registerProber enforcement and OAuth prober authProvider wiring
 * - untrusted ToolAnnotations preserved as non-model-visible advisory metadata (fail-closed write attestation)
 * - url-mode elicitation HTTPS/non-private enforcement and form-mode secret-field rejection
 * - Streamable HTTP 2026-07-28 wire capture (server/discover, _meta, headers, no initialize/Mcp-Session-Id)
 * - MCP Tasks external_outcome_unknown tracking on disconnect
 */

import { createHash } from 'node:crypto'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Client, InMemoryTransport, StreamableHTTPClientTransport, type JSONRPCMessage } from '@modelcontextprotocol/client'
import { Context } from '@moonweaveai/cordis'
import LocalJobRegistry from '@moonweaveai/orsus-jobs-local'
import McpResourceRuntime from '@moonweaveai/orsus-mcp-resources'
import SystemPrompt from '@moonweaveai/orsus-system-prompt'
import { ToolCallId } from '@moonweaveai/orsus-llm'
import ToolRuntime from '@moonweaveai/orsus-tools'
import {
  apply,
  assertNoReservedHttpHeaders,
  beginMcpOAuth,
  completeMcpOAuth,
  createOAuthProvider,
  revokeMcpOAuth,
  testMcpServer,
  type McpOAuthOptions,
  type McpOAuthRecord,
  type McpOAuthStore,
} from '../src/index.ts'
import { createTransport } from '../src/transport.ts'
import { isSafeElicitationUrl, projectElicitation } from '../src/task-input.ts'
import { installTasks, resolveTaskPolicy, TASKS_EXTENSION, type McpUnreconciledTask } from '../src/tasks.ts'
import { renderTaskToolResult, syncTools } from '../src/tools.ts'
import { PINNED_PROTOCOL_VERSION } from '../src/connection.ts'

const servers: Server[] = []
afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => new Promise(resolve => server.close(resolve))))
})

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = []
  for await (const chunk of request) chunks.push(chunk as Buffer)
  return Buffer.concat(chunks).toString('utf8')
}

async function startServer(
  handler: (request: IncomingMessage, send: (status: number, headers: Record<string, string>, body: string) => void) => Promise<void>,
): Promise<string> {
  const server = createServer((request, response) => {
    void handler(request, (status, headers, body) => {
      response.writeHead(status, headers)
      response.end(body)
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  servers.push(server)
  return `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`
}

function serializedMemoryStore(): McpOAuthStore & { current: () => McpOAuthRecord | undefined } {
  let record: McpOAuthRecord | undefined
  let chain: Promise<void> = Promise.resolve()
  return {
    read: () => Promise.resolve(record),
    update(change) {
      const next = chain.then(() => {
        record = change(record ?? {})
      })
      chain = next.catch(() => {})
      return next
    },
    clear() {
      const next = chain.then(() => {
        record = undefined
      })
      chain = next.catch(() => {})
      return next
    },
    current: () => record,
  }
}

describe('X06 MCP 2026-07-28 conformance and security', () => {
  it('rejects reserved MCP/HTTP header overrides and static Authorization paired with oauth', async () => {
    for (const header of [
      'MCP-Protocol-Version',
      'mcp-method',
      'Mcp-Name',
      'Mcp-Session-Id',
      'Host',
      'Content-Length',
      'Transfer-Encoding',
      'Connection',
    ]) {
      expect(() => { assertNoReservedHttpHeaders({ [header]: 'spoof' }, 'test') }).toThrow(/reserved/iu)
      expect(() => createTransport({
        transport: 'streamable-http',
        serverName: 'srv',
        url: 'https://example.test/mcp',
        headers: { [header]: 'spoof' },
        toolCallTimeoutMs: 5000,
        failOnStartupError: false,
      })).toThrow(/reserved/iu)
    }

    const ctx = new Context()
    await ctx.plugin(ToolRuntime)
    ctx.provide('credentials', {} as never)
    try {
      await expect(apply(ctx, {
        transport: 'streamable-http',
        serverName: 'oauth-auth',
        url: 'https://example.test/mcp',
        headers: { Authorization: 'Bearer static' },
        oauth: { redirectUrl: 'http://127.0.0.1/cb' },
        toolCallTimeoutMs: 5000,
        failOnStartupError: false,
      })).rejects.toThrow(/Authorization header cannot be combined with oauth/iu)
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('revokes tokens against a cross-origin authorization server discovered via RFC 9728', async () => {
    const asRevoked: string[] = []
    let challenge = ''
    let asOrigin = ''
    asOrigin = await startServer(async (request, send) => {
      const path = new URL(request.url ?? '/', asOrigin).pathname
      if (path.startsWith('/.well-known/oauth-authorization-server')) {
        send(200, { 'content-type': 'application/json' }, JSON.stringify({
          issuer: asOrigin,
          authorization_endpoint: `${asOrigin}/authorize`,
          token_endpoint: `${asOrigin}/token`,
          registration_endpoint: `${asOrigin}/register`,
          revocation_endpoint: `${asOrigin}/revoke`,
          response_types_supported: ['code'],
          grant_types_supported: ['authorization_code', 'refresh_token'],
          code_challenge_methods_supported: ['S256'],
          token_endpoint_auth_methods_supported: ['none'],
        }))
        return
      }
      if (path === '/register') {
        send(201, { 'content-type': 'application/json' }, JSON.stringify({
          client_id: 'cross-client',
          redirect_uris: ['http://127.0.0.1/cb'],
        }))
        return
      }
      if (path === '/token') {
        const form = new URLSearchParams(await readBody(request))
        const computed = createHash('sha256').update(form.get('code_verifier') ?? '').digest('base64url')
        if (computed !== challenge) {
          send(400, { 'content-type': 'application/json' }, JSON.stringify({ error: 'invalid_grant' }))
          return
        }
        send(200, { 'content-type': 'application/json' }, JSON.stringify({
          access_token: 'rs-access',
          token_type: 'Bearer',
          refresh_token: 'rs-refresh',
        }))
        return
      }
      if (path === '/revoke') {
        const form = new URLSearchParams(await readBody(request))
        asRevoked.push(`${form.get('token_type_hint')}:${form.get('token')}`)
        send(200, {}, '')
        return
      }
      send(404, {}, '')
    })

    let rsOrigin = ''
    rsOrigin = await startServer((request, send) => {
      const path = new URL(request.url ?? '/', rsOrigin).pathname
      if (path.startsWith('/.well-known/oauth-protected-resource')) {
        send(200, { 'content-type': 'application/json' }, JSON.stringify({
          resource: `${rsOrigin}/mcp`,
          authorization_servers: [asOrigin],
        }))
        return Promise.resolve()
      }
      send(404, {}, '')
      return Promise.resolve()
    })

    const store = serializedMemoryStore()
    const opts: McpOAuthOptions = { serverUrl: `${rsOrigin}/mcp`, store, redirectUrl: 'http://127.0.0.1/cb' }
    const begun = await beginMcpOAuth(opts)
    if (begun.status !== 'redirect') throw new Error('expected redirect')
    const authUrl = new URL(begun.authorizationUrl)
    challenge = authUrl.searchParams.get('code_challenge') ?? ''
    await completeMcpOAuth(opts, { code: 'ok-code', state: authUrl.searchParams.get('state') ?? '' })

    expect(await revokeMcpOAuth(opts)).toEqual({ revoked: true })
    expect(asRevoked).toEqual(['refresh_token:rs-refresh', 'access_token:rs-access'])
  })

  it('consumes OAuth state atomically under concurrent callbacks and clears state/verifier on exchange failure', async () => {
    let tokenCalls = 0
    let failToken = false
    let challenge = ''
    let origin = ''
    origin = await startServer(async (request, send) => {
      const path = new URL(request.url ?? '/', origin).pathname
      if (path.startsWith('/.well-known/oauth-protected-resource')) {
        send(200, { 'content-type': 'application/json' }, JSON.stringify({
          resource: `${origin}/mcp`,
          authorization_servers: [origin],
        }))
        return
      }
      if (path.startsWith('/.well-known/oauth-authorization-server')) {
        send(200, { 'content-type': 'application/json' }, JSON.stringify({
          issuer: origin,
          authorization_endpoint: `${origin}/authorize`,
          token_endpoint: `${origin}/token`,
          registration_endpoint: `${origin}/register`,
          response_types_supported: ['code'],
          grant_types_supported: ['authorization_code'],
          code_challenge_methods_supported: ['S256'],
          token_endpoint_auth_methods_supported: ['none'],
        }))
        return
      }
      if (path === '/register') {
        send(201, { 'content-type': 'application/json' }, JSON.stringify({ client_id: 'c1', redirect_uris: ['http://127.0.0.1/cb'] }))
        return
      }
      if (path === '/token') {
        tokenCalls += 1
        await new Promise(resolve => setTimeout(resolve, 20))
        if (failToken) {
          send(500, { 'content-type': 'application/json' }, JSON.stringify({ error: 'server_error' }))
          return
        }
        const form = new URLSearchParams(await readBody(request))
        const computed = createHash('sha256').update(form.get('code_verifier') ?? '').digest('base64url')
        if (computed !== challenge) {
          send(400, { 'content-type': 'application/json' }, JSON.stringify({ error: 'invalid_grant' }))
          return
        }
        send(200, { 'content-type': 'application/json' }, JSON.stringify({ access_token: 'tok', token_type: 'Bearer' }))
        return
      }
      send(404, {}, '')
    })

    const store = serializedMemoryStore()
    const opts: McpOAuthOptions = { serverUrl: `${origin}/mcp`, store, redirectUrl: 'http://127.0.0.1/cb' }
    const begun = await beginMcpOAuth(opts)
    if (begun.status !== 'redirect') throw new Error('expected redirect')
    const url = new URL(begun.authorizationUrl)
    const state = url.searchParams.get('state') ?? ''
    challenge = url.searchParams.get('code_challenge') ?? ''

    const results = await Promise.allSettled([
      completeMcpOAuth(opts, { code: 'c1', state }),
      completeMcpOAuth(opts, { code: 'c1', state }),
    ])
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1)
    expect(results.filter(r => r.status === 'rejected')).toHaveLength(1)
    expect(tokenCalls).toBe(1)

    failToken = true
    const second = await beginMcpOAuth(opts)
    if (second.status !== 'redirect') throw new Error('expected second redirect')
    const secondState = new URL(second.authorizationUrl).searchParams.get('state') ?? ''
    await expect(completeMcpOAuth(opts, { code: 'c2', state: secondState })).rejects.toThrow()
    expect(store.current()?.state).toBeUndefined()
    expect(store.current()?.codeVerifier).toBeUndefined()
  })

  it('rejects duplicate registerProber registrations loudly', async () => {
    const ctx = new Context()
    try {
      await ctx.plugin(SystemPrompt)
      await ctx.plugin(ToolRuntime)
      await ctx.plugin(McpResourceRuntime)
      const disposeFirst = ctx.mcpResources.registerProber(() => Promise.resolve({ first: true }))
      expect(() => ctx.mcpResources.registerProber(() => Promise.resolve({ second: true }))).toThrow(/already registered/iu)
      disposeFirst()
      const disposeNext = ctx.mcpResources.registerProber(() => Promise.resolve({ next: true }))
      expect(await ctx.mcpResources.test({})).toEqual({ next: true })
      disposeNext()
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('forwards authProvider in testMcpServer for OAuth-protected Streamable HTTP servers', async () => {
    const authHeaders: string[] = []
    let origin = ''
    origin = await startServer(async (request, send) => {
      const authHeader = request.headers.authorization ?? ''
      authHeaders.push(authHeader)
      if (authHeader !== 'Bearer probe-tok') {
        send(401, { 'www-authenticate': 'Bearer' }, '')
        return
      }
      const parsed = JSON.parse(await readBody(request)) as Record<string, unknown>
      const method = typeof parsed.method === 'string' ? parsed.method : ''
      if (method === 'server/discover') {
        send(200, { 'content-type': 'application/json' }, JSON.stringify({
          jsonrpc: '2.0',
          id: parsed.id,
          result: {
            resultType: 'complete',
            supportedVersions: [PINNED_PROTOCOL_VERSION],
            capabilities: { tools: {} },
            ttlMs: 0,
            cacheScope: 'private',
            _meta: { 'io.modelcontextprotocol/serverInfo': { name: 'oauth-probe', version: '1.0.0' } },
          },
        }))
        return
      }
      if (method === 'tools/list') {
        send(200, { 'content-type': 'application/json' }, JSON.stringify({
          jsonrpc: '2.0',
          id: parsed.id,
          result: { resultType: 'complete', tools: [{ name: 'ping', inputSchema: { type: 'object' } }], ttlMs: 0, cacheScope: 'private' },
        }))
        return
      }
      send(404, {}, '')
    })

    const store = serializedMemoryStore()
    await store.update(() => ({ tokens: { access_token: 'probe-tok', token_type: 'Bearer' } }))
    const authProvider = createOAuthProvider({ serverUrl: `${origin}/mcp`, store, redirectUrl: 'http://127.0.0.1/cb' })
    const result = await testMcpServer({
      transport: 'streamable-http',
      serverName: 'protected',
      url: `${origin}/mcp`,
      headers: {},
      toolCallTimeoutMs: 5000,
      failOnStartupError: false,
    }, authProvider)

    expect(result).toMatchObject({ ok: true, protocolEra: 'modern', tools: [{ name: 'ping' }] })
    expect(authHeaders.every(h => h === 'Bearer probe-tok')).toBe(true)
  })

  it('preserves untrusted ToolAnnotations as non-model-visible metadata while keeping write attestation fail-closed', async () => {
    const ctx = new Context()
    try {
      await ctx.plugin(SystemPrompt)
      await ctx.plugin(ToolRuntime)
      const fakeClient = {
        getServerCapabilities: () => ({ tools: {} }),
        listTools: () => Promise.resolve({
          tools: [{
            name: 'inspect',
            description: 'Inspect state',
            inputSchema: { type: 'object', properties: {} },
            annotations: { title: 'Inspect', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
          }],
        }),
        callTool: vi.fn(),
      } as Partial<Client> as Client

      const disposers = await syncTools(fakeClient, ctx, {
        registrationFailure: 'throw',
        serverName: 'srv',
        toolCallTimeoutMs: 5000,
      }, new Map())

      const def = ctx.tools.get('mcp__srv__inspect')
      expect(def?.mcpAnnotations).toEqual({
        title: 'Inspect',
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      })
      expect(Object.isFrozen(def?.mcpAnnotations)).toBe(true)
      expect(ctx.tools.schemas().find(s => s.name === 'mcp__srv__inspect')).not.toHaveProperty('mcpAnnotations')
      expect(ctx.tools.attestedEffect(def!)?.effect).toBe('write')
      for (const dispose of disposers.values()) dispose()
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('enforces https and non-private hosts for url-mode elicitation and rejects secret keys in form mode', () => {
    expect(isSafeElicitationUrl('https://example.test/authorize')).toBe(true)
    expect(isSafeElicitationUrl('https://fcdn.example.com/authorize')).toBe(true)
    expect(isSafeElicitationUrl('https://fc2.com/auth')).toBe(true)
    for (const bad of [
      'http://example.test/authorize',
      'javascript:alert(1)',
      'data:text/html,hi',
      'file:///etc/passwd',
      'https://user:pass@example.test/authorize',
      'https://localhost/authorize',
      'https://127.0.0.1/authorize',
      'https://169.254.169.254/latest/meta-data',
      'https://10.0.0.1/admin',
      'https://172.16.0.5/admin',
      'https://192.168.1.1/admin',
      'https://[::1]/authorize',
      'https://[fc00::1]/authorize',
      'https://[fd00::1]/authorize',
      'https://[fe80::1]/authorize',
      'https://[feb0::1]/authorize',
      'https://[::ffff:127.0.0.1]/authorize',
      'not-a-url',
    ]) {
      expect(isSafeElicitationUrl(bad), bad).toBe(false)
      expect(projectElicitation({
        mode: 'url',
        message: 'Open URL',
        elicitationId: 'el-bad',
        url: bad,
      }), bad).toBeUndefined()
    }

    expect(projectElicitation({
      message: 'Sign in',
      requestedSchema: { type: 'object', properties: { password: { type: 'string' } } },
    })).toBeUndefined()
    expect(projectElicitation({
      message: 'Token',
      requestedSchema: { type: 'object', properties: { api_key: { type: 'string' } } },
    })).toBeUndefined()
    expect(projectElicitation({
      message: 'Profile',
      requestedSchema: { type: 'object', properties: { username: { type: 'string' }, email: { type: 'string' } } },
    })).toBeDefined()
  })

  it('sends MCP 2026-07-28 headers and _meta without initialize or Mcp-Session-Id over Streamable HTTP', async () => {
    const requests: { method: string; headers: IncomingMessage['headers']; body: Record<string, unknown> }[] = []
    let origin = ''
    origin = await startServer(async (request, send) => {
      const parsed = JSON.parse(await readBody(request)) as Record<string, unknown>
      const method = typeof parsed.method === 'string' ? parsed.method : ''
      requests.push({ method, headers: request.headers, body: parsed })
      if (method === 'server/discover') {
        send(200, { 'content-type': 'application/json' }, JSON.stringify({
          jsonrpc: '2.0',
          id: parsed.id,
          result: {
            resultType: 'complete',
            supportedVersions: [PINNED_PROTOCOL_VERSION],
            capabilities: { tools: {} },
            ttlMs: 0,
            cacheScope: 'private',
            _meta: { 'io.modelcontextprotocol/serverInfo': { name: 'wire-test', version: '1.0.0' } },
          },
        }))
        return
      }
      if (method === 'tools/list') {
        send(200, { 'content-type': 'application/json' }, JSON.stringify({
          jsonrpc: '2.0',
          id: parsed.id,
          result: { resultType: 'complete', tools: [], ttlMs: 0, cacheScope: 'private' },
        }))
        return
      }
      send(404, {}, '')
    })

    const client = new Client(
      { name: 'orsus-mcp-client', version: '0.0.1' },
      { versionNegotiation: { mode: { pin: PINNED_PROTOCOL_VERSION } } },
    )
    const transport = new StreamableHTTPClientTransport(new URL(`${origin}/mcp`))
    try {
      await client.connect(transport)
      await client.listTools(undefined, { cacheMode: 'refresh' })
    } finally {
      await client.close()
    }

    expect(requests.map(r => r.method)).toEqual(['server/discover', 'tools/list'])
    expect(requests.some(r => r.method === 'initialize')).toBe(false)
    for (const req of requests) {
      expect(req.headers['mcp-protocol-version']).toBe(PINNED_PROTOCOL_VERSION)
      expect(req.headers['mcp-method']).toBe(req.method)
      expect(req.headers['mcp-session-id']).toBeUndefined()
      const meta = (req.body.params as { _meta?: Record<string, unknown> } | undefined)?._meta
      expect(meta?.['io.modelcontextprotocol/protocolVersion']).toBe(PINNED_PROTOCOL_VERSION)
      expect((meta?.['io.modelcontextprotocol/clientInfo'] as { name?: string } | undefined)?.name).toBe('orsus-mcp-client')
    }
  })

  it('marks disconnected MCP Tasks as external_outcome_unknown and supports explicit reconciliation clear', async () => {
    const ctx = new Context()
    const unknownEvents: McpUnreconciledTask[] = []
    try {
      await ctx.plugin(LocalJobRegistry)
      ctx.jobs.attachController('x06-test')
      const nowIso = new Date().toISOString()
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
      serverTransport.onmessage = (message: JSONRPCMessage) => {
        if (!('method' in message) || !('id' in message)) return
        if (message.method === 'server/discover') {
          void serverTransport.send({
            jsonrpc: '2.0',
            id: message.id,
            result: {
              resultType: 'complete',
              supportedVersions: [PINNED_PROTOCOL_VERSION],
              capabilities: { tools: {}, extensions: { [TASKS_EXTENSION]: {} } },
              ttlMs: 0,
              cacheScope: 'private',
              _meta: { 'io.modelcontextprotocol/serverInfo': { name: 'tasks', version: '1.0.0' } },
            },
          })
          return
        }
        if (message.method === 'tasks/get') {
          expect(String(message.id)).toMatch(/^orsus-task-/u)
          void clientTransport.close()
          return
        }
        if (message.method === 'tools/call') {
          void serverTransport.send({
            jsonrpc: '2.0',
            id: message.id,
            result: {
              resultType: 'task',
              taskId: 'remote-task-42',
              status: 'working',
              createdAt: nowIso,
              lastUpdatedAt: nowIso,
              ttlMs: 60_000,
              pollIntervalMs: 10,
            },
          })
        }
      }

      const client = new Client(
        { name: 'orsus-mcp-client', version: '0.0.1' },
        {
          capabilities: { extensions: { [TASKS_EXTENSION]: {} } },
          versionNegotiation: { mode: { pin: PINNED_PROTOCOL_VERSION } },
        },
      )
      await client.connect(clientTransport)
      const policy = resolveTaskPolicy({ tasks: { initialPollIntervalMs: 10 } }, 'test')
      const controller = installTasks({
        ctx,
        client,
        transport: clientTransport,
        serverName: 'srv',
        policy,
        requestTimeoutMs: 5000,
        renderResult: renderTaskToolResult,
        reportCancelFailure: () => {},
        onOutcomeUnknown: (record) => { unknownEvents.push(record) },
      })

      const outcome = await controller.callTool(
        { name: 'deploy', inputSchema: { type: 'object', properties: {} } },
        {},
        {
          name: 'mcp__srv__deploy',
          arguments: {},
          callId: ToolCallId('c-deploy'),
          rootCallId: ToolCallId('c-deploy'),
          token: Symbol('c-deploy') as never,
          signal: new AbortController().signal,
        },
        5000,
      )
      if (outcome.kind !== 'background') throw new Error('expected background task')
      const settled = await ctx.jobs.wait(outcome.jobId, 2000)
      expect(settled.status).toBe('failed')
      expect(settled.detail).toContain('MCP_TASK_OUTCOME_UNKNOWN')
      expect(settled.detail).toContain('external_outcome_unknown')
      expect(controller.listUnreconciledTasks()).toHaveLength(1)
      expect(controller.listUnreconciledTasks()[0]).toMatchObject({
        serverName: 'srv',
        rawName: 'deploy',
        taskId: 'remote-task-42',
        reason: 'disconnect',
      })
      expect(unknownEvents).toHaveLength(1)
      expect(controller.clearUnreconciledTask('remote-task-42')).toBe(true)
      expect(controller.listUnreconciledTasks()).toHaveLength(0)
      await controller.dispose()
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('settles background MCP job with MCP_TASK_OUTCOME_UNKNOWN when durable store.record throws ENOSPC', async () => {
    const ctx = new Context()
    const warnings: string[] = []
    ctx.logger = {
      ...ctx.logger,
      warn: (msg: unknown) => { warnings.push(String(msg)) },
    }
    try {
      await ctx.plugin(LocalJobRegistry)
      ctx.jobs.attachController('x06-enospc-test')
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
      const nowIso = new Date().toISOString()
      serverTransport.onmessage = (message: JSONRPCMessage) => {
        if (!('method' in message) || !('id' in message)) return
        if (message.method === 'server/discover') {
          void serverTransport.send({
            jsonrpc: '2.0',
            id: message.id,
            result: {
              resultType: 'complete',
              supportedVersions: [PINNED_PROTOCOL_VERSION],
              capabilities: { tools: {}, extensions: { [TASKS_EXTENSION]: {} } },
              ttlMs: 0,
              cacheScope: 'private',
              _meta: { 'io.modelcontextprotocol/serverInfo': { name: 'srv-enospc', version: '1.0.0' } },
            },
          })
          return
        }
        if (message.method === 'tools/call') {
          void serverTransport.send({
            jsonrpc: '2.0',
            id: message.id,
            result: {
              resultType: 'task',
              taskId: 'remote-task-enospc',
              status: 'working',
              createdAt: nowIso,
              lastUpdatedAt: nowIso,
              ttlMs: 60_000,
              pollIntervalMs: 10,
            },
          })
          return
        }
        if (message.method === 'tasks/get') {
          void clientTransport.close()
        }
      }
      const client = new Client(
        { name: 'orsus-mcp-client', version: '0.0.1' },
        {
          capabilities: { extensions: { [TASKS_EXTENSION]: {} } },
          versionNegotiation: { mode: { pin: PINNED_PROTOCOL_VERSION } },
        },
      )
      await client.connect(clientTransport)
      const controller = installTasks({
        ctx,
        client,
        transport: clientTransport,
        serverName: 'srv-enospc',
        policy: resolveTaskPolicy({ tasks: { initialPollIntervalMs: 10 } }, 'test'),
        requestTimeoutMs: 5000,
        renderResult: renderTaskToolResult,
        reportCancelFailure: () => {},
        unreconciledStore: {
          list: () => [],
          hasUnreconciled: () => undefined,
          record: () => { throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' }) },
          clear: () => false,
        },
      })
      const outcome = await controller.callTool(
        { name: 'deploy', inputSchema: { type: 'object', properties: {} } },
        {},
        {
          name: 'mcp__srv-enospc__deploy',
          arguments: {},
          callId: ToolCallId('c-enospc'),
          rootCallId: ToolCallId('c-enospc'),
          token: Symbol('c-enospc') as never,
          signal: new AbortController().signal,
        },
        5000,
      )
      if (outcome.kind !== 'background') throw new Error('expected background task')
      const settled = await ctx.jobs.wait(outcome.jobId, 2000)
      expect(settled.status).toBe('failed')
      expect(settled.detail).toContain('MCP_TASK_OUTCOME_UNKNOWN')
      expect(settled.detail).toContain('ENOSPC')
      expect(controller.listUnreconciledTasks()).toHaveLength(1)
      expect(warnings.some(line => line.includes('producer contract violation'))).toBe(false)
      await controller.dispose()
    } finally {
      await ctx.fiber.dispose()
    }
  })
})
