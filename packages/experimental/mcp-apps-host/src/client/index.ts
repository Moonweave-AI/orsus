/** Browser entry for MCP Apps: a conversation node that runs received apps in a sandboxed iframe. */
import type { Context } from '@moonweaveai/cordis'
import remote from '@moonweaveai/cantilune-experimental-mcp-apps-host/remote'
import { mountMcpApps } from './mount.ts'

export { inject } from './mount.ts'
export { AppBridge, MCP_APPS_PROTOCOL_VERSION, RPC_ERROR } from './bridge.ts'
export type { BridgeOptions } from './bridge.ts'
export { APP_CSP, appDocument, FORBIDDEN_SANDBOX_TOKENS, SANDBOX_TOKENS } from './sandbox.ts'
export { appsForClosing, mcpAppsDefinition } from './node.ts'
export type { McpAppEntry, McpAppsTurnData } from './node.ts'
export type { McpAppsKey } from './locales.ts'
export type { McpAppActions } from './McpApp.tsx'
export type { McpAppsInjected } from './McpAppsTail.tsx'

declare module '@moonweaveai/cantilune-client-ui-slots' {
  interface LocaleNamespaceMap { mcpApps: import('./locales.ts').McpAppsKey }
}

/**
 * Mount the Remote methods and the app conversation node.
 * @param ctx - browser plugin context.
 * @returns disposer joining UI and Remote withdrawal.
 */
export async function apply(ctx: Context): Promise<() => Promise<void>> { return await mountMcpApps(ctx, remote) }
