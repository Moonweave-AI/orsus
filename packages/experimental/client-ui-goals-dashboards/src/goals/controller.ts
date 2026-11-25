/** Adapter from the Host's objectives service to one explicitly configured Space. */
import { Context } from '@moonweaveai/cordis'
import {
  KeyResultBound, KeyResultNotFound, KeyResultId, MAX_CHECK_IN_NOTE_CHARS, MAX_MAGNITUDE, MAX_STATEMENT_CHARS,
  MAX_TITLE_CHARS, MAX_UNIT_CHARS, OBJECTIVE_CONFIDENCES, OBJECTIVE_STATES, ObjectiveId, ObjectiveNotFound, ObjectivesInvalid,
  ObjectivesLimitExceeded, type BindingReading, type Objective, type ObjectiveNode, type ObjectiveWriteCheck } from '@moonweaveai/dsh-experimental-objectives'
import type { VerifiedSpaceMember } from '@moonweaveai/dsh-experimental-space-peer-auth'
import type {} from '@moonweaveai/dsh-space'
import { Remote, RemoteError, TypertRemoteService } from '@moonweaveai/dsh-typert-protocol'
import z from '@moonweaveai/schemastery'
import type {
  GoalsAddResultRequest, GoalsArchiveRequest, GoalsCheckInRequest, GoalsCreateRequest, GoalsMutationReceipt, GoalsNode,
  GoalsNorthStarRequest, GoalsNorthStarView, GoalsRemoveRequest, GoalsUpdateRequest, GoalsView,
} from './types.ts'

import { canInheritSpaceAccess } from '../dashboards/project.ts'
import { canServeLocalSpace, type LocalPageScope } from '../local-space.ts'

/** Goals configuration after validation. Objectives have no per-record Space identity. */
export interface GoalsConfig {
  /** Space whose verified members may read this Host's shared objectives. */
  readonly spaceId: string
}

/** Required deployment binding; an empty or whitespace-padded id is rejected at load. */
export const Config = z.object({ spaceId: z.string().pattern(/^\S+$/).required() })

/** Required Host services. */
export const inject = ['objectives', 'verifiedSpaceMember', 'spaceRegistry']

/** A separate Remote namespace avoids replacing the objectives Service Provider. */
export class GoalsController extends TypertRemoteService {
  static readonly inject = inject

  /**
   * @param ctx - Host with objectives and verified Space peer authentication.
   * @param config - validated Space binding.
   */
  constructor(ctx: Context, private readonly config: GoalsConfig & LocalPageScope) {
    super(ctx, 'goalsPage')
    ctx.effect(() => ctx.objectives.registerResolver('task-rate', {
      resolve: async (binding, { signal }) => {
        if (binding.kind !== 'task-rate' || binding.scope.kind !== 'space-shared-tasks' || binding.scope.id !== config.spaceId) {
          return { missing: true }
        }
        return this.sharedTaskRate(signal)
      },
    }), 'Goals shared task completion rate')
  }

  /**
   * Read goals only after rechecking the caller's current Space membership.
   * No bindings are refreshed and no records are changed by this call.
   * @param signal - cancels reads when the request ends.
   * @returns the north star and tree without binding definitions or history actors.
   * @throws RemoteError for missing authentication or a different Space.
   */
  @Remote
  async getTree(signal: AbortSignal): Promise<GoalsView> {
    signal.throwIfAborted()
    const member = this.member()
    const canCreate = this.canWrite(member)
    const viewer = canCreate ? member.principalId : undefined
    const northStar = this.ctx.objectives.northStar()
    const signalRisks = new Map<string, number>()
    const preferences = this.ctx.get('signalRadarPreferences')
    for (const [, risk] of preferences?.table('risks').entries() ?? []) {
      signal.throwIfAborted()
      if (risk.spaceId === member.spaceId) signalRisks.set(risk.objectiveId, (signalRisks.get(risk.objectiveId) ?? 0) + 1)
    }
    const roots = this.ctx.objectives.tree().map(node => project(node, signal, viewer, signalRisks, principal =>
      this.ctx.spaceRegistry.getPrincipal(principal)?.displayName))
    signal.throwIfAborted()
    return {
      roots, viewer: member.principalId, canCreate,
      ...northStar === undefined ? {} : { northStar: this.northStarView(northStar) },
      ...(canCreate ? { ownerChoices: this.owners(member) } : {}),
    }
  }

  /**
   * Set or update the Space's north star statement as the active human member.
   * @param request - north star title and statement.
   * @param signal - stops the operation before the write begins when canceled.
   * @returns the stored north star title and statement.
   */
  @Remote
  async setNorthStar(request: GoalsNorthStarRequest, signal: AbortSignal): Promise<GoalsNorthStarView> {
    signal.throwIfAborted()
    const member = this.editor()
    const { title, statement, metric } = request ?? {}
    if (!validTitle(title) || typeof statement !== 'string' || statement.trim().length === 0 || statement.trim().length > MAX_STATEMENT_CHARS) {
      throw invalid()
    }
    if (metric !== undefined && metric !== null && !validTitle(metric)) throw invalid()
    try {
      const saved = await this.ctx.objectives.setNorthStar({
        title: title.trim(), statement: statement.trim(), ...(metric === undefined ? {} : { metric }),
      }, this.actor(member))
      return this.northStarView(saved)
    } catch (error) {
      if (error instanceof ObjectivesInvalid) throw invalid()
      throw error
    }
  }

  /**
   * Update an owned objective's title or lifecycle state.
   * @param request - objective identifier and fields to update.
   * @param signal - stops the operation before the write begins when canceled.
   * @returns the updated objective identifier.
   */
  @Remote
  async updateObjective(request: GoalsUpdateRequest, signal: AbortSignal): Promise<GoalsMutationReceipt> {
    signal.throwIfAborted()
    const member = this.editor()
    const { objectiveId, title, state, startsAt, endsAt, ownerId, confidence } = request ?? {}
    if (!validId(objectiveId)) throw invalid()
    if (title !== undefined && !validTitle(title)) throw invalid()
    if (state !== undefined && !OBJECTIVE_STATES.includes(state)) throw invalid()
    if (confidence != null && !OBJECTIVE_CONFIDENCES.includes(confidence)) throw invalid()
    const hasPeriod = startsAt !== undefined || endsAt !== undefined
    let period: { startsAt: number; endsAt: number } | undefined
    if (hasPeriod) {
      if (!validDate(startsAt) || !validDate(endsAt) || startsAt >= endsAt) throw invalid()
      period = { startsAt, endsAt }
    }
    if (title === undefined && state === undefined && period === undefined && ownerId === undefined && confidence === undefined) {
      throw invalid()
    }
    const id = ObjectiveId(objectiveId)
    this.requireOwned(id, member)
    const owner = ownerId === undefined ? undefined : this.goalOwner(member, ownerId)
    return this.mutate(() => this.ctx.objectives.updateObjective(id, {
      ...(title === undefined ? {} : { title: title.trim() }),
      ...(state === undefined ? {} : { state }),
      ...(period === undefined ? {} : { period }),
      ...(owner === undefined ? {} : { owner }),
      ...(confidence === undefined ? {} : { confidence }),
    }, this.ownedWrite(member, signal, ownerId)))
  }

  /**
   * Remove an owned objective.
   * @param request - objective identifier to remove.
   * @param signal - stops the operation before the write begins when canceled.
   * @returns the removed objective identifier.
   */
  @Remote
  async removeObjective(request: GoalsRemoveRequest, signal: AbortSignal): Promise<GoalsMutationReceipt> {
    signal.throwIfAborted()
    const member = this.editor()
    const { objectiveId } = request ?? {}
    if (!validId(objectiveId)) throw invalid()
    const id = ObjectiveId(objectiveId)
    this.requireOwned(id, member)
    try {
      await this.ctx.objectives.removeObjective(id, this.ownedWrite(member, signal))
      return { id }
    } catch (error) {
      if (error instanceof ObjectivesInvalid) throw invalid()
      throw error
    }
  }

  /**
   * Hide an owned objective without dropping its measurements, or restore it to the tree.
   * @param request - objective identifier and desired archived state.
   * @param signal - cancels before lock-time authorization.
   * @returns the retained objective identifier.
   */
  @Remote
  async setArchived(request: GoalsArchiveRequest, signal: AbortSignal): Promise<GoalsMutationReceipt> {
    signal.throwIfAborted()
    const member = this.editor()
    const { objectiveId, archived } = request ?? {}
    if (!validId(objectiveId) || typeof archived !== 'boolean') throw invalid()
    const id = ObjectiveId(objectiveId)
    return this.mutate(() => this.ctx.objectives.updateObjective(id, { archived }, (current) => {
      signal.throwIfAborted()
      const active = this.member()
      if (active.principalId !== member.principalId || !this.canWrite(active)
        || current.owner.kind !== 'human' || current.owner.principal !== member.principalId) throw forbidden()
    }))
  }

  /**
   * Create a top-level objective owned by the active, verified human member.
   * @param request - objective title and reporting period in epoch milliseconds.
   * @param signal - stops the operation before the write begins when the request is canceled.
   * @returns the identifier of the new objective.
   */
  @Remote
  async createObjective(request: GoalsCreateRequest, signal: AbortSignal): Promise<GoalsMutationReceipt> {
    signal.throwIfAborted()
    const member = this.editor()
    const { title, startsAt, endsAt, ownerId, confidence } = request ?? {}
    if (!validTitle(title) || !validDate(startsAt) || !validDate(endsAt) || startsAt >= endsAt) throw invalid()
    if (confidence !== undefined && !OBJECTIVE_CONFIDENCES.includes(confidence)) throw invalid()
    return this.mutate(() => this.ctx.objectives.createObjective({
      title: title.trim(), period: { startsAt, endsAt }, state: 'active',
      owner: ownerId === undefined ? this.actor(member) : this.goalOwner(member, ownerId),
      ...(confidence === undefined ? {} : { confidence }),
    }))
  }

  /**
   * Add a key result to the caller's own objective.
   * @param request - objective identifier, result title, and measurement source.
   * @param signal - stops the operation before the write begins when the request is canceled.
   * @returns the identifier of the new key result.
   */
  @Remote
  async addKeyResult(request: GoalsAddResultRequest, signal: AbortSignal): Promise<GoalsMutationReceipt> {
    signal.throwIfAborted()
    const member = this.editor()
    const { objectiveId, title } = request ?? {}
    if (!validId(objectiveId) || !validTitle(title)) throw invalid()
    const id = ObjectiveId(objectiveId)
    this.requireOwned(id, member)
    const actor = this.actor(member)
    const authorize = this.ownedWrite(member, signal)
    if (request.source === 'shared-task-rate') {
      return this.mutate(async () => {
        const created = await this.ctx.objectives.createKeyResult({
          objectiveId: id, title: title.trim(), target: { kind: 'task-rate' },
          binding: { kind: 'task-rate', scope: { kind: 'space-shared-tasks', id: member.spaceId } },
        }, actor, authorize)
        await this.ctx.objectives.refresh(created.id)
        return created
      })
    }
    if (request.source !== undefined && request.source !== 'manual') throw invalid()
    const { start, goal, unit } = request
    if (!validValue(start) || !validValue(goal) || start === goal
      || (unit !== undefined && (typeof unit !== 'string' || unit.trim().length > MAX_UNIT_CHARS))) throw invalid()
    return this.mutate(() => this.ctx.objectives.createKeyResult({
      objectiveId: id, title: title.trim(), target: { kind: 'number', start, goal, ...(unit === undefined || unit.trim() === '' ? {} : { unit: unit.trim() }) },
    }, actor, authorize))
  }

  /**
   * Record a manual result for an objective the caller owns and attribute the sample to that member.
   * @param request - key result identifier and observed numerical value.
   * @param signal - stops the operation before the write begins when the request is canceled.
   * @returns the identifier of the updated key result.
   */
  @Remote
  async checkIn(request: GoalsCheckInRequest, signal: AbortSignal): Promise<GoalsMutationReceipt> {
    signal.throwIfAborted()
    const member = this.editor()
    const { resultId, value, note } = request ?? {}
    if (!validId(resultId) || !validValue(value) || (note !== undefined &&
      (typeof note !== 'string' || note.trim().length > MAX_CHECK_IN_NOTE_CHARS))) throw invalid()
    const result = this.ctx.objectives.keyResult(KeyResultId(resultId))
    if (result === undefined || result.binding.kind !== 'manual') throw forbidden()
    this.requireOwned(result.objectiveId, member)
    const context = note?.trim()
    return this.mutate(() => this.ctx.objectives.recordValue(result.id, value, this.actor(member), {
      authorize: this.ownedWrite(member, signal), ...(context === undefined || context === '' ? {} : { note: context }),
    }))
  }

  /**
   * Remove a result set by the current human from their own objective.
   * @param request - key result identifier.
   * @param signal - cancels before the write is admitted.
   * @returns the removed result identifier.
   */
  @Remote
  async removeKeyResult(request: { readonly resultId: string }, signal: AbortSignal): Promise<GoalsMutationReceipt> {
    signal.throwIfAborted()
    const member = this.editor()
    const { resultId } = request ?? {}
    if (!validId(resultId)) throw invalid()
    const result = this.ctx.objectives.keyResult(KeyResultId(resultId))
    if (result === undefined || result.setBy.kind !== 'human' || result.setBy.principal !== member.principalId) throw forbidden()
    this.requireOwned(result.objectiveId, member)
    try {
      await this.ctx.objectives.removeKeyResult(result.id, this.actor(member), this.ownedWrite(member, signal))
      return { id: result.id }
    } catch (error) {
      if (error instanceof KeyResultNotFound) throw forbidden()
      throw error
    }
  }

  private northStarView(row: {
    readonly title: string
    readonly statement: string
    readonly metric?: string | undefined
  }): GoalsNorthStarView {
    return { title: row.title, statement: row.statement, ...(row.metric === undefined ? {} : { metric: row.metric }) }
  }

  private owners(viewer: VerifiedSpaceMember): NonNullable<GoalsView['ownerChoices']> {
    const registry = this.ctx.spaceRegistry
    const members = registry.listMembers(viewer.spaceId)
    const own = members.find(row => row.status === 'active' && row.principalId === viewer.principalId)
    const canAssign = own?.role === 'owner' || own?.role === 'admin'
    return members.flatMap((row) => {
      if (row.status !== 'active' || row.role === 'guest' || (!canAssign && row.principalId !== viewer.principalId)) return []
      const principal = registry.getPrincipal(row.principalId)
      return principal?.kind === 'account' || principal?.kind === 'local-user' ? [{ id: row.principalId, name: principal.displayName }] : []
    })
  }

  private goalOwner(viewer: VerifiedSpaceMember, principal: string) {
    if (!validId(principal)) throw invalid()
    if (!this.owners(viewer).some(row => row.id === principal)) throw forbidden()
    return { kind: 'human' as const, principal }
  }

  private member(): VerifiedSpaceMember {
    const invocation = this.ctx.invocation
    const member = invocation === undefined ? undefined : this.ctx.verifiedSpaceMember(invocation.peer)
    if (member === undefined) throw new RemoteError('goals/unauthenticated', 'Sign in as a Space member.', {})
    if (member.spaceId !== this.config.spaceId || !canServeLocalSpace(this.ctx, this.config)) throw forbidden()
    return member
  }

  private canWrite(member: VerifiedSpaceMember): boolean {
    const registry = this.ctx.spaceRegistry
    const kind = registry.getPrincipal(member.principalId)?.kind
    return (kind === 'account' || kind === 'local-user') && registry.listMembers(member.spaceId)
      .some(row => row.principalId === member.principalId && row.status === 'active' && row.role !== 'guest')
  }

  private editor(): VerifiedSpaceMember {
    const member = this.member()
    if (!this.canWrite(member)) throw forbidden()
    return member
  }

  private actor(member: VerifiedSpaceMember) {
    return { kind: 'human' as const, principal: member.principalId }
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
      if (!members.every(member => registry.resolveReadableRevision(task.id, member.principalId, task.headRevisionId) !== undefined)) {
        continue
      }
      total++
      if (task.status === 'done') completed++
    }
    return total === 0 ? { denominator: 0 } : { value: completed / total, sampledAt: Date.now() }
  }

  private requireOwned(id: ObjectiveId, member: VerifiedSpaceMember): void {
    const objective = this.ctx.objectives.objective(id)
    if (objective === undefined) throw forbidden()
    this.assertOwned(objective, member)
  }

  private assertOwned(objective: Objective, member: VerifiedSpaceMember): void {
    if (objective.archived === true || objective.owner.kind !== 'human' || objective.owner.principal !== member.principalId
      || (objective.state !== 'active' && objective.state !== 'draft')) throw forbidden()
  }

  private ownedWrite(member: VerifiedSpaceMember, signal: AbortSignal, nextOwner?: string): ObjectiveWriteCheck {
    return (current) => {
      signal.throwIfAborted()
      const active = this.member()
      if (active.principalId !== member.principalId || !this.canWrite(active)) throw forbidden()
      this.assertOwned(current, active)
      if (nextOwner !== undefined) this.goalOwner(active, nextOwner)
    }
  }

  private async mutate(run: () => Promise<{ readonly id: string }>): Promise<GoalsMutationReceipt> {
    try {
      const { id } = await run()
      return { id }
    } catch (error) {
      if (error instanceof ObjectivesInvalid) throw invalid()
      if (error instanceof KeyResultBound || error instanceof KeyResultNotFound || error instanceof ObjectiveNotFound) throw forbidden()
      if (error instanceof ObjectivesLimitExceeded) throw new RemoteError('goals/limit', 'Goal limit reached.', {})
      throw error
    }
  }
}

function forbidden(): RemoteError<'goals/forbidden'> {
  return new RemoteError('goals/forbidden', 'The current member cannot access this objective.', {})
}

function invalid(): RemoteError<'goals/invalid'> {
  return new RemoteError('goals/invalid', 'The goal fields are not valid.', {})
}

function validTitle(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.trim().length <= MAX_TITLE_CHARS
}

function validId(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= 256
}

function validDate(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(new Date(value).getTime())
}

function validValue(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= MAX_MAGNITUDE
}


function project(node: ObjectiveNode, signal: AbortSignal, viewer: string | undefined, risks: ReadonlyMap<string, number>,
  humanName: (principal: string) => string | undefined): GoalsNode {
  signal.throwIfAborted()
  const { objective, progress, keyResults, children } = node
  const owned = objective.owner.kind === 'human' && objective.owner.principal === viewer
    && (objective.state === 'active' || objective.state === 'draft')
  const signalRiskCount = risks.get(objective.id)
  const ownerName = objective.owner.kind === 'human' ? humanName(objective.owner.principal) : undefined
  return {
    id: objective.id,
    ...(signalRiskCount === undefined ? {} : { signalRiskCount }),
    title: objective.title, owner: objective.owner, state: objective.state, period: objective.period, progress,
    ...(ownerName === undefined ? {} : { ownerName }),
    ...(objective.confidence === undefined ? {} : { confidence: objective.confidence }),
    keyResults: keyResults.map(row => ({
      id: row.id, title: row.title, target: row.target, current: row.current, state: row.state, progress: row.progress,
      measurementSource: row.binding.kind === 'manual' ? 'manual' : 'resolver',
      ...(owned && row.binding.kind === 'manual' ? { checkIn: true } : {}),
      ...(owned && row.setBy.kind === 'human' && row.setBy.principal === viewer ? { removable: true } : {}),
      history: row.history.map(({ at, value, state, note }) => ({ at, value, state, ...(note === undefined ? {} : { note }) })),
    })),
    children: children.map(child => project(child, signal, viewer, risks, humanName)),
  }
}
