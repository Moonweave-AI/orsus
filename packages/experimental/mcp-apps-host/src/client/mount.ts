/** Remote contribution and conversation-node registration lifecycle. */
import type { Context } from '@moonweaveai/cordis'
import type { SessionId } from '@moonweaveai/dsh-session/types'
import type {} from '@moonweaveai/dsh-api-remotes/client'
import type {} from '@moonweaveai/dsh-client-locale/client'
import type {} from '@moonweaveai/dsh-client-ui-chat/client'
import type {} from '@moonweaveai/dsh-client-ui-conversation/client'
import type {} from '@moonweaveai/dsh-client-ui-renderer/client'
import type {} from '@moonweaveai/dsh-experimental-mcp-apps-host/remote'
import type { TypertRemoteContribution } from '@moonweaveai/dsh-typert-protocol'
import type { McpAppActions } from './McpApp.tsx'
import { McpAppsTail, type McpAppsInjected } from './McpAppsTail.tsx'
import { en, NS, zh } from './locales.ts'
import { mcpAppsDefinition } from './node.ts'

/** Services required to mount the Remote and the conversation node. */
export const inject = ['remote', 'slots', 'locale', 'uiConversation']

function register(ctx: Context): void {
  const bound = new Map<SessionId, McpAppActions>()
  const actionsFor = (sessionId: SessionId): McpAppActions => {
    const existing = bound.get(sessionId)
    if (existing !== undefined) return existing
    const actions: McpAppActions = {
      load: async (entry, signal) => {
        const result = await ctx.remote.mcpApps.resource({ sessionId, callId: entry.callId, uri: entry.uri }, signal)
        if (!result.ok) throw result.error
        return result.value.html
      },
      callTool: async (entry, name, args, signal) => {
        const result = await ctx.remote.mcpApps.callTool({ sessionId, callId: entry.callId, uri: entry.uri, name, arguments: args }, signal)
        if (!result.ok) throw result.error
        return result.value
      },
    }
    bound.set(sessionId, actions)
    return actions
  }
  ctx.effect(() => ctx.uiConversation.events.register(mcpAppsDefinition), 'mcp-apps: conversation node')
  ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'mcp-apps: dictionaries')
  ctx.slots.inject('conversation.chat.turnTail', () => ctx.slots.register({
    name: 'conversation.chat.turnTail',
    id: '@moonweaveai/dsh-experimental-mcp-apps-host',
    locale: NS,
    inject: (): McpAppsInjected => ({ actionsFor }),
  }, McpAppsTail))
}

/**
 * Mount the Remote and register the app conversation node.
 * @param ctx - Client plugin lifetime.
 * @param contribution - generated Remote definitions.
 * @returns disposer that withdraws the UI before the Remote.
 */
export async function mountMcpApps(ctx: Context, contribution: TypertRemoteContribution): Promise<() => Promise<void>> {
  const unmountRemote = await ctx.remote.$mount(contribution)
  const ui = ctx.inject(['remote.mcpApps', ...inject.slice(1)], register)
  try { await ui } catch (error) { await ui.dispose(); await unmountRemote(); throw error }
  return async () => { await ui.dispose(); await unmountRemote() }
}
