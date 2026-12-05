/**
 * Production branch-environment rerunner over `ctx.environments`: provisions an ephemeral isolated
 * environment for a recorded run's pinned image digest, executes the recorded command via the
 * environment's remote helper, hashes the produced metrics artifact, and destroys the environment
 * in `finally`. Never falls back to the Host world.
 * @module @moonweaveai/dsh-experimental-evidence/rerunner
 */

import type {
  EnvironmentActor,
  EnvironmentLease,
  EnvironmentProviderKind,
  EnvironmentService,
} from '@moonweaveai/dsh-experimental-environment'
import type { RemoteHelperConnection as HelperConnection } from '@moonweaveai/dsh-remote-helper'
import { HarnessError } from '@moonweaveai/dsh-llm'
import { z } from 'zod'
import { hashContent } from './ids.ts'
import type { Run } from './types.ts'
import type { RerunOutcome, RunRerunner } from './verify-routine.ts'

/** Actor matching `@moonweaveai/dsh-experimental-environment`'s ephemeral actor so crash recovery also destroys leftovers. */
const EPHEMERAL_ACTOR: EnvironmentActor = { kind: 'system', id: 'environment-ephemeral' }

const PREPARED_SCHEMA = z.object({ id: z.string().min(1) })
const STARTED_SCHEMA = z.object({}).strict()
const DONE_SCHEMA = z.object({
  outcome: z.object({
    exitCode: z.number().int().nullable(),
    signal: z.string().nullable(),
  }),
})
const TARGET_SCHEMA = z.object({
  targetKey: z.string().min(1),
  displayPath: z.string(),
})

/** Deployment options for {@link createEnvironmentRerunner}. */
export interface EnvironmentRerunnerOptions {
  /** OCI image repository paired with `run.imageDigest` when no existing environment already holds that digest. */
  readonly imageRepository: string
  /** Workspace-relative or environment path of the metrics artifact hashed after the command finishes. */
  readonly metricsPath: string
  /** Milliseconds the helper waits between terminating a rerun process and killing it. */
  readonly graceMs: number
  /** Maximum stdout/stderr bytes retained per stream during a rerun. */
  readonly outputMaxBytes: number
  /** Maximum metrics artifact size hashed after a rerun, in bytes. */
  readonly maxMetricsBytes: number
  /** Optional explicit isolated provider preference list; omitted uses `profile: 'isolated'`. */
  readonly providers?: readonly EnvironmentProviderKind[] | undefined
}

function imageRefFor(environments: EnvironmentService, run: Run, imageRepository: string): string {
  const suffix = `@${run.imageDigest}`
  const existing = environments.list().find(record => record.provider !== 'host' && record.image.endsWith(suffix))
  return existing !== undefined ? existing.image : `${imageRepository}${suffix}`
}

async function runCommandInHelper(
  helper: HelperConnection,
  run: Run,
  options: EnvironmentRerunnerOptions,
  signal: AbortSignal,
): Promise<RerunOutcome> {
  const { workspace } = await helper.ready
  signal.throwIfAborted()
  const prepared = await helper.request('process.prepare', {
    argv: ['/bin/sh', '-c', run.command],
    cwd: workspace,
    env: {
      DSH_RUN_ID: run.id,
      DSH_RUN_COMMIT: run.commit,
      DSH_RUN_SEED: run.seed,
      DSH_METRICS_PATH: options.metricsPath,
    },
    graceMs: options.graceMs,
    stdio: {
      stdin: 'ignore',
      stdout: { maxBytes: options.outputMaxBytes },
      stderr: { maxBytes: options.outputMaxBytes },
    },
  }, PREPARED_SCHEMA, signal)

  const terminate = (): Promise<void> => helper.request('process.terminate', { id: prepared.id }, z.null(), undefined, true)
    .then(() => undefined, (_terminateError: unknown) => undefined)

  const onAbort = (): void => { void terminate() }
  signal.addEventListener('abort', onAbort, { once: true })
  try {
    signal.throwIfAborted()
    await helper.request('process.start', { id: prepared.id }, STARTED_SCHEMA, signal)
    const done = await helper.request('process.done', { id: prepared.id }, DONE_SCHEMA, signal, true)
    signal.throwIfAborted()
    if (done.outcome.signal !== null) {
      throw new HarnessError(`The rerun command was terminated by signal ${done.outcome.signal}.`, 'EVIDENCE_RERUN_COMMAND_FAILED')
    }
    if (done.outcome.exitCode !== 0) {
      throw new HarnessError(`The rerun command exited with status ${String(done.outcome.exitCode)}.`, 'EVIDENCE_RERUN_COMMAND_FAILED')
    }
  } catch (error: unknown) {
    await terminate()
    signal.throwIfAborted()
    throw error
  } finally {
    signal.removeEventListener('abort', onAbort)
  }

  const target = await helper.request('fs.resolve', { path: options.metricsPath, cwd: workspace }, TARGET_SCHEMA, signal)
  const encoded = await helper.request('fs.readBytes', { target, maxBytes: options.maxMetricsBytes }, z.base64(), signal)
  signal.throwIfAborted()
  return { metricsHash: hashContent(Buffer.from(encoded, 'base64')) }
}

async function releaseAndDestroy(
  environments: EnvironmentService,
  environmentId: EnvironmentLease['environmentId'],
  lease: EnvironmentLease | undefined,
): Promise<void> {
  const releaseError = lease === undefined
    ? undefined
    : await lease.release().then(() => undefined, (error: unknown) => error)
  try {
    await environments.destroy(environmentId, EPHEMERAL_ACTOR, { keepVolumes: false })
  } catch (destroyError: unknown) {
    if (releaseError === undefined) throw destroyError
    throw new AggregateError([releaseError, destroyError], 'The rerun environment could not be released or destroyed.')
  }
}

/**
 * Create a production {@link RunRerunner} backed by `ctx.environments`. Each rerun resolves an isolated
 * environment pinned to `run.imageDigest`, provisions and leases a fresh ephemeral branch instance,
 * executes `run.command`, hashes the metrics artifact at `options.metricsPath`, and destroys the
 * ephemeral environment in `finally`. Same-world `host` environments are refused.
 * @param environments - mounted environment service (`ctx.environments`).
 * @param options - validated image repository, metrics path, process limits, and optional provider list.
 * @returns a {@link RunRerunner} suitable for `evidence_verify` or `ctx.provide('evidenceRerunner', ...)`.
 */
export function createEnvironmentRerunner(
  environments: EnvironmentService,
  options: EnvironmentRerunnerOptions,
): RunRerunner {
  let sequence = 0
  return {
    async rerun(run: Run, signal: AbortSignal): Promise<RerunOutcome> {
      signal.throwIfAborted()
      const image = imageRefFor(environments, run, options.imageRepository)
      const spec = await environments.resolve({
        ...(options.providers === undefined ? { profile: 'isolated' } : { providers: options.providers }),
        image,
      }, signal)
      const ownerId = `evidence-rerun:${run.id}:${++sequence}`
      const owner = { kind: 'session' as const, id: ownerId }
      const holder = { id: ownerId, kind: 'system' as const, priority: 'work' as const }
      const record = await environments.provision(spec, owner, EPHEMERAL_ACTOR, signal)
      let lease: EnvironmentLease | undefined
      let bodyError: unknown
      let hasBodyError = false
      let outcome: RerunOutcome | undefined
      try {
        lease = await environments.lease(record.id, holder, signal)
        const connection = lease.requireConnection()
        if (connection.kind !== 'remote-helper') {
          throw new HarnessError('Experiment reruns require an isolated environment, never the Host world.', 'EVIDENCE_RERUN_NOT_ISOLATED')
        }
        outcome = await runCommandInHelper(connection.connection, run, options, signal)
      } catch (error: unknown) {
        hasBodyError = true
        bodyError = error
      } finally {
        try {
          await releaseAndDestroy(environments, record.id, lease)
        } catch (cleanupError: unknown) {
          if (hasBodyError) {
            bodyError = new AggregateError([bodyError, cleanupError], 'The rerun failed and its branch environment could not be destroyed.')
          } else {
            hasBodyError = true
            bodyError = cleanupError
          }
        }
      }
      if (hasBodyError || outcome === undefined) throw bodyError
      return outcome
    },
  }
}
