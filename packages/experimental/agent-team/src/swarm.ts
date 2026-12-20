/** Swarm orchestration waves, structured context handoffs, and shared blackboard memory. */

import { randomUUID } from 'node:crypto'
import type { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import type { ContentBlock } from '@moonweaveai/orsus-llm'
import type { Session, SessionEvent, SessionId } from '@moonweaveai/orsus-session'
import { errorMessage, TeamError } from './error.ts'
import type { TeamJournal } from './journal.ts'
import type { TeamRuntimeLifecycle } from './lifecycle.ts'
import type { ResolvedOrgResident } from './org-bridge.ts'
import type { TeamMembership, TeamRoster } from './roster.ts'
import { extractConciseRoleLabel, resolveActiveMember } from './roster.ts'
import type { TeamTaskBoard } from './task-board.ts'
import {
  TeamHandoffId,
  TeamId,
  TeamInsightId,
  TeamSpanId,
  TeamTaskId,
  TeamWaveId,
} from './types.ts'
import type {
  DispatchSwarmWaveRequest,
  DispatchSwarmWaveResult,
  HandoffTeammateRequest,
  HandoffTeammateResult,
  QueryTeamMemoryRequest,
  RecordTeamInsightRequest,
  SendTeamMessageRequest,
  SendTeamMessageResult,
  SwarmAgentState,
  SwarmContextPacket,
  SwarmHandoffSnapshot,
  SwarmInsightSnapshot,
  SwarmSpanSnapshot,
  SwarmWaveSnapshot,
  SwarmWaveTaskInput,
  TeamMemberView,
  TeamTaskView,
} from './types.ts'
import { requiredText, writeScope } from './validation.ts'

const DEFAULT_TOKEN_BUDGET = 4_000
const MAX_WAVE_TASKS = 32
const APPROX_RAW_WINDOW_TOKENS = 24_000

/** Normalize an arbitrary role label into a valid lower-kebab-case teammate name. */
function slugMemberName(raw: string, fallbackIndex: number): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-+|-+$/gu, '')
    .slice(0, 56)
    .replace(/-+$/gu, '')
  if (cleaned.length === 0 || cleaned === 'lead') return `worker-${fallbackIndex}`
  return cleaned
}

/** Deduplicate a candidate teammate slug against already-taken names in the Team roster. */
function deduplicateMemberName(base: string, existingNames: ReadonlySet<string>): string {
  if (!existingNames.has(base)) return base
  const trimmedBase = base.slice(0, 58).replace(/-+$/gu, '') || 'worker'
  let suffix = 2
  while (suffix < 10_000) {
    const candidate = `${trimmedBase}-${suffix}`
    if (!existingNames.has(candidate)) return candidate
    suffix += 1
  }
  const fallbackBase = base.slice(0, 50).replace(/-+$/gu, '') || 'worker'
  return `${fallbackBase}-${randomUUID().slice(0, 6)}`
}

/** Extract a concise first clause (up to `maxChars`) from a potentially long task objective. */
function firstClause(text: string, maxChars = 36): string {
  const collapsed = text.replace(/\s+/gu, ' ').trim()
  if (collapsed.length === 0) return ''
  const boundary = collapsed.search(/[。；;!\n]|(?:\.\s)|(?:，)|(?:,\s)/u)
  const clause = boundary > 0 && boundary <= maxChars ? collapsed.slice(0, boundary).trim() : collapsed
  if (clause.length <= maxChars) return clause
  return `${clause.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`
}

/** Compute a concise display title for a wave task card and its worker trace span. */
function conciseWaveTitle(spec: SwarmWaveTaskInput): string {
  const explicit = spec.title?.trim()
  if (explicit !== undefined && explicit.length > 0) return firstClause(explicit, 48)
  const role = spec.role.trim()
  if (role.length > 0) return firstClause(role, 36)
  return firstClause(spec.objective, 36)
}

interface TrackedWorkerSpan {
  readonly rootId: SessionId
  readonly agentName: string
  readonly waveId: TeamWaveId
  readonly waveSpanId: TeamSpanId
  span: SwarmSpanSnapshot
  tokenIn: number
  tokenOut: number
  hasRealUsage: boolean
}

interface PendingChildTelemetry {
  tokenIn: number
  tokenOut: number
  hasRealUsage: boolean
  ended?: { readonly time: number; readonly failed: boolean; readonly reasonKind: string }
}

/** Normalize an array of non-empty trimmed strings with deduplication. */
function cleanStringList(values: readonly string[] | undefined, field: string, maxItems = 32, maxLength = 512): string[] {
  if (values === undefined) return []
  if (values.length > maxItems) {
    throw new TeamError(`${field} exceeds ${maxItems} items`, 'TEAM_INVALID_ARGUMENT')
  }
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of values) {
    const text = requiredText(raw, field, maxLength)
    if (!seen.has(text)) {
      seen.add(text)
      out.push(text)
    }
  }
  return out
}

/** Approximate token count for a compressed context packet (~4 chars/token). */
function estimatePacketTokens(packet: Omit<SwarmContextPacket, 'compressionRatio'>): number {
  const chars = packet.objective.length
    + packet.constraints.reduce((sum, item) => sum + item.length, 0)
    + packet.keyFacts.reduce((sum, item) => sum + item.length, 0)
    + packet.artifactPaths.reduce((sum, item) => sum + item.length, 0)
    + (packet.openQuestions ?? []).reduce((sum, item) => sum + item.length, 0)
  return Math.max(32, Math.ceil(chars / 4))
}

/** Build a validated ContextPacket with computed compression ratio. */
function buildContextPacket(input: {
  readonly objective: string
  readonly constraints?: readonly string[]
  readonly keyFacts?: readonly string[]
  readonly artifactPaths?: readonly string[]
  readonly openQuestions?: readonly string[]
  readonly tokenBudget?: number
  readonly droppedNoiseSummary?: string
}): SwarmContextPacket {
  const objective = requiredText(input.objective, 'objective', 2_048)
  const constraints = cleanStringList(input.constraints, 'constraints')
  const keyFacts = cleanStringList(input.keyFacts, 'keyFacts')
  const artifactPaths = cleanStringList(input.artifactPaths, 'artifactPaths')
  const openQuestions = cleanStringList(input.openQuestions, 'openQuestions')
  const tokenBudget = input.tokenBudget ?? DEFAULT_TOKEN_BUDGET
  if (!Number.isSafeInteger(tokenBudget) || tokenBudget < 64 || tokenBudget > 1_000_000) {
    throw new TeamError('tokenBudget must be an integer from 64 through 1000000', 'TEAM_INVALID_ARGUMENT')
  }
  const droppedNoiseSummary = input.droppedNoiseSummary === undefined || input.droppedNoiseSummary.trim().length === 0
    ? undefined
    : requiredText(input.droppedNoiseSummary, 'droppedNoiseSummary', 1_024)

  const base = {
    objective,
    constraints,
    keyFacts,
    artifactPaths,
    ...openQuestions.length === 0 ? {} : { openQuestions },
    tokenBudget,
    ...droppedNoiseSummary === undefined ? {} : { droppedNoiseSummary },
  }
  const estimated = estimatePacketTokens(base)
  const referenceWindow = Math.max(APPROX_RAW_WINDOW_TOKENS, tokenBudget * 4, estimated * 2)
  const rawRatio = 1 - Math.min(0.95, estimated / referenceWindow)
  const compressionRatio = Math.round(Math.max(0.05, Math.min(0.99, rawRatio)) * 100) / 100
  return { ...base, compressionRatio }
}

/** Render a concise, noise-free prompt from a ContextPacket and relevant blackboard insights. */
function formatIsolatedPrompt(
  packet: SwarmContextPacket,
  options: {
    readonly senderName: string
    readonly taskId?: TeamTaskId
    readonly writeScopes?: readonly string[]
    readonly insights?: readonly SwarmInsightSnapshot[]
  },
): string {
  const lines: string[] = [
    `Structured handoff from ${options.senderName}`,
    options.taskId === undefined ? '' : `Task: ${options.taskId}`,
    `Objective: ${packet.objective}`,
  ].filter(line => line.length > 0)

  if (options.writeScopes !== undefined && options.writeScopes.length > 0) {
    lines.push(`Write scopes: ${options.writeScopes.join(', ')}`)
  }
  if (packet.constraints.length > 0) {
    lines.push('Constraints:', ...packet.constraints.map(item => `- ${item}`))
  }
  if (packet.keyFacts.length > 0) {
    lines.push('Key facts:', ...packet.keyFacts.map(item => `- ${item}`))
  }
  if (packet.artifactPaths.length > 0) {
    lines.push('Artifact paths:', ...packet.artifactPaths.map(item => `- ${item}`))
  }
  if (packet.openQuestions !== undefined && packet.openQuestions.length > 0) {
    lines.push('Open questions:', ...packet.openQuestions.map(item => `- ${item}`))
  }
  if (options.insights !== undefined && options.insights.length > 0) {
    lines.push(
      'Shared team memory:',
      ...options.insights.slice(0, 6).map(item => `- [${item.kind}] ${item.key}: ${item.summary}`),
    )
  }
  lines.push(`Token budget: ${packet.tokenBudget} (compression ${Math.round(packet.compressionRatio * 100)}%)`)
  return lines.join('\n')
}

/** Topologically sort wave tasks and reject duplicate ids, unknown local deps, and cycles. */
function orderWaveTasks(
  tasks: readonly SwarmWaveTaskInput[],
  existingTaskIds: ReadonlySet<TeamTaskId>,
): SwarmWaveTaskInput[] {
  if (tasks.length === 0 || tasks.length > MAX_WAVE_TASKS) {
    throw new TeamError(`wave must contain between 1 and ${MAX_WAVE_TASKS} tasks`, 'TEAM_INVALID_ARGUMENT')
  }
  const byId = new Map<string, SwarmWaveTaskInput>()
  for (const task of tasks) {
    const id = requiredText(task.id, 'task.id', 64)
    if (byId.has(id)) {
      throw new TeamError(`duplicate wave task id "${id}"`, 'TEAM_INVALID_ARGUMENT')
    }
    byId.set(id, { ...task, id })
  }

  for (const task of byId.values()) {
    for (const dep of task.dependsOn ?? []) {
      if (dep === task.id) {
        throw new TeamError(`wave task "${task.id}" cannot depend on itself`, 'TEAM_TASK_DEPENDENCY_CYCLE')
      }
      if (!byId.has(dep) && !existingTaskIds.has(TeamTaskId(dep))) {
        throw new TeamError(`wave dependency "${dep}" not found in wave or task board`, 'TEAM_TASK_NOT_FOUND')
      }
    }
  }

  const state = new Map<string, 'visiting' | 'visited'>()
  const ordered: SwarmWaveTaskInput[] = []
  const visit = (id: string): void => {
    const mark = state.get(id)
    if (mark === 'visited') return
    if (mark === 'visiting') {
      throw new TeamError(`wave task dependency cycle involving "${id}"`, 'TEAM_TASK_DEPENDENCY_CYCLE')
    }
    const task = byId.get(id)
    if (task === undefined) return
    state.set(id, 'visiting')
    for (const dep of task.dependsOn ?? []) {
      if (byId.has(dep)) visit(dep)
    }
    state.set(id, 'visited')
    ordered.push(task)
  }
  for (const id of byId.keys()) visit(id)
  return ordered
}

/** Owns swarm waves, trace spans, structured handoffs, and the shared Team Memory Graph. */
export class TeamSwarmCoordinator {
  private readonly trackedSpans = new Map<SessionId, TrackedWorkerSpan>()
  private readonly pendingTelemetry = new Map<SessionId, PendingChildTelemetry>()
  private readonly leadAdmissionLocks = new Map<SessionId, Promise<void>>()

  /**
   * @param ctx - Team service context for resolving live Lead Agents and logging.
   * @param lifecycle - shared Team runtime admission cutoff.
   * @param journal - authoritative Lead-log transaction owner.
   * @param roster - teammate provisioning and lookup owner.
   * @param tasks - shared task DAG owner.
   * @param deliverMessage - peer message delivery callback on the parent TeamService.
   */
  constructor(
    private readonly ctx: Context,
    private readonly lifecycle: TeamRuntimeLifecycle,
    private readonly journal: TeamJournal,
    private readonly roster: TeamRoster,
    private readonly tasks: TeamTaskBoard,
    private readonly deliverMessage: (caller: Agent, request: SendTeamMessageRequest) => Promise<SendTeamMessageResult>,
  ) {}

  /**
   * Observe live child Session events so worker spans record real token usage and settle on `turn/end`.
   * @param session - Session emitting the event.
   * @param event - newly appended Session event.
   */
  observeSessionEvent(session: Session, event: SessionEvent): void {
    if (this.lifecycle.disposed) return
    if (event.type !== 'assistant/message' && event.type !== 'turn/end') return
    const sessionId = session.id
    const tracked = this.trackedSpans.get(sessionId)

    if (event.type === 'assistant/message') {
      const usage = event.data.usage
      const inputTok = typeof usage?.inputTokens === 'number' && Number.isFinite(usage.inputTokens)
        ? Math.max(0, Math.round(usage.inputTokens))
        : 0
      const outputTok = typeof usage?.outputTokens === 'number' && Number.isFinite(usage.outputTokens)
        ? Math.max(0, Math.round(usage.outputTokens))
        : 0
      if (inputTok === 0 && outputTok === 0) return

      if (tracked !== undefined) {
        tracked.tokenIn += inputTok
        tracked.tokenOut += outputTok
        tracked.hasRealUsage = true
        tracked.span = {
          ...tracked.span,
          tokenIn: tracked.tokenIn,
          tokenOut: tracked.tokenOut,
        }
        this.scheduleSpanUpdate(tracked.rootId, tracked.span)
        return
      }
      if (session.header.parentSession !== undefined && this.ctx.agents.get(session.header.parentSession) !== undefined) {
        const pending = this.pendingTelemetry.get(sessionId) ?? { tokenIn: 0, tokenOut: 0, hasRealUsage: false }
        pending.tokenIn += inputTok
        pending.tokenOut += outputTok
        pending.hasRealUsage = true
        this.setPendingTelemetry(sessionId, pending)
      }
      return
    }

    const reasonKind = event.data.reason.kind
    const failed = reasonKind === 'error' || reasonKind === 'aborted' || reasonKind === 'interrupted'
    const endTime = typeof event.time === 'number' && Number.isFinite(event.time) ? event.time : Date.now()
    if (tracked !== undefined) {
      this.trackedSpans.delete(sessionId)
      this.scheduleWorkerSettlement(tracked, endTime, failed, reasonKind)
      return
    }
    if (session.header.parentSession !== undefined && this.ctx.agents.get(session.header.parentSession) !== undefined) {
      const pending = this.pendingTelemetry.get(sessionId) ?? { tokenIn: 0, tokenOut: 0, hasRealUsage: false }
      pending.ended = { time: endTime, failed, reasonKind }
      this.setPendingTelemetry(sessionId, pending)
      return
    }
    if (session.header.parentSession === undefined && this.ctx.agents.get(sessionId) !== undefined) {
      this.scheduleLeadTurnSettlement(sessionId, endTime, failed, reasonKind)
    }
  }

  /**
   * Settle any still-open worker span when a child Session is disposed.
   * Retained `pendingTelemetry` for already-finished fast turns stays buffered until `registerWorkerSpan` consumes it.
   * @param session - disposed Session.
   */
  observeSessionDisposed(session: Session): void {
    const tracked = this.trackedSpans.get(session.id)
    if (tracked === undefined) return
    this.trackedSpans.delete(session.id)
    if (!this.lifecycle.disposed) {
      this.scheduleWorkerSettlement(tracked, Date.now(), false, 'completed')
    }
  }

  /**
   * Serialize capacity-checked admission operations (waves, direct task creation, and teammate spawns)
   * per Team Lead so concurrent calls cannot race past `maxTasks` or `maxMembers`.
   * @param rootId - Team Lead session id whose admission queue is acquired.
   * @param work - critical section executed exclusively for this Lead.
   * @returns result of `work`.
   */
  async withLeadAdmissionLock<T>(rootId: SessionId, work: () => Promise<T>): Promise<T> {
    const previous = this.leadAdmissionLocks.get(rootId) ?? Promise.resolve()
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const tail = previous.then(() => gate, () => gate)
    this.leadAdmissionLocks.set(rootId, tail)
    await previous.catch(() => undefined)
    try {
      return await work()
    } finally {
      release()
      if (this.leadAdmissionLocks.get(rootId) === tail) {
        this.leadAdmissionLocks.delete(rootId)
      }
    }
  }

  /** Resolve a wave task's reused member or newly generated lower-kebab-case slug. */
  private resolveWaveWorkerTarget(
    root: Agent,
    spec: SwarmWaveTaskInput,
    roleDescription: string,
    workerIndex: number,
    members: ReturnType<TeamJournal['state']>['members'],
    assignedMembers: ReadonlySet<string>,
    existingNames: ReadonlySet<string>,
    extraMembers: readonly Pick<ReturnType<TeamJournal['state']>['members'][number], 'phase' | 'residentId' | 'displayName'>[] = [],
    extraResidents: readonly ResolvedOrgResident[] = [],
  ): {
    readonly existingMember: ReturnType<TeamJournal['state']>['members'][number] | undefined
    readonly desiredName: string
    readonly spawnName: string
    readonly simulatedClaim: Pick<ReturnType<TeamJournal['state']>['members'][number], 'phase' | 'residentId' | 'displayName'>
    readonly simulatedResident?: ResolvedOrgResident
  } {
    const resolvedOrg = this.roster.resolveUnclaimedOrgResident(root, {
      ...spec.residentId === undefined ? {} : { residentId: spec.residentId },
      name: spec.role,
      ...spec.displayName === undefined ? {} : { displayName: spec.displayName },
      role: spec.roleTitle ?? spec.role,
    }, extraMembers, extraResidents)
    const leadId = resolvedOrg.leadOrg?.residentId
    const leadSlugLower = resolvedOrg.leadOrg?.slug.trim().toLowerCase() ?? ''
    const specRoleLabel = extractConciseRoleLabel(spec.role)
    const rawBaseSource = resolvedOrg.matchedOrg !== undefined
      ? (resolvedOrg.matchedOrg.slug || resolvedOrg.matchedOrg.displayName)
      : resolvedOrg.collided
        ? (specRoleLabel ?? spec.role)
        : (spec.displayName ?? specRoleLabel ?? spec.role)
    let baseName = slugMemberName(rawBaseSource, workerIndex)
    if (leadSlugLower.length > 0 && baseName === leadSlugLower) {
      baseName = `worker-${workerIndex}`
    }
    const existingMember = members.find(
      member => member.phase === 'active'
        && !assignedMembers.has(member.name)
        && (
          member.name === baseName
          || (
            spec.residentId !== undefined
            && spec.residentId !== leadId
            && member.residentId === spec.residentId
          )
        ),
    )
    if (existingMember !== undefined) {
      return {
        existingMember,
        desiredName: existingMember.name,
        spawnName: existingMember.name,
        simulatedClaim: { phase: 'active' },
      }
    }
    const desiredName = deduplicateMemberName(baseName, existingNames)
    // Run the exact spawn planner with the generated desiredName and roleDescription
    // so preflight predicts the same residentId, displayName, and final slug as roster.spawn.
    const planned = this.roster.planSpawnIdentity(root, {
      requestedName: desiredName,
      description: roleDescription,
      ...spec.residentId === undefined ? {} : { residentId: spec.residentId },
      ...spec.displayName === undefined ? {} : { displayName: spec.displayName },
      ...spec.roleTitle === undefined ? {} : { roleTitle: spec.roleTitle },
      ...spec.teamId === undefined ? {} : { teamId: spec.teamId },
      ...spec.teamName === undefined ? {} : { teamName: spec.teamName },
      ...spec.ownerId === undefined ? {} : { ownerId: spec.ownerId },
      ...spec.avatarSeed === undefined ? {} : { avatarSeed: spec.avatarSeed },
      ...spec.model === undefined ? {} : { model: spec.model },
    }, undefined, extraMembers, existingNames, extraResidents)
    return {
      existingMember: undefined,
      desiredName,
      spawnName: planned.name,
      simulatedClaim: {
        phase: 'active',
        ...planned.orgIdentity.residentId === undefined ? {} : { residentId: planned.orgIdentity.residentId },
        ...planned.orgIdentity.displayName === undefined ? {} : { displayName: planned.orgIdentity.displayName },
      },
      ...planned.simulatedResident === undefined ? {} : { simulatedResident: planned.simulatedResident },
    }
  }

  /** Store buffered child telemetry with a small FIFO cap so fast-completing workers never lose settlement. */
  private setPendingTelemetry(sessionId: SessionId, entry: PendingChildTelemetry): void {
    this.pendingTelemetry.set(sessionId, entry)
    if (this.pendingTelemetry.size > 256) {
      const oldest = this.pendingTelemetry.keys().next().value
      if (oldest !== undefined) this.pendingTelemetry.delete(oldest)
    }
  }

  /**
   * Fan out a parallel DAG wave of scoped worker subtasks with isolated contexts.
   * @param caller - exact live Team Lead Agent.
   * @param request - wave label, task specifications, providers, and abort signal.
   * @returns created wave, mapped tasks, spawned teammates, blocked ids, and synthesis summary.
   */
  async dispatchWave(caller: Agent, request: DispatchSwarmWaveRequest): Promise<DispatchSwarmWaveResult> {
    const membership = this.roster.membership(caller)
    if (membership.role !== 'lead') {
      throw new TeamError('only the Team Lead can dispatch a swarm wave', 'TEAM_LEAD_REQUIRED')
    }
    request.signal.throwIfAborted()
    const root = membership.root
    return this.withLeadAdmissionLock(root.id, async () => {
      if (this.lifecycle.disposed) throw new TeamError('Agent Teams service is disposing', 'TEAM_DISPOSED')
      request.signal.throwIfAborted()
      const initialState = this.journal.state(root)
      const existingTaskIds = new Set(
        initialState.tasks.filter(task => task.status !== 'deleted').map(task => task.id),
      )
      const ordered = orderWaveTasks(request.tasks, existingTaskIds)
      const now = Date.now()
      const waveId = TeamWaveId(`wave-${initialState.waves.length + 1}-${randomUUID().slice(0, 6)}`)
      const waveLabel = request.label === undefined || request.label.trim().length === 0
        ? `Wave ${initialState.waves.length + 1}`
        : requiredText(request.label, 'label', 160)
      const waveSpanId = TeamSpanId(`span-${randomUUID().slice(0, 8)}`)

      // Pre-validate every task specification before any durable state transition,
      // task creation, or worker spawn so invalid inputs never leave partial waves.
      const preparedTasks = ordered.map((spec) => {
        const seenDeps = new Set<string>()
        for (const dep of spec.dependsOn ?? []) {
          if (seenDeps.has(dep)) {
            throw new TeamError(`duplicate blocker "${dep}"`, 'TEAM_INVALID_ARGUMENT')
          }
          seenDeps.add(dep)
        }
        const shortTitle = requiredText(conciseWaveTitle(spec), 'subject', 200)
        const roleDescription = requiredText(spec.role, 'role', 200)
        const packet = buildContextPacket({
          objective: spec.objective,
          ...spec.contextPacket,
        })
        const writeScopes = [...new Set((spec.writeScope ?? []).map(writeScope))]
        return { spec, shortTitle, roleDescription, packet, writeScopes }
      })

      // Pre-validate capacity and every generated worker name before any durable state transition,
      // task creation, or worker spawn so capacity or naming errors never leave partial waves.
      this.tasks.assertCanCreate(membership, preparedTasks.length)
      const waveLocalIds = new Set(preparedTasks.map(item => item.spec.id))
      const completedTaskIds = new Set(
        initialState.tasks.filter(task => task.status === 'completed').map(task => task.id),
      )
      const plannedExistingNames = new Set(initialState.members.map(member => member.name))
      const plannedAssignedMembers = new Set<string>()
      const simulatedClaims: Pick<ReturnType<TeamJournal['state']>['members'][number], 'phase' | 'residentId' | 'displayName'>[] = []
      const simulatedResidents: ResolvedOrgResident[] = []
      let plannedWorkerIndex = 0
      let plannedNewSpawns = 0
      for (const prepared of preparedTasks) {
        const { spec, roleDescription } = prepared
        const initiallyReady = (spec.dependsOn ?? []).every(
          dep => !waveLocalIds.has(dep) && completedTaskIds.has(TeamTaskId(dep)),
        )
        if (!initiallyReady) continue
        plannedWorkerIndex += 1
        const target = this.resolveWaveWorkerTarget(
          root,
          spec,
          roleDescription,
          plannedWorkerIndex,
          initialState.members,
          plannedAssignedMembers,
          plannedExistingNames,
          simulatedClaims,
          simulatedResidents,
        )
        plannedAssignedMembers.add(target.spawnName)
        if (target.existingMember === undefined) {
          this.roster.assertMemberName(target.desiredName)
          plannedExistingNames.add(target.spawnName)
          simulatedClaims.push(target.simulatedClaim)
          if (target.simulatedResident !== undefined) {
            simulatedResidents.push(target.simulatedResident)
          }
          plannedNewSpawns += 1
        }
      }
      this.roster.assertCanSpawn(root, plannedNewSpawns)

      await this.recordState(root, 'lead', 'idle', 'planning', now, `Planning ${waveLabel}`)

      const taskIdMap: Record<string, TeamTaskId> = {}
      const createdTasks: TeamTaskView[] = []
      for (const prepared of preparedTasks) {
        const blockedBy = (prepared.spec.dependsOn ?? []).map(dep => taskIdMap[dep] ?? TeamTaskId(dep))
        const created = await this.tasks.create(membership, {
          subject: prepared.shortTitle,
          description: prepared.packet.objective,
          blockedBy,
          ...prepared.spec.writeScope === undefined ? {} : { writeScopes: prepared.writeScopes },
        })
        taskIdMap[prepared.spec.id] = created.id
        createdTasks.push(created)
      }

      const spawnedMembers: TeamMemberView[] = []
      const blockedTaskIds: TeamTaskId[] = []
      const assignedMembers = new Set<string>()
      const finalTasks: TeamTaskView[] = []
      const sharedInsights = this.journal.state(root).insights

      await this.recordState(root, 'lead', 'planning', 'executing', Date.now(), `Dispatching ${preparedTasks.length} tasks`)

      let workerIndex = 0
      for (let i = 0; i < preparedTasks.length; i++) {
        const prepared = preparedTasks[i]
        const taskView = createdTasks[i]
        if (prepared === undefined || taskView === undefined) continue
        const { spec, shortTitle, roleDescription, packet } = prepared
        if (!taskView.ready) {
          blockedTaskIds.push(taskView.id)
          finalTasks.push(taskView)
          continue
        }

        workerIndex += 1
        const currentState = this.journal.state(root)
        const existingNames = new Set(currentState.members.map(member => member.name))
        const { existingMember, desiredName } = this.resolveWaveWorkerTarget(
          root,
          spec,
          roleDescription,
          workerIndex,
          currentState.members,
          assignedMembers,
          existingNames,
        )
        const promptText = formatIsolatedPrompt(packet, {
          senderName: 'lead',
          taskId: taskView.id,
          writeScopes: taskView.writeScopes,
          insights: sharedInsights,
        })

        const dispatchStartMs = Date.now()
        let targetName: string
        let targetSessionId: SessionId
        let targetDisplayName: string
        if (existingMember !== undefined) {
          targetName = existingMember.name
          targetSessionId = existingMember.id
          targetDisplayName = existingMember.displayName ?? targetName
          this.pendingTelemetry.delete(targetSessionId)
          await this.deliverMessage(caller, {
            target: targetName,
            content: [{ type: 'text', text: promptText }],
            signal: request.signal,
          })
        } else {
          const contextMode = spec.context ?? 'fresh'
          const provider = contextMode === 'fork' ? request.forkProvider : request.freshProvider
          const spawned = await this.roster.spawn(caller, {
            name: desiredName,
            description: roleDescription,
            prompt: [{ type: 'text', text: promptText }],
            context: contextMode,
            provider,
            ...spec.residentId === undefined ? {} : { residentId: spec.residentId },
            ...spec.displayName === undefined ? {} : { displayName: spec.displayName },
            ...spec.roleTitle === undefined ? {} : { roleTitle: spec.roleTitle },
            ...spec.teamId === undefined ? {} : { teamId: spec.teamId },
            ...spec.teamName === undefined ? {} : { teamName: spec.teamName },
            ...spec.ownerId === undefined ? {} : { ownerId: spec.ownerId },
            ...spec.avatarSeed === undefined ? {} : { avatarSeed: spec.avatarSeed },
            ...spec.model === undefined ? {} : { model: spec.model },
            signal: request.signal,
          })
          spawnedMembers.push(spawned.member)
          targetName = spawned.member.name
          targetSessionId = spawned.member.id
          targetDisplayName = spawned.member.displayName ?? targetName
        }
        assignedMembers.add(targetName)

        const reassigned = await this.tasks.update(caller, membership, {
          taskId: taskView.id,
          expectedRevision: taskView.revision,
          action: 'reassign',
          owner: targetName,
        })
        finalTasks.push(reassigned)

        const dispatchTime = Date.now()
        const handoff: SwarmHandoffSnapshot = {
          id: TeamHandoffId(`handoff-${randomUUID().slice(0, 8)}`),
          fromAgent: 'lead',
          toAgent: targetName,
          timestamp: dispatchTime,
          packet,
          taskId: taskView.id,
        }
        const workerSpan: SwarmSpanSnapshot = {
          id: TeamSpanId(`span-${randomUUID().slice(0, 8)}`),
          parentSpanId: waveSpanId,
          agentId: targetSessionId,
          agentName: targetDisplayName,
          kind: 'worker',
          label: shortTitle,
          startMs: dispatchStartMs,
          tokenIn: estimatePacketTokens(packet),
          tokenOut: 0,
          status: 'running',
          depth: 1,
        }
        await this.journal.transact(root.id, async () => {
          const teamId = TeamId(root.id)
          await this.journal.appendAndFlush(root, 'team/handoff', { version: 2, teamId, handoff })
          await this.journal.appendAndFlush(root, 'team/span', { version: 2, teamId, span: workerSpan })
          await this.journal.appendAndFlush(root, 'team/state', {
            version: 2,
            teamId,
            transition: { agentName: targetName, from: 'idle', to: 'executing', timestamp: dispatchTime, reason: shortTitle },
          })
        })
        this.registerWorkerSpan(root, targetSessionId, workerSpan, targetName, waveId, waveSpanId)
      }

      const waveEndMs = Date.now()
      const waveStartSpan: SwarmSpanSnapshot = {
        id: waveSpanId,
        agentId: root.id,
        agentName: 'lead',
        kind: 'orchestrator',
        label: waveLabel,
        startMs: now,
        endMs: waveEndMs,
        durationMs: Math.max(1, waveEndMs - now),
        tokenIn: ordered.length * 160,
        tokenOut: ordered.length * 90,
        status: 'ok',
        depth: 0,
      }
      const wave: SwarmWaveSnapshot = {
        id: waveId,
        label: waveLabel,
        status: 'running',
        taskIds: finalTasks.map(task => task.id),
        memberNames: [...assignedMembers],
        parentAgent: 'lead',
        startedAt: now,
        summary: `Dispatched ${finalTasks.length - blockedTaskIds.length} active task(s) and queued ${blockedTaskIds.length} dependent task(s).`,
      }

      await this.journal.transact(root.id, async () => {
        const teamId = TeamId(root.id)
        await this.journal.appendAndFlush(root, 'team/span', { version: 2, teamId, span: waveStartSpan })
        await this.journal.appendAndFlush(root, 'team/wave', { version: 2, teamId, wave })
        await this.reconcileWaveAfterWorkerSettlementInTx(root, waveId, waveSpanId, waveEndMs)
      })

      const synthesisSummary = `Wave "${waveLabel}" (${waveId}): ${finalTasks.length - blockedTaskIds.length} ready task(s) dispatched to [${[...assignedMembers].join(', ') || 'none'}], ${blockedTaskIds.length} blocked on DAG dependencies.`
      return {
        wave,
        tasks: finalTasks,
        taskIdMap,
        spawnedMembers,
        blockedTaskIds,
        synthesisSummary,
      }
    })
  }

  /**
   * Deliver a structured ContextPacket handoff to another Team member and record it durably.
   * @param caller - exact live sending Team member.
   * @param request - target member, compressed context fields, optional task id, and signal.
   * @returns durable handoff record and delivered inbox message id.
   */
  async handoff(caller: Agent, request: HandoffTeammateRequest): Promise<HandoffTeammateResult> {
    const membership = this.roster.membership(caller)
    request.signal.throwIfAborted()
    const root = membership.root
    const state = this.journal.state(root)
    const target = resolveActiveMember(root, state, request.target)
    if (target.id === caller.id) {
      throw new TeamError('a Team member cannot hand off to itself', 'TEAM_SELF_MESSAGE')
    }
    const packet = buildContextPacket({
      objective: request.objective,
      ...request.constraints === undefined ? {} : { constraints: request.constraints },
      ...request.keyFacts === undefined ? {} : { keyFacts: request.keyFacts },
      ...request.artifactPaths === undefined ? {} : { artifactPaths: request.artifactPaths },
      ...request.openQuestions === undefined ? {} : { openQuestions: request.openQuestions },
      ...request.tokenBudget === undefined ? {} : { tokenBudget: request.tokenBudget },
      ...request.droppedNoiseSummary === undefined ? {} : { droppedNoiseSummary: request.droppedNoiseSummary },
    })

    const now = Date.now()
    const handoff: SwarmHandoffSnapshot = {
      id: TeamHandoffId(`handoff-${randomUUID().slice(0, 8)}`),
      fromAgent: membership.name,
      toAgent: target.name,
      timestamp: now,
      packet,
      ...request.taskId === undefined ? {} : { taskId: request.taskId },
    }

    const content: ContentBlock[] = [{
      type: 'text',
      text: formatIsolatedPrompt(packet, {
        senderName: membership.name,
        ...request.taskId === undefined ? {} : { taskId: request.taskId },
        insights: state.insights,
      }),
    }]
    const receipt = await this.deliverMessage(caller, {
      target: target.name,
      content,
      signal: request.signal,
    })

    const handoffSpan: SwarmSpanSnapshot = {
      id: TeamSpanId(`span-${randomUUID().slice(0, 8)}`),
      agentId: caller.id,
      agentName: membership.name,
      kind: 'handoff',
      label: `${membership.name} -> ${target.name}: ${packet.objective.slice(0, 64)}`,
      startMs: now,
      endMs: Date.now(),
      durationMs: Math.max(1, Date.now() - now),
      tokenIn: estimatePacketTokens(packet),
      tokenOut: Math.round(estimatePacketTokens(packet) * (1 - packet.compressionRatio)),
      status: 'ok',
      depth: membership.role === 'lead' ? 1 : 2,
    }

    await this.journal.transact(root.id, async () => {
      const teamId = TeamId(root.id)
      await this.journal.appendAndFlush(root, 'team/handoff', { version: 2, teamId, handoff })
      await this.journal.appendAndFlush(root, 'team/span', { version: 2, teamId, span: handoffSpan })
      await this.journal.appendAndFlush(root, 'team/state', {
        version: 2,
        teamId,
        transition: { agentName: membership.name, from: 'executing', to: 'handoff', timestamp: now, reason: `Handoff to ${target.name}` },
      })
      await this.journal.appendAndFlush(root, 'team/state', {
        version: 2,
        teamId,
        transition: { agentName: target.name, from: 'idle', to: 'planning', timestamp: now + 1, reason: `Received handoff from ${membership.name}` },
      })
    })

    return { handoff, messageId: receipt.messageId }
  }

  /**
   * Write or update a verified node in the Team's shared Blackboard / Memory Graph.
   * @param caller - exact live Team member authoring the insight.
   * @param request - deduplication key, category, summary, confidence, tags, and outgoing links.
   * @returns the committed insight node.
   */
  async recordInsight(caller: Agent, request: RecordTeamInsightRequest): Promise<SwarmInsightSnapshot> {
    const membership = this.roster.membership(caller)
    const root = membership.root
    const key = requiredText(request.key, 'key', 120)
    const summary = requiredText(request.summary, 'summary', 4_096)
    const confidence = request.confidence ?? 0.9
    if (!Number.isFinite(confidence) || confidence < 0 || confidence > 1) {
      throw new TeamError('confidence must be a finite number between 0 and 1', 'TEAM_INVALID_ARGUMENT')
    }
    const tags = cleanStringList(request.tags, 'tags', 16, 64)
    const linksTo = cleanStringList(request.linksTo, 'linksTo', 32, 120).filter(link => link !== key)

    return this.journal.transact(root.id, async () => {
      const state = this.journal.state(root)
      const prior = state.insights.find(candidate => candidate.key === key)
      const now = Date.now()
      const insight: SwarmInsightSnapshot = {
        id: prior?.id ?? TeamInsightId(`insight-${randomUUID().slice(0, 8)}`),
        key,
        kind: request.kind,
        summary,
        authorAgent: membership.name,
        confidence,
        tags,
        linksTo,
        timestamp: now,
        revision: prior === undefined ? 1 : prior.revision + 1,
      }
      await this.journal.appendAndFlush(root, 'team/insight', {
        version: 2,
        teamId: TeamId(root.id),
        insight,
      })
      return insight
    })
  }

  /**
   * Query the Team's shared Blackboard / Memory Graph without mutating state.
   * @param caller - exact live Team member reading shared memory.
   * @param query - optional kind, tag, author, substring search, and limit filters.
   * @returns matching insight nodes in newest-first order.
   */
  queryMemory(caller: Agent, query: QueryTeamMemoryRequest = {}): SwarmInsightSnapshot[] {
    const membership = this.roster.membership(caller)
    const state = this.journal.state(membership.root)
    const search = query.search?.trim().toLowerCase()
    const tag = query.tag?.trim().toLowerCase()
    const author = query.author?.trim()
    const limit = query.limit ?? 50
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) {
      throw new TeamError('limit must be an integer from 1 through 200', 'TEAM_INVALID_ARGUMENT')
    }
    return state.insights
      .filter((node) => {
        if (query.kind !== undefined && node.kind !== query.kind) return false
        if (author !== undefined && author.length > 0 && node.authorAgent !== author) return false
        if (tag !== undefined && tag.length > 0 && !node.tags.some(item => item.toLowerCase() === tag)) return false
        if (search !== undefined && search.length > 0) {
          const haystack = `${node.key} ${node.summary} ${node.tags.join(' ')}`.toLowerCase()
          if (!haystack.includes(search)) return false
        }
        return true
      })
      .toSorted((left, right) => right.timestamp - left.timestamp)
      .slice(0, limit)
  }

  /**
   * Mark any running wave completed once all of its tasks reach a terminal state.
   * @param membership - caller membership whose Lead owns the wave log.
   * @param completedTaskId - task id that just transitioned to completed.
   */
  async reconcileWaveCompletion(membership: TeamMembership, completedTaskId: TeamTaskId): Promise<void> {
    const root = membership.root
    const state = this.journal.state(root)
    const affected = state.waves.filter(
      wave => wave.status === 'running' && wave.taskIds.includes(completedTaskId),
    )
    if (affected.length === 0) return

    await this.journal.transact(root.id, async () => {
      const current = this.journal.state(root)
      const teamId = TeamId(root.id)
      const now = Date.now()
      for (const wave of current.waves) {
        if (wave.status !== 'running' || !wave.taskIds.includes(completedTaskId)) continue
        const allDone = wave.taskIds.every((id) => {
          const task = current.tasks.find(candidate => candidate.id === id)
          return task === undefined || task.status === 'completed' || task.status === 'deleted'
        })
        if (!allDone) continue
        // Settle any worker spans still marked running for this wave before closing the wave.
        const latestBeforeClose = this.journal.state(root)
        const waveMemberIds = new Set(
          latestBeforeClose.members
            .filter(member => wave.memberNames.includes(member.name))
            .map(member => member.id),
        )
        for (const span of latestBeforeClose.spans) {
          if (span.status !== 'running') continue
          if (span.kind !== 'worker') continue
          const belongs = waveMemberIds.has(span.agentId as SessionId) || wave.memberNames.includes(span.agentName)
          if (!belongs || span.startMs < wave.startedAt) continue
          const spanEndMs = Math.max(span.startMs + 1, now)
          const settledSpan: SwarmSpanSnapshot = {
            ...span,
            endMs: spanEndMs,
            durationMs: Math.max(1, spanEndMs - span.startMs),
            status: 'ok',
          }
          this.trackedSpans.delete(span.agentId as SessionId)
          await this.journal.appendAndFlush(root, 'team/span', { version: 2, teamId, span: settledSpan })
          const memberName = latestBeforeClose.members.find(m => m.id === span.agentId)?.name ?? span.agentName
          await this.journal.appendAndFlush(root, 'team/state', {
            version: 2,
            teamId,
            transition: {
              agentName: memberName,
              from: 'executing',
              to: 'done',
              timestamp: spanEndMs,
              reason: `Completed ${settledSpan.label}`,
            },
          })
        }
        const settled: SwarmWaveSnapshot = {
          ...wave,
          status: 'completed',
          endedAt: now,
          summary: `Completed all ${wave.taskIds.length} wave task(s).`,
        }
        const synthSpan: SwarmSpanSnapshot = {
          id: TeamSpanId(`span-${randomUUID().slice(0, 8)}`),
          agentId: root.id,
          agentName: 'lead',
          kind: 'synthesis',
          label: `Synthesize ${wave.label}`,
          startMs: now,
          endMs: now + 1,
          durationMs: 1,
          tokenIn: 240,
          tokenOut: 120,
          status: 'ok',
          depth: 0,
        }
        await this.journal.appendAndFlush(root, 'team/wave', { version: 2, teamId, wave: settled })
        await this.journal.appendAndFlush(root, 'team/span', { version: 2, teamId, span: synthSpan })
        await this.journal.appendAndFlush(root, 'team/state', {
          version: 2,
          teamId,
          transition: { agentName: 'lead', from: 'executing', to: 'done', timestamp: now, reason: `Completed ${wave.label}` },
        })
      }
    })
  }

  /** Register a newly dispatched worker span and replay any telemetry already emitted by the child Session. */
  private registerWorkerSpan(
    root: Agent,
    childSessionId: SessionId,
    span: SwarmSpanSnapshot,
    agentName: string,
    waveId: TeamWaveId,
    waveSpanId: TeamSpanId,
  ): void {
    const tracked: TrackedWorkerSpan = {
      rootId: root.id,
      agentName,
      waveId,
      waveSpanId,
      span,
      tokenIn: 0,
      tokenOut: 0,
      hasRealUsage: false,
    }
    const pending = this.pendingTelemetry.get(childSessionId)
    this.pendingTelemetry.delete(childSessionId)
    if (pending !== undefined) {
      if (pending.hasRealUsage) {
        tracked.tokenIn = pending.tokenIn
        tracked.tokenOut = pending.tokenOut
        tracked.hasRealUsage = true
        tracked.span = { ...tracked.span, tokenIn: tracked.tokenIn, tokenOut: tracked.tokenOut }
      }
      if (pending.ended !== undefined) {
        this.scheduleWorkerSettlement(tracked, pending.ended.time, pending.ended.failed, pending.ended.reasonKind)
        return
      }
      if (pending.hasRealUsage) {
        this.scheduleSpanUpdate(root.id, tracked.span)
      }
    }
    this.trackedSpans.set(childSessionId, tracked)
  }

  /** Persist a live token-usage update onto the Lead Session log. */
  private scheduleSpanUpdate(rootId: SessionId, span: SwarmSpanSnapshot): void {
    if (this.lifecycle.disposed) return
    const run = (async () => {
      const root = this.ctx.agents.get(rootId)
      if (root === undefined || this.lifecycle.disposed) return
      await this.journal.transact(root.id, async () => {
        if (this.lifecycle.disposed || this.ctx.agents.get(rootId) !== root) return
        const existing = this.journal.state(root).spans.find(candidate => candidate.id === span.id)
        if (existing !== undefined && existing.status !== 'running') return
        await this.journal.appendAndFlush(root, 'team/span', {
          version: 2,
          teamId: TeamId(root.id),
          span,
        })
      })
    })()
    void this.lifecycle.track(run).catch((error: unknown) => {
      if (!this.lifecycle.disposed) {
        this.ctx.logger.warn(`Agent Teams span update failed: ${errorMessage(error)}`)
      }
    })
  }

  /** Persist the terminal span and state transition when a worker turn settles, then close completed waves. */
  private scheduleWorkerSettlement(
    tracked: TrackedWorkerSpan,
    endTime: number,
    failed: boolean,
    reasonKind: string,
  ): void {
    if (this.lifecycle.disposed) return
    const endMs = Math.max(tracked.span.startMs + 1, endTime)
    const durationMs = Math.max(1, endMs - tracked.span.startMs)
    const settledSpan: SwarmSpanSnapshot = {
      ...tracked.span,
      endMs,
      durationMs,
      tokenIn: tracked.hasRealUsage ? tracked.tokenIn : tracked.span.tokenIn,
      tokenOut: tracked.hasRealUsage ? tracked.tokenOut : tracked.span.tokenOut,
      status: failed ? 'error' : 'ok',
    }
    const run = (async () => {
      const root = this.ctx.agents.get(tracked.rootId)
      if (root === undefined || this.lifecycle.disposed) return
      await this.journal.transact(root.id, async () => {
        if (this.lifecycle.disposed || this.ctx.agents.get(tracked.rootId) !== root) return
        const teamId = TeamId(root.id)
        const existing = this.journal.state(root).spans.find(candidate => candidate.id === settledSpan.id)
        if (existing === undefined || existing.status === 'running') {
          await this.journal.appendAndFlush(root, 'team/span', { version: 2, teamId, span: settledSpan })
          await this.journal.appendAndFlush(root, 'team/state', {
            version: 2,
            teamId,
            transition: {
              agentName: tracked.agentName,
              from: 'executing',
              to: failed ? 'error' : 'done',
              timestamp: endMs,
              reason: failed ? `Turn ended (${reasonKind})` : `Completed ${settledSpan.label}`,
            },
          })
        }
        await this.reconcileWaveAfterWorkerSettlementInTx(root, tracked.waveId, tracked.waveSpanId, endMs)
      })
    })()
    void this.lifecycle.track(run).catch((error: unknown) => {
      if (!this.lifecycle.disposed) {
        this.ctx.logger.warn(`Agent Teams span settlement failed: ${errorMessage(error)}`)
      }
    })
  }

  /** Close a running wave inside an active transaction once every dispatched worker span settles and no blocked tasks remain. */
  private async reconcileWaveAfterWorkerSettlementInTx(
    root: Agent,
    waveId: TeamWaveId,
    waveSpanId: TeamSpanId,
    endMs: number,
  ): Promise<void> {
    const current = this.journal.state(root)
    const wave = current.waves.find(candidate => candidate.id === waveId)
    if (wave === undefined || wave.status !== 'running') return
    // Keep waves open while downstream DAG-blocked tasks remain unowned and pending.
    const hasBlockedPendingTask = wave.taskIds.some((id) => {
      const task = current.tasks.find(candidate => candidate.id === id)
      return task !== undefined && task.status === 'pending' && task.ownerId === undefined
    })
    if (hasBlockedPendingTask) return

    for (const activeTracked of this.trackedSpans.values()) {
      if (activeTracked.rootId === root.id && activeTracked.waveId === waveId) return
    }
    const waveWorkerSpans = current.spans.filter(span => span.parentSpanId === waveSpanId && span.kind === 'worker')
    if (waveWorkerSpans.length === 0 || waveWorkerSpans.some(span => span.status === 'running')) return

    const anyFailed = waveWorkerSpans.some(span => span.status === 'error')
    const settledEndMs = Math.max(wave.startedAt + 1, endMs)
    const teamId = TeamId(root.id)
    const settledWave: SwarmWaveSnapshot = {
      ...wave,
      status: anyFailed ? 'failed' : 'completed',
      endedAt: settledEndMs,
      summary: anyFailed
        ? `Wave settled with failed worker(s) across ${wave.taskIds.length} task(s).`
        : `Completed all ${wave.taskIds.length} wave task(s).`,
    }
    await this.journal.appendAndFlush(root, 'team/wave', { version: 2, teamId, wave: settledWave })
    await this.journal.appendAndFlush(root, 'team/state', {
      version: 2,
      teamId,
      transition: {
        agentName: 'lead',
        from: 'executing',
        to: anyFailed ? 'error' : 'done',
        timestamp: settledEndMs,
        reason: anyFailed ? `Wave failed (${wave.label})` : `Completed ${wave.label}`,
      },
    })
  }

  /** Settle any remaining open spans and waves when the Lead turn ends and no worker sessions remain live. */
  private scheduleLeadTurnSettlement(
    rootId: SessionId,
    endTime: number,
    failed: boolean,
    reasonKind: string,
  ): void {
    if (this.lifecycle.disposed) return
    const run = (async () => {
      const root = this.ctx.agents.get(rootId)
      if (root === undefined || this.lifecycle.disposed) return
      for (const activeTracked of this.trackedSpans.values()) {
        if (activeTracked.rootId === rootId) return
      }
      await this.journal.transact(root.id, async () => {
        if (this.lifecycle.disposed || this.ctx.agents.get(rootId) !== root) return
        const current = this.journal.state(root)
        if (current.spans.length === 0 && current.waves.length === 0) return
        const hasLiveRunningChild = current.members.some(member => this.ctx.agents.get(member.id)?.status === 'running')
        if (hasLiveRunningChild) return
        for (const activeTracked of this.trackedSpans.values()) {
          if (activeTracked.rootId === rootId) return
        }

        const teamId = TeamId(root.id)
        const openSpans = current.spans.filter(span => span.status === 'running')
        for (const span of openSpans) {
          const spanEndMs = Math.max(span.startMs + 1, endTime)
          const settledSpan: SwarmSpanSnapshot = {
            ...span,
            endMs: spanEndMs,
            durationMs: Math.max(1, spanEndMs - span.startMs),
            status: failed ? 'error' : 'ok',
          }
          await this.journal.appendAndFlush(root, 'team/span', { version: 2, teamId, span: settledSpan })
          const memberName = current.members.find(m => m.id === span.agentId)?.name ?? span.agentName
          await this.journal.appendAndFlush(root, 'team/state', {
            version: 2,
            teamId,
            transition: {
              agentName: memberName,
              from: 'executing',
              to: failed ? 'error' : 'done',
              timestamp: spanEndMs,
              reason: failed ? `Lead turn ended (${reasonKind})` : `Completed ${settledSpan.label}`,
            },
          })
        }

        const afterSpans = this.journal.state(root)
        const openWaves = afterSpans.waves.filter((wave) => {
          if (wave.status !== 'running') return false
          if (failed) return true
          return !wave.taskIds.some((id) => {
            const task = afterSpans.tasks.find(candidate => candidate.id === id)
            return task !== undefined && task.status === 'pending' && task.ownerId === undefined
          })
        })
        for (const wave of openWaves) {
          const waveEndMs = Math.max(wave.startedAt + 1, endTime)
          const waveFailed = failed || afterSpans.spans.some(
            span => span.status === 'error' && wave.memberNames.includes(span.agentName),
          )
          const settledWave: SwarmWaveSnapshot = {
            ...wave,
            status: waveFailed ? 'failed' : 'completed',
            endedAt: waveEndMs,
            summary: waveFailed
              ? `Wave ended (${reasonKind}).`
              : `Completed all ${wave.taskIds.length} wave task(s).`,
          }
          await this.journal.appendAndFlush(root, 'team/wave', { version: 2, teamId, wave: settledWave })
        }
        if (openWaves.length > 0 || openSpans.length > 0) {
          await this.journal.appendAndFlush(root, 'team/state', {
            version: 2,
            teamId,
            transition: {
              agentName: 'lead',
              from: 'executing',
              to: failed ? 'error' : 'done',
              timestamp: endTime,
              reason: failed ? `Lead turn ended (${reasonKind})` : 'Swarm turn settled',
            },
          })
        }
      })
    })()
    void this.lifecycle.track(run).catch((error: unknown) => {
      if (!this.lifecycle.disposed) {
        this.ctx.logger.warn(`Agent Teams lead settlement failed: ${errorMessage(error)}`)
      }
    })
  }

  /** Append one durable state-machine transition inside a serialized transaction. */
  private async recordState(
    root: Agent,
    agentName: string,
    from: SwarmAgentState,
    to: SwarmAgentState,
    timestamp: number,
    reason?: string,
  ): Promise<void> {
    await this.journal.transact(root.id, async () => {
      await this.journal.appendAndFlush(root, 'team/state', {
        version: 2,
        teamId: TeamId(root.id),
        transition: {
          agentName,
          from,
          to,
          timestamp,
          ...reason === undefined ? {} : { reason },
        },
      })
    })
  }
}
