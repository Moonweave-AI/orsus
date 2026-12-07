/**
 * The work metrics service `ctx.workMetrics`: one Host source of the pending-decision, due-task, running-agent, and
 * goal-progress counts that Home, Inbox, and Goals show. A caller passes the verified member, and every count covers
 * only what that member may read.
 * @module @moonweaveai/cantilune-experimental-client-ui-goals-dashboards/goals/metrics
 */

import { Context, Service } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/cantilune-agent'
import { DECISION_KINDS, isInboxDeferred, type HumanInboxItem } from '@moonweaveai/cantilune-experimental-human-inbox/types'
import type {} from '@moonweaveai/cantilune-experimental-human-inbox'
import type { ObjectiveNode } from '@moonweaveai/cantilune-experimental-objectives'
import type {} from '@moonweaveai/cantilune-experimental-resident'
import type { VerifiedSpaceMember } from '@moonweaveai/cantilune-experimental-space-peer-auth'
import { type SpaceSnapshot } from '@moonweaveai/cantilune-space'
import z from '@moonweaveai/schemastery'
import type { WorkMetrics, WorkMetricsDue, WorkMetricsDueTask, WorkMetricsGoals } from './metrics-types.ts'
import { LOCAL_SPACE } from '../local-space.ts'

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Pending-decision, due-task, running-agent, and goal-progress counts for one verified Space member. */
    workMetrics: WorkMetricsService
  }
}

/** Tunables of the work metrics, set under `workMetrics` in the plugin configuration. */
export interface WorkMetricsConfig {
  /** Due-task window of the work metrics. */
  readonly workMetrics: {
    /** A dated task counts as upcoming when it is due within this many hours; overdue tasks always count. */
    readonly dueWindowHours: number
  }
}

/** Loader config. Absent fields use these defaults. */
export const Config = z.object({
  workMetrics: z.object({
    dueWindowHours: z.number().step(1).min(1).max(720).default(24),
  }).default({}),
})

/** Host services the metrics read. */
export const inject = ['spaceRegistry', 'residents', 'humanInbox', 'agents', 'objectives']

const MS_PER_HOUR = 3_600_000
const MS_PER_DAY = 86_400_000
const PAGE_SIZE = 100
/**
 * The one definition of "needs you": open items a member must decide or answer, namely the kinds settled with approve or
 * reject plus `question`, which asks the member for an answer. Alerts, reminders, and failures are listed in the Inbox but
 * never counted, so Home, the sidebar, and the Inbox header show the same number. Task reviews arrive as `draft` or
 * `proposal` items and are included.
 */
export const PENDING_DECISION_KINDS: readonly string[] = [...DECISION_KINDS, 'question']

/**
 * Compute the mean progress and state counts of an objective tree.
 * @param roots - the nested tree from the objectives service.
 * @returns state counts and the mean progress of active and achieved objectives.
 */
export function goalMetrics(roots: readonly ObjectiveNode[]): WorkMetricsGoals {
  let active = 0
  let achieved = 0
  let atRisk = 0
  let unmeasured = 0
  let sum = 0
  const pending = [...roots]
  for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
    pending.push(...node.children)
    const { objective, keyResults, progress } = node
    if (objective.state === 'achieved') achieved++
    else if (objective.state === 'active') {
      active++
      if (objective.confidence === 'at-risk' || objective.confidence === 'off-track') atRisk++
      if (keyResults.some(result => result.state !== 'ok')) unmeasured++
    } else continue
    sum += progress
  }
  const counted = active + achieved
  return { active, achieved, atRisk, unmeasured, progress: counted === 0 ? null : sum / counted }
}

/**
 * Whether a stored deadline has passed. A deadline at exactly midnight UTC names a calendar date, so it passes at the
 * end of that UTC day.
 * @param due - stored ISO-8601 deadline.
 * @param now - epoch milliseconds.
 * @returns true when the deadline lies in the past.
 */
function isOverdue(due: string, now: number): boolean {
  const at = Date.parse(due)
  return (at % MS_PER_DAY === 0 ? at + MS_PER_DAY : at) <= now
}

/**
 * Reads the work counts of a verified Space member. A member of a Space other than the one the goals are bound to gets
 * `goals: null`.
 */
export class WorkMetricsService extends Service {
  static readonly inject = inject

  /**
   * @param ctx - Host context carrying the services in {@link inject}.
   * @param config - due window and the Space whose objectives are counted.
   */
  constructor(ctx: Context, private readonly config: WorkMetricsConfig & { readonly spaceId?: string }) {
    super(ctx, 'workMetrics')
  }

  /**
   * Read every count for one member.
   * @param member - verified Space member; counts cover only what this member may read.
   * @param options - `now` overrides the clock; `signal` stops a long task or inbox scan.
   * @returns the counts, read at one instant.
   */
  read(member: VerifiedSpaceMember, options: { readonly now?: number; readonly signal?: AbortSignal } = {}): WorkMetrics {
    const now = options.now ?? Date.now()
    const tasks = this.dueTasks(member, { now, ...(options.signal === undefined ? {} : { signal: options.signal }) })
    const boundSpaceId = this.config.spaceId !== undefined && this.config.spaceId !== LOCAL_SPACE
      ? this.config.spaceId
      : undefined
    const goalsAllowed = boundSpaceId === undefined || member.spaceId === boundSpaceId
    return {
      generatedAt: now,
      pendingDecisions: this.pendingDecisions(member, now, options.signal),
      due: countDue(tasks, now, this.config.workMetrics.dueWindowHours),
      runningAgents: this.runningAgents(member, options.signal),
      goals: goalsAllowed ? goalMetrics(this.ctx.objectives.tree(member.spaceId)) : null,
    }
  }

  /**
   * Open dated tasks of the member's Space that the member may read, overdue ones and those due within the window or
   * the days after it. The list is not cut; callers apply their own display limit.
   * @param member - verified Space member.
   * @param options - `now` overrides the clock, `signal` stops the scan, and `horizonHours` sets how far past now a
   * deadline may lie (default: the due window).
   * @returns open tasks with a deadline at or before the horizon.
   */
  dueTasks(
    member: VerifiedSpaceMember,
    options: { readonly now?: number; readonly signal?: AbortSignal; readonly horizonHours?: number } = {},
  ): readonly WorkMetricsDueTask[] {
    const { signal } = options
    const snapshot: SpaceSnapshot = this.ctx.spaceRegistry.snapshot(member.spaceId, member.principalId)
    const horizon = (options.now ?? Date.now()) + (options.horizonHours ?? this.config.workMetrics.dueWindowHours) * MS_PER_HOUR
    const tasks: WorkMetricsDueTask[] = []
    for (const page of snapshot.pages) {
      signal?.throwIfAborted()
      if (page.kind !== 'task' || page.lifecycle !== 'active' || page.status === null || page.status === 'cancelled') continue
      const meta = snapshot.taskMeta.find(item => item.pageId === page.id)
      if (meta?.verificationFor != null) continue
      const acceptanceReason = page.status !== 'done' ? null
        : meta?.currentAcceptance !== undefined ? meta.currentAcceptance.reason
          : meta?.recheckRequired === true ? 'recheck_required' : meta === undefined ? 'evidence_missing' : null
      if (page.status === 'done' && acceptanceReason === null) continue
      // A date-only deadline can start up to a day away from its UTC instant, so keep a day of slack before the horizon.
      if (page.dueAt === null || !(Date.parse(page.dueAt) <= horizon + MS_PER_DAY)) continue
      const owner = snapshot.principals.find(person => person.id === meta?.ownerPrincipalId)
      const mine = page.assigneeAgentId === null && owner?.id === member.principalId
        && (owner.kind === 'local-user' || owner.kind === 'account') && !snapshot.runs.some(run => run.taskPageId === page.id)
      tasks.push({ id: page.id, title: page.title, due: page.dueAt, mine })
    }
    return tasks
  }

  private pendingDecisions(member: VerifiedSpaceMember, now: number, signal?: AbortSignal): number {
    let count = 0
    // Open items are read to the end: a recency cut would hide a decision that is still waiting.
    for (let offset = 0;; offset += PAGE_SIZE) {
      signal?.throwIfAborted()
      const page = this.ctx.humanInbox.list(member.principalId, undefined, { offset, limit: PAGE_SIZE, states: ['open'] })
      for (const item of page.items) if (awaiting(item) && !isInboxDeferred(item, member.principalId, now)) count++
      if (offset + page.items.length >= page.total || page.items.length === 0) return count
    }
  }

  private runningAgents(member: VerifiedSpaceMember, signal?: AbortSignal): number {
    let running = 0
    for (const resident of this.ctx.residents.list()) {
      signal?.throwIfAborted()
      if (resident.state === 'archived' || resident.charter.personaPage.spaceId !== member.spaceId
        || !this.canRead(resident.charter.personaPage.pageId, member.principalId)) continue
      if (this.ctx.residents.threads(resident.id).some(thread => this.ctx.agents.get(thread.sessionId)?.status === 'running')) running++
    }
    return running
  }

  private canRead(pageId: string, principalId: string): boolean {
    try {
      this.ctx.spaceRegistry.assertPageAction(pageId, principalId, 'read')
      return true
    } catch (denied: unknown) {
      if (denied instanceof Error && denied.name === 'SpaceStateError') return false
      throw denied
    }
  }
}

function awaiting(item: HumanInboxItem): boolean {
  return PENDING_DECISION_KINDS.includes(item.kind)
}

function countDue(tasks: readonly WorkMetricsDueTask[], now: number, windowHours: number): WorkMetricsDue {
  let overdue = 0
  let upcoming = 0
  for (const task of tasks) {
    if (isOverdue(task.due, now)) overdue++
    else if (Date.parse(task.due) <= now + windowHours * MS_PER_HOUR) upcoming++
  }
  return { overdue, upcoming }
}
