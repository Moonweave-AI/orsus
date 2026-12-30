/**
 * Typed structured errors raised by `ctx.environments` and its providers.
 * @module @moonweaveai/orsus-experimental-environment/errors
 */

import { HarnessError } from '@moonweaveai/orsus-llm'
import type { EnvironmentId, EnvironmentLeaseId, EnvironmentSnapshotId, EnvironmentState } from './ids.ts'
import type {
  EgressPosture,
  EnvironmentApprovalOutcome,
  EnvironmentCapacityRefusal,
  EnvironmentProviderKind,
  ProviderProbeOutcome,
} from './types.ts'

/**
 * Stable machine-routable failure codes for the environment subsystem.
 *
 * - `ENVIRONMENT_PROVIDER_UNAVAILABLE`: no candidate provider passed `probe()`, or the record's provider is not registered.
 * - `ENVIRONMENT_CAPACITY`: host limits (`maxRunningEnvironments` or `maxTotalMemoryMiB`) prevented a start or timed out the wait queue, or
 *   a provider has no free network subnet for a new environment (no `capacity` detail).
 * - `ENVIRONMENT_NOT_FOUND`: referenced environment id does not exist.
 * - `ENVIRONMENT_LEASE_EXPIRED`: lease handle was released, expired, or invalidated by suspension, destruction, or disposal.
 * - `IMAGE_NOT_PINNED`: image reference is missing or lacks a cryptographic digest pin.
 * - `ENVIRONMENT_CONFLICT`: compare-and-swap on `revision` detected a concurrent modification.
 * - `ENVIRONMENT_INVALID_STATE`: requested lifecycle operation is not allowed in the environment's current state;
 *   a lease of an environment held suspended by a suspension hold fails with it until a human releases the hold.
 * - `ENVIRONMENT_PROVIDER_EXISTS`: duplicate provider registration for the same `kind`.
 * - `ENVIRONMENT_SNAPSHOT_NOT_FOUND`: referenced snapshot id does not exist or belongs to another environment.
 * - `ENVIRONMENT_UNSUPPORTED_OPERATION`: provider does not implement an optional operation (`snapshot` or `restore`).
 * - `ENVIRONMENT_INPUT_INVALID`: caller-supplied request, patch, owner, actor, holder, or volume is invalid.
 * - `ENVIRONMENT_CLOSED`: operation requested after the environment service disposed.
 * - `ENVIRONMENT_RESTORE_NOT_APPROVED`: no answerer allowed the snapshot restore (`approvalOutcome` names the outcome).
 * - `ENVIRONMENT_GUI_UNAVAILABLE`: the image declares no lazy services, or no process launcher serves the environment's connection.
 * - `ENVIRONMENT_GUI_FAILED`: a lazy service exited before it settled, so none keeps running.
 * - `ENVIRONMENT_INPUT_LEASED`: exclusive human input is draining or active on this environment;
 *   agent dispatches and competing exclusive requests fail closed.
 * - `ENVIRONMENT_INPUT_DRAIN_TIMEOUT`: in-flight agent operations did not finish draining before the drain timeout elapsed.
 */
export type EnvironmentErrorCode =
  | 'ENVIRONMENT_PROVIDER_UNAVAILABLE'
  | 'ENVIRONMENT_CAPACITY'
  | 'ENVIRONMENT_NOT_FOUND'
  | 'ENVIRONMENT_LEASE_EXPIRED'
  | 'IMAGE_NOT_PINNED'
  | 'ENVIRONMENT_CONFLICT'
  | 'ENVIRONMENT_INVALID_STATE'
  | 'ENVIRONMENT_PROVIDER_EXISTS'
  | 'ENVIRONMENT_SNAPSHOT_NOT_FOUND'
  | 'ENVIRONMENT_UNSUPPORTED_OPERATION'
  | 'ENVIRONMENT_INPUT_INVALID'
  | 'ENVIRONMENT_CLOSED'
  | 'ENVIRONMENT_RESTORE_NOT_APPROVED'
  | 'ENVIRONMENT_GUI_UNAVAILABLE'
  | 'ENVIRONMENT_GUI_FAILED'
  | 'ENVIRONMENT_INPUT_LEASED'
  | 'ENVIRONMENT_INPUT_DRAIN_TIMEOUT'

/** Recovery actions offered when a Session's target execution device or folder cannot be connected. */
export type EnvironmentRecoveryAction = 'retry' | 'choose-folder'

/** Structured diagnostic context attached to an {@link EnvironmentError}. */
export interface EnvironmentErrorOptions extends ErrorOptions {
  /** Target environment id, when the failure concerns one. */
  readonly environmentId?: EnvironmentId | undefined
  /** Target lease id, when the failure concerns one. */
  readonly leaseId?: EnvironmentLeaseId | undefined
  /** Target snapshot id, when the failure concerns one. */
  readonly snapshotId?: EnvironmentSnapshotId | undefined
  /** Provider kind involved in the failure, when applicable. */
  readonly provider?: EnvironmentProviderKind | undefined
  /** Current environment state that rejected the operation, when applicable. */
  readonly state?: EnvironmentState | undefined
  /** Expected revision supplied to a compare-and-swap write. */
  readonly expectedRevision?: number | undefined
  /** Stored revision observed during a compare-and-swap conflict. */
  readonly actualRevision?: number | undefined
  /** Probe results collected across every candidate provider during `resolve()`. */
  readonly probeResults?: readonly ProviderProbeOutcome[] | undefined
  /** Host limit detail for `ENVIRONMENT_CAPACITY`. */
  readonly capacity?: EnvironmentCapacityRefusal | undefined
  /** Outcome that refused a restore for `ENVIRONMENT_RESTORE_NOT_APPROVED`. */
  readonly approvalOutcome?: EnvironmentApprovalOutcome | undefined
  /** Egress posture no candidate provider could satisfy, for `ENVIRONMENT_PROVIDER_UNAVAILABLE` from `resolve()`. */
  readonly unsupportedPosture?: EgressPosture | undefined
  /** Exclusive input lease owner that rejected or timed out an input operation. */
  readonly inputLeaseOwner?: string | undefined
  /** Human-readable device label when connecting a Session's execution target failed. */
  readonly deviceLabel?: string | undefined
  /** Working folder path on the target device when connecting or validating failed. */
  readonly workspacePath?: string | undefined
  /** Whether retrying the turn once the target is reachable can recover without mutating the Session. */
  readonly retryable?: boolean | undefined
  /** Structured recovery actions available to the caller or UI (`'retry'`, `'choose-folder'`). */
  readonly actions?: readonly EnvironmentRecoveryAction[] | undefined
}

/** Structured failure raised by `ctx.environments` and environment providers. */
export class EnvironmentError extends HarnessError {
  declare readonly code: EnvironmentErrorCode
  /** Target environment id, or `undefined` when not scoped to one environment. */
  readonly environmentId: EnvironmentId | undefined
  /** Target lease id, or `undefined` when not scoped to one lease. */
  readonly leaseId: EnvironmentLeaseId | undefined
  /** Target snapshot id, or `undefined` when not scoped to one snapshot. */
  readonly snapshotId: EnvironmentSnapshotId | undefined
  /** Provider kind, or `undefined` when not scoped to one provider. */
  readonly provider: EnvironmentProviderKind | undefined
  /** Observed environment state, or `undefined` when not a state refusal. */
  readonly state: EnvironmentState | undefined
  /** Expected CAS revision, or `undefined` when not a CAS conflict. */
  readonly expectedRevision: number | undefined
  /** Actual stored CAS revision, or `undefined` when not a CAS conflict. */
  readonly actualRevision: number | undefined
  /** Probe outcomes collected during `resolve()`, or `undefined` for other errors. */
  readonly probeResults: readonly ProviderProbeOutcome[] | undefined
  /** Host limit detail, or `undefined` unless the failure is an `ENVIRONMENT_CAPACITY` refusal. */
  readonly capacity: EnvironmentCapacityRefusal | undefined
  /** Outcome that refused a restore, or `undefined` for other errors. */
  readonly approvalOutcome: EnvironmentApprovalOutcome | undefined
  /** Egress posture that a provider skipped for it could not satisfy, or `undefined` for other errors. */
  readonly unsupportedPosture: EgressPosture | undefined
  /** Exclusive input lease owner, or `undefined` for non-input-lease errors. */
  readonly inputLeaseOwner: string | undefined
  /** Human-readable target device label, or `undefined` when not scoped to a Session device connection. */
  readonly deviceLabel: string | undefined
  /** Target working folder path, or `undefined` when not scoped to a Session working folder. */
  readonly workspacePath: string | undefined
  /** Whether retrying the turn can recover once the device is reachable. */
  readonly retryable: boolean | undefined
  /** Recovery actions offered to the caller or UI, or `undefined` when none apply. */
  readonly actions: readonly EnvironmentRecoveryAction[] | undefined

  /**
   * @param message - actionable description of what failed.
   * @param code - stable failure code.
   * @param options - optional structured diagnostic fields and causal error.
   */
  constructor(message: string, code: EnvironmentErrorCode, options?: EnvironmentErrorOptions) {
    super(message, code, options)
    this.name = 'EnvironmentError'
    this.environmentId = options?.environmentId
    this.leaseId = options?.leaseId
    this.snapshotId = options?.snapshotId
    this.provider = options?.provider
    this.state = options?.state
    this.expectedRevision = options?.expectedRevision
    this.actualRevision = options?.actualRevision
    this.probeResults = options?.probeResults
    this.capacity = options?.capacity
    this.unsupportedPosture = options?.unsupportedPosture
    this.approvalOutcome = options?.approvalOutcome
    this.inputLeaseOwner = options?.inputLeaseOwner
    this.deviceLabel = options?.deviceLabel
    this.workspacePath = options?.workspacePath
    this.retryable = options?.retryable
    this.actions = options?.actions
  }
}
