/** Adapter from the Host's objectives service to one explicitly configured Space. */
import { Context } from '@moonweaveai/cordis'
import {
  KeyResultBound, KeyResultNotFound, KeyResultId, LinkedProjectId, MAX_CHECK_IN_NOTE_CHARS, MAX_MAGNITUDE,
  MAX_TITLE_CHARS, MAX_UNIT_CHARS, OBJECTIVE_CONFIDENCES, OBJECTIVE_STATES, ObjectiveId, ObjectiveNotFound, ObjectivesInvalid,
  ObjectivesLimitExceeded, type BindingReading, type MemberRef, type Objective, type ObjectiveNode, type ObjectiveWriteCheck } from '@moonweaveai/dsh-experimental-objectives'
import { ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import type {} from '@moonweaveai/dsh-experimental-resident'
import type { VerifiedSpaceMember } from '@moonweaveai/dsh-experimental-space-peer-auth'
import type {} from '@moonweaveai/dsh-space'
import { Remote, RemoteError, TypertRemoteService } from '@moonweaveai/dsh-typert-protocol'
import z from '@moonweaveai/schemastery'
import type {
  GoalsAddResultRequest, GoalsArchiveRequest, GoalsCheckInRequest, GoalsCreateRequest, GoalsMutationReceipt, GoalsNode,
  GoalsMember, GoalsMemberRef, GoalsParticipant, GoalsProject, GoalsRemoveRequest, GoalsUpdateRequest, GoalsView,
} from './types.ts'

import { canInheritSpaceAccess } from '../space-access.ts'
import { goalMetrics } from './metrics.ts'
import { canServeLocalSpace, type LocalPageScope } from '../local-space.ts'

/** Goals configuration after validation. Objectives have no per-record Space identity. */
export interface GoalsConfig {
  /** Space whose verified members may read this Host's shared objectives. */
  readonly spaceId: string
}

/** Required deployment binding; an empty or whitespace-padded id is rejected at load. */
export const Config = z.object({ spaceId: z.string().pattern(/^\S+$/).required() })

/** Required Host services. */
export const inject = ['objectives', 'verifiedSpaceMember', 'spaceRegistry', 'residents']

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
      // oxlint-disable-next-line typescript/require-await -- async turns synchronous authorization failures into rejections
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
   * @returns the tree without binding definitions or history actors.
   * @throws RemoteError for missing authentication or a different Space.
   */
  @Remote
  // oxlint-disable-next-line typescript/require-await -- async turns synchronous authorization failures into rejections
  async getTree(signal: AbortSignal): Promise<GoalsView> {
    signal.throwIfAborted()
    const member = this.member()
    const canCreate = this.canWrite(member)
    const viewer = canCreate ? member.principalId : undefined
    const roster = this.roster()
    const tree = this.ctx.objectives.tree()
    const roots = tree.map(node => project(node, signal, viewer, {
      owner: principal => this.ctx.spaceRegistry.getPrincipal(principal)?.displayName,
      participant: ref => this.participant(ref, roster),
      projects: refs => this.linkedProjects(refs, member),
    }))
    signal.throwIfAborted()
    return {
      roots, viewer: member.principalId, canCreate, summary: goalMetrics(tree),
      ...(canCreate ? { ownerChoices: this.owners(member), participantChoices: roster, projectChoices: this.projectChoices(member) } : {}),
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
    // oxlint-disable-next-line typescript/no-unnecessary-condition -- Remote callers can submit untyped JSON.
    const { objectiveId, title, state, startsAt, endsAt, ownerId, confidence, participants, projectIds } = request ?? {}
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
    const contributors = participants === undefined ? undefined : memberRefs(participants)
    const requestedProjects = projectIds === undefined ? undefined : projectRefs(projectIds)
    if (title === undefined && state === undefined && period === undefined && ownerId === undefined && confidence === undefined
      && contributors === undefined && requestedProjects === undefined) throw invalid()
    const id = ObjectiveId(objectiveId)
    this.requireOwned(id, member)
    const owner = ownerId === undefined ? undefined : this.goalOwner(member, ownerId)
    const linked = requestedProjects === undefined ? undefined : [
      ...requestedProjects,
      // Projects the member cannot read are not offered for editing, so a replacement list keeps them.
      ...(this.ctx.objectives.objective(id)?.projects ?? []).filter(stored =>
        !requestedProjects.includes(stored) && this.readableProject(stored, member) === undefined),
    ]
    return this.mutate(() => this.ctx.objectives.updateObjective(id, {
      ...(title === undefined ? {} : { title: title.trim() }),
      ...(state === undefined ? {} : { state }),
      ...(period === undefined ? {} : { period }),
      ...(owner === undefined ? {} : { owner }),
      ...(confidence === undefined ? {} : { confidence }),
      ...(contributors === undefined ? {} : { participants: contributors }),
      ...(linked === undefined ? {} : { projects: linked }),
    }, this.ownedWrite(member, signal, ownerId, contributors, linked)))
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
    // oxlint-disable-next-line typescript/no-unnecessary-condition -- Remote callers can submit untyped JSON.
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
    // oxlint-disable-next-line typescript/no-unnecessary-condition -- Remote callers can submit untyped JSON.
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
    // oxlint-disable-next-line typescript/no-unnecessary-condition -- Remote callers can submit untyped JSON.
    const { title, startsAt, endsAt, ownerId, confidence, participants, projectIds } = request ?? {}
    if (!validTitle(title) || !validDate(startsAt) || !validDate(endsAt) || startsAt >= endsAt) throw invalid()
    if (confidence !== undefined && !OBJECTIVE_CONFIDENCES.includes(confidence)) throw invalid()
    const contributors = participants === undefined ? undefined : memberRefs(participants)
    if (contributors !== undefined) this.assertListed(contributors, [])
    const linked = projectIds === undefined ? undefined : projectRefs(projectIds)
    if (linked !== undefined) this.assertProjects(linked, [], member)
    return this.mutate(() => this.ctx.objectives.createObjective({
      ...(contributors === undefined ? {} : { participants: contributors }),
      ...(linked === undefined ? {} : { projects: linked }),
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
    // oxlint-disable-next-line typescript/no-unnecessary-condition -- Remote callers can submit untyped JSON.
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
    // oxlint-disable-next-line typescript/no-unnecessary-condition -- Remote callers can submit untyped JSON.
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
    // oxlint-disable-next-line typescript/no-unnecessary-condition -- Remote callers can submit untyped JSON.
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
    // oxlint-disable-next-line typescript/no-unnecessary-condition -- Remote callers can submit untyped JSON.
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

  /** Everyone who can be added as a participant: active people of the Space, then its residents. */
  private roster(): readonly GoalsMember[] {
    const registry = this.ctx.spaceRegistry
    const people = registry.listMembers(this.config.spaceId).flatMap((row): GoalsMember[] => {
      if (row.status !== 'active') return []
      const principal = registry.getPrincipal(row.principalId)
      return principal?.kind === 'account' || principal?.kind === 'local-user'
        ? [{ kind: 'human', id: row.principalId, name: principal.displayName }] : []
    })
    const residents = this.ctx.residents.list()
      .filter(resident => resident.state !== 'archived' && resident.charter.personaPage.spaceId === this.config.spaceId)
      .map((resident): GoalsMember => ({ kind: 'agent', id: resident.id, name: resident.name }))
    return [...people, ...residents]
  }

  private participant(ref: MemberRef, roster: readonly GoalsMember[]): GoalsParticipant {
    const { kind, id } = wireRef(ref)
    const listed = roster.find(row => row.kind === kind && row.id === id)
    if (listed !== undefined) return listed
    const name = ref.kind === 'human' ? this.ctx.spaceRegistry.getPrincipal(ref.principal)?.displayName
      : this.ctx.residents.list().find(resident => resident.id === ref.resident)?.name
    return { kind, id, name: name ?? id, former: true }
  }

  /** Members already stored on an objective may stay after they leave; anyone newly added must be on the roster. */
  private assertListed(requested: readonly MemberRef[], stored: readonly MemberRef[]): void {
    const known = new Set([...this.roster(), ...stored.map(wireRef)].map(memberKey))
    if (!requested.every(ref => known.has(memberKey(wireRef(ref))))) throw invalid()
  }

  private canReadPage(pageId: string, member: VerifiedSpaceMember): boolean {
    try {
      this.ctx.spaceRegistry.assertPageAction(pageId, member.principalId, 'read')
      return true
    } catch (denied: unknown) {
      if (denied instanceof Error && denied.name === 'SpaceStateError') return false
      throw denied
    }
  }

  /** The active project at `id` when the viewer may read it. */
  private readableProject(id: string, member: VerifiedSpaceMember): GoalsProject | undefined {
    const page = this.ctx.spaceRegistry.getPage(id)
    if (page?.spaceId !== member.spaceId || page.kind !== 'organization' || page.organizationRole !== 'project'
      || page.lifecycle !== 'active' || !this.canReadPage(id, member)) return undefined
    return { id, title: page.title }
  }

  private projectChoices(member: VerifiedSpaceMember): readonly GoalsProject[] {
    return this.ctx.spaceRegistry.listPages(member.spaceId).flatMap((page) => {
      const found = page.kind === 'organization' && page.organizationRole === 'project' ? this.readableProject(page.id, member) : undefined
      return found === undefined ? [] : [found]
    }).sort((left, right) => left.title.localeCompare(right.title))
  }

  private linkedProjects(refs: readonly LinkedProjectId[], member: VerifiedSpaceMember): readonly GoalsProject[] {
    return refs.flatMap((id) => {
      const found = this.readableProject(id, member)
      return found === undefined ? [] : [found]
    })
  }

  /** Projects already stored on an objective may stay after they become unreadable; anything newly linked must be a readable project. */
  private assertProjects(requested: readonly LinkedProjectId[], stored: readonly LinkedProjectId[], member: VerifiedSpaceMember): void {
    const kept = new Set<string>(stored)
    if (!requested.every(id => kept.has(id) || this.readableProject(id, member) !== undefined)) throw invalid()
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

  private ownedWrite(member: VerifiedSpaceMember, signal: AbortSignal, nextOwner?: string,
    participants?: readonly MemberRef[], projects?: readonly LinkedProjectId[]): ObjectiveWriteCheck {
    return (current) => {
      signal.throwIfAborted()
      const active = this.member()
      if (active.principalId !== member.principalId || !this.canWrite(active)) throw forbidden()
      this.assertOwned(current, active)
      if (nextOwner !== undefined) this.goalOwner(active, nextOwner)
      if (participants !== undefined) this.assertListed(participants, current.participants ?? [])
      if (projects !== undefined) this.assertProjects(projects, current.projects ?? [], active)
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

/** Longest participant list one request may carry. The objective service applies the configured limit. */
const MAX_REQUEST_PARTICIPANTS = 500

/** Longest project list one request may carry. The objective service applies the configured limit. */
const MAX_REQUEST_PROJECTS = 200

function memberRefs(value: unknown): readonly MemberRef[] {
  if (!Array.isArray(value) || value.length > MAX_REQUEST_PARTICIPANTS) throw invalid()
  return value.map((entry: Partial<GoalsMemberRef> | null): MemberRef => {
    const id = entry?.id
    if (!validId(id)) throw invalid()
    if (entry?.kind === 'human') return { kind: 'human', principal: id }
    if (entry?.kind === 'agent') return { kind: 'agent', resident: ResidentId(id) }
    throw invalid()
  })
}

function projectRefs(value: unknown): readonly LinkedProjectId[] {
  if (!Array.isArray(value) || value.length > MAX_REQUEST_PROJECTS) throw invalid()
  return value.map((id: unknown) => {
    if (!validId(id)) throw invalid()
    return LinkedProjectId(id)
  })
}

function wireRef(ref: MemberRef): GoalsMemberRef {
  return ref.kind === 'human' ? { kind: 'human', id: ref.principal } : { kind: 'agent', id: ref.resident }
}

function memberKey(ref: GoalsMemberRef): string {
  return `${ref.kind}:${ref.id}`
}

interface MemberNames {
  owner(principal: string): string | undefined
  participant(ref: MemberRef): GoalsParticipant
  projects(refs: readonly LinkedProjectId[]): readonly GoalsProject[]
}

function project(node: ObjectiveNode, signal: AbortSignal, viewer: string | undefined, names: MemberNames): GoalsNode {
  signal.throwIfAborted()
  const { objective, progress, keyResults, children } = node
  const owned = objective.owner.kind === 'human' && objective.owner.principal === viewer
    && (objective.state === 'active' || objective.state === 'draft')
  const ownerName = objective.owner.kind === 'human' ? names.owner(objective.owner.principal)
    : objective.owner.kind === 'agent' ? names.participant(objective.owner).name : undefined
  const projects = objective.projects === undefined ? [] : names.projects(objective.projects)
  return {
    id: objective.id,
    title: objective.title, owner: objective.owner, state: objective.state, period: objective.period, progress,
    ...(ownerName === undefined ? {} : { ownerName }),
    ...(objective.participants === undefined ? {} : { participants: objective.participants.map(ref => names.participant(ref)) }),
    ...(projects.length === 0 ? {} : { projects }),
    ...(objective.confidence === undefined ? {} : { confidence: objective.confidence }),
    keyResults: keyResults.map(row => ({
      id: row.id, title: row.title, target: row.target, current: row.current, state: row.state, progress: row.progress,
      measurementSource: row.binding.kind === 'manual' ? 'manual' : 'resolver',
      ...(owned && row.binding.kind === 'manual' ? { checkIn: true } : {}),
      ...(owned && row.setBy.kind === 'human' && row.setBy.principal === viewer ? { removable: true } : {}),
      history: row.history.map(({ at, value, state, note }) => ({ at, value, state, ...(note === undefined ? {} : { note }) })),
    })),
    children: children.map(child => project(child, signal, viewer, names)),
  }
}
