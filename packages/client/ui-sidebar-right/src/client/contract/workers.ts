/**
 * Cross-package CLI worker fleet service contract for summary and sidebar views.
 * @module @moonweaveai/orsus-client-ui-sidebar-right/client/contract/workers
 */
import type { ObservableSnapshot } from '@moonweaveai/orsus-client-store'

/** Lifecycle state of a scheduled CLI worker run. */
export type CliWorkerRunStatus = 'queued' | 'running' | 'paused' | 'completed' | 'failed' | 'cancelled'

/** Descriptor summary of one discovered or user-registered CLI agent. */
export interface CliWorkerAgent {
  /** Unique harness identifier. */
  readonly id: string
  /** Human-readable display label. */
  readonly displayName: string
  /** Whether the CLI binary is installed on the host. */
  readonly installed: boolean
  /** Whether the CLI agent is enabled for dispatch. */
  readonly enabled: boolean
}

/** Snapshot of one scheduled CLI worker run. */
export interface CliWorkerRun {
  /** Unique run identifier. */
  readonly runId: string
  /** Identifier of the CLI harness executing this run. */
  readonly harnessId: string
  /** Originating conversation key (`session:<sessionId>` when started from a Session). */
  readonly conversation?: string | undefined
  /** Short human-readable task summary. */
  readonly label: string
  /** Full task prompt sent to the CLI agent. */
  readonly prompt: string
  /** Current lifecycle status. */
  readonly status: CliWorkerRunStatus
  /** Creation timestamp in epoch milliseconds. */
  readonly createdAt: number
  /** Execution start timestamp in epoch milliseconds. */
  readonly startedAt?: number | undefined
  /** Settlement timestamp in epoch milliseconds. */
  readonly endedAt?: number | undefined
}

/** Pending interactive approval request raised by a CLI worker run. */
export interface CliWorkerApproval {
  /** Unique pending approval identifier. */
  readonly approvalId: string
  /** Run identifier awaiting a decision. */
  readonly runId: string
  /** Harness identifier awaiting a decision. */
  readonly harnessId: string
  /** Requested tool or command name. */
  readonly toolName: string
  /** Human-readable reason explaining the requested action. */
  readonly reason: string
}

/** Observable state snapshot of the CLI worker fleet. */
export interface CliWorkersSnapshot {
  /** Known CLI agent descriptors. */
  readonly agents: readonly CliWorkerAgent[]
  /** Tracked CLI worker runs ordered newest-first. */
  readonly runs: readonly CliWorkerRun[]
  /** Pending approval prompts awaiting user decision. */
  readonly approvals: readonly CliWorkerApproval[]
  /** Run identifiers explicitly pinned by the user. */
  readonly kept: readonly string[]
  /** Finished run identifiers dismissed from summary views. */
  readonly cleared: readonly string[]
  /** True while probing installed CLI agents on the host. */
  readonly checking: boolean
  /** Optional localized error key or message when a fleet request failed. */
  readonly error?: string | undefined
}

/** Cordis service face exposing live CLI worker state and user actions. */
export interface CliWorkersService {
  /** Reactive snapshot of agents, runs, approvals, and pin/clear state. */
  readonly state: ObservableSnapshot<CliWorkersSnapshot>
  /**
   * Open the worker transcript tab in the right sidebar.
   * @param runId - target worker run identifier.
   */
  openWorker(runId: string): void
  /**
   * Request cancellation of a running or queued worker.
   * @param runId - target worker run identifier.
   * @returns whether the host accepted the stop request.
   */
  stop(runId: string): Promise<boolean>
  /**
   * Pin or unpin a worker run so clearing finished items preserves it.
   * @param runId - target worker run identifier.
   * @param kept - whether to keep the worker pinned.
   */
  keep(runId: string, kept: boolean): void
  /**
   * Dismiss finished, unpinned worker runs from the active summary list.
   * @param runIds - finished worker run identifiers to clear.
   */
  clearFinished(runIds: readonly string[]): void
  /** Dismiss the current fleet action failure notice. */
  dismissError(): void
}
