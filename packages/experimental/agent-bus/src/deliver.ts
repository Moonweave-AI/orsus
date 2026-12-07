/** Inbox boundary selection for a framed message to a resident thread. */

import type { Agent } from '@moonweaveai/cantilune-agent'
import type { UserMessage } from '@moonweaveai/cantilune-llm'

/**
 * Steer a running resident thread, or follow up an idle one so cold resume wakes.
 * @param agent - resident thread agent.
 * @param message - framed message.
 * @returns which inbox boundary accepted it.
 */
export function deliverToAgent(agent: Agent, message: UserMessage): 'steer' | 'followup' {
  if (agent.status === 'running') {
    agent.steer(message)
    return 'steer'
  }
  agent.followup(message)
  return 'followup'
}
