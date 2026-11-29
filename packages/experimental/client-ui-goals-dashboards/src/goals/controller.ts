/** Adapter from the Host's objectives service to one explicitly configured Space. */
import { Context } from '@moonweaveai/cordis'
import {
  CheckInId, CheckInNotFound, KeyResultBound, KeyResultNotFound, KeyResultId, LinkedProjectId, MAX_CHECK_IN_NOTE_CHARS,
  MAX_DESCRIPTION_CHARS, MAX_MAGNITUDE, MAX_TITLE_CHARS, MAX_UNIT_CHARS, OBJECTIVE_CONFIDENCES, OBJECTIVE_STATES, ObjectiveId,
  ObjectiveNotFound, ObjectivesAuthorityDenied, ObjectivesInvalid, ObjectivesLimitExceeded, type BindingReading, type KeyResultBinding,
  type KeyResultTarget, type KeyResultView,
  type MemberRef, type Objective, type ObjectiveCheckIn, type ObjectiveNode, type ObjectiveWriteCheck,
} from '@moonweaveai/dsh-experimental-objectives'
import { ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import type {} from '@moonweaveai/dsh-experimental-resident'
import type { VerifiedSpaceMember } from '@moonweaveai/dsh-experimental-space-peer-auth'
import type {} from '@moonweaveai/dsh-space'
import { Remote, RemoteError, TypertRemoteService } from '@moonweaveai/dsh-typert-protocol'
import z from '@moonweaveai/schemastery'
import type {
  GoalsAddResultRequest, GoalsArchiveRequest, GoalsCheckIn, GoalsCheckInRequest, GoalsCheckInTarget, GoalsCreateRequest,
  GoalsFirstKeyResult, GoalsKeyResult, GoalsMoveResultRequest, GoalsMutationReceipt, GoalsNode, GoalsMember, GoalsMemberRef,
  GoalsParticipant,
  GoalsPostCheckInRequest, GoalsProject, GoalsRemoveRequest, GoalsUpdateRequest, GoalsView,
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
    const names: MemberNames = {
      owner: principal => this.ctx.spaceRegistry.getPrincipal(principal)?.displayName,
      participant: ref => this.participant(ref, roster),
      projects: refs => this.linkedProjects(refs, member),
      checkIns: id => this.ctx.objectives.checkIns(id),
    }
    const roots = tree.map(node => project(node, signal, viewer, names))
    const archived = viewer === undefined ? [] : this.ctx.objectives.objectives()
      .filter(row => row.archived === true && row.owner.kind === 'human' && row.owner.principal === viewer)
      .map(row => project({
        objective: row, progress: this.ctx.objectives.progress(row.id), keyResults: this.ctx.objectives.keyResults(row.id), children: [],
      }, signal, viewer, names))
    signal.throwIfAborted()
    return {
      roots, archived, viewer: member.principalId, canCreate, summary: goalMetrics(tree),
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
    const { objectiveId, title, description, state, startsAt, endsAt, ownerId, confidence, participants, projectIds } = request ?? {}
    if (!validId(objectiveId)) throw invalid()
    if (title !== undefined && !validTitle(title)) throw invalid()
    if (description != null && !validDescription(description)) throw invalid()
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
    if (title === undefined && description === undefined && state === undefined && period === undefined
      && ownerId === undefined && confidence === undefined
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
      ...(description === undefined ? {} : { description }),
      ...(state === undefined ? {} : { state }),
      ...(period === undefined ? {} : { period }),
      ...(owner === undefined ? {} : { owner }),
      ...(confidence === undefined ? {} : { confidence }),
      ...(contributors === undefined ? {} : { participants: contributors }),
      ...(linked === undefined ? {} : { projects: linked }),
    }, this.ownedWrite(member, signal, ownerId, contributors, linked)))
  }

  /**
   * Delete an owned objective with its key results and check-ins. This cannot be undone; archiving keeps the record.
   * @param request - objective identifier to remove. An objective with sub-goals is refused.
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
    const authorize = this.ownedWrite(member, signal)
    try {
      if (this.ctx.objectives.objectives().some(row => row.parent === id)) throw invalid()
      // Deleting a goal deletes its key results and, in the objective service, its check-ins; a goal with sub-goals is refused first.
      for (const result of this.ctx.objectives.keyResults(id)) {
        await this.ctx.objectives.removeKeyResult(result.id, this.actor(member), authorize)
      }
      await this.ctx.objectives.removeObjective(id, authorize)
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
    const { title, description, keyResult, startsAt, endsAt, ownerId, confidence, participants, projectIds } = request ?? {}
    if (!validTitle(title) || !validDate(startsAt) || !validDate(endsAt) || startsAt >= endsAt) throw invalid()
    if (description !== undefined && !validDescription(description)) throw invalid()
    const first = keyResult === undefined ? undefined : keyResultInput(keyResult, member.spaceId)
    if (confidence !== undefined && !OBJECTIVE_CONFIDENCES.includes(confidence)) throw invalid()
    const contributors = participants === undefined ? undefined : memberRefs(participants)
    if (contributors !== undefined) this.assertListed(contributors, [])
    const linked = projectIds === undefined ? undefined : projectRefs(projectIds)
    if (linked !== undefined) this.assertProjects(linked, [], member)
    return this.mutate(async () => {
      const created = await this.ctx.objectives.createObjective({
        ...(contributors === undefined ? {} : { participants: contributors }),
        ...(linked === undefined ? {} : { projects: linked }),
        ...(description === undefined ? {} : { description: description.trim() }),
        title: title.trim(), period: { startsAt, endsAt }, state: 'active',
        owner: ownerId === undefined ? this.actor(member) : this.goalOwner(member, ownerId),
        ...(confidence === undefined ? {} : { confidence }),
      })
      if (first === undefined) return created
      try {
        await this.createResult(created.id, first, member, this.ownedWrite(member, signal))
      } catch (failure) {
        // One request creates both records, so a goal without its first key result is withdrawn.
        await this.ctx.objectives.removeObjective(created.id)
        throw failure
      }
      return created
    })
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
    const { objectiveId } = request ?? {}
    if (!validId(objectiveId)) throw invalid()
    const input = keyResultInput(request, member.spaceId)
    const id = ObjectiveId(objectiveId)
    this.requireOwned(id, member)
    return this.mutate(() => this.createResult(id, input, member, this.ownedWrite(member, signal)))
  }

  /**
   * Post a check-in as the active member. Only the owner and the participants of an open objective may post.
   * @param request - objective identifier, text, and the confidence assessed.
   * @param signal - stops the operation before the write begins when the request is canceled.
   * @returns the identifier of the new check-in.
   */
  @Remote
  async postCheckIn(request: GoalsPostCheckInRequest, signal: AbortSignal): Promise<GoalsMutationReceipt> {
    signal.throwIfAborted()
    const member = this.editor()
    // oxlint-disable-next-line typescript/no-unnecessary-condition -- Remote callers can submit untyped JSON.
    const { objectiveId, text, confidence } = request ?? {}
    if (!validId(objectiveId) || typeof text !== 'string' || text.trim().length === 0 || text.trim().length > MAX_CHECK_IN_NOTE_CHARS
      || !OBJECTIVE_CONFIDENCES.includes(confidence)) throw invalid()
    const id = ObjectiveId(objectiveId)
    this.requireContributor(id, member)
    return this.mutate(() => this.ctx.objectives.postCheckIn(
      { objectiveId: id, text: text.trim(), confidence }, this.actor(member), this.contributorWrite(member, signal),
    ))
  }

  /**
   * Publish a draft check-in, which applies the confidence it assessed to the objective.
   * @param request - the draft to publish.
   * @param signal - stops the operation before the write begins when the request is canceled.
   * @returns the identifier of the published check-in.
   */
  @Remote
  async publishCheckIn(request: GoalsCheckInTarget, signal: AbortSignal): Promise<GoalsMutationReceipt> {
    signal.throwIfAborted()
    const member = this.editor()
    // oxlint-disable-next-line typescript/no-unnecessary-condition -- Remote callers can submit untyped JSON.
    const { checkInId } = request ?? {}
    if (!validId(checkInId)) throw invalid()
    const checkIn = this.ctx.objectives.checkIn(CheckInId(checkInId))
    if (checkIn === undefined) throw forbidden()
    this.requireContributor(checkIn.objectiveId, member)
    return this.mutate(() => this.ctx.objectives.publishCheckIn(checkIn.id, this.contributorWrite(member, signal)))
  }

  /**
   * Delete a check-in, or discard a draft. Its author and the objective's owner may remove it; confidence stays as it is.
   * @param request - the check-in to remove.
   * @param signal - stops the operation before the write begins when the request is canceled.
   * @returns the identifier of the removed check-in.
   */
  @Remote
  async removeCheckIn(request: GoalsCheckInTarget, signal: AbortSignal): Promise<GoalsMutationReceipt> {
    signal.throwIfAborted()
    const member = this.editor()
    // oxlint-disable-next-line typescript/no-unnecessary-condition -- Remote callers can submit untyped JSON.
    const { checkInId } = request ?? {}
    if (!validId(checkInId)) throw invalid()
    const checkIn = this.ctx.objectives.checkIn(CheckInId(checkInId))
    const objective = checkIn === undefined ? undefined : this.ctx.objectives.objective(checkIn.objectiveId)
    if (checkIn === undefined || objective === undefined
      || !this.mayRemoveCheckIn(checkIn, objective, member.principalId)) throw forbidden()
    try {
      await this.ctx.objectives.removeCheckIn(checkIn.id, this.actor(member), (current) => {
        signal.throwIfAborted()
        const active = this.member()
        if (active.principalId !== member.principalId || !this.canWrite(active)
          || !this.mayRemoveCheckIn(checkIn, current, active.principalId)) throw forbidden()
      })
      return { id: checkIn.id }
    } catch (error) {
      if (error instanceof CheckInNotFound || error instanceof ObjectivesAuthorityDenied) throw forbidden()
      throw error
    }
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

  /**
   * Move a key result one place within an objective the current human owns.
   * @param request - key result identifier and the direction to move it.
   * @param signal - cancels before the write is admitted.
   * @returns the moved result identifier; a move past either end changes nothing.
   */
  @Remote
  async moveKeyResult(request: GoalsMoveResultRequest, signal: AbortSignal): Promise<GoalsMutationReceipt> {
    signal.throwIfAborted()
    const member = this.editor()
    // oxlint-disable-next-line typescript/no-unnecessary-condition -- Remote callers can submit untyped JSON.
    const { resultId, direction } = request ?? {}
    // oxlint-disable-next-line typescript/no-unnecessary-condition -- Remote callers can submit untyped JSON.
    if (!validId(resultId) || (direction !== 'up' && direction !== 'down')) throw invalid()
    const result = this.ctx.objectives.keyResult(KeyResultId(resultId))
    if (result === undefined) throw forbidden()
    this.requireOwned(result.objectiveId, member)
    try {
      await this.ctx.objectives.moveKeyResult(result.id, direction, this.ownedWrite(member, signal))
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
      if (found === undefined) return []
      const summary = this.projectSummary(id, member)
      return [summary === undefined ? found : { ...found, summary }]
    })
  }

  /** Task progress and lead of a readable project; absent when the viewer may not read its workstream. */
  private projectSummary(id: string, member: VerifiedSpaceMember): GoalsProject['summary'] {
    const registry = this.ctx.spaceRegistry
    let overview: ReturnType<typeof registry.projectOverview>
    try {
      overview = registry.projectOverview(id, member.principalId)
    } catch (denied: unknown) {
      if (denied instanceof Error && denied.name === 'SpaceStateError') return undefined
      throw denied
    }
    const { completed, total, cancelled } = overview.taskCounts
    const leadName = overview.leadPersonId === null ? undefined : registry.getPrincipal(overview.leadPersonId)?.displayName
    return { done: completed, total: total - cancelled, status: overview.status, ...(leadName === undefined ? {} : { leadName }) }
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

  /** The key result is created as the member and, for a shared-rate binding, read once so it shows a value at once. */
  private async createResult(
    id: ObjectiveId, input: ResultInput, member: VerifiedSpaceMember, authorize: ObjectiveWriteCheck,
  ): Promise<KeyResultView> {
    const created = await this.ctx.objectives.createKeyResult({ objectiveId: id, ...input.fields }, this.actor(member), authorize)
    if (input.refresh) await this.ctx.objectives.refresh(created.id)
    return created
  }

  private requireContributor(id: ObjectiveId, member: VerifiedSpaceMember): void {
    const objective = this.ctx.objectives.objective(id)
    if (objective === undefined) throw forbidden()
    this.assertContributor(objective, member.principalId)
  }

  /** The owner and the participants of an open, unarchived objective are contributors. */
  private assertContributor(objective: Objective, principal: string): void {
    if (!isContributor(objective, principal)) throw forbidden()
  }

  /** The author may remove a check-in; so may the owner of the open, unarchived objective. */
  private mayRemoveCheckIn(checkIn: ObjectiveCheckIn, objective: Objective, principal: string): boolean {
    if (objective.archived === true) return false
    const author = checkIn.author.kind === 'human' && checkIn.author.principal === principal
    return author || (objective.owner.kind === 'human' && objective.owner.principal === principal)
  }

  private contributorWrite(member: VerifiedSpaceMember, signal: AbortSignal): ObjectiveWriteCheck {
    return (current) => {
      signal.throwIfAborted()
      const active = this.member()
      if (active.principalId !== member.principalId || !this.canWrite(active)) throw forbidden()
      this.assertContributor(current, active.principalId)
    }
  }

  private async mutate(run: () => Promise<{ readonly id: string }>): Promise<GoalsMutationReceipt> {
    try {
      const { id } = await run()
      return { id }
    } catch (error) {
      if (error instanceof ObjectivesInvalid) throw invalid()
      if (error instanceof KeyResultBound || error instanceof KeyResultNotFound || error instanceof ObjectiveNotFound
        || error instanceof CheckInNotFound || error instanceof ObjectivesAuthorityDenied) throw forbidden()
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

function validDescription(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length <= MAX_DESCRIPTION_CHARS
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

/** Validated fields of a key result to create, and whether to read its binding once afterwards. */
interface ResultInput {
  readonly fields: { readonly title: string; readonly target: KeyResultTarget; readonly binding?: KeyResultBinding }
  readonly refresh: boolean
}

/**
 * Validate the key result fields of an add-result or create request.
 * @param request - result title and measurement source from the wire.
 * @param spaceId - Space whose shared task completion rate a `shared-task-rate` result follows.
 * @returns the fields to create.
 */
function keyResultInput(request: GoalsFirstKeyResult, spaceId: string): ResultInput {
  // oxlint-disable-next-line typescript/no-unnecessary-condition -- Remote callers can submit untyped JSON.
  const { title } = request ?? {}
  if (!validTitle(title)) throw invalid()
  if (request.source === 'shared-task-rate') {
    return {
      fields: {
        title: title.trim(), target: { kind: 'task-rate' }, binding: { kind: 'task-rate', scope: { kind: 'space-shared-tasks', id: spaceId } },
      },
      refresh: true,
    }
  }
  // oxlint-disable-next-line typescript/no-unnecessary-condition -- Remote callers can submit untyped JSON.
  if (request.source !== undefined && request.source !== 'manual') throw invalid()
  const { start, goal, unit } = request
  if (!validValue(start) || !validValue(goal) || start === goal
    || (unit !== undefined && (typeof unit !== 'string' || unit.trim().length > MAX_UNIT_CHARS))) throw invalid()
  return {
    fields: { title: title.trim(), target: { kind: 'number', start, goal, ...(unit === undefined || unit.trim() === '' ? {} : { unit: unit.trim() }) } },
    refresh: false,
  }
}

function isContributor(objective: Objective, principal: string): boolean {
  if (objective.archived === true || (objective.state !== 'active' && objective.state !== 'draft')) return false
  if (objective.owner.kind === 'human' && objective.owner.principal === principal) return true
  return objective.participants?.some(ref => ref.kind === 'human' && ref.principal === principal) === true
}

interface MemberNames {
  owner(principal: string): string | undefined
  participant(ref: MemberRef): GoalsParticipant
  projects(refs: readonly LinkedProjectId[]): readonly GoalsProject[]
  checkIns(id: ObjectiveId): readonly ObjectiveCheckIn[]
}

function project(node: ObjectiveNode, signal: AbortSignal, viewer: string | undefined, names: MemberNames): GoalsNode {
  signal.throwIfAborted()
  const { objective, progress, keyResults, children } = node
  const owned = objective.owner.kind === 'human' && objective.owner.principal === viewer
    && (objective.state === 'active' || objective.state === 'draft') && objective.archived !== true
  const canCheckIn = viewer !== undefined && isContributor(objective, viewer)
  const ownerName = objective.owner.kind === 'human' ? names.owner(objective.owner.principal)
    : objective.owner.kind === 'agent' ? names.participant(objective.owner).name : undefined
  const projects = objective.projects === undefined ? [] : names.projects(objective.projects)
  return {
    id: objective.id,
    title: objective.title, owner: objective.owner, state: objective.state, period: objective.period, progress,
    ...(objective.description === undefined ? {} : { description: objective.description }),
    ...(objective.archived === true ? { archived: true as const } : {}),
    ...(ownerName === undefined ? {} : { ownerName }),
    ...(objective.participants === undefined ? {} : { participants: objective.participants.map(ref => names.participant(ref)) }),
    ...(projects.length === 0 ? {} : { projects }),
    ...(objective.confidence === undefined ? {} : { confidence: objective.confidence }),
    ...(canCheckIn ? { canCheckIn } : {}),
    checkIns: names.checkIns(objective.id).flatMap((row): GoalsCheckIn[] => {
      if (row.draft === true && !canCheckIn) return []
      const removable = viewer !== undefined && !objective.archived
        && ((row.author.kind === 'human' && row.author.principal === viewer) || owned)
      return [{
        id: row.id, author: names.participant(row.author), text: row.text, confidence: row.confidence, at: row.at,
        ...(row.draft === true ? { draft: true as const, ...(canCheckIn ? { publishable: true } : {}) } : {}),
        ...(removable ? { removable } : {}),
      }]
    }),
    keyResults: keyResults.map((row): GoalsKeyResult => ({
      id: row.id, title: row.title, target: row.target, current: row.current, state: row.state, progress: row.progress, weight: row.weight,
      updatedBy: { at: row.lastChange.at, by: row.lastChange.by === 'binding' ? 'binding' : names.participant(row.lastChange.by) },
      measurementSource: row.binding.kind === 'manual' ? 'manual' : 'resolver',
      ...(owned && row.binding.kind === 'manual' ? { checkIn: true } : {}),
      ...(owned ? { movable: true } : {}),
      ...(owned && row.setBy.kind === 'human' && row.setBy.principal === viewer ? { removable: true } : {}),
      history: row.history.map(({ at, value, state, note }) => ({ at, value, state, ...(note === undefined ? {} : { note }) })),
    })),
    children: children.map(child => project(child, signal, viewer, names)),
  }
}
