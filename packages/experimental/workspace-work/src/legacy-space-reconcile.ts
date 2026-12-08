/**
 * Idempotent reconciliation of legacy Space project/task pages (`u_space_pages` + `u_space_task_meta` +
 * `u_space_task_relations`) into the work domain (`u_workspace_work_project` and `u_workspace_work_task`).
 * @module @moonweaveai/orsus-experimental-workspace-work/legacy-space-reconcile
 */

import {
  WorkspaceActionInvalid,
  type WorkspaceDomainService,
} from '@moonweaveai/orsus-experimental-workspace-domain'
import { dayOf } from './ids.ts'
import { ACCESS, Changes, type WorkDomain } from './kernel.ts'
import { PROJECT_KIND } from './projects.ts'
import { TASK_KIND, computeTaskBlocked, type ResolvePersonIdPort } from './tasks.ts'
import type { ProjectRecord, TaskRecord } from './schema.ts'

/** Minimal legacy Space page fields inspected during work reconciliation. */
export interface LegacySpacePageRecord {
  readonly id: string
  readonly spaceId: string
  readonly title: string
  readonly kind?: string | null | undefined
  readonly organizationRole?: string | null | undefined
  readonly parentId?: string | null | undefined
  readonly status?: string | null | undefined
  readonly lifecycle?: string | null | undefined
  readonly archived?: boolean | undefined
  readonly trashed?: boolean | undefined
  readonly createdAt?: string | number | undefined
  readonly createdBy?: string | null | undefined
}

/** Minimal legacy Space task metadata fields (`u_space_task_meta`). */
export interface LegacySpaceTaskMetaRecord {
  readonly pageId?: string | undefined
  readonly objective?: string | null | undefined
  readonly acceptanceCriteria?: string | null | undefined
  readonly ownerPrincipalId?: string | null | undefined
  readonly priority?: string | number | null | undefined
  readonly blockedReason?: string | null | undefined
  readonly cancelReason?: string | null | undefined
  readonly acceptedAt?: string | number | null | undefined
}

/** Minimal legacy Space task relation fields (`u_space_task_relations`). */
export interface LegacySpaceTaskRelationRecord {
  readonly taskPageId?: string | undefined
  readonly primaryProjectId?: string | null | undefined
  readonly projectIds?: readonly string[] | undefined
  readonly dependencyTaskIds?: readonly string[] | undefined
  readonly relatedTaskIds?: readonly string[] | undefined
}

/** Structural port to `ctx.spaceRegistry` for reading legacy project and task pages. */
export interface LegacySpaceWorkPort {
  listSpaces?(): readonly {
    readonly id: string
    readonly archived?: boolean | undefined
    readonly deleted?: boolean | undefined
  }[]
  listPages?(spaceId: string): readonly LegacySpacePageRecord[]
  snapshot?(spaceId: string): {
    readonly pages?: readonly LegacySpacePageRecord[] | undefined
    readonly taskMeta?: readonly LegacySpaceTaskMetaRecord[] | undefined
    readonly taskRelations?: readonly LegacySpaceTaskRelationRecord[] | undefined
  } | undefined
  taskRelations?(taskPageId: string, actorId?: string): LegacySpaceTaskRelationRecord | undefined
}

/** Counts of legacy Space pages imported into `workspace-work`. */
export interface LegacySpaceWorkReconcileResult {
  /** Number of legacy project pages newly imported into `u_workspace_work_project`. */
  readonly importedProjects: number
  /** Number of legacy task pages newly imported into `u_workspace_work_task`. */
  readonly importedTasks: number
}

const DEFAULT_PROJECT_HUE = 'var(--dsx-cat-violet)'
const DEFAULT_DUE_OFFSET_DAYS = 30

/**
 * Normalize a project or task title for idempotent deduplication across legacy Space pages and work rows.
 * @param title - raw project name or task title.
 * @returns trimmed, whitespace-collapsed lowercase comparison key.
 */
export function normalizeWorkTitle(title: string): string {
  return title.trim().replace(/\s+/gu, ' ').toLowerCase()
}

function parseTimestampMs(raw: string | number | undefined, fallbackMs: number): number {
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw
  if (typeof raw === 'string' && raw.trim() !== '') {
    const parsed = Date.parse(raw)
    if (Number.isFinite(parsed)) return parsed
  }
  return fallbackMs
}

function mapLegacyTaskStatus(
  rawStatus: string | null | undefined,
  meta: LegacySpaceTaskMetaRecord | undefined,
): TaskRecord['status'] {
  if (meta?.acceptedAt !== null && meta?.acceptedAt !== undefined) return 'done'
  const normalized = rawStatus?.trim().toLowerCase() ?? ''
  switch (normalized) {
    case 'done':
    case 'accepted':
    case 'completed':
      return 'done'
    case 'progress':
    case 'in_progress':
    case 'in-progress':
    case 'running':
    case 'active':
      return 'progress'
    case 'review':
    case 'submitted':
    case 'in_review':
      return 'review'
    case 'canceled':
    case 'cancelled':
      return 'canceled'
    case 'backlog':
    case 'draft':
      return 'backlog'
    case 'todo':
    case 'open':
    case 'planned':
    default:
      return 'todo'
  }
}

function mapLegacyPriority(raw: string | number | null | undefined): number {
  if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 0 && raw <= 4) return raw
  if (typeof raw === 'string') {
    const normalized = raw.trim().toLowerCase()
    if (normalized === 'urgent' || normalized === 'critical' || normalized === 'p0') return 0
    if (normalized === 'high' || normalized === 'p1') return 1
    if (normalized === 'medium' || normalized === 'normal' || normalized === 'p2') return 2
    if (normalized === 'low' || normalized === 'p3') return 3
    if (normalized === 'none' || normalized === 'p4') return 4
  }
  return 2
}

function buildLegacyTaskDescription(meta: LegacySpaceTaskMetaRecord | undefined): string | undefined {
  if (meta === undefined) return undefined
  const parts: string[] = []
  const objective = meta.objective?.trim()
  if (objective !== undefined && objective !== '') parts.push(objective)
  const criteria = meta.acceptanceCriteria?.trim()
  if (criteria !== undefined && criteria !== '') parts.push(`Acceptance Criteria:\n${criteria}`)
  const combined = parts.join('\n\n').trim()
  return combined === '' ? undefined : combined.slice(0, 20_000)
}

function resolveOptionalActor(
  resolvePersonId: ResolvePersonIdPort | undefined,
  spaceId: string,
  candidate: string | null | undefined,
): string | undefined {
  const trimmed = candidate?.trim()
  if (trimmed === undefined || trimmed === '') return undefined
  const resolved = resolvePersonId?.(spaceId, trimmed)?.trim()
  return resolved !== undefined && resolved !== '' ? resolved : trimmed
}

/**
 * Import legacy `organizationRole === 'project'` and `kind === 'task'` Space pages that do not already have a
 * corresponding project or task (matched by ID or normalized title) in `workspace-work`. Links child tasks to their
 * parent project and dependency tasks while leaving existing `CAN-*` tasks untouched. Idempotent across restarts.
 * @param workspace - workspace domain service announcing entity patches.
 * @param domain - open work storage domain.
 * @param spacePort - structural port over `ctx.spaceRegistry`.
 * @param now - clock returning current epoch milliseconds.
 * @param resolvePersonId - optional person/resident id resolver.
 * @returns count of newly imported projects and tasks.
 */
export async function reconcileLegacySpaceWorkPages(
  workspace: WorkspaceDomainService,
  domain: WorkDomain,
  spacePort: LegacySpaceWorkPort,
  now: () => number,
  resolvePersonId?: ResolvePersonIdPort,
): Promise<LegacySpaceWorkReconcileResult> {
  const spaces = spacePort.listSpaces?.() ?? []
  let importedProjects = 0
  let importedTasks = 0

  for (const space of spaces) {
    if (space.deleted === true) continue
    const spaceId = space.id
    const snap = spacePort.snapshot?.(spaceId)
    const pages = snap?.pages ?? spacePort.listPages?.(spaceId) ?? []
    if (pages.length === 0) continue

    const metaByPageId = new Map<string, LegacySpaceTaskMetaRecord>()
    for (const meta of snap?.taskMeta ?? []) {
      if (typeof meta.pageId === 'string' && meta.pageId.length > 0) {
        metaByPageId.set(meta.pageId, meta)
      }
    }
    const relationsByPageId = new Map<string, LegacySpaceTaskRelationRecord>()
    for (const relation of snap?.taskRelations ?? []) {
      if (typeof relation.taskPageId === 'string' && relation.taskPageId.length > 0) {
        relationsByPageId.set(relation.taskPageId, relation)
      }
    }

    const existingProjects = ACCESS.project.values(domain, spaceId)
    const existingTasks = ACCESS.task.values(domain, spaceId)
    const projectById = new Map<string, ProjectRecord>(existingProjects.map(row => [row.id, row]))
    const projectByTitle = new Map<string, ProjectRecord>(existingProjects.map(row => [normalizeWorkTitle(row.name), row]))
    const taskById = new Map<string, TaskRecord>(existingTasks.map(row => [row.id, row]))
    const taskByTitle = new Map<string, TaskRecord>(existingTasks.map(row => [normalizeWorkTitle(row.title), row]))

    const pageIdToProjectId = new Map<string, string>()
    const newProjects: ProjectRecord[] = []
    const currentMs = now()

    // Pass 1: reconcile legacy project pages (`organizationRole === 'project'`).
    for (const page of pages) {
      if (page.organizationRole !== 'project' || page.lifecycle === 'purged') continue
      const title = page.title.trim()
      if (title === '') continue
      const normalized = normalizeWorkTitle(title)
      const matched = projectById.get(page.id) ?? projectByTitle.get(normalized)
      if (matched !== undefined) {
        pageIdToProjectId.set(page.id, matched.id)
        continue
      }
      const createdDay = dayOf(parseTimestampMs(page.createdAt, currentMs))
      const by = resolveOptionalActor(resolvePersonId, spaceId, page.createdBy)
      const status: ProjectRecord['status'] = page.lifecycle === 'trashed' || page.trashed === true
        ? 'trashed'
        : page.lifecycle === 'archived' || page.archived === true
          ? 'archived'
          : 'active'
      const record: ProjectRecord = {
        id: page.id.slice(0, 120),
        spaceId,
        name: title.slice(0, 120),
        lead: by ?? null,
        members: by === undefined ? [] : [by],
        health: 'on',
        due: createdDay + DEFAULT_DUE_OFFSET_DAYS,
        hue: DEFAULT_PROJECT_HUE,
        status,
        ...(by === undefined ? {} : { by }),
        rev: 1,
      }
      newProjects.push(record)
      projectById.set(record.id, record)
      projectByTitle.set(normalized, record)
      pageIdToProjectId.set(page.id, record.id)
    }

    // Pass 2: reconcile legacy task pages (`kind === 'task'`).
    const legacyTaskPages = pages.filter(page => page.kind === 'task' && page.lifecycle !== 'purged')
    const pageIdToTaskId = new Map<string, string>()
    const pendingTasks: { readonly page: LegacySpacePageRecord; readonly title: string; readonly normalized: string }[] = []

    for (const page of legacyTaskPages) {
      const title = page.title.trim()
      if (title === '') continue
      const normalized = normalizeWorkTitle(title)
      const matched = taskById.get(page.id) ?? taskByTitle.get(normalized)
      if (matched !== undefined) {
        pageIdToTaskId.set(page.id, matched.id)
        continue
      }
      const taskId = page.id.slice(0, 120)
      pageIdToTaskId.set(page.id, taskId)
      pendingTasks.push({ page, title, normalized })
    }

    const fallbackProjectId = (): string => {
      const existingActive = [...projectById.values()].find(project => project.status === 'active')
      if (existingActive !== undefined) return existingActive.id
      const existingAny = projectById.values().next().value
      if (existingAny !== undefined) return existingAny.id
      const inbox: ProjectRecord = {
        id: 'inbox',
        spaceId,
        name: 'Inbox',
        lead: null,
        members: [],
        health: 'on',
        due: dayOf(currentMs) + DEFAULT_DUE_OFFSET_DAYS,
        hue: DEFAULT_PROJECT_HUE,
        status: 'active',
        rev: 1,
      }
      newProjects.push(inbox)
      projectById.set(inbox.id, inbox)
      projectByTitle.set(normalizeWorkTitle(inbox.name), inbox)
      return inbox.id
    }

    const newTasks: TaskRecord[] = []
    for (const { page, title, normalized } of pendingTasks) {
      let relations = relationsByPageId.get(page.id)
      if (relations === undefined && typeof spacePort.taskRelations === 'function') {
        try {
          relations = spacePort.taskRelations(page.id)
        } catch (_error) {
          // Optional relation lookup may require actor permissions in isolated setups.
        }
      }
      const meta = metaByPageId.get(page.id)
      const candidateProjectIds = [
        relations?.primaryProjectId,
        ...(relations?.projectIds ?? []),
        page.parentId,
      ]
      let projectId: string | undefined
      for (const candidate of candidateProjectIds) {
        if (typeof candidate !== 'string' || candidate.trim() === '') continue
        const mapped = pageIdToProjectId.get(candidate) ?? (projectById.has(candidate) ? candidate : undefined)
        if (mapped !== undefined) {
          projectId = mapped
          break
        }
      }
      projectId ??= fallbackProjectId()

      const createdDay = dayOf(parseTimestampMs(page.createdAt, currentMs))
      const status = mapLegacyTaskStatus(page.status, meta)
      const prio = mapLegacyPriority(meta?.priority)
      const assignee = resolveOptionalActor(resolvePersonId, spaceId, meta?.ownerPrincipalId) ?? null
      const by = resolveOptionalActor(resolvePersonId, spaceId, page.createdBy)
      const desc = buildLegacyTaskDescription(meta)
      const blockedBy = (relations?.dependencyTaskIds ?? [])
        .map(depId => pageIdToTaskId.get(depId) ?? (taskById.has(depId) ? depId : undefined))
        .filter((depId): depId is string => depId !== undefined && depId !== page.id)
      const relates = (relations?.relatedTaskIds ?? [])
        .map(relId => pageIdToTaskId.get(relId) ?? (taskById.has(relId) ? relId : undefined))
        .filter((relId): relId is string => relId !== undefined && relId !== page.id)
      const trashed = page.lifecycle === 'trashed' || page.trashed === true
      const archived = page.lifecycle === 'archived' || page.archived === true
      const cancelReason = meta?.cancelReason?.trim()

      const record: TaskRecord = {
        id: page.id.slice(0, 120),
        spaceId,
        title: title.slice(0, 200),
        status,
        prio,
        assignee,
        project: projectId,
        labels: [],
        start: null,
        due: null,
        ...(blockedBy.length > 0 ? { blockedBy } : {}),
        ...(relates.length > 0 ? { relates } : {}),
        ...(desc === undefined ? {} : { desc }),
        created: createdDay,
        ...(trashed ? { trashed: true } : {}),
        ...(archived ? { archived: true } : {}),
        ...(by === undefined ? {} : { by }),
        ...(cancelReason !== undefined && cancelReason !== '' ? { canceledReason: cancelReason.slice(0, 500) } : {}),
        rev: 1,
      }
      newTasks.push(record)
      taskById.set(record.id, record)
      taskByTitle.set(normalized, record)
    }

    // Recompute dynamic `blocked` bit once all tasks in the batch are indexed.
    const finalizedTasks = newTasks.map((task) => {
      if (task.blockedBy === undefined || task.blockedBy.length === 0) return task
      const isBlocked = computeTaskBlocked(task, id => taskById.get(id))
      return isBlocked ? { ...task, blocked: true } : task
    })

    if (newProjects.length === 0 && finalizedTasks.length === 0) continue

    const changes = new Changes(domain)
    for (const project of newProjects) {
      changes.put(PROJECT_KIND, ACCESS.project, undefined, project)
    }
    for (const task of finalizedTasks) {
      changes.put(TASK_KIND, ACCESS.task, undefined, task)
    }
    try {
      const outcome = await changes.apply(null)
      workspace.announce(spaceId, outcome.patches)
      importedProjects += newProjects.length
      importedTasks += finalizedTasks.length
    } catch (error: unknown) {
      if (!(error instanceof WorkspaceActionInvalid)) throw error
    }
  }

  return { importedProjects, importedTasks }
}
