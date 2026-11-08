/**
 * Task status transitions and progress over page records.
 * A parent does not become done because its children did.
 * @module @moonweaveai/dsh-space/src/tasks
 */

/** Closed task statuses. Draft is stored and omitted from progress. */
export const TASK_STATUSES = [
  'draft', 'queued', 'running', 'waiting', 'paused', 'failed', 'rework', 'review', 'done', 'cancelled',
] as const

/** One task status. */
export type TaskStatus = typeof TASK_STATUSES[number]

const NEXT: Readonly<Record<TaskStatus, readonly TaskStatus[]>> = {
  draft: ['queued', 'cancelled'],
  queued: ['running', 'cancelled'],
  running: ['waiting', 'paused', 'failed', 'review', 'cancelled'],
  waiting: ['running', 'cancelled'],
  paused: ['running', 'cancelled'],
  failed: ['rework', 'cancelled'],
  rework: ['queued', 'cancelled'],
  review: ['done', 'rework', 'cancelled'],
  done: [],
  cancelled: [],
}

/** Why a transition was refused. */
export type TransitionRefusal = 'illegal' | 'self-accept'

/**
 * Decide whether a task may move from one status to another.
 * The assignee cannot accept (`review` to `done`) their own task.
 * @param from - current status.
 * @param to - requested status.
 * @param assigneeIsActor - whether the actor is the current assignee.
 * @returns `ok`, or the refusal.
 */
export function transitionTask(from: TaskStatus, to: TaskStatus, assigneeIsActor: boolean): 'ok' | TransitionRefusal {
  if (from === 'review' && to === 'done' && assigneeIsActor) return 'self-accept'
  return NEXT[from].includes(to) ? 'ok' : 'illegal'
}

/** Page fields progress and buckets read. */
export interface ProgressPage {
  /** Page id. */
  readonly id: string
  /** Page kind. */
  readonly kind: string
  /** Parent page, when this page is nested. */
  readonly parentId: string | null
  /** Task status. Null on pages that are not tasks. */
  readonly status: TaskStatus | null
  /** Leaf weight. Null uses 1. Zero is not counted. */
  readonly weight: number | null
}

/** Accepted leaf weight over the current plan. */
export interface TaskProgress {
  /** Sum of weights of done countable leaves. */
  readonly accepted: number
  /** Sum of weights of countable leaves. */
  readonly planned: number
  /** `accepted / planned`, or null when `planned` is 0. */
  readonly ratio: number | null
}

/** Counts after draft is omitted and rework is folded into start. */
export interface TaskBuckets {
  /** Queued, rework, paused, and failed. */
  readonly start: number
  /** Running and waiting. */
  readonly active: number
  /** Waiting for acceptance. */
  readonly review: number
  /** Accepted. */
  readonly done: number
}

function countable(page: ProgressPage): page is ProgressPage & { status: TaskStatus } {
  return page.kind === 'task' && page.status !== null && page.status !== 'draft' && page.status !== 'cancelled'
}

/**
 * Progress of the current plan: accepted countable leaf weight divided by current leaf weight.
 * @param pages - pages in one space.
 * @returns the ratio, or null when no leaf has a positive weight.
 */
export function taskProgress(pages: readonly ProgressPage[]): TaskProgress {
  const tasks = pages.filter(countable)
  const ids = new Set(tasks.map(page => page.id))
  const parents = new Set(tasks.flatMap(page => page.parentId !== null && ids.has(page.parentId) ? [page.parentId] : []))
  let accepted = 0
  let planned = 0
  for (const leaf of tasks) {
    if (parents.has(leaf.id)) continue
    const weight = leaf.weight ?? 1
    if (weight <= 0) continue
    planned += weight
    if (leaf.status === 'done') accepted += weight
  }
  return { accepted, planned, ratio: planned === 0 ? null : accepted / planned }
}

/**
 * Fold task statuses into the four board buckets.
 * @param pages - pages in one space.
 * @returns bucket counts. Draft and cancelled are omitted. Rework counts as start.
 */
export function taskBuckets(pages: readonly ProgressPage[]): TaskBuckets {
  let start = 0
  let active = 0
  let review = 0
  let done = 0
  for (const page of pages) {
    if (!countable(page)) continue
    if (page.status === 'done') done += 1
    else if (page.status === 'review') review += 1
    else if (page.status === 'running' || page.status === 'waiting') active += 1
    else start += 1
  }
  return { start, active, review, done }
}

/** Eight status buckets. Draft is omitted. Rework counts as start and stays on the page. */
export interface DetailedBuckets {
  readonly start: number
  readonly active: number
  readonly waiting: number
  readonly paused: number
  readonly failed: number
  readonly review: number
  readonly done: number
  readonly cancelled: number
}

/**
 * Count tasks into the eight statistics buckets.
 * @param pages - pages in one space.
 * @returns bucket counts. Draft is omitted. Rework counts as start.
 */
export function detailedBuckets(pages: readonly ProgressPage[]): DetailedBuckets {
  const counts: DetailedBuckets = { start: 0, active: 0, waiting: 0, paused: 0, failed: 0, review: 0, done: 0, cancelled: 0 }
  const next = { ...counts }
  for (const page of pages) {
    if (page.kind !== 'task' || page.status === null || page.status === 'draft') continue
    if (page.status === 'rework' || page.status === 'queued') next.start += 1
    else if (page.status === 'running') next.active += 1
    else if (page.status === 'waiting') next.waiting += 1
    else if (page.status === 'paused') next.paused += 1
    else if (page.status === 'failed') next.failed += 1
    else if (page.status === 'review') next.review += 1
    else if (page.status === 'done') next.done += 1
    else next.cancelled += 1
  }
  return next
}

/**
 * Tasks whose due time is before `now` and that are not done or cancelled.
 * @param pages - pages that carry `dueAt`.
 * @param now - comparison instant.
 * @returns the overdue count. A missing due time is not counted.
 */
export function overdueCount(pages: readonly (ProgressPage & { readonly dueAt: string | null })[], now: string): number {
  return pages.filter(page => page.kind === 'task' && page.dueAt !== null && page.dueAt < now && page.status !== 'done' && page.status !== 'cancelled' && page.status !== 'draft').length
}
