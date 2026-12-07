/**
 * Always-available MCP connection prober plugin: registers the one-shot
 * connection test on `ctx.mcpResources` so connector surfaces can probe a draft
 * MCP server configuration even when zero MCP servers are active.
 *
 * @module @moonweaveai/cantilune-mcp-client/prober
 */

import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/cantilune-mcp-resources'
import type { JsonValue } from '@moonweaveai/cantilune-util-values'
import { Config } from './index.ts'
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
    const result = await testMcpServer(resolved)
    return JSON.parse(JSON.stringify(result)) as JsonValue
  })
}
