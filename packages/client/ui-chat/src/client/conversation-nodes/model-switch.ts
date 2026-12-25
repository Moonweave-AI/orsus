import type { Context } from '@moonweaveai/cordis'
import type { ConversationNodeDefinition } from '@moonweaveai/orsus-client-ui-conversation/client'
import type {} from '@moonweaveai/orsus-api-session-controller/client'
import { chatNode } from './common.ts'

declare module '../contract/chat-nodes.ts' {
  interface ChatNodeDataMap {
    /** A recorded selection of another model, effective from the next turn. */
    'model-switch': { readonly provider: string; readonly model: string }
  }
}

interface ModelRoute { readonly provider: string; readonly model: string }

interface ModelSwitchState {
  /** Route of the latest recorded request header. */
  readonly sent: ModelRoute | undefined
  /** Route the next request is expected to use. */
  readonly chosen: ModelRoute
  /** Whether this event selected a route that differs from the one chosen before it. */
  readonly switched: boolean
}

const same = (left: ModelRoute, right: ModelRoute): boolean =>
  left.provider === right.provider && left.model === right.model

/**
 * Model-switch line, derived from `model/selection` against the route that `request/header`
 * and earlier selections established. A selection with no loaded earlier request shows no line, so choosing a model
 * for the first message leaves the Session blank.
 */
export const modelSwitchDefinition: ConversationNodeDefinition<ModelSwitchState> = {
  kind: 'model-switch',
  target: 'chat',
  match: event => event.type === 'request/header' || event.type === 'model/selection'
    ? { id: String(event.seq), role: 'start' }
    : null,
  start: (_context, match, reader) => {
    const previous = reader.previous<ModelSwitchState>('model-switch')?.state
    if (match.event.type === 'request/header') {
      const { provider, model } = match.event.data.header.config
      const sent = { provider, model }
      // A header that repeats the earlier route keeps a selection still waiting to be used.
      const waiting = previous?.sent !== undefined && same(previous.sent, sent)
      return { sent, chosen: waiting ? previous.chosen : sent, switched: false }
    }
    if (match.event.type !== 'model/selection') throw new Error('model-switch starts on a header or a selection')
    const { provider, model } = match.event.data
    const chosen = { provider, model }
    return { sent: previous?.sent, chosen, switched: previous?.sent !== undefined && !same(previous.chosen, chosen) }
  },
  update: context => context.state,
  buildViewNode: (context) => {
    const state = context.state
    const event = context.start?.event
    if (state?.switched !== true || event === undefined || event.type === 'assistant/live-chunk') return null
    return chatNode(context, 'model-switch', event.seq, state.chosen, { groupTree: 'turn' })
  },
}

/**
 * Register the model-switch line contribution.
 * @param ctx - owning UI Conversation context.
 */
export function registerModelSwitchConversationNode(ctx: Context): void {
  ctx.uiConversation.events.register(modelSwitchDefinition)
}
