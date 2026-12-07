/**
 * Public types of the benchmark runner: suites, the task runner and exec ports, stored records, the regression
 * gate, the JSON export, and the `ctx.bench` service.
 * @module @moonweaveai/cantilune-experimental-bench/types
 */

import type { EnvironmentLease, EnvironmentRecord } from '@moonweaveai/cantilune-experimental-environment'
import type { BenchRunId } from './ids.ts'
import type { BenchTraceReport } from './traces/report.ts'

/** One task a suite loads. */
export interface BenchTask {
  /** Task id, unique within the suite; non-empty, with no whitespace and no `|`. */
  readonly id: string
  /** Instruction handed to the agent. */
  readonly prompt: string
  /** Suite-owned data the grader reads, such as an expected answer or a test selector. */
  readonly data?: Readonly<Record<string, string>> | undefined
}

/** The agent a suite runs its tasks with. */
export interface AgentPreset {
  /** Preset id recorded with the run. */
  readonly id: string
  /** Model id the preset runs on; a call may replace it to measure another model. */
  readonly model: string
  /** Version of the domain pack or harness composition under measurement; a call may replace it. */
  readonly packVersion: string
  /** Profile overlay files, relative to the task workspace, that compose the preset. */
  readonly patches: readonly string[]
}

/** What `loadTasks` receives. */
export interface TaskLoadRequest {
  /** Most tasks the run will execute; a loader may stop reading once it has this many. */
  readonly limit: number | undefined
  /** Absolute Host directory configured for the suite in the plugin's `datasets`; absent when none is configured. */
  readonly dataset?: string | undefined
  /** Aborts the load. */
  readonly signal: AbortSignal
}

/** Program, arguments, and limits of one process inside a task environment. */
export interface ExecRequest {
  /** Program and arguments, run without a shell. */
  readonly argv: readonly [string, ...string[]]
  /** Working directory in the environment; absent uses the workspace path. */
  readonly cwd?: string | undefined
  /** Text written to standard input, then closed. */
  readonly stdin?: string | undefined
  /** Environment entries added to the environment's own; absent adds none. */
  readonly env?: Readonly<Record<string, string>> | undefined
  /** Milliseconds before the process is terminated. */
  readonly timeoutMs: number
}

/** Outcome of one process. */
export interface ExecResult {
  /** Exit code; `null` when a signal ended the process. */
  readonly exitCode: number | null
  /** Standard output, bounded by the exec port. */
  readonly stdout: string
  /** Standard error, bounded by the exec port. */
  readonly stderr: string
  /** Whether the timeout ended the process. */
  readonly timedOut: boolean
  /** Whether either stream exceeded the output bound, so `stdout` or `stderr` hold only its retained tail. */
  readonly truncated: boolean
}

/** Runs processes inside a leased environment. */
export interface ExecPort {
  /**
   * Run one process to completion.
   * @param lease - lease whose environment runs the process.
   * @param request - program, directory, input, and timeout.
   * @param signal - terminates the process when aborted.
   * @returns exit facts and output.
   * @throws BenchError `BENCH_EXEC_INVALID`, `BENCH_EXEC_UNAVAILABLE`, `BENCH_EXEC_FAILED`, or `BENCH_ABORTED`.
   */
  exec(lease: EnvironmentLease, request: ExecRequest, signal: AbortSignal): Promise<ExecResult>
  /**
   * Release what the port holds for a lease; the service calls it before it ends the lease's environment.
   * @param lease - lease whose processes and connection registration are released.
   * @returns resolution once nothing remains for the lease; absent when the port holds nothing per lease.
   */
  release?(lease: EnvironmentLease): Promise<void>
}

/** What a runner and a grader receive for one task. */
export interface TaskContext {
  /** Run executing the task. */
  readonly runId: BenchRunId
  /** Task being executed. */
  readonly task: BenchTask
  /** Preset with the model and pack version of this run. */
  readonly preset: AgentPreset
  /** Environment record observed when the lease was granted. */
  readonly environment: EnvironmentRecord
  /** Lease on the fresh environment; the service releases and destroys it after grading. */
  readonly lease: EnvironmentLease
  /** Absolute POSIX path where the task workspace volume is mounted. */
  readonly workspacePath: string
  /** Aborts on the task timeout, caller cancellation, or service disposal; work must stop when it aborts. */
  readonly signal: AbortSignal
  /**
   * Run one process in the task environment through the configured exec port.
   * @param request - program, directory, input, and timeout.
   * @returns exit facts and output.
   */
  exec(request: ExecRequest): Promise<ExecResult>
}

/** Tokens and cost one task used. */
export interface TaskUsage {
  /** Input tokens, including cached input. */
  readonly inputTokens: number
  /** Output tokens, including reasoning. */
  readonly outputTokens: number
  /** Cost in USD. */
  readonly costUsd: number
}

/** One kept file of a task, such as the recorded Session. */
export interface BenchArtifact {
  /** Short label, such as `session`. */
  readonly label: string
  /** Where the artifact is kept; relative to the artifact store, never a Host path. */
  readonly locator: string
}

/** What the runner returns for one task. */
export interface TaskTranscript {
  /** Id of the recorded Session the headless run produced. */
  readonly sessionId: string
  /** The agent's final answer. */
  readonly answer: string
  /** Tokens and cost the run used. */
  readonly usage: TaskUsage
  /** Files the runner kept outside the environment, which is destroyed afterwards. */
  readonly artifacts: readonly BenchArtifact[]
}

/** One task the runner executes. */
export interface TaskRunRequest {
  /** Task, preset, and the fresh environment. */
  readonly context: TaskContext
  /** Suite id and version. */
  readonly suite: { readonly id: string; readonly version: string }
  /** The suite's setup script; empty when the suite has none. */
  readonly setup: string
  /** The suite's declared artifact paths; empty when it declares none. */
  readonly artifacts: readonly string[]
}

/** Runs one task of a suite with an Agent that works in the task's fresh environment. */
export interface TaskRunner {
  /**
   * Run the setup script, then the agent, and keep the recorded Session.
   * @param request - the task context, suite identity, and setup script.
   * @returns the transcript the grader reads.
   */
  run(request: TaskRunRequest): Promise<TaskTranscript>
  /**
   * Refuse a suite this runner cannot run, before a run starts and before any environment exists.
   * @param suite - the suite about to run.
   * @throws BenchError `BENCH_RUNNER_UNAVAILABLE` when the runner or the suite's preset cannot be served.
   */
  check?(suite: BenchSuite): void
}

/** One question a grader puts to a judge model. */
export interface JudgeRequest {
  /** Short id of the question, unique within the task; it names the judge run's recorded Session. */
  readonly id: string
  /** The complete message the judge receives. */
  readonly prompt: string
}

/**
 * Runs a judge model call as a task of the registered runner inside the graded task's environment; its cost and kept
 * Session count toward the task.
 */
export type TaskJudge = (request: JudgeRequest) => Promise<TaskTranscript>

/** What a grader receives. */
export interface GradeInput {
  /** Task, preset, and environment; the grader may run processes in the environment. */
  readonly context: TaskContext
  /** The runner's transcript. */
  readonly transcript: TaskTranscript
  /** Judge model access through the registered runner; the service supplies it to every grader. */
  readonly judge?: TaskJudge | undefined
}

/** A grader's verdict on one task. */
export interface Grade {
  /** Whether the task passed. */
  readonly passed: boolean
  /** Score from 0 to 1; a partial score never makes a failed task pass. */
  readonly score: number
}

/** One benchmark suite, normally the default export of a subpath module. */
export interface BenchSuite {
  /** Suite id, lowercase kebab-case. */
  readonly id: string
  /** Version of the task set and grader; a change makes results incomparable with earlier ones. */
  readonly version: string
  /** Digest-pinned environment image every task starts from. */
  readonly image: string
  /** Shell script run in the environment before the agent; empty for none. */
  readonly setup: string
  /**
   * Files the runner copies out of the environment before it is destroyed, each an absolute POSIX path or a path
   * relative to the task workspace; a file that does not exist is not kept. Absent keeps none.
   */
  readonly artifacts?: readonly string[] | undefined
  /** Agent the suite runs its tasks with. */
  readonly preset: AgentPreset
  /**
   * Load the tasks.
   * @param request - task limit and cancellation.
   * @returns the tasks, unique by id.
   */
  loadTasks(request: TaskLoadRequest): Promise<readonly BenchTask[]>
  /**
   * Grade one finished task.
   * @param input - the context and the transcript.
   * @returns the verdict.
   */
  grade(input: GradeInput): Promise<Grade>
  /**
   * Estimate the cost of a run before it starts.
   * @param tasks - the tasks the run will execute.
   * @param preset - the preset with the run's model and pack version.
   * @returns an upper-bound estimate in USD, finite and not negative.
   */
  estimateCostUsd(tasks: readonly BenchTask[], preset: AgentPreset): number
}

/** Final state of one run. */
export type BenchRunStatus = 'running' | 'complete' | 'capped' | 'failed' | 'cancelled' | 'interrupted'

/** Stored summary of one run. */
export interface BenchRunRecord {
  /** Run id. */
  readonly id: BenchRunId
  /** Suite id. */
  readonly suite: string
  /** Suite version at the time of the run. */
  readonly suiteVersion: string
  /** Preset id. */
  readonly preset: string
  /** Model the tasks ran on. */
  readonly model: string
  /** Pack version under measurement. */
  readonly packVersion: string
  /**
   * `running` until the run ends; `capped` when actual spend reached the cap before every task ran; `interrupted` when
   * the process stopped mid-run.
   */
  readonly status: BenchRunStatus
  /** Epoch milliseconds when the run started. */
  readonly startedAt: number
  /** Epoch milliseconds when the run ended; absent while running. */
  readonly finishedAt?: number | undefined
  /** Tasks the run set out to execute. */
  readonly taskCount: number
  /** Tasks executed so far. */
  readonly executed: number
  /** Executed tasks that passed. */
  readonly passed: number
  /** Passed divided by executed; 0 before the first task. */
  readonly passRate: number
  /** Sum of task costs in USD. */
  readonly costUsd: number
  /** Estimated cost in USD when the run started. */
  readonly estimateUsd: number
  /** Sum of task durations in milliseconds. */
  readonly durationMs: number
}

/** Outcome of one task. */
export type BenchResultStatus = 'passed' | 'failed' | 'error'

/** Stored result of one task of one run. */
export interface BenchResultRecord {
  /** Run that executed the task. */
  readonly runId: BenchRunId
  /** Task id. */
  readonly taskId: string
  /** Suite id. */
  readonly suite: string
  /** Model the task ran on. */
  readonly model: string
  /** Pack version under measurement. */
  readonly packVersion: string
  /** `error` when the runner, the grader, or the environment failed; an errored task counts as not passed. */
  readonly status: BenchResultStatus
  /** Score from 0 to 1; 0 on `error`. */
  readonly score: number
  /** Cost in USD; 0 when the task failed before reporting usage. */
  readonly costUsd: number
  /** Input tokens. */
  readonly inputTokens: number
  /** Output tokens. */
  readonly outputTokens: number
  /** Milliseconds from provisioning to destruction. */
  readonly durationMs: number
  /** Epoch milliseconds when the task started. */
  readonly startedAt: number
  /** Epoch milliseconds when the task ended. */
  readonly finishedAt: number
  /** Recorded Session of the task; absent when the runner failed first. */
  readonly sessionId?: string | undefined
  /** Kept artifacts. */
  readonly artifacts: readonly BenchArtifact[]
  /** Failure code on `error`. */
  readonly errorCode?: string | undefined
}

/** Stored baseline pointer of one suite and model. */
export interface BenchBaselineRecord {
  /** Suite id. */
  readonly suite: string
  /** Model id. */
  readonly model: string
  /** Complete run the gate compares against. */
  readonly runId: BenchRunId
  /** Epoch milliseconds when the baseline was set. */
  readonly setAt: number
}

/** Options of {@link BenchService.estimate} and {@link BenchService.run}. */
export interface BenchRunOptions {
  /** Registered suite id. */
  readonly suite: string
  /** Model to measure; absent uses the suite preset's model. */
  readonly model?: string | undefined
  /** Pack version to measure; absent uses the suite preset's pack version. */
  readonly packVersion?: string | undefined
  /** Run at most this many tasks; a positive integer, absent runs every task. */
  readonly taskLimit?: number | undefined
  /** Cancels the run; the environment of a running task is destroyed first. */
  readonly signal?: AbortSignal | undefined
}

/** Cost estimate of a run against the remaining cap. */
export interface BenchEstimate {
  /** Suite id. */
  readonly suite: string
  /** Tasks the run would execute. */
  readonly taskCount: number
  /** Estimated cost in USD. */
  readonly estimateUsd: number
  /** Configured cap in USD. */
  readonly capUsd: number
  /** Cost in USD of task results finished inside the cap window. */
  readonly spentUsd: number
  /** Cap minus spend, never below 0. */
  readonly remainingUsd: number
  /** Whether the estimate fits the remaining cap. */
  readonly withinCap: boolean
}

/** Regression gate verdict. */
export interface BenchGateResult {
  /** Run under test. */
  readonly runId: BenchRunId
  /** Baseline run it was compared with. */
  readonly baselineRunId: BenchRunId
  /** Suite id. */
  readonly suite: string
  /** Model id. */
  readonly model: string
  /** Pass rate of the run. */
  readonly passRate: number
  /** Pass rate of the baseline. */
  readonly baselinePassRate: number
  /** Baseline pass rate minus run pass rate; negative when the run improved. */
  readonly drop: number
  /** Largest accepted drop. */
  readonly tolerance: number
  /** Whether the drop is within the tolerance. */
  readonly passed: boolean
  /** Tasks that passed in the baseline and did not pass in the run. */
  readonly regressedTasks: readonly string[]
}

/** Filter of {@link BenchService.listRuns} and {@link BenchService.export}. */
export interface BenchRunFilter {
  /** Only runs of this suite. */
  readonly suite?: string | undefined
  /** Only runs on this model. */
  readonly model?: string | undefined
  /** Only runs of this pack version. */
  readonly packVersion?: string | undefined
}

/** JSON export for dashboards. */
export interface BenchExport {
  /** Constant format marker. */
  readonly format: 'dsh-bench-export'
  /** Export format version. */
  readonly version: 1
  /** Epoch milliseconds when the export was made. */
  readonly exportedAt: number
  /** Runs in start order, each with its results ordered by task id. */
  readonly runs: readonly { readonly run: BenchRunRecord; readonly results: readonly BenchResultRecord[] }[]
}

/** Service mounted on `ctx.bench`. */
export interface BenchService {
  /**
   * Register a suite.
   * @param suite - suite to run; its fields are validated now.
   * @returns the disposer that removes the registration.
   * @throws BenchError `BENCH_SUITE_INVALID` or `BENCH_SUITE_REGISTERED`.
   */
  register(suite: BenchSuite): () => void
  /**
   * Register the task runner; one runner serves every suite.
   * @param runner - runner that executes tasks in their environments.
   * @returns the disposer that removes the registration.
   * @throws BenchError `BENCH_RUNNER_MISSING` when a runner is registered already.
   */
  registerRunner(runner: TaskRunner): () => void
  /**
   * List registered suites.
   * @returns suite ids in registration order.
   */
  suites(): readonly string[]
  /**
   * Estimate a run and compare it with the remaining cap; starts nothing.
   * @param options - suite, model, pack version, and task limit.
   * @returns the estimate and the cap arithmetic.
   * @throws BenchError `BENCH_SUITE_UNKNOWN`, `BENCH_OPTIONS_INVALID`, or `BENCH_SUITE_INVALID`.
   */
  estimate(options: BenchRunOptions): Promise<BenchEstimate>
  /**
   * Run a suite: refuse when the estimate exceeds the remaining cap, then run each task in a fresh ephemeral
   * environment, grade it, and store the result. A task failure is a stored `error` result and the run continues;
   * an environment that cannot be destroyed stops the run.
   * @param options - suite, model, pack version, task limit, and cancellation.
   * @returns the finished run record, `capped` when actual spend reached the cap before every task ran.
   * @throws BenchError `BENCH_CAP_EXCEEDED`, `BENCH_RUNNER_MISSING`, `BENCH_SUITE_UNKNOWN`, `BENCH_OPTIONS_INVALID`,
   *   `BENCH_SUITE_INVALID`, `BENCH_ENVIRONMENT_NOT_DESTROYED`, `BENCH_ABORTED`, or `BENCH_CLOSED`.
   * @throws EnvironmentError when an environment cannot be provisioned on a platform failure the run cannot survive.
   */
  run(options: BenchRunOptions): Promise<BenchRunRecord>
  /**
   * Read one run.
   * @param id - run id.
   * @returns the record, or `undefined` when none is stored.
   */
  getRun(id: BenchRunId): BenchRunRecord | undefined
  /**
   * List runs.
   * @param filter - optional suite, model, and pack version.
   * @returns matching runs in start order.
   */
  listRuns(filter?: BenchRunFilter): readonly BenchRunRecord[]
  /**
   * List the task results of a run.
   * @param runId - run id.
   * @returns results ordered by task id; empty when the run has none.
   */
  results(runId: BenchRunId): readonly BenchResultRecord[]
  /**
   * Make a complete run the baseline of its suite and model.
   * @param runId - run to adopt.
   * @returns the stored baseline.
   * @throws BenchError `BENCH_RUN_NOT_FOUND` or `BENCH_RUN_INCOMPLETE`.
   */
  setBaseline(runId: BenchRunId): Promise<BenchBaselineRecord>
  /**
   * Read the baseline of a suite and model.
   * @param suite - suite id.
   * @param model - model id.
   * @returns the baseline, or `undefined`.
   */
  baseline(suite: string, model: string): BenchBaselineRecord | undefined
  /**
   * Compare a complete run with the stored baseline of its suite and model.
   * @param runId - run under test.
   * @returns the verdict; `passed` is false when the pass rate dropped by more than `regressionTolerance`.
   * @throws BenchError `BENCH_RUN_NOT_FOUND`, `BENCH_RUN_INCOMPLETE`, or `BENCH_BASELINE_MISSING`.
   */
  gate(runId: BenchRunId): BenchGateResult
  /**
   * Export runs and their results for dashboards.
   * @param filter - optional suite, model, and pack version.
   * @returns a JSON-serializable document.
   */
  export(filter?: BenchRunFilter): BenchExport
  /**
   * Grade the recorded Sessions of a run with the deterministic trace graders and attach the findings.
   * @param runId - run whose task Sessions are graded.
   * @returns findings per task, counts per grader, and the findings as negative traces.
   * @throws BenchError `BENCH_RUN_NOT_FOUND` or `BENCH_TRACE_UNAVAILABLE`.
   */
  traceReport(runId: BenchRunId): Promise<BenchTraceReport>
}
