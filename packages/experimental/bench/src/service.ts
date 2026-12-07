/**
 * `ctx.bench`: suite registry, cost-capped runner over ephemeral environments, result store, baseline gate, and
 * JSON export.
 * @module @moonweaveai/cantilune-experimental-bench/service
 */

import {
  isDigestPinnedImageRef,
  openEphemeral,
  type EnvironmentRequest,
  type EnvironmentService,
  type EphemeralEnvironment,
} from '@moonweaveai/cantilune-experimental-environment'
import { HarnessError } from '@moonweaveai/cantilune-llm'
import { deadline, timeoutOf } from '@moonweaveai/cantilune-timeout'
import type { Clock } from '@moonweaveai/cantilune-util-time'
import { randomUUID } from '@moonweaveai/cantilune-util-crypto'
import { z } from 'zod'
import { BenchError } from './errors.ts'
import { BenchRunId, benchBaselineKey, benchResultKey } from './ids.ts'
import type { BenchResultDomain, BenchRunDomain } from './schema.ts'
import type { BenchSettings } from './settings.ts'
import { reportRunTraces, type BenchTraceReport, type TraceReportInputs } from './traces/report.ts'
import type {
  AgentPreset,
  BenchBaselineRecord,
  BenchEstimate,
  BenchExport,
  BenchGateResult,
  BenchResultRecord,
  BenchRunFilter,
  BenchRunOptions,
  BenchRunRecord,
  BenchRunStatus,
  BenchService,
  BenchSuite,
  BenchTask,
  ExecPort,
  Grade,
  TaskContext,
  TaskJudge,
  TaskRunner,
  TaskTranscript,
} from './types.ts'

/** The environment operations the runner uses. */
export type BenchEnvironments = Pick<EnvironmentService, 'resolve' | 'provision' | 'lease' | 'destroy'>

/** Same-process dependencies of {@link BenchServiceImpl}. */
export interface BenchServiceOptions {
  /** Opened `bench_run` domain; the caller closes it after {@link BenchServiceImpl.dispose}. */
  readonly runs: BenchRunDomain
  /** Opened `bench_result` domain; the caller closes it after {@link BenchServiceImpl.dispose}. */
  readonly results: BenchResultDomain
  /** Environment service that provisions each task's environment. */
  readonly environments: BenchEnvironments
  /** Validated settings. */
  readonly settings: BenchSettings
  /** Clock stamping runs, results, baselines, and the cap window. */
  readonly clock: Clock
  /** Process runner behind `TaskContext.exec`. */
  readonly exec: ExecPort
  /** Run id minter; defaults to a random UUID. */
  readonly newRunId?: (() => BenchRunId) | undefined
  /**
   * Resolves what trace grading reads when `traceReport` is called.
   * @throws BenchError `BENCH_TRACE_UNAVAILABLE` when a needed service is not mounted.
   */
  readonly traces: () => Omit<TraceReportInputs, 'now'>
}

const SUITE_ID_PATTERN = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/
const TASK_ID_PATTERN = /^[^\s|]+$/
const TASK_TIMEOUT_CODE = 'BENCH_TASK_TIMEOUT'
/** Rounding of pass-rate arithmetic so a drop of exactly the tolerance is accepted. */
const RATE_EPSILON = 1e-9

function invalidSuite(suite: string, message: string): BenchError {
  return new BenchError(`Suite ${suite} is invalid: ${message}`, 'BENCH_SUITE_INVALID')
}

function invalidOptions(message: string): BenchError {
  return new BenchError(message, 'BENCH_OPTIONS_INVALID')
}

function nonEmpty(value: unknown): boolean {
  return typeof value === 'string' && value.trim().length > 0
}

function checkSuite(suite: BenchSuite): void {
  const label = typeof suite.id === 'string' ? suite.id : '(unnamed)'
  if (typeof suite.id !== 'string' || !SUITE_ID_PATTERN.test(suite.id)) throw invalidSuite(label, 'id must be lowercase kebab-case.')
  if (!nonEmpty(suite.version)) throw invalidSuite(label, 'version must be a non-empty string.')
  if (typeof suite.image !== 'string' || !isDigestPinnedImageRef(suite.image)) throw invalidSuite(label, 'image must be pinned by digest.')
  if (typeof suite.setup !== 'string') throw invalidSuite(label, 'setup must be a string; use an empty string for none.')
  const { preset } = suite
  if (!nonEmpty(preset.id) || !nonEmpty(preset.model) || !nonEmpty(preset.packVersion)) {
    throw invalidSuite(label, 'preset needs a non-empty id, model, and packVersion.')
  }
  if (!Array.isArray(preset.patches) || preset.patches.some(patch => !nonEmpty(patch))) {
    throw invalidSuite(label, 'preset.patches must list non-empty strings.')
  }
  const declared: unknown = suite.artifacts
  if (declared !== undefined && (!Array.isArray(declared) || declared.some((path: unknown) => !nonEmpty(path) || String(path).includes('\0')))) {
    throw invalidSuite(label, 'artifacts must list non-empty paths.')
  }
  for (const method of ['loadTasks', 'grade', 'estimateCostUsd'] as const) {
    if (typeof suite[method] !== 'function') throw invalidSuite(label, `${method} must be a function.`)
  }
}

const taskSchema: z.ZodType<BenchTask> = z.object({
  id: z.string().regex(TASK_ID_PATTERN),
  prompt: z.string().refine(nonEmpty),
  data: z.record(z.string(), z.string()).optional(),
})

function checkTasks(suite: string, loaded: unknown, limit: number | undefined): readonly BenchTask[] {
  const parsed = z.array(taskSchema).safeParse(loaded)
  if (!parsed.success) {
    const where = parsed.error.issues.slice(0, 1).map(issue => issue.path.map(String).join('.')).join('')
    throw invalidSuite(suite, `loadTasks must resolve to tasks with an id (no whitespace, no "|") and a prompt; first problem at "${where}".`)
  }
  const tasks = limit === undefined ? parsed.data : parsed.data.slice(0, limit)
  if (tasks.length === 0) throw invalidSuite(suite, 'loadTasks returned no tasks.')
  const seen = new Set<string>()
  for (const task of tasks) {
    if (seen.has(task.id)) throw invalidSuite(suite, `task id "${task.id}" is repeated.`)
    seen.add(task.id)
  }
  return tasks
}

function byTaskId(a: BenchResultRecord, b: BenchResultRecord): number {
  return a.taskId < b.taskId ? -1 : 1
}

function byStart(a: BenchRunRecord, b: BenchRunRecord): number {
  return a.startedAt - b.startedAt || (a.id < b.id ? -1 : 1)
}

function matches(run: BenchRunRecord, filter: BenchRunFilter | undefined): boolean {
  return (filter?.suite === undefined || run.suite === filter.suite)
    && (filter?.model === undefined || run.model === filter.model)
    && (filter?.packVersion === undefined || run.packVersion === filter.packVersion)
}

function failureCode(error: unknown): string {
  return error instanceof HarnessError ? error.code : 'BENCH_TASK_FAILED'
}

/** What one task produced. */
type TaskOutcome =
  | { readonly kind: 'result'; readonly result: BenchResultRecord; readonly destroyFailure: unknown }
  | { readonly kind: 'open-failed'; readonly error: unknown }
  | { readonly kind: 'aborted'; readonly destroyFailure: unknown }

/** One prepared run: validated suite, effective preset, tasks, and estimate. */
interface Prepared {
  readonly suite: BenchSuite
  readonly preset: AgentPreset
  readonly tasks: readonly BenchTask[]
  readonly estimateUsd: number
}

/** Cost and tokens of a task: the agent run plus every judge run that grading made. */
function spent(transcript: TaskTranscript | undefined, judged: readonly TaskTranscript[]): Pick<BenchResultRecord, 'costUsd' | 'inputTokens' | 'outputTokens'> {
  const runs = [...transcript === undefined ? [] : [transcript], ...judged]
  return {
    costUsd: runs.reduce((sum, run) => sum + run.usage.costUsd, 0),
    inputTokens: runs.reduce((sum, run) => sum + run.usage.inputTokens, 0),
    outputTokens: runs.reduce((sum, run) => sum + run.usage.outputTokens, 0),
  }
}

/** Service implementation behind `ctx.bench`. */
export class BenchServiceImpl implements BenchService {
  private readonly suiteMap = new Map<string, BenchSuite>()
  private runner: TaskRunner | undefined
  private readonly disposal = new AbortController()
  private readonly inFlight = new Set<Promise<unknown>>()
  private readonly newRunId: () => BenchRunId

  /**
   * @param options - domains, environments, settings, clock, exec port, and run id minter.
   */
  constructor(private readonly options: BenchServiceOptions) {
    this.newRunId = options.newRunId ?? (() => BenchRunId(`bench-${randomUUID()}`))
  }

  register(suite: BenchSuite): () => void {
    checkSuite(suite)
    if (this.suiteMap.has(suite.id)) throw new BenchError(`Suite ${suite.id} is already registered.`, 'BENCH_SUITE_REGISTERED')
    this.suiteMap.set(suite.id, suite)
    return () => {
      if (this.suiteMap.get(suite.id) === suite) this.suiteMap.delete(suite.id)
    }
  }

  registerRunner(runner: TaskRunner): () => void {
    if (this.runner !== undefined) throw new BenchError('A task runner is already registered.', 'BENCH_RUNNER_MISSING')
    this.runner = runner
    return () => {
      if (this.runner === runner) this.runner = undefined
    }
  }

  suites(): readonly string[] {
    return [...this.suiteMap.keys()]
  }

  async estimate(options: BenchRunOptions): Promise<BenchEstimate> {
    this.assertOpen()
    const signal = this.signalOf(options)
    const prepared = await this.prepare(options, signal)
    return this.compare(prepared)
  }

  async run(options: BenchRunOptions): Promise<BenchRunRecord> {
    this.assertOpen()
    const execution = this.execute(options)
    this.inFlight.add(execution)
    try {
      return await execution
    } finally {
      this.inFlight.delete(execution)
    }
  }

  getRun(id: BenchRunId): BenchRunRecord | undefined {
    return this.options.runs.table('bench_runs').get(id)
  }

  listRuns(filter?: BenchRunFilter): readonly BenchRunRecord[] {
    return [...this.options.runs.table('bench_runs').entries()].map(([, run]) => run).filter(run => matches(run, filter)).sort(byStart)
  }

  results(runId: BenchRunId): readonly BenchResultRecord[] {
    return [...this.options.results.table('bench_results').entries()].map(([, result]) => result).filter(result => result.runId === runId).sort(byTaskId)
  }

  async setBaseline(runId: BenchRunId): Promise<BenchBaselineRecord> {
    this.assertOpen()
    const run = this.requireComplete(runId)
    const record: BenchBaselineRecord = { suite: run.suite, model: run.model, runId, setAt: this.options.clock.now().getTime() }
    await this.options.runs.table('bench_baselines').put(benchBaselineKey(run.suite, run.model), record)
    return record
  }

  baseline(suite: string, model: string): BenchBaselineRecord | undefined {
    return this.options.runs.table('bench_baselines').get(benchBaselineKey(suite, model))
  }

  gate(runId: BenchRunId): BenchGateResult {
    const run = this.requireComplete(runId)
    const stored = this.baseline(run.suite, run.model)
    if (stored === undefined) {
      throw new BenchError(`Suite ${run.suite} has no stored baseline for model ${run.model}.`, 'BENCH_BASELINE_MISSING', { runId })
    }
    const baseline = this.requireComplete(stored.runId)
    if (baseline.suiteVersion !== run.suiteVersion) {
      throw new BenchError(
        `The baseline ran suite version ${baseline.suiteVersion} and run ${runId} ran ${run.suiteVersion}; set a new baseline.`,
        'BENCH_BASELINE_STALE',
        { runId },
      )
    }
    const baselineResults = new Map(this.results(baseline.id).map(result => [result.taskId, result]))
    const regressedTasks = this.results(runId)
      .filter(result => result.status !== 'passed' && baselineResults.get(result.taskId)?.status === 'passed')
      .map(result => result.taskId)
    const drop = Math.round((baseline.passRate - run.passRate) / RATE_EPSILON) * RATE_EPSILON
    const { regressionTolerance } = this.options.settings
    return {
      runId,
      baselineRunId: baseline.id,
      suite: run.suite,
      model: run.model,
      passRate: run.passRate,
      baselinePassRate: baseline.passRate,
      drop,
      tolerance: regressionTolerance,
      passed: drop <= regressionTolerance + RATE_EPSILON,
      regressedTasks,
    }
  }

  export(filter?: BenchRunFilter): BenchExport {
    return {
      format: 'dsh-bench-export',
      version: 1,
      exportedAt: this.options.clock.now().getTime(),
      runs: this.listRuns(filter).map(run => ({ run, results: this.results(run.id) })),
    }
  }

  async traceReport(runId: BenchRunId): Promise<BenchTraceReport> {
    this.assertOpen()
    const run = this.getRun(runId)
    if (run === undefined) throw new BenchError(`Run ${runId} is not stored.`, 'BENCH_RUN_NOT_FOUND', { runId })
    return reportRunTraces(run, this.results(runId), { ...this.options.traces(), now: this.options.clock.now().getTime() })
  }

  /**
   * Mark runs a previous process left `running` as `interrupted`, with counters recomputed from their stored results.
   * @returns resolution once every stale run is updated.
   */
  async recoverInterrupted(): Promise<void> {
    const finishedAt = this.options.clock.now().getTime()
    for (const run of this.listRuns()) {
      if (run.status !== 'running') continue
      await this.store({ ...this.tally(run, this.results(run.id)), status: 'interrupted', finishedAt })
    }
  }

  /**
   * Abort running runs, wait until each has destroyed its environment, and refuse later calls.
   * @returns resolution once no run is active.
   */
  async dispose(): Promise<void> {
    this.disposal.abort(new BenchError('The benchmark runner was closed during the run.', 'BENCH_CLOSED'))
    await Promise.allSettled([...this.inFlight])
  }

  private assertOpen(): void {
    if (this.disposal.signal.aborted) throw new BenchError('The benchmark runner is closed.', 'BENCH_CLOSED')
  }

  private signalOf(options: BenchRunOptions): AbortSignal {
    return options.signal === undefined ? this.disposal.signal : AbortSignal.any([options.signal, this.disposal.signal])
  }

  private requireComplete(runId: BenchRunId): BenchRunRecord {
    const run = this.getRun(runId)
    if (run === undefined) throw new BenchError(`Run ${runId} is not stored.`, 'BENCH_RUN_NOT_FOUND', { runId })
    if (run.status !== 'complete') {
      throw new BenchError(`Run ${runId} ended as ${run.status}; only a complete run can be a baseline or be gated.`, 'BENCH_RUN_INCOMPLETE', { runId })
    }
    return run
  }

  private async prepare(options: BenchRunOptions, signal: AbortSignal): Promise<Prepared> {
    const { suite: id, model, packVersion, taskLimit } = options
    const suite = this.suiteMap.get(id)
    if (suite === undefined) throw new BenchError(`No suite is registered as ${id}.`, 'BENCH_SUITE_UNKNOWN')
    if (taskLimit !== undefined && (!Number.isInteger(taskLimit) || taskLimit < 1)) throw invalidOptions('taskLimit must be a positive integer.')
    if (model !== undefined && !nonEmpty(model)) throw invalidOptions('model must be a non-empty string.')
    if (packVersion !== undefined && !nonEmpty(packVersion)) throw invalidOptions('packVersion must be a non-empty string.')
    const preset: AgentPreset = {
      ...suite.preset,
      model: model ?? suite.preset.model,
      packVersion: packVersion ?? suite.preset.packVersion,
    }
    const dataset = this.options.settings.datasets[id]
    const tasks = checkTasks(id, await suite.loadTasks({ limit: taskLimit, dataset, signal }), taskLimit)
    const estimateUsd = suite.estimateCostUsd(tasks, preset)
    if (!Number.isFinite(estimateUsd) || estimateUsd < 0) throw invalidSuite(id, 'estimateCostUsd must return a finite, non-negative amount.')
    return { suite, preset, tasks, estimateUsd }
  }

  private compare(prepared: Prepared): BenchEstimate {
    const { costCapUsd } = this.options.settings
    const spentUsd = this.spentUsd()
    const remainingUsd = Math.max(0, costCapUsd - spentUsd)
    return {
      suite: prepared.suite.id,
      taskCount: prepared.tasks.length,
      estimateUsd: prepared.estimateUsd,
      capUsd: costCapUsd,
      spentUsd,
      remainingUsd,
      withinCap: prepared.estimateUsd <= remainingUsd,
    }
  }

  private spentUsd(): number {
    const since = this.options.clock.now().getTime() - this.options.settings.capWindowMs
    let spent = 0
    for (const [, result] of this.options.results.table('bench_results').entries()) {
      if (result.finishedAt > since) spent += result.costUsd
    }
    return spent
  }

  private async execute(options: BenchRunOptions): Promise<BenchRunRecord> {
    const { runner } = this
    if (runner === undefined) throw new BenchError('No task runner is registered.', 'BENCH_RUNNER_MISSING')
    const signal = this.signalOf(options)
    const prepared = await this.prepare(options, signal)
    runner.check?.(prepared.suite)
    const estimate = this.compare(prepared)
    if (!estimate.withinCap) {
      throw new BenchError(
        `Suite ${estimate.suite} is estimated at ${estimate.estimateUsd} USD and ${estimate.remainingUsd} USD of the cap remain; nothing was started.`,
        'BENCH_CAP_EXCEEDED',
        { estimateUsd: estimate.estimateUsd, remainingUsd: estimate.remainingUsd },
      )
    }
    const { suite, preset, tasks } = prepared
    let run: BenchRunRecord = {
      id: this.newRunId(),
      suite: suite.id,
      suiteVersion: suite.version,
      preset: preset.id,
      model: preset.model,
      packVersion: preset.packVersion,
      status: 'running',
      startedAt: this.options.clock.now().getTime(),
      taskCount: tasks.length,
      executed: 0,
      passed: 0,
      passRate: 0,
      costUsd: 0,
      estimateUsd: estimate.estimateUsd,
      durationMs: 0,
    }
    await this.store(run)
    const finish = async (status: BenchRunStatus): Promise<BenchRunRecord> => {
      run = { ...run, status, finishedAt: this.options.clock.now().getTime() }
      await this.store(run)
      return run
    }
    const done: BenchResultRecord[] = []
    let index = 0
    for (const task of tasks) {
      if (signal.aborted) return this.abandon(finish, signal)
      if (this.spentUsd() > this.options.settings.costCapUsd) return finish('capped')
      const outcome = await this.executeTask(runner, run, prepared, task, index, signal)
      index += 1
      if (outcome.kind === 'open-failed') {
        await finish('failed')
        throw outcome.error
      }
      if (outcome.destroyFailure !== undefined) {
        await finish('failed')
        throw new BenchError(
          `The environment of task ${task.id} in run ${run.id} could not be destroyed; it is destroyed when its provider next registers.`,
          'BENCH_ENVIRONMENT_NOT_DESTROYED',
          { runId: run.id, cause: outcome.destroyFailure },
        )
      }
      if (outcome.kind === 'aborted') return this.abandon(finish, signal)
      await this.options.results.table('bench_results').put(benchResultKey(run.id, task.id), outcome.result)
      done.push(outcome.result)
      run = this.tally(run, done)
      await this.store(run)
    }
    return finish('complete')
  }

  private async abandon(finish: (status: BenchRunStatus) => Promise<BenchRunRecord>, signal: AbortSignal): Promise<never> {
    const run = await finish('cancelled')
    throw new BenchError(`Run ${run.id} was cancelled.`, 'BENCH_ABORTED', { runId: run.id, cause: signal.reason })
  }

  private tally(run: BenchRunRecord, results: readonly BenchResultRecord[]): BenchRunRecord {
    const passed = results.filter(result => result.status === 'passed').length
    return {
      ...run,
      executed: results.length,
      passed,
      passRate: results.length === 0 ? 0 : passed / results.length,
      costUsd: results.reduce((sum, result) => sum + result.costUsd, 0),
      durationMs: results.reduce((sum, result) => sum + result.durationMs, 0),
    }
  }

  private store(run: BenchRunRecord): Promise<void> {
    return this.options.runs.table('bench_runs').put(run.id, run)
  }

  private async executeTask(
    runner: TaskRunner, run: BenchRunRecord, prepared: Prepared, task: BenchTask, index: number, signal: AbortSignal,
  ): Promise<TaskOutcome> {
    const { settings, environments, clock } = this.options
    const { suite, preset } = prepared
    const startedAt = clock.now().getTime()
    using limit = deadline(signal, settings.taskTimeoutMs, TASK_TIMEOUT_CODE)
    const ownerId = `${run.id}:${index}`
    let environment: EphemeralEnvironment
    try {
      const request: EnvironmentRequest = {
        ...(settings.providers === undefined ? { profile: 'isolated' } : { providers: settings.providers }),
        image: suite.image,
        network: { posture: settings.network },
        volumes: [{ name: 'workspace', mountPath: settings.workspacePath, readOnly: false }],
      }
      const spec = await environments.resolve(request, limit.signal)
      environment = await openEphemeral(environments, spec, { kind: 'session', id: ownerId }, { id: ownerId, kind: 'system', priority: 'work' }, limit.signal)
    } catch (error: unknown) {
      if (signal.aborted) return { kind: 'aborted', destroyFailure: undefined }
      if (timeoutOf(limit.signal, TASK_TIMEOUT_CODE) === undefined) return { kind: 'open-failed', error }
      return { kind: 'result', result: this.failed(run, task, startedAt, TASK_TIMEOUT_CODE, undefined, []), destroyFailure: undefined }
    }
    const context: TaskContext = {
      runId: run.id,
      task,
      preset,
      environment: environment.record,
      lease: environment.lease,
      workspacePath: settings.workspacePath,
      signal: limit.signal,
      exec: (request) => {
        return this.options.exec.exec(environment.lease, request, limit.signal)
      },
    }
    let transcript: TaskTranscript | undefined
    let grade: Grade | undefined
    let failure: unknown
    const judged: TaskTranscript[] = []
    const judge: TaskJudge = async (request) => {
      const reply = await runner.run({
        context: { ...context, task: { id: `${task.id}~${request.id}`, prompt: request.prompt } },
        suite: { id: suite.id, version: suite.version },
        setup: '',
        artifacts: [],
      })
      judged.push(reply)
      return reply
    }
    try {
      transcript = await runner.run({
        context, suite: { id: suite.id, version: suite.version }, setup: suite.setup, artifacts: suite.artifacts ?? [],
      })
      grade = await suite.grade({ context, transcript, judge })
    } catch (error: unknown) {
      failure = error
    }
    // A failed release leaves only a connection name that ending the environment below invalidates with its lease.
    await this.options.exec.release?.(environment.lease).catch((releaseError: unknown) => { void releaseError })
    const destroyFailure = await environment.end().then(() => undefined, (error: unknown) => ({ error }))
    if (grade !== undefined && transcript !== undefined) {
      return { kind: 'result', result: this.graded(run, task, startedAt, transcript, grade, judged), destroyFailure }
    }
    if (signal.aborted) return { kind: 'aborted', destroyFailure }
    const code = timeoutOf(limit.signal, TASK_TIMEOUT_CODE) === undefined ? failureCode(failure) : TASK_TIMEOUT_CODE
    return { kind: 'result', result: this.failed(run, task, startedAt, code, transcript, judged), destroyFailure }
  }

  private graded(
    run: BenchRunRecord, task: BenchTask, startedAt: number, transcript: TaskTranscript, grade: Grade, judged: readonly TaskTranscript[],
  ): BenchResultRecord {
    return {
      ...this.base(run, task, startedAt),
      status: grade.passed ? 'passed' : 'failed',
      score: grade.score,
      ...spent(transcript, judged),
      sessionId: transcript.sessionId,
      artifacts: [...transcript.artifacts, ...judged.flatMap(reply => reply.artifacts)],
    }
  }

  private failed(
    run: BenchRunRecord, task: BenchTask, startedAt: number, errorCode: string, transcript: TaskTranscript | undefined,
    judged: readonly TaskTranscript[],
  ): BenchResultRecord {
    return {
      ...this.base(run, task, startedAt),
      status: 'error',
      score: 0,
      ...spent(transcript, judged),
      sessionId: transcript?.sessionId,
      artifacts: [...transcript?.artifacts ?? [], ...judged.flatMap(reply => reply.artifacts)],
      errorCode,
    }
  }

  private base(run: BenchRunRecord, task: BenchTask, startedAt: number): Pick<BenchResultRecord, 'runId' | 'taskId' | 'suite' | 'model' | 'packVersion' | 'startedAt' | 'finishedAt' | 'durationMs'> {
    const finishedAt = this.options.clock.now().getTime()
    return {
      runId: run.id,
      taskId: task.id,
      suite: run.suite,
      model: run.model,
      packVersion: run.packVersion,
      startedAt,
      finishedAt,
      durationMs: finishedAt - startedAt,
    }
  }
}
