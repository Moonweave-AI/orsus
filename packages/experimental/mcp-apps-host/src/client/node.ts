/** Conversation node that folds `mcp-apps/resource` events into per-Turn app entries. */

import type { ConversationNodeDefinition } from '@moonweaveai/cantilune-client-ui-conversation/client'
import type { TurnTailOwnerProps } from '@moonweaveai/cantilune-client-ui-chat/client'
import type { McpAppResourceRecord } from '../types.ts'

/** One app the Turn received, ready to render. */
export interface McpAppEntry {
  /** Log position of the resource event; later entries sort after earlier ones. */
  readonly seq: number
  /** Tool call that carried the app. */
  readonly callId: McpAppResourceRecord['callId']
  /** Resource URI. */
  readonly uri: string
  /** Supplying MCP server. */
  readonly server: string
  /** Text the model saw as that tool call's result, delivered to the app after its handshake. */
  readonly resultText: string | undefined
}

/** Apps received during one Turn, published as Turn data. */
export interface McpAppsTurnData {
  readonly apps: readonly McpAppEntry[]
}

declare module '@moonweaveai/cantilune-client-ui-conversation/client' {
  interface ConversationTurnDataMap {
    /** MCP apps carried by this Turn's tool results. */
    mcpApps: McpAppsTurnData
  }
}

interface McpAppsState extends McpAppsTurnData {
  readonly turn: number
}

/** Turn-local accumulator of received apps and the result text of their calls. */
export const mcpAppsDefinition: ConversationNodeDefinition<McpAppsState> = {
  kind: 'mcpApps',
  match: (event) => {
    if (event.type === 'turn/start') return { id: String(event.data.turn), role: 'start' }
    if (event.type === 'mcp-apps/resource' || event.type === 'tool/result') {
      return { id: String(event.data.turn), role: 'update' }
    }
    return null
  },
  start: (_context, match) => {
    if (match.event.type !== 'turn/start') throw new Error('mcpApps start requires turn/start')
    return { turn: match.event.data.turn, apps: [] }
  },
  update: (context, match) => {
    const { event } = match
    if (event.type === 'mcp-apps/resource') {
      const { callId, uri, server } = event.data
      return { ...context.state, apps: [...context.state.apps, { seq: event.seq, callId, uri, server, resultText: undefined }] }
    }
    if (event.type !== 'tool/result' || event.data.message.isError === true) return context.state
    const callId = event.data.message.source.callId
    if (!context.state.apps.some(app => app.callId === callId && app.resultText === undefined)) return context.state
    const resultText = event.data.message.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n')
    return { ...context.state, apps: context.state.apps.map(app => app.callId === callId ? { ...app, resultText } : app) }
  },
  buildLocationData: (context, scope, previous) => {
    if (scope !== 'turn' || context.state === undefined) return null
    if (previous?.kind === 'turn' && previous.turn === context.state.turn && previous.key === 'mcpApps'
      && previous.value.apps === context.state.apps) return previous
    return { kind: 'turn', turn: context.state.turn, key: 'mcpApps', value: { apps: context.state.apps } }
  },
}

/**
 * Select the apps received before a closing reply.
 * @param owner - closing Turn and sequence.
 * @returns entries in log order; empty when the Turn received none.
 */
export function appsForClosing(owner: TurnTailOwnerProps): readonly McpAppEntry[] {
  return (owner.turn.data.get('mcpApps')?.apps ?? []).filter(app => app.seq < owner.seq)
}
