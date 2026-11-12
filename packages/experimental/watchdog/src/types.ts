/**
 * Watchdog vocabulary: branded ids, rules, incidents, and control interface shapes.
 * @module @moonweaveai/dsh-experimental-watchdog/types
 */

import type { SessionSeq } from '@moonweaveai/dsh-session'
import type { Branded } from '@moonweaveai/dsh-brand'
import type { AdmissionDecision } from '@moonweaveai/dsh-experimental-duty/types'
import type { ResidentId } from '@moonweaveai/dsh-experimental-resident/types'

/** Unique identifier for a watchdog incident record. */
export type WatchdogIncidentId = Branded<'WatchdogIncidentId'>

/**
 * Brand an incident id string.
 * @param value - raw id string.
 * @returns branded incident id.
 */
export function WatchdogIncidentId(value: string): WatchdogIncidentId {
  return value as WatchdogIncidentId
}

/** Opaque identity of a single live turn observed by this watchdog Host. */
export type WatchdogTurnId = Branded<'WatchdogTurnId'>

/**
 * Brand an observation identifier from the Host.
 * @param value - observation identifier.
 * @returns branded turn identifier.
 */
export function WatchdogTurnId(value: string): WatchdogTurnId {
  return value as WatchdogTurnId
}

/** Standard watchdog rule names. */
export type WatchdogRuleName =
  | 'host-heartbeat-missing'
  | 'turn-stuck'
  | 'loop-repeat-threshold'
  | 'spending-rate-breaker'
  | 'external-send-rate'
  | 'goal-hijack-detected'
  | 'rogue-agent-anomaly'

/** Every remediation action the watchdog can take or record. */
export const WATCHDOG_REMEDIATION_ACTIONS = [
  'notify',
  'cancel-turn',
  'freeze-thread',
  'pause-admissions',
  'lower-autonomy',
  'global-stop',
] as const

/** Remediation actions the watchdog can take or record. */
export type WatchdogRemediationAction = (typeof WATCHDOG_REMEDIATION_ACTIONS)[number]

/** One evidence value: scalars and string lists survive the Remote JSON carrier unchanged. */
export type WatchdogEvidenceValue = string | number | boolean | null | readonly string[]

/** Structured evidence of a tripped rule. */
export type WatchdogEvidence = Readonly<Record<string, WatchdogEvidenceValue>>

/** A durable incident recorded when a watchdog threshold or rule trips. */
export interface WatchdogIncident {
  /** Unique incident identity. */
  readonly id: WatchdogIncidentId
  /** Rule that triggered this incident. */
  readonly rule: string
  /** Structured evidence collected when the rule tripped. */
  readonly evidence: WatchdogEvidence
  /** Remediation action taken by the watchdog. */
  readonly action: WatchdogRemediationAction
  /** Target resource, resident, or session affected. */
  readonly target?: string | undefined
  /** Epoch milliseconds when this incident was recorded. */
  readonly createdAt: number
}

/** Alert or notification item delivered by the watchdog. */
export interface WatchdogNotificationItem {
  /** Brief summary title of the notification. */
  readonly title: string
  /** Detailed description or explanation of the event. */
  readonly body: string
  /** Severity kind of the notification. */
  readonly kind: 'alert' | 'warning' | 'info'
  /** Rule that triggered the notification, if any. */
  readonly rule?: string | undefined
  /** Associated incident id, if any. */
  readonly incidentId?: WatchdogIncidentId | undefined
  /** Target resource identifier, if any. */
  readonly target?: string | undefined
  /** Remediation the watchdog applied before notifying; defaults to `notify`. */
  readonly action?: WatchdogRemediationAction | undefined
  /** Structured evidence for the incident record. */
  readonly evidence?: WatchdogEvidence | undefined
  /** Optional epoch milliseconds when the notification occurred. */
  readonly createdAt?: number | undefined
}

/** Health and liveness status of the watchdog monitoring loop. */
export interface WatchdogHealthStatus {
  /** Whether the watchdog runner is currently alive and active. */
  readonly alive: boolean
  /** Current timestamp in epoch milliseconds. */
  readonly timestamp: number
  /** Timestamp of the last successful host heartbeat, if any. */
  readonly hostHeartbeatAt?: number | undefined
  /** Timestamp of the last inspection run, if any. */
  readonly lastCheckAt?: number | undefined
  /** Total count of recorded incidents. */
  readonly activeIncidentsCount: number
}

/** Snapshot of an active agent turn under watchdog observation. */
export interface ActiveTurnInfo {
  /** Identifier of the session. */
  readonly sessionId: string
  /** Opaque identity used to cancel this exact observation. */
  readonly turnId: WatchdogTurnId
  /** Turn number currently executing. */
  readonly turn: number
  /** Exact sequence of the last event in this observation. */
  readonly lastEventSeq: SessionSeq
  /** Epoch milliseconds of that event. */
  readonly lastEventTime: number
  /** Resident running this session, when the Host can attribute it. */
  readonly residentId?: ResidentId | undefined
  /** Tool calls observed in this turn, oldest first. */
  readonly recentToolCalls?: readonly ObservedToolCall[] | undefined
  /** External-send tool calls observed in the last minute. */
  readonly externalSendCount?: number | undefined
}

/**
 * Tool call as the watchdog sees it. Arguments are reduced to a digest on the Host, so the
 * monitor can compare calls for equality without reading their content.
 */
export interface ObservedToolCall {
  /** Name of the invoked tool. */
  readonly name: string
  /** SHA-256 hex digest of the exact argument string. */
  readonly argumentsDigest: string
  /** Epoch milliseconds when the tool call occurred. */
  readonly timestamp: number
}

/** Rate information for a resident's spending. */
export interface ResidentSpendRate {
  /** Resident identifier. */
  readonly residentId: ResidentId
  /** Measured USD subtotal. Null when every returned record has unknown cost. */
  readonly spendInWindow: number | null
  /** Records with unknown cost in the bounded observation. */
  readonly unmeasuredRecords: number
  /** Whether the observation omitted additional ledger records. */
  readonly truncated: boolean
  /** Daily cost budget configured for this resident in USD. */
  readonly dailyBudget: number
}

/** Parameters for reading budget spending rates. */
export interface BudgetRatesParams {
  /** Breaker window length in minutes. */
  readonly windowMinutes: number
}

/** Maximum Duty ledger records in a single watchdog observation. */
export const WATCHDOG_LEDGER_LIMIT = 100

/** Bounds for reading a single resident's Duty ledger. */
export interface DutyLedgerParams {
  /** Resident whose ledger is requested. */
  readonly residentId: ResidentId
  /** Lookback from the current Host time, in whole minutes from 1 to 1440. */
  readonly windowMinutes: number
  /** Requested maximum records, from 1 to {@link WATCHDOG_LEDGER_LIMIT}. */
  readonly limit: number
}

/** Read-only Duty ledger projection with no Session references or decision text. */
export interface DutyLedgerObservation {
  /** Newest-first records within the requested resident and time window. */
  readonly records: readonly {
    /** Time the triggering event occurred in Unix milliseconds. */
    readonly occurredAt: number
    /** Final Duty admission outcome. */
    readonly outcome: AdmissionDecision['decision']
    /** Measured cost in USD, or null when the ledger records no cost. */
    readonly costUsd: number | null
  }[]
  /** Whether the resident's ledger contains more records in the window. */
  readonly truncated: boolean
}

/** Parameters for cancelling an active turn. */
export interface CancelTurnParams {
  /** Session whose active turn must be cancelled. */
  readonly sessionId: string
  /** Turn previously observed by the monitor. */
  readonly turnId: WatchdogTurnId
  /** Exact latest event observed before requesting cancellation. */
  readonly lastEventSeq: SessionSeq
  /** Optional reason for the cancellation. */
  readonly reason?: string | undefined
}

/** Parameters for freezing a thread. */
export interface FreezeThreadParams {
  /** Thread or topic key to freeze. */
  readonly threadId: string
  /** Optional reason for freezing the thread. */
  readonly reason?: string | undefined
}

/** Parameters for pausing duty admissions. */
export interface PauseAdmissionsParams {
  /** Resident whose admissions are paused; v1 accepts no other target scope. */
  readonly target: ResidentId
  /** Reason for pausing admissions. */
  readonly reason?: string | undefined
}

/** Parameters for lowering a resident's autonomy level. */
export interface LowerAutonomyParams {
  /** Resident whose autonomy should be reduced. */
  readonly residentId: ResidentId
  /** Autonomy level to clamp to; only level 1 is accepted. */
  readonly toLevel?: 1 | undefined
  /** Reason for lowering autonomy. */
  readonly reason?: string | undefined
}

/** Parameters for dispatching a watchdog notification. */
export interface NotifyParams {
  /** Notification payload. */
  readonly item: WatchdogNotificationItem
}

/** Acknowledgement of a control request. */
export interface ControlAck {
  /** Whether the Host acted on the request. */
  readonly accepted: boolean
}

/**
 * Acknowledgement of a request that is only stored and announced. No owner enforces the effect
 * or delivers the alert, so this is never evidence that the effect happened.
 */
export interface RecordedAck {
  /** The Host stored the record and emitted its event. */
  readonly recorded: true
  /** Always false: no owner has confirmed enforcement or delivery. */
  readonly enforced: false
}

/**
 * The complete watchdog surface: read-only queries plus the restricted control set.
 * The monitor cannot obtain Session content or credentials, or append Session events through these methods.
 */
export interface WatchdogControlApi {
  /** Probe Host liveness. */
  heartbeat(): Promise<{ alive: boolean; timestamp: number }>
  /** Read active turns with last-event times and tool-call digests. */
  queryActiveTurns(): Promise<readonly ActiveTurnInfo[]>
  /**
   * Read a bounded, redacted Duty ledger for one resident.
   * @param params - resident and lookback bounds.
   * @returns the ledger observation, or null when Duty is not mounted.
   */
  queryDutyLedger(params: DutyLedgerParams): Promise<DutyLedgerObservation | null>
  /** Read per-resident spend inside the window against the daily budget. */
  queryBudgetRates(params: BudgetRatesParams): Promise<readonly ResidentSpendRate[]>
  /** Cancel an active turn. */
  cancelTurn(params: CancelTurnParams): Promise<ControlAck>
  /** Record a thread freeze request; no owner enforces it yet. */
  freezeThread(params: FreezeThreadParams): Promise<RecordedAck>
  /** Pause duty admissions for one resident. */
  pauseAdmissions(params: PauseAdmissionsParams): Promise<ControlAck>
  /** Record a request to clamp a resident's autonomy to level 1; no owner enforces it yet. */
  lowerAutonomy(params: LowerAutonomyParams): Promise<RecordedAck>
  /** Store an incident and emit an alert event; no consumer delivers it yet. */
  notify(params: NotifyParams): Promise<RecordedAck & { incidentId: WatchdogIncidentId }>
}

/** Client the monitor process uses to reach the Host. */
export type WatchdogHostClient = WatchdogControlApi

/** Host-side service behind the control interface. */
export interface WatchdogHostService extends WatchdogControlApi {
  /**
   * Read recorded incidents, oldest first.
   * @returns every recorded incident.
   */
  listIncidents(): readonly WatchdogIncident[]
  /**
   * Whether a thread is frozen.
   * @param threadId - thread to look up.
   * @returns true while the freeze record exists.
   */
  isThreadFrozen(threadId: string): boolean
  /**
   * Autonomy level a resident was clamped to, if any.
   * @param residentId - resident to look up.
   * @returns the clamped level, or undefined when no clamp is recorded.
   */
  loweredAutonomy(residentId: ResidentId): 1 | undefined
}

/** Names of the control-interface methods; the exact methods the dedicated watchdog Peer can call. */
export const WATCHDOG_METHODS = [
  'heartbeat',
  'queryActiveTurns',
  'queryDutyLedger',
  'queryBudgetRates',
  'cancelTurn',
  'freezeThread',
  'pauseAdmissions',
  'lowerAutonomy',
  'notify',
] as const

/** One control-interface method name. */
export type WatchdogMethod = (typeof WATCHDOG_METHODS)[number]
