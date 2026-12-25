/**
 * Browser-safe vocabulary of the `proactive` workspace kind: ambient phase, folded heartbeat ticks, held digests,
 * Inner Thoughts reservoir items, Dreamer notes, isolated async tasks, active environments, presence state, and
 * control action inputs. Has no value imports so Host and Client bundles share it safely.
 * @module @moonweaveai/orsus-experimental-client-ui-home-inbox/proactive/types
 */

/** Name of the Proactive aggregate kind on the workspace domain. */
export const PROACTIVE_KIND = 'proactive'

/** Visual phase reflected by the global Ambient Status Dot. */
export type AmbientPhase = 'idle' | 'dreaming' | 'heartbeating' | 'acting' | 'needs-attention'

/** User presence state reported from the browser or desktop shell. */
export type ProactivePresenceState = 'active' | 'idle' | 'away' | 'focus' | 'dnd' | 'busy' | 'unknown'

/** One folded heartbeat tick entry: either a collapsed silent run or an individual notable tick. */
export type ProactiveFoldedTick =
  | {
    readonly kind: 'silent-run'
    readonly id: string
    readonly count: number
    readonly fromAt: number
    readonly toAt: number
    readonly reason: string
  }
  | {
    readonly kind: 'tick'
    readonly id: string
    readonly residentId: string
    readonly at: number
    readonly state: 'reported' | 'deferred' | 'dropped' | 'misconfigured' | 'dispatched' | 'nothing-to-report'
    readonly reason: string
  }

/** One notification currently held in the intervention digest queue. */
export type ProactiveDigestItem = {
  readonly id: string
  readonly residentId: string
  readonly agendaClass: string
  readonly title: string
  readonly body: string
  readonly reason: string
  readonly score: number
  readonly decidedAt: number
}

/** One observation currently held in the Inner Thoughts reservoir. */
export type ProactiveThoughtItem = {
  readonly id: string
  readonly source: string
  readonly topic: string
  readonly summary: string
  readonly salience: number
  readonly urgency: number
  readonly effectiveScore: number
  readonly suppressionReason?: string
  readonly createdAt: number
}

/** One read-only checkpoint note written by the Cold-Start Dreamer. */
export type ProactiveDreamNoteItem = {
  readonly id: string
  readonly revision: number
  readonly topic: string
  readonly summary: string
  readonly findings: string[]
  readonly createdAt: number
  readonly consumed: boolean
}

/** One synthesized Parent check-in card derived from Dreamer notes and reservoir thoughts. */
export type ProactiveIcebreakerItem = {
  readonly id: string
  readonly title: string
  readonly summary: string
  readonly highlights: string[]
  readonly createdAt: number
}

/** Output artifact produced by an isolated async background task. */
export type ProactiveAsyncArtifact = {
  readonly id: string
  readonly label: string
  readonly kind: 'file' | 'note' | 'url' | 'device' | 'other'
  readonly target: string
}

/** One isolated background proactive task visible in the ambient feed. */
export type ProactiveAsyncTaskItem = {
  readonly id: string
  readonly residentId: string
  readonly subSessionId: string
  readonly title: string
  readonly state: 'running' | 'paused' | 'completed' | 'cancelled' | 'failed'
  readonly revision: number
  readonly checkpointSummary: string
  readonly pauseReason?: string
  readonly artifacts: ProactiveAsyncArtifact[]
  readonly updatedAt: number
}

/** Active environment or device takeover entry shown for one-click Take Control. */
export type ProactiveEnvironmentItem = {
  readonly id: string
  readonly sessionId: string
  readonly environmentId: string
  readonly surface: 'browser' | 'desktop'
  readonly startedAt: number
}

/** Open or degraded circuit breaker shown for operator visibility and manual reset. */
export type ProactiveCircuitBreakerItem = {
  readonly key: string
  readonly state: 'closed' | 'open' | 'half-open'
  readonly consecutiveFailures: number
  readonly burstCount: number
  readonly backoffMs: number
  readonly nextAllowedAt: number
  readonly reason?: string
}

/** Live presence, active-hours, and interrupt readiness summary for the current member. */
export type ProactivePresenceSummary = {
  readonly state: ProactivePresenceState
  readonly idleSeconds: number
  readonly windowVisible: boolean
  readonly windowFocused: boolean
  readonly typing: boolean
  readonly fullscreen?: boolean
  readonly activeApp?: string
  readonly withinActiveHours: boolean
  readonly environmentBusy: boolean
  readonly busyReasons: string[]
  readonly canInterrupt: boolean
  readonly gateReason: string
  readonly activeHoursLabel?: string
  readonly idleOnly: boolean
}

/** Reachable communication channel pill attached to an Agent in the Presence Drawer. */
export type ProactiveAgentChannelPill = {
  readonly id: string
  readonly label: string
  readonly connected: boolean
}

/** Truthful container power state surfaced from `EnvironmentService`. */
export type ProactiveContainerPowerState = 'running' | 'suspended' | 'provisioning' | 'stopped' | 'unavailable'

/** Live presence and reachability entry for one Space Agent rendered in AgentPresencePanel. */
export type ProactiveAgentPresence = {
  readonly id: string
  readonly name: string
  readonly role?: string
  readonly avatar?: string
  /** Whether a background task of the Agent runs; a started container alone is not work. */
  readonly running: boolean
  readonly lastActiveAt?: number
  readonly residentSessionId?: string
  readonly activeSessionId?: string
  readonly dmChannelId?: string
  readonly browserSessionId?: string
  readonly containerId?: string
  readonly containerState?: ProactiveContainerPowerState
  readonly executionSurface?: ProactiveDeviceEntry['kind']
  readonly channels: ProactiveAgentChannelPill[]
}

/** Device or execution host entry listed in the Agent Presence Drawer device summary. */
export type ProactiveDeviceEntry = {
  readonly id: string
  readonly name: string
  readonly kind: 'host' | 'ssh' | 'container'
  readonly detail?: string
  readonly online: boolean
  readonly powerState?: ProactiveContainerPowerState
  readonly environmentId?: string
  readonly defaultAllowed: boolean
  readonly allowedByAgent: Record<string, boolean>
}

/** Deliverable file or Space document produced by an Agent in the Presence Drawer. */
export type ProactiveDeliverableEntry = {
  readonly id: string
  readonly agentId?: string
  readonly title: string
  readonly kind: 'md' | 'html' | 'pdf' | 'zip' | 'page' | 'file'
  readonly target: string
  readonly updatedAt: number
}

/** Compact proactive summary optionally embedded inside the Home page aggregate. */
export type HomeProactiveSummary = {
  readonly phase: AmbientPhase
  readonly paused: boolean
  readonly icebreaker?: ProactiveIcebreakerItem
  readonly digests: ProactiveDigestItem[]
  readonly thoughts: ProactiveThoughtItem[]
  readonly runningTasks: number
}

/** Live Cold-Start Dreamer summary embedded inside {@link ProactiveSnapshot}. */
export type ProactiveDreamStatusSummary = {
  readonly dreaming: boolean
  readonly totalCycles: number
  readonly unconsumedNotes: number
  readonly lastRunAt?: number
}

/** Full real-time proactive snapshot served by the `proactive` workspace kind. */
export type ProactiveSnapshot = {
  readonly now: number
  readonly phase: AmbientPhase
  readonly paused: boolean
  readonly presence: ProactivePresenceSummary
  readonly silentTickCount: number
  readonly foldedTicks: ProactiveFoldedTick[]
  readonly digests: ProactiveDigestItem[]
  readonly thoughts: ProactiveThoughtItem[]
  readonly dreamStatus: ProactiveDreamStatusSummary
  readonly dreamNotes: ProactiveDreamNoteItem[]
  readonly icebreaker?: ProactiveIcebreakerItem
  readonly asyncTasks: ProactiveAsyncTaskItem[]
  readonly environments: ProactiveEnvironmentItem[]
  readonly circuitBreakers: ProactiveCircuitBreakerItem[]
  readonly agents?: ProactiveAgentPresence[]
  readonly devices?: ProactiveDeviceEntry[]
  readonly deliverables?: ProactiveDeliverableEntry[]
}

/** Input of `setProactivePaused`. */
export type SetProactivePausedInput = {
  readonly paused: boolean
}

/** Input of `reportPresence`. */
export type ReportPresenceInput = {
  readonly state: ProactivePresenceState
  readonly idleSeconds?: number
  readonly windowVisible?: boolean
  readonly windowFocused?: boolean
  readonly typing?: boolean
  readonly fullscreen?: boolean
  readonly activeApp?: string
  readonly source?: 'browser' | 'electron-power-monitor' | 'manual' | 'os'
}

/** Input of `ensureAgentSession`. */
export type EnsureAgentSessionInput = {
  readonly agentId: string
  readonly startContainer?: boolean
}

/**
 * Input of single-id proactive control actions (`promoteDigest`, `dismissDigest`, `promoteThought`,
 * `dismissThought`, `resumeAsyncTask`).
 */
export type ProactiveIdInput = {
  readonly id: string
}

/** Input of `pauseAsyncTask` and `cancelAsyncTask`. */
export type ProactiveTaskReasonInput = {
  readonly id: string
  readonly reason?: string
}

/** Input of `runDreamCycle`. */
export type RunDreamCycleInput = {
  readonly topic?: string
}

/** Input of `synthesizeIcebreaker`. */
export type SynthesizeIcebreakerInput = {
  readonly force?: boolean
}

/** Input of `resetCircuitBreaker`. */
export type ResetCircuitBreakerInput = {
  readonly key: string
}

/** Names of the Proactive control actions registered on the workspace domain. */
export const PROACTIVE_ACTIONS = [
  'setProactivePaused',
  'reportPresence',
  'promoteDigest',
  'dismissDigest',
  'promoteThought',
  'dismissThought',
  'pauseAsyncTask',
  'resumeAsyncTask',
  'cancelAsyncTask',
  'runDreamCycle',
  'synthesizeIcebreaker',
  'resetCircuitBreaker',
  'ensureAgentSession',
] as const
