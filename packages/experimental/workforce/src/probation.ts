/**
 * Probation spawner: runs one candidate's evaluation work inside a fresh ephemeral environment and destroys the
 * environment, with its volumes, when the work ends, fails, times out, or is cancelled.
 * @module @moonweaveai/cantilune-experimental-workforce/probation
 */

import { brandString, type Branded } from '@moonweaveai/cantilune-brand'
import {
  openEphemeral,
  type EnvironmentId,
  type EnvironmentLease,
  type EnvironmentRecord,
  type EnvironmentRequest,
  type EnvironmentService,
} from '@moonweaveai/cantilune-experimental-environment'
import type { ResidentId } from '@moonweaveai/cantilune-experimental-resident/types'
import { randomUUID } from '@moonweaveai/cantilune-util-crypto'
import { deadline, timeoutOf } from '@moonweaveai/cantilune-timeout'
import { WorkforceError } from './errors.ts'
import type { ProbationConfig } from './probation-config.ts'
import type { WorkforceService } from './types.ts'

/** Identifies one probation run and the Session-style owner of its environment. */
export type ProbationRunId = Branded<'ProbationRunId'>

/**
 * Brand a probation run id.
 * @param value - id minted by the spawner or read from a log.
 * @returns the same string with its compile-time brand.
 */
export function ProbationRunId(value: string): ProbationRunId {
  return brandString<ProbationRunId>(value)
}

/** Why a probation run was refused or failed; every code is a {@link ProbationError} discriminant. */
export type ProbationErrorCode =
  | 'PROBATION_NOT_ACTIVE'
  | 'PROBATION_CLOSED'
  | 'PROBATION_TIMEOUT'
  | 'PROBATION_ENVIRONMENT_NOT_DESTROYED'

/** Typed failure of the probation spawner. Switch on `code`. */
export class ProbationError extends WorkforceError {
  /**
   * @param code - stable discriminant.
   * @param message - description without credential values or Host paths.
   * @param options - standard error options plus the environment the failure concerns.
   */
  constructor(
    readonly code: ProbationErrorCode,
    message: string,
    options?: ErrorOptions & { readonly environmentId?: EnvironmentId | undefined },
  ) {
    super(message, options)
    this.environmentId = options?.environmentId
  }

  /** Environment that was or may still be present, or `undefined` when none was provisioned. */
  readonly environmentId: EnvironmentId | undefined
}

/** What the evaluation work receives for one run. */
export interface ProbationRun {
  /** Run identifier; also the owner id of the environment. */
  readonly runId: ProbationRunId
  /** Candidate under evaluation. */
  readonly residentId: ResidentId
  /** Environment record observed when the lease was granted. */
  readonly environment: EnvironmentRecord
  /** Lease whose connection reaches the environment; the spawner releases it. */
  readonly lease: EnvironmentLease
  /** Aborts on the run timeout, caller cancellation, or spawner disposal; the work must stop when it aborts. */
  readonly signal: AbortSignal
}

/** Outcome of a run whose work finished and whose environment is destroyed. */
export interface ProbationRunResult<T> {
  /** Run identifier. */
  readonly runId: ProbationRunId
  /** Environment that existed during the run and no longer does. */
  readonly environmentId: EnvironmentId
  /** Provider kind that ran the environment. */
  readonly provider: string
  /** What the evaluation work returned. */
  readonly value: T
}

/** Mounted as `ctx.workforceProbation` when `probation.enabled` is true. */
export interface ProbationSpawner {
  /**
   * Run evaluation work for a candidate in a fresh ephemeral environment. The environment is destroyed without
   * keeping its volumes before this method settles, whatever the outcome.
   * @param residentId - candidate whose stored record must be in `probation`.
   * @param work - evaluation work; it must stop when `run.signal` aborts.
   * @param signal - cancels the run.
   * @returns the work's value with the destroyed environment's id.
   * @throws ProbationError `PROBATION_NOT_ACTIVE` when the candidate is not in `probation`; `PROBATION_CLOSED`
   *   after disposal; `PROBATION_TIMEOUT` when `runTimeoutSeconds` elapsed; `PROBATION_ENVIRONMENT_NOT_DESTROYED`
   *   when the environment could not be destroyed, with the work's own failure, when any, in `cause`.
   * @throws EnvironmentError any `resolve`, `provision`, or `lease` failure.
   * @throws Error the work's own failure, when the environment was destroyed.
   */
  run<T>(residentId: ResidentId, work: (run: ProbationRun) => Promise<T>, signal?: AbortSignal): Promise<ProbationRunResult<T>>
}

/** The environment operations the spawner uses. */
export type ProbationEnvironments = Pick<EnvironmentService, 'resolve' | 'provision' | 'lease' | 'destroy'>

/** {@link ProbationSpawnerImpl} inputs. */
export interface ProbationSpawnerOptions {
  /** Validated settings. */
  readonly config: ProbationConfig
  /** Environment service. */
  readonly environments: ProbationEnvironments
  /** Reader of stored candidate records. */
  readonly workforce: Pick<WorkforceService, 'record'>
}

const DEADLINE_CODE = 'PROBATION_TIMEOUT'

/** Spawner over `ctx.environments`; one instance serves every run of a host. */
export class ProbationSpawnerImpl implements ProbationSpawner {
  private readonly active = new Map<ProbationRunId, { readonly abort: (reason: Error) => void; readonly settled: Promise<unknown> }>()
  private closed = false

  /** @param options - settings, environment service, and candidate record reader. */
  constructor(private readonly options: ProbationSpawnerOptions) {}

  async run<T>(residentId: ResidentId, work: (run: ProbationRun) => Promise<T>, signal?: AbortSignal): Promise<ProbationRunResult<T>> {
    if (this.closed) throw new ProbationError('PROBATION_CLOSED', 'The probation spawner is closed.')
    const state = this.options.workforce.record(residentId)?.state
    if (state !== 'probation') {
      throw new ProbationError('PROBATION_NOT_ACTIVE', `Resident ${residentId} is not in probation (stored state: ${state ?? 'none'}).`)
    }
    const runId = ProbationRunId(`probation_${randomUUID()}`)
    const cancel = new AbortController()
    const upstream = signal === undefined ? cancel.signal : AbortSignal.any([signal, cancel.signal])
    const execution = this.execute(residentId, runId, work, upstream)
    this.active.set(runId, {
      abort: (reason) => { cancel.abort(reason) },
      settled: execution.then(() => undefined, () => undefined),
    })
    try {
      return await execution
    } finally {
      this.active.delete(runId)
    }
  }

  /**
   * Cancel every run and wait until each has destroyed its environment. Later runs fail with `PROBATION_CLOSED`.
   * @returns resolution once no run is active.
   */
  async dispose(): Promise<void> {
    this.closed = true
    const runs = [...this.active.values()]
    for (const run of runs) run.abort(new ProbationError('PROBATION_CLOSED', 'The probation spawner was closed during the run.'))
    await Promise.all(runs.map(run => run.settled))
  }

  private async execute<T>(
    residentId: ResidentId, runId: ProbationRunId, work: (run: ProbationRun) => Promise<T>, upstream: AbortSignal,
  ): Promise<ProbationRunResult<T>> {
    const { config } = this.options
    using limit = deadline(upstream, config.runTimeoutSeconds * 1_000, DEADLINE_CODE)
    const environment = await this.openEnvironment(runId, limit.signal)
    let outcome: { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: unknown }
    try {
      const run: ProbationRun = { runId, residentId, environment: environment.record, lease: environment.lease, signal: limit.signal }
      outcome = { ok: true, value: await work(run) }
    } catch (error: unknown) {
      outcome = { ok: false, error }
    }
    const destroyed = await environment.end().then(() => undefined, (error: unknown) => ({ error }))
    if (destroyed !== undefined) {
      throw new ProbationError(
        'PROBATION_ENVIRONMENT_NOT_DESTROYED',
        `Probation environment ${environment.record.id} was not destroyed; it is destroyed when its provider next registers.`,
        {
          environmentId: environment.record.id,
          cause: outcome.ok ? destroyed.error : new AggregateError([outcome.error, destroyed.error]),
        },
      )
    }
    if (!outcome.ok) throw timedOut(limit.signal, outcome.error, environment.record.id) ?? outcome.error
    return { runId, environmentId: environment.record.id, provider: environment.record.provider, value: outcome.value }
  }

  private async openEnvironment(runId: ProbationRunId, signal: AbortSignal): ReturnType<typeof openEphemeral> {
    const { config, environments } = this.options
    const request: EnvironmentRequest = {
      ...(config.providers === undefined ? { profile: 'isolated' } : { providers: config.providers }),
      ...(config.image === undefined ? {} : { image: config.image }),
      network: { posture: config.network },
      volumes: [{ name: 'workspace', mountPath: config.workspacePath, readOnly: false }],
    }
    try {
      const spec = await environments.resolve(request, signal)
      return await openEphemeral(
        environments,
        spec,
        { kind: 'session', id: runId },
        { id: runId, kind: 'system', priority: 'work' },
        signal,
      )
    } catch (error: unknown) {
      throw timedOut(signal, error, undefined) ?? error
    }
  }
}

function timedOut(signal: AbortSignal, cause: unknown, environmentId: EnvironmentId | undefined): ProbationError | undefined {
  const reason = timeoutOf(signal, DEADLINE_CODE)
  if (reason === undefined) return undefined
  return new ProbationError('PROBATION_TIMEOUT', `The probation run exceeded its ${reason.timeoutMs / 1_000} second limit.`, { cause, environmentId })
}
