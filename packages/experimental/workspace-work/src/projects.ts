/**
 * The `project` kind and its actions: create, rename, update, archive, delete with cascade, restore, and purge.
 * @module @moonweaveai/orsus-experimental-workspace-work/projects
 */

import {
  EntityId, WorkspaceActionInvalid, WorkspaceKindUnknown,
  type Binding, type EntityFilter, type EntityPage, type EntitySummary, type KindAdapter, type KindDescriptor,
  type WorkspaceActor, type WorkspaceDomainService, type WorkspaceEntity,
} from '@moonweaveai/orsus-experimental-workspace-domain'
import { scopedTable } from '@moonweaveai/orsus-storage-domain'
import { ACCESS, Changes, applyPatch, entityOf, isActiveWorkTask, ownRow, resolveKindRef, spaceRows, undoPatch, type WorkDomain } from './kernel.ts'
import { freshId, slug } from './ids.ts'
import {
  AutomationCompensationError, compensateAutomationEnabled,
  type AutomationToggleEntry, type AutomationsServicePort,
} from './automations.ts'
import { PROJECT_HEALTH, type ProjectRecord } from './schema.ts'

/** Kind name of a project. */
export const PROJECT_KIND = 'project'

/** Active and completed task counts computed for a project via {@link isActiveWorkTask}. */
export interface ProjectTaskCounts {
  readonly total: number
  readonly done: number
}

/** Minimal objective record fields used for bi-directional goal <-> project sync. */
export interface ObjectiveSyncRecord {
  readonly id: string
  readonly spaceId?: string | undefined
  readonly title?: string | undefined
  readonly projects?: readonly string[] | undefined
  readonly trashedAt?: number | undefined
}

/** Change emitted when an objective is created, updated, or removed. */
export type ObjectiveSyncChange =
  | { readonly type: 'created'; readonly objective: ObjectiveSyncRecord }
  | { readonly type: 'updated'; readonly before: ObjectiveSyncRecord; readonly after: ObjectiveSyncRecord }
  | { readonly type: 'removed'; readonly objective: ObjectiveSyncRecord }

/** Structural port to `ctx.objectives` for bi-directional goal <-> project linking. */
export interface ObjectivesSyncPort {
  objective?(id: string): ObjectiveSyncRecord | undefined
  objectives?(spaceId?: string): readonly ObjectiveSyncRecord[]
  linkProject?(id: string, projectId: string): Promise<unknown>
  unlinkProject?(id: string, projectId: string): Promise<unknown>
  updateObjective?(id: string, patch: { readonly projects?: readonly string[] }): Promise<unknown>
  onChange?(listener: (change: ObjectiveSyncChange) => void): () => void
}

/**
 * Compute active and completed task counts for one project using {@link isActiveWorkTask}.
 * @param domain - open work storage domain.
 * @param spaceId - Space owning the project and its tasks.
 * @param projectId - logical project id.
 * @returns active task count (`total`) and active completed task count (`done`).
 */
export function projectTaskCounts(domain: WorkDomain, spaceId: string, projectId: string): ProjectTaskCounts {
  let total = 0
  let done = 0
  for (const task of ACCESS.task.values(domain, spaceId)) {
    if (task.spaceId !== spaceId || task.project !== projectId || !isActiveWorkTask(task)) continue
    total += 1
    if (task.status === 'done') done += 1
  }
  return { total, done }
}

/** Default tint of a new project, as the lab picks it. */
const DEFAULT_HUE = 'var(--dsw-cat-violet)'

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
  objectives?: ObjectivesSyncPort,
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
  if (objectives?.objective !== undefined) {
    const found = objectives.objective(trimmed)
    return found !== undefined && found.spaceId === actor.spaceId && found.trashedAt === undefined ? trimmed : undefined
  }
  return !/\s/u.test(trimmed) ? trimmed : undefined
}

function validateGoalReference(
  workspace: WorkspaceDomainService,
  goalId: string,
  actor: WorkspaceActor,
  objectives?: ObjectivesSyncPort,
): { readonly hasGoalKind: boolean } {
  const hasGoalKind = queryGoals(workspace, { limit: 0 }, actor) !== undefined
  if (hasGoalKind) {
    if (workspace.get('goal', EntityId(goalId), actor) === undefined) {
      throw new WorkspaceActionInvalid({ key: 'goal.not-found' })
    }
    return { hasGoalKind: true }
  }
  if (objectives?.objective !== undefined) {
    const found = objectives.objective(goalId)
    if (found === undefined || found.spaceId !== actor.spaceId || found.trashedAt !== undefined) {
      throw new WorkspaceActionInvalid({ key: 'goal.not-found' })
    }
  }
  return { hasGoalKind: false }
}

async function syncGoalProjectLink(
  workspace: WorkspaceDomainService,
  objectives: ObjectivesSyncPort | undefined,
  goalId: string,
  projectId: string,
  unlink: boolean,
  actor: WorkspaceActor,
  hasGoalKind: boolean,
): Promise<void> {
  if (hasGoalKind && workspace.listActions().includes('linkProject')) {
    await workspace.act('linkProject', { goal: goalId, project: projectId, ...(unlink ? { unlink: true } : {}) }, actor)
    return
  }
  if (unlink && typeof objectives?.unlinkProject === 'function') {
    await objectives.unlinkProject(goalId, projectId)
    return
  }
  if (!unlink && typeof objectives?.linkProject === 'function') {
    await objectives.linkProject(goalId, projectId)
    return
  }
  if (objectives?.objective === undefined || objectives.updateObjective === undefined) return
  const current = objectives.objective(goalId)
  if (current === undefined || current.spaceId !== actor.spaceId) return
  const existing = current.projects ?? []
  const next = unlink
    ? existing.filter(id => id !== projectId)
    : [...new Set([...existing, projectId])]
  if (next.length === existing.length && next.every((id, index) => id === existing[index])) return
  await objectives.updateObjective(goalId, { projects: next })
}

/**
 * Reconcile persisted `objective.projects -> project.goalId` links across existing projects on startup.
 * Idempotent: projects whose `goalId` already matches their owning objective are skipped without writing.
 * @param workspace - workspace domain service announcing entity patches.
 * @param domain - open work storage domain.
 * @param objectives - objectives service port to read existing objective->project links from.
 * @returns number of Project records updated.
 */
export async function reconcileProjectGoalLinks(
  workspace: WorkspaceDomainService,
  domain: WorkDomain,
  objectives: ObjectivesSyncPort | undefined,
): Promise<number> {
  if (typeof objectives?.objectives !== 'function') return 0
  const allObjectives = objectives.objectives()
  const bySpace = new Map<string, { readonly before: ProjectRecord; readonly after: ProjectRecord }[]>()
  const seenProjects = new Set<string>()
  const allProjects = [...domain.table('project').entries()].map(([, row]) => row)
  for (const objective of allObjectives) {
    if (objective.trashedAt !== undefined) continue
    const explicitSpace = objective.spaceId?.trim()
    for (const projectId of objective.projects ?? []) {
      const candidates = explicitSpace !== undefined && explicitSpace !== ''
        ? [ACCESS.project.get(domain, explicitSpace, projectId)]
          .filter((row): row is ProjectRecord => row !== undefined && row.spaceId === explicitSpace)
        : allProjects.filter(row => row.id === projectId)
      for (const before of candidates) {
        if (before.status === 'trashed') continue
        const key = `${before.spaceId}\0${before.id}`
        if (seenProjects.has(key)) continue
        seenProjects.add(key)
        if (before.goalId === objective.id) continue
        const after: ProjectRecord = { ...before, goalId: objective.id, rev: before.rev + 1 }
        const list = bySpace.get(before.spaceId) ?? []
        list.push({ before, after })
        bySpace.set(before.spaceId, list)
      }
    }
  }
  let updated = 0
  for (const [spaceId, entries] of bySpace) {
    const changes = new Changes(domain)
    for (const entry of entries) {
      changes.put(PROJECT_KIND, ACCESS.project, entry.before, entry.after)
    }
    try {
      const outcome = await changes.apply(null)
      workspace.announce(spaceId, outcome.patches)
      updated += entries.length
    } catch (error: unknown) {
      if (!(error instanceof WorkspaceActionInvalid)) throw error
    }
  }
  return updated
}

function projectEntityOf(domain: WorkDomain, row: ProjectRecord): WorkspaceEntity {
  const counts = projectTaskCounts(domain, row.spaceId, row.id)
  return {
    ...entityOf(row),
    taskCount: counts.total,
    doneTaskCount: counts.done,
  }
}

function projectKindAdapter(domain: WorkDomain, descriptor: KindDescriptor): KindAdapter {
  const rows = (actor: WorkspaceActor): ProjectRecord[] =>
    ACCESS.project.values(domain, actor.spaceId).filter(row => row.spaceId === actor.spaceId)
  return {
    descriptor,
    list(filter: EntityFilter, actor: WorkspaceActor): EntityPage {
      const where = Object.entries(filter.where ?? {})
      const matching = rows(actor)
        .filter(row => where.every(([field, value]) => JSON.stringify((row as Record<string, unknown>)[field]) === JSON.stringify(value)))
        .toSorted((a, b) => a.id.localeCompare(b.id))
      const after = filter.cursor
      const rest = after === undefined ? matching : matching.filter(row => row.id > after)
      const page = rest.slice(0, filter.limit ?? rest.length)
      const last = page.at(-1)
      return {
        items: page.map(row => projectEntityOf(domain, row)),
        nextCursor: last !== undefined && page.length < rest.length ? last.id : null,
      }
    },
    get(id, actor) {
      const row = ACCESS.project.get(domain, actor.spaceId, id)
      return row !== undefined && row.spaceId === actor.spaceId ? projectEntityOf(domain, row) : undefined
    },
  }
}

/**
 * Synchronize `project.goalId` in `workspace-work` whenever an objective's `projects` array changes on `ctx.objectives`
 * (or an objective is trashed/removed), and announce updated `project` patches on `workspace`.
 * @param workspace - workspace domain service announcing entity patches.
 * @param domain - open work storage domain.
 * @param change - committed objective change from `ctx.objectives.onChange`.
 * @param objectives - optional objectives port used to unlink a project from any superseded previous goal.
 * @returns number of Project records updated.
 */
export async function syncProjectsFromObjectiveChange(
  workspace: WorkspaceDomainService,
  domain: WorkDomain,
  change: ObjectiveSyncChange,
  objectives?: ObjectivesSyncPort,
): Promise<number> {
  const objective = change.type === 'updated' ? change.after : change.objective
  const spaceId = change.type === 'updated' ? (change.after.spaceId ?? change.before.spaceId) : change.objective.spaceId
  if (typeof spaceId !== 'string' || spaceId.trim() === '') return 0

  const prevProjects = change.type === 'created'
    ? []
    : change.type === 'removed'
      ? (change.objective.projects ?? [])
      : change.before.trashedAt === undefined
        ? (change.before.projects ?? [])
        : []
  const nextProjects = change.type === 'removed'
    ? []
    : objective.trashedAt === undefined
      ? (objective.projects ?? [])
      : []

  const prevSet = new Set(prevProjects)
  const nextSet = new Set(nextProjects)
  const added = nextProjects.filter(projectId => !prevSet.has(projectId))
  const removed = prevProjects.filter(projectId => !nextSet.has(projectId))
  if (added.length === 0 && removed.length === 0) return 0

  const changes = new Changes(domain)
  const staleGoalUnlinks: { readonly goalId: string; readonly projectId: string }[] = []
  let count = 0

  for (const projectId of added) {
    const before = ACCESS.project.get(domain, spaceId, projectId)
    if (before === undefined || before.spaceId !== spaceId || before.goalId === objective.id) continue
    if (typeof before.goalId === 'string' && before.goalId !== objective.id) {
      staleGoalUnlinks.push({ goalId: before.goalId, projectId })
    }
    const after: ProjectRecord = { ...before, goalId: objective.id, rev: before.rev + 1 }
    changes.put(PROJECT_KIND, ACCESS.project, before, after)
    count += 1
  }

  for (const projectId of removed) {
    const before = ACCESS.project.get(domain, spaceId, projectId)
    if (before === undefined || before.spaceId !== spaceId || before.goalId !== objective.id) continue
    const after: ProjectRecord = { ...before, goalId: null, rev: before.rev + 1 }
    changes.put(PROJECT_KIND, ACCESS.project, before, after)
    count += 1
  }

  if (count === 0) return 0
  try {
    const outcome = await changes.apply(null)
    workspace.announce(spaceId, outcome.patches)
  } catch (error: unknown) {
    if (error instanceof WorkspaceActionInvalid) return 0
    throw error
  }

  if (objectives?.objective !== undefined && objectives.updateObjective !== undefined) {
    for (const stale of staleGoalUnlinks) {
      const priorGoal = objectives.objective(stale.goalId)
      if (priorGoal === undefined || priorGoal.spaceId !== spaceId || priorGoal.projects === undefined) continue
      const filtered = priorGoal.projects.filter(id => id !== stale.projectId)
      if (filtered.length !== priorGoal.projects.length) {
        await objectives.updateObjective(stale.goalId, { projects: filtered })
      }
    }
  }
  return count
}

function isRuleInActorSpace(
  rule: { readonly id: string; readonly scopePage: string },
  spaceId: string,
  resolveSpaceOfPage: ((pageId: string) => string | undefined) | undefined,
  scopedRuleIds: ReadonlySet<string>,
): boolean {
  if (rule.scopePage === spaceId) return true
  if (resolveSpaceOfPage !== undefined) return resolveSpaceOfPage(rule.scopePage) === spaceId
  return scopedRuleIds.has(rule.id)
}

/**
 * Register the `project` kind and its actions.
 * @param workspace - the domain to register with.
 * @param domain - the open work domain.
 * @param today - the current UTC day number.
 * @param getObjectives - optional resolver returning the mounted `ctx.objectives` service for bi-directional goal sync.
 * @param getAutomations - optional resolver returning the mounted `ctx.automations` service for linked rule bindings and pause/restore.
 * @param resolveSpaceOfPage - optional resolver returning the owning Space id for a page id so page-scoped rules stay Space-isolated.
 * @returns one disposer that removes every registration.
 */
export function registerProjects(
  workspace: WorkspaceDomainService,
  domain: WorkDomain,
  today: () => number,
  getObjectives?: () => ObjectivesSyncPort | undefined,
  getAutomations?: () => AutomationsServicePort | undefined,
  resolveSpaceOfPage?: (pageId: string) => string | undefined,
): () => void {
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
  const goalIdField = sk.entityRef('goal', { description: 'Linked goal id or orsus://goal/<id> URI.' })

  const createInput = sk.object({
    name: nameField,
    id: sk.optional(idStr),
    lead: sk.optional(sk.nullable(sk.entityRef(undefined, { aliases: ['leadId', 'owner'] }))),
    members: sk.optional(sk.array(idStr)),
    health: sk.optional(healthField),
    goalId: sk.optional(sk.nullable(goalIdField)),
    goal: sk.optional(sk.string({ max: 200, description: 'Optional goal label, or linked goal id/URI when goalId is omitted.' })),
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
      goal: sk.optional(sk.nullable(sk.string({ max: 200, description: 'Optional goal label, or linked goal id/URI when goalId is omitted.' }))),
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
    workspace.registerKind(PROJECT_KIND, projectKindAdapter(domain, descriptor)),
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
        const objectives = getObjectives?.()
        const aliasedGoalId = input.goalId === undefined && input.goal !== undefined
          ? resolveGoalAlias(workspace, input.goal, actor, objectives)
          : undefined
        const effectiveGoalId = input.goalId !== undefined ? input.goalId : aliasedGoalId
        const effectiveGoalLabel = aliasedGoalId !== undefined ? undefined : input.goal
        const validatedGoal = typeof effectiveGoalId === 'string'
          ? validateGoalReference(workspace, effectiveGoalId, actor, objectives)
          : undefined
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
          apply: async () => {
            const outcome = await new Changes(domain).put(PROJECT_KIND, ACCESS.project, undefined, project).apply(project.id)
            if (typeof effectiveGoalId === 'string') {
              await syncGoalProjectLink(
                workspace, objectives, effectiveGoalId, project.id, false, actor, validatedGoal?.hasGoalKind === true,
              )
            }
            return outcome
          },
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
        const objectives = getObjectives?.()
        const aliasedGoalId = input.patch.goalId === undefined && typeof input.patch.goal === 'string'
          ? resolveGoalAlias(workspace, input.patch.goal, actor, objectives)
          : undefined
        const effectivePatch = aliasedGoalId === undefined
          ? input.patch
          : (() => {
            const { goal: _goal, ...rest } = input.patch
            return { ...rest, goalId: aliasedGoalId }
          })()
        const hasGoalKind = effectivePatch.goalId !== undefined && queryGoals(workspace, { limit: 0 }, actor) !== undefined
        if (typeof effectivePatch.goalId === 'string') {
          validateGoalReference(workspace, effectivePatch.goalId, actor, objectives)
        }
        const after = { ...applyPatch(before, effectivePatch, ['lead', 'goalId']), rev: before.rev + 1 }
        const fields = Object.keys(effectivePatch)
        return {
          target: target(after),
          text: { key: 'project.updated', params: { name: after.name, fields: fields.join(', ') } },
          apply: async () => {
            const outcome = await patchOf(before, after).apply(null)
            const nextGoalId = effectivePatch.goalId
            if (nextGoalId !== undefined) {
              const linkedGoalIds = new Set<string>()
              if (typeof before.goalId === 'string') linkedGoalIds.add(before.goalId)
              if (hasGoalKind) {
                for (const goal of linkedGoalsOf(workspace, before.id, actor)) {
                  linkedGoalIds.add(String(goal.id))
                }
              }
              if (typeof objectives?.objectives === 'function') {
                for (const objective of objectives.objectives(actor.spaceId)) {
                  if (objective.trashedAt !== undefined) continue
                  if (objective.projects?.includes(before.id) === true) {
                    linkedGoalIds.add(objective.id)
                  }
                }
              }
              for (const existingGoalId of linkedGoalIds) {
                if (existingGoalId !== nextGoalId) {
                  await syncGoalProjectLink(workspace, objectives, existingGoalId, before.id, true, actor, hasGoalKind)
                }
              }
              if (typeof nextGoalId === 'string' && !linkedGoalIds.has(nextGoalId)) {
                await syncGoalProjectLink(workspace, objectives, nextGoalId, before.id, false, actor, hasGoalKind)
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
        const automationsService = getAutomations?.()
        const listedRules = automationsService?.list(actor.spaceId) ?? []
        const scopedRuleIds = new Set(listedRules.map(rule => rule.id))
        const linkedRules = listedRules.filter(
          rule => isRuleInActorSpace(rule, actor.spaceId, resolveSpaceOfPage, scopedRuleIds)
            && rule.project === before.id
            && rule.enabled,
        )
        const goals = linkedGoalsOf(workspace, before.id, actor)
        const bindings: Binding[] = [
          ...liveBlocks(domain, actor, block => block.project === before.id),
          ...linkedRules.map((rule) => {
            const isSchedule = rule.trigger['kind'] === 'schedule'
            const kind = isSchedule ? 'schedule' : 'automation'
            return { kind, id: EntityId(rule.id), label: rule.name, why: kind }
          }),
          ...goals.map(goal => ({ kind: 'goal', id: goal.id, label: goal.label, why: 'goal' })),
        ]
        return {
          target: target(before),
          text: { key: 'project.deleted', params: { name: before.name } },
          ask: { key: 'project.delete-ask', params: { name: before.name } },
          consequence: { key: 'project.delete-consequence', params: { tasks: tasks.length, bindings: bindings.length } },
          bindings,
          apply: async () => {
            const pausedRules: AutomationToggleEntry[] = []
            let outcome: Awaited<ReturnType<Changes['apply']>>
            try {
              if (automationsService !== undefined) {
                for (const rule of linkedRules) {
                  const updated = await automationsService.update(rule.id, { enabled: false }, { principal: actor.id }, rule.revision)
                  pausedRules.push({ id: rule.id, revision: updated.revision })
                }
              }
              const pausedAutomationIds = pausedRules.map(entry => entry.id)
              const trashedProject: ProjectRecord = pausedAutomationIds.length > 0
                ? { ...before, status: 'trashed', pausedAutomationIds, rev: before.rev + 1 }
                : { ...before, status: 'trashed', rev: before.rev + 1 }
              const changes = new Changes(domain).put(PROJECT_KIND, ACCESS.project, before, trashedProject)
              const now = Date.now()
              for (const task of tasks) {
                changes.put('task', ACCESS.task, task, { ...task, trashed: true, trashedWith: before.id, trashedAt: now, trashedBy: actor.id, lastBy: actor.id, rev: task.rev + 1 })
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
              outcome = await changes.apply(null)
            } catch (error: unknown) {
              if (automationsService !== undefined && pausedRules.length > 0) {
                const failedIds = await compensateAutomationEnabled(automationsService, pausedRules, true, actor.id)
                if (failedIds.length > 0) {
                  throw new AutomationCompensationError('deleteProject', failedIds, error)
                }
              }
              throw error
            }
            const objectives = getObjectives?.()
            const hasGoalKind = goals.length > 0
            for (const goal of goals) {
              await syncGoalProjectLink(workspace, objectives, goal.id, before.id, true, actor, hasGoalKind)
            }
            if (!hasGoalKind && typeof before.goalId === 'string') {
              await syncGoalProjectLink(workspace, objectives, before.goalId, before.id, true, actor, false)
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
          apply: async () => {
            const { pausedAutomationIds, ...restBefore } = before
            const automationsService = getAutomations?.()
            const hasPausedRules = pausedAutomationIds !== undefined && pausedAutomationIds.length > 0
            if (hasPausedRules && automationsService === undefined) {
              throw new WorkspaceActionInvalid({ key: 'automation.engine-unavailable' })
            }
            const restoredRules: AutomationToggleEntry[] = []
            try {
              if (automationsService !== undefined && hasPausedRules) {
                const scopedRuleIds = resolveSpaceOfPage === undefined
                  ? new Set(automationsService.list(actor.spaceId).map(rule => rule.id))
                  : new Set<string>()
                for (const ruleId of pausedAutomationIds) {
                  const live = automationsService.get(ruleId)
                  if (live === undefined) continue
                  if (!isRuleInActorSpace(live, actor.spaceId, resolveSpaceOfPage, scopedRuleIds)) {
                    throw new WorkspaceActionInvalid({
                      key: 'automation.invalid',
                      params: { detail: `Rule ${ruleId} does not belong to Space ${actor.spaceId}.` },
                    })
                  }
                  if (!live.enabled) {
                    const updated = await automationsService.update(ruleId, { enabled: true }, { principal: actor.id }, live.revision)
                    restoredRules.push({ id: ruleId, revision: updated.revision })
                  }
                }
              }
              const changes = new Changes(domain).put(PROJECT_KIND, ACCESS.project, before, { ...restBefore, status: 'active', rev: before.rev + 1 })
              for (const task of spaceRows(domain, ACCESS.task, actor)) {
                if (task.trashedWith !== before.id) continue
                const { trashedWith: _with, trashedAt: _at, trashedBy: _by, ...rest } = task
                changes.put('task', ACCESS.task, task, { ...rest, trashed: false, lastBy: actor.id, rev: task.rev + 1 })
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
              return await changes.apply(null)
            } catch (error: unknown) {
              if (automationsService !== undefined && restoredRules.length > 0) {
                const failedIds = await compensateAutomationEnabled(automationsService, restoredRules, false, actor.id)
                if (failedIds.length > 0) {
                  throw new AutomationCompensationError('restoreProject', failedIds, error)
                }
              }
              throw error
            }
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
