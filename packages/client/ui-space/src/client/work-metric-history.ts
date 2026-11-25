/** Historical Work counts from timestamped records in the current authorized scope. */
import type { ProjectOverview, TeamTask } from '@moonweaveai/dsh-space/types'

type ProjectFacts = Pick<ProjectOverview, 'createdAt' | 'updatedAt' | 'revision' | 'status' | 'health'>
type TaskFacts = Pick<TeamTask, 'createdAt' | 'updatedAt' | 'acceptedAt' | 'status'>
type Sample = { readonly active: number | null; readonly open: number | null; readonly done: number | null; readonly risk: number | null }

/**
 * Daily project and task counts for the current roster. An available receipt fixes the time of
 * a current acceptance. Earlier states overwritten by a revision are unknown.
 * @param projects - readable project records, including archived projects.
 * @param tasks - readable tasks currently associated with an active project.
 * @param now - Milliseconds since the epoch at the latest sample.
 * @returns Twenty-one daily samples through now, with gaps for unavailable counts.
 */
export function workMetricHistory(projects: readonly ProjectFacts[], tasks: readonly TaskFacts[], now: number): readonly Sample[] {
  const today = new Date(now)
  const projectRecords = projects.map(project => ({ created: Date.parse(project.createdAt),
    recorded: Date.parse(project.revision === 1 ? project.createdAt : project.updatedAt),
    active: project.status === 'active', risk: project.health === 'at_risk' || project.health === 'needs_attention' }))
  const taskRecords = tasks.map(task => ({
    created: Date.parse(task.createdAt), recorded: Date.parse(task.updatedAt),
    accepted: task.status === 'done' && task.acceptedAt !== null ? Date.parse(task.acceptedAt) : NaN,
    done: task.status === 'done', open: task.status !== 'done' && task.status !== 'cancelled',
  }))
  return Array.from({ length: 21 }, (_, index) => {
    const at = index === 20 ? now : new Date(today.getFullYear(), today.getMonth(), today.getDate() + index - 19).getTime() - 1
    const projectStates = projectRecords.map(project => at < project.created ? { active: false, risk: false }
      : at >= project.recorded ? { active: project.active, risk: project.active && project.risk } : null)
    const taskStates = taskRecords.map(task => at < task.created ? { open: false, done: false }
      : at >= task.accepted ? { open: false, done: true } : at >= task.recorded ? { open: task.open, done: task.done } : null)
    return {
      active: count(projectStates.map(state => state?.active ?? null)),
      open: count(taskStates.map(state => state?.open ?? null)),
      done: count(taskStates.map(state => state?.done ?? null)),
      risk: count(projectStates.map(state => state?.risk ?? null)),
    }
  })
}

function count(values: readonly (boolean | null)[]): number | null {
  let total = 0
  for (const value of values) {
    if (value === null) return null
    if (value) total++
  }
  return total
}
