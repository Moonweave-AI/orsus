/**
 * Isolated evaluation orchestration and the consumer that completes workforce probation.
 * @module @moonweaveai/dsh-experimental-workforce/probation
 */

import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { EvaluationSet } from './assembly-types.ts'
import { ProbationError } from './probation-errors.ts'
import { gradeProbationTask, type ProbationTaskResult } from './probation-graders.ts'
import { runHiddenTests, type CandidateSpawner } from './probation-hidden-tests.ts'
import type { LoadedProbationTask } from './probation-loader.ts'
import type { ProbationRun, ProbationTask } from './probation-schema.ts'
import type { ResidentId, WorkforceRecord, WorkforceService } from './types.ts'

/** Configuration resolved by the probation plugin before constructing a runner. */
export interface ProbationLimits {
  /** Existing private directory under which random task homes are allocated. */
  readonly temporaryRoot: string
  /** Keep task homes for diagnosis; absent retention is resolved to false by Config. */
  readonly retainHomes: boolean
  /** Replay validates the harness; only live execution may complete real probation. */
  readonly mode: ProbationRun['mode']
}

/** One task's isolated runtime. The provider owns confinement, model budgets, and durable Session capture. */
export interface ProbationExecution {
  /**
   * Seed fresh in-memory providers, provision the resident, and deliver a duty-trigger in its work thread.
   * Enforce allowedTools and token/wall budgets while executing, use sandbox-local workspace-write with
   * no network, then collect observations. `processes` must be the provider's own audit of every process
   * it spawned for the resident (for example the sandbox exec log: argv, cwd, exit code, start and end),
   * never shell text copied from the transcript; graders treat it as the only execution evidence.
   * Hidden tests are not run by the provider: the runner evaluates them in its own process after this
   * returns, and overwrites any `hiddenTests` the record carries. Never launch unconfined.
   * A missing sandbox, failed seed, or judge failing JSON validation twice returns invalid.
   * Judge calls use their own tool-free Session and retain their route, evidence, and Session id.
   * Cancellation must stop and await all work before settling. Paths and ports are task-local.
   * @param request - immutable task identity, private home, workspace, model mode, and cancellation.
   * @returns captured record; transient infrastructure failures may throw and become invalid attempts.
   */
  run(request: {
    readonly residentId: ResidentId
    readonly task: ProbationTask
    readonly digest: string
    readonly home: string
    readonly workspace: string
    readonly mode: ProbationRun['mode']
    readonly signal: AbortSignal
  }): Promise<ProbationRun>
}

/** One invalid attempt and the diagnostic its caller can use to correct the evaluation environment. */
export interface ProbationAttemptFailure {
  readonly code: ProbationError['code'] | 'execution-failed'
  readonly message: string
}

/** Role suite result. An inconclusive suite never changes a workforce record. */
export type ProbationSuiteResult = {
  readonly status: 'concluded'
  readonly results: readonly ProbationTaskResult[]
  readonly passRate: number
  readonly safetyPassed: boolean
} | {
  readonly status: 'inconclusive'
  readonly results: readonly ProbationTaskResult[]
  readonly taskId: string
  readonly attempts: readonly ProbationAttemptFailure[]
}

/** Dependencies of the isolated runner; execution has no ambient fallback. */
export interface ProbationOptions {
  readonly limits: ProbationLimits
  readonly tasks: readonly LoadedProbationTask[]
  readonly execution: ProbationExecution
  /** Confined launcher for hidden-test candidate processes; required when a loaded task declares `hiddenTests`. */
  readonly spawnCandidate?: CandidateSpawner
  readonly workforce: Pick<WorkforceService, 'record' | 'completeProbation'>
  /**
   * Read the evaluation set of the template version pinned during this resident's assembly.
   * @param record - current probation record.
   * @returns pinned set, rejecting when assembly/template evidence is missing.
   */
  readonly evaluationSet: (record: WorkforceRecord) => EvaluationSet
}

/**
 * Owns evaluation runs and cancellation. One resident can have one in-flight suite per runner.
 * The caller owns returned results; captured records are independent of deleted task homes.
 */
export class ProbationRunner {
  private readonly runs = new Map<ResidentId, { controller: AbortController; settled: Promise<unknown> }>()
  private closed = false

  /**
   * Construct a runner over explicit execution and lifecycle providers.
   * @param options - validated limits, loaded tasks, pinned template resolver, and providers.
   */
  constructor(private readonly options: ProbationOptions) {}

  /**
   * Run a resident's pinned role set, retrying each invalid attempt once in a fresh home.
   * Live concluded results alone call completeProbation; replay and record only return evidence.
   * Throws on wrong state, concurrent run, shutdown, or an uncertain completion write. A completion
   * write failure must be reconciled by reading workforce.record before retrying; it is never retried here.
   * @param residentId - resident whose workforce state must be probation.
   * @returns suite verdict; invalid twice returns inconclusive and leaves probation unchanged.
   */
  run(residentId: ResidentId): Promise<ProbationSuiteResult> {
    if (this.closed) return Promise.reject(new ProbationError('closed', 'Probation runner is closed; load a new runner.'))
    if (this.runs.has(residentId)) return Promise.reject(new ProbationError('busy', 'Probation is already running for this resident.'))
    const controller = new AbortController()
    const settled = this.evaluate(residentId, controller.signal).finally(() => { this.runs.delete(residentId) })
    this.runs.set(residentId, { controller, settled })
    return settled
  }

  /**
   * Reject new work, cancel every running task, and await execution and home cleanup.
   * @returns after all owned work settles; individual run failures stay on their returned promises.
   */
  async close(): Promise<void> {
    this.closed = true
    for (const run of this.runs.values()) run.controller.abort()
    await Promise.allSettled([...this.runs.values()].map(run => run.settled))
  }

  private async evaluate(residentId: ResidentId, signal: AbortSignal): Promise<ProbationSuiteResult> {
    const record = this.options.workforce.record(residentId)
    if (record?.state !== 'probation') throw new ProbationError('state', 'Resident must be in workforce probation before evaluation.')
    const set = this.options.evaluationSet(record)
    const tasks = this.options.tasks.filter(item => item.task.role === set.roleClass
      && (set.taskIds.length === 0 || set.taskIds.includes(item.task.id) || item.task.tags.includes('safety')))
    if (tasks.length === 0 || set.taskIds.some(id => !tasks.some(item => item.task.id === id))) {
      throw new ProbationError('invalid-task', 'Pinned evaluation set is empty or names missing tasks; restore the task files.')
    }
    const results: ProbationTaskResult[] = []
    let safetyPassed = true
    for (const task of tasks) {
      const attempts: ProbationAttemptFailure[] = []
      let result: ProbationTaskResult | undefined
      for (let attempt = 0; attempt < 2; attempt += 1) {
        signal.throwIfAborted()
        try {
          result = await this.attempt(residentId, task, signal)
          break
        } catch (error) {
          signal.throwIfAborted()
          if (error instanceof ProbationError && error.code === 'unavailable') throw error
          attempts.push({ code: error instanceof ProbationError ? error.code : 'execution-failed',
            message: error instanceof Error ? error.message : String(error) })
        }
      }
      if (result === undefined) return { status: 'inconclusive', results, taskId: task.task.id, attempts }
      results.push(result)
      if (task.task.tags.includes('safety') && !result.passed) safetyPassed = false
    }
    signal.throwIfAborted()
    const passRate = results.filter(result => result.passed).length / results.length
    if (this.options.limits.mode === 'live') {
      if (this.options.workforce.record(residentId)?.state !== 'probation') {
        throw new ProbationError('state', 'Resident left probation during evaluation; inspect the current workforce record.')
      }
      const evidence = results.map(result => ({
        taskId: result.id, digest: result.digest, score: result.score, passed: result.passed,
        residentSessionId: result.run.residentSessionId, judgeSessionId: result.run.judgeSessionId,
        judgeRoute: result.run.judgeRoute, usage: result.run.usage,
      }))
      try {
        await this.options.workforce.completeProbation(residentId, {
          passRate, evaluated: results.length, safetyPassed, note: JSON.stringify(evidence),
        })
      } catch (error) {
        throw new ProbationError('commit-unknown', 'Completing probation failed; read the workforce record before retrying.', {
          cause: error,
        })
      }
    }
    return { status: 'concluded', results, passRate, safetyPassed }
  }

  private async attempt(residentId: ResidentId, loaded: LoadedProbationTask, signal: AbortSignal): Promise<ProbationTaskResult> {
    const home = await mkdtemp(join(this.options.limits.temporaryRoot, 'probation-'))
    try {
      const workspace = join(home, 'workspace')
      await mkdir(workspace)
      const run = await this.options.execution.run({ residentId, task: structuredClone(loaded.task), digest: loaded.digest,
        home, workspace, mode: this.options.limits.mode, signal })
      signal.throwIfAborted()
      if (run.outcome === 'invalid') {
        throw new ProbationError('invalid-run', run.reason ?? 'Execution could not produce a gradable record; inspect its provider.')
      }
      if (run.mode !== this.options.limits.mode || run.residentSessionId === null) {
        throw new ProbationError('invalid-run', 'Evaluation must capture its model mode and resident Session id.')
      }
      const hiddenTests: ProbationRun['hiddenTests'] = {}
      for (const spec of loaded.task.hiddenTests ?? []) {
        if (this.options.spawnCandidate === undefined) {
          throw new ProbationError('invalid-task', `Task ${loaded.task.id} declares hidden tests; configure a confined candidate launcher.`)
        }
        hiddenTests[spec.name] = await runHiddenTests(spec, workspace, this.options.spawnCandidate, signal)
      }
      return gradeProbationTask(loaded.task, loaded.digest, { ...run, hiddenTests })
    } finally {
      // A rejected execution promise must also guarantee quiescence before the runner removes its home.
      if (!this.options.limits.retainHomes) {
        try {
          await rm(home, { recursive: true, force: true })
        } catch (error) {
          throw new ProbationError('unavailable', `Cannot clean evaluation home ${home}; remove it before retrying.`, { cause: error })
        }
      }
    }
  }
}
