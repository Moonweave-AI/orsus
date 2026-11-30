/**
 * The `milestone`, `view`, and `block` kinds and their actions.
 * @module @moonweaveai/dsh-experimental-workspace-work/planning
 */

import { z } from 'zod'
import { EntityId, WorkspaceActionInvalid, type ActionDefinition, type WorkspaceActor, type WorkspaceDomainService } from '@moonweaveai/dsh-experimental-workspace-domain'
import { ACCESS, Changes, adapterOf, applyPatch, ownRow, spaceRows, toJson, undoPatch, type WorkDomain } from './kernel.ts'
import { freshId, opaqueId, slug } from './ids.ts'
import { BLOCK_KIND, BLOCK_REPEAT, VIEW_LAYOUT, type BlockRecord, type MilestoneRecord, type ViewRecord } from './schema.ts'

/** Kind name of a milestone. */
export const MILESTONE_KIND = 'milestone'
/** Kind name of a saved view. */
export const VIEW_KIND = 'view'
/** Kind name of a calendar block. */
export const BLOCK_ENTITY_KIND = 'block'

const id = z.string().min(1).max(120)
const title = z.string().trim().min(1).max(120)
const idInput = z.object({ id })
const rev = z.number().int().positive().optional()

const milestoneCreate = z.object({ project: id, title, at: z.number().int(), id: id.optional(), rev, tasks: z.array(id).optional() })
const milestoneUpdate = z.object({ id, patch: z.object({ title, at: z.number().int() }).partial() })

const viewFields = {
  layout: z.enum(VIEW_LAYOUT).optional(),
  group: z.string().max(40).optional(),
  filters: z.record(z.string(), z.array(z.string())).optional(),
  q: z.string().max(200).optional(),
}
const viewCreate = z.object({
  name: title, labels: z.array(id).optional(), project: id.optional(), id: id.optional(), owner: id.optional(), rev, ...viewFields,
})
const viewRename = z.object({ id, name: title })
const viewUpdate = z.object({
  id,
  patch: z.object({ ...viewFields, labels: z.array(id), project: id.nullable(), assignee: id.nullable() }).partial(),
})

const blockCreate = z.object({
  title: z.string().trim().min(1).max(200),
  day: z.number().int(),
  from: z.number().min(0).max(24),
  to: z.number().min(0).max(24),
  who: id.nullable().optional(),
  kind: z.enum(BLOCK_KIND).optional(),
  task: id.optional(),
  repeat: z.enum(BLOCK_REPEAT).optional(),
  id: id.optional(),
  rev,
})
const blockUpdate = z.object({
  id,
  patch: z.object({
    title: z.string().trim().min(1).max(200), day: z.number().int(), from: z.number().min(0).max(24), to: z.number().min(0).max(24),
    who: id.nullable(), task: id.nullable(), kind: z.enum(BLOCK_KIND), repeat: z.enum(BLOCK_REPEAT).nullable(),
  }).partial(),
})

/**
 * Register the `milestone` kind and its actions.
 * @param workspace - the domain to register with.
 * @param domain - the open work domain.
 * @returns one disposer.
 */
export function registerMilestones(workspace: WorkspaceDomainService, domain: WorkDomain): () => void {
  const own = (milestoneId: string, actor: WorkspaceActor): MilestoneRecord => ownRow(domain, ACCESS.milestone, milestoneId, actor, 'milestone.not-found')
  const target = (milestone: MilestoneRecord) => ({ kind: MILESTONE_KIND, id: EntityId(milestone.id), label: milestone.title })
  const disposers = [
    workspace.registerKind(MILESTONE_KIND, adapterOf(domain, ACCESS.milestone)),
    workspace.registerAction('createMilestone', {
      authority: 'routine',
      input: milestoneCreate,
      plan(input, actor) {
        ownRow(domain, ACCESS.project, input.project, actor, 'project.not-found')
        const milestoneId = input.id ?? opaqueId('m')
        if (domain.table('milestone').get(milestoneId) !== undefined) throw new WorkspaceActionInvalid({ key: 'milestone.exists' })
        const milestone: MilestoneRecord = {
          id: milestoneId, spaceId: actor.spaceId, project: input.project, title: input.title, at: input.at, rev: input.rev ?? 1,
        }
        return {
          target: target(milestone),
          text: { key: 'milestone.created', params: { title: input.title } },
          apply: () => {
            const changes = new Changes(domain).put(MILESTONE_KIND, ACCESS.milestone, undefined, milestone)
            for (const task of spaceRows(domain, ACCESS.task, actor)) {
              if (input.tasks?.includes(task.id) === true) changes.put('task', ACCESS.task, task, { ...task, milestone: milestoneId, rev: task.rev + 1 })
            }
            return changes.apply(milestoneId)
          },
          inverse: () => ({ action: 'deleteMilestone', input: { id: milestoneId } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof milestoneCreate>, string>),
    workspace.registerAction('updateMilestone', {
      authority: 'routine',
      input: milestoneUpdate,
      plan(input, actor) {
        const before = own(input.id, actor)
        const after: MilestoneRecord = { ...applyPatch(before, input.patch), rev: before.rev + 1 }
        return {
          target: target(before),
          text: { key: 'milestone.updated', params: { title: before.title } },
          apply: () => new Changes(domain).put(MILESTONE_KIND, ACCESS.milestone, before, after).apply(null),
          inverse: () => ({ action: 'updateMilestone', input: { id: before.id, patch: { title: before.title, at: before.at } } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof milestoneUpdate>, null>),
    workspace.registerAction('deleteMilestone', {
      authority: 'routine',
      input: idInput,
      plan(input, actor) {
        const before = own(input.id, actor)
        const tasks = spaceRows(domain, ACCESS.task, actor).filter(task => task.milestone === before.id)
        return {
          target: target(before),
          text: { key: 'milestone.deleted', params: { title: before.title } },
          apply: () => {
            const changes = new Changes(domain)
            for (const task of tasks) {
              const { milestone: _milestone, ...rest } = task
              changes.put('task', ACCESS.task, task, { ...rest, rev: task.rev + 1 })
            }
            return changes.removing(MILESTONE_KIND, ACCESS.milestone, before).apply(null)
          },
          inverse: () => ({
            action: 'createMilestone',
            input: {
              id: before.id, project: before.project, title: before.title, at: before.at, rev: before.rev + 2,
              tasks: tasks.map(task => task.id),
            },
          }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof idInput>, null>),
  ]
  return () => { for (const dispose of disposers) dispose() }
}

/**
 * Register the `view` kind and its actions.
 * @param workspace - the domain to register with.
 * @param domain - the open work domain.
 * @returns one disposer.
 */
export function registerViews(workspace: WorkspaceDomainService, domain: WorkDomain): () => void {
  const own = (viewId: string, actor: WorkspaceActor): ViewRecord => ownRow(domain, ACCESS.view, viewId, actor, 'view.not-found')
  const target = (view: ViewRecord) => ({ kind: VIEW_KIND, id: EntityId(view.id), label: view.name })
  const disposers = [
    workspace.registerKind(VIEW_KIND, adapterOf(domain, ACCESS.view)),
    workspace.registerAction('createView', {
      authority: 'routine',
      input: viewCreate,
      plan(input, actor) {
        const viewId = input.id ?? freshId(`v-${slug(input.name)}`, taken => domain.table('view').get(taken) !== undefined)
        if (domain.table('view').get(viewId) !== undefined) throw new WorkspaceActionInvalid({ key: 'view.exists' })
        const project = input.filters?.['project']?.[0] ?? input.project
        const view: ViewRecord = {
          id: viewId, spaceId: actor.spaceId, name: input.name, owner: input.owner ?? actor.id, rev: input.rev ?? 1,
          filter: { labels: input.filters?.['label'] ?? input.labels ?? [], ...project === undefined ? {} : { project } },
          ...input.layout === undefined ? {} : { layout: input.layout },
          ...input.group === undefined ? {} : { group: input.group },
          ...input.filters === undefined ? {} : { filters: input.filters },
          ...input.q === undefined ? {} : { q: input.q },
        }
        return {
          target: target(view),
          text: { key: 'view.created', params: { name: input.name } },
          apply: () => new Changes(domain).put(VIEW_KIND, ACCESS.view, undefined, view).apply(viewId),
          inverse: () => ({ action: 'deleteView', input: { id: viewId } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof viewCreate>, string>),
    workspace.registerAction('renameView', {
      authority: 'routine',
      input: viewRename,
      plan(input, actor) {
        const before = own(input.id, actor)
        return {
          target: target(before),
          text: { key: 'view.renamed', params: { from: before.name, to: input.name } },
          apply: () => new Changes(domain)
            .put(VIEW_KIND, ACCESS.view, before, { ...before, name: input.name, rev: before.rev + 1 }).apply(null),
          inverse: () => ({ action: 'renameView', input: { id: before.id, name: before.name } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof viewRename>, null>),
    workspace.registerAction('updateView', {
      authority: 'routine',
      input: viewUpdate,
      plan(input, actor) {
        const before = own(input.id, actor)
        const { labels, project: projectPatch, assignee: assigneePatch, filters, layout, group, q } = input.patch
        const project = filters === undefined ? (projectPatch === undefined ? before.filter.project : projectPatch ?? undefined) : filters['project']?.[0]
        const assignee = assigneePatch === undefined ? before.filter.assignee : assigneePatch
        const filter = {
          labels: filters === undefined ? labels ?? before.filter.labels : filters['label'] ?? before.filter.labels,
          ...project === undefined ? {} : { project },
          ...assignee === undefined ? {} : { assignee },
        }
        const after: ViewRecord = {
          ...before, filter, rev: before.rev + 1,
          ...layout === undefined ? {} : { layout },
          ...group === undefined ? {} : { group },
          ...filters === undefined ? {} : { filters },
          ...q === undefined ? {} : { q },
        }
        const restored = {
          layout: before.layout, group: before.group, filters: before.filters, q: before.q,
          labels: before.filter.labels, project: before.filter.project ?? null, assignee: before.filter.assignee ?? null,
        }
        const undo = toJson(Object.fromEntries(Object.entries(restored).filter(([, value]) => value !== undefined)))
        return {
          target: target(before),
          text: { key: 'view.updated', params: { name: before.name } },
          apply: () => new Changes(domain).put(VIEW_KIND, ACCESS.view, before, after).apply(null),
          inverse: () => ({ action: 'updateView', input: { id: before.id, patch: undo } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof viewUpdate>, null>),
    workspace.registerAction('deleteView', {
      authority: 'routine',
      input: idInput,
      plan(input, actor) {
        const before = own(input.id, actor)
        return {
          target: target(before),
          text: { key: 'view.deleted', params: { name: before.name } },
          apply: () => new Changes(domain).removing(VIEW_KIND, ACCESS.view, before).apply(null),
          inverse: () => ({
            action: 'createView',
            input: {
              id: before.id, name: before.name, owner: before.owner, rev: before.rev + 2, labels: before.filter.labels,
              ...before.filter.project === undefined ? {} : { project: before.filter.project },
              ...before.layout === undefined ? {} : { layout: before.layout },
              ...before.group === undefined ? {} : { group: before.group },
              ...before.filters === undefined ? {} : { filters: before.filters },
              ...before.q === undefined ? {} : { q: before.q },
            },
          }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof idInput>, null>),
  ]
  return () => { for (const dispose of disposers) dispose() }
}

/**
 * Register the `block` kind and its actions.
 * @param workspace - the domain to register with.
 * @param domain - the open work domain.
 * @returns one disposer.
 */
export function registerBlocks(workspace: WorkspaceDomainService, domain: WorkDomain): () => void {
  const own = (blockId: string, actor: WorkspaceActor): BlockRecord => ownRow(domain, ACCESS.block, blockId, actor, 'block.not-found')
  const target = (block: BlockRecord) => ({ kind: BLOCK_ENTITY_KIND, id: EntityId(block.id), label: block.title })
  const projectOf = (taskId: string | undefined, actor: WorkspaceActor): string | undefined =>
    taskId === undefined ? undefined : ownRow(domain, ACCESS.task, taskId, actor, 'task.not-found').project
  const disposers = [
    workspace.registerKind(BLOCK_ENTITY_KIND, adapterOf(domain, ACCESS.block)),
    workspace.registerAction('createBlock', {
      authority: 'routine',
      input: blockCreate,
      plan(input, actor) {
        if (input.to <= input.from) throw new WorkspaceActionInvalid({ key: 'block.range' })
        const blockId = input.id ?? opaqueId('b')
        if (domain.table('block').get(blockId) !== undefined) throw new WorkspaceActionInvalid({ key: 'block.exists' })
        const project = projectOf(input.task, actor)
        const block: BlockRecord = {
          id: blockId, spaceId: actor.spaceId, title: input.title, day: input.day, from: input.from, to: input.to,
          who: input.who === undefined ? actor.id : input.who, kind: input.kind ?? 'focus', by: actor.id, rev: input.rev ?? 1,
          ...input.task === undefined ? {} : { task: input.task },
          ...project === undefined ? {} : { project },
          ...input.repeat === undefined ? {} : { repeat: input.repeat },
        }
        return {
          target: target(block),
          text: { key: 'block.created', params: { title: input.title } },
          apply: () => new Changes(domain).put(BLOCK_ENTITY_KIND, ACCESS.block, undefined, block).apply(blockId),
          inverse: () => ({ action: 'deleteBlock', input: { id: blockId } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof blockCreate>, string>),
    workspace.registerAction('updateBlock', {
      authority: 'routine',
      input: blockUpdate,
      plan(input, actor) {
        const before = own(input.id, actor)
        const after = { ...applyPatch(before, input.patch, ['who']), rev: before.rev + 1 }
        if (after.to <= after.from) throw new WorkspaceActionInvalid({ key: 'block.range' })
        const project = input.patch.task === undefined ? after.project : projectOf(input.patch.task ?? undefined, actor)
        const { project: _project, ...bare } = after
        const next: BlockRecord = project === undefined ? bare : { ...bare, project }
        return {
          target: target(before),
          text: { key: 'block.updated', params: { title: before.title } },
          apply: () => new Changes(domain).put(BLOCK_ENTITY_KIND, ACCESS.block, before, next).apply(null),
          inverse: () => ({ action: 'updateBlock', input: { id: before.id, patch: undoPatch(before, input.patch) } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof blockUpdate>, null>),
    workspace.registerAction('deleteBlock', {
      authority: 'routine',
      input: idInput,
      plan(input, actor) {
        const before = own(input.id, actor)
        return {
          target: target(before),
          text: { key: 'block.deleted', params: { title: before.title } },
          apply: () => new Changes(domain).removing(BLOCK_ENTITY_KIND, ACCESS.block, before).apply(null),
          inverse: () => ({
            action: 'createBlock',
            input: {
              id: before.id, title: before.title, day: before.day, from: before.from, to: before.to, who: before.who,
              kind: before.kind, rev: before.rev + 2,
              ...before.task === undefined ? {} : { task: before.task },
              ...before.repeat === undefined ? {} : { repeat: before.repeat },
            },
          }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof idInput>, null>),
  ]
  return () => { for (const dispose of disposers) dispose() }
}
