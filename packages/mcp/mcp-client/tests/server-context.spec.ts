import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import SystemPrompt, { renderPrompt } from '@moonweaveai/cantilune-system-prompt'
import ToolRuntime from '@moonweaveai/cantilune-tools'
import { ToolCallId } from '@moonweaveai/cantilune-llm'
import McpResources from '@moonweaveai/cantilune-mcp-resources'
import { createScope } from '@moonweaveai/cantilune-scope'
import type { McpOAuthStore } from '../src/oauth.ts'
import { registerServerContext } from '../src/server-context.ts'

const roots: Context[] = []
afterEach(async () => { await Promise.all(roots.splice(0).map(ctx => ctx.fiber.dispose())) })

async function setup() {
  const ctx = new Context()
  roots.push(ctx)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(McpResources)
  return ctx
}

describe('MCP server context', () => {
  it('publishes literal instructions and withdraws the prompt and resource provider together', async () => {
    const ctx = await setup()
    let instructions = 'MCP server: docs\nKeep {{server.template}} literal.'
    const fiber = await ctx.plugin({ apply(inner: Context) {
      registerServerContext(inner, 'docs', {
        resources: { request: async () => ({ resources: [] }) },
        instructions: () => instructions,
      })
    } })
    expect(renderPrompt(await ctx.systemPrompt.assemble())).toContain(instructions)
    instructions = 'MCP server: docs\nUpdated instructions.'
    expect(renderPrompt(await ctx.systemPrompt.assemble())).toContain(instructions)
    await fiber.dispose()
    expect(renderPrompt(await ctx.systemPrompt.assemble())).not.toContain('MCP server: docs')
    const result = await ctx.tools.execute({
      name: 'list_mcp_resources', arguments: { server: 'docs' },
      callId: ToolCallId('disposed-resource'), signal: new AbortController().signal,
    })
    expect(result.isError).toBe(true)
  })

  it('shows scoped server instructions only to the owning scope', async () => {
    const ctx = await setup()
    const scopeKey = {}
    await ctx.plugin({ apply(inner: Context) {
      const scoped = createScope(inner, scopeKey)
      registerServerContext(scoped.ctx, 'private', {
        resources: { request: async () => ({ resources: [] }) },
        instructions: () => 'Private server instructions.',
      })
    } })
    expect(renderPrompt(await ctx.systemPrompt.assemble({ scope: scopeKey }))).toContain('Private server instructions.')
    expect(renderPrompt(await ctx.systemPrompt.assemble())).not.toContain('Private server instructions.')
  })

  it('tells whether a callback state belongs to the sign-in in flight', async () => {
    const ctx = await setup()
    const store: McpOAuthStore = { read: async () => ({ state: 'in-flight' }), update: async () => {}, clear: async () => {} }
    await ctx.plugin({ apply(inner: Context) {
      registerServerContext(inner, 'docs', {
        resources: { request: async () => ({ resources: [] }) },
        instructions: () => '',
      }, { serverUrl: 'http://127.0.0.1/mcp', redirectUrl: 'http://127.0.0.1/api/mcp.oauth-callback', store })
    } })
    const oauth = ctx.mcpResources.oauth('docs')
    expect(await oauth.pending('in-flight')).toBe(true)
    expect(await oauth.pending('forged')).toBe(false)
  })

  it('drives the sign-in operations of a connector page through the server store', async () => {
    const ctx = await setup()
    let record: { state?: string } | undefined = { state: 'in-flight' }
    const store: McpOAuthStore = { read: async () => record, update: async () => {}, clear: async () => { record = undefined } }
    await ctx.plugin({ apply(inner: Context) {
      registerServerContext(inner, 'docs', {
        resources: { request: async () => ({ resources: [] }) },
        instructions: () => '',
      }, { serverUrl: 'http://127.0.0.1:9/mcp', redirectUrl: 'http://127.0.0.1:9/callback', store })
    } })
    const oauth = ctx.mcpResources.oauth('docs')
    expect(await oauth.status()).toEqual({ signedIn: false, refreshable: false })
    await expect(oauth.complete({ code: 'c', state: 'forged' })).rejects.toThrow('does not match')
    await expect(oauth.begin()).rejects.toThrow()
    expect(await oauth.revoke()).toEqual({ revoked: false, reason: 'not signed in' })
    expect(record).toBeUndefined()
  })
})
