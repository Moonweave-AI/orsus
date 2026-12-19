/** Public Agent Teams identities, durable records, and service request values. */

import type { MessageId } from '@moonweaveai/orsus-llm/brand'
import type { Branded } from '@moonweaveai/orsus-brand'
import type { ContentBlock } from '@moonweaveai/orsus-llm/types'
import type { SessionId } from '@moonweaveai/orsus-session/types'

/** Identifies the implicit team rooted at one top-level Session. */
export type TeamId = Branded<'TeamId'>

/**
 * Brand one root Session identity as its implicit Team identity.
 * @param id - Root Session identity.
 * @returns the same string branded as a Team identity.
 */
export function TeamId(id: SessionId | string): TeamId {
  return id as TeamId
}

/** Stable identifier for one task in a Team. */
export type TeamTaskId = Branded<'TeamTaskId'>

/**
 * Brand a validated task id.
 * @param id - Team-local task identity.
 * @returns the same string branded as a Team task identity.
 */
export function TeamTaskId(id: string): TeamTaskId {
  return id as TeamTaskId
}

/** Stable identifier for one durable peer message. */
export type TeamMessageId = Branded<'TeamMessageId'>

/**
 * Brand a generated peer-message id.
 * @param id - Durable mailbox message identity.
 * @returns the same string branded as a Team message identity.
 */
export function TeamMessageId(id: string): TeamMessageId {
  return id as TeamMessageId
}

/** Stable identifier for one parallel swarm execution wave. */
export type TeamWaveId = Branded<'TeamWaveId'>

/**
 * Brand a validated swarm wave id.
 * @param id - Team-local wave identity.
 * @returns the same string branded as a Team wave identity.
 */
export function TeamWaveId(id: string): TeamWaveId {
  return id as TeamWaveId
}

/** Stable identifier for one recorded swarm trace span. */
export type TeamSpanId = Branded<'TeamSpanId'>

/**
 * Brand a validated swarm trace span id.
 * @param id - Team-local trace span identity.
 * @returns the same string branded as a Team span identity.
 */
export function TeamSpanId(id: string): TeamSpanId {
  return id as TeamSpanId
}

/** Stable identifier for one structured context handoff between Team members. */
export type TeamHandoffId = Branded<'TeamHandoffId'>

/**
 * Brand a validated handoff id.
 * @param id - Team-local handoff identity.
 * @returns the same string branded as a Team handoff identity.
 */
export function TeamHandoffId(id: string): TeamHandoffId {
  return id as TeamHandoffId
}

/** Stable identifier for one shared blackboard insight node. */
export type TeamInsightId = Branded<'TeamInsightId'>

/**
 * Brand a validated shared insight id.
 * @param id - Team-local insight identity.
 * @returns the same string branded as a Team insight identity.
 */
export function TeamInsightId(id: string): TeamInsightId {
  return id as TeamInsightId
}

/** Lifecycle status of one parallel swarm wave. */
export type SwarmWaveStatus = 'queued' | 'running' | 'completed' | 'failed'

/** One parallel DAG execution wave recorded in the Team Lead log. */
export interface SwarmWaveSnapshot {
  readonly id: TeamWaveId
  readonly label: string
  readonly status: SwarmWaveStatus
  readonly taskIds: TeamTaskId[]
  readonly memberNames: string[]
  readonly parentAgent: string
  readonly startedAt: number
  readonly endedAt?: number
  readonly summary?: string
}

/** Execution span category recorded across orchestrator, workers, tools, and handoffs. */
export type SwarmSpanKind = 'orchestrator' | 'worker' | 'tool' | 'handoff' | 'synthesis'

/** Settlement state of one recorded execution span. */
export type SwarmSpanStatus = 'running' | 'ok' | 'error'

/** One hierarchical execution trace span belonging to the Team. */
export interface SwarmSpanSnapshot {
  readonly id: TeamSpanId
  readonly parentSpanId?: TeamSpanId
  readonly agentId: string
  readonly agentName: string
  readonly kind: SwarmSpanKind
  readonly label: string
  readonly startMs: number
  readonly endMs?: number
  readonly durationMs?: number
  readonly tokenIn: number
  readonly tokenOut: number
  readonly status: SwarmSpanStatus
  readonly depth: number
}

/** Compressed high-signal context payload transferred during a structured agent handoff. */
export interface SwarmContextPacket {
  readonly objective: string
  readonly constraints: string[]
  readonly keyFacts: string[]
  readonly artifactPaths: string[]
  readonly openQuestions?: string[]
  readonly tokenBudget: number
  readonly compressionRatio: number
  readonly droppedNoiseSummary?: string
}

/** One durable structured handoff between two Team members. */
export interface SwarmHandoffSnapshot {
  readonly id: TeamHandoffId
  readonly fromAgent: string
  readonly toAgent: string
  readonly timestamp: number
  readonly packet: SwarmContextPacket
  readonly taskId?: TeamTaskId
}

/** Category of one shared blackboard knowledge node. */
export type SwarmInsightKind = 'fact' | 'decision' | 'artifact' | 'risk'

/** One shared blackboard node in the Team Memory Graph. */
export interface SwarmInsightSnapshot {
  readonly id: TeamInsightId
  readonly key: string
  readonly kind: SwarmInsightKind
  readonly summary: string
  readonly authorAgent: string
  readonly confidence: number
  readonly tags: string[]
  readonly linksTo: string[]
  readonly timestamp: number
  readonly revision: number
}

/** Cognitive and coordination state of an agent inside the swarm state machine. */
export type SwarmAgentState =
  | 'idle'
  | 'planning'
  | 'executing'
  | 'handoff'
  | 'waiting'
  | 'verifying'
  | 'done'
  | 'error'

/** One recorded agent state-machine transition. */
export interface SwarmStateTransitionSnapshot {
  readonly agentName: string
  readonly from: SwarmAgentState
  readonly to: SwarmAgentState
  readonly timestamp: number
  readonly reason?: string
}

/** Optional Org Resident identity metadata linking a Team member to a canonical Org agent. */
export interface OrgMemberIdentity {
  readonly residentId?: string
  readonly displayName?: string
  readonly roleTitle?: string
  readonly teamId?: string
  readonly teamName?: string
  readonly ownerId?: string
  readonly avatarSeed?: string
}

/** Durable teammate lifecycle. */
export type TeamMemberPhase = 'provisioning' | 'active' | 'failed'

/** Whole durable value written on every teammate lifecycle change. */
export interface TeamMemberSnapshot extends OrgMemberIdentity {
  readonly id: SessionId
  readonly name: string
  readonly description: string
  readonly provider: string
  readonly context: 'fresh' | 'fork'
  readonly phase: TeamMemberPhase
  readonly model?: string
  readonly error?: string
}

/** Current runtime-enriched roster row. */
export interface TeamMemberView extends OrgMemberIdentity {
  readonly id: SessionId
  readonly name: string
  readonly role: 'lead' | 'teammate'
  readonly status: 'running' | 'inactive' | 'provisioning' | 'failed'
  readonly description?: string
  readonly provider?: string
  readonly context?: 'fresh' | 'fork'
  readonly model?: string
  readonly diagnostics: string[]
}

/** Durable task lifecycle. */
export type TeamTaskStatus = 'pending' | 'in_progress' | 'completed' | 'deleted'

/** Whole durable task snapshot; every mutation increments {@link revision}. */
export interface TeamTaskSnapshot {
  readonly id: TeamTaskId
  readonly revision: number
  readonly subject: string
  readonly description: string
  readonly status: TeamTaskStatus
  readonly ownerId?: SessionId
  readonly blockedBy: TeamTaskId[]
  readonly writeScopes: string[]
}

/** Runtime-enriched task view returned to tools and hosts. */
export interface TeamTaskView {
  readonly id: TeamTaskId
  readonly revision: number
  readonly subject: string
  readonly description: string
  readonly status: TeamTaskStatus
  readonly blockedBy: TeamTaskId[]
  readonly writeScopes: string[]
  readonly ownerName?: string
  readonly ready: boolean
  readonly writeScopeWarnings: string[]
}

/** One durable roster row published through the `agentTeam` Session projection. */
export interface TeamMemberProjection extends OrgMemberIdentity {
  readonly id: SessionId
  readonly name: string
  readonly role: 'lead' | 'teammate'
  /** Durable lifecycle; the Lead row is always `active`. Turn activity comes from Session status. */
  readonly phase: TeamMemberPhase
  readonly description?: string
  readonly model?: string
  readonly error?: string
}

/**
 * Durable Team state published to browser clients through the Lead Session's
 * `agentTeam` projection. `failure` names the first rejected persisted Team
 * record; members and tasks then stay at the last valid state.
 */
export interface TeamProjection {
  readonly members: TeamMemberProjection[]
  readonly tasks: TeamTaskView[]
  readonly waves?: SwarmWaveSnapshot[]
  readonly spans?: SwarmSpanSnapshot[]
  readonly handoffs?: SwarmHandoffSnapshot[]
  readonly insights?: SwarmInsightSnapshot[]
  readonly stateTransitions?: SwarmStateTransitionSnapshot[]
  readonly failure?: string
}

declare module '@moonweaveai/orsus-session-projection/types' {
  interface SessionProjectionMap {
    /** Durable roster and non-deleted task board of the Team rooted at the projected Session. */
    agentTeam: TeamProjection
  }
}

/** One peer message recorded by the historical Team mailbox. */
export interface TeamMessageSnapshot {
  readonly id: TeamMessageId
  readonly senderId: SessionId
  readonly senderName: string
  readonly targetId: SessionId
  readonly content: ContentBlock[]
}

/** Source recorded by a target Session for one historical Team mailbox delivery. */
export interface TeamMessageSource {
  readonly kind: 'team-message'
  readonly teamId: TeamId
  readonly messageId: TeamMessageId
  readonly senderId: SessionId
  readonly senderName: string
}

declare module '@moonweaveai/orsus-llm' {
  interface MessageSourceMap {
    'team-message': TeamMessageSource
  }
}

/** Team-service deployment limits. */
export interface Config {
  /** Maximum immutable teammate names retained by one Team. */
  readonly maxMembers?: number
  /** Maximum non-deleted tasks retained by one Team. */
  readonly maxTasks?: number
  /** Maximum UTF-8 bytes in one complete sender-framed delivery. */
  readonly maxMessageBytes?: number
  /** Maximum milliseconds for shared operation settlement and for each Team child drain. */
  readonly disposalTimeoutMs?: number
}

/** Input for creating one durable teammate. */
export interface SpawnTeammateRequest extends OrgMemberIdentity {
  readonly name: string
  readonly description: string
  readonly prompt: ContentBlock[]
  readonly context: 'fresh' | 'fork'
  readonly provider: string
  readonly model?: string
  readonly signal: AbortSignal
}

/** Result after one teammate reaches a durable active or failed edge. */
export interface SpawnTeammateResult {
  readonly member: TeamMemberView
  /** Accepted initial prompt message id returned by the subagent runtime. */
  readonly initialMessageId: MessageId
}

/** Input for one direct peer-message attempt. */
export interface SendTeamMessageRequest {
  readonly target: string
  readonly content: ContentBlock[]
  readonly signal: AbortSignal
}

/** Target inbox acceptance under ordinary Agent persistence; no Team retry or deduplication. */
export interface SendTeamMessageResult {
  readonly messageId: MessageId
}

/** Input for creating one shared task. */
export interface CreateTeamTaskRequest {
  readonly subject: string
  readonly description: string
  readonly blockedBy?: readonly TeamTaskId[]
  readonly writeScopes?: readonly string[]
}

/** Supported task mutation actions. */
export type TeamTaskAction =
  | 'claim'
  | 'release'
  | 'edit'
  | 'set_dependencies'
  | 'complete'
  | 'reopen'
  | 'reassign'
  | 'delete'

/** Compare-and-set mutation of one shared task. */
export interface UpdateTeamTaskRequest {
  readonly taskId: TeamTaskId
  readonly expectedRevision: number
  readonly action: TeamTaskAction
  readonly subject?: string
  readonly description?: string
  readonly blockedBy?: readonly TeamTaskId[]
  readonly writeScopes?: readonly string[]
  readonly owner?: string
}

/** Result of waiting for Team activity. */
export interface TeamWaitResult {
  readonly timedOut: boolean
}

/** One scoped worker subtask inside a parallel swarm wave. */
export interface SwarmWaveTaskInput extends OrgMemberIdentity {
  readonly id: string
  readonly role: string
  readonly title?: string
  readonly objective: string
  readonly dependsOn?: readonly string[]
  readonly writeScope?: readonly string[]
  readonly context?: 'fresh' | 'fork'
  readonly model?: string
  readonly contextPacket?: {
    readonly constraints?: readonly string[]
    readonly keyFacts?: readonly string[]
    readonly artifactPaths?: readonly string[]
    readonly openQuestions?: readonly string[]
    readonly tokenBudget?: number
    readonly droppedNoiseSummary?: string
  }
}

/** Input for fanning out a parallel DAG wave of scoped worker subtasks. */
export interface DispatchSwarmWaveRequest {
  readonly label?: string
  readonly tasks: readonly SwarmWaveTaskInput[]
  readonly freshProvider: string
  readonly forkProvider: string
  readonly signal: AbortSignal
}

/** Result of dispatching a parallel DAG wave. */
export interface DispatchSwarmWaveResult {
  readonly wave: SwarmWaveSnapshot
  readonly tasks: TeamTaskView[]
  readonly taskIdMap: Record<string, TeamTaskId>
  readonly spawnedMembers: TeamMemberView[]
  readonly blockedTaskIds: TeamTaskId[]
  readonly synthesisSummary: string
}

/** Input for transferring ownership or delegating work with a compressed ContextPacket. */
export interface HandoffTeammateRequest {
  readonly target: string
  readonly objective: string
  readonly constraints?: readonly string[]
  readonly keyFacts?: readonly string[]
  readonly artifactPaths?: readonly string[]
  readonly openQuestions?: readonly string[]
  readonly tokenBudget?: number
  readonly droppedNoiseSummary?: string
  readonly taskId?: TeamTaskId
  readonly signal: AbortSignal
}

/** Result of delivering a structured handoff packet to another Team member. */
export interface HandoffTeammateResult {
  readonly handoff: SwarmHandoffSnapshot
  readonly messageId: MessageId
}

/** Input for writing or updating a shared blackboard insight node. */
export interface RecordTeamInsightRequest {
  readonly key: string
  readonly kind: SwarmInsightKind
  readonly summary: string
  readonly confidence?: number
  readonly tags?: readonly string[]
  readonly linksTo?: readonly string[]
}

/** Optional filters for querying the shared Team Memory Graph. */
export interface QueryTeamMemoryRequest {
  readonly kind?: SwarmInsightKind
  readonly tag?: string
  readonly author?: string
  readonly search?: string
  readonly limit?: number
}

declare module '@moonweaveai/orsus-session/types' {
  interface SessionEventMap {
    /** Whole teammate lifecycle value, stored only in the Team Lead Session. */
    'team/member': { version: 2; teamId: TeamId; member: TeamMemberSnapshot }
    /** Whole shared-task value, stored only in the Team Lead Session. */
    'team/task': { version: 2; teamId: TeamId; task: TeamTaskSnapshot }
    /** Historical mailbox enqueue; new sends use the target Agent inbox. */
    'team/message/queued': { version: 2; teamId: TeamId; message: TeamMessageSnapshot }
    /** Historical acknowledgement that the target Session recorded a queued message. */
    'team/message/delivered': {
      version: 2
      teamId: TeamId
      messageId: TeamMessageId
      targetId: SessionId
    }
    /** Parallel swarm wave snapshot stored in the Team Lead Session. */
    'team/wave': { version: 2; teamId: TeamId; wave: SwarmWaveSnapshot }
    /** Trace span snapshot recorded by the swarm runtime. */
    'team/span': { version: 2; teamId: TeamId; span: SwarmSpanSnapshot }
    /** Structured ContextPacket handoff recorded between two Team members. */
    'team/handoff': { version: 2; teamId: TeamId; handoff: SwarmHandoffSnapshot }
    /** Shared blackboard knowledge node stored in the Team Lead Session. */
    'team/insight': { version: 2; teamId: TeamId; insight: SwarmInsightSnapshot }
    /** Agent cognitive state transition recorded in the Team Lead Session. */
    'team/state': { version: 2; teamId: TeamId; transition: SwarmStateTransitionSnapshot }
  }
}
