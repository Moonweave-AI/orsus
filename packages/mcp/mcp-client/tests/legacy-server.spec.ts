/** Servers of the `initialize` handshake: fallback, sessions, notifications, cancellation and reconnect. */
import { randomUUID } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { z } from 'zod'
import { Context } from '@moonweaveai/cordis'
import { McpServer, type CallToolResult } from '@modelcontextprotocol/server'
import { NodeStreamableHTTPServerTransport } from '@modelcontextprotocol/node'
import { ToolCallId } from '@moonweaveai/orsus-llm'
import SystemPrompt from '@moonweaveai/orsus-system-prompt'
import ToolRuntime from '@moonweaveai/orsus-tools'
import { resolveReconnectPolicy, startConnection } from '../src/connection.ts'
import { testMcpServer } from '../src/probe.ts'
import { Config as ConfigSchema, type Config, type StreamableHttpConfig } from '../src/index.ts'

const ok = (text: string): CallToolResult => ({ content: [{ type: 'text', text }] })

/** A session-keeping server built on the SDK server, which answers only the `initialize` handshake. */
async function legacyServer() {
  const sessions = new Map<string, { transport: NodeStreamableHTTPServerTransport; server: McpServer }>()
  const requests: { method: string; session: string | undefined; revision: string | undefined }[] = []
  const cancelled: string[] = []

  function build(): McpServer {
    const server = new McpServer({ name: 'older', version: '1.0.0' }, { capabilities: { tools: { listChanged: true } } })
    server.registerTool('ping', { description: 'Replies pong.', inputSchema: z.object({}) }, () => ok('pong'))
    server.registerTool('wait', { description: 'Waits to be cancelled.', inputSchema: z.object({}) }, async (_args, ctx) => {
      await new Promise<void>((resolve) => { ctx.mcpReq.signal.addEventListener('abort', () => { resolve() }, { once: true }) })
      cancelled.push('wait')
      return ok('stopped')
    })
    return server
  }

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const header = request.headers['mcp-session-id']
    const session = typeof header === 'string' ? header : undefined
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(chunk as Buffer)
    const text = Buffer.concat(chunks).toString('utf8')
    const body = text === '' ? undefined : JSON.parse(text) as { method?: string }
    requests.push({
      method: body?.method ?? request.method ?? '', session,
      revision: request.headers['mcp-protocol-version'] as string | undefined,
    })
    const found = session === undefined ? undefined : sessions.get(session)
    if (found !== undefined) {
      if (request.method === 'DELETE') sessions.delete(session ?? '')
      await found.transport.handleRequest(request, response, body)
    } else if (session !== undefined) {
      response.writeHead(404).end('Session not found')
    } else if (body?.method === 'initialize') {
      const server = build()
      const transport = new NodeStreamableHTTPServerTransport({
        sessionIdGenerator: randomUUID,
        onsessioninitialized: (id) => { sessions.set(id, { transport, server }) },
      })
      await server.connect(transport)
      await transport.handleRequest(request, response, body)
    } else {
      response.writeHead(400, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32000, message: 'Server not initialized' }, id: null }))
    }
  }

  let http: Server | undefined
  let port = 0
  async function start(): Promise<void> {
    http = createServer((request, response) => {
      handle(request, response).catch((error: unknown) => { response.writeHead(500).end(String(error)) })
    })
    const listening: PromiseWithResolvers<void> = Promise.withResolvers()
    http.listen(port, '127.0.0.1', listening.resolve)
    await listening.promise
    port = (http.address() as AddressInfo).port
  }
  async function stop(): Promise<void> {
    const closing = http
    http = undefined
    if (closing === undefined) return
    sessions.clear()
    closing.closeAllConnections()
    await new Promise<void>((resolve) => { closing.close(() => { resolve() }) })
  }
  await start()
  onTestFinished(stop)
  return {
    url: `http://127.0.0.1:${String(port)}/mcp`, sessions, requests, cancelled, start, stop,
    methods: (method: string) => requests.filter(item => item.method === method),
  }
}

function config(url: string, extra: Partial<StreamableHttpConfig> = {}): Config {
  return ConfigSchema({ transport: 'streamable-http', serverName: 'old', url, ...extra })
}

async function connect(target: Config) {
  const ctx = new Context()
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  ctx.logger.warn = () => {}
  const handle = startConnection(ctx, target, resolveReconnectPolicy({ initialDelayMs: 20, maxDelayMs: 200, maxAttempts: 100 }, 'old'))
  onTestFinished(async () => {
    await handle.dispose()
    await ctx.fiber.dispose()
  })
  expect(await handle.ready).toEqual({})
  const call = (name: string, signal = new AbortController().signal) =>
    ctx.tools.execute({ name: `mcp__old__${name}`, arguments: {}, callId: ToolCallId(`c-${name}`), signal })
  return { ctx, handle, call, state: () => handle.resources.status?.() }
}

describe('a server of the initialize handshake', () => {
  it('is initialized after the discovery probe and keeps one session, which disposal ends', async () => {
    const server = await legacyServer()
    const { handle, call, state } = await connect(config(server.url))
    expect(await call('ping')).toMatchObject({ isError: false, value: { content: [{ type: 'text', text: 'pong' }] } })
    expect(server.requests[0]?.method).toBe('server/discover')
    expect(server.methods('initialize')).toHaveLength(1)
    const toolCall = server.methods('tools/call')[0]
    expect(toolCall?.session).toBeDefined()
    expect(toolCall?.revision).toBe(state()?.protocolVersion)
    expect(state()?.protocolVersion).toMatch(/^2025-/u)
    await handle.dispose()
    expect(server.methods('DELETE')).toHaveLength(1)
    expect(server.sessions.size).toBe(0)
  })

  it('re-syncs the tools when the server says the list changed', async () => {
    const server = await legacyServer()
    const { ctx } = await connect(config(server.url))
    await vi.waitFor(() => { expect(server.methods('GET')).toHaveLength(1) })
    const [session] = [...server.sessions.values()]
    session?.server.registerTool('added', { description: 'Late.', inputSchema: z.object({}) }, () => ok('late'))
    await vi.waitFor(() => { expect(ctx.tools.get('mcp__old__added')).toBeDefined() })
  })

  it('tells the server when a call is cancelled', async () => {
    const server = await legacyServer()
    const { call } = await connect(config(server.url))
    const controller = new AbortController()
    const running = call('wait', controller.signal)
    await vi.waitFor(() => { expect(server.methods('tools/call')).toHaveLength(1) })
    controller.abort()
    expect((await running).isError).toBe(true)
    await vi.waitFor(() => { expect(server.cancelled).toEqual(['wait']) })
  })

  it('starts a new session after the server forgot the old one', async () => {
    const server = await legacyServer()
    const { call } = await connect(config(server.url))
    server.sessions.clear()
    expect((await call('ping')).isError).toBe(true)
    await vi.waitFor(async () => { expect((await call('ping')).isError).toBe(false) })
    expect(server.methods('initialize')).toHaveLength(2)
  })

  it('reconnects when the server went away and its notification stream cannot resume', async () => {
    const server = await legacyServer()
    const { call, state } = await connect(config(server.url))
    await vi.waitFor(() => { expect(server.methods('GET')).toHaveLength(1) })
    await server.stop()
    await vi.waitFor(() => { expect(state()?.status).toBe('reconnecting') }, { timeout: 15_000 })
    expect(state()?.protocolVersion).toBeUndefined()
    await server.start()
    await vi.waitFor(() => { expect(state()?.status).toBe('connected') }, { timeout: 15_000 })
    expect((await call('ping')).isError).toBe(false)
  }, 40_000)

  it('is reported as such by the connection test and refused when the configuration names the revision', async () => {
    const server = await legacyServer()
    expect(await testMcpServer(config(server.url))).toMatchObject({ ok: true, protocolEra: 'legacy', protocolVersion: expect.stringMatching(/^2025-/u) as string })
    expect(await testMcpServer(config(server.url, { protocolVersion: '2026-07-28' }))).toMatchObject({ ok: false })
    expect(server.methods('initialize')).toHaveLength(1)
  })
})
