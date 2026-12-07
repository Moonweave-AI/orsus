/**
 * The `project` kind and its actions: create, rename, update, archive, delete with cascade, restore, and purge.
 * @module @moonweaveai/orsus-experimental-workspace-work/projects
 */

import {
  EntityId, WorkspaceActionInvalid, WorkspaceKindUnknown,
  type Binding, type EntitySummary, type KindDescriptor, type WorkspaceActor, type WorkspaceDomainService,
  type WorkspaceEntity,
} from '@moonweaveai/orsus-experimental-workspace-domain'
import { scopedTable } from '@moonweaveai/orsus-storage-domain'
import { ACCESS, Changes, adapterOf, applyPatch, ownRow, resolveKindRef, spaceRows, undoPatch, type WorkDomain } from './kernel.ts'
import { freshId, slug } from './ids.ts'
import { PROJECT_HEALTH, type ProjectRecord } from './schema.ts'

/** Kind name of a project. */
export const PROJECT_KIND = 'project'

/** Default tint of a new project, as the lab picks it. */
const DEFAULT_HUE = 'var(--dsx-cat-violet)'

/** Days a new project's due date lies after its creation. */
const DEFAULT_DUE_DAYS = 30

function projectHealthTone(health: unknown): EntitySummary['statusTone'] {
  if (health === 'on') return 'success'
  if (health === 'risk') return 'warning'
  if (health === 'off') return 'danger'
  return undefined
}

function summarizeProject(entity: WorkspaceEntity): EntitySummary {
  const title = typeof entity['name'] === 'string' && entity['name'].trim() !== ''
    ? entity['name'].trim()
    : 'Untitled project'
  const health = typeof entity['health'] === 'string' ? entity['health'] : undefined
  const statusTone = projectHealthTone(health)
  return {
    title,
    ...(health === undefined ? {} : { badge: health }),
    icon: PROJECT_KIND,
    ...(statusTone === undefined ? {} : { statusTone }),
    href: `orsus://${PROJECT_KIND}/${String(entity.id)}`,
  }
}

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

function resolveGoalAlias(
  workspace: WorkspaceDomainService,
  rawGoal: string,
  actor: WorkspaceActor,
): string | undefined {
  const trimmed = rawGoal.trim()
  if (trimmed === '') return undefined
  const lower = trimmed.toLowerCase()
  for (const prefix of ['orsus://goal/', 'cantilune://goal/', 'dsh://goal/']) {
    if (lower.startsWith(prefix)) {
      const id = trimmed.slice(prefix.length).trim()
      return id === '' ? undefined : id
    }
  }
  const hasGoals = queryGoals(workspace, { limit: 0 }, actor) !== undefined
  if (hasGoals) {
    return workspace.get('goal', EntityId(trimmed), actor) !== undefined ? trimmed : undefined
  }
  return !/\s/u.test(trimmed) ? trimmed : undefined
}

/**
 * Register the `project` kind and its actions.
 * @param workspace - the domain to register with.
 * @param domain - the open work domain.
 * @param today - the current UTC day number.
 * @returns one disposer that removes every registration.
 */
export function registerProjects(workspace: WorkspaceDomainService, domain: WorkDomain, today: () => number): () => void {
  const sk = workspace.schemaKit
  const idStr = sk.string({ min: 1, max: 120 })
  const projectIdField = sk.entityRef(PROJECT_KIND, { aliases: ['projectId'] })
  const nameField = sk.string({ trim: true, min: 1, max: 120, aliases: ['title'] })
  const healthField = sk.enum(PROJECT_HEALTH, {
    valueAliases: {
      on_track: 'on', 'on-track': 'on', green: 'on', healthy: 'on',
      at_risk: 'risk', 'at-risk': 'risk', yellow: 'risk', warning: 'risk',
      off_track: 'off', 'off-track': 'off', red: 'off',
    },
  })
  const goalIdField = sk.entityRef('goal', { aliases: ['goal'] })

  const createInput = sk.object({
    name: nameField,
    id: sk.optional(idStr),
    lead: sk.optional(sk.nullable(sk.entityRef(undefined, { aliases: ['leadId', 'owner'] }))),
    members: sk.optional(sk.array(idStr)),
    health: sk.optional(healthField),
    goalId: sk.optional(sk.nullable(goalIdField)),
    goal: sk.optional(sk.string({ max: 200 })),
    kr: sk.optional(sk.string({ max: 200 })),
    hue: sk.optional(sk.string({ min: 1, max: 64 })),
    description: sk.optional(sk.string({ max: 4000, aliases: ['desc'] })),
    rev: sk.optional(sk.number({ int: true, min: 1 })),
    due: sk.optional(sk.utcDay()),
  }, { description: 'Create a new project in the active Space.' })

  const renameInput = sk.object({
    id: projectIdField,
    name: nameField,
  }, { description: 'Rename an existing project.' })

  const updateInput = sk.patchEnvelope(
    { id: projectIdField },
    {
      name: sk.optional(nameField),
      lead: sk.optional(sk.nullable(sk.entityRef(undefined, { aliases: ['leadId', 'owner'] }))),
      members: sk.optional(sk.array(idStr)),
      health: sk.optional(healthField),
      due: sk.optional(sk.utcDay()),
      hue: sk.optional(sk.string({ min: 1, max: 64 })),
      description: sk.optional(sk.nullable(sk.string({ max: 4000, aliases: ['desc'] }))),
      goalId: sk.optional(sk.nullable(goalIdField)),
      goal: sk.optional(sk.nullable(sk.string({ max: 200 }))),
      kr: sk.optional(sk.nullable(sk.string({ max: 200 }))),
    },
    { description: 'Update fields on an existing project.' },
  )

  const idInput = sk.object({ id: projectIdField })
  const projectLock = (input: { readonly id: string }, actor: WorkspaceActor) => [`project:${actor.spaceId}:${input.id}`]

  const descriptor: KindDescriptor = {
    summary: 'Project organizing tasks, milestones, runs, schedules, and automations.',
    searchableFields: ['name', 'description', 'goal', 'kr', 'status', 'health'],
    summarize: summarizeProject,
    resolveRef: (query, actor) => resolveKindRef(
      spaceRows(domain, ACCESS.project, actor),
      PROJECT_KIND,
      query,
      row => row.name,
      summarizeProject,
    ),
  }

  const target = (project: ProjectRecord) => ({ kind: PROJECT_KIND, id: EntityId(project.id), label: project.name })
  const patchOf = (before: ProjectRecord, after: ProjectRecord) => new Changes(domain).put(PROJECT_KIND, ACCESS.project, before, after)

  const disposers = [
    workspace.registerKind(PROJECT_KIND, adapterOf(domain, ACCESS.project, () => true, descriptor)),
    workspace.registerAction('createProject', {
      authority: 'routine',
      kind: PROJECT_KIND,
      area: 'work',
      summary: 'Create a new project in the active Space.',
      input: createInput,
      plan(input, actor) {
        const wanted = input.name.toLowerCase()
        if (spaceRows(domain, ACCESS.project, actor).some(project => project.status !== 'trashed' && project.name.toLowerCase() === wanted)) {
          throw new WorkspaceActionInvalid({ key: 'project.duplicate' })
        }
        const projectTable = scopedTable(domain.table('project'), actor.spaceId)
        const projectId = input.id ?? freshId(slug(input.name), taken => projectTable.get(taken) !== undefined)
        if (projectTable.get(projectId) !== undefined) throw new WorkspaceActionInvalid({ key: 'project.exists' })
        const aliasedGoalId = input.goalId === undefined && input.goal !== undefined
          ? resolveGoalAlias(workspace, input.goal, actor)
          : undefined
        const effectiveGoalId = input.goalId !== undefined ? input.goalId : aliasedGoalId
        const effectiveGoalLabel = aliasedGoalId !== undefined ? undefined : input.goal
        const project: ProjectRecord = {
          id: projectId, spaceId: actor.spaceId, name: input.name, lead: input.lead === undefined ? actor.id : input.lead,
          members: input.members ?? [actor.id], health: input.health ?? 'on', due: input.due ?? today() + DEFAULT_DUE_DAYS, hue: input.hue ?? DEFAULT_HUE,
          status: 'active', by: actor.id, rev: input.rev ?? 1,
          ...effectiveGoalId === undefined ? {} : { goalId: effectiveGoalId },
          ...effectiveGoalLabel === undefined ? {} : { goal: effectiveGoalLabel },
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
    }),
    workspace.registerAction('renameProject', {
      authority: 'routine',
      kind: PROJECT_KIND,
      area: 'work',
      summary: 'Rename a project.',
      lockKeys: projectLock,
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
    }),
    workspace.registerAction('updateProject', {
      authority: 'routine',
      kind: PROJECT_KIND,
      area: 'work',
      aliases: ['editProject'],
      summary: 'Update fields on a project (supports nested patch or flat fields).',
      lockKeys: projectLock,
      input: updateInput,
      plan(input, actor) {
        const before = ownProject(domain, input.id, actor)
        const aliasedGoalId = input.patch.goalId === undefined && typeof input.patch.goal === 'string'
          ? resolveGoalAlias(workspace, input.patch.goal, actor)
          : undefined
        const effectivePatch = aliasedGoalId === undefined
          ? input.patch
          : (() => {
            const { goal: _goal, ...rest } = input.patch
            return { ...rest, goalId: aliasedGoalId }
          })()
        const hasGoals = effectivePatch.goalId !== undefined && queryGoals(workspace, { limit: 0 }, actor) !== undefined
        if (hasGoals && typeof effectivePatch.goalId === 'string' && workspace.get('goal', EntityId(effectivePatch.goalId), actor) === undefined) {
          throw new WorkspaceActionInvalid({ key: 'goal.not-found' })
        }
        const after = { ...applyPatch(before, effectivePatch, ['lead', 'goalId']), rev: before.rev + 1 }
        const fields = Object.keys(effectivePatch)
        return {
          target: target(after),
          text: { key: 'project.updated', params: { name: after.name, fields: fields.join(', ') } },
          apply: async () => {
            const outcome = await patchOf(before, after).apply(null)
            const nextGoalId = effectivePatch.goalId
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
          inverse: () => ({ action: 'updateProject', input: { id: before.id, patch: undoPatch(before, effectivePatch) } }),
        }
      },
    }),
    workspace.registerAction('archiveProject', {
      authority: 'routine',
      kind: PROJECT_KIND,
      area: 'work',
      summary: 'Archive an active project.',
      lockKeys: projectLock,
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
    }),
    workspace.registerAction('deleteProject', {
      authority: 'routine',
      kind: PROJECT_KIND,
      area: 'work',
      summary: 'Move a project to trash and cascade to its tasks, blocks, milestones, schedules, and automations.',
      lockKeys: projectLock,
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
    }),
    workspace.registerAction('restoreProject', {
      authority: 'routine',
      kind: PROJECT_KIND,
      area: 'work',
      summary: 'Restore an archived or trashed project and its cascaded items.',
      lockKeys: projectLock,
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
    }),
    workspace.registerAction('purgeProject', {
      authority: 'sensitive',
      kind: PROJECT_KIND,
      area: 'work',
      summary: 'Permanently delete a project record.',
      lockKeys: projectLock,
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
    }),
  ]
  return () => { for (const dispose of disposers) dispose() }
}
