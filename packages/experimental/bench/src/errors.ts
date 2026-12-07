/**
 * Typed structured errors raised by `ctx.bench`.
 * @module @moonweaveai/cantilune-experimental-bench/errors
 */

import { HarnessError } from '@moonweaveai/cantilune-llm'
import type { BenchRunId } from './ids.ts'

/**
 * Stable machine-routable failure codes of the benchmark runner.
 *
 * - `BENCH_SUITE_INVALID`: a suite or its task list does not satisfy the suite contract.
 * - `BENCH_SUITE_REGISTERED`: a suite with that id is already registered.
 * - `BENCH_SUITE_UNKNOWN`: no suite is registered under the requested id.
 * - `BENCH_OPTIONS_INVALID`: the call options are malformed.
 * - `BENCH_RUNNER_MISSING`: no task runner is registered, or one is registered already.
 * - `BENCH_EXEC_INVALID`: an exec request is malformed: an empty argv, a NUL byte, an unusable timeout, or oversized input.
 * - `BENCH_EXEC_UNAVAILABLE`: the environment cannot carry processes: it is the Host world, the environment's helper
 *   cannot open process streams (for example an image whose helper lacks the `stream-bridge` mode), or the remote-helper
 *   service is not mounted.
 * - `BENCH_EXEC_FAILED`: the helper could not run the process, or its connection failed.
 * - `BENCH_RUNNER_UNAVAILABLE`: the production runner cannot serve a suite: a Host service it needs is not mounted,
 *   or the suite's preset names overlay patches that a Host Session cannot apply.
 * - `BENCH_MODEL_INVALID`: the preset model is not `<provider>/<model>`.
 * - `BENCH_ARTIFACT_FAILED`: a Session log or declared file could not be kept.
 * - `BENCH_DATASET_INVALID`: a suite's local dataset is not configured, cannot be read, or does not match the loader's format.
 * - `BENCH_DATASET_HASH_MISMATCH`: a dataset release file's SHA-256 digest does not match the pinned expected digest.
 * - `BENCH_DATASET_LICENSE_UNCONFIRMED`: a dataset has an unverified or non-commercial license that the caller did not explicitly confirm.
 * - `BENCH_REQUIREMENT_MISSING`: a suite needs a prebuilt image, a GPU, or a hosted service
 *   that `suiteOptions` does not supply, or an option value is unusable.
 * - `BENCH_CAP_EXCEEDED`: the estimated cost exceeds the remaining cap; nothing was started.
 * - `BENCH_RUN_NOT_FOUND`: the run id names no stored run.
 * - `BENCH_RUN_INCOMPLETE`: the run did not complete, so it cannot be a baseline or be gated.
 * - `BENCH_BASELINE_MISSING`: the suite and model have no stored baseline.
 * - `BENCH_BASELINE_STALE`: the baseline ran another suite version, so its pass rate is not comparable.
 * - `BENCH_ENVIRONMENT_NOT_DESTROYED`: a task environment could not be destroyed; the run stopped.
 * - `BENCH_ABORTED`: the caller's signal or service disposal stopped the run.
 * - `BENCH_SETUP_FAILED`: the suite's setup script exited with an error or timed out in the task environment.
 * - `BENCH_AGENT_FAILED`: the Agent run ended without completing or did not bind to the task environment, or the headless run
 *   exited with an error or timed out.
 * - `BENCH_AGENT_OUTPUT_INVALID`: the headless run's JSON stream lacks a `session` or `final` event.
 * - `BENCH_TASK_TIMEOUT`: a task exceeded `taskTimeoutSeconds`; recorded on the task result.
 * - `BENCH_TASK_FAILED`: a task raised a failure without a code; recorded on the task result.
 * - `BENCH_CLOSED`: the service was disposed.
 * - `BENCH_TRACE_UNAVAILABLE`: trace grading needs the Session query service, which is not mounted.
 * - `BENCH_TRACE_READ_FAILED`: a Session log could not be read for trace grading.
 * - `BENCH_NEGATIVE_TRACES_INVALID`: a negative-trace export is not JSON or does not match its format.
 * - `BENCH_RUBRIC_INVALID`: rubric data is malformed.
 * - `BENCH_JUDGE_UNAVAILABLE`: a rubric grader ran without a judge from the service.
 * - `BENCH_JUDGE_UNREADABLE`: the judge's reply does not score the rubric's criteria.
 */
export type BenchErrorCode =
  | 'BENCH_SUITE_INVALID'
  | 'BENCH_SUITE_REGISTERED'
  | 'BENCH_SUITE_UNKNOWN'
  | 'BENCH_OPTIONS_INVALID'
  | 'BENCH_RUNNER_MISSING'
  | 'BENCH_EXEC_INVALID'
  | 'BENCH_EXEC_UNAVAILABLE'
  | 'BENCH_EXEC_FAILED'
  | 'BENCH_RUNNER_UNAVAILABLE'
  | 'BENCH_MODEL_INVALID'
  | 'BENCH_ARTIFACT_FAILED'
  | 'BENCH_DATASET_INVALID'
  | 'BENCH_DATASET_HASH_MISMATCH'
  | 'BENCH_DATASET_LICENSE_UNCONFIRMED'
  | 'BENCH_REQUIREMENT_MISSING'
  | 'BENCH_CAP_EXCEEDED'
  | 'BENCH_RUN_NOT_FOUND'
  | 'BENCH_RUN_INCOMPLETE'
  | 'BENCH_BASELINE_MISSING'
  | 'BENCH_BASELINE_STALE'
  | 'BENCH_ENVIRONMENT_NOT_DESTROYED'
  | 'BENCH_ABORTED'
  | 'BENCH_SETUP_FAILED'
  | 'BENCH_AGENT_FAILED'
  | 'BENCH_AGENT_OUTPUT_INVALID'
  | 'BENCH_TASK_TIMEOUT'
  | 'BENCH_TASK_FAILED'
  | 'BENCH_CLOSED'
  | 'BENCH_TRACE_UNAVAILABLE'
  | 'BENCH_TRACE_READ_FAILED'
  | 'BENCH_NEGATIVE_TRACES_INVALID'
  | 'BENCH_RUBRIC_INVALID'
  | 'BENCH_JUDGE_UNAVAILABLE'
  | 'BENCH_JUDGE_UNREADABLE'

/** Structured diagnostic fields attached to a {@link BenchError}. */
export interface BenchErrorOptions extends ErrorOptions {
  /** Run the failure concerns. */
  readonly runId?: BenchRunId | undefined
  /** Estimated cost in USD, on `BENCH_CAP_EXCEEDED`. */
  readonly estimateUsd?: number | undefined
  /** Remaining cap in USD, on `BENCH_CAP_EXCEEDED`. */
  readonly remainingUsd?: number | undefined
}

/** Structured failure raised by `ctx.bench`. Messages carry ids and amounts, never Host paths or credential values. */
export class BenchError extends HarnessError {
  declare readonly code: BenchErrorCode
  /** Run the failure concerns, or `undefined`. */
  readonly runId: BenchRunId | undefined
  /** Estimated cost in USD of the refused run, or `undefined` for other failures. */
  readonly estimateUsd: number | undefined
  /** Remaining cap in USD when the run was refused, or `undefined` for other failures. */
  readonly remainingUsd: number | undefined

  /**
   * @param message - actionable description that contains no Host paths or credential values.
   * @param code - stable failure code.
   * @param options - causal error and the structured fields of the failure.
   */
  constructor(message: string, code: BenchErrorCode, options?: BenchErrorOptions) {
    super(message, code, options)
    this.name = 'BenchError'
    this.runId = options?.runId
    this.estimateUsd = options?.estimateUsd
    this.remainingUsd = options?.remainingUsd
  }
}
