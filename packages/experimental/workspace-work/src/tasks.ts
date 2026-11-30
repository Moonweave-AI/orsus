/**
 * The `task` kind and its actions: create, update, move, delete, restore, cancel, archive, merge, and purge.
 * @module @moonweaveai/dsh-experimental-workspace-work/tasks
 */

import { z } from 'zod'
import { EntityId, WorkspaceActionInvalid, type ActionDefinition, type WorkspaceActor, type WorkspaceDomainService } from '@moonweaveai/dsh-experimental-workspace-domain'
import { liveBlocks } from './projects.ts'
import { ACCESS, Changes, adapterOf, applyPatch, ownRow, spaceRows, undoPatch, type WorkDomain } from './kernel.ts'
import { TASK_STATUS, subtaskSchema, type TaskRecord } from './schema.ts'

/** Kind name of a task. */
export const TASK_KIND = 'task'

/** Shape of a task key. */
const TASK_KEY = /^CAN-(\d+)$/

const id = z.string().min(1).max(120)
const title = z.string().trim().min(1).max(200)
const day = z.number().int()

const createInput = z.object({
  title,
  project: id,
  id: z.string().regex(TASK_KEY).optional(),
  status: z.enum(TASK_STATUS).optional(),
  assignee: id.nullable().optional(),
  labels: z.array(id).optional(),
  prio: z.number().int().min(0).max(4).optional(),
  due: day.nullable().optional(),
  start: day.nullable().optional(),
  milestone: id.optional(),
  desc: z.string().max(20_000).optional(),
  /** Revision of a task an undo brings back. */
  rev: z.number().int().positive().optional(),
})

/** Fields `updateTask` may change. A `null` clears an optional field. */
const patchFields = z.object({
  title,
  status: z.enum(TASK_STATUS),
  prio: z.number().int().min(0).max(4),
  assignee: id.nullable(),
  labels: z.array(id),
  start: day.nullable(),
  due: day.nullable(),
  est: z.number().min(0).nullable(),
  blocked: z.boolean().nullable(),
  blockedBy: z.array(id).nullable(),
  relates: z.array(id).nullable(),
  desc: z.string().max(20_000).nullable(),
  subs: z.array(subtaskSchema).nullable(),
  recurring: z.boolean().nullable(),
  milestone: id.nullable(),
  canceledReason: z.string().max(500).nullable(),
}).partial()

const updateInput = z.object({ id, patch: patchFields })
const moveInput = z.object({ id, project: id, milestone: id.optional() })
const idInput = z.object({ id })
const cancelInput = z.object({ id, reason: z.string().max(500).optional() })
const archiveInput = z.object({ id, archived: z.boolean().optional() })
const mergeInput = z.object({ from: id, into: id })

/**
 * Register the `task` kind and its actions.
 * @param workspace - the domain to register with.
 * @param domain - the open work domain.
 * @param clock - reads the current time in epoch milliseconds.
 * @returns one disposer that removes every registration.
 */
export function registerTasks(workspace: WorkspaceDomainService, domain: WorkDomain, clock: () => number): () => void {
  const ownTask = (taskId: string, actor: WorkspaceActor): TaskRecord => ownRow(domain, ACCESS.task, taskId, actor, 'task.not-found')
  const target = (task: TaskRecord) => ({ kind: TASK_KIND, id: EntityId(task.id), label: `${task.id} ${task.title}` })
  const taskBindings = (task: TaskRecord, actor: WorkspaceActor) => liveBlocks(domain, actor, block => block.task === task.id)
  const disposers = [
    workspace.registerKind(TASK_KIND, adapterOf(domain, ACCESS.task)),
    workspace.registerAction('createTask', {
      authority: 'routine',
      actionClass: 'task',
      input: createInput,
      plan(input, actor) {
        const project = domain.table('project').get(input.project)
        if (project === undefined || project.spaceId !== actor.spaceId) throw new WorkspaceActionInvalid({ key: 'project.not-found' })
        const counter = domain.table('counter').get(actor.spaceId)
        const named = input.id === undefined ? undefined : Number(input.id.slice('CAN-'.length))
        const next = named ?? (counter?.rev ?? 0) + 1
        const key = input.id ?? `CAN-${next}`
        if (domain.table('task').get(key) !== undefined) throw new WorkspaceActionInvalid({ key: 'task.exists' })
        const task: TaskRecord = {
          id: key, spaceId: actor.spaceId, title: input.title, status: input.status ?? 'todo', prio: input.prio ?? 3,
          assignee: input.assignee ?? null, project: input.project, labels: input.labels ?? [], start: input.start ?? null,
          due: input.due ?? null,
          created: Math.floor(clock() / 86_400_000), by: actor.id, rev: input.rev ?? 1,
          ...input.milestone === undefined ? {} : { milestone: input.milestone },
          ...input.desc === undefined ? {} : { desc: input.desc },
        }
        const nextCounter = Math.max(counter?.rev ?? 0, next)
        return {
          target: target(task),
          text: { key: 'task.created', params: { id: key, title: input.title } },
          apply: () => {
            const changes = new Changes(domain).put(TASK_KIND, ACCESS.task, undefined, task)
            if (nextCounter !== (counter?.rev ?? 0)) {
              changes.quiet(ACCESS.counter, counter, { id: actor.spaceId, spaceId: actor.spaceId, rev: nextCounter })
            }
            return changes.apply(key)
          },
          inverse: () => ({ action: 'purgeTask', input: { id: key } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof createInput>, string>),
    workspace.registerAction('updateTask', {
      authority: 'routine',
      actionClass: 'task',
      input: updateInput,
      plan(input, actor) {
        const before = ownTask(input.id, actor)
        const after = { ...applyPatch(before, input.patch, ['assignee', 'start', 'due']), lastBy: actor.id, rev: before.rev + 1 }
        const fields = Object.keys(input.patch)
        return {
          target: target(before),
          text: { key: 'task.updated', params: { id: before.id, fields: fields.join(', ') } },
          apply: () => new Changes(domain).put(TASK_KIND, ACCESS.task, before, after).apply(null),
          inverse: () => ({ action: 'updateTask', input: { id: before.id, patch: undoPatch(before, input.patch) } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof updateInput>, null>),
    workspace.registerAction('moveTask', {
      authority: 'routine',
      actionClass: 'task',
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
              ...rest, project: input.project, rev: before.rev + 1, ...input.milestone === undefined ? {} : { milestone: input.milestone },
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
    } satisfies ActionDefinition<z.infer<typeof moveInput>, null>),
    workspace.registerAction('deleteTask', {
      authority: 'routine',
      actionClass: 'task',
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
            const trashed = { ...before, trashed: true, trashedAt: clock(), trashedBy: actor.id, rev: before.rev + 1 }
            const changes = new Changes(domain).put(TASK_KIND, ACCESS.task, before, trashed)
            for (const block of spaceRows(domain, ACCESS.block, actor)) {
              if (block.task !== before.id || block.kind === 'run') continue
              const { task: _task, ...rest } = block
              changes.put('block', ACCESS.block, block, { ...rest, rev: block.rev + 1 })
            }
            for (const task of spaceRows(domain, ACCESS.task, actor)) {
              if (task.blockedBy?.includes(before.id) !== true) continue
              const blockedBy = task.blockedBy.filter(other => other !== before.id)
              changes.put(TASK_KIND, ACCESS.task, task, { ...task, blockedBy, rev: task.rev + 1 })
            }
            return changes.apply(null)
          },
          inverse: () => ({ action: 'restoreTask', input: { id: before.id } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof idInput>, null>),
    workspace.registerAction('restoreTask', {
      authority: 'routine',
      actionClass: 'task',
      input: idInput,
      plan(input, actor) {
        const before = ownTask(input.id, actor)
        if (before.trashed !== true) throw new WorkspaceActionInvalid({ key: 'task.not-trashed' })
        return {
          target: target(before),
          text: { key: 'task.restored', params: { id: before.id } },
          apply: () => {
            const { trashedWith: _with, trashedAt: _at, trashedBy: _by, ...rest } = before
            return new Changes(domain).put(TASK_KIND, ACCESS.task, before, { ...rest, trashed: false, rev: before.rev + 1 }).apply(null)
          },
          inverse: () => ({ action: 'deleteTask', input: { id: before.id } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof idInput>, null>),
    workspace.registerAction('cancelTask', {
      authority: 'routine',
      actionClass: 'task',
      input: cancelInput,
      plan(input, actor) {
        const before = ownTask(input.id, actor)
        const after: TaskRecord = { ...before, status: 'canceled', rev: before.rev + 1, ...input.reason === undefined ? {} : { canceledReason: input.reason } }
        return {
          target: target(before),
          text: { key: 'task.canceled', params: { id: before.id } },
          ask: { key: 'task.cancel-ask', params: { id: before.id } },
          bindings: taskBindings(before, actor),
          apply: () => new Changes(domain).put(TASK_KIND, ACCESS.task, before, after).apply(null),
          inverse: () => ({ action: 'updateTask', input: { id: before.id, patch: { status: before.status, canceledReason: before.canceledReason ?? null } } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof cancelInput>, null>),
    workspace.registerAction('archiveTask', {
      authority: 'routine',
      actionClass: 'task',
      input: archiveInput,
      plan(input, actor) {
        const before = ownTask(input.id, actor)
        const archived = input.archived !== false
        return {
          target: target(before),
          text: { key: archived ? 'task.archived' : 'task.unarchived', params: { id: before.id } },
          apply: () => new Changes(domain).put(TASK_KIND, ACCESS.task, before, { ...before, archived, rev: before.rev + 1 }).apply(null),
          inverse: () => ({ action: 'archiveTask', input: { id: before.id, archived: before.archived === true } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof archiveInput>, null>),
    workspace.registerAction('mergeTasks', {
      authority: 'routine',
      actionClass: 'task',
      input: mergeInput,
      plan(input, actor) {
        if (input.from === input.into) throw new WorkspaceActionInvalid({ key: 'task.merge-self' })
        const from = ownTask(input.from, actor)
        const into = ownTask(input.into, actor)
        return {
          target: target(into),
          text: { key: 'task.merged', params: { from: from.id, into: into.id } },
          apply: () => {
            const unique = (items: readonly string[]) => [...new Set(items)]
            const merged: TaskRecord = {
              ...into, rev: into.rev + 1, labels: unique([...into.labels, ...from.labels]),
              subs: [...into.subs ?? [], ...from.subs ?? []],
              relates: unique([...into.relates ?? [], ...from.relates ?? []]).filter(other => other !== into.id && other !== from.id),
            }
            const changes = new Changes(domain)
              .put(TASK_KIND, ACCESS.task, into, merged)
              .put(TASK_KIND, ACCESS.task, from, { ...from, trashed: true, trashedAt: clock(), trashedBy: actor.id, rev: from.rev + 1 })
            const mentions = (items: readonly string[] | undefined) => items?.includes(from.id) === true
            const relink = (items: readonly string[] | undefined, self: string) =>
              unique((items ?? []).map(other => other === from.id ? into.id : other)).filter(other => other !== self)
            const handled = new Set([from.id, into.id])
            const relinked = spaceRows(domain, ACCESS.task, actor)
              .filter(row => !handled.has(row.id) && (mentions(row.blockedBy) || mentions(row.relates)))
            for (const task of relinked) {
              changes.put(TASK_KIND, ACCESS.task, task, {
                ...task, rev: task.rev + 1, blockedBy: relink(task.blockedBy, task.id), relates: relink(task.relates, task.id),
              })
            }
            for (const block of spaceRows(domain, ACCESS.block, actor)) {
              if (block.task === from.id) changes.put('block', ACCESS.block, block, { ...block, task: into.id, rev: block.rev + 1 })
            }
            return changes.apply(null)
          },
        }
      },
    } satisfies ActionDefinition<z.infer<typeof mergeInput>, null>),
    workspace.registerAction('purgeTask', {
      authority: 'sensitive',
      actionClass: 'task',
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
    } satisfies ActionDefinition<z.infer<typeof idInput>, null>),
  ]
  return () => { for (const dispose of disposers) dispose() }
}
