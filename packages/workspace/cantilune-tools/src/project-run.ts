/** Evidence-driven project execution, independent of a chat turn. @module dsh-cantilune-tools/project-run */

import { brandString, type Branded } from '@moonweaveai/cantilune-brand'
import type { VerificationCaseId } from '@moonweaveai/cantilune-space/types'

/** Identity of one durably authorized project execution. */
export type ProjectRunId = Branded<'ProjectRunId'>
/**
 * Brand an admitted project execution identity.
 * @param value - Domain-admitted identity.
 * @returns Nominal project execution identity.
 */
export const ProjectRunId = brandString<ProjectRunId>

/** Limits are supplied by the deployment, and fixed for each authorized project run. */
export interface ProjectRunLimits {
  readonly maxParallel: number
  readonly maxAttemptsPerTask: number
  readonly maxTasks: number
}

/** Durable project execution facts; task and attempt facts remain in the Space ledger. */
export interface ProjectRunRecord {
  readonly id: ProjectRunId
  readonly projectId: string
  readonly spaceId: string
  readonly authorizer: string
  readonly initiatorSessionId: string | null
  readonly initiatorRequestId: string | null
  readonly workSetId: string
  readonly cwd: string | null
  readonly toolPreset: string
  readonly reviewerAgentId: string
  readonly deliveryAgentId: string
  readonly planVersion: number
  readonly taskIds: readonly string[]
  /** Historical attempts excluded by a fresh explicit project admission; adopted open attempts consume one slot. */
  readonly taskAttemptBaselines?: Readonly<Record<string, number>>
  readonly contractDigests: Readonly<Record<string, string>>
  /** Independent review receipts whose output defects have been routed once in this execution. */
  readonly sourceRepairReceipts?: readonly string[]
  /** Automatic verification cannot execute original business tasks or replace its accepted input cohort. */
  readonly verificationOnly?: boolean
  readonly verificationSourceDigest?: string | null
  /** Accepted business inputs may grow; retained entries must remain exact. */
  readonly verificationSources?: Readonly<Record<string, string>>
  readonly deliveryTaskId: string | null
  readonly milestoneTasks: Readonly<Record<string, string>>
  readonly limits: ProjectRunLimits
  readonly phase: 'running' | 'waiting' | 'paused' | 'blocked' | 'completed' | 'cancelled'
  readonly revision: number
  readonly reason: string | null
  readonly pending: { readonly taskId: string; readonly kind: 'execute' | 'repair' | 'review' | 'delivery' | 'complete' | 'milestone_create' | 'milestone_accept'; readonly key: string } | null
  readonly createdAt: string
  readonly updatedAt: string
}

/** One current task projection, including evidence-backed completion and prerequisite checks. */
export interface ProjectRunTask {
  readonly id: string
  readonly state: 'ready' | 'repair' | 'running' | 'reviewing' | 'submitted' | 'accepted' | 'blocked' | 'awaiting_acceptance'
  readonly attemptCount: number
  readonly dependenciesSatisfied: boolean
  readonly reason: string | null
  /** Fixed verifier source version; business and unchanged legacy tasks omit this namespace. */
  readonly verificationCaseId?: VerificationCaseId
}

/** Stable operation identity includes the case so corrected source versions never collide with older command receipts.
 * @param projectRunId - Retained execution.
 * @param task - Current task and optional source case.
 * @param operation - Review or producer admission.
 * @param ordinal - Retained admission count.
 * @returns exact idempotency key.
 */
export function projectTaskOperationKey(projectRunId: string, task: Pick<ProjectRunTask, 'id' | 'verificationCaseId'>,
  operation: 'execute' | 'review', ordinal: number): string {
  return `${projectRunId}:${operation}:${task.id}${task.verificationCaseId === undefined ? '' : `:case:${task.verificationCaseId}`}:${ordinal}`
}

/** Trusted domain callbacks; all writes recheck current permissions and recorded project constraints. */
export interface ProjectRunHost {
  get(id: string): ProjectRunRecord
  put(record: ProjectRunRecord): Promise<void>
  inspect(record: ProjectRunRecord): readonly ProjectRunTask[]
  repair(record: ProjectRunRecord, taskId: string, key: string): Promise<void>
  execute(record: ProjectRunRecord, taskId: string, key: string): Promise<void>
  review(record: ProjectRunRecord, taskId: string, key: string): Promise<void>
  nextMilestone(record: ProjectRunRecord): { readonly id: string; readonly action: 'create' | 'accept' } | undefined
  createMilestone(record: ProjectRunRecord, milestoneId: string, key: string): Promise<string>
  acceptMilestone(record: ProjectRunRecord, milestoneId: string, key: string): Promise<void>
  createDelivery(record: ProjectRunRecord, key: string): Promise<string>
  complete(record: ProjectRunRecord, key: string): Promise<void>
}

/**
 * Advance one serialized project run from durable facts. A persisted pending operation is never replayed blindly.
 * The host owns serialization, event subscriptions, and lifecycle; waiting consumes no model calls.
 * @param host - authoritative reads and bounded, authorized effects.
 * @param id - project run selected by its owner.
 * @returns the latest committed execution state.
 */
export async function advanceProjectRun(host: ProjectRunHost, id: string): Promise<ProjectRunRecord> {
  let record = host.get(id)
  if (record.phase !== 'running' && record.phase !== 'waiting') return record
  const save = async (changes: Partial<Pick<ProjectRunRecord, 'phase' | 'reason' | 'pending' | 'deliveryTaskId' | 'milestoneTasks'>>): Promise<void> => {
    const current = host.get(id)
    record = { ...current, ...changes, revision: current.revision + 1, updatedAt: new Date().toISOString() }
    await host.put(record)
  }
  if (record.pending !== null) {
    await save({ phase: 'blocked', reason: `Inspect the interrupted ${record.pending.kind} operation ${record.pending.key} before resuming.` })
    return record
  }
  try {
    const tasks = host.inspect(record)
    if (tasks.length > record.limits.maxTasks) throw new Error('The authorized project task limit was exceeded.')
    const repair = tasks.find(task => task.state === 'repair')
    if (repair !== undefined) {
      if (repair.attemptCount >= record.limits.maxAttemptsPerTask) throw new Error(`Task ${repair.id} reached its repair limit; inspect its findings.`)
      const key = `${id}:repair:${repair.id}:${record.revision}`
      await save({ pending: { taskId: repair.id, kind: 'repair', key } })
      await host.repair(record, repair.id, key)
      await save({ pending: null, phase: 'running', reason: null })
      return record
    }
    let active = tasks.filter(task => task.state === 'running' || task.state === 'reviewing').length
    let launched = false
    for (const task of tasks) {
      if (task.state === 'submitted' && active < record.limits.maxParallel) {
        const key = projectTaskOperationKey(id, task, 'review', task.attemptCount)
        await save({ pending: { taskId: task.id, kind: 'review', key } })
        await host.review(record, task.id, key)
        await save({ pending: null })
        active++
      } else if (task.state === 'ready' && task.dependenciesSatisfied && active < record.limits.maxParallel) {
        if (task.attemptCount >= record.limits.maxAttemptsPerTask) throw new Error(`Task ${task.id} reached its attempt limit; inspect its review findings.`)
        const key = projectTaskOperationKey(id, task, 'execute', task.attemptCount + 1)
        await save({ pending: { taskId: task.id, kind: 'execute', key } })
        await host.execute(record, task.id, key)
        await save({ pending: null })
        active++; launched = true
      }
    }
    const currentTasks = host.inspect(record)
    const milestone = host.nextMilestone(record)
    if (milestone !== undefined) {
      const key = `${id}:milestone:${milestone.id}:${milestone.action}${milestone.action === 'create' ? ':space-v1' : ''}`
      await save({ pending: { taskId: milestone.id, kind: milestone.action === 'create' ? 'milestone_create' : 'milestone_accept', key } })
      if (milestone.action === 'create') {
        const taskId = await host.createMilestone(record, milestone.id, key)
        await save({ pending: null, milestoneTasks: { ...record.milestoneTasks, [milestone.id]: taskId } })
      } else { await host.acceptMilestone(record, milestone.id, key); await save({ pending: null }) }
      return record
    }
    if (currentTasks.length > 0 && currentTasks.every(task => task.state === 'accepted')) {
      if (record.deliveryTaskId === null) {
        const key = `${id}:delivery:space-v1`
        await save({ pending: { taskId: record.projectId, kind: 'delivery', key } })
        const deliveryTaskId = await host.createDelivery(record, key)
        await save({ pending: null, deliveryTaskId, phase: 'running', reason: null })
      } else {
        const key = `${id}:complete`
        await save({ pending: { taskId: record.deliveryTaskId, kind: 'complete', key } })
        await host.complete(record, key)
        await save({ pending: null, phase: 'completed', reason: null })
      }
    } else {
      const blocked = currentTasks.filter(task => task.state === 'blocked')
      const waitingOnWork = currentTasks.some(task => task.state === 'running' || task.state === 'reviewing' || task.state === 'submitted' || task.state === 'awaiting_acceptance')
      const ready = currentTasks.some(task => task.state === 'ready' && task.dependenciesSatisfied)
      const phase = blocked.length > 0 && !waitingOnWork && !ready ? 'blocked' : launched || active > 0 ? 'running' : 'waiting'
      const reason = phase === 'blocked' ? blocked.map(task => `${task.id}: ${task.reason ?? 'blocked'}`).join('\n')
        : !waitingOnWork && !ready ? 'No task is ready. Inspect prerequisite submission and acceptance evidence.' : null
      if (record.phase !== phase || record.reason !== reason) await save({ phase, reason })
    }
  } catch (error) {
    await save({ phase: 'blocked', reason: error instanceof Error ? error.message : 'Project execution stopped; inspect the retained operation and task state.' })
  }
  return record
}
