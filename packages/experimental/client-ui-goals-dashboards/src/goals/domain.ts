/**
 * Host owner of the `goal` workspace kind: the entity reader and the goal actions over `ctx.objectives`. The objectives
 * service stays the storage owner; this class validates, maps ids and enums, plans activity text and undo, and serves the
 * shared-task-rate binding resolver of the Space.
 * @module @moonweaveai/dsh-experimental-client-ui-goals-dashboards/goals/domain
 */

import { Context } from '@moonweaveai/cordis'
import {
  CheckInId, KeyResultId, LinkedProjectId, MAX_CHECK_IN_NOTE_CHARS, MAX_MAGNITUDE, MAX_UNIT_CHARS, ObjectiveId,
  KeyResultBound, ObjectivesAuthorityDenied, ObjectivesInvalid, ObjectivesLimitExceeded,
  type BindingReading, type KeyResultView, type MemberRef, type Objective, type ObjectiveCheckIn, type ObjectiveConfidence,
} from '@moonweaveai/dsh-experimental-objectives'
import { ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import type {} from '@moonweaveai/dsh-experimental-resident'
import type {} from '@moonweaveai/dsh-space'
import {
  EntityId, WorkspaceActionInvalid, type ActionDefinition, type ActionPlan, type ApplyOutcome, type EntityFilter, type EntityPage,
  type I18nText, type WorkspaceActor, type WorkspaceEntity,
} from '@moonweaveai/dsh-experimental-workspace-domain'
import type {} from '@moonweaveai/dsh-experimental-workspace-domain'
import type { JsonValue } from '@moonweaveai/dsh-util-values'
import { z } from 'zod'
import { canInheritSpaceAccess } from '../space-access.ts'
import { canServeLocalSpace, type LocalPageScope } from '../local-space.ts'
import { GOAL_KIND, GOAL_TITLE_MAX, type GoalCheckInEntity, type GoalFields, type GoalHealth, type GoalKeyResultEntity } from './entity.ts'

/** Space binding of the goals Host. Objectives have no per-record Space identity, so one Space owns them all. */
export interface GoalsDomainConfig extends LocalPageScope {
  /** Space whose members read and change the shared objectives. */
  readonly spaceId: string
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
const DAY_MS = 86_400_000
const DEFAULT_SPAN_DAYS = 90

const id = z.string().trim().min(1).max(256)
const title = z.string().trim().min(1).max(GOAL_TITLE_MAX)
const health = z.enum(['on', 'risk', 'off'])
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
const magnitude = z.number().min(-MAX_MAGNITUDE).max(MAX_MAGNITUDE)
const people = z.array(id).max(500)

const createGoalInput = z.object({
  title, desc: z.string().max(2000).optional(), owner: id.optional(), end: isoDate.optional(), people: people.optional(),
  projects: z.array(id).max(200).optional(),
})
const updateGoalInput = z.object({
  id,
  patch: z.object({
    title: title.optional(), desc: z.string().max(2000).optional(), owner: id.optional(), end: isoDate.optional(),
    people: people.optional(),
    confidence: health.optional(), done: z.boolean().optional(),
  }).refine(patch => Object.keys(patch).length > 0, 'an update names at least one field'),
})
const archiveGoalInput = z.object({ id, archived: z.boolean().optional() })
const goalIdInput = z.object({ id })
const linkProjectInput = z.object({ goal: id, project: id, unlink: z.boolean().optional() })
const createKeyResultInput = z.object({
  goal: id, name: z.string().trim().min(1).max(200), start: magnitude, target: magnitude,
  unit: z.string().trim().max(MAX_UNIT_CHARS).optional(), current: magnitude.optional(),
})
const updateKeyResultInput = z.object({
  goal: id, kr: id,
  patch: z.object({ name: z.string().trim().min(1).max(200).optional(), current: magnitude.optional(), target: magnitude.optional() })
    .refine(patch => Object.keys(patch).length > 0, 'an update names at least one field'),
})
const deleteKeyResultInput = z.object({ goal: id, kr: id })
const moveKeyResultInput = z.object({ goal: id, kr: id, by: z.union([z.literal(-1), z.literal(1)]) })
const checkInInput = z.object({
  goal: id, health, text: z.string().trim().min(1).max(MAX_CHECK_IN_NOTE_CHARS), draft: z.boolean().optional(),
})
const checkInTargetInput = z.object({ goal: id, checkin: id })
const deleteCheckInInput = checkInTargetInput.extend({ restoreHealth: health.optional() })

type Outcome<R = JsonValue> = ApplyOutcome<R>

function invalid(key: string, params?: Record<string, string | number>): WorkspaceActionInvalid {
  return new WorkspaceActionInvalid(params === undefined ? { key } : { key, params })
}

function refOf(actor: WorkspaceActor): MemberRef {
  return actor.kind === 'human' ? { kind: 'human', principal: actor.id } : { kind: 'agent', resident: ResidentId(actor.id) }
}

/** Person id of a member reference: the principal of a person, the resident id of an agent. */
function personOf(ref: MemberRef): string {
  return ref.kind === 'human' ? ref.principal : ref.resident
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

/**
 * The `goal` kind owner. Mount one per bound Space. It registers the kind, its actions, and the shared-task-rate
 * resolver as effects of the plugin fiber.
 */
export class GoalsDomain {
  static readonly inject = goalsDomainInject
  private readonly revisions = new GoalRevisions()

  /**
   * @param ctx - Host context with the services in {@link goalsDomainInject}.
   * @param config - Space binding.
   */
  constructor(private readonly ctx: Context, private readonly config: GoalsDomainConfig) {
    ctx.effect(() => this.register(), 'goals: workspace kind')
  }

  private register(): () => void {
    const { config } = this
    const disposers = [
      this.ctx.objectives.registerResolver('task-rate', {
        // oxlint-disable-next-line typescript/require-await -- async turns synchronous failures into rejections
        resolve: async (binding, { signal }) => {
          if (binding.kind !== 'task-rate' || binding.scope.kind !== 'space-shared-tasks' || binding.scope.id !== config.spaceId) {
            return { missing: true }
          }
          return this.sharedTaskRate(signal)
        },
      }),
      this.ctx.workspaceDomain.registerKind(GOAL_KIND, {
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
    return row === undefined ? undefined : this.entity(row)
  }

  private serves(actor: WorkspaceActor): boolean {
    return actor.spaceId === this.config.spaceId && canServeLocalSpace(this.ctx, this.config)
  }

  private entity(row: Objective): WorkspaceEntity {
    const { objectives } = this.ctx
    const krs = objectives.keyResults(row.id).map(keyResultOf)
    const checkins = objectives.checkIns(row.id).map(checkInOf)
    const fields: GoalFields = {
      title: row.title,
      owner: row.owner.kind === 'circle' ? null : personOf(row.owner),
      people: (row.participants ?? []).map(personOf),
      startsAt: row.period.startsAt,
      endsAt: row.period.endsAt,
      state: row.state,
      projects: [...row.projects ?? []],
      krs,
      checkins,
      ...(row.description === undefined ? {} : { desc: row.description }),
      ...(row.owner.kind === 'circle' ? { ownerCircle: row.owner.circle } : {}),
      ...(row.confidence === undefined ? {} : { confidence: HEALTH_OF[row.confidence] }),
      ...(row.archived === true ? { archived: true as const } : {}),
      ...(row.trashedAt === undefined ? {} : { trashedAt: row.trashedAt }),
      ...(row.createdBy === undefined ? {} : { by: personOf(row.createdBy) }),
    }
    const floor = Math.max(row.updatedAt, row.trashedAt ?? 0, ...krs.map(kr => kr.updatedAt), ...checkins.map(checkIn => checkIn.at))
    const rev = this.revisions.stamp(row.id, JSON.stringify(fields), floor)
    return { id: EntityId(row.id), rev, ...fields }
  }

  private patch(goal: string): Outcome<{ readonly id: string }> {
    const row = this.require(goal, { trashed: true })
    const { rev } = this.entity(row)
    return { value: { id: goal }, patches: [{ kind: GOAL_KIND, id: EntityId(goal), rev, op: 'put' }] }
  }

  private require(goal: string, options: { readonly trashed?: boolean } = {}): Objective {
    const row = this.ctx.objectives.objective(ObjectiveId(goal))
    if (row === undefined) throw invalid('goal.not-found')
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

  /** Active project pages of the Space the goal may report on. */
  private projectTitle(project: string, actor: WorkspaceActor): string {
    const page = this.ctx.spaceRegistry.getPage(project)
    if (page?.spaceId !== actor.spaceId || page.kind !== 'organization' || page.organizationRole !== 'project' || page.lifecycle !== 'active') {
      throw invalid('goal.project-unknown', { project })
    }
    return page.title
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

  private sharedTaskRate(signal: AbortSignal): BindingReading {
    const registry = this.ctx.spaceRegistry
    const { spaceId } = this.config
    const members = registry.listMembers(spaceId).filter((member) => {
      const principal = registry.getPrincipal(member.principalId)
      return member.status === 'active' && (principal?.kind === 'account' || principal?.kind === 'local-user')
    })
    if (members.length === 0) return { denominator: 0 }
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
    name: string, authority: ActionDefinition<I, R>['authority'], input: ActionDefinition<I, R>['input'],
    plan: (input: I, actor: WorkspaceActor) => ActionPlan<R>,
  ): () => void {
    return this.ctx.workspaceDomain.registerAction(name, { authority, input, plan: (value, actor) => {
      if (!this.serves(actor)) throw invalid('goal.space-unbound')
      return plan(value, actor)
    } })
  }

  private target(row: Objective): ActionPlan['target'] {
    return { kind: GOAL_KIND, id: EntityId(row.id), label: row.title }
  }

  private text(key: string, row: Objective, extra: Record<string, string | number> = {}): I18nText {
    return { key, params: { title: row.title, ...extra } }
  }

  private draftCheckIn(input: { readonly goal: string; readonly checkin: string }): { readonly row: Objective; readonly found: ReturnType<GoalsDomain['checkIn']> } {
    const row = this.require(input.goal)
    const found = this.checkIn(input.goal, input.checkin)
    if (found.draft !== true) throw invalid('goal.check-in-not-draft')
    return { row, found }
  }

  private actions(): (() => void)[] {
    const { objectives } = this.ctx
    const mutate = async (run: () => Promise<unknown>, goal: string): Promise<Outcome<{ readonly id: string }>> => {
      await this.guard(run)
      return this.patch(goal)
    }
    return [
      this.define('createGoal', 'routine', createGoalInput, (input, actor) => {
        const owner = input.owner === undefined ? refOf(actor) : this.member(input.owner, actor)
        const participants = this.members(input.people ?? [], actor)
        const projects = (input.projects ?? []).map((project) => { this.projectTitle(project, actor); return LinkedProjectId(project) })
        const now = Date.now()
        return {
          target: { kind: GOAL_KIND, id: EntityId('new'), label: input.title },
          text: { key: 'goal.created', params: { title: input.title } },
          apply: async () => {
            const created = await this.guard(() => objectives.createObjective({
              title: input.title, owner, participants, projects, state: 'active', createdBy: refOf(actor),
              ...input.desc === undefined || input.desc.trim() === '' ? {} : { description: input.desc },
              period: { startsAt: now, endsAt: input.end === undefined ? now + DEFAULT_SPAN_DAYS * DAY_MS : endsAtOf(input.end) },
            }))
            return { ...this.patch(created.id), value: { id: created.id } }
          },
          inverse: outcome => ({ action: 'purgeGoal', input: { id: (outcome.value as { id: string }).id } }),
        }
      }),
      this.define('updateGoal', 'routine', updateGoalInput, (input, actor) => {
        const row = this.require(input.id)
        const { patch } = input
        const owner = patch.owner === undefined ? undefined : this.member(patch.owner, actor)
        const keep = row.participants ?? []
        const participants = patch.people === undefined ? undefined : this.members(patch.people, actor, keep)
        const period = patch.end === undefined ? undefined : { startsAt: row.period.startsAt, endsAt: endsAtOf(patch.end) }
        const before: Record<string, JsonValue> = {}
        if (patch.title !== undefined) before['title'] = row.title
        if (patch.desc !== undefined) before['desc'] = row.description ?? ''
        if (owner !== undefined) before['owner'] = personOf(row.owner as MemberRef)
        if (patch.people !== undefined) before['people'] = keep.map(personOf)
        if (patch.end !== undefined) before['end'] = new Date(row.period.endsAt).toISOString().slice(0, 10)
        if (patch.confidence !== undefined && row.confidence !== undefined) before['confidence'] = HEALTH_OF[row.confidence]
        if (patch.done !== undefined) before['done'] = row.state === 'achieved'
        const undoable = patch.confidence === undefined || row.confidence !== undefined
        return {
          target: this.target(row),
          text: this.text('goal.updated', row),
          apply: () => mutate(() => objectives.updateObjective(row.id, {
            ...patch.title === undefined ? {} : { title: patch.title },
            ...patch.desc === undefined ? {} : { description: patch.desc.trim() === '' ? null : patch.desc },
            ...owner === undefined ? {} : { owner },
            ...participants === undefined ? {} : { participants },
            ...period === undefined ? {} : { period },
            ...patch.confidence === undefined ? {} : { confidence: CONFIDENCE_OF[patch.confidence] },
            ...patch.done === undefined ? {} : { state: patch.done ? 'achieved' as const : 'active' as const },
          }), row.id),
          ...undoable ? { inverse: () => ({ action: 'updateGoal', input: { id: row.id, patch: before } }) } : {},
        }
      }),
      this.define('archiveGoal', 'routine', archiveGoalInput, (input) => {
        const row = this.require(input.id)
        const archived = input.archived !== false
        return {
          target: this.target(row),
          text: this.text(archived ? 'goal.archived' : 'goal.unarchived', row),
          apply: () => mutate(() => objectives.updateObjective(row.id, { archived }), row.id),
          inverse: () => ({ action: 'archiveGoal', input: { id: row.id, archived: !archived } }),
        }
      }),
      this.define('deleteGoal', 'routine', goalIdInput, (input, actor) => {
        const row = this.require(input.id)
        const foreign = actor.kind === 'agent' && !(row.owner.kind === 'agent' && row.owner.resident === actor.id)
        return {
          target: this.target(row),
          text: this.text('goal.deleted', row),
          ask: this.text('goal.delete-ask', row),
          ...foreign ? { authority: 'sensitive' as const } : {},
          apply: () => mutate(() => objectives.updateObjective(row.id, { trashed: true }), row.id),
          inverse: () => ({ action: 'restoreGoal', input: { id: row.id } }),
        }
      }),
      this.define('restoreGoal', 'routine', goalIdInput, (input) => {
        const row = this.require(input.id, { trashed: true })
        if (row.trashedAt === undefined) throw invalid('goal.not-trashed')
        return {
          target: this.target(row),
          text: this.text('goal.restored', row),
          apply: () => mutate(() => objectives.updateObjective(row.id, { trashed: false }), row.id),
          inverse: () => ({ action: 'deleteGoal', input: { id: row.id } }),
        }
      }),
      this.define('purgeGoal', 'sensitive', goalIdInput, (input) => {
        const row = this.require(input.id, { trashed: true })
        return {
          target: this.target(row),
          text: this.text('goal.purged', row),
          ask: this.text('goal.purge-ask', row),
          consequence: { key: 'goal.purge-consequence' },
          apply: async () => {
            await this.guard(async () => {
              if (objectives.objectives().some(other => other.parent === row.id)) throw new ObjectivesInvalid('the goal still has sub-goals')
              for (const result of objectives.keyResults(row.id)) await objectives.removeKeyResult(result.id, result.setBy)
              await objectives.removeObjective(row.id)
            })
            return { value: { id: row.id }, patches: [{ kind: GOAL_KIND, id: EntityId(row.id), rev: this.revisions.drop(row.id), op: 'drop' }] }
          },
        }
      }),
      this.define('linkProject', 'routine', linkProjectInput, (input, actor) => {
        const row = this.require(input.goal)
        const name = this.projectTitle(input.project, actor)
        const linked = row.projects ?? []
        const projects = input.unlink === true
          ? linked.filter(project => project !== input.project)
          : [...new Set([...linked, LinkedProjectId(input.project)])]
        return {
          target: this.target(row),
          text: this.text(input.unlink === true ? 'goal.project-unlinked' : 'goal.project-linked', row, { project: name }),
          apply: () => mutate(() => objectives.updateObjective(row.id, { projects }), row.id),
          inverse: () => ({ action: 'linkProject', input: { goal: row.id, project: input.project, unlink: input.unlink !== true } }),
        }
      }),
      this.define('createKeyResult', 'routine', createKeyResultInput, (input, actor) => {
        const row = this.require(input.goal)
        if (input.start === input.target) throw invalid('goal.start-equals-target')
        return {
          target: this.target(row),
          text: this.text('goal.key-result-created', row, { name: input.name }),
          apply: async () => {
            const unit = input.unit === undefined || input.unit === '' ? undefined : input.unit
            const created = await this.guard(async () => {
              const made = await objectives.createKeyResult({
                objectiveId: row.id, title: input.name, target: { kind: 'number', start: input.start, goal: input.target, ...unit === undefined ? {} : { unit } },
                ...input.current === undefined ? {} : { current: input.current },
              }, refOf(actor))
              return made
            })
            return { ...this.patch(row.id), value: { id: created.id } }
          },
          inverse: outcome => ({ action: 'deleteKeyResult', input: { goal: row.id, kr: (outcome.value as { id: string }).id } }),
        }
      }),
      this.define('updateKeyResult', 'routine', updateKeyResultInput, (input, actor) => {
        const row = this.require(input.goal)
        const result = this.keyResult(input.goal, input.kr)
        const { patch } = input
        if (patch.target !== undefined && result.target.kind !== 'number') throw invalid('goal.key-result-target')
        if (patch.current !== undefined && result.binding.kind !== 'manual') throw invalid('goal.key-result-bound')
        const start = result.target.kind === 'number' ? result.target.start : 0
        if (patch.target === start) throw invalid('goal.start-equals-target')
        const humanSet = actor.kind === 'agent' && result.setBy.kind === 'human' && patch.target !== undefined
        const before = {
          ...patch.name === undefined ? {} : { name: result.title },
          ...patch.current === undefined ? {} : { current: result.current },
          ...patch.target === undefined || result.target.kind !== 'number' ? {} : { target: result.target.goal },
        }
        return {
          target: this.target(row),
          text: this.text('goal.key-result-updated', row, { name: result.title }),
          ...humanSet ? { authority: 'sensitive' as const, ask: this.text('goal.key-result-target-ask', row, { name: result.title }) } : {},
          apply: async () => {
            const by = humanSet ? result.setBy : refOf(actor)
            await this.guard(async () => {
              if (patch.name !== undefined || patch.target !== undefined) {
                await objectives.updateKeyResult(result.id, {
                  ...patch.name === undefined ? {} : { title: patch.name },
                  ...patch.target === undefined || result.target.kind !== 'number'
                    ? {} : { target: { kind: 'number', start: result.target.start, goal: patch.target, ...result.target.unit === undefined ? {} : { unit: result.target.unit } } },
                }, by)
              }
              if (patch.current !== undefined) await objectives.recordValue(result.id, patch.current, refOf(actor))
            })
            return this.patch(row.id)
          },
          inverse: () => ({ action: 'updateKeyResult', input: { goal: row.id, kr: result.id, patch: before } }),
        }
      }),
      this.define('deleteKeyResult', 'routine', deleteKeyResultInput, (input) => {
        const row = this.require(input.goal)
        const result = this.keyResult(input.goal, input.kr)
        const restorable = result.binding.kind === 'manual' && result.target.kind === 'number'
        const { target } = result
        return {
          target: this.target(row),
          text: this.text('goal.key-result-deleted', row, { name: result.title }),
          // The service refuses an agent that deletes a result a person defined; goal actions are open to every member,
          // so the delete runs as its definer.
          apply: () => mutate(() => objectives.removeKeyResult(result.id, result.setBy), row.id),
          ...restorable && target.kind === 'number' ? {
            inverse: () => ({
              action: 'createKeyResult',
              input: {
                goal: row.id, name: result.title, start: target.start, target: target.goal, current: result.current,
                ...target.unit === undefined ? {} : { unit: target.unit },
              },
            }),
          } : {},
        }
      }),
      this.define('moveKeyResult', 'routine', moveKeyResultInput, (input) => {
        const row = this.require(input.goal)
        const list = objectives.keyResults(row.id)
        const at = list.findIndex(result => result.id === input.kr)
        if (at < 0) throw invalid('goal.key-result-not-found')
        if (at + input.by < 0 || at + input.by >= list.length) throw invalid('goal.at-edge')
        return {
          target: this.target(row),
          text: this.text('goal.key-results-reordered', row),
          apply: () => mutate(() => objectives.moveKeyResult(KeyResultId(input.kr), input.by < 0 ? 'up' : 'down'), row.id),
          inverse: () => ({ action: 'moveKeyResult', input: { goal: row.id, kr: input.kr, by: -input.by } }),
        }
      }),
      this.define('checkIn', 'routine', checkInInput, (input, actor) => {
        const row = this.require(input.goal)
        const previous = row.confidence === undefined ? undefined : HEALTH_OF[row.confidence]
        return {
          target: this.target(row),
          text: this.text('goal.checked-in', row),
          apply: async () => {
            const posted = await this.guard(() => objectives.postCheckIn({
              objectiveId: row.id, text: input.text, confidence: CONFIDENCE_OF[input.health], draft: input.draft === true,
            }, refOf(actor)))
            return { ...this.patch(row.id), value: { id: posted.id } }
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
      this.define('publishCheckIn', 'routine', checkInTargetInput, (input, actor) => {
        const { row, found } = this.draftCheckIn(input)
        return {
          target: this.target(row),
          text: this.text('goal.check-in-published', row),
          ...actor.kind === 'agent' && personOf(found.author) === actor.id ? { authority: 'never' as const } : {},
          apply: () => mutate(() => objectives.publishCheckIn(found.id), row.id),
        }
      }),
      this.define('discardCheckIn', 'routine', checkInTargetInput, (input, actor) => {
        const { row, found } = this.draftCheckIn(input)
        return {
          target: this.target(row),
          text: this.text('goal.check-in-discarded', row),
          apply: () => mutate(() => objectives.removeCheckIn(found.id, refOf(actor)), row.id),
        }
      }),
      this.define('deleteCheckIn', 'routine', deleteCheckInInput, (input, actor) => {
        const row = this.require(input.goal)
        const found = this.checkIn(input.goal, input.checkin)
        return {
          target: this.target(row),
          text: this.text('goal.check-in-deleted', row),
          apply: () => mutate(async () => {
            await objectives.removeCheckIn(found.id, refOf(actor))
            if (input.restoreHealth !== undefined) {
              await objectives.updateObjective(row.id, { confidence: CONFIDENCE_OF[input.restoreHealth] })
            }
          }, row.id),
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

function keyResultOf(result: KeyResultView): GoalKeyResultEntity {
  const { target } = result
  const range = target.kind === 'number' || target.kind === 'currency' ? { start: target.start, target: target.goal } : { start: 0, target: 1 }
  const unit = target.kind === 'number' ? target.unit ?? '' : target.kind === 'currency' ? target.currency : target.kind === 'task-rate' ? '%' : ''
  return {
    id: result.id, name: result.title, unit, start: range.start, current: result.current, target: range.target,
    ...result.binding.kind === 'manual' ? {} : { auto: true as const },
    updatedAt: result.lastChange.at,
    ...result.lastChange.by === 'binding' ? {} : { updatedBy: personOf(result.lastChange.by) },
  }
}

function checkInOf(row: ObjectiveCheckIn): GoalCheckInEntity {
  return {
    id: row.id, who: personOf(row.author), health: HEALTH_OF[row.confidence], text: row.text, at: row.at,
    ...row.draft === true ? { draft: true as const } : {},
  }
}
