/**
 * Charter and skill trials: two versions of one duty, alternating on admitted triggers, scored from scorecard metrics.
 * @module @moonweaveai/dsh-experimental-workforce/experiments-types
 */

import type { Branded } from '@moonweaveai/dsh-brand'
import { brandString } from '@moonweaveai/dsh-brand'
import type { CircleId, DecisionRecordId } from '@moonweaveai/dsh-experimental-org'
import type { ResidentIdentityFields } from '@moonweaveai/dsh-experimental-resident'
import type {
  ApprovalRecord, ApprovalRef, CharterPatch, DutyId, ResidentId,
} from '@moonweaveai/dsh-experimental-resident/types'
import type { SkillRef } from '@moonweaveai/dsh-experimental-resident/types'
import type { ScorecardMetric } from './scorecard-types.ts'

/** Identifies one charter or skill trial. */
export type ExperimentId = Branded<'ExperimentId'>

/**
 * Brand an experiment id.
 * @param value - id minted by the service or read from storage.
 * @returns the same string with its compile-time brand.
 */
export function ExperimentId(value: string): ExperimentId {
  return brandString<ExperimentId>(value)
}

/** Which of the two versions a trigger ran, or which version won. */
export type ExperimentVariant = 'a' | 'b'

/** What a finished trial keeps: one version, or the charter fields captured when it started. */
export type ExperimentKept = ExperimentVariant | 'baseline'

/** How the two versions compared. A tie or an unusable sample keeps the starting charter. */
export type ExperimentComparison = 'winner' | 'tie' | 'inconclusive'

/** Where a trial is in its life. `kept` is terminal. */
export type ExperimentState = 'running' | 'settling' | 'awaiting-approval' | 'kept'

/** Charter patches for the two versions and the fields they replace, captured at the start. */
export interface CharterExperimentSubject {
  readonly kind: 'charter'
  readonly a: CharterPatch
  readonly b: CharterPatch
  /** Values of every field either version replaces, taken from the charter at the start. */
  readonly baseline: CharterPatch
}

/** Two skill names for one duty, plus the duty procedure captured at the start. */
export interface SkillExperimentSubject {
  readonly kind: 'skill'
  readonly a: string
  readonly b: string
  readonly baseline: SkillRef | string
}

/** What the two versions change. */
export type ExperimentSubject = CharterExperimentSubject | SkillExperimentSubject

/** One admitted trigger assigned to a version. The same trigger id is never assigned twice. */
export interface ExperimentAssignment {
  readonly triggerId: string
  readonly variant: ExperimentVariant
  /**
   * Source-event time in epoch milliseconds.
   * When the caller omitted `occurredAt`, this is the application time.
   */
  readonly at: number
  /**
   * Epoch milliseconds when the version was applied.
   * Scorecard windows use this time. Older stored rows omit it and are read as `at`.
   */
  readonly appliedAt: number
  /**
   * Charter fields that the amendment for this trigger produced, stored with the assignment.
   * Duty delivery renders these fields for the trigger's turn. A stored row without them cannot be replayed.
   */
  readonly identity?: ResidentIdentityFields | undefined
}

/**
 * The assignment `noteTrigger` returns. `identity` is the charter fields stored with the assignment.
 */
export interface NotedAssignment extends ExperimentAssignment {
  readonly identity: ResidentIdentityFields
}

/** One metric after a version's trigger windows are combined. Absent values were not measured for that version. */
export interface ExperimentMetricScore {
  readonly metric: ScorecardMetric
  readonly a?: number | undefined
  readonly b?: number | undefined
  /** Observations combined into `a`. Present when `a` was measured, including zero. */
  readonly aSample?: number | undefined
  /** Observations combined into `b`. Present when `b` was measured, including zero. */
  readonly bSample?: number | undefined
}

/** The frozen comparison. Present from `settling` onward so a retry cannot pick a different winner. */
export interface ExperimentOutcome {
  readonly comparison: ExperimentComparison
  readonly kept: ExperimentKept
  /** Why that version, or the starting charter, was kept. */
  readonly reason: string
  /** Set once the decision log has a record for this trial. */
  readonly decisionId?: DecisionRecordId | undefined
  readonly metrics: readonly ExperimentMetricScore[]
}

/** One stored trial. */
export interface Experiment {
  readonly id: ExperimentId
  readonly residentId: ResidentId
  readonly dutyId: DutyId
  readonly circleId: CircleId
  readonly subject: ExperimentSubject
  /** Human approval passed to charter amendments that change a protected field. */
  readonly approval?: ApprovalRecord | undefined
  /** Epoch milliseconds when the trial started. */
  readonly startedAt: number
  /** Epoch milliseconds when the trial stops accepting triggers. */
  readonly endsAt: number
  readonly state: ExperimentState
  readonly assignments: readonly ExperimentAssignment[]
  /**
   * The duty ledger page was full, or an admitted row was malformed.
   * The trial then keeps the starting charter instead of a version chosen from a partial sample.
   */
  readonly truncated: boolean
  readonly outcome?: ExperimentOutcome | undefined
}

/** A request to run two charter patches on one duty. */
export interface CharterExperimentRequest {
  readonly kind: 'charter'
  readonly residentId: ResidentId
  readonly dutyId: DutyId
  readonly a: CharterPatch
  readonly b: CharterPatch
  /** Required when either patch changes `autonomy`, `budget`, `scopes`, or `escalation`. */
  readonly approval?: ApprovalRef | undefined
}

/** A request to alternate two skill names on one duty's procedure. */
export interface SkillExperimentRequest {
  readonly kind: 'skill'
  readonly residentId: ResidentId
  readonly dutyId: DutyId
  readonly a: string
  readonly b: string
  readonly approval?: ApprovalRef | undefined
}

/** What `start` accepts. The duration comes from config, not from the request. */
export type ExperimentRequest = CharterExperimentRequest | SkillExperimentRequest

/** One admitted trigger to assign. */
export interface ExperimentTrigger {
  readonly residentId: ResidentId
  readonly dutyId: DutyId
  /** Stable id of the admitted trigger. Repeating it returns the original assignment. */
  readonly triggerId: string
  /**
   * Application time in epoch milliseconds. Omit it to use the service clock.
   * Scorecard windows and the trial-start check use this time.
   */
  readonly at?: number | undefined
  /**
   * Source-event time in epoch milliseconds. Omit it to store the application time as `at`.
   * A source time before the trial start does not reject the trigger.
   */
  readonly occurredAt?: number | undefined
}

/**
 * Charter and skill trials for one duty.
 * The provider alternates versions before each admitted trigger is delivered,
 * then keeps the version with the better sufficient scorecard sample.
 */
export interface ExperimentService {
  /**
   * Open a trial for an active or improving resident. The charter is unchanged until the first assigned trigger.
   * @param request - the duty and the two versions.
   * @returns the stored trial.
   * @throws ExperimentInvalid when the resident, duty, or versions cannot be trialed.
   * @throws ExperimentConflict when that resident and duty already have a trial that is not kept.
   * @throws ExperimentApprovalRequired when a charter version changes a protected field and no approval is supplied.
   * @throws ExperimentClosed when the service is closed.
   */
  start(request: ExperimentRequest): Promise<Experiment>

  /**
   * Assign the next version to a trigger and amend the charter before that trigger is delivered.
   * A repeated trigger id returns the original assignment and does not amend again.
   * `appliedAt` is `trigger.at` when given, otherwise the clock after the charter amendment commits.
   * Application at or after the trial end finishes the trial and returns `undefined`.
   * Application before the trial start throws. A source time before the start does not, when application is inside the window.
   * A resident and duty with no running trial returns `undefined`.
   * The returned assignment includes `identity`, the charter fields applied for this trigger.
   * The trial row stores it with the assignment, so a repeated trigger id returns the same identity after a restart.
   * A stored assignment without `identity` throws `ExperimentInvalid` on replay.
   * The workforce plugin calls this from duty admission before the trigger message is queued.
   * @param trigger - the trigger about to be delivered. `triggerId` is that trigger's event id.
   * @returns the assignment, or `undefined` when no running trial takes it.
   * @throws ExperimentInvalid when the trigger id or time is not storable, or the application time is before the trial start.
   * @throws ExperimentAssignmentLimit when the trial has reached `experimentMaxAssignments`.
   * @throws ExperimentCharterRejected when the amendment fails. The trigger is not recorded.
   * @throws ExperimentClosed when the service is closed.
   */
  noteTrigger(trigger: ExperimentTrigger): Promise<NotedAssignment | undefined>

  /**
   * Notice a partial duty-ledger page and settle every trial whose window has ended.
   * Assignments come from `noteTrigger` before delivery. This does not label a trigger already in the ledger.
   * The routine calls this on `experimentCheckMinutes`. A second call while one is still running waits.
   * @throws ExperimentClosed when the service is closed.
   * @throws ExperimentMetricFailed when a due trial's scorecard read fails. That trial stays `running`.
   * @throws ExperimentCharterRejected when an in-window amendment fails.
   * @throws ExperimentDecisionFailed when the decision log rejects the result. The trial stays `settling`.
   */
  run(): Promise<void>

  /**
   * Store a human approval and retry a trial that is waiting on a protected charter change.
   * @param id - the trial.
   * @param approval - the human approval `amendCharter` will check.
   * @returns the trial after the retry, or still `running` when the window has not ended.
   * @throws ExperimentNotFound when no trial has that id.
   * @throws ExperimentInvalid when the approval cannot be stored.
   * @throws ExperimentClosed when the service is closed.
   */
  supplyApproval(id: ExperimentId, approval: ApprovalRef): Promise<Experiment>

  /**
   * Read one trial.
   * @param id - the trial.
   * @returns a copy, or `undefined`.
   * @throws ExperimentClosed when the service is closed.
   */
  get(id: ExperimentId): Experiment | undefined

  /**
   * Read trials, oldest start first.
   * @param residentId - when supplied, only that resident's trials.
   * @returns copies.
   * @throws ExperimentClosed when the service is closed.
   */
  list(residentId?: ResidentId): readonly Experiment[]
}
