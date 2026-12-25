import type { Context } from '@moonweaveai/cordis'
import type { ConversationNodeDefinition } from '@moonweaveai/orsus-client-ui-conversation/client'

/**
 * State of one recorded environment binding: whether later computer calls run on a computer of the Agent's own,
 * separate from the Host's desktop.
 */
export interface ComputerPlaceState {
  readonly own: boolean
}

/** Whether a logged binding is an isolated computer. The records belong to the environment plugin, so they are read as unknown data. */
function isolatedBinding(binding: unknown): boolean {
  if (typeof binding !== 'object' || binding === null || !('isolation' in binding)) return false
  return binding.isolation !== 'same-world'
}

/**
 * State-only definition over `environment/bound` and `environment/changed`, so a Tool call can name the computer it
 * ran on. A log without these records ran on the Host's desktop.
 */
export const computerPlaceDefinition: ConversationNodeDefinition<ComputerPlaceState> = {
  kind: 'computer-place',
  match: (event) => {
    const type: string = event.type
    return type === 'environment/bound' || type === 'environment/changed'
      ? { id: String('seq' in event ? event.seq : ''), role: 'start' }
      : null
  },
  start: (_context, match) => {
    const type: string = match.event.type
    const data: unknown = match.event.data
    const binding = type === 'environment/changed'
      ? typeof data === 'object' && data !== null && 'current' in data ? data.current : undefined
      : data
    return { own: isolatedBinding(binding) }
  },
  update: context => context.state,
}

/**
 * Register the computer-place state contribution.
 * @param ctx - owning UI Conversation context.
 */
export function registerComputerPlaceConversationNode(ctx: Context): void {
  ctx.uiConversation.events.register(computerPlaceDefinition)
}
