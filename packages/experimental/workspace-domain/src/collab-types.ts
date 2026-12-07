/**
 * Browser-safe kernel vocabulary for unified mixed human-agent collaboration waves, work nodes,
 * live agent activity, and the `ctx.collabCoordinator` Service Definition.
 * @module @moonweaveai/cantilune-experimental-workspace-domain/collab-types
 */

import type {} from '@moonweaveai/cordis'

/** Identifies one human principal or resident agent participating in a collaboration wave. */
export type ActorRef =
  | { readonly kind: 'human'; readonly principal: string }
  | { readonly kind: 'agent'; readonly resident: string }

/** Lifecycle status shared by work nodes, collaboration waves, and wave steps. */
export type WorkNodeStatus = 'todo' | 'running' | 'input-required' | 'verifying' | 'done' | 'stopped' | 'failed'

/** Hierarchy tier of a work node across goals, projects, tasks, subtasks, and wave steps. */
export type WorkNodeLevel = 'goal' | 'project' | 'task' | 'subtask' | 'wave-step'

/** Reference to a concrete artifact produced or consumed by a work node. */
export interface ArtifactRef {
  readonly kind: 'file' | 'doc' | 'database-row' | 'diff' | 'url' | 'ui-widget'
  readonly id: string
  readonly label: string
  readonly uri?: string | undefined
}

/** Optional schedule window of a work node in epoch milliseconds. */
export interface WorkNodeTimeWindow {
  readonly startAt?: number | undefined
  readonly dueAt?: number | undefined
}

/** Unified read model of a goal, project, task, subtask, or wave step. */
export interface WorkNodeView {
  readonly id: string
  readonly spaceId: string
  readonly level: WorkNodeLevel
  readonly parentId?: string | undefined
  readonly dependsOn: readonly string[]
  readonly title: string
  readonly objective?: string | undefined
  readonly assignees: readonly ActorRef[]
  readonly status: WorkNodeStatus
  readonly threadId?: string | undefined
  readonly writeScopes?: readonly string[] | undefined
  readonly timeWindow?: WorkNodeTimeWindow | undefined
  readonly artifactRefs?: readonly ArtifactRef[] | undefined
  readonly elicitationId?: string | undefined
}

/** Thread or entity surface that originated a collaboration wave. */
export type CollabThreadKind = 'group' | 'dm' | 'session' | 'task' | 'goal'

/** Input submitted to the wave planner and coordinator for a collaboration dispatch. */
export interface CollabDispatchRequest {
  readonly spaceId: string
  readonly threadId: string
  readonly threadKind: CollabThreadKind
  readonly author: ActorRef
  readonly text: string
  readonly mentionedActors: readonly ActorRef[]
  readonly roomRoster: readonly ActorRef[]
  readonly leadAgentId?: string | undefined
  readonly workspaceDir?: string | undefined
  readonly parentWorkNodeId?: string | undefined
  readonly sourceLabel?: string | undefined
  /** Whether multi-agent steps run sequentially one-at-a-time (`sequential`) or concurrently (`parallel`, default). */
  readonly executionOrder?: 'sequential' | 'parallel' | undefined
}

/** Execution topology selected by the wave planner. */
export type CollabWaveMode = 'direct-single' | 'parallel-split' | 'mixed-human-agent-dag'

/** How parallel wave outputs are presented after member steps settle. */
export type CollabSynthesisMode = 'per-member' | 'coordinator-synthesis'

/** Decision recorded by a human participant on an `input-required` wave step. */
export type CollabHumanVerdict = 'confirm' | 'revise' | 'abort'

/** Structured verdict recorded when a human resolves a collaboration gate step. */
export interface CollabHumanDecision {
  readonly verdict: CollabHumanVerdict
  readonly note?: string | undefined
  readonly by: string
  readonly at: number
}

/** Planned unit of work assigned to one human or agent within a collaboration wave DAG. */
export interface CollabWaveStep {
  readonly stepId: string
  readonly title: string
  readonly assignee: ActorRef
  readonly assigneeName?: string | undefined
  readonly objective: string
  readonly dependsOn: readonly string[]
  readonly writeScopes?: readonly string[] | undefined
  readonly humanPrompt?: string | undefined
  readonly expectedArtifact?: string | undefined
}

/** Live execution state of one planned step inside a {@link CollabWaveSnapshot}. */
export interface CollabWaveStepState extends CollabWaveStep {
  readonly status: WorkNodeStatus
  readonly startedAt?: number | undefined
  readonly endedAt?: number | undefined
  readonly sessionId?: string | undefined
  readonly humanDecision?: CollabHumanDecision | undefined
  readonly resultSummary?: string | undefined
}

/** Deterministic execution plan produced before dispatching a collaboration wave. */
export interface CollabWavePlan {
  readonly waveId: string
  readonly mode: CollabWaveMode
  readonly coordinatorAgentId: string
  readonly summary: string
  readonly steps: readonly CollabWaveStep[]
  readonly synthesisMode: CollabSynthesisMode
}

/** Observable state snapshot of one tracked collaboration wave. */
export interface CollabWaveSnapshot {
  readonly waveId: string
  readonly spaceId: string
  readonly threadId: string
  readonly sourceKind: CollabThreadKind
  readonly sourceId: string
  readonly sourceLabel: string
  readonly mode: CollabWaveMode
  readonly coordinatorAgentId: string
  readonly summary: string
  readonly status: WorkNodeStatus
  readonly synthesisMode: CollabSynthesisMode
  readonly steps: readonly CollabWaveStepState[]
  readonly createdAt: number
  readonly updatedAt: number
}

/** Real-time activity phase of an agent participating in a thread or collaboration wave. */
export interface LiveAgentActivity {
  readonly agentId: string
  readonly agentName: string
  readonly phase: 'planning' | 'thinking' | 'tool' | 'waiting-approval' | 'streaming'
  readonly currentToolLabel?: string | undefined
  readonly partialText?: string | undefined
  readonly waveId?: string | undefined
  readonly stepTitle?: string | undefined
  readonly updatedAt: number
}

/** Request to settle an `input-required` human gate step and unblock downstream work. */
export interface ResumeHumanStepRequest {
  readonly waveId: string
  readonly stepId: string
  readonly actor: { readonly kind: 'human'; readonly id: string; readonly spaceId: string }
  readonly verdict: CollabHumanVerdict
  readonly note?: string | undefined
}

/** Request to launch and track a task or goal work node as a collaboration wave. */
export interface ExecuteWorkNodeRequest {
  readonly spaceId: string
  readonly sourceKind: 'task' | 'goal'
  readonly sourceId: string
  readonly sourceLabel: string
  readonly title: string
  readonly objective: string
  readonly author: ActorRef
  readonly assignees: readonly ActorRef[]
  readonly threadId?: string | undefined
  readonly leadAgentId?: string | undefined
  readonly workspaceDir?: string | undefined
  readonly parentWorkNodeId?: string | undefined
  readonly steps?: readonly CollabWaveStep[] | undefined
}

/** Listener notified whenever a collaboration wave is created or changes state. */
export type CollabWaveListener = (snapshot: CollabWaveSnapshot) => void

/** Unified coordinator for mixed human-agent collaboration waves across chat, tasks, and goals. */
export interface CollabCoordinatorService {
  /**
   * Build a deterministic acyclic wave plan for the requested collaboration dispatch.
   * @param req - target thread, author, message text, mentions, and roster context.
   * @returns the planned wave steps, execution mode, and synthesis mode.
   */
  planWave(req: CollabDispatchRequest): CollabWavePlan

  /**
   * Plan, record, and start executing a collaboration wave, running ready agent steps concurrently
   * and suspending human gate steps in `input-required`.
   * @param req - dispatch request describing the prompt, participants, and thread.
   * @returns the current wave snapshot after initial step dispatch.
   */
  dispatch(req: CollabDispatchRequest): Promise<CollabWaveSnapshot>

  /**
   * Record a human's verdict on an `input-required` step and immediately advance newly unblocked steps.
   * @param req - wave id, step id, acting human, verdict, and optional note.
   * @returns the updated wave snapshot.
   */
  resumeHumanStep(req: ResumeHumanStepRequest): Promise<CollabWaveSnapshot>

  /**
   * Record and launch a tracked collaboration wave for a task or goal work node.
   * @param req - work node identity, objective, author, and assigned actors or explicit steps.
   * @returns the created wave snapshot.
   */
  executeWorkNode(req: ExecuteWorkNodeRequest): Promise<CollabWaveSnapshot>

  /**
   * Read the most recent non-terminal wave associated with a thread, if any.
   * @param threadId - channel, session, task, or goal thread identifier.
   * @returns the active wave snapshot, or undefined when none is active for the thread.
   */
  activeWaveForThread(threadId: string): CollabWaveSnapshot | undefined

  /**
   * List tracked waves in newest-first order, optionally scoped to one Space.
   * @param spaceId - optional Space filter.
   * @returns wave snapshots matching the filter.
   */
  listWaves(spaceId?: string): readonly CollabWaveSnapshot[]

  /**
   * Subscribe to wave creation and state transitions.
   * @param listener - callback invoked with each updated snapshot.
   * @returns disposer that removes the subscription.
   */
  onWaveChange(listener: CollabWaveListener): () => void
}

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Unified mixed human-agent collaboration wave coordinator, when mounted. */
    collabCoordinator?: CollabCoordinatorService
  }
}
