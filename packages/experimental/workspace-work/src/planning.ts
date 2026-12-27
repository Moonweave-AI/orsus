/**
 * The `milestone`, `view`, and `block` kinds and their actions.
 * @module @moonweaveai/orsus-experimental-workspace-work/planning
 */

import {
  EntityId, WorkspaceActionInvalid,
  type EntitySummary, type KindDescriptor, type WorkspaceActor, type WorkspaceDomainService, type WorkspaceEntity,
} from '@moonweaveai/orsus-experimental-workspace-domain'
import { scopedTable } from '@moonweaveai/orsus-storage-domain'
import { ACCESS, Changes, adapterOf, applyPatch, ownRow, resolveKindRef, spaceRows, toJson, undoPatch, type WorkDomain } from './kernel.ts'
import { freshId, opaqueId, slug } from './ids.ts'
import type { AutomationsServicePort } from './automations.ts'
import { cleanHumanTitle, isOpaqueId, parseUuidPrefixedTitle, type ResolveRunTitlePort } from './runs.ts'
import { BLOCK_KIND, BLOCK_REPEAT, BLOCK_STATE, VIEW_LAYOUT, type BlockRecord, type MilestoneRecord, type TaskRecord, type ViewRecord } from './schema.ts'
import { signedTask } from './tasks.ts'

/** Kind name of a milestone. */
export const MILESTONE_KIND = 'milestone'
/** Kind name of a saved view. */
export const VIEW_KIND = 'view'
/** Kind name of a calendar block. */
export const BLOCK_ENTITY_KIND = 'block'

function summarizeMilestone(entity: WorkspaceEntity): EntitySummary {
  const title = typeof entity['title'] === 'string' && entity['title'].trim() !== ''
    ? entity['title'].trim()
    : 'Untitled milestone'
  return {
    title,
    icon: MILESTONE_KIND,
    href: `orsus://${MILESTONE_KIND}/${String(entity.id)}`,
  }
}

function summarizeView(entity: WorkspaceEntity): EntitySummary {
  const title = typeof entity['name'] === 'string' && entity['name'].trim() !== ''
    ? entity['name'].trim()
    : 'Saved view'
  const layout = typeof entity['layout'] === 'string' ? entity['layout'] : undefined
  return {
    title,
    ...(layout === undefined ? {} : { badge: layout }),
    icon: VIEW_KIND,
    href: `orsus://${VIEW_KIND}/${String(entity.id)}`,
  }
}

function blockStateTone(state: unknown): EntitySummary['statusTone'] {
  if (state === 'done') return 'success'
  if (state === 'running') return 'info'
  if (state === 'canceled' || state === 'planned') return 'neutral'
  return undefined
}

function summarizeBlock(entity: WorkspaceEntity): EntitySummary {
  const title = typeof entity['title'] === 'string' && entity['title'].trim() !== ''
    ? entity['title'].trim()
    : 'Time block'
  const kind = typeof entity['kind'] === 'string' ? entity['kind'] : undefined
  const state = typeof entity['state'] === 'string' ? entity['state'] : undefined
  const statusTone = blockStateTone(state)
  return {
    title,
    ...(state === undefined ? {} : { subtitle: state }),
    ...(kind === undefined ? {} : { badge: kind }),
    icon: BLOCK_ENTITY_KIND,
    ...(statusTone === undefined ? {} : { statusTone }),
    href: `orsus://${BLOCK_ENTITY_KIND}/${String(entity.id)}`,
  }
}

/**
 * Register the `milestone` kind and its actions.
 * @param workspace - the domain to register with.
 * @param domain - the open work domain.
 * @returns one disposer.
 */
export function registerMilestones(workspace: WorkspaceDomainService, domain: WorkDomain): () => void {
  const sk = workspace.schemaKit
  const idStr = sk.string({ min: 1, max: 120 })
  const milestoneIdField = sk.entityRef(MILESTONE_KIND, { aliases: ['milestoneId'] })
  const titleField = sk.string({ trim: true, min: 1, max: 120, aliases: ['name'] })
  const atField = sk.utcDay({ aliases: ['due', 'date'] })

  const milestoneCreate = sk.object({
    project: sk.entityRef('project', { aliases: ['projectId'] }),
    title: titleField,
    at: atField,
    id: sk.optional(idStr),
    rev: sk.optional(sk.number({ int: true, min: 1 })),
    tasks: sk.optional(sk.array(sk.entityRef('task'))),
  }, { description: 'Create a dated project milestone.' })

  const milestoneUpdate = sk.patchEnvelope(
    { id: milestoneIdField },
    {
      title: sk.optional(titleField),
      at: sk.optional(atField),
    },
    { description: 'Update a milestone title or date.' },
  )

  const milestoneIdInput = sk.object({ id: milestoneIdField })
  const milestoneLock = (input: { readonly id: string }, actor: WorkspaceActor) => [`milestone:${actor.spaceId}:${input.id}`]

  const descriptor: KindDescriptor = {
    summary: 'Dated project milestone grouping tasks.',
    searchableFields: ['title', 'project'],
    summarize: summarizeMilestone,
    resolveRef: (query, actor) => resolveKindRef(
      spaceRows(domain, ACCESS.milestone, actor),
      MILESTONE_KIND,
      query,
      row => row.title,
      summarizeMilestone,
    ),
  }

  const own = (milestoneId: string, actor: WorkspaceActor): MilestoneRecord => ownRow(domain, ACCESS.milestone, milestoneId, actor, 'milestone.not-found')
  const target = (milestone: MilestoneRecord) => ({ kind: MILESTONE_KIND, id: EntityId(milestone.id), label: milestone.title })
  const disposers = [
    workspace.registerKind(MILESTONE_KIND, adapterOf(domain, ACCESS.milestone, () => true, descriptor)),
    workspace.registerAction('createMilestone', {
      authority: 'routine',
      kind: MILESTONE_KIND,
      area: 'work',
      summary: 'Create a dated milestone in a project.',
      input: milestoneCreate,
      plan(input, actor) {
        ownRow(domain, ACCESS.project, input.project, actor, 'project.not-found')
        const milestoneId = input.id ?? opaqueId('m')
        if (scopedTable(domain.table('milestone'), actor.spaceId).get(milestoneId) !== undefined) throw new WorkspaceActionInvalid({ key: 'milestone.exists' })
        const milestone: MilestoneRecord = {
          id: milestoneId, spaceId: actor.spaceId, project: input.project, title: input.title, at: input.at, rev: input.rev ?? 1,
        }
        return {
          target: target(milestone),
          text: { key: 'milestone.created', params: { title: input.title } },
          apply: () => {
            const changes = new Changes(domain).put(MILESTONE_KIND, ACCESS.milestone, undefined, milestone)
            for (const task of spaceRows(domain, ACCESS.task, actor)) {
              if (input.tasks?.includes(task.id) === true) changes.put('task', ACCESS.task, task, signedTask({ ...task, milestone: milestoneId, rev: task.rev + 1 }, actor))
            }
            return changes.apply(milestoneId)
          },
          inverse: () => ({ action: 'deleteMilestone', input: { id: milestoneId } }),
        }
      },
    }),
    workspace.registerAction('updateMilestone', {
      authority: 'routine',
      kind: MILESTONE_KIND,
      area: 'work',
      summary: 'Update fields on a milestone.',
      lockKeys: milestoneLock,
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
    }),
    workspace.registerAction('deleteMilestone', {
      authority: 'routine',
      kind: MILESTONE_KIND,
      area: 'work',
      summary: 'Delete a milestone and clear it from tasks.',
      lockKeys: milestoneLock,
      input: milestoneIdInput,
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
              changes.put('task', ACCESS.task, task, signedTask({ ...rest, rev: task.rev + 1 }, actor))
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
    }),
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
  const sk = workspace.schemaKit
  const idStr = sk.string({ min: 1, max: 120 })
  const viewIdField = sk.entityRef(VIEW_KIND, { aliases: ['viewId'] })
  const nameField = sk.string({ trim: true, min: 1, max: 120, aliases: ['title'] })
  const viewSharedFields = {
    layout: sk.optional(sk.enum(VIEW_LAYOUT)),
    group: sk.optional(sk.string({ max: 40 })),
    filters: sk.optional(sk.record(sk.array(sk.string()))),
    q: sk.optional(sk.string({ max: 200 })),
  }

  const viewCreate = sk.object({
    name: nameField,
    labels: sk.optional(sk.array(idStr)),
    project: sk.optional(sk.entityRef('project', { aliases: ['projectId'] })),
    id: sk.optional(idStr),
    owner: sk.optional(idStr),
    rev: sk.optional(sk.number({ int: true, min: 1 })),
    ...viewSharedFields,
  }, { description: 'Save a new task list/board/timeline/calendar view.' })

  const viewRename = sk.object({
    id: viewIdField,
    name: nameField,
  }, { description: 'Rename a saved view.' })

  const viewUpdate = sk.patchEnvelope(
    { id: viewIdField },
    {
      ...viewSharedFields,
      labels: sk.optional(sk.array(idStr)),
      project: sk.optional(sk.nullable(sk.entityRef('project', { aliases: ['projectId'] }))),
      assignee: sk.optional(sk.nullable(sk.entityRef(undefined, { aliases: ['assigneeId'] }))),
    },
    { description: 'Update filters or layout of a saved view.' },
  )

  const viewIdInput = sk.object({ id: viewIdField })
  const viewLock = (input: { readonly id: string }, actor: WorkspaceActor) => [`view:${actor.spaceId}:${input.id}`]

  const descriptor: KindDescriptor = {
    summary: 'Saved task filter and layout view.',
    searchableFields: ['name', 'layout', 'q'],
    summarize: summarizeView,
  }

  const own = (viewId: string, actor: WorkspaceActor): ViewRecord => ownRow(domain, ACCESS.view, viewId, actor, 'view.not-found')
  const target = (view: ViewRecord) => ({ kind: VIEW_KIND, id: EntityId(view.id), label: view.name })
  const disposers = [
    workspace.registerKind(VIEW_KIND, adapterOf(domain, ACCESS.view, () => true, descriptor)),
    workspace.registerAction('createView', {
      authority: 'routine',
      kind: VIEW_KIND,
      area: 'work',
      aliases: ['saveView'],
      summary: 'Create a saved task view.',
      input: viewCreate,
      plan(input, actor) {
        const viewTable = scopedTable(domain.table('view'), actor.spaceId)
        const viewId = input.id ?? freshId(`v-${slug(input.name)}`, taken => viewTable.get(taken) !== undefined)
        if (viewTable.get(viewId) !== undefined) throw new WorkspaceActionInvalid({ key: 'view.exists' })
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
    }),
    workspace.registerAction('renameView', {
      authority: 'routine',
      kind: VIEW_KIND,
      area: 'work',
      summary: 'Rename a saved view.',
      lockKeys: viewLock,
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
    }),
    workspace.registerAction('updateView', {
      authority: 'routine',
      kind: VIEW_KIND,
      area: 'work',
      summary: 'Update filters or layout on a saved view.',
      lockKeys: viewLock,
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
    }),
    workspace.registerAction('deleteView', {
      authority: 'routine',
      kind: VIEW_KIND,
      area: 'work',
      summary: 'Delete a saved view.',
      lockKeys: viewLock,
      input: viewIdInput,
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
    }),
  ]
  return () => { for (const dispose of disposers) dispose() }
}

function sanitizeBlockTitle(
  spaceId: string,
  rawTitle: string,
  kind: BlockRecord['kind'],
  who: string | null | undefined,
  task: TaskRecord | undefined,
  sessionId: string | undefined,
  resolveRunTitle?: ResolveRunTitlePort,
  linkedFallbackTitle?: string,
): string {
  const clean = cleanHumanTitle(rawTitle)
  if (clean !== undefined) return clean
  const agentId = who ?? ''
  const resolved = resolveRunTitle?.(spaceId, agentId, task, sessionId, rawTitle)
  const cleanLinked = cleanHumanTitle(linkedFallbackTitle)
  if (resolved !== undefined && resolved.trim() !== '' && !isOpaqueId(resolved) && parseUuidPrefixedTitle(resolved) === undefined) {
    const trimmed = resolved.trim()
    const isGeneric = trimmed.toLowerCase() === 'run' || trimmed.toLowerCase().endsWith(': run')
    if (!isGeneric || cleanLinked === undefined) return trimmed
  }
  if (cleanLinked !== undefined) return cleanLinked
  const prefixed = parseUuidPrefixedTitle(rawTitle)
  if (prefixed !== undefined && prefixed.rest !== '' && !isOpaqueId(prefixed.rest) && prefixed.rest.toLowerCase() !== 'run') {
    return task !== undefined ? `${task.id}: ${task.title}` : prefixed.rest
  }
  if (task !== undefined) return `${task.id}: ${task.title}`
  const displayWho = agentId.trim() !== '' && !isOpaqueId(agentId) ? agentId.trim() : undefined
  if (kind === 'run') return `${displayWho ?? 'Agent'}: run`
  return displayWho === undefined ? 'Time block' : `${displayWho}: block`
}

function linkedRunMeta(
  domain: WorkDomain,
  spaceId: string,
  runId: string | undefined,
  getAutomations?: () => AutomationsServicePort | undefined,
): {
  readonly title?: string | undefined
  readonly session?: string | undefined
  readonly task?: TaskRecord | undefined
  readonly owner?: string | undefined
} {
  if (runId === undefined) return {}
  const linkedRun = ACCESS.run.get(domain, spaceId, runId)
  if (linkedRun !== undefined) {
    const task = linkedRun.task === undefined ? undefined : ACCESS.task.get(domain, spaceId, linkedRun.task)
    return { title: linkedRun.title, session: linkedRun.session, task, owner: linkedRun.agent }
  }
  const linkedRule = getAutomations?.()?.get(runId)
  if (linkedRule !== undefined) {
    return { title: linkedRule.name, owner: linkedRule.authorizer }
  }
  return {}
}

/**
 * Register the `block` kind and its actions.
 * @param workspace - the domain to register with.
 * @param domain - the open work domain.
 * @param resolveRunTitle - optional host port resolving human-readable titles for opaque or UUID-prefixed inputs.
 * @param getAutomations - optional resolver returning the mounted `ctx.automations` service for linked rule metadata.
 * @returns one disposer.
 */
export function registerBlocks(
  workspace: WorkspaceDomainService,
  domain: WorkDomain,
  resolveRunTitle?: ResolveRunTitlePort,
  getAutomations?: () => AutomationsServicePort | undefined,
): () => void {
  const sk = workspace.schemaKit
  const idStr = sk.string({ min: 1, max: 120 })
  const blockIdField = sk.entityRef(BLOCK_ENTITY_KIND, { aliases: ['blockId'] })
  const titleField = sk.string({ trim: true, min: 1, max: 200, aliases: ['name'] })
  const dayField = sk.utcDay({ aliases: ['date'] })
  const hourField = sk.number({ min: 0, max: 24 })

  const blockCreate = sk.object({
    title: titleField,
    day: dayField,
    from: hourField,
    to: hourField,
    who: sk.optional(sk.nullable(idStr)),
    kind: sk.optional(sk.enum(BLOCK_KIND)),
    state: sk.optional(sk.enum(BLOCK_STATE)),
    task: sk.optional(sk.nullable(sk.entityRef('task', { aliases: ['taskId'] }))),
    run: sk.optional(sk.nullable(sk.entityRef('run', { aliases: ['runId'] }))),
    session: sk.optional(sk.nullable(sk.string({ min: 1, max: 120, aliases: ['sessionId'] }))),
    repeat: sk.optional(sk.nullable(sk.enum(BLOCK_REPEAT))),
    id: sk.optional(idStr),
    rev: sk.optional(sk.number({ int: true, min: 1 })),
  }, { description: 'Create a calendar time block.' })

  const blockUpdate = sk.patchEnvelope(
    { id: blockIdField },
    {
      title: sk.optional(titleField),
      day: sk.optional(dayField),
      from: sk.optional(hourField),
      to: sk.optional(hourField),
      who: sk.optional(sk.nullable(idStr)),
      task: sk.optional(sk.nullable(sk.entityRef('task', { aliases: ['taskId'] }))),
      kind: sk.optional(sk.enum(BLOCK_KIND)),
      state: sk.optional(sk.nullable(sk.enum(BLOCK_STATE))),
      run: sk.optional(sk.nullable(sk.entityRef('run', { aliases: ['runId'] }))),
      session: sk.optional(sk.nullable(sk.string({ min: 1, max: 120, aliases: ['sessionId'] }))),
      repeat: sk.optional(sk.nullable(sk.enum(BLOCK_REPEAT))),
    },
    { description: 'Update fields on a calendar time block.' },
  )

  const blockMove = sk.object({
    id: blockIdField,
    day: dayField,
    from: sk.optional(hourField),
    to: sk.optional(hourField),
  }, { description: 'Move a calendar time block to another day or time range.' })

  const blockIdInput = sk.object({ id: blockIdField })
  const blockLock = (input: { readonly id: string }, actor: WorkspaceActor) => [`block:${actor.spaceId}:${input.id}`]

  const descriptor: KindDescriptor = {
    summary: 'Calendar time block for focus work, meetings, or agent runs.',
    searchableFields: ['title', 'kind', 'state', 'task', 'project'],
    summarize: summarizeBlock,
  }

  const own = (blockId: string, actor: WorkspaceActor): BlockRecord => ownRow(domain, ACCESS.block, blockId, actor, 'block.not-found')
  const target = (block: BlockRecord) => ({ kind: BLOCK_ENTITY_KIND, id: EntityId(block.id), label: block.title })
  const taskOf = (taskId: string | undefined, actor: WorkspaceActor): TaskRecord | undefined =>
    taskId === undefined ? undefined : ownRow(domain, ACCESS.task, taskId, actor, 'task.not-found')

  const disposers = [
    workspace.registerKind(BLOCK_ENTITY_KIND, adapterOf(domain, ACCESS.block, () => true, descriptor)),
    workspace.registerAction('createBlock', {
      authority: 'routine',
      kind: BLOCK_ENTITY_KIND,
      area: 'work',
      summary: 'Create a calendar time block.',
      input: blockCreate,
      plan(input, actor) {
        if (input.to <= input.from) throw new WorkspaceActionInvalid({ key: 'block.range' })
        const blockId = input.id ?? opaqueId('b')
        if (scopedTable(domain.table('block'), actor.spaceId).get(blockId) !== undefined) throw new WorkspaceActionInvalid({ key: 'block.exists' })
        const task = input.task ?? undefined
        const run = input.run ?? undefined
        const session = input.session ?? undefined
        const repeat = input.repeat ?? undefined
        const taskRow = taskOf(task, actor)
        const linked = linkedRunMeta(domain, actor.spaceId, run, getAutomations)
        const effectiveTask = taskRow ?? linked.task
        const effectiveSession = session ?? linked.session
        const project = effectiveTask?.project
        const who = input.who === undefined ? actor.id : input.who
        const kind = input.kind ?? 'focus'
        const blockTitle = sanitizeBlockTitle(
          actor.spaceId,
          input.title,
          kind,
          who ?? linked.owner,
          effectiveTask,
          effectiveSession,
          resolveRunTitle,
          linked.title,
        )
        const forMember = actor.kind === 'agent'
          ? (actor.forMember !== undefined && actor.forMember !== actor.id ? actor.forMember : undefined)
          : (actor.agentAuthored === true ? actor.forMember : undefined)
        const block: BlockRecord = {
          id: blockId, spaceId: actor.spaceId, title: blockTitle, day: input.day, from: input.from, to: input.to,
          who, kind, by: actor.id, rev: input.rev ?? 1,
          ...(actor.agentAuthored === true ? { byAgent: true } : {}),
          ...(forMember === undefined ? {} : { forMember }),
          ...input.state === undefined ? {} : { state: input.state },
          ...task === undefined ? {} : { task },
          ...project === undefined ? {} : { project },
          ...run === undefined ? {} : { run },
          ...session === undefined ? {} : { session },
          ...repeat === undefined ? {} : { repeat },
        }
        return {
          target: target(block),
          text: { key: 'block.created', params: { title: blockTitle } },
          apply: () => new Changes(domain).put(BLOCK_ENTITY_KIND, ACCESS.block, undefined, block).apply(blockId),
          inverse: () => ({ action: 'deleteBlock', input: { id: blockId } }),
        }
      },
    }),
    workspace.registerAction('updateBlock', {
      authority: 'routine',
      kind: BLOCK_ENTITY_KIND,
      area: 'work',
      summary: 'Update fields on a calendar time block.',
      lockKeys: blockLock,
      input: blockUpdate,
      plan(input, actor) {
        const before = own(input.id, actor)
        const nextTaskId = input.patch.task === undefined ? before.task : input.patch.task ?? undefined
        const taskRow = input.patch.task === undefined
          ? (before.task === undefined ? undefined : ACCESS.task.get(domain, actor.spaceId, before.task))
          : taskOf(nextTaskId, actor)
        const nextWho = input.patch.who === undefined ? before.who : input.patch.who
        const nextKind = input.patch.kind ?? before.kind
        const nextRun = input.patch.run === undefined ? before.run : input.patch.run ?? undefined
        const linked = linkedRunMeta(domain, actor.spaceId, nextRun, getAutomations)
        const nextSession = (input.patch.session === undefined ? before.session : input.patch.session ?? undefined) ?? linked.session
        const patch = input.patch.title === undefined
          ? input.patch
          : {
            ...input.patch,
            title: sanitizeBlockTitle(
              actor.spaceId,
              input.patch.title,
              nextKind,
              nextWho ?? linked.owner,
              taskRow ?? linked.task,
              nextSession,
              resolveRunTitle,
              linked.title,
            ),
          }
        const after = { ...applyPatch(before, patch, ['who']), rev: before.rev + 1 }
        if (after.to <= after.from) throw new WorkspaceActionInvalid({ key: 'block.range' })
        const project = input.patch.task === undefined ? after.project : taskRow?.project
        const { project: _project, ...bare } = after
        const next: BlockRecord = project === undefined ? bare : { ...bare, project }
        return {
          target: target(before),
          text: { key: 'block.updated', params: { title: next.title } },
          apply: () => new Changes(domain).put(BLOCK_ENTITY_KIND, ACCESS.block, before, next).apply(null),
          inverse: () => ({ action: 'updateBlock', input: { id: before.id, patch: undoPatch(before, patch) } }),
        }
      },
    }),
    workspace.registerAction('moveBlock', {
      authority: 'routine',
      kind: BLOCK_ENTITY_KIND,
      area: 'work',
      summary: 'Move a calendar time block to another day or time range.',
      lockKeys: blockLock,
      input: blockMove,
      plan(input, actor) {
        const before = own(input.id, actor)
        const duration = before.to - before.from
        const nextFrom = input.from ?? before.from
        const nextTo = input.to ?? (input.from === undefined ? before.to : Math.min(24, nextFrom + duration))
        if (nextTo <= nextFrom) throw new WorkspaceActionInvalid({ key: 'block.range' })
        const next: BlockRecord = { ...before, day: input.day, from: nextFrom, to: nextTo, rev: before.rev + 1 }
        return {
          target: target(before),
          text: { key: 'block.updated', params: { title: before.title } },
          apply: () => new Changes(domain).put(BLOCK_ENTITY_KIND, ACCESS.block, before, next).apply(null),
          inverse: () => ({ action: 'moveBlock', input: { id: before.id, day: before.day, from: before.from, to: before.to } }),
        }
      },
    }),
    workspace.registerAction('deleteBlock', {
      authority: 'routine',
      kind: BLOCK_ENTITY_KIND,
      area: 'work',
      summary: 'Delete a calendar time block.',
      lockKeys: blockLock,
      input: blockIdInput,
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
              ...before.state === undefined ? {} : { state: before.state },
              ...before.task === undefined ? {} : { task: before.task },
              ...before.run === undefined ? {} : { run: before.run },
              ...before.session === undefined ? {} : { session: before.session },
              ...before.repeat === undefined ? {} : { repeat: before.repeat },
            },
          }),
        }
      },
    }),
  ]
  return () => { for (const dispose of disposers) dispose() }
}
