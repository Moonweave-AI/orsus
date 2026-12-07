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
import { ACCESS, Changes, adapterOf, applyPatch, isActiveWorkTask, ownRow, resolveKindRef, spaceRows, undoPatch, type WorkDomain, type WorkTaskActivityFields } from './kernel.ts'
import { cleanHumanTitle } from './runs.ts'
import { TASK_STATUS, type ProjectRecord, type TaskRecord } from './schema.ts'

export { isActiveWorkTask, type WorkTaskActivityFields }

/** Kind name of a task. */
export const TASK_KIND = 'task'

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
 * @returns one disposer that removes every registration.
 */
export function registerTasks(workspace: WorkspaceDomainService, domain: WorkDomain, clock: () => number): () => void {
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
                  hue: 'var(--dsx-cat-violet)',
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
        const task: TaskRecord = {
          id: key, spaceId: actor.spaceId, title: input.title, status: input.status ?? 'todo', prio: input.prio ?? 3,
          assignee: input.assignee ?? null, project: projectId, labels: input.labels ?? [], start: input.start ?? null,
          due: input.due ?? null,
          created: Math.floor(clock() / 86_400_000), by: actor.id, lastBy: actor.id, rev: input.rev ?? 1,
          ...input.est === undefined ? {} : { est: input.est },
          ...input.blocked === undefined ? {} : { blocked: input.blocked },
          ...input.blockedBy === undefined ? {} : { blockedBy: input.blockedBy },
          ...input.relates === undefined ? {} : { relates: input.relates },
          ...input.recurring === undefined ? {} : { recurring: input.recurring },
          ...input.subs === undefined ? {} : { subs: input.subs },
          ...input.milestone === undefined ? {} : { milestone: input.milestone },
          ...input.desc === undefined ? {} : { desc: input.desc },
          ...input.originChannelId === undefined ? {} : { originChannelId: input.originChannelId },
          ...input.originMessageId === undefined ? {} : { originMessageId: input.originMessageId },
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
        const after = { ...applyPatch(before, input.patch, ['assignee', 'start', 'due']), lastBy: actor.id, rev: before.rev + 1 }
        const fields = Object.keys(input.patch)
        return {
          target: target(before),
          text: { key: 'task.updated', params: { id: before.id, fields: fields.join(', ') } },
          apply: async () => {
            const outcome = await new Changes(domain).put(TASK_KIND, ACCESS.task, before, after).apply(null)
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
        const after: TaskRecord = { ...before, subs: nextSubs, lastBy: actor.id, rev: before.rev + 1 }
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
        const after: TaskRecord = { ...before, subs: nextSubs, lastBy: actor.id, rev: before.rev + 1 }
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
            const { milestone: _milestone, ...rest } = before
            const after: TaskRecord = {
              ...rest,
              project: input.project,
              lastBy: actor.id,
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
            const trashed = { ...before, trashed: true, trashedAt: clock(), trashedBy: actor.id, lastBy: actor.id, rev: before.rev + 1 }
            const changes = new Changes(domain).put(TASK_KIND, ACCESS.task, before, trashed)
            for (const block of spaceRows(domain, ACCESS.block, actor)) {
              if (block.task !== before.id || block.kind === 'run') continue
              const { task: _task, ...rest } = block
              changes.put('block', ACCESS.block, block, { ...rest, rev: block.rev + 1 })
            }
            for (const task of spaceRows(domain, ACCESS.task, actor)) {
              if (task.blockedBy?.includes(before.id) !== true) continue
              const blockedBy = task.blockedBy.filter(other => other !== before.id)
              changes.put(TASK_KIND, ACCESS.task, task, { ...task, blockedBy, lastBy: actor.id, rev: task.rev + 1 })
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
              .put(TASK_KIND, ACCESS.task, before, { ...rest, trashed: false, lastBy: actor.id, rev: before.rev + 1 })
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
        const after: TaskRecord = { ...before, status: 'canceled', lastBy: actor.id, rev: before.rev + 1, ...input.reason === undefined ? {} : { canceledReason: input.reason } }
        return {
          target: target(before),
          text: { key: 'task.canceled', params: { id: before.id } },
          ask: { key: 'task.cancel-ask', params: { id: before.id } },
          bindings: taskBindings(before, actor),
          apply: () => new Changes(domain).put(TASK_KIND, ACCESS.task, before, after).apply(null),
          inverse: () => ({ action: 'updateTask', input: { id: before.id, patch: { status: before.status, canceledReason: before.canceledReason ?? null } } }),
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
            .put(TASK_KIND, ACCESS.task, before, { ...before, archived, lastBy: actor.id, rev: before.rev + 1 })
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
            const merged: TaskRecord = {
              ...into, lastBy: actor.id, rev: into.rev + 1, labels: unique([...into.labels, ...from.labels]),
              subs: [...into.subs ?? [], ...from.subs ?? []],
              relates: unique([...into.relates ?? [], ...from.relates ?? []]).filter(other => other !== into.id && other !== from.id),
            }
            const changes = new Changes(domain)
              .put(TASK_KIND, ACCESS.task, into, merged)
              .put(TASK_KIND, ACCESS.task, from, {
                ...from, trashed: true, trashedAt: clock(), trashedBy: actor.id, lastBy: actor.id, rev: from.rev + 1,
              })
            const relink = (items: readonly string[] | undefined, self: string) =>
              unique((items ?? []).map(other => other === from.id ? into.id : other)).filter(other => other !== self)
            for (const task of relinked) {
              changes.put(TASK_KIND, ACCESS.task, task, {
                ...task,
                lastBy: actor.id,
                rev: task.rev + 1,
                blockedBy: relink(task.blockedBy, task.id),
                relates: relink(task.relates, task.id),
              })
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
            const restoredInto: TaskRecord = {
              ...applyPatch(into, { labels: input.into.labels, subs: input.into.subs, relates: input.into.relates }),
              lastBy: actor.id,
              rev: into.rev + 1,
            }
            const restoredFrom: TaskRecord = {
              ...applyPatch(from, { trashed: input.from.trashed, trashedAt: input.from.trashedAt, trashedBy: input.from.trashedBy }),
              lastBy: actor.id,
              rev: from.rev + 1,
            }
            const changes = new Changes(domain)
              .put(TASK_KIND, ACCESS.task, into, restoredInto)
              .put(TASK_KIND, ACCESS.task, from, restoredFrom)
            for (const entry of input.relinked) {
              const current = ownTask(entry.id, actor)
              const restored: TaskRecord = {
                ...applyPatch(current, { blockedBy: entry.blockedBy, relates: entry.relates }),
                lastBy: actor.id,
                rev: current.rev + 1,
              }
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
