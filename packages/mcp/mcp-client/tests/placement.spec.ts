/** Servers placed in an environment: stdio through the environment's runtime, HTTP through the relay. */
import { spawn } from 'node:child_process'
import { connect } from 'node:net'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, onTestFinished } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import SystemPrompt from '@moonweaveai/orsus-system-prompt'
import ToolRuntime from '@moonweaveai/orsus-tools'
import McpResources from '@moonweaveai/orsus-mcp-resources'
import { createScope } from '@moonweaveai/orsus-scope'
import type { Agent } from '@moonweaveai/orsus-agent'
import { brandString } from '@moonweaveai/orsus-brand'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import { ToolCallId } from '@moonweaveai/orsus-llm'
import * as McpClient from '../src/index.ts'
import { testMcpServer } from '../src/probe.ts'
import { fakeProvider, freePort, placedServer, type FakeProvider } from './placement-support.ts'

async function host(provider?: FakeProvider): Promise<Context> {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(McpResources)
  if (provider !== undefined) ctx.provide('mcpPlacement', provider)
  return ctx
}

const stdioConfig = (extra: Partial<McpClient.Config> = {}): McpClient.Config => McpClient.Config({
  transport: 'stdio', serverName: 'placed', command: process.execPath, args: [placedServer, 'stdio'],
  placement: 'environment', failOnStartupError: true, reconnect: { enabled: true, initialDelayMs: 1, maxDelayMs: 5, maxAttempts: 3 },
  ...extra,
} as McpClient.Config)

const owner = { id: brandString<SessionId>('agent-1') } as Agent

async function mount(ctx: Context, config: McpClient.Config) {
  const scope = createScope(ctx, owner)
  const fiber = scope.ctx.plugin(McpClient, config)
  onTestFinished(() => scope.dispose())
  return { scope, fiber }
}

async function callWhere(ctx: Context): Promise<{ pid: number }> {
  const result = await ctx.tools.execute({
    name: 'mcp__placed__where', arguments: {}, agent: owner, callId: ToolCallId('where'), signal: new AbortController().signal,
  })
  const text = JSON.stringify(result)
  return { pid: Number(/pid\\*"\\*:(\d+)/u.exec(text)?.[1]) }
}

describe('environment placement', () => {
  const exitsAtProbe = fileURLToPath(new URL('./fixtures/exits-at-probe-server.mjs', import.meta.url))

  it('starts a server that ends at the revision probe once more with the initialize handshake', async () => {
    const provider = await fakeProvider()
    onTestFinished(() => provider.dispose())
    const ctx = await host(provider)
    const { fiber } = await mount(ctx, stdioConfig({ args: [exitsAtProbe] }))
    await fiber
    expect(provider.opened).toBe(2)
    expect(ctx.tools.get('mcp__placed__ping', owner)).toBeDefined()
  })

  it('reports the error of a server that ends again, without a further start in that attempt', async () => {
    const provider = await fakeProvider()
    onTestFinished(() => provider.dispose())
    const ctx = await host(provider)
    const { fiber } = await mount(ctx, stdioConfig({ args: [exitsAtProbe, 'broken'], reconnect: { enabled: false } }))
    await expect(Promise.resolve(fiber)).rejects.toMatchObject({
      message: 'mcp-client(placed): initial connection or tool synchronization failed',
      cause: expect.objectContaining({ message: expect.stringMatching(/closed/iu) as string }) as Error,
    })
    expect(provider.opened).toBe(2)
    expect(provider.closedCount()).toBe(2)
  })

  it('does not start a server that ended at the probe again while its target cannot be released', async () => {
    const provider = await fakeProvider()
    onTestFinished(() => provider.dispose())
    const open = provider.open.bind(provider)
    Object.assign(provider, {
      open: async (...args: Parameters<typeof open>) => ({ ...await open(...args), close: () => Promise.reject(new Error('target busy')) }),
    })
    const ctx = await host(provider)
    const { fiber } = await mount(ctx, stdioConfig({ args: [exitsAtProbe] }))
    await expect(Promise.resolve(fiber)).rejects.toMatchObject({
      message: 'mcp-client(placed): initial connection or tool synchronization failed',
    })
    expect(provider.opened).toBe(1)
    expect(ctx.tools.get('mcp__placed__ping', owner)).toBeUndefined()
  })

  it('runs a stdio server through the provider and releases the target on disposal', async () => {
    const provider = await fakeProvider()
    onTestFinished(() => provider.dispose())
    const ctx = await host(provider)
    const { scope, fiber } = await mount(ctx, stdioConfig())
    await fiber
    expect(provider.opened).toBe(1)
    expect((await callWhere(ctx)).pid).not.toBe(process.pid)
    await scope.dispose()
    expect(provider.closedCount()).toBe(1)
  })

  it('reconnects through a new target when the provider ends the old one', async () => {
    const provider = await fakeProvider()
    onTestFinished(() => provider.dispose())
    const ctx = await host(provider)
    const { fiber } = await mount(ctx, stdioConfig())
    await fiber
    const first = (await callWhere(ctx)).pid
    provider.endTarget()
    await expect.poll(() => provider.opened, { timeout: 5000 }).toBe(2)
    await expect.poll(async () => (await callWhere(ctx).catch(() => ({ pid: first }))).pid, { timeout: 5000 }).not.toBe(first)
    expect(provider.closedCount()).toBeGreaterThanOrEqual(1)
  })

  it('reaches an HTTP server on loopback through the relay', async () => {
    const provider = await fakeProvider()
    onTestFinished(() => provider.dispose())
    const port = await freePort()
    const server = await startHttpFixture(port)
    const ctx = await host(provider)
    const config = McpClient.Config({
      transport: 'streamable-http', serverName: 'placed', url: `http://127.0.0.1:${port}/mcp`,
      placement: 'environment', failOnStartupError: true, headers: { 'x-test': '1' },
    })
    const { scope, fiber } = await mount(ctx, config)
    await fiber
    expect((await callWhere(ctx)).pid).toBe(server.pid)
    await scope.dispose()
    expect(provider.closedCount()).toBe(1)
  })

  it('fails the connection with the relay diagnostic when nothing listens', async () => {
    const provider = await fakeProvider()
    onTestFinished(() => provider.dispose())
    const port = await freePort()
    const ctx = await host(provider)
    const config = McpClient.Config({
      transport: 'streamable-http', serverName: 'placed', url: `http://localhost:${port}/mcp`,
      placement: 'environment', failOnStartupError: true, reconnect: { enabled: false },
    })
    const { fiber } = await mount(ctx, config)
    await expect(fiber).rejects.toThrow()
    await expect.poll(() => provider.closedCount()).toBe(1)
  })

  it('starts a stdio server in an explicit directory and addresses default ports and bracketed hosts', async () => {
    const provider = await fakeProvider()
    onTestFinished(() => provider.dispose())
    const ctx = await host(provider)
    const { fiber } = await mount(ctx, stdioConfig({ cwd: process.cwd() }))
    await fiber
    for (const url of ['http://localhost/mcp', 'http://[::1]:9/mcp']) {
      const config = McpClient.Config({
        transport: 'streamable-http', serverName: 'other', url, placement: 'environment', failOnStartupError: true,
        reconnect: { enabled: false },
      })
      const { fiber: refused } = await mount(ctx, config)
      await expect(refused).rejects.toThrow()
    }
  })

  it('refuses unusable placement settings at load', async () => {
    const provider = await fakeProvider()
    onTestFinished(() => provider.dispose())
    const ctx = await host(provider)
    const http = (url: string, extra: object = {}) => ({ transport: 'streamable-http', serverName: 'placed', url, placement: 'environment', ...extra }) as McpClient.Config
    const cases: Array<[McpClient.Config, RegExp]> = [
      [http('https://127.0.0.1/mcp'), /loopback/u],
      [http('http://example.com/mcp'), /loopback/u],
      [http('http://127.0.0.1/mcp', { oauth: { redirectUrl: 'http://x/cb' } }), /oauth/u],
      [http('http://127.0.0.1/mcp', { maxForwardedConnections: 0 }), /maxForwardedConnections/u],
      [http('http://127.0.0.1/mcp', { relayCommand: ' ' }), /relayCommand/u],
      [{ ...stdioConfig(), terminateGraceMs: 0 }, /terminateGraceMs/u],
    ]
    for (const [config, message] of cases) {
      const { fiber } = await mount(ctx, config)
      await expect(fiber).rejects.toThrow(message)
    }
  })

  it('refuses environment placement without a provider or an owning scope', async () => {
    const bare = await host()
    const { fiber } = await mount(bare, stdioConfig())
    await expect(fiber).rejects.toThrow(/placement provider/u)
    const provider = await fakeProvider()
    onTestFinished(() => provider.dispose())
    const ctx = await host(provider)
    await expect(ctx.plugin(McpClient, stdioConfig())).rejects.toThrow(/Agent-scoped/u)
  })

  it('reports a provider refusal as a failed connection attempt', async () => {
    const provider = await fakeProvider('no environment is bound')
    onTestFinished(() => provider.dispose())
    const ctx = await host(provider)
    const { fiber } = await mount(ctx, stdioConfig({ reconnect: { enabled: false } }))
    await expect(fiber).rejects.toThrow()
  })

  it('does not test environment-placed servers from settings', async () => {
    const result = await testMcpServer(stdioConfig())
    expect(result.ok).toBe(false)
  })
})

/** Start the fixture's HTTP mode on the Host; the relay reaches it as if it ran in the environment. */
async function startHttpFixture(port: number): Promise<{ pid: number }> {
  const child = spawn(process.execPath, [placedServer, 'http', String(port)], { stdio: 'ignore' })
  onTestFinished(() => { child.kill() })
  for (let attempt = 0; attempt < 100; attempt++) {
    const open = await new Promise<boolean>((resolve) => {
      const socket = connect({ host: '127.0.0.1', port }, () => { socket.destroy(); resolve(true) })
      socket.on('error', () => { resolve(false) })
    })
    if (open) return { pid: child.pid ?? 0 }
    await new Promise(resolve => setTimeout(resolve, 50))
  }
  throw new Error('fixture did not start')
}
