/** The Host route the MCP OAuth redirect lands on. */
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import type { ConnectionFetchRoute } from '@moonweaveai/cantilune-client-connection'
import McpResources, { type McpServerOAuth } from '@moonweaveai/cantilune-mcp-resources'
import ToolRuntime from '@moonweaveai/cantilune-tools'
import SystemPrompt from '@moonweaveai/cantilune-system-prompt'
import McpController from '../src/mcp.ts'
import { MCP_OAUTH_CALLBACK_PATH, MCP_OAUTH_CHANNEL, McpOAuthCallback } from '../src/mcp-oauth-callback.ts'

async function boot(complete: McpServerOAuth['complete']) {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  const routes: ConnectionFetchRoute[] = []
  ctx.provide('connection', { fetch: { register: (route: ConnectionFetchRoute) => { routes.push(route); return () => Promise.resolve() } } } as never)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime, { mode: 'native' })
  await ctx.plugin(McpResources)
  await ctx.plugin(McpController)
  await ctx.plugin(McpOAuthCallback)
  ctx.mcpResources.register('beta', {
    request: () => Promise.resolve(null),
    oauth: {
      begin: () => Promise.resolve({ status: 'authorized' }), complete,
      pending: state => Promise.resolve(state === 'in-flight'),
      status: () => Promise.resolve({ signedIn: true, refreshable: false }), revoke: () => Promise.resolve({ revoked: true }),
    },
  })
  const route = routes[0]!
  return { route, call: (query: string) => route.fetch(new Request(`http://host${MCP_OAUTH_CALLBACK_PATH}?${query}`)) }
}

describe('MCP OAuth callback route', () => {
  it('registers one owner-fenced GET route', async () => {
    const { route } = await boot(() => Promise.resolve())
    expect(route).toMatchObject({ path: '/api/mcp.oauth-callback', methods: ['GET'] })
  })

  it('completes the matching sign-in and tells the Connectors tab through the broadcast channel', async () => {
    const complete = vi.fn(() => Promise.resolve())
    const { call } = await boot(complete)
    const response = await call('code=c1&state=in-flight&iss=https%3A%2F%2Fiss.example')
    expect(response.status).toBe(200)
    expect(complete).toHaveBeenCalledWith({ code: 'c1', state: 'in-flight', iss: 'https://iss.example' })
    const html = await response.text()
    expect(html).toContain('data-server="beta"')
    expect(html).toContain('data-ok="1"')
    expect(html).toContain(MCP_OAUTH_CHANNEL)
    expect(response.headers.get('content-security-policy')).toMatch(/script-src 'sha256-[A-Za-z0-9+/=]+'/u)
    expect(response.headers.get('cache-control')).toBe('no-store')
  })

  it('refuses a callback no server started, an error redirect and a malformed address', async () => {
    const complete = vi.fn(() => Promise.resolve())
    const { call } = await boot(complete)
    const forged = await call('code=c1&state=forged')
    expect(forged.status).toBe(400)
    expect(await forged.text()).toContain('does not match')
    const denied = await call('error=access_denied&error_description=%3Cb%3Eno%3C%2Fb%3E')
    expect(denied.status).toBe(400)
    const text = await denied.text()
    expect(text).toContain('&#60;b&#62;no&#60;/b&#62;')
    expect(text).toContain('data-ok="0"')
    expect((await call('error=access_denied')).status).toBe(400)
    expect((await call('code=only')).status).toBe(400)
    expect((await call('state=only')).status).toBe(400)
    expect(complete).not.toHaveBeenCalled()
  })

  it('reports a failed exchange', async () => {
    const { call } = await boot(() => Promise.reject(new Error('token endpoint refused')))
    const response = await call('code=c&state=in-flight')
    expect(response.status).toBe(400)
    expect(await response.text()).toContain('token endpoint refused')
  })

  it('reports a non-Error failure', async () => {
    // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- A non-Error rejection reason is the case under test.
    const { call } = await boot(() => Promise.reject('plain'))
    expect(await (await call('code=c&state=in-flight')).text()).toContain('plain')
  })
})
