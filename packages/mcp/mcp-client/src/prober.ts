/**
 * Always-available MCP connection prober plugin: registers the one-shot
 * connection test on `ctx.mcpResources` so connector surfaces can probe a draft
 * MCP server configuration even when zero MCP servers are active.
 *
 * @module @moonweaveai/orsus-mcp-client/prober
 */

import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/orsus-credentials'
import type {} from '@moonweaveai/orsus-mcp-resources'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import { Config } from './index.ts'
import { createOAuthProvider, credentialOAuthStore } from './oauth.ts'
import { testMcpServer } from './probe.ts'

/** Cordis plugin name used by loader diagnostics. */
export const name = 'mcp-prober'

/** Services required by this plugin. */
export const inject = ['mcpResources']

/**
 * Register the one-shot MCP server connection prober on `ctx.mcpResources`.
 * @param ctx - plugin context carrying the MCP resources service.
 */
export function apply(ctx: Context): void {
  ctx.mcpResources.registerProber(async (probe: unknown): Promise<JsonValue> => {
    const resolved = Config(probe as Parameters<typeof Config>[0])
    const authProvider = resolved.transport === 'streamable-http' && resolved.oauth !== undefined
      ? (() => {
        const credentials = ctx.get('credentials')
        if (credentials === undefined) {
          throw new Error(`mcp-prober(${resolved.serverName}): oauth needs the credential store; mount a credentials provider before probing this server`)
        }
        return createOAuthProvider({
          serverUrl: resolved.url,
          store: credentialOAuthStore(credentials, resolved.serverName),
          redirectUrl: resolved.oauth.redirectUrl,
          ...resolved.oauth.scope === undefined ? {} : { scope: resolved.oauth.scope },
          ...resolved.oauth.clientName === undefined ? {} : { clientName: resolved.oauth.clientName },
          ...resolved.oauth.clientMetadataUrl === undefined ? {} : { clientMetadataUrl: resolved.oauth.clientMetadataUrl },
        })
      })()
      : undefined
    const result = await testMcpServer(resolved, authProvider)
    return JSON.parse(JSON.stringify(result)) as JsonValue
  })
}
