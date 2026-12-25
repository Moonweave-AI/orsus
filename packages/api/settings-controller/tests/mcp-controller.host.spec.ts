/** `mcp` Remote over the real resource runtime with scripted connection providers. */
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import McpResources, { type McpResourceProvider, type McpServerOAuth, type McpServerState } from '@moonweaveai/orsus-mcp-resources'
import ToolRuntime from '@moonweaveai/orsus-tools'
import SystemPrompt from '@moonweaveai/orsus-system-prompt'
import { remoteMethods } from '@moonweaveai/orsus-typert-protocol'
import McpController from '../src/mcp.ts'

const STATE: McpServerState = { status: 'connected', toolCount: 3, failedAttempts: 0, maxAttempts: 5, connectedAt: 7 }

function oauth(overrides: Partial<McpServerOAuth> = {}): McpServerOAuth {
  return {
    begin: () => Promise.resolve({ status: 'redirect', authorizationUrl: 'https://auth.example/authorize' }),
    complete: () => Promise.resolve(),
    pending: () => Promise.resolve(true),
    status: () => Promise.resolve({ signedIn: true, scope: 'read', expiresAt: 9, refreshable: true }),
    revoke: () => Promise.resolve({ revoked: false, reason: 'unsupported' }),
    ...overrides,
  }
}

function provider(extra: Partial<McpResourceProvider> = {}): McpResourceProvider {
  return { request: () => Promise.resolve(null), ...extra }
}

async function boot(options: { editor?: object } = {}) {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime, { mode: 'native' })
  await ctx.plugin(McpResources)
  if (options.editor !== undefined) ctx.provide('configEditor', options.editor as never)
  await ctx.plugin(McpController)
  return ctx
}

describe('mcp Remote', () => {
  it('publishes the namespace methods', async () => {
    const ctx = await boot()
    expect(ctx.mcpController.typertRemote.namespace).toBe('mcp')
    expect(remoteMethods(ctx.mcpController).map(method => method.method)).toEqual([
      'list', 'test', 'reconnect', 'oauthBegin', 'oauthComplete', 'oauthStatus', 'oauthRevoke', 'addServer', 'removeServer',
    ])
  })

  it('lists servers with state, the entry that configures each, and whether the page can remove it', async () => {
    const entry = { options: { id: 'mcp-alpha', config: { serverName: 'alpha' } } }
    const other = { options: { id: 'bundled', config: { serverName: 'beta' } } }
    const editor = {
      entries: () => [entry, other, { options: { id: 'plain' } }],
      describe: (candidate: typeof entry) => ({ profileOwned: candidate === entry }),
    }
    const ctx = await boot({ editor })
    ctx.mcpResources.register('alpha', provider({ status: () => STATE }))
    ctx.mcpResources.register('beta', provider({ oauth: oauth() }))
    ctx.mcpResources.register('gamma', provider())
    expect(ctx.mcpController.list()).toEqual([
      { name: 'alpha', oauth: false, connection: STATE, entryId: 'mcp-alpha', removable: true },
      { name: 'beta', oauth: true, entryId: 'bundled', removable: false },
      { name: 'gamma', oauth: false, removable: false },
    ])
  })

  it('sends a last connection error with its credentials hidden', async () => {
    const ctx = await boot()
    const state: McpServerState = { ...STATE, status: 'failed', lastError: 'refused https://ada:p-1@mcp.example/?token=abc' }
    ctx.mcpResources.register('alpha', provider({ status: () => state }))
    expect(ctx.mcpController.list()[0]?.connection).toEqual({
      ...state, lastError: 'refused https://ada:••••••@mcp.example/?token=••••••',
    })
  })

  it('lists without a configuration editor', async () => {
    const ctx = await boot()
    ctx.mcpResources.register('alpha', provider())
    expect(ctx.mcpController.list()).toEqual([{ name: 'alpha', oauth: false, removable: false }])
  })

  it('tests a draft and reports a failed connection as a result', async () => {
    const ctx = await boot()
    const prober = vi.fn()
      .mockResolvedValueOnce({ ok: true, tools: [{ name: 'a', description: 'd' }], protocolEra: 'modern', durationMs: 4 })
      .mockResolvedValueOnce({ ok: false, error: 'refused', durationMs: 1 })
      .mockResolvedValueOnce({ unexpected: true })
      .mockRejectedValueOnce(new Error('bad config'))
      .mockRejectedValueOnce('plain failure')
    ctx.mcpResources.registerProber(prober)
    const draft = { serverName: 'x', transport: 'stdio' as const, command: 'echo' }
    expect(await ctx.mcpController.test(draft)).toMatchObject({ ok: true, protocolEra: 'modern' })
    expect(await ctx.mcpController.test(draft)).toEqual({ ok: false, error: 'refused', durationMs: 1 })
    await expect(ctx.mcpController.test(draft)).rejects.toMatchObject({ code: 'gateway/internal' })
    await expect(ctx.mcpController.test(draft)).rejects.toMatchObject({ code: 'mcp/rejected', message: 'bad config' })
    await expect(ctx.mcpController.test(draft)).rejects.toMatchObject({ code: 'mcp/rejected', message: 'plain failure' })
    await expect(ctx.mcpController.test({ serverName: 'bad name', transport: 'stdio' })).rejects.toMatchObject({ code: 'mcp/rejected' })
  })

  it('hides credentials in the text of a failed or refused connection test', async () => {
    const ctx = await boot()
    ctx.mcpResources.registerProber(vi.fn()
      .mockResolvedValueOnce({ ok: false, error: 'GET https://team:s3cret@mcp.example/sse failed', durationMs: 1 })
      .mockRejectedValueOnce(new Error('GET https://mcp.example/sse?token=abc123 refused')))
    const draft = { serverName: 'x', transport: 'stdio' as const, command: 'echo' }
    expect(await ctx.mcpController.test(draft)).toMatchObject({ error: 'GET https://team:••••••@mcp.example/sse failed' })
    await expect(ctx.mcpController.test(draft)).rejects.toMatchObject({ message: 'GET https://mcp.example/sse?token=•••••• refused' })
  })

  it('reconnects, and refuses an unknown server or a provider that cannot reconnect', async () => {
    const ctx = await boot()
    const reconnect = vi.fn(() => Promise.resolve())
    ctx.mcpResources.register('alpha', provider({ reconnect }))
    ctx.mcpResources.register('fixed', provider())
    await ctx.mcpController.reconnect('alpha')
    expect(reconnect).toHaveBeenCalledOnce()
    await expect(ctx.mcpController.reconnect('fixed')).rejects.toMatchObject({ code: 'mcp/rejected', details: { server: 'fixed' } })
    await expect(ctx.mcpController.reconnect('missing')).rejects.toMatchObject({ code: 'mcp/rejected' })
  })

  it('drives the OAuth sign-in without returning a token', async () => {
    const ctx = await boot()
    const complete = vi.fn(() => Promise.resolve())
    ctx.mcpResources.register('beta', provider({ oauth: oauth({ complete }) }))
    ctx.mcpResources.register('plain', provider())
    expect(await ctx.mcpController.oauthBegin('beta')).toEqual({ status: 'redirect', authorizationUrl: 'https://auth.example/authorize' })
    await ctx.mcpController.oauthComplete('beta', 'code', 'state', undefined)
    await ctx.mcpController.oauthComplete('beta', 'code', 'state', 'https://iss.example')
    expect(complete).toHaveBeenNthCalledWith(1, { code: 'code', state: 'state' })
    expect(complete).toHaveBeenNthCalledWith(2, { code: 'code', state: 'state', iss: 'https://iss.example' })
    expect(await ctx.mcpController.oauthStatus('beta')).toEqual({ signedIn: true, scope: 'read', expiresAt: 9, refreshable: true })
    expect(await ctx.mcpController.oauthRevoke('beta')).toEqual({ revoked: false, reason: 'unsupported' })
    await expect(ctx.mcpController.oauthBegin('plain')).rejects.toMatchObject({ code: 'mcp/rejected' })
  })

  it('finishes the sign-in whose in-flight state matches a callback', async () => {
    const ctx = await boot()
    const complete = vi.fn(() => Promise.resolve())
    ctx.mcpResources.register('aplain', provider())
    ctx.mcpResources.register('other', provider({ oauth: oauth({ pending: () => Promise.resolve(false) }) }))
    ctx.mcpResources.register('beta', provider({ oauth: oauth({ complete }) }))
    expect(await ctx.mcpController.completeCallback('code', 'state', undefined)).toBe('beta')
    expect(await ctx.mcpController.completeCallback('code', 'state', 'https://iss.example')).toBe('beta')
    expect(complete).toHaveBeenNthCalledWith(1, { code: 'code', state: 'state' })
    expect(complete).toHaveBeenNthCalledWith(2, { code: 'code', state: 'state', iss: 'https://iss.example' })
    const lone = await boot()
    lone.mcpResources.register('other', provider({ oauth: oauth({ pending: () => Promise.resolve(false) }) }))
    await expect(lone.mcpController.completeCallback('code', 'state', undefined)).rejects.toThrow('does not match')
  })

  it('omits absent optional OAuth facts', async () => {
    const ctx = await boot()
    ctx.mcpResources.register('beta', provider({ oauth: oauth({
      status: () => Promise.resolve({ signedIn: false, refreshable: false }),
      revoke: () => Promise.resolve({ revoked: true }),
    }) }))
    expect(await ctx.mcpController.oauthStatus('beta')).toEqual({ signedIn: false, refreshable: false })
    expect(await ctx.mcpController.oauthRevoke('beta')).toEqual({ revoked: true })
  })

  it('adds a local server as a profile entry and removes it again', async () => {
    const added: unknown[] = []
    const entries: Array<{ options: { id: string; config: { serverName: string } } }> = []
    const ctx = await boot({ editor: {
      entries: () => entries,
      describe: () => ({ profileOwned: true }),
      addEntry: (row: { id: string; config: { serverName: string } }) => {
        added.push(row)
        entries.push({ options: row })
        ctx.mcpResources.register(row.config.serverName, provider())
        return Promise.resolve()
      },
      removeEntry: vi.fn(() => Promise.resolve()),
    } })
    const config = { serverName: 'local', transport: 'stdio' as const, command: 'node', args: ['server.js'] }
    expect(await ctx.mcpController.addServer(config)).toMatchObject({ name: 'local', entryId: 'mcp-local', removable: true })
    expect(added).toEqual([{ id: 'mcp-local', name: '@moonweaveai/orsus-mcp-client', config }])
    await expect(ctx.mcpController.addServer(config)).rejects.toMatchObject({ code: 'mcp/rejected', message: expect.stringContaining('already configured') as string })
    await ctx.mcpController.removeServer('local')
    // oxlint-disable-next-line typescript/unbound-method -- a vi.fn() spy has no `this`
    expect(ctx.get('configEditor')?.removeEntry).toHaveBeenCalledWith('mcp-local')
  })

  it('reports a refused add, a malformed draft, a blind removal and an added server the runtime does not list', async () => {
    const ctx = await boot({ editor: {
      entries: () => [],
      describe: () => ({ profileOwned: false }),
      addEntry: vi.fn()
        .mockRejectedValueOnce(new Error('failed to start'))
        .mockResolvedValueOnce(undefined),
      removeEntry: () => Promise.reject(new Error('The profile patch inserted no entry "mcp-ghost"')),
    } })
    const config = { serverName: 'local', transport: 'streamable-http' as const, url: 'https://x.example/mcp' }
    await expect(ctx.mcpController.addServer(config)).rejects.toMatchObject({ code: 'mcp/rejected', message: 'failed to start' })
    await expect(ctx.mcpController.addServer({ transport: 'stdio' })).rejects.toMatchObject({ code: 'mcp/rejected' })
    expect(await ctx.mcpController.addServer(config)).toEqual({ name: 'local', oauth: false, removable: false })
    await expect(ctx.mcpController.removeServer('ghost')).rejects.toMatchObject({ code: 'mcp/rejected', message: expect.stringContaining('no entry') as string })
  })

  it('names the missing services', async () => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await ctx.plugin(McpController)
    expect(() => ctx.mcpController.list()).toThrow('MCP resource service is absent')
    await expect(ctx.mcpController.addServer({ serverName: 'a', transport: 'stdio' })).rejects.toThrow('MCP resource service is absent')
    const withRuntime = await boot()
    await expect(withRuntime.mcpController.addServer({ serverName: 'a', transport: 'stdio' })).rejects.toThrow('configuration editor is absent')
  })

  it('refuses a non-owner caller in every method', async () => {
    const ctx = await boot()
    Object.defineProperty(ctx.mcpController['ctx'], 'invocation', { value: { peer: { principal: { kind: 'guest' } } } })
    const controller = ctx.mcpController
    expect(() => controller.list()).toThrow('owner session')
    const calls = [
      controller.test({ serverName: 'a', transport: 'stdio' }), controller.reconnect('a'), controller.oauthBegin('a'),
      controller.oauthComplete('a', 'c', 's', undefined), controller.oauthStatus('a'), controller.oauthRevoke('a'),
      controller.addServer({ serverName: 'a', transport: 'stdio' }), controller.removeServer('a'),
    ]
    for (const call of calls) await expect(call).rejects.toMatchObject({ code: 'mcp/forbidden' })
  })
})
