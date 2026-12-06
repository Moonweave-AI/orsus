/**
 * The `project` kind and its actions: create, rename, update, archive, delete with cascade, restore, and purge.
 * @module @moonweaveai/dsh-experimental-workspace-work/projects
 */

import { z } from 'zod'
import { EntityId, WorkspaceActionInvalid, WorkspaceKindUnknown, type ActionDefinition, type Binding, type WorkspaceActor, type WorkspaceDomainService } from '@moonweaveai/dsh-experimental-workspace-domain'
import { ACCESS, Changes, adapterOf, applyPatch, ownRow, spaceRows, undoPatch, type WorkDomain } from './kernel.ts'
import { freshId, slug } from './ids.ts'
import { PROJECT_HEALTH, type ProjectRecord } from './schema.ts'

/** Kind name of a project. */
export const PROJECT_KIND = 'project'

const id = z.string().min(1).max(120)
const name = z.string().trim().min(1).max(120)

const createInput = z.object({
  name,
  id: id.optional(),
  lead: id.nullable().optional(),
  members: z.array(id).optional(),
  health: z.enum(PROJECT_HEALTH).optional(),
  goalId: id.nullable().optional(),
  goal: z.string().max(200).optional(),
  kr: z.string().max(200).optional(),
  hue: z.string().min(1).max(64).optional(),
  description: z.string().max(4000).optional(),
  /** Revision of a project an undo brings back; it lies past the removal so a later undo cannot mistake it for the original. */
  rev: z.number().int().positive().optional(),
  due: z.number().int().optional(),
})
const renameInput = z.object({ id, name })
const updateInput = z.object({
  id,
  patch: z.object({
    name,
    lead: id.nullable(),
    members: z.array(id),
    health: z.enum(PROJECT_HEALTH),
    due: z.number().int(),
    hue: z.string().min(1).max(64),
    description: z.string().max(4000).nullable(),
    goalId: id.nullable(),
    goal: z.string().max(200).nullable(),
    kr: z.string().max(200).nullable(),
  }).partial(),
})
const idInput = z.object({ id })

/** Default tint of a new project, as the lab picks it. */
const DEFAULT_HUE = 'var(--dsx-cat-violet)'

/** Days a new project's due date lies after its creation. */
const DEFAULT_DUE_DAYS = 30

/** Blocks that a delete would cancel: planned work that is not a run. */
export function liveBlocks(
  domain: WorkDomain, actor: WorkspaceActor,
  match: (block: { readonly task?: string | undefined; readonly project?: string | undefined }) => boolean,
): Binding[] {
  return spaceRows(domain, ACCESS.block, actor)
    .filter(block => block.kind !== 'run' && block.state !== 'canceled' && block.state !== 'done' && match(block))
    .map(block => ({ kind: 'block', id: EntityId(block.id), label: block.title, why: 'block' }))
}

function ownProject(domain: WorkDomain, projectId: string, actor: WorkspaceActor): ProjectRecord {
  return ownRow(domain, ACCESS.project, projectId, actor, 'project.not-found')
}

function queryGoals(
  workspace: WorkspaceDomainService, filter: { readonly where?: Record<string, boolean>; readonly limit?: number }, actor: WorkspaceActor,
): readonly { readonly id: EntityId; readonly [field: string]: unknown }[] | undefined {
  try {
    return workspace.query('goal', filter, actor).items
  } catch (error) {
    if (error instanceof WorkspaceKindUnknown) return undefined
    throw error
  }
}

function linkedGoalsOf(
  workspace: WorkspaceDomainService,
  projectId: string,
  actor: WorkspaceActor,
): { readonly id: EntityId; readonly label: string }[] {
  const items = queryGoals(workspace, { where: { trashed: false } }, actor) ?? []
  return items
    .filter(goal => Array.isArray(goal['projects']) && goal['projects'].includes(projectId))
    .map(goal => ({ id: goal.id, label: typeof goal['title'] === 'string' ? goal['title'] : goal.id }))
}

/**
 * Register the `project` kind and its actions.
 * @param workspace - the domain to register with.
 * @param domain - the open work domain.
 * @param today - the current UTC day number.
 * @returns one disposer that removes every registration.
 */
export function registerProjects(workspace: WorkspaceDomainService, domain: WorkDomain, today: () => number): () => void {
  const target = (project: ProjectRecord) => ({ kind: PROJECT_KIND, id: EntityId(project.id), label: project.name })
  const patchOf = (before: ProjectRecord, after: ProjectRecord) => new Changes(domain).put(PROJECT_KIND, ACCESS.project, before, after)
  const disposers = [
    workspace.registerKind(PROJECT_KIND, adapterOf(domain, ACCESS.project)),
    workspace.registerAction('createProject', {
      authority: 'routine',
      input: createInput,
      plan(input, actor) {
        const wanted = input.name.toLowerCase()
        if (spaceRows(domain, ACCESS.project, actor).some(project => project.status !== 'trashed' && project.name.toLowerCase() === wanted)) {
          throw new WorkspaceActionInvalid({ key: 'project.duplicate' })
        }
        const projectId = input.id ?? freshId(slug(input.name), taken => domain.table('project').get(taken) !== undefined)
        if (domain.table('project').get(projectId) !== undefined) throw new WorkspaceActionInvalid({ key: 'project.exists' })
        const project: ProjectRecord = {
          id: projectId, spaceId: actor.spaceId, name: input.name, lead: input.lead === undefined ? actor.id : input.lead,
          members: input.members ?? [actor.id], health: input.health ?? 'on', due: input.due ?? today() + DEFAULT_DUE_DAYS, hue: input.hue ?? DEFAULT_HUE,
          status: 'active', by: actor.id, rev: input.rev ?? 1,
          ...input.goalId === undefined ? {} : { goalId: input.goalId },
          ...input.goal === undefined ? {} : { goal: input.goal },
          ...input.kr === undefined ? {} : { kr: input.kr },
          ...input.description?.trim() ? { description: input.description.trim() } : {},
        }
        return {
          target: target(project),
          text: { key: 'project.created', params: { name: input.name } },
          apply: () => new Changes(domain).put(PROJECT_KIND, ACCESS.project, undefined, project).apply(project.id),
          inverse: () => ({ action: 'purgeProject', input: { id: projectId } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof createInput>, string>),
    workspace.registerAction('renameProject', {
      authority: 'routine',
      input: renameInput,
      plan(input, actor) {
        const before = ownProject(domain, input.id, actor)
        const after = { ...before, name: input.name, rev: before.rev + 1 }
        return {
          target: target(after),
          text: { key: 'project.renamed', params: { from: before.name, to: input.name } },
          apply: () => patchOf(before, after).apply(null),
          inverse: () => ({ action: 'renameProject', input: { id: before.id, name: before.name } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof renameInput>, null>),
    workspace.registerAction('updateProject', {
      authority: 'routine',
      input: updateInput,
      plan(input, actor) {
        const before = ownProject(domain, input.id, actor)
        const hasGoals = input.patch.goalId !== undefined && queryGoals(workspace, { limit: 0 }, actor) !== undefined
        if (hasGoals && typeof input.patch.goalId === 'string' && workspace.get('goal', EntityId(input.patch.goalId), actor) === undefined) {
          throw new WorkspaceActionInvalid({ key: 'goal.not-found' })
        }
        const after = { ...applyPatch(before, input.patch, ['lead', 'goalId']), rev: before.rev + 1 }
        const fields = Object.keys(input.patch)
        return {
          target: target(after),
          text: { key: 'project.updated', params: { name: after.name, fields: fields.join(', ') } },
          apply: async () => {
            const outcome = await patchOf(before, after).apply(null)
            const nextGoalId = input.patch.goalId
            if (hasGoals && nextGoalId !== undefined && nextGoalId !== (before.goalId ?? null)) {
              if (typeof before.goalId === 'string') {
                await workspace.act('linkProject', { goal: before.goalId, project: before.id, unlink: true }, actor)
              }
              if (typeof nextGoalId === 'string') {
                await workspace.act('linkProject', { goal: nextGoalId, project: before.id }, actor)
              }
            }
            return outcome
          },
          inverse: () => ({ action: 'updateProject', input: { id: before.id, patch: undoPatch(before, input.patch) } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof updateInput>, null>),
    workspace.registerAction('archiveProject', {
      authority: 'routine',
      input: idInput,
      plan(input, actor) {
        const before = ownProject(domain, input.id, actor)
        if (before.status !== 'active') throw new WorkspaceActionInvalid({ key: 'project.not-active' })
        const after = { ...before, status: 'archived' as const, rev: before.rev + 1 }
        return {
          target: target(before),
          text: { key: 'project.archived', params: { name: before.name } },
          apply: () => patchOf(before, after).apply(null),
          inverse: () => ({ action: 'restoreProject', input: { id: before.id } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof idInput>, null>),
    workspace.registerAction('deleteProject', {
      authority: 'routine',
      input: idInput,
      plan(input, actor) {
        const before = ownProject(domain, input.id, actor)
        if (before.status === 'trashed') throw new WorkspaceActionInvalid({ key: 'project.trashed' })
        const tasks = spaceRows(domain, ACCESS.task, actor).filter(task => task.project === before.id && task.trashed !== true)
        const schedules = spaceRows(domain, ACCESS.schedule, actor).filter(schedule => schedule.project === before.id && !schedule.paused)
        const automations = spaceRows(domain, ACCESS.automation, actor)
          .filter(automation => automation.project === before.id && automation.on)
        const goals = linkedGoalsOf(workspace, before.id, actor)
        const bindings: Binding[] = [
          ...liveBlocks(domain, actor, block => block.project === before.id),
          ...schedules.map(schedule => ({ kind: 'schedule', id: EntityId(schedule.id), label: schedule.title, why: 'schedule' })),
          ...automations.map(automation => ({ kind: 'automation', id: EntityId(automation.id), label: automation.title, why: 'automation' })),
          ...goals.map(goal => ({ kind: 'goal', id: goal.id, label: goal.label, why: 'goal' })),
        ]
        return {
          target: target(before),
          text: { key: 'project.deleted', params: { name: before.name } },
          ask: { key: 'project.delete-ask', params: { name: before.name } },
          consequence: { key: 'project.delete-consequence', params: { tasks: tasks.length, bindings: bindings.length } },
          bindings,
          apply: async () => {
            const changes = new Changes(domain).put(PROJECT_KIND, ACCESS.project, before, { ...before, status: 'trashed', rev: before.rev + 1 })
            const now = Date.now()
            for (const task of tasks) {
              changes.put('task', ACCESS.task, task, { ...task, trashed: true, trashedWith: before.id, trashedAt: now, trashedBy: actor.id, rev: task.rev + 1 })
            }
            for (const block of spaceRows(domain, ACCESS.block, actor)) {
              if (block.project === before.id && block.state !== 'done' && block.state !== 'canceled') {
                changes.put('block', ACCESS.block, block, { ...block, state: 'canceled', canceledWith: before.id, rev: block.rev + 1 })
              }
            }
            for (const milestone of spaceRows(domain, ACCESS.milestone, actor)) {
              if (milestone.project === before.id) {
                changes.put('milestone', ACCESS.milestone, milestone, { ...milestone, trashed: true, rev: milestone.rev + 1 })
              }
            }
            for (const schedule of schedules) {
              changes.put('schedule', ACCESS.schedule, schedule, { ...schedule, paused: true, pausedBy: 'project', rev: schedule.rev + 1 })
            }
            for (const automation of automations) {
              changes.put('automation', ACCESS.automation, automation, { ...automation, on: false, pausedBy: 'project', rev: automation.rev + 1 })
            }
            const outcome = await changes.apply(null)
            for (const goal of goals) {
              await workspace.act('linkProject', { goal: goal.id, project: before.id, unlink: true }, actor)
            }
            return outcome
          },
          inverse: () => ({ action: 'restoreProject', input: { id: before.id } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof idInput>, null>),
    workspace.registerAction('restoreProject', {
      authority: 'routine',
      input: idInput,
      plan(input, actor) {
        const before = ownProject(domain, input.id, actor)
        if (before.status === 'active') throw new WorkspaceActionInvalid({ key: 'project.active' })
        return {
          target: target(before),
          text: { key: 'project.restored', params: { name: before.name } },
          apply: () => {
            const changes = new Changes(domain).put(PROJECT_KIND, ACCESS.project, before, { ...before, status: 'active', rev: before.rev + 1 })
            for (const task of spaceRows(domain, ACCESS.task, actor)) {
              if (task.trashedWith !== before.id) continue
              const { trashedWith: _with, trashedAt: _at, trashedBy: _by, ...rest } = task
              changes.put('task', ACCESS.task, task, { ...rest, trashed: false, rev: task.rev + 1 })
            }
            for (const block of spaceRows(domain, ACCESS.block, actor)) {
              if (block.canceledWith !== before.id) continue
              const { canceledWith: _with, ...rest } = block
              changes.put('block', ACCESS.block, block, { ...rest, state: 'planned', rev: block.rev + 1 })
            }
            for (const milestone of spaceRows(domain, ACCESS.milestone, actor)) {
              if (milestone.project === before.id && milestone.trashed === true) {
                const { trashed: _trashed, ...rest } = milestone
                changes.put('milestone', ACCESS.milestone, milestone, { ...rest, rev: milestone.rev + 1 })
              }
            }
            return changes.apply(null)
          },
          inverse: () => ({ action: before.status === 'trashed' ? 'deleteProject' : 'archiveProject', input: { id: before.id } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof idInput>, null>),
    workspace.registerAction('purgeProject', {
      authority: 'sensitive',
      input: idInput,
      plan(input, actor) {
        const before = ownProject(domain, input.id, actor)
        return {
          target: target(before),
          text: { key: 'project.purged', params: { name: before.name } },
          ask: { key: 'project.purge-ask', params: { name: before.name } },
          consequence: { key: 'project.purge-consequence' },
          apply: () => new Changes(domain).removing(PROJECT_KIND, ACCESS.project, before).apply(null),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof idInput>, null>),
  ]
  return () => { for (const dispose of disposers) dispose() }
}
