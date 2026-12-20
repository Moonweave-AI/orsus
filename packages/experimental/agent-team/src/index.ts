/** Agent Teams service façade over roster, messaging, task, and runtime lifecycle owners. */

import { Context, Service } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import type { Agent } from '@moonweaveai/orsus-agent'
import type {} from '@moonweaveai/orsus-session-persistence'
import { brandString } from '@moonweaveai/orsus-brand'
import type { SessionId } from '@moonweaveai/orsus-session'
import { createUserMessage } from '@moonweaveai/orsus-llm'
import { steerHostSubagentPrompt } from '@moonweaveai/orsus-subagent/internal'
import { TeamActivity } from './activity.ts'
import { errorMessage, TeamError } from './error.ts'
import { TeamJournal } from './journal.ts'
import { TeamRuntimeLifecycle } from './lifecycle.ts'
import { residentSlug, resolveSessionSwarmModeFromWorkspace, type ResolvedOrgResident, type ResolvedSessionSwarmMode } from './org-bridge.ts'
import { teamProjectionDefinition, teamProjectionView, withLeadOrgIdentity } from './projection.ts'
import { resolveActiveMember, TeamRoster } from './roster.ts'
import type { TeamMembership } from './roster.ts'
import { TeamSwarmCoordinator } from './swarm.ts'
import { TeamTaskBoard } from './task-board.ts'
import { TeamId, TeamTaskId } from './types.ts'
import type {
  Config,
  CreateTeamTaskRequest,
  DispatchSwarmWaveRequest,
  DispatchSwarmWaveResult,
  HandoffTeammateRequest,
  HandoffTeammateResult,
  QueryTeamMemoryRequest,
  RecordTeamInsightRequest,
  SendTeamMessageRequest,
  SendTeamMessageResult,
  SpawnTeammateRequest,
  SpawnTeammateResult,
  SwarmInsightSnapshot,
  TeamMemberView,
  TeamTaskView,
  TeamWaitResult,
  UpdateTeamTaskRequest,
} from './types.ts'

export type * from './types.ts'
export type { ResolvedOrgResident, ResolvedSessionSwarmMode } from './org-bridge.ts'
export type { TeamMembership } from './roster.ts'
export {
  TeamHandoffId,
  TeamId,
  TeamInsightId,
  TeamMessageId,
  TeamSpanId,
  TeamTaskId,
  TeamWaveId,
} from './types.ts'
export { TeamError } from './error.ts'

declare module '@moonweaveai/cordis' {
  interface Context {
    agentTeams: TeamService
  }
}

const DEFAULT_MAX_MEMBERS = 16
const DEFAULT_MAX_TASKS = 256
const DEFAULT_MAX_MESSAGE_BYTES = 65_536
const DEFAULT_DISPOSAL_TIMEOUT_MS = 5_000

/** Validate one positive safe-integer deployment limit. */
function positiveLimit(name: string, value: number): number {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new TeamError(`${name} must be a positive safe integer`, 'TEAM_INVALID_CONFIG')
  }
  return value
}

/** Agent Teams service backed by the exact live Lead Session log. */
export class TeamService extends Service {
  static inject = ['agents', 'sessions', 'sessionPersistence', 'sessionProjections', 'subagents']

  static Config: z<Config> = z.object({
    maxMembers: z.number().step(1).min(1).default(DEFAULT_MAX_MEMBERS),
    maxTasks: z.number().step(1).min(1).default(DEFAULT_MAX_TASKS),
    maxMessageBytes: z.number().step(1).min(1).default(DEFAULT_MAX_MESSAGE_BYTES),
    disposalTimeoutMs: z.number().step(1).min(1).default(DEFAULT_DISPOSAL_TIMEOUT_MS),
  })

  /** Validated deployment limits used by every Team operation. */
  private readonly config: Required<Config>

  private readonly activity: TeamActivity
  private readonly lifecycle: TeamRuntimeLifecycle
  private readonly journal: TeamJournal
  private readonly roster: TeamRoster
  private readonly tasks: TeamTaskBoard
  private readonly swarm: TeamSwarmCoordinator

  constructor(ctx: Context, config: Config = {}) {
    super(ctx, 'agentTeams')
    this.config = {
      maxMembers: positiveLimit('maxMembers', config.maxMembers ?? DEFAULT_MAX_MEMBERS),
      maxTasks: positiveLimit('maxTasks', config.maxTasks ?? DEFAULT_MAX_TASKS),
      maxMessageBytes: positiveLimit('maxMessageBytes', config.maxMessageBytes ?? DEFAULT_MAX_MESSAGE_BYTES),
      disposalTimeoutMs: positiveLimit(
        'disposalTimeoutMs',
        config.disposalTimeoutMs ?? DEFAULT_DISPOSAL_TIMEOUT_MS,
      ),
    }

    this.activity = new TeamActivity()
    this.lifecycle = new TeamRuntimeLifecycle(this.config.disposalTimeoutMs)
    this.journal = new TeamJournal(ctx, (root) => { this.activity.notify(TeamId(root.id)) })
    this.roster = new TeamRoster(ctx, this.journal, this.lifecycle, this.config.maxMembers)
    this.tasks = new TeamTaskBoard(this.journal, this.config.maxTasks)
    this.swarm = new TeamSwarmCoordinator(
      ctx,
      this.lifecycle,
      this.journal,
      this.roster,
      this.tasks,
      async (caller, request) => {
        if (this.lifecycle.disposed) throw new TeamError('Agent Teams service is disposing', 'TEAM_DISPOSED')
        return await this.lifecycle.track(this.sendAdmitted(caller, {
          ...request,
          signal: AbortSignal.any([request.signal, this.lifecycle.signal]),
        }, false))
      },
    )

    ctx.on('agent/created', ({ agent }) => { this.scheduleRecovery(agent) })
    ctx.on('agent/status', ({ agent }) => {
      const membership = this.roster.tryMembership(agent)
      if (membership !== undefined) this.activity.notify(membership.id)
    })
    ctx.on('session/event', (session, event) => {
      this.swarm.observeSessionEvent(session, event)
    })
    ctx.on('session/disposed', (session) => {
      this.swarm.observeSessionDisposed(session)
    })
    ctx.effect(() => {
      const liveProjection = {
        ...teamProjectionDefinition,
        wire: {
          ...teamProjectionDefinition.wire,
          view: (state: Parameters<typeof teamProjectionView>[0]) => {
            const base = teamProjectionView(state)
            const leadOrg = this.roster.resolveLeadIdentity(brandString<SessionId>(state.id))
            return withLeadOrgIdentity(base, leadOrg)
          },
        },
      }
      const disposeProjection = ctx.root.sessionProjections.register(liveProjection)
      return async () => {
        try {
          await this.disposeRuntime()
        } finally {
          disposeProjection()
        }
      }
    }, 'agentTeams.runtimeLifecycle()')
    for (const agent of ctx.agents.list()) this.scheduleRecovery(agent)
  }

  /**
   * Resolve one exact live Agent's Team role.
   * @param agent - exact live Agent used as the authority credential.
   * @returns its root, Team identity, role, and model-facing name.
   */
  membership(agent: Agent): TeamMembership {
    return this.roster.membership(agent)
  }

  /**
   * List the runtime-enriched roster visible to one Team member.
   * @param agent - exact live Team member.
   * @returns Lead and teammate rows in creation order.
   */
  listMembers(agent: Agent): TeamMemberView[] {
    return this.roster.list(this.roster.membership(agent))
  }

  /**
   * Create one named, continuable direct child of the Team Lead.
   * @param caller - exact live Lead Agent.
   * @param request - immutable name, description, prompt, context mode, provider, and cancellation.
   * @returns the active roster row.
   */
  async spawnTeammate(caller: Agent, request: SpawnTeammateRequest): Promise<SpawnTeammateResult> {
    if (this.lifecycle.disposed) throw new TeamError('Agent Teams service is disposing', 'TEAM_DISPOSED')
    const membership = this.roster.membership(caller)
    if (membership.role !== 'lead') {
      throw new TeamError('only the Team Lead can create teammates', 'TEAM_LEAD_REQUIRED')
    }
    return await this.lifecycle.track(this.swarm.withLeadAdmissionLock(membership.root.id, async () => {
      if (this.lifecycle.disposed) throw new TeamError('Agent Teams service is disposing', 'TEAM_DISPOSED')
      request.signal.throwIfAborted()
      return await this.roster.spawn(caller, request)
    }))
  }

  /**
   * Steer one peer message into the target inbox or reject the attempt.
   * @param caller - exact live sending Team member.
   * @param request - target name, content, and cancellation before acceptance.
   * @returns accepted inbox identity; acceptance follows normal Agent persistence and does not await model processing.
   */
  async sendMessage(caller: Agent, request: SendTeamMessageRequest): Promise<SendTeamMessageResult> {
    if (this.lifecycle.disposed) throw new TeamError('Agent Teams service is disposing', 'TEAM_DISPOSED')
    return await this.lifecycle.track(this.sendAdmitted(caller, {
      ...request,
      signal: AbortSignal.any([request.signal, this.lifecycle.signal]),
    }))
  }

  /**
   * Create one unowned pending task in the Team Lead log.
   * @param caller - exact live Team member creating the task.
   * @param request - task text, blockers, and advisory write scopes.
   * @returns the revision-one task view.
   */
  async createTask(caller: Agent, request: CreateTeamTaskRequest): Promise<TeamTaskView> {
    if (this.lifecycle.disposed) throw new TeamError('Agent Teams service is disposing', 'TEAM_DISPOSED')
    const membership = this.roster.membership(caller)
    return await this.lifecycle.track(this.swarm.withLeadAdmissionLock(membership.root.id, async () => {
      if (this.lifecycle.disposed) throw new TeamError('Agent Teams service is disposing', 'TEAM_DISPOSED')
      return await this.tasks.create(membership, request)
    }))
  }

  /**
   * Return one task, including a deleted tombstone.
   * @param caller - exact live Team member reading the task.
   * @param id - Team-local task identity.
   * @returns the latest task value and derived readiness diagnostics.
   */
  getTask(caller: Agent, id: TeamTaskId): TeamTaskView {
    return this.tasks.get(this.roster.membership(caller), id)
  }

  /**
   * List current non-deleted tasks in numeric creation order.
   * @param caller - exact live Team member reading the board.
   * @returns detached current task views.
   */
  listTasks(caller: Agent): TeamTaskView[] {
    return this.tasks.list(this.roster.membership(caller))
  }

  /**
   * Compare-and-set one authorized task transition.
   * @param caller - exact live Team member authorizing the mutation.
   * @param request - task identity, expected revision, action, and action fields.
   * @returns the committed next task revision.
   */
  async updateTask(caller: Agent, request: UpdateTeamTaskRequest): Promise<TeamTaskView> {
    if (this.lifecycle.disposed) throw new TeamError('Agent Teams service is disposing', 'TEAM_DISPOSED')
    const membership = this.roster.membership(caller)
    return await this.lifecycle.track(this.swarm.withLeadAdmissionLock(membership.root.id, async () => {
      if (this.lifecycle.disposed) throw new TeamError('Agent Teams service is disposing', 'TEAM_DISPOSED')
      const updated = await this.tasks.update(caller, membership, request)
      if (request.action === 'complete') {
        await this.swarm.reconcileWaveCompletion(membership, updated.id)
      }
      return updated
    }))
  }

  /**
   * Fan out a parallel DAG wave of scoped worker subtasks with isolated contexts.
   * @param caller - exact live Team Lead Agent.
   * @param request - wave label, task definitions, providers, and abort signal.
   * @returns created wave, mapped tasks, spawned teammates, blocked task ids, and synthesis summary.
   */
  async dispatchWave(caller: Agent, request: DispatchSwarmWaveRequest): Promise<DispatchSwarmWaveResult> {
    if (this.lifecycle.disposed) throw new TeamError('Agent Teams service is disposing', 'TEAM_DISPOSED')
    return await this.lifecycle.track(this.swarm.dispatchWave(caller, {
      ...request,
      signal: AbortSignal.any([request.signal, this.lifecycle.signal]),
    }))
  }

  /**
   * Transfer ownership or delegate work using a compressed ContextPacket.
   * @param caller - exact live sending Team member.
   * @param request - target member, structured context packet fields, and abort signal.
   * @returns recorded handoff snapshot and accepted inbox message id.
   */
  async handoffTeammate(caller: Agent, request: HandoffTeammateRequest): Promise<HandoffTeammateResult> {
    if (this.lifecycle.disposed) throw new TeamError('Agent Teams service is disposing', 'TEAM_DISPOSED')
    return await this.lifecycle.track(this.swarm.handoff(caller, {
      ...request,
      signal: AbortSignal.any([request.signal, this.lifecycle.signal]),
    }))
  }

  /**
   * Record or update a verified node in the Team's shared Blackboard / Memory Graph.
   * @param caller - exact live Team member authoring the insight.
   * @param request - key, category, summary, confidence, tags, and outgoing links.
   * @returns committed insight node.
   */
  async recordInsight(caller: Agent, request: RecordTeamInsightRequest): Promise<SwarmInsightSnapshot> {
    return await this.swarm.recordInsight(caller, request)
  }

  /**
   * Query the Team's shared Blackboard / Memory Graph.
   * @param caller - exact live Team member reading shared memory.
   * @param query - optional kind, tag, author, search text, and limit filters.
   * @returns matching shared insight nodes.
   */
  queryMemory(caller: Agent, query?: QueryTeamMemoryRequest): SwarmInsightSnapshot[] {
    return this.swarm.queryMemory(caller, query)
  }

  /**
   * Wait for the next Team-domain or member-status change.
   * @param caller - exact live Team member waiting for activity.
   * @param timeoutMs - bounded wait duration from ten seconds through one hour.
   * @param signal - caller cancellation for the wait only.
   * @returns one observed change or a timeout result.
   */
  async waitForChange(caller: Agent, timeoutMs: number, signal: AbortSignal): Promise<TeamWaitResult> {
    const membership = this.roster.membership(caller)
    return await this.activity.wait(membership.id, timeoutMs, signal)
  }

  /**
   * Interrupt one live teammate turn without clearing its pending inbox.
   * @param caller - exact live Lead Agent.
   * @param targetName - durable teammate name.
   * @returns the target status sampled before cancellation.
   */
  interrupt(caller: Agent, targetName: string): { previousStatus: 'running' | 'inactive' } {
    return this.roster.interrupt(caller, targetName)
  }

  /**
   * List active Org Resident agents mounted on the Host context for Swarm binding and prompting.
   * @returns active Org residents, or an empty array when Org services are absent.
   */
  listOrgResidents(): ResolvedOrgResident[] {
    return this.roster.listOrgResidents()
  }

  /**
   * Resolve the Org Resident bound to one Team Lead Session, if any.
   * @param rootId - Lead Session identity.
   * @returns resolved Lead Org resident, or undefined when unbound.
   */
  resolveLeadOrgResident(rootId: SessionId): ResolvedOrgResident | undefined {
    return this.roster.resolveLeadOrgResident(rootId)
  }

  /**
   * Resolve Swarm Mode orchestration preferences persisted on one Lead Session, if any.
   * @param rootId - Lead Session identity.
   * @returns resolved Swarm Mode preferences, or undefined when unset.
   */
  resolveSessionSwarmMode(rootId: SessionId): ResolvedSessionSwarmMode | undefined {
    return resolveSessionSwarmModeFromWorkspace(this.ctx, rootId)
  }

  /**
   * Resolve a caller without throwing, used by scoped-tool installation and observers.
   * @param agent - candidate exact live Agent.
   * @returns Team membership, or undefined for non-Team subagents and stale identities.
   */
  tryMembership(agent: Agent): TeamMembership | undefined {
    return this.roster.tryMembership(agent)
  }

  /** Deliver an admitted send using the Lead's authority and the actual sender's identity. */
  private async sendAdmitted(
    caller: Agent,
    request: SendTeamMessageRequest,
    allowAutoSpawn = true,
  ): Promise<SendTeamMessageResult> {
    const membership = this.roster.membership(caller)
    request.signal.throwIfAborted()
    const { root } = membership
    const state = this.journal.state(root)
    let target: { id: SessionId; name: string }
    try {
      target = resolveActiveMember(root, state, request.target)
    } catch (error: unknown) {
      if (
        !allowAutoSpawn
        || !(error instanceof TeamError)
        || error.code !== 'TEAM_MEMBER_NOT_FOUND'
        || membership.role !== 'lead'
      ) {
        throw error
      }
      const outcome = await this.swarm.withLeadAdmissionLock(root.id, async (): Promise<
        | { readonly kind: 'existing'; readonly target: { id: SessionId; name: string } }
        | { readonly kind: 'spawned'; readonly messageId: SendTeamMessageResult['messageId'] }
      > => {
        if (this.lifecycle.disposed) throw new TeamError('Agent Teams service is disposing', 'TEAM_DISPOSED')
        request.signal.throwIfAborted()
        const latestState = this.journal.state(root)
        try {
          return { kind: 'existing', target: resolveActiveMember(root, latestState, request.target) }
        } catch (retryError: unknown) {
          if (!(retryError instanceof TeamError) || retryError.code !== 'TEAM_MEMBER_NOT_FOUND') {
            throw retryError
          }
        }
        const raw = request.target.trim()
        const slug = residentSlug(raw)
        const { matchedOrg, collided } = this.roster.resolveUnclaimedOrgResident(root, {
          residentId: raw,
          displayName: raw,
          ...(slug.length > 0 ? { name: slug } : {}),
        })
        if (matchedOrg === undefined || collided) throw error
        const content = [
          { type: 'text' as const, text: `Team message from ${membership.name}:` },
          ...structuredClone(request.content),
        ]
        if (Buffer.byteLength(JSON.stringify(content), 'utf8') > this.config.maxMessageBytes) {
          throw new TeamError(`team message exceeds ${this.config.maxMessageBytes} bytes`, 'TEAM_MESSAGE_TOO_LARGE')
        }
        const spawned = await this.roster.spawn(caller, {
          name: matchedOrg.slug || residentSlug(matchedOrg.displayName) || 'teammate',
          displayName: matchedOrg.displayName,
          residentId: matchedOrg.residentId,
          description: matchedOrg.roleTitle ?? matchedOrg.displayName,
          context: 'fresh',
          provider: 'spawn',
          prompt: content,
          signal: request.signal,
        })
        this.activity.notify(membership.id)
        return { kind: 'spawned', messageId: spawned.initialMessageId }
      })
      if (outcome.kind === 'spawned') return { messageId: outcome.messageId }
      target = outcome.target
    }
    if (target.id === caller.id) throw new TeamError('a Team member cannot message itself', 'TEAM_SELF_MESSAGE')
    const content = [
      { type: 'text' as const, text: `Team message from ${membership.name}:` },
      ...structuredClone(request.content),
    ]
    if (Buffer.byteLength(JSON.stringify(content), 'utf8') > this.config.maxMessageBytes) {
      throw new TeamError(`team message exceeds ${this.config.maxMessageBytes} bytes`, 'TEAM_MESSAGE_TOO_LARGE')
    }
    const source = { kind: 'agent-message' as const, form: 'relay' as const, senderSessionId: caller.id }
    let messageId
    if (target.id === root.id) {
      const input = createUserMessage({ content, source })
      root.steer(input)
      messageId = input.id
    } else {
      messageId = await steerHostSubagentPrompt(this.ctx.subagents, root, target.id, content, source, request.signal)
    }
    this.activity.notify(membership.id)
    return { messageId }
  }

  /** Queue one contained provisioning reconciliation after publication has unwound. */
  private scheduleRecovery(agent: Agent): void {
    queueMicrotask(() => {
      if (this.lifecycle.disposed) return
      void this.roster.recoverFor(agent, this.lifecycle.signal).catch((error: unknown) => {
        if (this.lifecycle.disposed) return
        this.ctx.logger.warn(`Agent Teams recovery for "${agent.id}" failed: ${errorMessage(error)}`)
      })
    })
  }

  /** Stop Team-owned live branches and release every waiter before service disposal completes. */
  private async disposeRuntime(): Promise<void> {
    this.lifecycle.close()
    this.activity.close()

    const failures: unknown[] = []
    await this.lifecycle.settle(this.lifecycle.pending(), failures)
    for (const [root, childIds] of this.roster.liveChildrenByRoot()) {
      try {
        await this.roster.stopTeammates(root, childIds)
      } catch (error: unknown) {
        failures.push(error)
      }
    }
    if (failures.length > 0) throw new AggregateError(failures, 'Agent Teams runtime disposal failed')
  }
}

export default TeamService
