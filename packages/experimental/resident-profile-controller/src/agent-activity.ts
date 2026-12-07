/**
 * Read-only activity projection of agents: what each is doing now, shared by Messages, Org, and Space assignee rings.
 * @module @moonweaveai/cantilune-experimental-resident-profile-controller/src/agent-activity
 */

import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/cantilune-experimental-duty'
import type { ResidentView } from '@moonweaveai/cantilune-experimental-resident'
import type {} from '@moonweaveai/cantilune-space'
import type { AgentActivity, AgentActivityTask, AgentStatus } from './types.ts'

/** Space run phases in which the agent is doing the task. */
const WORKING_PHASES: ReadonlySet<string> = new Set(['starting', 'running', 'waiting'])

/** One Space snapshot read, shared by every agent of one projection. */
export interface ActivityReader {
  /**
   * Read the activity of one agent.
   * @param resident - agent whose persona page the viewer may read.
   * @param status - its lifecycle status.
   * @returns state and, while a run is open, its task.
   */
  read(resident: ResidentView, status: AgentStatus): AgentActivity
}

/**
 * Read the open task runs of a Space once and answer per agent.
 * @param ctx - Host context.
 * @param spaceId - Space of the viewer.
 * @param viewer - the principal whose visible tasks and runs are projected.
 * @returns a reader for agents of that Space.
 */
export function activityReader(ctx: Context, spaceId: string, viewer: string): ActivityReader {
  const snapshot = ctx.spaceRegistry.snapshot(spaceId, viewer)
  const tasks = new Map(snapshot.pages.filter(page => page.kind === 'task' && page.lifecycle === 'active').map(page => [page.id, page]))
  const open = new Map<string, AgentActivityTask>()
  for (const run of [...snapshot.runs].sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt))) {
    const task = tasks.get(run.taskPageId)
    if (run.sessionId === null || task === undefined || !WORKING_PHASES.has(run.phase)) continue
    open.set(run.sessionId, { runId: run.id, taskId: task.id, title: task.title })
  }
  return {
    read(resident, status) {
      if (status === 'archived') return { residentId: resident.id, state: 'archived' }
      if (status !== 'active' || ctx.get('residentControls')?.isResidentFrozen(resident.id) === true) {
        return { residentId: resident.id, state: 'refused' }
      }
      if (ctx.get('duties')?.isPaused(resident.id) === true) return { residentId: resident.id, state: 'paused' }
      const task = ctx.residents.threads(resident.id).map(thread => open.get(thread.sessionId)).find(found => found !== undefined)
      return task === undefined ? { residentId: resident.id, state: 'idle' } : { residentId: resident.id, state: 'working', task }
    },
  }
}
