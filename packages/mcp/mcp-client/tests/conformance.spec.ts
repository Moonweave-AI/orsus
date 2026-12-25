/** MCP 2026-07-28 client conformance against a loopback reference server the test owns. */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { describe, expect, it, onTestFinished } from 'vitest'
import { z } from 'zod'
import { Context } from '@moonweaveai/cordis'
import { CLIENT_CAPABILITIES_META_KEY, PROTOCOL_VERSION_META_KEY } from '@modelcontextprotocol/client'
import {
  createMcpHandler, inputRequired, inputResponse, McpServer, type CacheHint, type CallToolResult,
} from '@modelcontextprotocol/server'
import { toNodeHandler, type NodeIncomingMessageLike } from '@modelcontextprotocol/node'
import { ToolCallId } from '@moonweaveai/orsus-llm'
import SystemPrompt from '@moonweaveai/orsus-system-prompt'
import ToolRuntime from '@moonweaveai/orsus-tools'
import { resolveProtocolPolicy, resolveReconnectPolicy, startConnection } from '../src/connection.ts'
import { Config as ConfigSchema, type Config, type StreamableHttpConfig } from '../src/index.ts'

/** One JSON-RPC request the reference server received. */
interface Observed {
  readonly headers: IncomingMessage['headers']
  readonly body: {
    method?: string
    params?: { name?: string; _meta?: Record<string, unknown>; inputResponses?: unknown; requestState?: string }
  } | undefined
}

interface ReferenceOptions {
  readonly listHint?: CacheHint
  readonly toolCalls?: { count: number }
}

async function listen(handle: (request: IncomingMessage, response: ServerResponse) => Promise<void>): Promise<string> {
  const server = createServer((request, response) => {
    handle(request, response).catch((error: unknown) => { response.writeHead(500).end(String(error)) })
  })
  const listening: PromiseWithResolvers<void> = Promise.withResolvers()
  server.listen(0, '127.0.0.1', listening.resolve)
  await listening.promise
  onTestFinished(async () => {
    server.closeAllConnections()
    await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
  })
  return `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/mcp`
}

async function readBody(request: IncomingMessage): Promise<Observed['body']> {
  const chunks: Buffer[] = []
  for await (const chunk of request) chunks.push(chunk as Buffer)
  const text = Buffer.concat(chunks).toString('utf8')
  return text === '' ? undefined : JSON.parse(text) as Observed['body']
}

/** Stateless 2026-07-28 reference server built on the SDK server, recording every request. */
async function reference(options: ReferenceOptions = {}) {
  const observed: Observed[] = []
  const handler = createMcpHandler(() => {
    const server = new McpServer({ name: 'reference', version: '1.0.0' }, {
      capabilities: { tools: {}, resources: {} },
      instructions: 'Use {braces} literally.',
      ...options.listHint === undefined ? {} : { cacheHints: { 'tools/list': options.listHint, 'resources/list': options.listHint } },
    })
    server.registerTool('echo', { description: 'Echo.', inputSchema: z.object({ text: z.string() }) }, ({ text }): CallToolResult => ({
      content: [{ type: 'text', text }],
    }))
    server.registerTool('confirm', { description: 'Asks once.', inputSchema: z.object({}) }, (_args, ctx): CallToolResult | ReturnType<typeof inputRequired> => {
      if (options.toolCalls !== undefined) options.toolCalls.count += 1
      const answer = inputResponse(ctx.mcpReq.inputResponses, 'ok')
      if (answer.kind === 'elicit') return { content: [{ type: 'text', text: `answer:${answer.action}` }] }
      return inputRequired({
        requestState: 'state-1',
        inputRequests: { ok: inputRequired.elicit({ message: 'Proceed?', requestedSchema: { type: 'object', properties: {} } }) },
      })
    })
    server.registerTool('endless', { description: 'Always asks.', inputSchema: z.object({}) }, () => inputRequired({
      requestState: 'again',
      inputRequests: { ok: inputRequired.elicit({ message: 'Again?', requestedSchema: { type: 'object', properties: {} } }) },
    }))
    server.registerTool('roots', { description: 'Asks for roots.', inputSchema: z.object({}) }, () => inputRequired({
      inputRequests: { r: inputRequired.listRoots() },
    }))
    server.registerResource('memo', 'memo://readme', {}, () => ({ contents: [{ uri: 'memo://readme', text: 'memo' }] }))
    return server
  })
  const handle = toNodeHandler(handler)
  const url = await listen(async (request, response) => {
    const body = await readBody(request)
    observed.push({ headers: request.headers, body })
    await handle(request as NodeIncomingMessageLike, response, body)
  })
  onTestFinished(() => handler.close())
  return { url, observed, methods: (method: string) => observed.filter(item => item.body?.method === method) }
}

function httpConfig(url: string, extra: Partial<StreamableHttpConfig> = {}): Config {
  return ConfigSchema({ transport: 'streamable-http', serverName: 'ref', url, ...extra })
}

async function connect(config: Config, failOnStartupError = true) {
  const ctx = new Context()
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  const handle = startConnection(ctx, { ...config, failOnStartupError }, resolveReconnectPolicy({ enabled: false }, 'ref'))
  onTestFinished(async () => {
    await handle.dispose()
    await ctx.fiber.dispose()
  })
  return { ctx, handle, outcome: await handle.ready }
}

const exec = { signal: new AbortController().signal } as Parameters<NonNullable<Awaited<ReturnType<typeof connect>>['handle']['resources']['request']>>[1]

function call(ctx: Context, name: string, args: Record<string, unknown> = {}) {
  return ctx.tools.execute({ name: `mcp__ref__${name}`, arguments: args, callId: ToolCallId(`c-${name}`), signal: new AbortController().signal })
}

describe('MCP 2026-07-28 conformance', () => {
  it('sends the pinned version and capabilities on every request without a session', async () => {
    const server = await reference()
    const { ctx, outcome } = await connect(httpConfig(server.url))
    expect(outcome).toEqual({})
    expect(await call(ctx, 'echo', { text: 'hi' })).toMatchObject({ isError: false, value: { content: [{ type: 'text', text: 'hi' }] } })
    expect(server.methods('initialize')).toEqual([])
    const requests = server.observed.filter(item => item.body?.method !== undefined)
    expect(requests.length).toBeGreaterThan(1)
    for (const item of requests) {
      expect(item.headers['mcp-session-id']).toBeUndefined()
      const meta = item.body?.params?._meta
      expect(meta?.[PROTOCOL_VERSION_META_KEY]).toBe('2026-07-28')
      const capabilities = meta?.[CLIENT_CAPABILITIES_META_KEY] as Record<string, unknown>
      expect(capabilities).toHaveProperty('elicitation')
      expect(capabilities).not.toHaveProperty('roots')
      expect(capabilities).not.toHaveProperty('sampling')
    }
  })

  it('routes requests by header', async () => {
    const server = await reference()
    const { ctx } = await connect(httpConfig(server.url))
    await call(ctx, 'echo', { text: 'x' })
    const toolCall = server.methods('tools/call')[0]
    expect(toolCall?.headers['mcp-method']).toBe('tools/call')
    expect(toolCall?.headers['mcp-name']).toBe('echo')
    expect(server.methods('tools/list')[0]?.headers['mcp-method']).toBe('tools/list')
  })

  it('serves a repeated list from the cache while the server hint is fresh', async () => {
    const server = await reference({ listHint: { ttlMs: 60_000, cacheScope: 'public' } })
    const { handle } = await connect(httpConfig(server.url))
    await handle.resources.request({ method: 'resources/list' }, exec)
    await handle.resources.request({ method: 'resources/list' }, exec)
    expect(server.methods('resources/list')).toHaveLength(1)
  })

  it('refetches a list whose hint is immediately stale', async () => {
    const stale = await reference()
    const first = await connect(httpConfig(stale.url))
    await first.handle.resources.request({ method: 'resources/list' }, exec)
    await first.handle.resources.request({ method: 'resources/list' }, exec)
    expect(stale.methods('resources/list')).toHaveLength(2)
  })

  it('completes a Multi Round-Trip Request, echoing the request state and declining elicitation', async () => {
    const toolCalls = { count: 0 }
    const server = await reference({ toolCalls })
    const { ctx } = await connect(httpConfig(server.url))
    expect(await call(ctx, 'confirm')).toMatchObject({ isError: false, value: { content: [{ type: 'text', text: 'answer:decline' }] } })
    const calls = server.methods('tools/call')
    expect(calls).toHaveLength(2)
    expect(calls[1]?.body?.params?.requestState).toBe('state-1')
    expect(calls[1]?.body?.params?.inputResponses).toMatchObject({ ok: { action: 'decline' } })
    expect(toolCalls.count).toBe(2)
  })

  it('stops a Multi Round-Trip Request at the configured round limit', async () => {
    const server = await reference()
    const { ctx } = await connect(httpConfig(server.url, { maxInputRounds: 2 }))
    const result = await call(ctx, 'endless')
    expect(result.isError).toBe(true)
    expect(server.methods('tools/call')).toHaveLength(3)
  })

  it('fails a call whose server asks for roots, which the client does not provide', async () => {
    const server = await reference()
    const { ctx } = await connect(httpConfig(server.url))
    expect((await call(ctx, 'roots')).isError).toBe(true)
  })

  it('publishes server instructions as literal text', async () => {
    const server = await reference()
    const { handle } = await connect(httpConfig(server.url))
    expect(handle.instructions()).toBe('### MCP server: ref\n\nUse {braces} literally.')
  })

  it('refuses a server that requires a session handshake when the configuration names the revision', async () => {
    const methods: string[] = []
    const url = await listen(async (request, response) => {
      const body = await readBody(request)
      methods.push(body?.method ?? request.method ?? '')
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify(body?.method === 'initialize'
        ? { jsonrpc: '2.0', id: (body as { id?: number }).id, result: { protocolVersion: '2025-11-25', capabilities: { tools: {} }, serverInfo: { name: 'legacy', version: '1' } } }
        : { jsonrpc: '2.0', id: (body as { id?: number } | undefined)?.id ?? null, error: { code: -32601, message: 'Method not found' } }))
    })
    const { outcome } = await connect(httpConfig(url, { protocolVersion: '2026-07-28' }), false)
    expect(outcome.error).toBeDefined()
    expect(methods).not.toContain('initialize')
  })

  it('rejects any revision other than the pinned one at load', () => {
    expect(resolveProtocolPolicy(httpConfig('http://127.0.0.1/mcp'), 'ref').protocolVersion).toBe('2026-07-28')
    expect(() => resolveProtocolPolicy({ ...httpConfig('http://127.0.0.1/mcp'), protocolVersion: '2025-11-25' }, 'ref'))
      .toThrow('protocolVersion must be 2026-07-28')
    expect(() => resolveProtocolPolicy({ ...httpConfig('http://127.0.0.1/mcp'), maxInputRounds: 0 }, 'ref')).toThrow('maxInputRounds')
  })
})
