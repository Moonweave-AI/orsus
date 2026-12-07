/**
 * Interruptible async multi-task coordinator: runs background proactive tasks concurrently with interactive chat
 * inside isolated sub-sessions guarded by monotonic Checkpoint revisions, pausing or steering cleanly when
 * high-priority user activity arrives and resuming from the latest valid checkpoint once idle.
 * @module @moonweaveai/orsus-experimental-heartbeat/async-tasks
 */

import { randomUUID } from 'node:crypto'
import type { ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import { SessionId } from '@moonweaveai/orsus-session'
import type { Clock } from '@moonweaveai/orsus-util-time'
import { HeartbeatError } from './errors.ts'
import { AsyncTaskId } from './ids.ts'

/** Lifecycle state of one isolated background proactive task. */
export type AsyncTaskState = 'running' | 'paused' | 'completed' | 'cancelled' | 'failed'

/** Output artifact produced by an isolated background task. */
export interface AsyncTaskArtifact {
  readonly id: string
  readonly label: string
  readonly kind: string
  readonly path?: string | undefined
}

/** Immutable revision-guarded checkpoint snapshot of a background task. */
export interface TaskCheckpoint {
  /** Monotonic revision matching the task's revision when saved. */
  readonly revision: number
  /** Epoch milliseconds when this checkpoint was captured. */
  readonly createdAt: number
  /** Concise progress summary safe for resume and Ambient UI display. */
  readonly summary: string
  /** Optional cursor or step marker for deterministic resume. */
  readonly cursor?: string | undefined
  /** Structured serializable state required to resume cleanly. */
  readonly data: Readonly<Record<string, unknown>>
}

/** Public snapshot of one isolated background task. */
export interface AsyncTaskRecord {
  readonly id: AsyncTaskId
  readonly title: string
  readonly residentId?: ResidentId | undefined
  /** Dedicated isolated sub-session id; always distinct from `interactiveSessionId`. */
  readonly sessionId: SessionId
  /** Optional interactive chat session this background task coexists with. */
  readonly interactiveSessionId?: SessionId | undefined
  readonly state: AsyncTaskState
  /** Current monotonic revision; incremented on every state transition, checkpoint, or steer. */
  readonly revision: number
  readonly priority: 'low' | 'normal' | 'high'
  /** Resource or workspace scope key used to identify conflicts with interactive user activity. */
  readonly scopeKey?: string | undefined
  readonly createdAt: number
  readonly updatedAt: number
  readonly pausedReason?: string | undefined
  readonly steeringNote?: string | undefined
  readonly checkpoints: readonly TaskCheckpoint[]
  readonly latestCheckpoint?: TaskCheckpoint | undefined
  readonly artifacts: readonly AsyncTaskArtifact[]
  /** When true, automatic pause caused by user activity resumes once the user becomes idle again. */
  readonly autoResumeOnIdle: boolean
}

/** Request accepted by {@link BackgroundTaskCoordinator.startAsyncTask}. */
export interface StartAsyncTaskRequest {
  readonly title: string
  readonly residentId?: ResidentId | undefined
  /** Optional explicit sub-session id; defaults to a fresh isolated `bg-task:<uuid>` session id. */
  readonly sessionId?: SessionId | undefined
  /** Optional interactive session id that must remain isolated from `sessionId`. */
  readonly interactiveSessionId?: SessionId | undefined
  readonly priority?: 'low' | 'normal' | 'high' | undefined
  readonly scopeKey?: string | undefined
  readonly initialCheckpoint?: {
    readonly summary: string
    readonly cursor?: string | undefined
    readonly data?: Readonly<Record<string, unknown>> | undefined
  } | undefined
  readonly artifacts?: readonly AsyncTaskArtifact[] | undefined
  readonly autoResumeOnIdle?: boolean | undefined
  /** Optional hook notified when the task is paused or interrupted. */
  readonly onPause?: ((task: AsyncTaskRecord) => void) | undefined
  /** Optional hook notified when the task resumes from its latest checkpoint. */
  readonly onResume?: ((task: AsyncTaskRecord) => void) | undefined
  /** Optional hook notified when steering guidance arrives. */
  readonly onSteer?: ((task: AsyncTaskRecord, instruction: string) => void) | undefined
  /** Optional hook notified when cancelled. */
  readonly onCancel?: ((task: AsyncTaskRecord) => void) | undefined
}

/** Input accepted by {@link BackgroundTaskCoordinator.checkpointTask}. */
export interface CheckpointTaskInput {
  /** Optimistic concurrency guard: must equal the task's current revision when supplied. */
  readonly expectedRevision?: number | undefined
  readonly summary: string
  readonly cursor?: string | undefined
  readonly data?: Readonly<Record<string, unknown>> | undefined
  readonly artifacts?: readonly AsyncTaskArtifact[] | undefined
}

/** High-priority interactive user activity signal that pauses or steers conflicting background tasks. */
export interface UserActivityInterrupt {
  /** Interactive chat session receiving user input. */
  readonly sessionId?: SessionId | undefined
  /** Optional resource or workspace scope touched by the interactive turn. */
  readonly scopeKey?: string | undefined
  /** Optional resident addressed by the user. */
  readonly residentId?: ResidentId | undefined
  /** Pause conflicting tasks (default) or attach steering guidance while keeping them running. */
  readonly mode?: 'pause' | 'steer' | undefined
  /** Steering instruction when `mode === 'steer'`, or custom pause reason when `mode === 'pause'`. */
  readonly note?: string | undefined
  /** When true, interrupts every running background task regardless of scope or session. */
  readonly global?: boolean | undefined
}

/** Filter accepted by {@link BackgroundTaskCoordinator.listAsyncTasks}. */
export interface AsyncTaskFilter {
  readonly state?: AsyncTaskState | undefined
  readonly residentId?: ResidentId | undefined
}

interface InternalTask {
  record: AsyncTaskRecord
  controller: AbortController
  readonly onPause?: ((task: AsyncTaskRecord) => void) | undefined
  readonly onResume?: ((task: AsyncTaskRecord) => void) | undefined
  readonly onSteer?: ((task: AsyncTaskRecord, instruction: string) => void) | undefined
  readonly onCancel?: ((task: AsyncTaskRecord) => void) | undefined
}

/** Coordinates concurrent background proactive tasks with isolated sub-sessions and revision-guarded checkpoints. */
export class BackgroundTaskCoordinator {
  private readonly tasks = new Map<AsyncTaskId, InternalTask>()

  /**
   * @param clock - time source for task and checkpoint timestamps.
   * @param onChange - optional listener notified on every state change.
   */
  constructor(
    private readonly clock: Clock,
    private readonly onChange?: () => void,
  ) {}

  /**
   * Start an isolated background proactive task with an initial revision-1 checkpoint.
   * @param request - task title, isolation metadata, optional hooks, and initial checkpoint.
   * @returns the newly created running task snapshot.
   * @throws HeartbeatError `HEARTBEAT_INVALID_SPEC` when the title is empty or `sessionId` equals `interactiveSessionId`.
   */
  startAsyncTask(request: StartAsyncTaskRequest): AsyncTaskRecord {
    const title = request.title.trim()
    if (title === '') throw new HeartbeatError('async background task requires a non-empty title', 'HEARTBEAT_INVALID_SPEC')
    const id = AsyncTaskId(`task-${randomUUID()}`)
    const sessionId = request.sessionId ?? SessionId(`bg-task:${id}`)
    if (request.interactiveSessionId !== undefined && sessionId === request.interactiveSessionId) {
      throw new HeartbeatError(
        'background task sub-session must be isolated from the interactive chat session',
        'HEARTBEAT_INVALID_SPEC',
      )
    }
    const now = this.clock.now().getTime()
    const checkpoint: TaskCheckpoint = {
      revision: 1,
      createdAt: now,
      summary: request.initialCheckpoint?.summary ?? `Started: ${title}`,
      ...(request.initialCheckpoint?.cursor === undefined ? {} : { cursor: request.initialCheckpoint.cursor }),
      data: { ...(request.initialCheckpoint?.data ?? {}) },
    }
    const record: AsyncTaskRecord = {
      id,
      title,
      ...(request.residentId === undefined ? {} : { residentId: request.residentId }),
      sessionId,
      ...(request.interactiveSessionId === undefined ? {} : { interactiveSessionId: request.interactiveSessionId }),
      state: 'running',
      revision: 1,
      priority: request.priority ?? 'normal',
      ...(request.scopeKey === undefined ? {} : { scopeKey: request.scopeKey }),
      createdAt: now,
      updatedAt: now,
      checkpoints: [checkpoint],
      latestCheckpoint: checkpoint,
      artifacts: [...(request.artifacts ?? [])],
      autoResumeOnIdle: request.autoResumeOnIdle ?? true,
    }
    this.tasks.set(id, {
      record,
      controller: new AbortController(),
      ...(request.onPause === undefined ? {} : { onPause: request.onPause }),
      ...(request.onResume === undefined ? {} : { onResume: request.onResume }),
      ...(request.onSteer === undefined ? {} : { onSteer: request.onSteer }),
      ...(request.onCancel === undefined ? {} : { onCancel: request.onCancel }),
    })
    this.onChange?.()
    return record
  }

  /**
   * Read the live abort signal associated with a running task's current execution slice.
   * @param taskId - background task id.
   * @returns abort signal, or `undefined` when the task does not exist.
   */
  taskSignal(taskId: AsyncTaskId): AbortSignal | undefined {
    return this.tasks.get(taskId)?.controller.signal
  }

  /**
   * Read one task record by id.
   * @param taskId - background task id.
   * @returns snapshot, or `undefined` when unknown.
   */
  getAsyncTask(taskId: AsyncTaskId): AsyncTaskRecord | undefined {
    return this.tasks.get(taskId)?.record
  }

  /**
   * Append a revision-guarded checkpoint snapshot for a running or paused task.
   * @param taskId - background task id.
   * @param input - checkpoint data and optional `expectedRevision` optimistic guard.
   * @returns the saved checkpoint.
   * @throws HeartbeatError `HEARTBEAT_TASK_NOT_FOUND`, `HEARTBEAT_TASK_INVALID_STATE`, or `HEARTBEAT_REVISION_CONFLICT`.
   */
  checkpointTask(taskId: AsyncTaskId, input: CheckpointTaskInput): TaskCheckpoint {
    const entry = this.requireTask(taskId)
    if (entry.record.state !== 'running' && entry.record.state !== 'paused') {
      throw new HeartbeatError(
        `cannot checkpoint task '${taskId}' in terminal state '${entry.record.state}'`,
        'HEARTBEAT_TASK_INVALID_STATE',
      )
    }
    if (input.expectedRevision !== undefined && entry.record.revision !== input.expectedRevision) {
      throw new HeartbeatError(
        `checkpoint revision conflict on task '${taskId}': expected ${input.expectedRevision}, found ${entry.record.revision}`,
        'HEARTBEAT_REVISION_CONFLICT',
      )
    }
    const now = this.clock.now().getTime()
    const nextRevision = entry.record.revision + 1
    const checkpoint: TaskCheckpoint = {
      revision: nextRevision,
      createdAt: now,
      summary: input.summary,
      ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
      data: { ...(input.data ?? {}) },
    }
    const mergedArtifacts = input.artifacts === undefined
      ? entry.record.artifacts
      : [...entry.record.artifacts, ...input.artifacts]
    entry.record = {
      ...entry.record,
      revision: nextRevision,
      updatedAt: now,
      checkpoints: [...entry.record.checkpoints, checkpoint],
      latestCheckpoint: checkpoint,
      artifacts: mergedArtifacts,
    }
    this.onChange?.()
    return checkpoint
  }

  /**
   * Pause a running background task cleanly while preserving its latest valid checkpoint.
   * @param taskId - background task id.
   * @param reason - optional pause cause (for example `'user-activity'` or `'manual'`).
   * @returns updated paused task snapshot.
   */
  pauseTask(taskId: AsyncTaskId, reason: string = 'manual'): AsyncTaskRecord {
    const entry = this.requireTask(taskId)
    if (entry.record.state === 'paused') return entry.record
    if (entry.record.state !== 'running') {
      throw new HeartbeatError(`cannot pause task '${taskId}' in state '${entry.record.state}'`, 'HEARTBEAT_TASK_INVALID_STATE')
    }
    const now = this.clock.now().getTime()
    entry.controller.abort(reason)
    entry.record = {
      ...entry.record,
      state: 'paused',
      revision: entry.record.revision + 1,
      updatedAt: now,
      pausedReason: reason,
    }
    entry.onPause?.(entry.record)
    this.onChange?.()
    return entry.record
  }

  /**
   * Resume a paused background task from its latest valid checkpoint with a fresh abort controller.
   * @param taskId - background task id.
   * @returns updated running task snapshot carrying `latestCheckpoint`.
   */
  resumeTask(taskId: AsyncTaskId): AsyncTaskRecord {
    const entry = this.requireTask(taskId)
    if (entry.record.state === 'running') return entry.record
    if (entry.record.state !== 'paused') {
      throw new HeartbeatError(`cannot resume task '${taskId}' in state '${entry.record.state}'`, 'HEARTBEAT_TASK_INVALID_STATE')
    }
    const now = this.clock.now().getTime()
    entry.controller = new AbortController()
    const { pausedReason: _cleared, ...rest } = entry.record
    entry.record = {
      ...rest,
      state: 'running',
      revision: entry.record.revision + 1,
      updatedAt: now,
    }
    entry.onResume?.(entry.record)
    this.onChange?.()
    return entry.record
  }

  /**
   * Attach non-destructive steering guidance to an active or paused background task.
   * @param taskId - background task id.
   * @param instruction - steering note from interactive user activity or coordinator.
   * @returns updated task snapshot with incremented revision.
   */
  steerTask(taskId: AsyncTaskId, instruction: string): AsyncTaskRecord {
    const entry = this.requireTask(taskId)
    if (entry.record.state !== 'running' && entry.record.state !== 'paused') {
      throw new HeartbeatError(`cannot steer task '${taskId}' in state '${entry.record.state}'`, 'HEARTBEAT_TASK_INVALID_STATE')
    }
    const trimmed = instruction.trim()
    if (trimmed === '') throw new HeartbeatError('steering instruction must be non-empty', 'HEARTBEAT_INVALID_SPEC')
    const now = this.clock.now().getTime()
    entry.record = {
      ...entry.record,
      revision: entry.record.revision + 1,
      updatedAt: now,
      steeringNote: trimmed,
    }
    entry.onSteer?.(entry.record, trimmed)
    this.onChange?.()
    return entry.record
  }

  /**
   * Cancel a running or paused background task and abort its execution controller.
   * @param taskId - background task id.
   * @param reason - optional cancellation note.
   * @returns terminal cancelled task snapshot.
   */
  cancelTask(taskId: AsyncTaskId, reason: string = 'cancelled'): AsyncTaskRecord {
    const entry = this.requireTask(taskId)
    if (entry.record.state === 'cancelled') return entry.record
    if (entry.record.state === 'completed' || entry.record.state === 'failed') {
      throw new HeartbeatError(`cannot cancel task '${taskId}' in state '${entry.record.state}'`, 'HEARTBEAT_TASK_INVALID_STATE')
    }
    const now = this.clock.now().getTime()
    entry.controller.abort(reason)
    entry.record = {
      ...entry.record,
      state: 'cancelled',
      revision: entry.record.revision + 1,
      updatedAt: now,
      pausedReason: reason,
    }
    entry.onCancel?.(entry.record)
    this.onChange?.()
    return entry.record
  }

  /**
   * Mark a running or paused task as completed, optionally appending a final checkpoint and artifacts.
   * @param taskId - background task id.
   * @param summary - optional final summary.
   * @param artifacts - optional final artifacts.
   * @returns completed task snapshot.
   */
  completeTask(taskId: AsyncTaskId, summary?: string, artifacts?: readonly AsyncTaskArtifact[]): AsyncTaskRecord {
    const entry = this.requireTask(taskId)
    if (entry.record.state === 'completed') return entry.record
    if (entry.record.state !== 'running' && entry.record.state !== 'paused') {
      throw new HeartbeatError(`cannot complete task '${taskId}' in state '${entry.record.state}'`, 'HEARTBEAT_TASK_INVALID_STATE')
    }
    if (summary !== undefined || artifacts !== undefined) {
      this.checkpointTask(taskId, {
        expectedRevision: entry.record.revision,
        summary: summary ?? 'Completed',
        ...(artifacts === undefined ? {} : { artifacts }),
      })
    }
    const now = this.clock.now().getTime()
    entry.record = {
      ...entry.record,
      state: 'completed',
      revision: entry.record.revision + 1,
      updatedAt: now,
    }
    this.onChange?.()
    return entry.record
  }

  /**
   * List background tasks ordered newest-updated first, optionally filtered by state or resident.
   * @param filter - optional state and resident filters.
   * @returns matching task snapshots.
   */
  listAsyncTasks(filter: AsyncTaskFilter = {}): readonly AsyncTaskRecord[] {
    return [...this.tasks.values()]
      .map(entry => entry.record)
      .filter(task => (filter.state === undefined || task.state === filter.state)
        && (filter.residentId === undefined || task.residentId === filter.residentId))
      .sort((left, right) => right.updatedAt - left.updatedAt || right.revision - left.revision)
  }

  /**
   * Respond to high-priority interactive user activity by cleanly pausing or steering conflicting running background tasks
   * without corrupting checkpoints or leaking cross-talk into the interactive thread.
   * @param activity - interactive session, scope, resident, and interrupt mode.
   * @returns tasks that were paused or steered.
   */
  interruptForUserActivity(activity: UserActivityInterrupt): readonly AsyncTaskRecord[] {
    const mode = activity.mode ?? 'pause'
    const affected: AsyncTaskRecord[] = []
    for (const entry of this.tasks.values()) {
      const task = entry.record
      if (task.state !== 'running') continue
      const conflicts = activity.global === true
        || (activity.sessionId !== undefined && task.interactiveSessionId === activity.sessionId)
        || (activity.scopeKey !== undefined && task.scopeKey === activity.scopeKey)
        || (activity.residentId !== undefined && task.residentId === activity.residentId)
        || (activity.sessionId === undefined && activity.scopeKey === undefined && activity.residentId === undefined)
      if (!conflicts) continue
      if (mode === 'steer' && activity.note !== undefined && activity.note.trim() !== '') {
        affected.push(this.steerTask(task.id, activity.note))
      } else {
        affected.push(this.pauseTask(task.id, activity.note ?? 'user-activity'))
      }
    }
    return affected
  }

  /**
   * Resume background tasks that were automatically paused for interactive user activity once the user returns to idle.
   * @returns tasks resumed from their latest valid checkpoints.
   */
  resumeIdleTasks(): readonly AsyncTaskRecord[] {
    const resumed: AsyncTaskRecord[] = []
    for (const entry of this.tasks.values()) {
      const task = entry.record
      if (task.state === 'paused' && task.autoResumeOnIdle && task.pausedReason === 'user-activity') {
        resumed.push(this.resumeTask(task.id))
      }
    }
    return resumed
  }

  private requireTask(taskId: AsyncTaskId): InternalTask {
    const entry = this.tasks.get(taskId)
    if (entry === undefined) throw new HeartbeatError(`async background task '${taskId}' not found`, 'HEARTBEAT_TASK_NOT_FOUND')
    return entry
  }
}
