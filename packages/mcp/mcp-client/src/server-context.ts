/**
 * Publish connection-owned MCP resources and literal server instructions.
 *
 * @module @moonweaveai/cantilune-mcp-client
 */

import type { Context } from '@moonweaveai/cordis'
import type { McpResourceProvider, McpServerOAuth } from '@moonweaveai/cantilune-mcp-resources'
import { beginMcpOAuth, completeMcpOAuth, mcpOAuthStatus, revokeMcpOAuth, type McpOAuthOptions } from './oauth.ts'
import type {} from '@moonweaveai/cantilune-system-prompt'

/** Connection-owned values used by the resource and prompt consumers. */
export interface ServerContext {
  /** Resource access through the current connection generation. */
  resources: McpResourceProvider
  /**
   * Read the last successfully connected server's attributed instructions.
   * @returns literal prompt text, or an empty string when no server instructions are active.
   */
  instructions(): string
}

/**
 * Contribute server context to the services enabled by this composition.
 * @param ctx - server plugin's registration scope and effect owner.
 * @param server - configured server identity.
 * @param connection - live resource operations and successful instruction snapshot.
 * @param oauth - sign-in options when the server uses OAuth; the connector page then drives the sign-in.
 */
export function registerServerContext(ctx: Context, server: string, connection: ServerContext, oauth?: McpOAuthOptions): void {
  ctx.inject(['mcpResources'], (inner) => {
    const provider = oauth === undefined ? connection.resources : { ...connection.resources, oauth: oauthOperations(oauth) }
    inner.mcpResources.register(server, provider)
  })
  ctx.inject(['systemPrompt'], (inner) => {
    inner.systemPrompt.section({
      name: `mcp:${server}`,
      order: inner.systemPrompt.getSectionOrder('MCP_SERVERS'),
      interpolate: false,
      text: () => connection.instructions(),
    })
  })
}

/** The sign-in operations a connector page drives, bound to one server's options. */
function oauthOperations(options: McpOAuthOptions): McpServerOAuth {
  return {
    begin: () => beginMcpOAuth(options),
    complete: callback => completeMcpOAuth(options, callback),
    pending: async state => (await options.store.read())?.state === state,
    status: () => mcpOAuthStatus(options.store),
    revoke: () => revokeMcpOAuth(options),
  }
}
