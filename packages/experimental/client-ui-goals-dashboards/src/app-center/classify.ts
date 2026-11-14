/**
 * Map an MCP tool call to the action class declared for its server.
 * A server that is not listed stays `external-send`, which is the autonomy default for MCP tools.
 */

import type { McpActionClass, McpServerPolicy } from './policy.ts'

const MCP_TOOL = /^mcp__([A-Za-z0-9_-]{1,32})__/

/**
 * Classify one tool call from the current MCP policy.
 * @param toolName - the registered tool name.
 * @param servers - the live MCP rows. Resident allow-lists are not applied; the classifier does not receive the caller.
 * @returns the server's class, `external-send` for an unlisted MCP server, or undefined for a tool this card does not own.
 */
export function classifyMcpTool(
  toolName: string,
  servers: readonly McpServerPolicy[],
): { readonly kind: 'class'; readonly actionClass: McpActionClass } | undefined {
  const serverName = MCP_TOOL.exec(toolName)?.[1]
  if (serverName === undefined) return undefined
  const declared = servers.find(server => server.serverName === serverName)
  return { kind: 'class', actionClass: declared?.actionClass ?? 'external-send' }
}
