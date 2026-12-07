/**
 * Watchdog vocabulary: branded ids, rules, incidents, and control interface shapes.
 * @module @moonweaveai/cantilune-experimental-watchdog/types
 */

import type { SessionSeq } from '@moonweaveai/cantilune-session'
import type { Branded } from '@moonweaveai/cantilune-brand'
import type { EnvironmentId } from '@moonweaveai/cantilune-experimental-environment'
import type { AdmissionDecision } from '@moonweaveai/cantilune-experimental-duty/types'
import type { ResidentId } from '@moonweaveai/cantilune-experimental-resident/types'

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
  | 'archived-identity-acted'
  | 'environment-cpu-runaway'
  | 'environment-disk-runaway'
  | 'environment-crash-loop'
  | 'environment-egress-flood'

/** Every remediation action the watchdog can take or record. */
export const WATCHDOG_REMEDIATION_ACTIONS = [
  'notify',
  'cancel-turn',
  'freeze-thread',
  'pause-admissions',
  'lower-autonomy',
  'suspend-environment',
  'global-stop',
] as const

/** Remediation actions the watchdog can take or record. */
export type WatchdogRemediationAction = (typeof WATCHDOG_REMEDIATION_ACTIONS)[number]

/** One evidence value: scalars and string lists survive the Remote JSON carrier unchanged. */
export type WatchdogEvidenceValue = string | number | boolean | null | readonly string[]

/** Structured evidence of a tripped rule. */
export type WatchdogEvidence = Readonly<Record<string, WatchdogEvidenceValue>>

/** Where an incident's inbox alert stands. */
export interface AlertDelivery {
  /** `pending` until Human Inbox confirms the alert; a pending alert is retried. */
  readonly state: 'pending' | 'delivered'
  /** Delivery attempts made so far. */
  readonly attempts: number
  /** Epoch milliseconds of the latest attempt. */
  readonly lastAttemptAt?: number | undefined
  /** Why the latest attempt failed, truncated; absent after delivery. */
  readonly lastError?: string | undefined
  /** Epoch milliseconds when Human Inbox confirmed the alert. */
  readonly deliveredAt?: number | undefined
  /** Inbox item that holds the alert, once delivered. */
  readonly inboxItem?: string | undefined
}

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
  /** Resident the incident concerns; its alert goes to the resident's charter escalation. Absent for Host-wide incidents. */
  readonly residentId?: ResidentId | undefined
  /** Alert delivery state. Absent on incidents stored before delivery was tracked; those are never retried. */
  readonly delivery?: AlertDelivery | undefined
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
  /**
   * Resident whose current charter escalation receives the alert; absent for alerts to configured Host operators.
   */
  readonly residentId?: ResidentId | undefined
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
  /** Bound ancestor Session used for resident enforcement; absent for an exact binding or an ordinary Session. */
  readonly residentSessionId?: string | undefined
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
  /**
   * Thread to record. Owner enforcement uses `EnforceFreezeThreadParams`.
   */
  readonly threadId: string
  /** Optional resident attribution on a recorded request. */
  readonly residentId?: ResidentId | undefined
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

/** Observed binding required for a verified resident thread freeze. */
export interface EnforceFreezeThreadParams extends FreezeThreadParams {
  /** Resident observed owning this exact thread Session. */
  readonly residentId: ResidentId
}

/** Observed binding required for a verified autonomy cap. */
export interface EnforceLowerAutonomyParams extends LowerAutonomyParams {
  /** Session observed acting for this resident; the owner rechecks the durable binding. */
  readonly sessionId: string
}

/** Legacy acknowledgement: the request was recorded without an enforcement guarantee. */
export interface RecordedAck {
  /** The request was stored. */
  readonly recorded: true
  /** Legacy methods never claim enforcement. */
  readonly enforced: false
}

/** Advertised Host support for additive owner-confirmed operations. */
export interface WatchdogHeartbeat {
  /** Whether the Host is alive. */
  readonly alive: boolean
  /** Host epoch milliseconds. */
  readonly timestamp: number
}

/**
 * Additive methods advertised by `queryCapabilities`: owner-confirmed enforcement, and the environment read and
 * control operations that exist only when the environment service and the inbox audit stream are mounted.
 */
export type WatchdogEnforcementMethod =
  | 'enforceFreezeThread' | 'enforceLowerAutonomy' | 'deliverNotification' | 'queryEnvironments' | 'suspendEnvironment'

/** Parameters of `queryEnvironments`. */
export interface EnvironmentSamplesParams {
  /** Window, in minutes, over which exits and egress requests are counted. */
  readonly windowMinutes: number
}

/** Metered state of one running environment; it carries ids and numbers only, never credentials or Host paths. */
export interface WatchdogEnvironmentSample {
  /** Environment id. */
  readonly environmentId: EnvironmentId
  /** Kind of the owning principal. */
  readonly ownerKind: 'resident' | 'session' | 'project' | 'human'
  /** Cumulative CPU time of the instance in seconds. */
  readonly cpuSeconds: number
  /** Disk in use in MiB; null when the provider cannot measure it. */
  readonly diskMiB: number | null
  /** Unexpected exits of the environment's instance that samples observed inside the window. */
  readonly restarts: number
  /** Egress requests (allowed and denied) the environment made inside the window. */
  readonly egressRequests: number
  /** Egress requests that policy denied inside the window. */
  readonly egressDenied: number
}

/** Parameters of `suspendEnvironment`. */
export interface SuspendEnvironmentParams {
  /** Running environment to suspend. */
  readonly environmentId: EnvironmentId
  /** Rule that tripped. */
  readonly rule: string
  /** Why the watchdog asks; stored in the audit stream. */
  readonly reason: string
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
 * Acknowledgement of a request that an owning service enforces or delivers.
 * `enforced` is true only after that service confirmed the effect; it is never inferred from a stored record.
 */
export interface EnforcementAck {
  /** Whether the watchdog or an owner stored the request or alert. False when the owner refused it. */
  readonly recorded: boolean
  /** Whether the owning service confirmed enforcement, or Human Inbox confirmed delivery. */
  readonly enforced: boolean
}

/**
 * The complete watchdog surface: read-only queries plus the restricted control set.
 * The monitor cannot obtain Session content or credentials, or append Session events through these methods.
 */
export interface WatchdogControlApi {
  /** Probe Host liveness. */
  heartbeat(): Promise<WatchdogHeartbeat>
  /**
   * Discover supported additive enforcement operations.
   * @returns method names supported by this Host; older Hosts have no such endpoint.
   */
  queryCapabilities?(): Promise<readonly WatchdogEnforcementMethod[]>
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
  /**
   * Record a legacy freeze request.
   * @param params - thread, owner, and reason.
   * @returns a recorded-only acknowledgement.
   */
  freezeThread(params: FreezeThreadParams): Promise<RecordedAck>
  /** Pause duty admissions for one resident. */
  pauseAdmissions(params: PauseAdmissionsParams): Promise<ControlAck>
  /**
   * Record a legacy autonomy cap request.
   * @param params - resident and reason.
   * @returns a recorded-only acknowledgement.
   */
  lowerAutonomy(params: LowerAutonomyParams): Promise<RecordedAck>
  /**
   * Store an incident once per incident id and deliver its alert through Human Inbox.
   * @param params - notification.
   * @returns a recorded-only acknowledgement; delivery failures remain pending.
   */
  notify(params: NotifyParams): Promise<RecordedAck & { incidentId: WatchdogIncidentId }>
  /**
   * Freeze an observed resident thread through its owning service.
   * @param params - exact Session and resident binding.
   * @returns owner confirmation; failures never acknowledge enforcement.
   */
  enforceFreezeThread?(params: EnforceFreezeThreadParams): Promise<EnforcementAck>
  /**
   * Cap an observed resident through Autonomy.
   * @param params - exact observed Session and resident binding.
   * @returns owner confirmation; failures never acknowledge enforcement.
   */
  enforceLowerAutonomy?(params: EnforceLowerAutonomyParams): Promise<EnforcementAck>
  /**
   * Read metered state of the running environments.
   * @param params - counting window.
   * @returns one sample per running environment; empty when no environment service is mounted.
   */
  queryEnvironments?(params: EnvironmentSamplesParams): Promise<readonly WatchdogEnvironmentSample[]>
  /**
   * Suspend one running environment, the only change the watchdog can make to an environment. The Host records who
   * asked and why in the audit stream before it acts, and records the outcome after.
   * @param params - environment, rule, and reason.
   * @returns `recorded` once the request is in the audit stream; `enforced` once the environment confirmed the suspension.
   * Nothing is recorded or changed when the environment is unknown or not running.
   */
  suspendEnvironment?(params: SuspendEnvironmentParams): Promise<EnforcementAck>
  /**
   * Store an incident and attempt idempotent inbox delivery.
   * @param params - notification with a stable incident id for retries.
   * @returns delivery confirmation; failures remain pending.
   */
  deliverNotification?(params: NotifyParams): Promise<EnforcementAck & { incidentId: WatchdogIncidentId }>
}

/** Client the monitor process uses to reach the Host. */
export type WatchdogHostClient = WatchdogControlApi

/** Host-side service behind the control interface. */
export interface WatchdogHostService extends WatchdogControlApi {
  /**
   * Report which enforcement operations this Host supports.
   * @returns supported operations; a missing operation means the monitor must not rely on it.
   */
  queryCapabilities(): Promise<readonly WatchdogEnforcementMethod[]>
  /**
   * Freeze a resident thread after owner confirmation.
   * @param params - thread to freeze with the incident and owner confirmation.
   * @returns enforcement acknowledgement; failures remain pending.
   */
  enforceFreezeThread(params: EnforceFreezeThreadParams): Promise<EnforcementAck>
  /**
   * Lower a resident's autonomy ceiling after owner confirmation.
   * @param params - resident, new level, incident and owner confirmation.
   * @returns enforcement acknowledgement; failures remain pending.
   */
  enforceLowerAutonomy(params: EnforceLowerAutonomyParams): Promise<EnforcementAck>
  /**
   * Deliver one watchdog notification to the human inbox, idempotent by incident id.
   * @param params - notification with a stable incident id for retries.
   * @returns delivery confirmation; failures remain pending.
   */
  deliverNotification(params: NotifyParams): Promise<EnforcementAck & { incidentId: WatchdogIncidentId }>
  /**
   * Read metered state of the running environments.
   * @param params - counting window.
   * @returns one sample per running environment; empty when no environment service is mounted.
   */
  queryEnvironments(params: EnvironmentSamplesParams): Promise<readonly WatchdogEnvironmentSample[]>
  /**
   * Suspend one running environment through the restricted control operation.
   * @param params - environment, rule, and reason.
   * @returns the acknowledgement described on {@link WatchdogControlApi.suspendEnvironment}.
   * @throws WatchdogEnvironmentControlUnavailable when the environment service or the audit stream is missing.
   * @throws WatchdogAuditFailed when the request could not be recorded; the environment is then left running.
   */
  suspendEnvironment(params: SuspendEnvironmentParams): Promise<EnforcementAck>

  /**
   * Read recorded incidents, oldest first.
   * @returns every recorded incident.
   */
  listIncidents(): readonly WatchdogIncident[]
  /**
   * Whether a thread is frozen: Resident's freeze for a resident Session, or the watchdog's request record otherwise.
   * @param threadId - thread to look up.
   * @returns true while the freeze stands.
   */
  isThreadFrozen(threadId: string): boolean
  /**
   * Autonomy level Autonomy currently caps a resident to, if any.
   * @param residentId - resident to look up.
   * @returns the capped level, or undefined when the resident is not capped or Autonomy is not mounted.
   */
  loweredAutonomy(residentId: ResidentId): 1 | undefined
  /**
   * Retry every incident whose alert is still pending.
   * @returns how many alerts were delivered and how many stay pending.
   */
  retryPendingAlerts(): Promise<{ readonly delivered: number; readonly pending: number }>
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
  'enforceFreezeThread',
  'enforceLowerAutonomy',
  'deliverNotification',
  'queryCapabilities',
  'queryEnvironments',
  'suspendEnvironment',
] as const

/** One control-interface method name. */
export type WatchdogMethod = (typeof WATCHDOG_METHODS)[number]
