/**
 * The `project` kind and its actions: create, rename, update, archive, delete with cascade, restore, and purge.
 * @module @moonweaveai/dsh-experimental-workspace-work/projects
 */

import { z } from 'zod'
import { EntityId, WorkspaceActionInvalid, type ActionDefinition, type Binding, type WorkspaceActor, type WorkspaceDomainService } from '@moonweaveai/dsh-experimental-workspace-domain'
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
    lead: id.nullable(),
    members: z.array(id),
    health: z.enum(PROJECT_HEALTH),
    due: z.number().int(),
    hue: z.string().min(1).max(64),
    description: z.string().max(4000).nullable(),
    goalId: id.nullable(),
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
          members: input.members ?? [actor.id], health: 'on', due: input.due ?? today() + DEFAULT_DUE_DAYS, hue: input.hue ?? DEFAULT_HUE,
          status: 'active', by: actor.id, rev: input.rev ?? 1,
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
        const after = { ...applyPatch(before, input.patch, ['lead', 'goalId']), rev: before.rev + 1 }
        const fields = Object.keys(input.patch)
        return {
          target: target(before),
          text: { key: 'project.updated', params: { name: before.name, fields: fields.join(', ') } },
          apply: () => patchOf(before, after).apply(null),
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
        const bindings = liveBlocks(domain, actor, block => block.project === before.id)
        return {
          target: target(before),
          text: { key: 'project.deleted', params: { name: before.name } },
          ask: { key: 'project.delete-ask', params: { name: before.name } },
          consequence: { key: 'project.delete-consequence', params: { tasks: tasks.length, bindings: bindings.length } },
          bindings,
          apply: () => {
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
            return changes.apply(null)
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
