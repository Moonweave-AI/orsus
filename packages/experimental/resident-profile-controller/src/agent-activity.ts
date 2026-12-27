/**
 * Task-oriented view of the shared agent state for the cluster page.
 * @module @moonweaveai/orsus-experimental-resident-profile-controller/src/agent-activity
 */

import type { AgentActivity, AgentStateView, AgentStatus } from './types.ts'

/**
 * Restate one shared state in the activity vocabulary.
 * @param view - shared state of a resident.
 * @param status - its lifecycle status.
 * @param frozen - whether the freeze control stops it.
 * @returns the activity entry.
 */
export function activityOf(view: AgentStateView, status: AgentStatus, frozen: boolean): AgentActivity {
  const residentId = view.agentId
  if (status === 'archived') return { residentId, state: 'archived' }
  if (frozen || status !== 'active') return { residentId, state: 'refused' }
  if (view.state === 'paused') return { residentId, state: 'paused' }
  if (view.state !== 'thinking' && view.state !== 'tool' && !(view.state === 'waiting' && view.sessionId !== undefined)) {
    return { residentId, state: 'idle' }
  }
  return {
    residentId,
    state: 'working',
    ...view.task === undefined ? {} : { task: view.task },
    ...view.sessionId === undefined ? {} : { sessionId: view.sessionId },
    ...view.state === 'waiting' ? { waiting: true as const } : {},
  }
}
