/**
 * The `task` kind and its actions: create, update, move, delete, restore, cancel, archive, merge, and purge.
 * @module @moonweaveai/dsh-experimental-workspace-work/tasks
 */

import { z } from 'zod'
import { EntityId, WorkspaceActionInvalid, type ActionDefinition, type WorkspaceActor, type WorkspaceDomainService } from '@moonweaveai/dsh-experimental-workspace-domain'
import { freshId, slug } from './ids.ts'
import { liveBlocks, PROJECT_KIND } from './projects.ts'
import { ACCESS, Changes, adapterOf, applyPatch, ownRow, spaceRows, undoPatch, type WorkDomain } from './kernel.ts'
import { cleanHumanTitle } from './runs.ts'
import { TASK_STATUS, subtaskSchema, type ProjectRecord, type TaskRecord } from './schema.ts'

/** Kind name of a task. */
export const TASK_KIND = 'task'

/** Shape of a task key. */
const TASK_KEY = /^CAN-(\d+)$/

const id = z.string().min(1).max(120)
const title = z.string().trim().min(1).max(200)
const day = z.number().int()

const createInput = z.object({
  title,
  project: z.string().trim().max(120).optional(),
  id: z.string().regex(TASK_KEY).optional(),
  status: z.enum(TASK_STATUS).optional(),
  assignee: id.nullable().optional(),
  labels: z.array(id).optional(),
  prio: z.number().int().min(0).max(4).optional(),
  due: day.nullable().optional(),
  start: day.nullable().optional(),
  est: z.number().min(0).optional(),
  blocked: z.boolean().optional(),
  blockedBy: z.array(id).optional(),
  relates: z.array(id).optional(),
  recurring: z.boolean().optional(),
  subs: z.array(subtaskSchema).optional(),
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
  sessionId: id.nullable(),
}).partial()

const updateInput = z.object({ id, patch: patchFields })
const addSubtaskInput = z.object({ id, title: z.string().trim().min(1).max(200), done: z.boolean().optional() })
const toggleSubtaskInput = z.object({ id, index: z.number().int().nonnegative(), done: z.boolean().optional() })
const moveInput = z.object({ id, project: id, milestone: id.optional() })
const idInput = z.object({ id })
const cancelInput = z.object({ id, reason: z.string().max(500).optional() })
const archiveInput = z.object({ id, archived: z.boolean().optional() })
const mergeInput = z.object({ from: id, into: id })
const unmergeInput = z.object({
  into: z.object({
    id,
    labels: z.array(id),
    subs: z.array(subtaskSchema).nullable(),
    relates: z.array(id).nullable(),
  }),
  from: z.object({
    id,
    trashed: z.boolean().nullable(),
    trashedAt: z.number().int().nullable(),
    trashedBy: id.nullable(),
  }),
  relinked: z.array(z.object({
    id,
    blockedBy: z.array(id).nullable(),
    relates: z.array(id).nullable(),
  })),
  blocks: z.array(id),
})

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
        const requestedProject = input.project?.trim() ?? ''
        let projectId: string
        let provisionedProject: { readonly before: ProjectRecord | undefined; readonly after: ProjectRecord } | undefined
        if (requestedProject !== '') {
          const project = domain.table('project').get(requestedProject)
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
              const newId = freshId(slug('Inbox'), taken => domain.table('project').get(taken) !== undefined)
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
        if (domain.table('task').get(key) !== undefined) throw new WorkspaceActionInvalid({ key: 'task.exists' })
        const task: TaskRecord = {
          id: key, spaceId: actor.spaceId, title: input.title, status: input.status ?? 'todo', prio: input.prio ?? 3,
          assignee: input.assignee ?? null, project: projectId, labels: input.labels ?? [], start: input.start ?? null,
          due: input.due ?? null,
          created: Math.floor(clock() / 86_400_000), by: actor.id, rev: input.rev ?? 1,
          ...input.est === undefined ? {} : { est: input.est },
          ...input.blocked === undefined ? {} : { blocked: input.blocked },
          ...input.blockedBy === undefined ? {} : { blockedBy: input.blockedBy },
          ...input.relates === undefined ? {} : { relates: input.relates },
          ...input.recurring === undefined ? {} : { recurring: input.recurring },
          ...input.subs === undefined ? {} : { subs: input.subs },
          ...input.milestone === undefined ? {} : { milestone: input.milestone },
          ...input.desc === undefined ? {} : { desc: input.desc },
        }
        const nextCounter = Math.max(counter?.rev ?? 0, next)
        return {
          target: target(task),
          text: { key: 'task.created', params: { id: key, title: input.title } },
          apply: () => {
            const changes = new Changes(domain)
            if (provisionedProject !== undefined) {
              changes.put(PROJECT_KIND, ACCESS.project, provisionedProject.before, provisionedProject.after)
            }
            changes.put(TASK_KIND, ACCESS.task, undefined, task)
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
    workspace.registerAction('addSubtask', {
      authority: 'routine',
      actionClass: 'task',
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
    } satisfies ActionDefinition<z.infer<typeof addSubtaskInput>, number>),
    workspace.registerAction('toggleSubtask', {
      authority: 'routine',
      actionClass: 'task',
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
    } satisfies ActionDefinition<z.infer<typeof toggleSubtaskInput>, boolean>),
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
              ...into, rev: into.rev + 1, labels: unique([...into.labels, ...from.labels]),
              subs: [...into.subs ?? [], ...from.subs ?? []],
              relates: unique([...into.relates ?? [], ...from.relates ?? []]).filter(other => other !== into.id && other !== from.id),
            }
            const changes = new Changes(domain)
              .put(TASK_KIND, ACCESS.task, into, merged)
              .put(TASK_KIND, ACCESS.task, from, { ...from, trashed: true, trashedAt: clock(), trashedBy: actor.id, rev: from.rev + 1 })
            const relink = (items: readonly string[] | undefined, self: string) =>
              unique((items ?? []).map(other => other === from.id ? into.id : other)).filter(other => other !== self)
            for (const task of relinked) {
              changes.put(TASK_KIND, ACCESS.task, task, {
                ...task, rev: task.rev + 1, blockedBy: relink(task.blockedBy, task.id), relates: relink(task.relates, task.id),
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
    } satisfies ActionDefinition<z.infer<typeof mergeInput>, null>),
    workspace.registerAction('unmergeTasks', {
      authority: 'routine',
      actionClass: 'task',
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
              rev: into.rev + 1,
            }
            const restoredFrom: TaskRecord = {
              ...applyPatch(from, { trashed: input.from.trashed, trashedAt: input.from.trashedAt, trashedBy: input.from.trashedBy }),
              rev: from.rev + 1,
            }
            const changes = new Changes(domain)
              .put(TASK_KIND, ACCESS.task, into, restoredInto)
              .put(TASK_KIND, ACCESS.task, from, restoredFrom)
            for (const entry of input.relinked) {
              const current = ownTask(entry.id, actor)
              const restored: TaskRecord = {
                ...applyPatch(current, { blockedBy: entry.blockedBy, relates: entry.relates }),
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
    } satisfies ActionDefinition<z.infer<typeof unmergeInput>, null>),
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
 * @returns number of Task rows updated.
 */
export async function syncTaskSubtasksFromWave(
  workspace: WorkspaceDomainService,
  domain: WorkDomain,
  sessionId: string,
  completedSteps: readonly string[],
  taskId?: string,
): Promise<number> {
  const cleanSessionId = sessionId.trim()
  const cleanTaskId = taskId?.trim() ?? ''
  if ((cleanSessionId === '' && cleanTaskId === '') || completedSteps.length === 0) return 0
  const taskIds = new Set<string>()
  if (cleanTaskId !== '') {
    const direct = ACCESS.task.get(domain, cleanTaskId)
    if (direct !== undefined && direct.trashed !== true) taskIds.add(direct.id)
  }
  if (cleanSessionId !== '') {
    for (const task of ACCESS.task.rows(domain)) {
      if (task.sessionId === cleanSessionId && task.trashed !== true) taskIds.add(task.id)
    }
    for (const run of ACCESS.run.rows(domain)) {
      if (run.session === cleanSessionId && run.task !== undefined) taskIds.add(run.task)
    }
  }
  if (taskIds.size === 0) return 0

  const bySpace = new Map<string, { readonly before: TaskRecord; readonly after: TaskRecord }[]>()
  for (const taskId of taskIds) {
    const before = ACCESS.task.get(domain, taskId)
    if (before === undefined || before.trashed === true) continue
    const merged = mergeWaveCompletedSteps(before.subs, completedSteps)
    if (!merged.changed) continue
    const after: TaskRecord = { ...before, subs: merged.subs, rev: before.rev + 1 }
    const bucket = bySpace.get(before.spaceId) ?? []
    bucket.push({ before, after })
    bySpace.set(before.spaceId, bucket)
  }

  let updated = 0
  for (const [spaceId, entries] of bySpace) {
    const changes = new Changes(domain)
    for (const entry of entries) {
      changes.put(TASK_KIND, ACCESS.task, entry.before, entry.after)
    }
    try {
      const outcome = await changes.apply(null)
      workspace.announce(spaceId, outcome.patches)
      updated += entries.length
    } catch (error: unknown) {
      // Concurrent task edit bumped rev; skip stale wave-subtask sync batch without throwing.
      if (!(error instanceof WorkspaceActionInvalid)) throw error
    }
  }
  return updated
}
