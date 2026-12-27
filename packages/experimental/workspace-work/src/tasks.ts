/**
 * The `task` kind and its actions: create, update, move, delete, restore, cancel, archive, merge, and purge.
 * @module @moonweaveai/orsus-experimental-workspace-work/tasks
 */

import {
  EntityId, WorkspaceActionInvalid,
  type EntitySummary, type KindDescriptor, type SemanticField, type WorkspaceActor, type WorkspaceDomainService,
  type WorkspaceEntity,
} from '@moonweaveai/orsus-experimental-workspace-domain'
import { scopedKey, scopedTable } from '@moonweaveai/orsus-storage-domain'
import { freshId, slug } from './ids.ts'
import { liveBlocks, PROJECT_KIND } from './projects.ts'
import { ACCESS, Changes, adapterOf, applyPatch, isActiveWorkTask, ownRow, resolveKindRef, spaceRows, undoPatch, type WorkDomain, type WorkTaskActivityFields, rewriteBySpace } from './kernel.ts'
import { cleanHumanTitle } from './runs.ts'
import { TASK_STATUS, type ProjectRecord, type TaskRecord } from './schema.ts'

export { isActiveWorkTask, type WorkTaskActivityFields }

/** Kind name of a task. */
export const TASK_KIND = 'task'

/** Caller session and Comms origin metadata automatically attached when creating or running a task. */
export interface CallerOriginInfo {
  /** Active caller Work or Resident Session id, when available. */
  readonly sessionId?: string | undefined
  /** Active caller turn sequence within {@link sessionId}, when available. */
  readonly sessionTurnSeq?: number | undefined
  /** Originating Comms channel id when invoked from a Space chat thread. */
  readonly originChannelId?: string | undefined
  /** Originating Comms message id when invoked from a Space chat thread. */
  readonly originMessageId?: string | undefined
}

/** Optional host port resolving caller session/comms metadata for an acting principal or resident. */
export type ResolveCallerOriginPort = (actor: WorkspaceActor) => CallerOriginInfo | undefined

/** Optional host port normalizing a person/resident display name, handle, or id into its canonical `person.id`. */
export type ResolvePersonIdPort = (spaceId: string, candidate: string) => string | undefined

/** Optional host ports injected into {@link registerTasks}. */
export interface RegisterTasksOptions {
  /** Resolve the caller's active session or Comms channel/message origin when not passed explicitly. */
  readonly resolveCallerOrigin?: ResolveCallerOriginPort | undefined
  /** Resolve a display name or handle in `assignee`/`by` fields to canonical `person.id`. */
  readonly resolvePersonId?: ResolvePersonIdPort | undefined
}

function isTerminalTaskStatus(status: TaskRecord['status']): boolean {
  return status === 'done' || status === 'canceled'
}

/**
 * Keep the completion instant in step with the status: set when a task becomes done, removed when it is open again or canceled.
 * @param before - the stored task.
 * @param after - the same task with its new status.
 * @param now - present instant in epoch milliseconds.
 * @returns the task to store.
 */
function withCompletion(before: TaskRecord, after: TaskRecord, now: number): TaskRecord {
  const { completedAt: _completedAt, ...rest } = after
  if (after.status !== 'done') return rest
  if (before.status !== 'done') return { ...rest, completedAt: now }
  return before.completedAt === undefined ? rest : { ...rest, completedAt: before.completedAt }
}

/**
 * Compute whether a task has a dependency that holds it: true only when the task itself is neither `done` nor `canceled`
 * AND at least one task listed in `blockedBy` exists, is not trashed, and is neither `done` nor `canceled`.
 * A task counts as blocked by its stored `blocked` mark; this function decides when a change writes that mark.
 * @param task - task status and `blockedBy` dependency list.
 * @param lookupTask - resolver returning a task record by id in the same Space.
 * @returns true when at least one active unfinished blocker remains.
 */
export function computeTaskBlocked(
  task: Pick<TaskRecord, 'status' | 'blockedBy'>,
  lookupTask: (id: string) => TaskRecord | undefined,
): boolean {
  if (isTerminalTaskStatus(task.status)) return false
  const blockers = task.blockedBy
  if (blockers === undefined || blockers.length === 0) return false
  for (const blockerId of blockers) {
    const blocker = lookupTask(blockerId)
    if (blocker !== undefined && blocker.trashed !== true && !isTerminalTaskStatus(blocker.status)) {
      return true
    }
  }
  return false
}

/**
 * The `blocked` mark of a task after one of its blockers changed. A blocker that closes clears the mark once no open
 * blocker remains, a blocker that reopens sets it, and any other change keeps it, so a dependency that was recorded
 * without the mark does not start to count.
 * @param dependent - task that lists the changed blocker.
 * @param wasOpen - whether the blocker was open before the change.
 * @param isOpen - whether the blocker is open after the change.
 * @param lookupTask - resolver returning the task records as they are after the change.
 * @returns the mark to store.
 */
export function blockedAfterBlockerChange(
  dependent: Pick<TaskRecord, 'status' | 'blocked' | 'blockedBy'>,
  wasOpen: boolean,
  isOpen: boolean,
  lookupTask: (id: string) => TaskRecord | undefined,
): boolean {
  const marked = dependent.blocked === true
  if (wasOpen === isOpen) return marked
  return isOpen ? computeTaskBlocked(dependent, lookupTask) : marked && computeTaskBlocked(dependent, lookupTask)
}

/**
 * Reject self-dependencies and transitive `blockedBy` cycles within one Space.
 * @param taskId - task being created or updated.
 * @param blockedBy - proposed blocker task ids for `taskId`.
 * @param lookupTask - resolver returning a task record by id in the same Space.
 * @throws WorkspaceActionInvalid `task.dependency-cycle` when `blockedBy` introduces a cycle.
 */
export function assertNoTaskDependencyCycle(
  taskId: string,
  blockedBy: readonly string[] | undefined,
  lookupTask: (id: string) => TaskRecord | undefined,
): void {
  if (blockedBy === undefined || blockedBy.length === 0) return
  const visited = new Set<string>()
  const queue: string[] = [...blockedBy]
  while (queue.length > 0) {
    const current = queue.shift()
    if (current === undefined) continue
    if (current === taskId) {
      throw new WorkspaceActionInvalid({ key: 'task.dependency-cycle', params: { id: taskId } })
    }
    if (visited.has(current)) continue
    visited.add(current)
    const upstream = lookupTask(current)
    if (upstream?.trashed === true || upstream?.blockedBy === undefined) continue
    for (const next of upstream.blockedBy) queue.push(next)
  }
}

function actorForMember(actor: WorkspaceActor): string | undefined {
  if (actor.kind === 'agent') return actor.forMember !== undefined && actor.forMember !== actor.id ? actor.forMember : undefined
  if (actor.agentAuthored === true) return actor.forMember
  return undefined
}

function lastActorStamp(
  actor: WorkspaceActor,
  resolvePersonId?: ResolvePersonIdPort,
): Pick<TaskRecord, 'lastBy' | 'lastByAgent' | 'lastForMember'> {
  const lastBy = normalizePersonRef(resolvePersonId, actor.spaceId, actor.id)
  const forMember = actorForMember(actor)
  return {
    lastBy,
    ...(actor.agentAuthored === true ? { lastByAgent: true } : {}),
    ...(forMember === undefined ? {} : { lastForMember: normalizePersonRef(resolvePersonId, actor.spaceId, forMember) }),
  }
}

/**
 * The row signed by this write. An earlier agent mark is dropped, so a person's own edit is never shown as an agent's.
 * @param row - task before the write.
 * @param actor - who writes it.
 * @returns the row with its last-editor fields replaced.
 */
export function signedTask<T extends TaskRecord>(row: T, actor: WorkspaceActor): T {
  const { lastByAgent: _agent, lastForMember: _for, ...rest } = row
  return { ...rest, ...lastActorStamp(actor) } as T
}

function normalizePersonRef(
  resolvePersonId: ResolvePersonIdPort | undefined,
  spaceId: string,
  candidate: string,
): string {
  const resolved = resolvePersonId?.(spaceId, candidate)
  return resolved !== undefined && resolved.trim() !== '' ? resolved.trim() : candidate
}

/**
 * Normalize legacy `assignee`, `by`, and `lastBy` display-name values on persisted tasks to canonical `person.id`
 * identifiers. Idempotent across restarts; skips rows whose actor references are already canonical.
 * @param workspace - workspace domain service announcing entity patches.
 * @param domain - open work storage domain.
 * @param resolvePersonId - person/resident id resolver.
 * @returns number of Task records normalized.
 */
export async function normalizeLegacyTaskActors(
  workspace: WorkspaceDomainService,
  domain: WorkDomain,
  resolvePersonId: ResolvePersonIdPort,
): Promise<number> {
  const bySpace = new Map<string, { readonly before: TaskRecord; readonly after: TaskRecord }[]>()
  for (const row of ACCESS.task.values(domain)) {
    const nextAssignee = typeof row.assignee === 'string'
      ? normalizePersonRef(resolvePersonId, row.spaceId, row.assignee)
      : row.assignee
    const nextBy = typeof row.by === 'string'
      ? normalizePersonRef(resolvePersonId, row.spaceId, row.by)
      : row.by
    const nextLastBy = typeof row.lastBy === 'string'
      ? normalizePersonRef(resolvePersonId, row.spaceId, row.lastBy)
      : row.lastBy
    if (nextAssignee === row.assignee && nextBy === row.by && nextLastBy === row.lastBy) continue
    const after: TaskRecord = {
      ...row,
      assignee: nextAssignee,
      ...(nextBy === undefined ? {} : { by: nextBy }),
      ...(nextLastBy === undefined ? {} : { lastBy: nextLastBy }),
      rev: row.rev + 1,
    }
    const list = bySpace.get(row.spaceId) ?? []
    list.push({ before: row, after })
    bySpace.set(row.spaceId, list)
  }
  return rewriteBySpace(workspace, domain, TASK_KIND, ACCESS.task, bySpace)
}

/** Shape of a task key. */
const TASK_KEY = /^CAN-(\d+)$/

function taskStatusTone(status: unknown, blocked: unknown): EntitySummary['statusTone'] {
  if (status === 'done') return 'success'
  if (status === 'canceled') return 'neutral'
  if (blocked === true) return 'warning'
  if (status === 'progress' || status === 'review') return 'info'
  return 'neutral'
}

function summarizeTask(entity: WorkspaceEntity): EntitySummary {
  const title = typeof entity['title'] === 'string' && entity['title'].trim() !== ''
    ? entity['title'].trim()
    : 'Untitled task'
  const status = typeof entity['status'] === 'string' ? entity['status'] : undefined
  const statusTone = taskStatusTone(status, entity['blocked'])
  return {
    title,
    badge: String(entity.id),
    ...(status === undefined ? {} : { subtitle: status }),
    icon: TASK_KIND,
    ...(statusTone === undefined ? {} : { statusTone }),
    href: `orsus://${TASK_KIND}/${String(entity.id)}`,
  }
}

/**
 * Register the `task` kind and its actions.
 * @param workspace - the domain to register with.
 * @param domain - the open work domain.
 * @param clock - reads the current time in epoch milliseconds.
 * @param options - optional host ports for caller origin capture and actor id normalization.
 * @returns one disposer that removes every registration.
 */
export function registerTasks(
  workspace: WorkspaceDomainService,
  domain: WorkDomain,
  clock: () => number,
  options?: RegisterTasksOptions,
): () => void {
  const resolveCallerOrigin = options?.resolveCallerOrigin
  const resolvePersonId = options?.resolvePersonId
  const sk = workspace.schemaKit
  const idStr = sk.string({ min: 1, max: 120 })
  const taskIdField = sk.entityRef(TASK_KIND, { aliases: ['taskId'] })
  const titleField = sk.string({ trim: true, min: 1, max: 200, aliases: ['name'] })
  const statusField = sk.enum(TASK_STATUS, {
    valueAliases: {
      in_progress: 'progress',
      'in-progress': 'progress',
      'in progress': 'progress',
      doing: 'progress',
      active: 'progress',
      working: 'progress',
      completed: 'done',
      complete: 'done',
      finished: 'done',
      closed: 'done',
      cancelled: 'canceled',
      open: 'todo',
      pending: 'todo',
      queued: 'todo',
    },
  })
  const prioField = sk.enum([0, 1, 2, 3, 4] as const, {
    aliases: ['priority'],
    valueAliases: {
      urgent: 4, p0: 4,
      high: 3, p1: 3,
      medium: 2, med: 2, p2: 2,
      low: 1, p3: 1,
      none: 0, p4: 0,
    },
  })
  const dueField = sk.utcDay({ aliases: ['dueDate'] })
  const startField = sk.utcDay({ aliases: ['startDate'] })
  const descField = sk.string({ max: 20_000, aliases: ['description', 'body'] })
  const assigneeField = sk.entityRef(undefined, { aliases: ['assigneeId'] })
  const milestoneField = sk.entityRef('milestone', { aliases: ['milestoneId'] })
  const subtaskField = sk.struct({
    title: sk.string({ trim: true, min: 1, max: 200, aliases: ['name'] }),
    done: sk.boolean(),
  })

  const baseProjectRef = sk.entityRef(PROJECT_KIND, { aliases: ['projectId'] })
  const optionalProjectField: SemanticField<string | undefined> = {
    meta: { ...baseProjectRef.meta, required: false },
    parse(raw, fieldName) {
      if (raw === undefined || raw === null) return { ok: true, value: undefined }
      if (typeof raw === 'string' && raw.trim() === '') return { ok: true, value: '' }
      return baseProjectRef.parse(raw, fieldName)
    },
  }

  const createInput = sk.object(
    {
      title: titleField,
      project: optionalProjectField,
      id: sk.optional(sk.string({ min: 1, max: 120 })),
      status: sk.optional(statusField),
      assignee: sk.optional(sk.nullable(assigneeField)),
      labels: sk.optional(sk.array(idStr)),
      prio: sk.optional(prioField),
      due: sk.optional(sk.nullable(dueField)),
      start: sk.optional(sk.nullable(startField)),
      est: sk.optional(sk.number({ min: 0 })),
      blocked: sk.optional(sk.boolean()),
      blockedBy: sk.optional(sk.array(sk.entityRef(TASK_KIND))),
      relates: sk.optional(sk.array(sk.entityRef(TASK_KIND))),
      recurring: sk.optional(sk.boolean()),
      subs: sk.optional(sk.array(subtaskField)),
      milestone: sk.optional(milestoneField),
      desc: sk.optional(descField),
      by: sk.optional(assigneeField),
      sessionId: sk.optional(idStr),
      sessionTurnSeq: sk.optional(sk.number({ int: true, min: 0 })),
      originChannelId: sk.optional(sk.string({ min: 1, max: 120, aliases: ['channelId'], description: 'Originating Comms channel id when converted from a message.' })),
      originMessageId: sk.optional(sk.string({ min: 1, max: 120, aliases: ['messageId'], description: 'Originating Comms message id when converted from a message.' })),
      rev: sk.optional(sk.number({ int: true, min: 1 })),
    },
    {
      description: 'Create a new task in a project (auto-provisions Inbox when project is omitted).',
      refine(data) {
        if (typeof data['id'] === 'string' && !TASK_KEY.test(data['id'])) {
          return "Field 'id' must match task key format 'CAN-<number>'."
        }
        return undefined
      },
    },
  )

  const updateInput = sk.patchEnvelope(
    { id: taskIdField },
    {
      title: sk.optional(titleField),
      status: sk.optional(statusField),
      prio: sk.optional(prioField),
      assignee: sk.optional(sk.nullable(assigneeField)),
      labels: sk.optional(sk.array(idStr)),
      start: sk.optional(sk.nullable(startField)),
      due: sk.optional(sk.nullable(dueField)),
      est: sk.optional(sk.nullable(sk.number({ min: 0 }))),
      blocked: sk.optional(sk.nullable(sk.boolean())),
      blockedBy: sk.optional(sk.nullable(sk.array(sk.entityRef(TASK_KIND)))),
      relates: sk.optional(sk.nullable(sk.array(sk.entityRef(TASK_KIND)))),
      desc: sk.optional(sk.nullable(descField)),
      subs: sk.optional(sk.nullable(sk.array(subtaskField))),
      recurring: sk.optional(sk.nullable(sk.boolean())),
      milestone: sk.optional(sk.nullable(milestoneField)),
      canceledReason: sk.optional(sk.nullable(sk.string({ max: 500 }))),
      sessionId: sk.optional(sk.nullable(idStr)),
      sessionTurnSeq: sk.optional(sk.nullable(sk.number({ int: true, min: 0 }))),
      originChannelId: sk.optional(sk.nullable(idStr)),
      originMessageId: sk.optional(sk.nullable(idStr)),
    },
    {
      description: 'Update fields on an existing task (accepts nested patch or flat fields).',
      redirects: [
        {
          fields: ['project', 'projectId'],
          targetAction: 'moveTask',
          reason: "Moving a task to another project belongs on 'moveTask'.",
        },
      ],
    },
  )

  const addSubtaskInput = sk.object({
    id: taskIdField,
    title: titleField,
    done: sk.optional(sk.boolean()),
  }, { description: 'Append a checklist subtask to a task.' })

  const toggleSubtaskInput = sk.object({
    id: taskIdField,
    index: sk.number({ int: true, min: 0 }),
    done: sk.optional(sk.boolean()),
  }, { description: 'Toggle or set completion state of one subtask by index.' })

  const moveInput = sk.object(
    {
      id: taskIdField,
      project: baseProjectRef,
      milestone: sk.optional(milestoneField),
    },
    {
      description: 'Move a task (and its calendar blocks) to another project and optional milestone.',
      redirects: [
        {
          fields: ['status', 'state'],
          targetAction: 'updateTask',
          reason: "Changing a task's status belongs on 'updateTask'; 'moveTask' moves a task between projects.",
        },
      ],
    },
  )

  const idInput = sk.object({ id: taskIdField })
  const cancelInput = sk.object({ id: taskIdField, reason: sk.optional(sk.string({ max: 500 })) })
  const orderInput = sk.object({
    ranks: sk.array(sk.struct({ id: taskIdField, rank: sk.nullable(sk.number()) })),
  }, { description: 'Queue rank of each named task; null removes a hand-made place.' })
  const archiveInput = sk.object({ id: taskIdField, archived: sk.optional(sk.boolean()) })
  const mergeInput = sk.object({ from: sk.entityRef(TASK_KIND), into: sk.entityRef(TASK_KIND) })
  const unmergeInput = sk.object({
    into: sk.struct({
      id: taskIdField,
      labels: sk.array(idStr),
      subs: sk.nullable(sk.array(subtaskField)),
      relates: sk.nullable(sk.array(idStr)),
    }),
    from: sk.struct({
      id: taskIdField,
      trashed: sk.nullable(sk.boolean()),
      trashedAt: sk.nullable(sk.number({ int: true })),
      trashedBy: sk.nullable(idStr),
    }),
    relinked: sk.array(sk.struct({
      id: taskIdField,
      blockedBy: sk.nullable(sk.array(idStr)),
      relates: sk.nullable(sk.array(idStr)),
    })),
    blocks: sk.array(idStr),
  })

  /** Stage the `blocked` marks of the tasks that list a blocker whose state this write changes. */
  const stageDependents = (changes: Changes, actor: WorkspaceActor, before: TaskRecord, after: TaskRecord): void => {
    const lookupWithAfter = (id: string): TaskRecord | undefined =>
      id === before.id ? after : ACCESS.task.get(domain, actor.spaceId, id)
    for (const dependent of spaceRows(domain, ACCESS.task, actor)) {
      if (dependent.id === before.id || dependent.trashed === true || dependent.blockedBy?.includes(before.id) !== true) continue
      const blocked = blockedAfterBlockerChange(
        dependent, !isTerminalTaskStatus(before.status), !isTerminalTaskStatus(after.status), lookupWithAfter,
      )
      if ((dependent.blocked === true) === blocked) continue
      const { lastByAgent: _agent, lastForMember: _for, ...clean } = dependent
      changes.put(TASK_KIND, ACCESS.task, dependent, {
        ...clean,
        blocked,
        ... (after.lastBy === undefined ? {} : { lastBy: after.lastBy }),
        ... (after.lastByAgent === true ? { lastByAgent: true } : {}),
        ... (after.lastForMember === undefined ? {} : { lastForMember: after.lastForMember }),
        rev: dependent.rev + 1,
      })
    }
  }

  const taskLock = (input: { readonly id: string }, actor: WorkspaceActor) => [`task:${actor.spaceId}:${input.id}`]

  const descriptor: KindDescriptor = {
    summary: 'Work item / task tracked across boards, lists, timelines, and calendars.',
    searchableFields: ['id', 'title', 'desc', 'status', 'project', 'assignee', 'labels'],
    summarize: summarizeTask,
    resolveRef: (query, actor) => resolveKindRef(
      spaceRows(domain, ACCESS.task, actor),
      TASK_KIND,
      query,
      row => row.title,
      summarizeTask,
    ),
  }

  const ownTask = (taskId: string, actor: WorkspaceActor): TaskRecord => ownRow(domain, ACCESS.task, taskId, actor, 'task.not-found')
  const target = (task: TaskRecord) => ({ kind: TASK_KIND, id: EntityId(task.id), label: `${task.id} ${task.title}` })
  const taskBindings = (task: TaskRecord, actor: WorkspaceActor) => liveBlocks(domain, actor, block => block.task === task.id)

  const disposers = [
    workspace.registerKind(TASK_KIND, adapterOf(domain, ACCESS.task, () => true, descriptor)),
    workspace.registerAction('createTask', {
      authority: 'routine',
      actionClass: 'task',
      kind: TASK_KIND,
      area: 'work',
      summary: 'Create a new task in a project (auto-provisions Inbox when project is omitted).',
      input: createInput,
      plan(input, actor) {
        const requestedProject = input.project?.trim() ?? ''
        let projectId: string
        let provisionedProject: { readonly before: ProjectRecord | undefined; readonly after: ProjectRecord } | undefined
        const projectTable = scopedTable(domain.table('project'), actor.spaceId)
        if (requestedProject !== '') {
          const project = projectTable.get(requestedProject)
          if (project === undefined || project.spaceId !== actor.spaceId) throw new WorkspaceActionInvalid({ key: 'project.not-found' })
          projectId = project.id
        } else {
          const projects = spaceRows(domain, ACCESS.project, actor)
          const active = projects.find(project => project.status === 'active')
          if (active !== undefined) {
            projectId = active.id
          } else {
            const archivedInbox = projects.find(project => project.status === 'archived' && project.name.toLowerCase() === 'inbox')
            if (archivedInbox !== undefined) {
              projectId = archivedInbox.id
              provisionedProject = {
                before: archivedInbox,
                after: { ...archivedInbox, status: 'active', rev: archivedInbox.rev + 1 },
              }
            } else {
              const newId = freshId(slug('Inbox'), taken => projectTable.get(taken) !== undefined)
              const activeOrArchivedNames = new Set(projects.filter(project => project.status !== 'trashed').map(project => project.name.toLowerCase()))
              const inboxName = activeOrArchivedNames.has('inbox') ? `Inbox (${newId})` : 'Inbox'
              projectId = newId
              provisionedProject = {
                before: undefined,
                after: {
                  id: newId,
                  spaceId: actor.spaceId,
                  name: inboxName,
                  lead: actor.id,
                  members: [actor.id],
                  health: 'on',
                  due: Math.floor(clock() / 86_400_000) + 30,
                  hue: 'var(--dsw-cat-violet)',
                  status: 'active',
                  by: actor.id,
                  rev: 1,
                },
              }
            }
          }
        }
        const counter = domain.table('counter').get(actor.spaceId)
        const named = input.id === undefined ? undefined : Number(input.id.slice('CAN-'.length))
        const next = named ?? (counter?.rev ?? 0) + 1
        const key = input.id ?? `CAN-${next}`
        if (scopedTable(domain.table('task'), actor.spaceId).get(key) !== undefined) throw new WorkspaceActionInvalid({ key: 'task.exists' })
        assertNoTaskDependencyCycle(key, input.blockedBy, id => ACCESS.task.get(domain, actor.spaceId, id))
        const normalizedAssignee = typeof input.assignee === 'string'
          ? normalizePersonRef(resolvePersonId, actor.spaceId, input.assignee)
          : (input.assignee ?? null)
        // An agent signs as itself; only a person's own write may name another creator.
        const namedBy = actor.kind === 'agent' || actor.agentAuthored === true ? undefined : input.by
        const normalizedBy = normalizePersonRef(resolvePersonId, actor.spaceId, namedBy ?? actor.id)
        const byAgent = namedBy === undefined && actor.agentAuthored === true ? true : undefined
        const rawForMember = namedBy === undefined ? actorForMember(actor) : undefined
        const normalizedForMember = rawForMember === undefined
          ? undefined
          : normalizePersonRef(resolvePersonId, actor.spaceId, rawForMember)
        const inferredOrigin = resolveCallerOrigin?.(actor)
        const effectiveSessionId = input.sessionId ?? inferredOrigin?.sessionId
        const effectiveSessionTurnSeq = input.sessionTurnSeq
          ?? (effectiveSessionId !== undefined && effectiveSessionId === inferredOrigin?.sessionId
            ? inferredOrigin.sessionTurnSeq
            : undefined)
        const effectiveOriginChannelId = input.originChannelId ?? inferredOrigin?.originChannelId
        const effectiveOriginMessageId = input.originMessageId
          ?? (effectiveOriginChannelId !== undefined && effectiveOriginChannelId === inferredOrigin?.originChannelId
            ? inferredOrigin.originMessageId
            : undefined)
        const taskStatus = input.status ?? 'todo'
        const latestCreatedAt = Math.max(0, ...spaceRows(domain, ACCESS.task, actor).map(row => row.createdAt ?? 0))
        const effectiveBlocked = isTerminalTaskStatus(taskStatus)
          ? (input.blocked !== undefined || (input.blockedBy?.length ?? 0) > 0 ? false : undefined)
          : input.blocked !== undefined
            ? input.blocked
            : (input.blockedBy !== undefined && input.blockedBy.length > 0
              ? computeTaskBlocked({ status: taskStatus, blockedBy: input.blockedBy }, id => ACCESS.task.get(domain, actor.spaceId, id))
              : undefined)
        const task: TaskRecord = {
          id: key, spaceId: actor.spaceId, title: input.title, status: taskStatus, prio: input.prio ?? 3,
          assignee: normalizedAssignee, project: projectId, labels: input.labels ?? [], start: input.start ?? null,
          due: input.due ?? null,
          created: Math.floor(clock() / 86_400_000), createdAt: Math.max(clock(), latestCreatedAt + 1),
          ...taskStatus === 'done' ? { completedAt: clock() } : {},
          by: normalizedBy, lastBy: normalizedBy, rev: input.rev ?? 1,
          ...(byAgent === true ? { byAgent: true, lastByAgent: true } : {}),
          ...(normalizedForMember === undefined ? {} : { forMember: normalizedForMember, lastForMember: normalizedForMember }),
          ...input.est === undefined ? {} : { est: input.est },
          ...effectiveBlocked === undefined ? {} : { blocked: effectiveBlocked },
          ...input.blockedBy === undefined ? {} : { blockedBy: input.blockedBy },
          ...input.relates === undefined ? {} : { relates: input.relates },
          ...input.recurring === undefined ? {} : { recurring: input.recurring },
          ...input.subs === undefined ? {} : { subs: input.subs },
          ...input.milestone === undefined ? {} : { milestone: input.milestone },
          ...input.desc === undefined ? {} : { desc: input.desc },
          ...effectiveSessionId === undefined ? {} : { sessionId: effectiveSessionId },
          ...effectiveSessionTurnSeq === undefined ? {} : { sessionTurnSeq: effectiveSessionTurnSeq },
          ...effectiveOriginChannelId === undefined ? {} : { originChannelId: effectiveOriginChannelId },
          ...effectiveOriginMessageId === undefined ? {} : { originMessageId: effectiveOriginMessageId },
        }
        const nextCounter = Math.max(counter?.rev ?? 0, next)
        return {
          target: target(task),
          text: { key: 'task.created', params: { id: key, title: input.title } },
          apply: async () => {
            const changes = new Changes(domain)
            if (provisionedProject !== undefined) {
              changes.put(PROJECT_KIND, ACCESS.project, provisionedProject.before, provisionedProject.after)
            }
            changes.put(TASK_KIND, ACCESS.task, undefined, task)
            if (nextCounter !== (counter?.rev ?? 0)) {
              changes.quiet(ACCESS.counter, counter, { id: actor.spaceId, spaceId: actor.spaceId, rev: nextCounter })
            }
            const outcome = await changes.apply(key)
            if (task.desc !== undefined) {
              await workspace.indexEntityRefs(actor.spaceId, { kind: TASK_KIND, id: key, title: task.title }, [task.desc])
            }
            return outcome
          },
          inverse: () => ({ action: 'purgeTask', input: { id: key } }),
        }
      },
    }),
    workspace.registerAction('updateTask', {
      authority: 'routine',
      actionClass: 'task',
      kind: TASK_KIND,
      area: 'work',
      aliases: ['editTask'],
      summary: 'Update fields on a task (supports nested patch or flat fields).',
      lockKeys: taskLock,
      input: updateInput,
      plan(input, actor) {
        const before = ownTask(input.id, actor)
        const normalizedPatch = typeof input.patch.assignee === 'string'
          ? { ...input.patch, assignee: normalizePersonRef(resolvePersonId, actor.spaceId, input.patch.assignee) }
          : input.patch
        const patched = applyPatch(before, normalizedPatch, ['assignee', 'start', 'due'])
        if (normalizedPatch.blockedBy !== undefined) {
          assertNoTaskDependencyCycle(before.id, patched.blockedBy, id => ACCESS.task.get(domain, actor.spaceId, id))
        }
        const lookupWithPatched = (id: string): TaskRecord | undefined =>
          id === before.id ? patched : ACCESS.task.get(domain, actor.spaceId, id)
        let recomputedBlocked = patched.blocked
        if (isTerminalTaskStatus(patched.status)) {
          if (patched.blocked !== undefined || (patched.blockedBy?.length ?? 0) > 0) {
            recomputedBlocked = false
          }
        } else if (normalizedPatch.blockedBy !== undefined) {
          recomputedBlocked = normalizedPatch.blocked !== false && computeTaskBlocked(patched, lookupWithPatched)
        } else if (normalizedPatch.blocked === undefined && isTerminalTaskStatus(before.status) && (patched.blockedBy?.length ?? 0) > 0) {
          recomputedBlocked = computeTaskBlocked(patched, lookupWithPatched)
        }
        const { lastByAgent: _prevAgent, lastForMember: _prevFor, ...patchedClean } = patched
        const after = withCompletion(before, {
          ...patchedClean,
          ...(recomputedBlocked === undefined ? {} : { blocked: recomputedBlocked }),
          ...lastActorStamp(actor, resolvePersonId),
          rev: before.rev + 1,
        }, clock())
        const fields = Object.keys(input.patch)
        return {
          target: target(before),
          text: { key: 'task.updated', params: { id: before.id, fields: fields.join(', ') } },
          apply: async () => {
            const changes = new Changes(domain).put(TASK_KIND, ACCESS.task, before, after)
            stageDependents(changes, actor, before, after)
            const outcome = await changes.apply(null)
            if (input.patch.desc !== undefined || (input.patch.title !== undefined && after.desc !== undefined)) {
              await workspace.indexEntityRefs(
                actor.spaceId,
                { kind: TASK_KIND, id: after.id, title: after.title },
                after.desc === undefined ? [] : [after.desc],
              )
            }
            return outcome
          },
          inverse: () => ({ action: 'updateTask', input: { id: before.id, patch: undoPatch(before, input.patch) } }),
        }
      },
    }),
    workspace.registerAction('addSubtask', {
      authority: 'routine',
      actionClass: 'task',
      kind: TASK_KIND,
      area: 'work',
      summary: 'Append a checklist subtask to a task.',
      lockKeys: taskLock,
      input: addSubtaskInput,
      plan(input, actor) {
        const before = ownTask(input.id, actor)
        const prevSubs = before.subs ?? []
        const nextSubs = [...prevSubs, { title: input.title, done: input.done === true }]
        const { lastByAgent: _prevA, lastForMember: _prevF, ...cleanBefore } = before
        const after: TaskRecord = { ...cleanBefore, subs: nextSubs, ...lastActorStamp(actor, resolvePersonId), rev: before.rev + 1 }
        return {
          target: target(before),
          text: { key: 'task.updated', params: { id: before.id, fields: 'subs' } },
          apply: () => new Changes(domain).put(TASK_KIND, ACCESS.task, before, after).apply(nextSubs.length - 1),
          inverse: () => ({ action: 'updateTask', input: { id: before.id, patch: { subs: before.subs ?? null } } }),
        }
      },
    }),
    workspace.registerAction('toggleSubtask', {
      authority: 'routine',
      actionClass: 'task',
      kind: TASK_KIND,
      area: 'work',
      summary: 'Toggle or set completion state of one task subtask by index.',
      lockKeys: taskLock,
      input: toggleSubtaskInput,
      plan(input, actor) {
        const before = ownTask(input.id, actor)
        const prevSubs = before.subs ?? []
        const current = prevSubs[input.index]
        if (current === undefined) throw new WorkspaceActionInvalid({ key: 'task.subtask-not-found' })
        const nextDone = input.done ?? !current.done
        const nextSubs = prevSubs.map((sub, idx) => (idx === input.index ? { ...sub, done: nextDone } : sub))
        const { lastByAgent: _prevA, lastForMember: _prevF, ...cleanBefore } = before
        const after: TaskRecord = { ...cleanBefore, subs: nextSubs, ...lastActorStamp(actor, resolvePersonId), rev: before.rev + 1 }
        return {
          target: target(before),
          text: { key: 'task.updated', params: { id: before.id, fields: 'subs' } },
          apply: () => new Changes(domain).put(TASK_KIND, ACCESS.task, before, after).apply(nextDone),
          inverse: () => ({ action: 'updateTask', input: { id: before.id, patch: { subs: prevSubs } } }),
        }
      },
    }),
    workspace.registerAction('moveTask', {
      authority: 'routine',
      actionClass: 'task',
      kind: TASK_KIND,
      area: 'work',
      summary: 'Move a task (and its calendar blocks) to another project and optional milestone.',
      lockKeys: taskLock,
      input: moveInput,
      plan(input, actor) {
        const before = ownTask(input.id, actor)
        const project = ownRow(domain, ACCESS.project, input.project, actor, 'project.not-found')
        return {
          target: target(before),
          text: { key: 'task.moved', params: { id: before.id, project: project.name } },
          apply: () => {
            const { milestone: _milestone, lastByAgent: _prevA, lastForMember: _prevF, ...rest } = before
            const after: TaskRecord = {
              ...rest,
              project: input.project,
              ...lastActorStamp(actor, resolvePersonId),
              rev: before.rev + 1,
              ...input.milestone === undefined ? {} : { milestone: input.milestone },
            }
            const changes = new Changes(domain).put(TASK_KIND, ACCESS.task, before, after)
            for (const block of spaceRows(domain, ACCESS.block, actor)) {
              if (block.task === before.id) changes.put('block', ACCESS.block, block, { ...block, project: input.project, rev: block.rev + 1 })
            }
            return changes.apply(null)
          },
          inverse: () => ({ action: 'moveTask', input: { id: before.id, project: before.project, ...before.milestone === undefined ? {} : { milestone: before.milestone } } }),
        }
      },
    }),
    workspace.registerAction('deleteTask', {
      authority: 'routine',
      actionClass: 'task',
      kind: TASK_KIND,
      area: 'work',
      summary: 'Move a task to trash, detaching non-run blocks and dependencies.',
      lockKeys: taskLock,
      input: idInput,
      plan(input, actor) {
        const before = ownTask(input.id, actor)
        if (before.trashed === true) throw new WorkspaceActionInvalid({ key: 'task.trashed' })
        return {
          target: target(before),
          text: { key: 'task.deleted', params: { id: before.id } },
          ask: { key: 'task.delete-ask', params: { id: before.id } },
          bindings: taskBindings(before, actor),
          apply: () => {
            const trashed = signedTask({ ...before, trashed: true, trashedAt: clock(), trashedBy: actor.id, rev: before.rev + 1 }, actor)
            const changes = new Changes(domain).put(TASK_KIND, ACCESS.task, before, trashed)
            for (const block of spaceRows(domain, ACCESS.block, actor)) {
              if (block.task !== before.id || block.kind === 'run') continue
              const { task: _task, ...rest } = block
              changes.put('block', ACCESS.block, block, { ...rest, rev: block.rev + 1 })
            }
            const lookupWithoutBefore = (id: string): TaskRecord | undefined =>
              id === before.id ? undefined : ACCESS.task.get(domain, actor.spaceId, id)
            for (const task of spaceRows(domain, ACCESS.task, actor)) {
              if (task.blockedBy?.includes(before.id) !== true) continue
              const blockedBy = task.blockedBy.filter(other => other !== before.id)
              const nextBlocked = blockedAfterBlockerChange(
                { ...task, blockedBy }, !isTerminalTaskStatus(before.status), false, lookupWithoutBefore,
              )
              changes.put(TASK_KIND, ACCESS.task, task, signedTask({
                ...task,
                blockedBy,
                blocked: nextBlocked,
                rev: task.rev + 1,
              }, actor))
            }
            return changes.apply(null)
          },
          inverse: () => ({ action: 'restoreTask', input: { id: before.id } }),
        }
      },
    }),
    workspace.registerAction('restoreTask', {
      authority: 'routine',
      actionClass: 'task',
      kind: TASK_KIND,
      area: 'work',
      summary: 'Restore a trashed task.',
      lockKeys: taskLock,
      input: idInput,
      plan(input, actor) {
        const before = ownTask(input.id, actor)
        if (before.trashed !== true) throw new WorkspaceActionInvalid({ key: 'task.not-trashed' })
        return {
          target: target(before),
          text: { key: 'task.restored', params: { id: before.id } },
          apply: () => {
            const { trashedWith: _with, trashedAt: _at, trashedBy: _by, ...rest } = before
            return new Changes(domain)
              .put(TASK_KIND, ACCESS.task, before, signedTask({ ...rest, trashed: false, rev: before.rev + 1 }, actor))
              .apply(null)
          },
          inverse: () => ({ action: 'deleteTask', input: { id: before.id } }),
        }
      },
    }),
    workspace.registerAction('cancelTask', {
      authority: 'routine',
      actionClass: 'task',
      kind: TASK_KIND,
      area: 'work',
      summary: 'Cancel a task with an optional reason.',
      lockKeys: taskLock,
      input: cancelInput,
      plan(input, actor) {
        const before = ownTask(input.id, actor)
        const after = withCompletion(before, signedTask({
          ...before,
          status: 'canceled',
          ...(before.blocked !== undefined || (before.blockedBy?.length ?? 0) > 0 ? { blocked: false } : {}),
          rev: before.rev + 1,
          ...input.reason === undefined ? {} : { canceledReason: input.reason },
        }, actor), clock())
        return {
          target: target(before),
          text: { key: 'task.canceled', params: { id: before.id } },
          ask: { key: 'task.cancel-ask', params: { id: before.id } },
          bindings: taskBindings(before, actor),
          apply: () => {
            const changes = new Changes(domain).put(TASK_KIND, ACCESS.task, before, after)
            stageDependents(changes, actor, before, after)
            return changes.apply(null)
          },
          inverse: () => ({ action: 'updateTask', input: { id: before.id, patch: { status: before.status, canceledReason: before.canceledReason ?? null } } }),
        }
      },
    }),
    workspace.registerAction('orderTasks', {
      authority: 'routine',
      actionClass: 'task',
      kind: TASK_KIND,
      area: 'work',
      summary: 'Place waiting tasks in the agents\' queue, lowest rank first.',
      lockKeys: (input, actor) => input.ranks.map(entry => `task:${actor.spaceId}:${entry.id}`),
      input: orderInput,
      plan(input, actor) {
        const rows = input.ranks.map(entry => ({ before: ownTask(entry.id, actor), rank: entry.rank }))
        const first = rows[0]
        if (first === undefined) throw new WorkspaceActionInvalid({ key: 'task.not-found' })
        const moved = rows.filter(({ before, rank }) => before.queueRank !== (rank ?? undefined))
        return {
          target: target(first.before),
          text: { key: 'task.queue-ordered', params: { count: String(rows.length) } },
          apply: () => {
            const changes = new Changes(domain)
            for (const { before, rank } of moved) {
              const { queueRank: _placed, ...rest } = before
              changes.put(TASK_KIND, ACCESS.task, before, signedTask({
                ...rest, ...(rank === null ? {} : { queueRank: rank }), rev: before.rev + 1,
              }, actor))
            }
            return changes.apply(null)
          },
          inverse: () => ({ action: 'orderTasks', input: { ranks: rows.map(({ before }) => ({ id: before.id, rank: before.queueRank ?? null })) } }),
        }
      },
    }),
    workspace.registerAction('archiveTask', {
      authority: 'routine',
      actionClass: 'task',
      kind: TASK_KIND,
      area: 'work',
      summary: 'Archive or unarchive a task.',
      lockKeys: taskLock,
      input: archiveInput,
      plan(input, actor) {
        const before = ownTask(input.id, actor)
        const archived = input.archived !== false
        return {
          target: target(before),
          text: { key: archived ? 'task.archived' : 'task.unarchived', params: { id: before.id } },
          apply: () => new Changes(domain)
            .put(TASK_KIND, ACCESS.task, before, signedTask({ ...before, archived, rev: before.rev + 1 }, actor))
            .apply(null),
          inverse: () => ({ action: 'archiveTask', input: { id: before.id, archived: before.archived === true } }),
        }
      },
    }),
    workspace.registerAction('mergeTasks', {
      authority: 'routine',
      actionClass: 'task',
      kind: TASK_KIND,
      area: 'work',
      summary: 'Merge one task into another, transferring labels, subtasks, links, and blocks.',
      lockKeys: (input, actor) => [`task:${actor.spaceId}:${input.from}`, `task:${actor.spaceId}:${input.into}`],
      input: mergeInput,
      plan(input, actor) {
        if (input.from === input.into) throw new WorkspaceActionInvalid({ key: 'task.merge-self' })
        const from = ownTask(input.from, actor)
        const into = ownTask(input.into, actor)
        const unique = (items: readonly string[]) => [...new Set(items)]
        const mentions = (items: readonly string[] | undefined) => items?.includes(from.id) === true
        const handled = new Set([from.id, into.id])
        const relinked = spaceRows(domain, ACCESS.task, actor)
          .filter(row => !handled.has(row.id) && (mentions(row.blockedBy) || mentions(row.relates)))
        const movedBlocks = spaceRows(domain, ACCESS.block, actor).filter(block => block.task === from.id)
        return {
          target: target(into),
          text: { key: 'task.merged', params: { from: from.id, into: into.id } },
          apply: () => {
            const merged: TaskRecord = signedTask({
              ...into, rev: into.rev + 1, labels: unique([...into.labels, ...from.labels]),
              subs: [...into.subs ?? [], ...from.subs ?? []],
              relates: unique([...into.relates ?? [], ...from.relates ?? []]).filter(other => other !== into.id && other !== from.id),
            }, actor)
            const changes = new Changes(domain)
              .put(TASK_KIND, ACCESS.task, into, merged)
              .put(TASK_KIND, ACCESS.task, from, signedTask({
                ...from, trashed: true, trashedAt: clock(), trashedBy: actor.id, rev: from.rev + 1,
              }, actor))
            const relink = (items: readonly string[] | undefined, self: string) =>
              unique((items ?? []).map(other => other === from.id ? into.id : other)).filter(other => other !== self)
            for (const task of relinked) {
              changes.put(TASK_KIND, ACCESS.task, task, signedTask({
                ...task,
                rev: task.rev + 1,
                blockedBy: relink(task.blockedBy, task.id),
                relates: relink(task.relates, task.id),
              }, actor))
            }
            for (const block of movedBlocks) {
              changes.put('block', ACCESS.block, block, { ...block, task: into.id, rev: block.rev + 1 })
            }
            return changes.apply(null)
          },
          inverse: () => ({
            action: 'unmergeTasks',
            input: {
              into: { id: into.id, labels: into.labels, subs: into.subs ?? null, relates: into.relates ?? null },
              from: { id: from.id, trashed: from.trashed ?? null, trashedAt: from.trashedAt ?? null, trashedBy: from.trashedBy ?? null },
              relinked: relinked.map(task => ({ id: task.id, blockedBy: task.blockedBy ?? null, relates: task.relates ?? null })),
              blocks: movedBlocks.map(block => block.id),
            },
          }),
        }
      },
    }),
    workspace.registerAction('unmergeTasks', {
      authority: 'routine',
      actionClass: 'task',
      kind: TASK_KIND,
      area: 'work',
      summary: 'Reverse a prior mergeTasks operation.',
      lockKeys: (input, actor) => [`task:${actor.spaceId}:${input.from.id}`, `task:${actor.spaceId}:${input.into.id}`],
      input: unmergeInput,
      plan(input, actor) {
        const into = ownTask(input.into.id, actor)
        const from = ownTask(input.from.id, actor)
        return {
          target: target(into),
          text: { key: 'task.unmerged', params: { from: from.id, into: into.id } },
          apply: () => {
            const restoredInto: TaskRecord = signedTask({
              ...applyPatch(into, { labels: input.into.labels, subs: input.into.subs, relates: input.into.relates }),
              rev: into.rev + 1,
            }, actor)
            const restoredFrom: TaskRecord = signedTask({
              ...applyPatch(from, { trashed: input.from.trashed, trashedAt: input.from.trashedAt, trashedBy: input.from.trashedBy }),
              rev: from.rev + 1,
            }, actor)
            const changes = new Changes(domain)
              .put(TASK_KIND, ACCESS.task, into, restoredInto)
              .put(TASK_KIND, ACCESS.task, from, restoredFrom)
            for (const entry of input.relinked) {
              const current = ownTask(entry.id, actor)
              const restored: TaskRecord = signedTask({
                ...applyPatch(current, { blockedBy: entry.blockedBy, relates: entry.relates }),
                rev: current.rev + 1,
              }, actor)
              changes.put(TASK_KIND, ACCESS.task, current, restored)
            }
            for (const blockId of input.blocks) {
              const block = ownRow(domain, ACCESS.block, blockId, actor, 'block.not-found')
              changes.put('block', ACCESS.block, block, { ...block, task: from.id, rev: block.rev + 1 })
            }
            return changes.apply(null)
          },
        }
      },
    }),
    workspace.registerAction('purgeTask', {
      authority: 'sensitive',
      actionClass: 'task',
      kind: TASK_KIND,
      area: 'work',
      summary: 'Permanently delete a task record.',
      lockKeys: taskLock,
      input: idInput,
      plan(input, actor) {
        const before = ownTask(input.id, actor)
        return {
          target: target(before),
          text: { key: 'task.purged', params: { id: before.id } },
          ask: { key: 'task.purge-ask', params: { id: before.id } },
          consequence: { key: 'task.purge-consequence' },
          apply: () => new Changes(domain).removing(TASK_KIND, ACCESS.task, before).apply(null),
        }
      },
    }),
  ]
  return () => { for (const dispose of disposers) dispose() }
}

/** One persisted task checklist item. */
export type TaskSubtask = NonNullable<TaskRecord['subs']>[number]

/**
 * Merge completed swarm wave steps into an existing `task.subs` list without clobbering user-authored subtasks.
 * Existing subtasks keep their order, text, and completed state; case-insensitively matched subtasks flip to
 * `done: true`, and unseen completed wave steps append as `{ title, done: true }`.
 * @param existing - current subtasks stored on the task, if any.
 * @param completedSteps - step titles reported completed by a linked swarm wave.
 * @returns updated subtask list and whether it differs from `existing`.
 */
export function mergeWaveCompletedSteps(
  existing: readonly TaskSubtask[] | undefined,
  completedSteps: readonly string[],
): { readonly subs: TaskSubtask[]; readonly changed: boolean } {
  const next: TaskSubtask[] = (existing ?? []).map(item => ({ title: item.title, done: item.done }))
  const indexByKey = new Map<string, number>()
  for (const [index, item] of next.entries()) {
    const key = item.title.trim().toLowerCase()
    if (!indexByKey.has(key)) indexByKey.set(key, index)
  }
  let changed = false
  for (const rawStep of completedSteps) {
    const clean = cleanHumanTitle(rawStep)
    if (clean === undefined) continue
    const trimmed = clean.slice(0, 200)
    const key = trimmed.toLowerCase()
    const matchIndex = indexByKey.get(key)
    if (matchIndex !== undefined) {
      const current = next[matchIndex]
      if (current !== undefined && !current.done) {
        next[matchIndex] = { ...current, done: true }
        changed = true
      }
    } else {
      indexByKey.set(key, next.length)
      next.push({ title: trimmed, done: true })
      changed = true
    }
  }
  return { subs: next, changed }
}

/**
 * Synchronize completed swarm wave step titles into every non-trashed Task linked to `sessionId` (either directly via
 * `task.sessionId` or through a `run` record) or explicitly named by `taskId`, preserving all user-authored subtasks
 * and announcing changed rows.
 * @param workspace - workspace domain service announcing entity patches to clients.
 * @param domain - open work storage domain.
 * @param sessionId - Lead Session id of the swarm wave.
 * @param completedSteps - completed step titles emitted by the wave.
 * @param taskId - optional explicit task id (e.g. `wave.sourceId` when `wave.sourceKind === 'task'`).
 * @param spaceId - optional Space id scoping direct `taskId` lookup and session scans.
 * @returns number of Task rows updated.
 */
export async function syncTaskSubtasksFromWave(
  workspace: WorkspaceDomainService,
  domain: WorkDomain,
  sessionId: string,
  completedSteps: readonly string[],
  taskId?: string,
  spaceId?: string,
): Promise<number> {
  const cleanSessionId = sessionId.trim()
  const cleanTaskId = taskId?.trim() ?? ''
  const cleanSpaceId = spaceId?.trim() || undefined
  if ((cleanSessionId === '' && cleanTaskId === '') || completedSteps.length === 0) return 0
  const targets = new Map<string, TaskRecord>()
  if (cleanTaskId !== '') {
    if (cleanSpaceId !== undefined) {
      const direct = ACCESS.task.get(domain, cleanSpaceId, cleanTaskId)
      if (direct !== undefined && direct.trashed !== true) targets.set(scopedKey(direct.spaceId, direct.id), direct)
    } else {
      const matches = ACCESS.task.values(domain).filter(task => task.id === cleanTaskId && task.trashed !== true)
      if (matches.length === 1 && matches[0] !== undefined) {
        targets.set(scopedKey(matches[0].spaceId, matches[0].id), matches[0])
      }
    }
  }
  if (cleanSessionId !== '') {
    for (const task of ACCESS.task.values(domain, cleanSpaceId)) {
      if (task.sessionId === cleanSessionId && task.trashed !== true) {
        targets.set(scopedKey(task.spaceId, task.id), task)
      }
    }
    for (const run of ACCESS.run.values(domain, cleanSpaceId)) {
      if (run.session === cleanSessionId && run.task !== undefined) {
        const task = ACCESS.task.get(domain, run.spaceId, run.task)
        if (task !== undefined && task.trashed !== true) {
          targets.set(scopedKey(task.spaceId, task.id), task)
        }
      }
    }
  }
  if (targets.size === 0) return 0

  const bySpace = new Map<string, { readonly before: TaskRecord; readonly after: TaskRecord }[]>()
  for (const before of targets.values()) {
    const merged = mergeWaveCompletedSteps(before.subs, completedSteps)
    if (!merged.changed) continue
    const after: TaskRecord = { ...before, subs: merged.subs, rev: before.rev + 1 }
    const bucket = bySpace.get(before.spaceId) ?? []
    bucket.push({ before, after })
    bySpace.set(before.spaceId, bucket)
  }

  let updated = 0
  for (const [targetSpaceId, entries] of bySpace) {
    const changes = new Changes(domain)
    for (const entry of entries) {
      changes.put(TASK_KIND, ACCESS.task, entry.before, entry.after)
    }
    try {
      const outcome = await changes.apply(null)
      workspace.announce(targetSpaceId, outcome.patches)
      updated += entries.length
    } catch (error: unknown) {
      // Concurrent task edit bumped rev; skip stale wave-subtask sync batch without throwing.
      if (!(error instanceof WorkspaceActionInvalid)) throw error
    }
  }
  return updated
}
