/**
 * Connection state reads, manual reconnect, and the one-shot connection test.
 * Isolated file so vi.mock of the MCP SDK doesn't pollute other test suites.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import SystemPrompt from '@moonweaveai/orsus-system-prompt'
import ToolRuntime from '@moonweaveai/orsus-tools'
import type { Config } from '@moonweaveai/orsus-mcp-client'

const { mockConnect, mockClose, mockListTools, MockClient, instances, caps, era } = vi.hoisted(() => {
  const mockConnect = vi.fn<(transport?: unknown, options?: unknown) => Promise<void>>()
  const mockClose = vi.fn<() => Promise<void>>()
  const mockListTools = vi.fn<(_params?: Record<string, unknown>) => Promise<unknown>>()
  const caps: { value: unknown } = { value: { tools: {} } }
  const era: { value: string | undefined } = { value: 'legacy' }
  class MockClient {
    transport: object | undefined = {}
    onclose: (() => void) | undefined
    connect = mockConnect
    close = mockClose
    getServerCapabilities = () => caps.value
    setRequestHandler = vi.fn()
    getProtocolEra = (): string | undefined => era.value
    getNegotiatedProtocolVersion = (): string | undefined => era.value === 'legacy' ? '2025-11-25' : undefined
    getInstructions(): string | undefined { return undefined }
    listTools = mockListTools
    constructor() { instances.push(this) }
  }
  const instances: MockClient[] = []
  return { mockConnect, mockClose, mockListTools, MockClient, instances, caps, era }
})

vi.mock('@modelcontextprotocol/client', async importOriginal => ({
  ...await importOriginal<typeof import('@modelcontextprotocol/client')>(),
  Client: MockClient,
  StreamableHTTPClientTransport: vi.fn(function () { return { close: () => Promise.resolve(), send: () => Promise.resolve() } }),
}))
vi.mock('@modelcontextprotocol/client/stdio', () => ({
  StdioClientTransport: vi.fn(function () { return { close: () => Promise.resolve(), send: () => Promise.resolve() } }),
}))

import { resolveReconnectPolicy, startConnection } from '@moonweaveai/orsus-mcp-client/src/connection.ts'
import { testMcpServer } from '@moonweaveai/orsus-mcp-client/src/probe.ts'
import * as mcpProber from '../src/prober.ts'
import McpResourceRuntime from '@moonweaveai/orsus-mcp-resources'

function stdio(reconnect?: Config['reconnect']): Config {
  return { transport: 'stdio', serverName: 'srv', command: 'echo', args: [], env: {}, cwd: '', toolCallTimeoutMs: 60_000,
    failOnStartupError: false, ...reconnect === undefined ? {} : { reconnect } }
}

const listing = (...names: string[]) => ({ tools: names.map(name => ({ name, description: `${name} tool`, inputSchema: { type: 'object' } })) })

async function open(config: Config) {
  const ctx = new Context()
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  const handle = startConnection(ctx, config, resolveReconnectPolicy(config.reconnect, 'reconnect'))
  return { ctx, handle, status: () => handle.resources.status?.(), reconnect: () => handle.resources.reconnect?.() }
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.useRealTimers()
  instances.length = 0
  caps.value = { tools: {} }
  mockConnect.mockResolvedValue(undefined)
  mockClose.mockImplementation(function (this: { onclose?: () => void }) { this.onclose?.(); return Promise.resolve() })
  mockListTools.mockResolvedValue(listing('a', 'b'))
})

describe('connection state', () => {
  it('reports connecting, then connected with its tool count', async () => {
    const gate: PromiseWithResolvers<void> = Promise.withResolvers()
    mockConnect.mockImplementationOnce(() => gate.promise)
    const { handle, status, ctx } = await open(stdio())
    expect(status()).toMatchObject({ status: 'connecting', toolCount: 0, failedAttempts: 0, maxAttempts: 10 })
    gate.resolve()
    await handle.ready
    expect(status()).toMatchObject({ status: 'connected', toolCount: 2, failedAttempts: 0 })
    expect(status()?.connectedAt).toBeTypeOf('number')
    expect(status()).not.toHaveProperty('lastError')
    await handle.dispose()
    await ctx.fiber.dispose()
  })

  it('reports reconnecting with the failure while the budget lasts, and failed once it is spent', async () => {
    mockConnect.mockRejectedValue(new Error('boom'))
    const { handle, status, ctx } = await open(stdio({ initialDelayMs: 1, maxDelayMs: 2, maxAttempts: 2 }))
    await handle.ready
    expect(status()).toMatchObject({ status: 'reconnecting', toolCount: 0, lastError: 'Error: boom' })
    await vi.waitFor(() => { expect(status()?.status).toBe('failed') })
    expect(status()).toMatchObject({ failedAttempts: 3, maxAttempts: 2 })
    await handle.dispose()
    await ctx.fiber.dispose()
  })

  it('reports failed at once when reconnect is disabled, and names a lost connection', async () => {
    const { handle, status, ctx } = await open(stdio({ enabled: false }))
    await handle.ready
    instances[0]?.onclose?.()
    expect(status()).toMatchObject({ status: 'failed', lastError: 'connection lost' })
    await handle.dispose()
    await ctx.fiber.dispose()
  })
})

describe('manual reconnect', () => {
  it('replaces a live generation, resyncs tools, and clears the last error', async () => {
    const { handle, status, reconnect, ctx } = await open(stdio())
    await handle.ready
    mockListTools.mockResolvedValue(listing('c'))
    await reconnect()
    expect(instances).toHaveLength(2)
    expect(mockClose).toHaveBeenCalledOnce()
    expect(status()).toMatchObject({ status: 'connected', toolCount: 1 })
    expect(ctx.tools.get('mcp__srv__c')).toBeDefined()
    expect(ctx.tools.get('mcp__srv__a')).toBeUndefined()
    await handle.dispose()
    await ctx.fiber.dispose()
  })

  it('restarts a connection that gave up, with a fresh budget', async () => {
    mockConnect.mockRejectedValue(new Error('down'))
    const { handle, status, reconnect, ctx } = await open(stdio({ enabled: false }))
    await handle.ready
    expect(status()?.status).toBe('failed')
    mockConnect.mockResolvedValue(undefined)
    await reconnect()
    expect(status()).toMatchObject({ status: 'connected', failedAttempts: 0 })
    await handle.dispose()
    await ctx.fiber.dispose()
  })

  it('cancels a pending backoff timer and connects now', async () => {
    mockConnect.mockRejectedValueOnce(new Error('first'))
    const { handle, status, reconnect, ctx } = await open(stdio({ initialDelayMs: 30_000, maxDelayMs: 30_000 }))
    await handle.ready
    expect(status()?.status).toBe('reconnecting')
    await reconnect()
    expect(status()).toMatchObject({ status: 'connected' })
    expect(mockConnect).toHaveBeenCalledTimes(2)
    await handle.dispose()
    await ctx.fiber.dispose()
  })

  it('joins an attempt already in flight instead of starting another', async () => {
    const gate: PromiseWithResolvers<void> = Promise.withResolvers()
    mockConnect.mockImplementationOnce(() => gate.promise)
    const { handle, reconnect, ctx } = await open(stdio())
    const joined = reconnect()
    gate.resolve()
    await joined
    expect(instances).toHaveLength(1)
    await handle.dispose()
    await ctx.fiber.dispose()
  })

  it('refuses after disposal and when the old transport will not confirm closure', async () => {
    vi.useFakeTimers()
    const { handle, reconnect, ctx } = await open(stdio())
    await vi.advanceTimersByTimeAsync(0)
    await handle.ready
    mockClose.mockImplementation(() => Promise.resolve())
    const refused = reconnect()
    const rejection = expect(refused).rejects.toThrow('transport closure could not be confirmed')
    await vi.advanceTimersByTimeAsync(6_000)
    await rejection
    mockClose.mockImplementation(function (this: { onclose?: () => void }) { this.onclose?.(); return Promise.resolve() })
    await handle.dispose()
    await expect(reconnect()).rejects.toThrow('disposed')
    await ctx.fiber.dispose()
  })
})

describe('testMcpServer', () => {
  it('lists tools without registering them and closes the connection', async () => {
    const result = await testMcpServer(stdio())
    expect(result).toMatchObject({ ok: true, protocolEra: 'legacy', tools: [
      { name: 'a', description: 'a tool' }, { name: 'b', description: 'b tool' },
    ] })
    expect(mockClose).toHaveBeenCalledOnce()
  })

  it('treats a server without tools as an empty listing and keeps tools without descriptions', async () => {
    caps.value = {}
    expect(await testMcpServer({ transport: 'streamable-http', serverName: 's', url: 'https://mcp.example/', headers: {},
      toolCallTimeoutMs: 1000, failOnStartupError: false })).toMatchObject({ ok: true, tools: [] })
    caps.value = { tools: {} }
    mockListTools.mockResolvedValue({ tools: [{ name: 'bare', inputSchema: { type: 'object' } }] })
    expect(await testMcpServer(stdio())).toMatchObject({ tools: [{ name: 'bare' }] })
  })

  it('reports an unknown protocol era when the server has not settled one', async () => {
    era.value = undefined
    expect(await testMcpServer(stdio())).toMatchObject({ ok: true, protocolEra: 'unknown' })
    era.value = 'legacy'
  })

  it('reports a connection failure and a non-Error rejection without rejecting', async () => {
    mockConnect.mockRejectedValueOnce(new Error('refused'))
    expect(await testMcpServer(stdio())).toMatchObject({ ok: false, error: 'refused' })
    mockConnect.mockRejectedValueOnce('plain')
    expect(await testMcpServer(stdio())).toMatchObject({ ok: false, error: 'plain' })
  })

  it('closes an unattached transport and tolerates a failing close', async () => {
    mockConnect.mockImplementationOnce(function (this: { transport?: object | undefined }) {
      this.transport = undefined
      return Promise.reject(new Error('early'))
    })
    expect(await testMcpServer(stdio())).toMatchObject({ ok: false, error: 'early' })
    expect(mockClose).not.toHaveBeenCalled()
    mockClose.mockRejectedValueOnce(new Error('already gone'))
    expect(await testMcpServer(stdio())).toMatchObject({ ok: true })
  })
})

describe('mcp-prober', () => {
  it('answers mcpResources.test when mounted with zero active MCP servers', async () => {
    const ctx = new Context()
    try {
      await ctx.plugin(SystemPrompt)
      await ctx.plugin(ToolRuntime)
      await ctx.plugin(McpResourceRuntime)
      const fiber = await ctx.plugin(mcpProber)
      expect(ctx.mcpResources.list()).toEqual([])
      const result = await ctx.mcpResources.test({
        transport: 'stdio',
        serverName: 'draft-server',
        command: 'echo',
      })
      expect(result).toMatchObject({
        ok: true,
        protocolEra: 'legacy',
        tools: [
          { name: 'a', description: 'a tool' },
          { name: 'b', description: 'b tool' },
        ],
      })
      expect(ctx.tools.get('mcp__draft-server__a')).toBeUndefined()
      await fiber.dispose()
      await expect(ctx.mcpResources.test({
        transport: 'stdio',
        serverName: 'draft-server',
        command: 'echo',
      })).rejects.toThrow('No MCP client is loaded to test a connection')
    } finally {
      await ctx.fiber.dispose()
    }
  })
})
