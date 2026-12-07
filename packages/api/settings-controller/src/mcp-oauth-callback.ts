/**
 * Host landing route of the MCP OAuth redirect. The authorization server sends the person's browser here; the route
 * finishes the sign-in that is in flight for the callback's `state` and tells the Connectors tab through a
 * same-origin broadcast, so nobody pastes a redirect URL.
 *
 * @module @moonweaveai/cantilune-api-settings-controller/src/mcp-oauth-callback.ts
 */

import { createHash } from 'node:crypto'
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/cantilune-client-connection'

/** Exact Connection route an MCP server's `oauth.redirectUrl` points at. */
export const MCP_OAUTH_CALLBACK_PATH = '/api/mcp.oauth-callback'

/** Same-origin broadcast channel the Connectors tab listens on. */
export const MCP_OAUTH_CHANNEL = 'dsh-mcp-oauth'

const PAGE_SCRIPT = `const d=document.body.dataset;try{const c=new BroadcastChannel('${MCP_OAUTH_CHANNEL}');c.postMessage({server:d.server,ok:d.ok==='1'});c.close()}catch(e){}`
const SCRIPT_HASH = createHash('sha256').update(PAGE_SCRIPT).digest('base64')

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/gu, character => `&#${String(character.charCodeAt(0))};`)
}

function page(status: number, server: string, ok: boolean, message: string): Response {
  const body = '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Connector sign-in</title></head>'
    + `<body data-server="${escapeHtml(server)}" data-ok="${ok ? '1' : '0'}" style="font:16px system-ui;margin:3rem auto;max-width:32rem;padding:0 1rem">`
    + `<p role="status">${escapeHtml(message)}</p><script>${PAGE_SCRIPT}</script></body></html>`
  return new Response(body, {
    status,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'referrer-policy': 'no-referrer',
      'x-content-type-options': 'nosniff',
      'content-security-policy': `default-src 'none'; style-src 'unsafe-inline'; script-src 'sha256-${SCRIPT_HASH}'`,
    },
  })
}

/**
 * Serve the OAuth redirect inside Connection's owner-only fence.
 * @param ctx - Host context carrying the `mcpController`.
 * @param request - the GET the authorization server redirected the browser to.
 * @returns a small result page; the status is 400 when the sign-in did not complete.
 */
async function handle(ctx: Context, request: Request): Promise<Response> {
  const query = new URL(request.url).searchParams
  const refused = query.get('error')
  if (refused !== null) return page(400, '', false, `Sign-in was refused: ${query.get('error_description') ?? refused}`)
  const code = query.get('code')
  const state = query.get('state')
  if (code === null || code === '' || state === null || state === '') {
    return page(400, '', false, 'This address is not an authorization callback.')
  }
  const iss = query.get('iss') ?? undefined
  try {
    const server = await ctx.mcpController.completeCallback(code, state, iss)
    return page(200, server, true, `Signed in to ${server}. You can close this tab.`)
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error)
    return page(400, '', false, `Sign-in failed: ${message}`)
  }
}

/** Mounts the callback route beside the `mcp` Remote namespace. */
export const McpOAuthCallback = {
  inject: ['connection', 'mcpController'],
  apply(ctx: Context): void {
    ctx.effect(() => ctx.connection.fetch.register({
      path: MCP_OAUTH_CALLBACK_PATH,
      methods: ['GET'],
      requestBody: 'buffered',
      fetch: request => handle(ctx, request),
    }), 'settings-controller: MCP OAuth callback')
  },
}
