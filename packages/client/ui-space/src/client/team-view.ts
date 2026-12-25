/** Pure presentation facts for the projects and tasks workbench: tones, saved views, progress, and participants. */
import { relativeTimeFormat } from '@moonweaveai/orsus-client-ui-primitives'
import { appLocale } from './format-locale.ts'
import type { ProjectOverview, TeamTask, teamMembers } from '@moonweaveai/orsus-space/types'

/** Status tone shared by status icons, chips, progress rings, and health marks. */
export type WorkTone = 'done' | 'ongoing' | 'warning' | 'error' | 'idle'
/** Built-in task views offered as filter chips; a view narrows the groups without changing the stored selection. */
export type TaskView = 'all' | 'attention' | 'running' | 'done'
/** Ordered built-in views. */
export const TASK_VIEWS: readonly TaskView[] = ['all', 'attention', 'running', 'done']

/** One participant avatar with the image source already resolved from the screen avatar cache. */
export interface ParticipantAvatar {
  readonly id: string
  readonly name: string
  readonly avatar: TeamMemberIdentity['avatar']
  readonly src: string | undefined
  readonly kind: 'human' | 'agent'
}

/**
 * Choose the tone of a task's leading status icon.
 * @param task - one workbench task row.
 * @returns warning for attention, ongoing while a run is active, done after acceptance, otherwise idle.
 */
export function taskTone(task: TeamTask): WorkTone {
  if (task.group === 'needsAttention') return 'warning'
  if (task.activeRunCount > 0) return 'ongoing'
  return task.status === 'done' ? 'done' : 'idle'
}

/**
 * Test whether a task belongs to a built-in view.
 * @param task - one workbench task row.
 * @param view - the selected built-in view.
 * @returns true when the task is visible in that view.
 */
export function inTaskView(task: TeamTask, view: TaskView): boolean {
  if (view === 'attention') return task.group === 'needsAttention'
  if (view === 'running') return task.activeRunCount > 0
  if (view === 'done') return task.group === 'recentComplete' || task.group === 'history'
  return true
}

/**
 * Choose the tone of a project health mark.
 * @param health - recorded project health.
 * @returns done for on-track, idle for unassessed, warning otherwise.
 */
export function healthTone(health: ProjectOverview['health']): WorkTone {
  if (health === 'on_track') return 'done'
  return health === 'unknown' ? 'idle' : 'warning'
}

/**
 * Choose the arc tone of a project's progress ring.
 * @param project - current project overview.
 * @param ratio - completion from projectRatio.
 * @returns idle when unmeasured, done when complete, warning when health needs attention, otherwise ongoing.
 */
export function ringTone(project: ProjectOverview, ratio: number | null): WorkTone {
  if (ratio === null) return 'idle'
  if (ratio === 1) return 'done'
  return healthTone(project.health) === 'warning' ? 'warning' : 'ongoing'
}

/**
 * Compute the completion ratio of a project, preferring accepted milestones over completed tasks.
 * @param project - current project overview.
 * @returns a ratio between zero and one, or null when neither milestones nor tasks exist.
 */
export function projectRatio(project: ProjectOverview): number | null {
  if (project.progress.ratio !== null) return Math.min(1, Math.max(0, project.progress.ratio))
  if (project.taskCounts.total === 0) return null
  return Math.min(1, project.taskCounts.completed / project.taskCounts.total)
}

/**
 * Find the first milestone that has not been accepted.
 * @param project - current project overview.
 * @returns the milestone title, or null when every milestone is accepted or none exist.
 */
export function nextMilestone(project: ProjectOverview): string | null {
  return project.milestones.find(milestone => milestone.acceptedAt === null)?.title ?? null
}

/** Identity facts of one active member as listed by `teamMembers`. */
export type TeamMemberIdentity = Pick<ReturnType<typeof teamMembers>[number], 'id' | 'name' | 'avatar' | 'kind'>

/**
 * Resolve project participants to renderable avatars in project order.
 * @param project - current project overview.
 * @param members - active members of the space.
 * @param avatars - cached avatar image sources keyed by blob id.
 * @returns one avatar per participant that is still an active member.
 */
export function participantAvatars(project: ProjectOverview, members: readonly TeamMemberIdentity[],
  avatars: Readonly<Record<string, string>>): ParticipantAvatar[] {
  const byId = new Map(members.map(member => [member.id, member]))
  return project.participants.flatMap((participant) => {
    const member = byId.get(participant.principalId)
    if (member === undefined) return []
    return [{ id: member.id, name: member.name, avatar: member.avatar,
      src: member.avatar.kind === 'image' ? avatars[member.avatar.blobId] : undefined, kind: member.kind === 'ai' ? 'agent' as const : 'human' as const }]
  })
}

const UNITS = [['year', 31_536_000], ['month', 2_592_000], ['day', 86_400], ['hour', 3600], ['minute', 60]] as const

/**
 * Format an instant relative to now in the viewer's locale.
 * @param iso - ISO timestamp.
 * @param now - comparison instant in milliseconds.
 * @returns a short relative phrase such as "2 days ago".
 */
export function relativeTime(iso: string, now: number): string {
  const seconds = Math.round((Date.parse(iso) - now) / 1000)
  const format = relativeTimeFormat(appLocale(), 'short')
  const unit = UNITS.find(([, size]) => Math.abs(seconds) >= size)
  return unit === undefined ? format(Math.trunc(seconds / 60) || 0, 'minute') : format(Math.trunc(seconds / unit[1]), unit[0])
}

/** Kinds of dated facts shown in a task's activity timeline. */
export type TimelineKey = 'created' | 'started' | 'submitted' | 'accepted' | 'updated'
/** One dated task fact. */
export interface TimelineEvent {
  readonly key: TimelineKey
  readonly at: string
}

/**
 * List the recorded dates of a task, newest first.
 * @param task - one task with its recorded lifecycle dates.
 * @returns created, started, submitted, accepted, and last-updated facts; the update appears only when later than every other fact.
 */
export function taskTimeline(task: TeamTask): TimelineEvent[] {
  const events: TimelineEvent[] = [{ key: 'created', at: task.createdAt }]
  if (task.startedAt !== null) events.push({ key: 'started', at: task.startedAt })
  if (task.humanSubmission !== null) events.push({ key: 'submitted', at: task.humanSubmission.submittedAt })
  if (task.acceptedAt !== null) events.push({ key: 'accepted', at: task.acceptedAt })
  const latest = Math.max(...events.map(event => Date.parse(event.at)))
  if (Date.parse(task.updatedAt) > latest) events.push({ key: 'updated', at: task.updatedAt })
  return events.toSorted((a, b) => Date.parse(b.at) - Date.parse(a.at))
}
