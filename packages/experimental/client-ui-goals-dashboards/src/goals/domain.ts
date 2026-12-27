/**
 * Host owner of the `goal` workspace kind: the entity reader and the goal actions over `ctx.objectives`. The objectives
 * service stays the storage owner; this class validates, maps ids and enums, plans activity text and undo, and serves the
 * shared-task-rate binding resolver of the Space.
 * @module @moonweaveai/orsus-experimental-client-ui-goals-dashboards/goals/domain
 */

import { Context } from '@moonweaveai/cordis'
import {
  CheckInId, KeyResultId, LinkedProjectId, MAX_CHECK_IN_NOTE_CHARS, MAX_MAGNITUDE, MAX_UNIT_CHARS, ObjectiveId,
  KeyResultBound, ObjectivesAuthorityDenied, ObjectivesInvalid, ObjectivesLimitExceeded,
  type BindingReading, type KeyResultView, type MemberRef, type Objective, type ObjectiveCheckIn, type ObjectiveConfidence,
} from '@moonweaveai/orsus-experimental-objectives'
import { ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import type {} from '@moonweaveai/orsus-experimental-resident'
import type {} from '@moonweaveai/orsus-space'
import {
  EntityId, WorkspaceActionInvalid, WorkspaceKindUnknown, type ActionDefinition, type ActionPlan, type ApplyOutcome, type Binding,
  type EntityFilter, type EntityPage, type EntityRefResolution, type EntitySummary, type I18nText, type WorkspaceActor,
  type WorkspaceEntity,
} from '@moonweaveai/orsus-experimental-workspace-domain'
import type {} from '@moonweaveai/orsus-experimental-workspace-domain'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import { canInheritSpaceAccess } from '../space-access.ts'
import { LOCAL_SPACE, type LocalPageScope } from '../local-space.ts'
import {
  GOAL_KIND, GOAL_KR_HISTORY_MAX, GOAL_TITLE_MAX,
  type GoalCheckInEntity, type GoalFields, type GoalHealth, type GoalKeyResultEntity, type GoalKeyResultPoint,
} from './entity.ts'

/** Optional legacy Space binding of the goals Host; multi-Space requests resolve from `actor.spaceId`. */
export interface GoalsDomainConfig extends LocalPageScope {
  /** Legacy Space id fallback for pre-multi-Space objectives stored without a `spaceId`. */
  readonly spaceId?: string
}

/** Host services the goal kind needs. */
export const goalsDomainInject = ['objectives', 'workspaceDomain', 'spaceRegistry', 'residents']

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Owner of the `goal` workspace kind; present while the Goals Space binding is mounted. */
    goalsDomain: GoalsDomain
  }
}

const HEALTH_OF: Readonly<Record<ObjectiveConfidence, GoalHealth>> = { 'on-track': 'on', 'at-risk': 'risk', 'off-track': 'off' }
const CONFIDENCE_OF: Readonly<Record<GoalHealth, ObjectiveConfidence>> = { on: 'on-track', risk: 'at-risk', off: 'off-track' }
const HEALTH_BADGE: Readonly<Record<GoalHealth, string>> = { on: 'On track', risk: 'At risk', off: 'Off track' }
const HEALTH_TONE: Readonly<Record<GoalHealth, EntitySummary['statusTone']>> = { on: 'success', risk: 'warning', off: 'danger' }
const HEALTH_VALUE_ALIASES: Readonly<Record<string, GoalHealth>> = {
  'on-track': 'on',
  on_track: 'on',
  green: 'on',
  'at-risk': 'risk',
  at_risk: 'risk',
  yellow: 'risk',
  amber: 'risk',
  'off-track': 'off',
  off_track: 'off',
  red: 'off',
}
const DAY_MS = 86_400_000
const DEFAULT_SPAN_DAYS = 90
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu
const OPAQUE_ID_RE = /^(?:obj|goal|kr|chk)[_-][0-9a-z_-]{6,}$/iu

type Outcome<R = JsonValue> = ApplyOutcome<R>

function summarizeGoal(entity: WorkspaceEntity): EntitySummary {
  const rawTitle = typeof entity['title'] === 'string' ? entity['title'].trim() : ''
  const title = rawTitle === '' || rawTitle === String(entity.id) || UUID_RE.test(rawTitle) || OPAQUE_ID_RE.test(rawTitle)
    ? 'Goal'
    : rawTitle
  const rawDesc = typeof entity['desc'] === 'string' ? entity['desc'].trim() : ''
  const subtitle = rawDesc === '' ? undefined : rawDesc.length > 80 ? `${rawDesc.slice(0, 80)}...` : rawDesc
  const confidence = entity['confidence'] === 'on' || entity['confidence'] === 'risk' || entity['confidence'] === 'off'
    ? entity['confidence']
    : undefined
  const badge = confidence !== undefined
    ? HEALTH_BADGE[confidence]
    : entity['state'] === 'achieved'
      ? 'Achieved'
      : entity['archived'] === true
        ? 'Archived'
        : undefined
  const statusTone: EntitySummary['statusTone'] = confidence !== undefined
    ? HEALTH_TONE[confidence]
    : entity['state'] === 'achieved'
      ? 'success'
      : 'neutral'
  return {
    title,
    ...(subtitle === undefined ? {} : { subtitle }),
    ...(badge === undefined ? {} : { badge }),
    icon: 'goal',
    statusTone,
    href: `orsus://${GOAL_KIND}/${encodeURIComponent(String(entity.id))}`,
  }
}

function invalid(key: string, params?: Record<string, string | number>): WorkspaceActionInvalid {
  return new WorkspaceActionInvalid(params === undefined ? { key } : { key, params })
}

function actorForMember(actor: WorkspaceActor): string | undefined {
  if (actor.kind === 'agent') return actor.forMember !== undefined && actor.forMember !== actor.id ? actor.forMember : undefined
  if (actor.agentAuthored === true) return actor.forMember
  return undefined
}

function refOf(actor: WorkspaceActor): MemberRef {
  return actor.kind === 'human' ? { kind: 'human', principal: actor.id } : { kind: 'agent', resident: ResidentId(actor.id) }
}

/** Person id of a member reference: the principal of a person, the resident id of an agent. */
function personOf(ref: MemberRef): string {
  return ref.kind === 'human' ? ref.principal : ref.resident
}

function startsAtOf(start: string): number {
  const at = Date.parse(`${start}T00:00:00.000Z`)
  if (Number.isNaN(at)) throw invalid('goal.date-invalid')
  return at
}

/** A goal period, refused when it starts after it ends. */
function periodOf(startsAt: number, endsAt: number): { readonly startsAt: number; readonly endsAt: number } {
  if (startsAt > endsAt) throw invalid('goal.date-invalid')
  return { startsAt, endsAt }
}

function endsAtOf(end: string): number {
  const at = Date.parse(`${end}T23:59:59.999Z`)
  if (Number.isNaN(at)) throw invalid('goal.date-invalid')
  return at
}

/** Strictly increasing revisions of goal entities, derived from content so objectives need no revision field. */
class GoalRevisions {
  private readonly seen = new Map<string, { readonly rev: number; readonly print: string }>()

  /**
   * Revision of a goal with the given content. It changes exactly when the content changes and never goes backwards in
   * one Host run; after a restart it starts from the newest stored timestamp.
   * @param goal - goal id.
   * @param print - serialized entity content without the revision.
   * @param floor - newest timestamp among the goal's stored rows.
   * @returns the revision.
   */
  stamp(goal: string, print: string, floor: number): number {
    const known = this.seen.get(goal)
    if (known?.print === print) return known.rev
    const rev = Math.max(floor, (known?.rev ?? 0) + 1)
    this.seen.set(goal, { rev, print })
    return rev
  }

  /**
   * Forget a removed goal.
   * @param goal - goal id.
   * @returns the revision the removal carries.
   */
  drop(goal: string): number {
    const rev = (this.seen.get(goal)?.rev ?? 0) + 1
    this.seen.delete(goal)
    return rev
  }
}

type ObjectiveChangeEvent =
  | { readonly type: 'created'; readonly objective: Objective }
  | { readonly type: 'updated'; readonly before: Objective; readonly after: Objective }
  | { readonly type: 'removed'; readonly objective: Objective }

interface ObjectivesChangePort {
  readonly objective: Context['objectives']['objective']
  readonly onChange?: (listener: (change: ObjectiveChangeEvent) => void) => () => void
}

function sameProjects(a: readonly string[] | undefined, b: readonly string[] | undefined): boolean {
  const left = a ?? []
  const right = b ?? []
  return left.length === right.length && left.every((id, index) => id === right[index])
}

/**
 * The `goal` kind owner. Mount one per bound Space. It registers the kind, its actions, and the shared-task-rate
 * resolver as effects of the plugin fiber.
 */
export class GoalsDomain {
  static readonly inject = goalsDomainInject
  private readonly revisions = new GoalRevisions()
  private readonly inFlightObjectives = new Set<string>()

  /**
   * @param ctx - Host context with the services in {@link goalsDomainInject}.
   * @param config - Space binding.
   */
  constructor(private readonly ctx: Context, private readonly config: GoalsDomainConfig) {
    ctx.effect(() => this.register(), 'goals: workspace kind')
  }

  private register(): () => void {
    let disposed = false
    const objectivesWithChange: ObjectivesChangePort = this.ctx.objectives
    const onObjectiveChange = typeof objectivesWithChange.onChange === 'function'
      ? objectivesWithChange.onChange((change) => {
        if (disposed || change.type !== 'updated' || sameProjects(change.before.projects, change.after.projects)) return
        const objective = change.after
        if (this.inFlightObjectives.has(objective.id)) return
        if (objective.spaceId === undefined) return
        const space = this.ctx.spaceRegistry.getSpace(objective.spaceId)
        if (space === undefined || space.archived) return
        const projected = this.entity(objective)
        this.ctx.workspaceDomain.announce(objective.spaceId, [{
          kind: GOAL_KIND,
          id: projected.id,
          rev: projected.rev,
          op: 'put',
        }])
      })
      : () => undefined
    const onWorkspaceChange = typeof this.ctx.workspaceDomain.watch === 'function'
      ? this.ctx.workspaceDomain.watch((change) => {
        if (disposed) return
        const hasTaskPatch = change.patches.some(patch => patch.kind === 'task')
        const touchedProjectIds = new Set(
          change.patches.filter(patch => patch.kind === 'project').map(patch => String(patch.id)),
        )
        if (!hasTaskPatch && touchedProjectIds.size === 0) return
        const spaceId = change.spaceId
        if (spaceId.trim() === '') return
        const space = this.ctx.spaceRegistry.getSpace(spaceId)
        if (space === undefined || space.archived) return
        const spaceObjectives = this.ctx.objectives.objectives()
          .filter(row => this.belongsToSpace(row, spaceId) && row.trashedAt === undefined)
        if (spaceObjectives.length === 0) return
        const affected = new Set<ObjectiveId>()
        const taskRateEntries: { readonly objectiveId: ObjectiveId; readonly krId: KeyResultId }[] = []
        for (const obj of spaceObjectives) {
          for (const kr of this.ctx.objectives.keyResults(obj.id)) {
            if (kr.binding.kind === 'task-rate') {
              taskRateEntries.push({ objectiveId: obj.id, krId: kr.id })
            }
          }
          if (touchedProjectIds.size > 0 && (obj.projects ?? []).some(projectId => touchedProjectIds.has(projectId))) {
            affected.add(obj.id)
          }
        }
        void Promise.allSettled(
          taskRateEntries.map(async (entry) => {
            const outcome = await this.ctx.objectives.refresh(entry.krId)
            if (outcome.status === 'changed') affected.add(entry.objectiveId)
          }),
        ).then(() => {
          if (disposed || affected.size === 0) return
          const patches: { readonly kind: string; readonly id: EntityId; readonly rev: number; readonly op: 'put' }[] = []
          for (const objId of affected) {
            if (this.inFlightObjectives.has(objId)) continue
            const row = this.ctx.objectives.objective(objId)
            if (row === undefined || !this.belongsToSpace(row, spaceId)) continue
            const projected = this.entity(row)
            patches.push({ kind: GOAL_KIND, id: projected.id, rev: projected.rev, op: 'put' })
          }
          if (patches.length > 0) this.ctx.workspaceDomain.announce(spaceId, patches)
        })
      })
      : () => undefined
    const disposers = [
      () => { disposed = true },
      onWorkspaceChange,
      onObjectiveChange,
      this.ctx.objectives.registerResolver('task-rate', {
        // oxlint-disable-next-line typescript/require-await -- async turns synchronous failures into rejections
        resolve: async (binding, { signal }) => {
          if (binding.kind !== 'task-rate') return { missing: true }
          if (binding.scope.kind === 'space-shared-tasks') {
            const space = this.ctx.spaceRegistry.getSpace(binding.scope.id)
            if (space === undefined || space.archived) return { missing: true }
            return this.sharedTaskRate(binding.scope.id, signal)
          }
          if (binding.scope.kind === 'project') {
            return this.projectTaskRate(binding.scope.id, signal)
          }
          return { missing: true }
        },
      }),
      this.ctx.workspaceDomain.registerKind(GOAL_KIND, {
        descriptor: {
          summary: 'Space goal (objective) with key results, confidence health, and check-ins.',
          searchableFields: ['title', 'desc', 'state', 'confidence'],
          summarize: summarizeGoal,
          resolveRef: (query, actor) => this.resolveRef(query, actor),
        },
        list: (filter, actor) => this.list(filter, actor),
        get: (goal, actor) => this.read(goal, actor),
      }),
      ...this.actions(),
      this.ctx.provide('goalsDomain', this),
    ]
    return () => { for (const dispose of disposers.toReversed()) dispose() }
  }

  /** Entities the viewer may read, in creation order. */
  private list(filter: EntityFilter, actor: WorkspaceActor): EntityPage {
    if (!this.serves(actor)) return { items: [], nextCursor: null }
    const wantTrashed = filter.where?.['trashed']
    const rows = this.ctx.objectives.objectives()
      .filter(row => this.belongsToSpace(row, actor.spaceId))
      .filter(row => wantTrashed === undefined || (row.trashedAt !== undefined) === wantTrashed)
    const start = filter.cursor === undefined ? 0 : rows.findIndex(row => row.id === filter.cursor) + 1
    const page = rows.slice(start, filter.limit === undefined ? undefined : start + filter.limit)
    const last = page.at(-1)
    return {
      items: page.map(row => this.entity(row)),
      nextCursor: last !== undefined && start + page.length < rows.length ? last.id : null,
    }
  }

  private read(goal: string, actor: WorkspaceActor): WorkspaceEntity | undefined {
    if (!this.serves(actor)) return undefined
    const row = this.ctx.objectives.objective(ObjectiveId(goal))
    return row !== undefined && this.belongsToSpace(row, actor.spaceId) ? this.entity(row) : undefined
  }

  private resolveRef(query: string, actor: WorkspaceActor): EntityRefResolution {
    if (!this.serves(actor)) return { status: 'none' }
    const trimmed = query.trim()
    if (trimmed === '') return { status: 'none' }
    let normalized = trimmed
    for (const prefix of [`orsus://${GOAL_KIND}/`, `cantilune://${GOAL_KIND}/`, `dsh://${GOAL_KIND}/`]) {
      if (trimmed.startsWith(prefix)) {
        const rawId = trimmed.slice(prefix.length)
        try {
          normalized = decodeURIComponent(rawId)
        } catch (_err: unknown) {
          // Keep raw suffix when URI percent-encoding is malformed.
          normalized = rawId
        }
        break
      }
    }
    const direct = this.read(normalized, actor) ?? (normalized === trimmed ? undefined : this.read(trimmed, actor))
    if (direct !== undefined) return { status: 'exact', id: direct.id, summary: summarizeGoal(direct) }
    const lower = normalized.toLowerCase()
    const projected = this.ctx.objectives.objectives()
      .filter(row => this.belongsToSpace(row, actor.spaceId))
      .map((row) => {
        const entity = this.entity(row)
        return { id: entity.id, summary: summarizeGoal(entity) }
      })
    const exact = projected.filter(item => item.summary.title.toLowerCase() === lower)
    if (exact.length === 1 && exact[0] !== undefined) return { status: 'exact', id: exact[0].id, summary: exact[0].summary }
    if (exact.length > 1) return { status: 'ambiguous', candidates: exact.slice(0, 8) }
    const partial = projected.filter(item => item.summary.title.toLowerCase().includes(lower))
    if (partial.length === 1 && partial[0] !== undefined) return { status: 'exact', id: partial[0].id, summary: partial[0].summary }
    if (partial.length > 1) return { status: 'ambiguous', candidates: partial.slice(0, 8) }
    return { status: 'none' }
  }

  private belongsToSpace(row: Objective, spaceId: string): boolean {
    return row.spaceId === spaceId
  }

  private serves(actor: WorkspaceActor): boolean {
    const space = this.ctx.spaceRegistry.getSpace(actor.spaceId)
    return space !== undefined && !space.archived
  }

  private projectedProjects(row: Objective): string[] {
    const stored = row.projects ?? []
    if (stored.length === 0) return []
    const trashedIds = new Set<string>()
    const spaceId = row.spaceId
    if (spaceId !== undefined) {
      const workProjects = this.optionalKind(
        () => this.ctx.workspaceDomain.query('project', {}, { kind: 'human', id: '', spaceId }).items,
      )
      if (workProjects !== undefined) {
        for (const project of workProjects) {
          if (project['status'] === 'trashed' || project['trashed'] === true) trashedIds.add(project.id)
        }
      }
    }
    const out: string[] = []
    const seen = new Set<string>()
    for (const id of stored) {
      if (trashedIds.has(id) || seen.has(id)) continue
      seen.add(id)
      out.push(id)
    }
    return out
  }

  private entity(row: Objective): WorkspaceEntity {
    const { objectives } = this.ctx
    const krs = objectives.keyResults(row.id).map(keyResultOf)
    const checkins = objectives.checkIns(row.id).map(checkInOf)
    const updatedAt = Math.max(row.updatedAt, ...krs.map(kr => kr.updatedAt), ...checkins.map(checkIn => checkIn.at))
    const fields: GoalFields = {
      title: row.title,
      owner: row.owner === null || row.owner.kind === 'circle' ? null : personOf(row.owner),
      people: (row.participants ?? []).map(personOf),
      startsAt: row.period.startsAt,
      endsAt: row.period.endsAt,
      createdAt: row.createdAt,
      updatedAt,
      state: row.state,
      projects: this.projectedProjects(row),
      krs,
      progress: objectives.progress(row.id),
      checkins,
      ...(row.description === undefined ? {} : { desc: row.description }),
      ...(row.owner !== null && row.owner.kind === 'circle' ? { ownerCircle: row.owner.circle } : {}),
      ...(row.confidence === undefined ? {} : { confidence: HEALTH_OF[row.confidence] }),
      ...(row.archived === true ? { archived: true as const } : {}),
      ...(row.trashedAt === undefined ? {} : { trashedAt: row.trashedAt }),
      ...(row.createdBy === undefined ? {} : { by: personOf(row.createdBy) }),
      ...(row.agentAuthored === true ? { agentAuthored: true as const } : {}),
      ...(row.forMember === undefined ? {} : { forMember: row.forMember }),
    }
    const floor = Math.max(updatedAt, row.trashedAt ?? 0)
    const rev = this.revisions.stamp(row.id, JSON.stringify(fields), floor)
    return { id: EntityId(row.id), rev, ...fields }
  }

  private patch(goal: string, actor: WorkspaceActor): Outcome<{ readonly id: string }> {
    const row = this.require(goal, actor, { trashed: true })
    const { rev } = this.entity(row)
    return { value: { id: goal }, patches: [{ kind: GOAL_KIND, id: EntityId(goal), rev, op: 'put' }] }
  }

  private require(goal: string, actor: WorkspaceActor, options: { readonly trashed?: boolean } = {}): Objective {
    const row = this.ctx.objectives.objective(ObjectiveId(goal))
    if (row === undefined || !this.belongsToSpace(row, actor.spaceId)) throw invalid('goal.not-found')
    if (options.trashed !== true && row.trashedAt !== undefined) throw invalid('goal.trashed')
    return row
  }

  /** Resolve a person id to a member of the bound Space. */
  private member(person: string, actor: WorkspaceActor): MemberRef {
    const registry = this.ctx.spaceRegistry
    const principal = registry.getPrincipal(person)
    if (principal !== undefined && (principal.kind === 'account' || principal.kind === 'local-user')
      && registry.listMembers(actor.spaceId).some(row => row.principalId === person && row.status === 'active')) {
      return { kind: 'human', principal: person }
    }
    const resident = this.ctx.residents.get(ResidentId(person))
    if (resident !== undefined && resident.state !== 'archived' && resident.charter.personaPage.spaceId === actor.spaceId) {
      return { kind: 'agent', resident: resident.id }
    }
    throw invalid('goal.person-unknown', { person })
  }

  private members(list: readonly string[], actor: WorkspaceActor, keep: readonly MemberRef[] = []): readonly MemberRef[] {
    const kept = new Set(keep.map(personOf))
    return list.map(person => kept.has(person)
      ? keep.find(ref => personOf(ref) === person) as MemberRef
      : this.member(person, actor))
  }

  private optionalKind<T>(read: () => T): T | undefined {
    try {
      return read()
    } catch (error) {
      if (error instanceof WorkspaceKindUnknown) return undefined
      throw error
    }
  }

  private workProject(project: string, actor: WorkspaceActor, allowTrashed = false): string | undefined {
    const entity = this.optionalKind(() => this.ctx.workspaceDomain.get('project', EntityId(project), actor))
    if (entity === undefined || (!allowTrashed && entity['status'] === 'trashed')) return undefined
    return typeof entity['name'] === 'string' ? entity['name'] : project
  }

  /** Active projects of the Space the goal may report on: workspace-work projects first, then Space project pages. */
  private projectTitle(project: string, actor: WorkspaceActor, allowTrashed = false): string {
    const work = this.workProject(project, actor, allowTrashed)
    if (work !== undefined) return work
    const page = this.ctx.spaceRegistry.getPage(project)
    if (page?.spaceId !== actor.spaceId || page.kind !== 'organization' || page.organizationRole !== 'project' || page.lifecycle !== 'active') {
      throw invalid('goal.project-unknown', { project })
    }
    return page.title
  }

  private linkedWorkProjects(row: Objective, actor: WorkspaceActor): readonly WorkspaceEntity[] {
    const items = this.optionalKind(() => this.ctx.workspaceDomain.query('project', {}, actor).items) ?? []
    const linkedIds = new Set<string>(row.projects ?? [])
    return items.filter(project => project['status'] !== 'trashed' && (project['goalId'] === row.id || linkedIds.has(project.id)))
  }

  private keyResult(goal: string, kr: string): KeyResultView {
    const found = this.ctx.objectives.keyResults(ObjectiveId(goal)).find(row => row.id === kr)
    if (found === undefined) throw invalid('goal.key-result-not-found')
    return found
  }

  private async guard<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run()
    } catch (error) {
      if (error instanceof KeyResultBound) throw invalid('goal.key-result-bound')
      if (error instanceof ObjectivesAuthorityDenied) throw invalid('goal.human-set')
      if (error instanceof ObjectivesLimitExceeded) throw invalid('goal.limit')
      if (error instanceof ObjectivesInvalid) throw invalid('goal.rejected', { detail: error.message })
      throw error
    }
  }

  private workTaskRate(where: Readonly<Record<string, JsonValue>>, spaceId: string, signal: AbortSignal): BindingReading | undefined {
    const items = this.optionalKind(() => this.ctx.workspaceDomain.query('task', { where }, { kind: 'human', id: '', spaceId }).items)
    if (items === undefined) return undefined
    let total = 0
    let completed = 0
    for (const task of items) {
      signal.throwIfAborted()
      if (!isActiveTaskRecord(task)) continue
      total++
      if (task['status'] === 'done') completed++
    }
    return total === 0 ? undefined : { value: completed / total, sampledAt: Date.now() }
  }

  private projectTaskRate(projectId: string, signal: AbortSignal): BindingReading {
    const pageSpace = this.ctx.spaceRegistry.getPage(projectId)?.spaceId
    const explicitSpace = this.config.spaceId !== undefined && this.config.spaceId !== LOCAL_SPACE ? this.config.spaceId : undefined
    const targetSpace = pageSpace ?? explicitSpace
    if (targetSpace !== undefined) {
      return this.workTaskRate({ project: projectId }, targetSpace, signal) ?? { denominator: 0 }
    }
    for (const space of this.ctx.spaceRegistry.listSpaces()) {
      if (space.archived) continue
      const rate = this.workTaskRate({ project: projectId }, space.id, signal)
      if (rate !== undefined) return rate
    }
    return { denominator: 0 }
  }

  private sharedTaskRate(spaceId: string, signal: AbortSignal): BindingReading {
    const registry = this.ctx.spaceRegistry
    const members = registry.listMembers(spaceId).filter((member) => {
      const principal = registry.getPrincipal(member.principalId)
      return member.status === 'active' && (principal?.kind === 'account' || principal?.kind === 'local-user')
    })
    if (members.length === 0) return { denominator: 0 }
    const workRate = this.workTaskRate({}, spaceId, signal)
    if (workRate !== undefined) return workRate
    let total = 0
    let completed = 0
    for (const task of registry.listPages(spaceId)) {
      signal.throwIfAborted()
      if (task.kind !== 'task' || task.lifecycle !== 'active' || task.status === null || task.status === 'cancelled'
        || registry.pageAudience(task.id) !== 'space' || !canInheritSpaceAccess(registry, task)) continue
      const readable = (member: { principalId: string }): boolean =>
        registry.resolveReadableRevision(task.id, member.principalId, task.headRevisionId) !== undefined
      if (!members.every(readable)) continue
      total++
      if (task.status === 'done') completed++
    }
    return total === 0 ? { denominator: 0 } : { value: completed / total, sampledAt: Date.now() }
  }

  private define<I, R>(
    name: string,
    authority: ActionDefinition<I, R>['authority'],
    summary: string,
    input: ActionDefinition<I, R>['input'],
    plan: (input: I, actor: WorkspaceActor) => ActionPlan<R>,
  ): () => void {
    return this.ctx.workspaceDomain.registerAction(name, {
      authority,
      area: 'goals',
      kind: GOAL_KIND,
      summary,
      input,
      plan: (value, actor) => {
        if (!this.serves(actor)) throw invalid('goal.space-unbound')
        return plan(value, actor)
      },
    })
  }

  private target(row: Objective): ActionPlan['target'] {
    return { kind: GOAL_KIND, id: EntityId(row.id), label: row.title }
  }

  private text(key: string, row: Objective, extra: Record<string, string | number> = {}): I18nText {
    return { key, params: { title: row.title, ...extra } }
  }

  private draftCheckIn(
    input: { readonly goal: string; readonly checkin: string }, actor: WorkspaceActor,
  ): { readonly row: Objective; readonly found: ReturnType<GoalsDomain['checkIn']> } {
    const row = this.require(input.goal, actor)
    const found = this.checkIn(input.goal, input.checkin)
    if (found.draft !== true) throw invalid('goal.check-in-not-draft')
    return { row, found }
  }

  private actions(): (() => void)[] {
    const { objectives } = this.ctx
    const sk = this.ctx.workspaceDomain.schemaKit
    const goalIdField = sk.entityRef(GOAL_KIND, { aliases: ['goalId'] })
    const personRefField = sk.entityRef('person')
    const projectRefField = sk.entityRef('project', { aliases: ['projectId'] })
    const krIdField = sk.entityRef('key-result', { aliases: ['krId', 'id'] })
    const titleField = sk.string({ trim: true, min: 1, max: GOAL_TITLE_MAX, aliases: ['name'] })
    const descField = sk.string({ max: 2000, aliases: ['description'] })
    const healthField = (aliases?: readonly string[]) => sk.enum(['on', 'risk', 'off'] as const, {
      valueAliases: HEALTH_VALUE_ALIASES,
      ...(aliases === undefined ? {} : { aliases }),
    })
    const endDateField = sk.isoDate({ aliases: ['due', 'dueDate', 'endDate'] })
    const magnitudeField = sk.number({ min: -MAX_MAGNITUDE, max: MAX_MAGNITUDE })
    const peopleField = sk.array(personRefField, { max: 500 })
    const requireNonEmptyPatch = (data: Record<string, unknown>): string | undefined => {
      const patch = data['patch']
      return typeof patch === 'object' && patch !== null && Object.keys(patch).length > 0
        ? undefined
        : 'an update names at least one field'
    }

    const createGoalInput = sk.object({
      title: titleField,
      desc: sk.optional(descField),
      owner: sk.optional(sk.nullable(personRefField)),
      start: sk.optional(endDateField),
      end: sk.optional(endDateField),
      people: sk.optional(peopleField),
      projects: sk.optional(sk.array(sk.entityRef('project'), { max: 200 })),
      keyResults: sk.optional(sk.array(sk.struct({
        name: sk.string({ trim: true, min: 1, max: 200, aliases: ['title'] }),
        start: magnitudeField,
        target: magnitudeField,
        unit: sk.optional(sk.string({ trim: true, max: MAX_UNIT_CHARS })),
        weight: sk.optional(sk.number({ min: 0 })),
      }), {
        max: 200,
        description: 'Key results created with the goal, each {name, start, target, unit?, weight?}; start and target differ.',
      })),
    })
    const updateGoalInput = sk.patchEnvelope(
      { id: goalIdField },
      {
        title: sk.optional(titleField),
        desc: sk.optional(descField),
        owner: sk.optional(sk.nullable(personRefField)),
        start: sk.optional(endDateField),
        end: sk.optional(endDateField),
        people: sk.optional(peopleField),
        confidence: sk.optional(healthField(['health'])),
        done: sk.optional(sk.boolean()),
      },
      { refine: requireNonEmptyPatch },
    )
    const archiveGoalInput = sk.object({ id: goalIdField, archived: sk.optional(sk.boolean()) })
    const goalIdInput = sk.object({ id: goalIdField })
    const linkProjectInput = sk.object({
      goal: goalIdField,
      project: projectRefField,
      unlink: sk.optional(sk.boolean()),
    })
    const createKeyResultInput = sk.object({
      goal: goalIdField,
      name: sk.string({ trim: true, min: 1, max: 200, aliases: ['title'] }),
      start: magnitudeField,
      target: magnitudeField,
      unit: sk.optional(sk.string({ trim: true, max: MAX_UNIT_CHARS })),
      weight: sk.optional(sk.number({ min: 0 })),
      current: sk.optional(magnitudeField),
    })
    const updateKeyResultInput = sk.patchEnvelope(
      { goal: goalIdField, kr: krIdField },
      {
        name: sk.optional(sk.string({ trim: true, min: 1, max: 200, aliases: ['title'] })),
        start: sk.optional(magnitudeField),
        current: sk.optional(magnitudeField),
        target: sk.optional(magnitudeField),
        note: sk.optional(sk.string({ trim: true, max: MAX_CHECK_IN_NOTE_CHARS })),
      },
      {
        refine: (data) => {
          const base = requireNonEmptyPatch(data)
          if (base !== undefined) return base
          const patch = data['patch'] as Record<string, unknown>
          const meaningful = Object.entries(patch).some(([key, value]) => (
            value !== undefined && (key !== 'note' || (typeof value === 'string' && value.trim() !== ''))
          ))
          return meaningful ? undefined : 'an update names at least one field'
        },
      },
    )
    const deleteKeyResultInput = sk.object({ goal: goalIdField, kr: krIdField })
    const moveKeyResultInput = sk.object({
      goal: goalIdField,
      kr: krIdField,
      by: sk.enum([-1, 1] as const),
    })
    const checkInInput = sk.object({
      goal: goalIdField,
      health: healthField(['confidence']),
      text: sk.string({ trim: true, min: 1, max: MAX_CHECK_IN_NOTE_CHARS, aliases: ['note', 'summary', 'body'] }),
      draft: sk.optional(sk.boolean()),
    })
    const checkInTargetInput = sk.object({
      goal: goalIdField,
      checkin: sk.entityRef('checkin', { aliases: ['checkInId'] }),
    })
    const discardCheckInInput = sk.object({
      goal: goalIdField,
      checkin: sk.optional(sk.entityRef('checkin', { aliases: ['checkInId'] })),
      id: sk.optional(sk.entityRef('checkin')),
    }, {
      refine: value => value['checkin'] !== undefined || value['id'] !== undefined ? undefined : 'checkin or id is required',
    })
    const deleteCheckInInput = sk.object({
      goal: goalIdField,
      checkin: sk.entityRef('checkin', { aliases: ['checkInId'] }),
      restoreHealth: sk.optional(healthField()),
    })

    const mutate = async (run: () => Promise<unknown>, goal: string, actor: WorkspaceActor): Promise<Outcome<{ readonly id: string }>> => {
      this.inFlightObjectives.add(goal)
      try {
        await this.guard(run)
      } finally {
        this.inFlightObjectives.delete(goal)
      }
      return this.patch(goal, actor)
    }
    return [
      this.define('createGoal', 'routine', 'Create a Space goal with optional description, owner, start date, deadline, participants, and linked projects.', createGoalInput, (input, actor) => {
        const owner = input.owner === undefined ? refOf(actor) : input.owner === null ? null : this.member(input.owner, actor)
        const participants = this.members(input.people ?? [], actor)
        const projects = (input.projects ?? []).map((project) => { this.projectTitle(project, actor); return LinkedProjectId(project) })
        const keyResults = input.keyResults ?? []
        if (keyResults.some(result => result.start === result.target)) throw invalid('goal.start-equals-target')
        const now = Date.now()
        const startsAt = input.start === undefined ? now : startsAtOf(input.start)
        const period = periodOf(startsAt, input.end === undefined ? startsAt + DEFAULT_SPAN_DAYS * DAY_MS : endsAtOf(input.end))
        return {
          target: { kind: GOAL_KIND, id: EntityId('new'), label: input.title },
          text: { key: 'goal.created', params: { title: input.title } },
          apply: async () => {
            // One objectives transaction stores the goal and its key results, so no part of them is kept alone.
            const forMember = actorForMember(actor)
            const created = await this.guard(() => objectives.createObjective({
              spaceId: actor.spaceId, title: input.title, owner, participants, projects, state: 'active', createdBy: refOf(actor),
              ...(actor.agentAuthored === true ? { agentAuthored: true as const } : {}),
              ...(forMember === undefined ? {} : { forMember }),
              ...input.desc === undefined || input.desc.trim() === '' ? {} : { description: input.desc },
              period,
              keyResults: keyResults.map(result => ({
                title: result.name,
                ...(actor.agentAuthored === true ? { agentAuthored: true as const } : {}),
                ...(forMember === undefined ? {} : { forMember }),
                ...result.weight === undefined ? {} : { weight: result.weight },
                target: {
                  kind: 'number' as const, start: result.start, goal: result.target,
                  ...result.unit === undefined || result.unit === '' ? {} : { unit: result.unit },
                },
              })),
            }))
            if (input.desc !== undefined && input.desc.trim() !== '') {
              await this.ctx.workspaceDomain.indexEntityRefs(
                actor.spaceId,
                { kind: GOAL_KIND, id: created.id, title: input.title },
                [input.desc],
              )
            }
            return { ...this.patch(created.id, actor), value: { id: created.id } }
          },
          inverse: outcome => ({ action: 'purgeGoal', input: { id: (outcome.value as { id: string }).id } }),
        }
      }),
      this.define('updateGoal', 'routine', 'Update goal title, description, owner, start date, deadline, participants, confidence, or completion state.', updateGoalInput, (input, actor) => {
        const row = this.require(input.id, actor)
        const { patch } = input
        const owner = patch.owner === undefined ? undefined : patch.owner === null ? null : this.member(patch.owner, actor)
        const keep = row.participants ?? []
        const participants = patch.people === undefined ? undefined : this.members(patch.people, actor, keep)
        const period = patch.start === undefined && patch.end === undefined
          ? undefined
          : periodOf(
            patch.start === undefined ? row.period.startsAt : startsAtOf(patch.start),
            patch.end === undefined ? row.period.endsAt : endsAtOf(patch.end),
          )
        const before: Record<string, JsonValue> = {}
        if (patch.title !== undefined) before['title'] = row.title
        if (patch.desc !== undefined) before['desc'] = row.description ?? ''
        if (patch.owner !== undefined) before['owner'] = row.owner === null || row.owner.kind === 'circle' ? null : personOf(row.owner)
        if (patch.people !== undefined) before['people'] = keep.map(personOf)
        if (patch.start !== undefined) before['start'] = new Date(row.period.startsAt).toISOString().slice(0, 10)
        if (patch.end !== undefined) before['end'] = new Date(row.period.endsAt).toISOString().slice(0, 10)
        if (patch.confidence !== undefined && row.confidence !== undefined) before['confidence'] = HEALTH_OF[row.confidence]
        if (patch.done !== undefined) before['done'] = row.state === 'achieved'
        const undoable = patch.confidence === undefined || row.confidence !== undefined
        return {
          target: this.target(row),
          text: this.text('goal.updated', row),
          apply: async () => {
            const result = await mutate(() => objectives.updateObjective(row.id, {
              ...patch.title === undefined ? {} : { title: patch.title },
              ...patch.desc === undefined ? {} : { description: patch.desc.trim() === '' ? null : patch.desc },
              ...owner === undefined ? {} : { owner },
              ...participants === undefined ? {} : { participants },
              ...period === undefined ? {} : { period },
              ...patch.confidence === undefined ? {} : { confidence: CONFIDENCE_OF[patch.confidence] },
              ...patch.done === undefined ? {} : { state: patch.done ? 'achieved' as const : 'active' as const },
            }), row.id, actor)
            if (patch.desc !== undefined) {
              await this.ctx.workspaceDomain.indexEntityRefs(
                actor.spaceId,
                { kind: GOAL_KIND, id: row.id, title: patch.title ?? row.title },
                [patch.desc],
              )
            }
            return result
          },
          ...undoable ? { inverse: () => ({ action: 'updateGoal', input: { id: row.id, patch: before } }) } : {},
        }
      }),
      this.define('archiveGoal', 'routine', 'Archive or unarchive a goal.', archiveGoalInput, (input, actor) => {
        const row = this.require(input.id, actor)
        const archived = input.archived !== false
        return {
          target: this.target(row),
          text: this.text(archived ? 'goal.archived' : 'goal.unarchived', row),
          apply: () => mutate(() => objectives.updateObjective(row.id, { archived }), row.id, actor),
          inverse: () => ({ action: 'archiveGoal', input: { id: row.id, archived: !archived } }),
        }
      }),
      this.define('deleteGoal', 'routine', 'Move a goal to trash and unlink projects when forced.', goalIdInput, (input, actor) => {
        const row = this.require(input.id, actor)
        const foreign = actor.kind === 'agent' && !(row.owner !== null && row.owner.kind === 'agent' && row.owner.resident === actor.id)
        const linkedProjects = this.linkedWorkProjects(row, actor)
        const bindings: Binding[] = linkedProjects.map(project => ({
          kind: 'project',
          id: project.id,
          label: typeof project['name'] === 'string' ? project['name'] : project.id,
          why: 'project',
        }))
        return {
          target: this.target(row),
          text: this.text('goal.deleted', row),
          ask: this.text('goal.delete-ask', row),
          ...foreign ? { authority: 'sensitive' as const } : {},
          ...bindings.length > 0 ? { bindings } : {},
          apply: async () => {
            for (const project of linkedProjects) {
              if (project['goalId'] === row.id) {
                await this.ctx.workspaceDomain.act('updateProject', { id: project.id, patch: { goalId: null } }, actor)
              }
            }
            return mutate(() => objectives.updateObjective(row.id, { trashed: true }), row.id, actor)
          },
          inverse: () => ({ action: 'restoreGoal', input: { id: row.id } }),
        }
      }),
      this.define('restoreGoal', 'routine', 'Restore a trashed goal.', goalIdInput, (input, actor) => {
        const row = this.require(input.id, actor, { trashed: true })
        if (row.trashedAt === undefined) throw invalid('goal.not-trashed')
        return {
          target: this.target(row),
          text: this.text('goal.restored', row),
          apply: () => mutate(() => objectives.updateObjective(row.id, { trashed: false }), row.id, actor),
          inverse: () => ({ action: 'deleteGoal', input: { id: row.id } }),
        }
      }),
      this.define('purgeGoal', 'sensitive', 'Permanently delete a goal and its key results.', goalIdInput, (input, actor) => {
        const row = this.require(input.id, actor, { trashed: true })
        return {
          target: this.target(row),
          text: this.text('goal.purged', row),
          ask: this.text('goal.purge-ask', row),
          consequence: { key: 'goal.purge-consequence' },
          apply: async () => {
            this.inFlightObjectives.add(row.id)
            try {
              await this.guard(async () => {
                if (objectives.objectives().some(other => other.parent === row.id)) throw new ObjectivesInvalid('the goal still has sub-goals')
                for (const result of objectives.keyResults(row.id)) await objectives.removeKeyResult(result.id, result.setBy)
                await objectives.removeObjective(row.id)
              })
            } finally {
              this.inFlightObjectives.delete(row.id)
            }
            return { value: { id: row.id }, patches: [{ kind: GOAL_KIND, id: EntityId(row.id), rev: this.revisions.drop(row.id), op: 'drop' }] }
          },
        }
      }),
      this.define('linkProject', 'routine', 'Link or unlink a project with a goal.', linkProjectInput, (input, actor) => {
        const row = this.require(input.goal, actor)
        const name = this.projectTitle(input.project, actor, input.unlink === true)
        const linked = row.projects ?? []
        const projects = input.unlink === true
          ? linked.filter(project => project !== input.project)
          : [...new Set([...linked, LinkedProjectId(input.project)])]
        return {
          target: this.target(row),
          text: this.text(input.unlink === true ? 'goal.project-unlinked' : 'goal.project-linked', row, { project: name }),
          apply: () => mutate(() => objectives.updateObjective(row.id, { projects }), row.id, actor),
          inverse: () => ({ action: 'linkProject', input: { goal: row.id, project: input.project, unlink: input.unlink !== true } }),
        }
      }),
      this.define('createKeyResult', 'routine', 'Create a numeric key result under a goal.', createKeyResultInput, (input, actor) => {
        const row = this.require(input.goal, actor)
        if (input.start === input.target) throw invalid('goal.start-equals-target')
        return {
          target: this.target(row),
          text: this.text('goal.key-result-created', row, { name: input.name }),
          apply: async () => {
            const unit = input.unit === undefined || input.unit === '' ? undefined : input.unit
            const created = await this.guard(async () => {
              const forMember = actorForMember(actor)
              const made = await objectives.createKeyResult({
                agentAuthored: actor.agentAuthored,
                ...(forMember === undefined ? {} : { forMember }),
                objectiveId: row.id, title: input.name, target: { kind: 'number', start: input.start, goal: input.target, ...unit === undefined ? {} : { unit } },
                ...input.weight === undefined ? {} : { weight: input.weight },
                ...input.current === undefined ? {} : { current: input.current },
              }, refOf(actor))
              return made
            })
            return { ...this.patch(row.id, actor), value: { id: created.id } }
          },
          inverse: outcome => ({ action: 'deleteKeyResult', input: { goal: row.id, kr: (outcome.value as { id: string }).id } }),
        }
      }),
      this.define('updateKeyResult', 'routine', 'Update a key result name, start, current value, target, or value check-in note.', updateKeyResultInput, (input, actor) => {
        const row = this.require(input.goal, actor)
        const result = this.keyResult(input.goal, input.kr)
        const { patch } = input
        const note = patch.note !== undefined && patch.note.trim() !== '' ? patch.note.trim() : undefined
        if ((patch.target !== undefined || patch.start !== undefined) && result.target.kind !== 'number') {
          throw invalid('goal.key-result-target')
        }
        if ((patch.current !== undefined || note !== undefined) && result.binding.kind !== 'manual') {
          throw invalid('goal.key-result-bound')
        }
        const nextStart = patch.start ?? (result.target.kind === 'number' ? result.target.start : 0)
        const nextTarget = patch.target ?? (result.target.kind === 'number' ? result.target.goal : 1)
        if (result.target.kind === 'number' && (patch.start !== undefined || patch.target !== undefined) && nextStart === nextTarget) {
          throw invalid('goal.start-equals-target')
        }
        const humanSet = actor.kind === 'agent' && result.setBy.kind === 'human' && (patch.target !== undefined || patch.start !== undefined)
        const before = {
          ...patch.name === undefined ? {} : { name: result.title },
          ...patch.start === undefined || result.target.kind !== 'number' ? {} : { start: result.target.start },
          ...patch.current === undefined ? {} : { current: result.current },
          ...patch.target === undefined || result.target.kind !== 'number' ? {} : { target: result.target.goal },
        }
        const hasInverse = Object.keys(before).length > 0
        return {
          target: this.target(row),
          text: this.text('goal.key-result-updated', row, { name: result.title }),
          ...humanSet ? { authority: 'sensitive' as const, ask: this.text('goal.key-result-target-ask', row, { name: result.title }) } : {},
          apply: async () => {
            const by = humanSet ? result.setBy : refOf(actor)
            await this.guard(async () => {
              if (patch.name !== undefined || patch.target !== undefined || patch.start !== undefined) {
                await objectives.updateKeyResult(result.id, {
                  ...patch.name === undefined ? {} : { title: patch.name },
                  ...(patch.target === undefined && patch.start === undefined) || result.target.kind !== 'number'
                    ? {}
                    : {
                      target: {
                        kind: 'number',
                        start: nextStart,
                        goal: nextTarget,
                        ...result.target.unit === undefined ? {} : { unit: result.target.unit },
                      },
                    },
                }, by)
              }
              if (patch.current !== undefined || note !== undefined) {
                const forMember = actorForMember(actor)
                await objectives.recordValue(
                  result.id,
                  patch.current ?? result.current,
                  refOf(actor),
                  {
                    agentAuthored: actor.agentAuthored,
                    ...(forMember === undefined ? {} : { forMember }),
                    ...(note === undefined ? {} : { note }),
                  },
                )
              }
            })
            return this.patch(row.id, actor)
          },
          ...hasInverse ? { inverse: () => ({ action: 'updateKeyResult', input: { goal: row.id, kr: result.id, patch: before } }) } : {},
        }
      }),
      this.define('deleteKeyResult', 'routine', 'Delete a key result from a goal.', deleteKeyResultInput, (input, actor) => {
        const row = this.require(input.goal, actor)
        const result = this.keyResult(input.goal, input.kr)
        const restorable = result.binding.kind === 'manual' && result.target.kind === 'number'
        const { target } = result
        return {
          target: this.target(row),
          text: this.text('goal.key-result-deleted', row, { name: result.title }),
          // The service refuses an agent that deletes a result a person defined; goal actions are open to every member,
          // so the delete runs as its definer.
          apply: () => mutate(() => objectives.removeKeyResult(result.id, result.setBy), row.id, actor),
          ...restorable && target.kind === 'number' ? {
            inverse: () => ({
              action: 'createKeyResult',
              input: {
                goal: row.id, name: result.title, start: target.start, target: target.goal, weight: result.weight, current: result.current,
                ...target.unit === undefined ? {} : { unit: target.unit },
              },
            }),
          } : {},
        }
      }),
      this.define('moveKeyResult', 'routine', 'Reorder a key result up or down within its goal.', moveKeyResultInput, (input, actor) => {
        const row = this.require(input.goal, actor)
        const list = objectives.keyResults(row.id)
        const at = list.findIndex(result => result.id === input.kr)
        if (at < 0) throw invalid('goal.key-result-not-found')
        if (at + input.by < 0 || at + input.by >= list.length) throw invalid('goal.at-edge')
        return {
          target: this.target(row),
          text: this.text('goal.key-results-reordered', row),
          apply: () => mutate(() => objectives.moveKeyResult(KeyResultId(input.kr), input.by < 0 ? 'up' : 'down'), row.id, actor),
          inverse: () => ({ action: 'moveKeyResult', input: { goal: row.id, kr: input.kr, by: -input.by } }),
        }
      }),
      this.define('checkIn', 'routine', 'Post a confidence check-in update or draft on a goal.', checkInInput, (input, actor) => {
        const row = this.require(input.goal, actor)
        const previous = row.confidence === undefined ? undefined : HEALTH_OF[row.confidence]
        return {
          target: this.target(row),
          text: this.text('goal.checked-in', row),
          apply: async () => {
            const forMember = actorForMember(actor)
            const posted = await this.guard(() => objectives.postCheckIn({
              agentAuthored: actor.agentAuthored,
              ...(forMember === undefined ? {} : { forMember }),
              objectiveId: row.id, text: input.text, confidence: CONFIDENCE_OF[input.health], draft: input.draft === true,
            }, refOf(actor)))
            return { ...this.patch(row.id, actor), value: { id: posted.id } }
          },
          inverse: outcome => ({
            action: 'deleteCheckIn',
            input: {
              goal: row.id, checkin: (outcome.value as { id: string }).id,
              ...previous === undefined || input.draft === true ? {} : { restoreHealth: previous },
            },
          }),
        }
      }),
      this.define('publishCheckIn', 'routine', 'Publish a draft check-in on a goal.', checkInTargetInput, (input, actor) => {
        const { row, found } = this.draftCheckIn(input, actor)
        return {
          target: this.target(row),
          text: this.text('goal.check-in-published', row),
          ...actor.kind === 'agent' && personOf(found.author) === actor.id ? { authority: 'never' as const } : {},
          apply: () => mutate(() => objectives.publishCheckIn(found.id), row.id, actor),
        }
      }),
      this.define('discardCheckIn', 'routine', 'Discard a draft check-in on a goal.', discardCheckInInput, (input, actor) => {
        const checkin = input.checkin ?? input.id
        if (checkin === undefined) throw invalid('goal.check-in-not-found')
        const { row, found } = this.draftCheckIn({ goal: input.goal, checkin }, actor)
        return {
          target: this.target(row),
          text: this.text('goal.check-in-discarded', row),
          apply: () => mutate(() => objectives.removeCheckIn(found.id, refOf(actor)), row.id, actor),
          inverse: () => ({
            action: 'checkIn',
            input: { goal: row.id, health: HEALTH_OF[found.confidence], text: found.text, draft: true },
          }),
        }
      }),
      this.define('deleteCheckIn', 'routine', 'Delete a posted check-in from a goal.', deleteCheckInInput, (input, actor) => {
        const row = this.require(input.goal, actor)
        const found = this.checkIn(input.goal, input.checkin)
        return {
          target: this.target(row),
          text: this.text('goal.check-in-deleted', row),
          apply: () => mutate(async () => {
            await objectives.removeCheckIn(found.id, refOf(actor))
            if (input.restoreHealth !== undefined) {
              await objectives.updateObjective(row.id, { confidence: CONFIDENCE_OF[input.restoreHealth] })
            }
          }, row.id, actor),
          inverse: () => ({
            action: 'checkIn',
            input: {
              goal: row.id, health: HEALTH_OF[found.confidence], text: found.text,
              ...found.draft === true ? { draft: true } : {},
            },
          }),
        }
      }),
    ]
  }

  private checkIn(goal: string, checkin: string): ObjectiveCheckIn {
    const found = this.ctx.objectives.checkIn(CheckInId(checkin))
    if (found?.objectiveId !== goal) throw invalid('goal.check-in-not-found')
    return found
  }

}

function isActiveTaskRecord(task: Readonly<Record<string, unknown>>): boolean {
  if (task['trashed'] === true || task['archived'] === true) return false
  const status = task['status']
  return status !== 'canceled' && status !== 'cancelled'
}

function keyResultOf(result: KeyResultView): GoalKeyResultEntity {
  const { target } = result
  const isTaskRate = target.kind === 'task-rate'
  const scaleValue = (raw: number): number => (isTaskRate ? Math.round(raw * 1000) / 10 : raw)
  const range = target.kind === 'number' || target.kind === 'currency'
    ? { start: target.start, target: target.goal }
    : isTaskRate
      ? { start: 0, target: 100 }
      : { start: 0, target: 1 }
  const current = scaleValue(result.current)
  const unit = target.kind === 'number' ? target.unit ?? '' : target.kind === 'currency' ? target.currency : isTaskRate ? '%' : ''
  const history: GoalKeyResultPoint[] = result.history.slice(-GOAL_KR_HISTORY_MAX).map(point => ({
    at: point.at,
    value: scaleValue(point.value),
    ...(point.agentAuthored === true ? { agentAuthored: true as const } : {}),
    ...(point.forMember === undefined ? {} : { forMember: point.forMember }),
    ...(point.note === undefined ? {} : { note: point.note }),
    ...(point.by === 'binding' ? {} : { by: personOf(point.by) }),
  }))
  return {
    id: result.id, name: result.title, unit, start: range.start, current, target: range.target,
    weight: result.weight,
    progress: result.progress,
    ...result.binding.kind === 'manual' ? {} : { auto: true as const },
    updatedAt: result.lastChange.at,
    ...result.lastChange.by === 'binding' ? {} : { updatedBy: personOf(result.lastChange.by) },
    history,
  }
}

function checkInOf(row: ObjectiveCheckIn): GoalCheckInEntity {
  return {
    ...(row.agentAuthored === true ? { agentAuthored: true as const } : {}),
    ...(row.forMember === undefined ? {} : { forMember: row.forMember }),
    id: row.id, who: personOf(row.author), health: HEALTH_OF[row.confidence], text: row.text, at: row.at,
    ...row.draft === true ? { draft: true as const } : {},
  }
}
