/** Adapter from the Host's objectives service to one explicitly configured Space. */
import { Context } from '@moonweaveai/cordis'
import { KeyResultBound, KeyResultId, MAX_MAGNITUDE, MAX_TITLE_CHARS, ObjectiveId, ObjectivesInvalid,
  ObjectivesLimitExceeded, type ObjectiveNode } from '@moonweaveai/dsh-experimental-objectives'
import type { VerifiedSpaceMember } from '@moonweaveai/dsh-experimental-space-peer-auth'
import type {} from '@moonweaveai/dsh-space'
import { Remote, RemoteError, TypertRemoteService } from '@moonweaveai/dsh-typert-protocol'
import z from '@moonweaveai/schemastery'
import type { GoalsAddResultRequest, GoalsCheckInRequest, GoalsCreateRequest, GoalsMutationReceipt, GoalsNode, GoalsView } from './types.ts'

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
  constructor(ctx: Context, private readonly config: GoalsConfig) {
    super(ctx, 'goalsPage')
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
    const roots = this.ctx.objectives.tree().map(node => project(node, signal, viewer))
    signal.throwIfAborted()
    return {
      roots, viewer: member.principalId, canCreate,
      ...northStar === undefined ? {} : { northStar: { title: northStar.title, statement: northStar.statement } },
    }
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
    const { title, startsAt, endsAt } = request ?? {}
    if (!validTitle(title) || typeof startsAt !== 'number' || typeof endsAt !== 'number'
      || !Number.isFinite(new Date(startsAt).getTime()) || !Number.isFinite(new Date(endsAt).getTime())
      || startsAt >= endsAt) throw invalid()
    return this.mutate(() => this.ctx.objectives.createObjective({
      title: title.trim(), period: { startsAt, endsAt }, state: 'active', owner: this.actor(member),
    }))
  }

  /**
   * Add a manual numerical key result to the caller's own objective.
   * @param request - objective identifier, result title, baseline, and target.
   * @param signal - stops the operation before the write begins when the request is canceled.
   * @returns the identifier of the new key result.
   */
  @Remote
  async addKeyResult(request: GoalsAddResultRequest, signal: AbortSignal): Promise<GoalsMutationReceipt> {
    signal.throwIfAborted()
    const member = this.editor()
    const { objectiveId, title, start, goal } = request ?? {}
    if (!validId(objectiveId) || !validTitle(title) || !validValue(start) || !validValue(goal) || start === goal) throw invalid()
    const id = ObjectiveId(objectiveId)
    this.requireOwned(id, member)
    return this.mutate(() => this.ctx.objectives.createKeyResult({
      objectiveId: id, title: title.trim(), target: { kind: 'number', start, goal },
    }, this.actor(member)))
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
    const { resultId, value } = request ?? {}
    if (!validId(resultId) || !validValue(value)) throw invalid()
    const result = this.ctx.objectives.keyResult(KeyResultId(resultId))
    if (result === undefined || result.binding.kind !== 'manual') throw forbidden()
    this.requireOwned(result.objectiveId, member)
    return this.mutate(() => this.ctx.objectives.recordValue(result.id, value, this.actor(member)))
  }

  private member(): VerifiedSpaceMember {
    const invocation = this.ctx.invocation
    const member = invocation === undefined ? undefined : this.ctx.verifiedSpaceMember(invocation.peer)
    if (member === undefined) throw new RemoteError('goals/unauthenticated', 'Sign in as a Space member.', {})
    if (member.spaceId !== this.config.spaceId) throw forbidden()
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

  private requireOwned(id: ObjectiveId, member: VerifiedSpaceMember): void {
    const objective = this.ctx.objectives.objective(id)
    if (objective === undefined || objective.owner.kind !== 'human' || objective.owner.principal !== member.principalId
      || (objective.state !== 'active' && objective.state !== 'draft')) throw forbidden()
  }

  private async mutate(run: () => Promise<{ readonly id: string }>): Promise<GoalsMutationReceipt> {
    try {
      const { id } = await run()
      return { id }
    } catch (error) {
      if (error instanceof ObjectivesInvalid) throw invalid()
      if (error instanceof KeyResultBound) throw forbidden()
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
  return typeof value === 'string' && value.length > 0 && value.length <= 256
}

function validValue(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= MAX_MAGNITUDE
}


function project(node: ObjectiveNode, signal: AbortSignal, viewer: string | undefined): GoalsNode {
  signal.throwIfAborted()
  const { objective, progress, keyResults, children } = node
  const owned = objective.owner.kind === 'human' && objective.owner.principal === viewer
    && (objective.state === 'active' || objective.state === 'draft')
  return {
    id: objective.id, title: objective.title, owner: objective.owner, state: objective.state, progress,
    keyResults: keyResults.map(row => ({
      id: row.id, title: row.title, target: row.target, current: row.current, state: row.state, progress: row.progress,
      ...(owned && row.binding.kind === 'manual' ? { checkIn: true } : {}),
      history: row.history.map(({ at, value, state }) => ({ at, value, state })),
    })),
    children: children.map(child => project(child, signal, viewer)),
  }
}
