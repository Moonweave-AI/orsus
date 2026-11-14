/**
 * Map an MCP tool call to the action class declared for its server.
 * A server that is not listed stays `external-send`, which is the autonomy default for MCP tools.
 */

import type { ActionClassification } from '@moonweaveai/dsh-experimental-autonomy'
import type { McpServerPolicy } from './policy.ts'

/**
 * Classify one tool call from the current MCP policy. The server comes from the definition the MCP client
 * registered (`mcpServer`), never from the tool name. A non-empty resident list admits only the listed residents;
 * any other resident gets a scope violation, which the autonomy gate denies at every level.
 * @param call - the call, with its calling resident and the definition the Agent resolves for the name.
 * @param servers - the live MCP rows.
 * @returns the server's class, `external-send` for an unlisted MCP server, a scope violation for a resident outside
 * the server's list, or undefined for a call whose definition names no MCP server.
 */
export function classifyMcpTool(
  call: { readonly residentId: string; readonly tool?: { readonly mcpServer?: string | undefined } | undefined },
  servers: readonly McpServerPolicy[],
): ActionClassification | undefined {
  const serverName = call.tool?.mcpServer
  if (serverName === undefined) return undefined
  const declared = servers.find(server => server.serverName === serverName)
  const actionClass = declared?.actionClass ?? 'external-send'
  if (declared !== undefined && declared.allowedResidents.length > 0 && !declared.allowedResidents.includes(call.residentId)) {
    return {
      kind: 'scope-violation',
      actionClass,
      reason: `MCP server '${serverName}' is not open to resident '${call.residentId}'.`,
    }
  }
  return { kind: 'class', actionClass }
}
