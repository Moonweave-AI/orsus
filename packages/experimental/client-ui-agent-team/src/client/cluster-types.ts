/**
 * View-state and projection contracts for the unified Agent cluster page (`Live`, `Map`, `Queue`,
 * right-hand agent detail panel, and grouped `Details` inspector).
 */

import type { SessionId } from '@moonweaveai/orsus-session/types'
import type { CategoryHue } from '@moonweaveai/orsus-client-ui-primitives'
import type { HarnessLocalizedText } from '@moonweaveai/orsus-subagent/harness-types'
import type { HarnessFleetState } from './harness-fleet-store.ts'
import type { SwarmTrace, SwarmWorkSet, SwarmWorkSearch } from './work-types.ts'
import type { OrgInboxQuestion, OrgSnapshot, SwarmObservatoryScope, SwarmSpaceScope } from './org-swarm-store.ts'
import type { SwarmTimelineState } from './swarm-timeline-store.ts'

/** Primary tabs of the Agent cluster page, plus legacy deep-link aliases accepted from `#/cluster/<tab>`. */
export type ClusterPrimaryTab = 'live' | 'map' | 'queue'

/** Legacy hash identifiers mapped into {@link ClusterPrimaryTab} or {@link ClusterDetailsSection}. */
export type LegacyClusterTab = 'crew' | 'lanes' | 'org' | 'state' | 'memory' | 'detail'

/** Accepted tab union for external callers and hash navigation. */
export type ClusterTab = ClusterPrimaryTab | LegacyClusterTab

/** Grouped sections inside the single `Details` menu and dialog. */
export type ClusterDetailsSection = 'trace' | 'context' | 'governance' | 'engines'

/** Time window zoom levels on the `Live` timeline. */
export type ClusterZoomWindow = '15m' | '1h' | '4h' | '24h'

/** Status filter chips on the `Live` subbar. */
export type ClusterStatusFilter = 'all' | 'waiting' | 'working' | 'free'

/** Agent status classification across `Live`, `Map`, and `Queue`. */
export type ClusterAgentState = 'waiting' | 'working' | 'free' | 'paused' | 'error'

/** Wire projection of one agent from `remote.residentProfile.listRoster`. */
export interface ClusterRosterAgent {
  readonly residentId: string
  readonly name: string
  readonly status: 'active' | 'creating' | 'archiving' | 'archived' | 'restoring'
  readonly frozen: boolean
  readonly revision: number
  readonly model?: string
  readonly paused?: boolean
  readonly roles: readonly { readonly roleId: string; readonly role: string; readonly circleId: string; readonly circle: string }[]
  readonly dailySpendUsd?: number
  readonly dailyBudgetUsd?: number
}

/** Wire projection of `remote.residentProfile.listRoster`. */
export interface ClusterRosterSnapshot {
  readonly humans: readonly { readonly principalId: string; readonly name: string; readonly spaceRole: string }[]
  readonly agents: readonly ClusterRosterAgent[]
  readonly canManage: boolean
}

/** Wire projection of one entry from `remote.residentProfile.agentActivity`. */
export interface ClusterAgentActivity {
  readonly residentId: string
  readonly state: 'working' | 'idle' | 'paused' | 'refused' | 'archived'
  readonly sessionId?: SessionId
  readonly task?: { readonly runId: string; readonly taskId: string; readonly title: string }
  readonly waiting?: true
}

/** Structural client interface for `ctx.remote.residentProfile`. */
export type ResidentRpcEnvelope<T> =
  | T
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: { readonly message?: string | undefined } }

/** Structural client interface for `ctx.remote.residentProfile`. */
export interface ResidentProfileRemoteClient {
  listRoster(this: void, signal?: AbortSignal): Promise<ResidentRpcEnvelope<ClusterRosterSnapshot>>
  agentActivity(this: void, signal?: AbortSignal): Promise<ResidentRpcEnvelope<readonly ClusterAgentActivity[]>>
  setPaused?(
    this: void,
    request: { readonly residentId: string; readonly paused: boolean },
    signal?: AbortSignal,
  ): Promise<ResidentRpcEnvelope<{ readonly paused: boolean }>>
  openThread?(
    this: void,
    request: { readonly residentId: string },
    signal?: AbortSignal,
  ): Promise<ResidentRpcEnvelope<{ readonly sessionId: string }>>
}

/** Per-session projection slice selected for the Agent cluster page. */
export interface ClusterSessionProjectionSlice {
  readonly sessionId: SessionId
  readonly title: string
  readonly cwd?: string
  readonly running: boolean
  readonly updatedAt: number
  readonly model?: string
  readonly totalTokens?: number
  readonly inputTokens?: number
  readonly outputTokens?: number
  readonly contextFillRatio?: number
  readonly contextWindow?: number
  readonly projectedTokens?: number
  readonly turns?: number
  readonly steps?: number
  readonly llmMs?: number
  readonly toolMs?: number
  readonly todos: readonly { readonly content: string; readonly status: 'pending' | 'in_progress' | 'completed' }[]
  readonly activeQuestions: readonly {
    readonly callId: string
    /** Only a `continued` question takes an answer from outside its Session. */
    readonly state?: 'open' | 'continued'
    readonly questions: readonly OrgInboxQuestion[]
  }[]
}

/** Unified reactive page store read by `SwarmPage` while visible. */
export interface ClusterPageState {
  readonly visible: boolean
  readonly loading: boolean
  readonly sessionListSettled?: boolean
  readonly error: string | null
  readonly offline: boolean
  readonly readOnly: boolean
  readonly tab: ClusterPrimaryTab
  readonly zoomWindow: ClusterZoomWindow
  readonly statusFilter: ClusterStatusFilter
  readonly selectedAgentId: string | null
  readonly detailsSection: ClusterDetailsSection | null
  readonly showAllFinished: boolean
  readonly queueOrder: readonly string[]
  readonly scope: SwarmObservatoryScope
  readonly spaceScope: SwarmSpaceScope
  readonly org: OrgSnapshot
  readonly roster: ClusterRosterSnapshot | null
  readonly activities: readonly ClusterAgentActivity[]
  readonly fleet: HarnessFleetState
  readonly timeline: SwarmTimelineState
  /** The Host's one set of work items; null until it has answered. */
  readonly work: SwarmWorkSet | null
  /** Set when the Host refused or could not answer before any set arrived. */
  readonly workFailed: boolean
  /** Answer of the last search over every trace. */
  readonly search: ClusterWorkSearch | null
  /** Traces of the items unfolded on the graph, by item identity. */
  readonly traces: Readonly<Record<string, SwarmTrace>>
}

/** One search over every trace and what the Host found. */
export interface ClusterWorkSearch extends SwarmWorkSearch {
  readonly query: string
  readonly kind: string | undefined
  readonly pages: number
}

/** An answer given on an inline card; the two standing answers exist only for a CLI agent's approval. */
export type ClusterPromptDecision = 'allow' | 'deny' | 'allow-session' | 'allow-always'

/** Inline question or approval item blocking an agent and answerable on Live / Map. */
export interface ClusterInlinePrompt {
  readonly id: string
  readonly source: 'inbox-approval' | 'inbox-question' | 'session-question' | 'human-gate' | 'fleet-approval'
  readonly title: string
  readonly detail?: string
  /** `detail` in the languages the Host supplies; the card prefers it. */
  readonly localizedDetail?: HarnessLocalizedText
  /** What a standing answer also allows; the card offers standing answers only with it. */
  readonly similar?: HarnessLocalizedText
  readonly riskLevel?: string
  readonly addedLines?: number
  readonly deletedLines?: number
  readonly sessionId?: SessionId
  readonly callId?: string
  readonly waveId?: string
  readonly stepId?: string
  readonly questions?: readonly OrgInboxQuestion[]
  /** One line or one option cannot answer it here: the card opens the place that can. */
  readonly answerElsewhere?: true
}

/** One horizontal step segment on an agent's Live timeline lane. */
export interface ClusterTimelineSegment {
  readonly id: string
  readonly label: string
  readonly startMs: number
  readonly endMs: number
  readonly state: 'done' | 'running' | 'waiting' | 'planned' | 'error'
}

/** One checklist step in the chosen agent's `Its part of the mission` list. */
export interface ClusterAgentStep {
  readonly id: string
  readonly label: string
  readonly state: 'done' | 'waiting' | 'running' | 'pending' | 'error'
  readonly meta?: string
}

/** Projected agent row powering Live lanes, the right-hand Detail panel, and Assign menus. */
export interface ClusterAgentItem {
  readonly id: string
  readonly residentId?: string
  readonly sessionId?: SessionId
  readonly leadSessionId?: SessionId
  readonly fleetRunId?: string
  readonly runId?: string
  readonly avatarSeed: string
  readonly name: string
  readonly roleTitle?: string
  readonly model?: string
  readonly teamId?: string
  readonly teamName?: string
  readonly state: ClusterAgentState
  readonly paused: boolean
  readonly frozen: boolean
  readonly subtitle: string
  readonly missionId?: string
  /** Task behind the agent's present work or open request. */
  readonly taskId?: string
  readonly segments: readonly ClusterTimelineSegment[]
  readonly prompt?: ClusterInlinePrompt
  readonly outputLines: readonly string[]
  readonly steps: readonly ClusterAgentStep[]
  readonly worksIn?: string
  readonly costLabel?: string
  readonly tokenLabel?: string
  readonly contextFillRatio?: number
  /** Recorded prompt size and the model's window, which is the limit of `contextFillRatio`. */
  readonly contextUse?: { readonly used: number; readonly window: number }
  /** Recorded spend of the day as a share of the daily budget. */
  readonly costShare?: number
  readonly canStop: boolean
  readonly canPause: boolean
}

/** Dependency arrow connecting two segments across lanes in a mission group. */
export interface ClusterLaneDependency {
  readonly id: string
  readonly fromAgentId: string
  readonly fromMs: number
  readonly toAgentId: string
  readonly toMs: number
}

/** One mission grouping working/waiting agent lanes in Live and powering Map. */
export interface ClusterMissionGroup {
  readonly id: string
  readonly title: string
  readonly goalText: string
  readonly hue: CategoryHue
  readonly iconKind: 'rocket' | 'folder' | 'chat' | 'target'
  /** Project the mission stands for. */
  readonly projectId?: string
  /** Set when the mission is one chat's team, so its shared tasks are the steps. */
  readonly teamTasks?: boolean
  /** Agent-team wave the mission stands for. */
  readonly waveId?: string
  readonly doneSteps: number
  readonly totalSteps: number
  readonly leadSessionId?: SessionId
  readonly ownerName?: string
  readonly ownerId?: string
  readonly agents: readonly ClusterAgentItem[]
  readonly dependencies: readonly ClusterLaneDependency[]
}

/** One card in the `Finished today` strip at the bottom of the `Live` tab. */
export interface ClusterFinishedItem {
  readonly id: string
  readonly title: string
  readonly subtitle: string
  readonly agentName: string
  readonly avatarSeed: string
  readonly sessionId?: SessionId
  /** Checks of the finished run. */
  readonly tests?: { readonly passed: number; readonly failed: number }
  /** Opening words of the run's own summary. */
  readonly excerpt?: string
  readonly files?: readonly { readonly name: string; readonly added?: number; readonly deleted?: number }[]
}

/** Waiting or active work item rendered in the `Queue` tab. */
export interface ClusterQueueItem {
  readonly id: string
  readonly taskKey?: string
  readonly title: string
  readonly stage: 'waiting' | 'in_progress' | 'completed'
  readonly waitKind?: 'approval' | 'blocked' | 'overlap' | 'paused' | 'unassigned' | 'queued'
  readonly waitReason: string
  /** Hand-made place in the queue, lowest first. */
  readonly queueRank?: number
  readonly priority: number
  readonly assigneeId?: string
  readonly assigneeName?: string
  readonly assigneeAvatar?: string
  readonly projectName?: string
  /** Session of a queue row that is not a task. */
  readonly sessionId?: string
  readonly blockedBy: readonly string[]
  readonly writableTask: boolean
  readonly canReorder: boolean
}

/** Interactive callbacks exposed by the cluster page controller to all tabs and panels. */
export interface ClusterPageActions {
  readonly setPageVisible: (visible: boolean) => void
  readonly setTab: (tab: ClusterTab) => void
  readonly setScope: (scope: SwarmObservatoryScope) => void
  readonly setZoomWindow: (zoom: ClusterZoomWindow) => void
  readonly stepZoom: (direction: 'in' | 'out') => void
  readonly setStatusFilter: (filter: ClusterStatusFilter) => void
  readonly selectAgent: (agentId: string | null) => void
  readonly setDetailsSection: (section: ClusterDetailsSection | null) => void
  /** Read what one work item did, for the graph. */
  readonly loadTrace: (itemId: string) => void
  /** Search names, tool calls, and files of all work; empty words and no kind end the search. */
  readonly searchWork: (query: string, kind: string | undefined, pages: number) => void
  /** Send a change of plan to the lead of a mission; resolves `false` when it did not arrive. */
  readonly sendPlanWish: (mission: ClusterMissionGroup, text: string) => Promise<boolean>
  readonly setShowAllFinished: (showAll: boolean) => void
  readonly reorderQueue: (orderedIds: readonly string[]) => Promise<void>
  readonly startNewMission: () => Promise<void>
  readonly openAgentSession: (sessionId?: SessionId, leadSessionId?: SessionId, residentId?: string) => Promise<void>
  readonly openOrgPage: () => void
  /** Opens the org profile of an agent, where its permissions are set. */
  readonly configureAgent: (residentId: string) => void
  /** Adds a team member without an org record to the org. */
  readonly adoptAgent: (agent: ClusterAgentItem) => Promise<void>
  readonly navigateSource: (sourceKind: 'session' | 'group' | 'task' | 'goal', sourceId: string) => void
  /** Resolves `false` when the answer did not go through; the page shows why. */
  readonly decidePrompt: (
    prompt: ClusterInlinePrompt, decision: ClusterPromptDecision, answerText?: string, choice?: string,
  ) => Promise<boolean>
  /** A Host-supplied text in the language on screen; without it the card shows the English text. */
  readonly resolveText?: (text: HarnessLocalizedText) => string
  readonly sendAgentMessage: (agent: ClusterAgentItem, text: string) => Promise<boolean>
  readonly stopAgentWork: (agent: ClusterAgentItem) => Promise<void>
  readonly toggleAgentPaused: (agent: ClusterAgentItem) => Promise<void>
  readonly assignQueueTask: (taskId: string, assigneeId: string | null) => Promise<void>
  readonly setQueueTaskPriority: (taskId: string, priority: number) => Promise<void>
  readonly runQueueTaskNow: (taskId: string, assigneeId?: string) => Promise<void>
  readonly retry: () => Promise<void>
}
