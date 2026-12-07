/**
 * Production branch-environment rerunner over `ctx.environments`: validates the recorded
 * reproducibility tuple (refusing missing or unpinned image digests), provisions an ephemeral
 * isolated environment for `run.imageDigest`, executes the recorded command via the environment's
 * remote helper with tuple metadata (`commit`, optional `patchHash`, `seed`, `command`), hashes
 * the produced metrics artifact with SHA-256, and destroys the environment in `finally`.
 * Never falls back to the Host world.
 * @module @moonweaveai/orsus-experimental-evidence/rerunner
 */

import type { Context } from '@moonweaveai/cordis'
import type {
  EnvironmentActor,
  EnvironmentLease,
  EnvironmentProviderKind,
  EnvironmentService,
} from '@moonweaveai/orsus-experimental-environment'
import type { RemoteHelperConnection as HelperConnection } from '@moonweaveai/orsus-remote-helper'
import { HarnessError } from '@moonweaveai/orsus-llm'
import schemastery from '@moonweaveai/schemastery'
import { z } from 'zod'
import { EvidenceError } from './errors.ts'
import {
  hashContent,
  isContentHash,
  isValidCommit,
  isValidImageDigest,
  type ContentHash,
  type RunTupleField,
} from './ids.ts'
import { REDACTED } from './redact.ts'
import type { Run } from './types.ts'
import type { RerunOutcome, RunRerunner } from './verify-routine.ts'

/** Actor matching `@moonweaveai/orsus-experimental-environment`'s ephemeral actor so crash recovery also destroys leftovers. */
const EPHEMERAL_ACTOR: EnvironmentActor = { kind: 'system', id: 'environment-ephemeral' }

const IMAGE_REPOSITORY_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._/:+-]*$/
const MAX_TIMER_MS = 2_147_483_647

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

/** Deployment options for {@link createEnvironmentEvidenceRerunner}. */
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

/** Structured comparison between a recorded run's `metricsHash` and a rerun's emitted metrics digest. */
export interface RerunComparison {
  /** True when the rerun reproduced `run.metricsHash` bit-for-bit. */
  readonly matched: boolean
  /** Recorded metrics SHA-256 digest from the evidence ledger. */
  readonly expectedMetricsHash: ContentHash
  /** SHA-256 digest of the metrics artifact emitted by the rerun. */
  readonly actualMetricsHash: ContentHash
}

/** Validated configuration of {@link createEnvironmentEvidenceRerunnerPlugin}. */
export interface EnvironmentRerunnerPluginConfig {
  /** Whether to register `ctx.evidenceRerunner` automatically when `ctx.environments` is mounted. */
  enabled: boolean
  /** OCI image repository paired with `run.imageDigest` when no existing environment holds that digest. */
  imageRepository: string
  /** Workspace-relative or environment path of the metrics artifact hashed after the rerun finishes. */
  metricsPath: string
  /** Milliseconds the helper waits between terminating a rerun process and killing it. */
  graceMs: number
  /** Maximum stdout/stderr bytes retained per stream during a rerun. */
  outputMaxBytes: number
  /** Maximum metrics artifact size hashed after a rerun, in bytes. */
  maxMetricsBytes: number
  /** Optional explicit isolated provider preference list; empty uses `profile: 'isolated'`. */
  providers: EnvironmentProviderKind[]
}

/** Input accepted by {@link EnvironmentRerunnerPluginConfigSchema}. */
export type EnvironmentRerunnerPluginConfigInput = Partial<EnvironmentRerunnerPluginConfig>

/** Validated Schemastery schema for {@link createEnvironmentEvidenceRerunnerPlugin}. */
export const EnvironmentRerunnerPluginConfigSchema: schemastery<
  EnvironmentRerunnerPluginConfigInput,
  EnvironmentRerunnerPluginConfig
> = schemastery.object({
  enabled: schemastery.boolean().default(true),
  imageRepository: schemastery.string().pattern(IMAGE_REPOSITORY_PATTERN).default('orsus/evidence-rerun'),
  metricsPath: schemastery.string().min(1).default('metrics.json'),
  graceMs: schemastery.number().step(1).min(1).max(MAX_TIMER_MS).default(5_000),
  outputMaxBytes: schemastery.number().step(1).min(1).default(65_536),
  maxMetricsBytes: schemastery.number().step(1).min(1).default(4_000_000),
  providers: schemastery.array(schemastery.string().min(1)).default([]),
})

/** Cordis plugin object providing `ctx.evidenceRerunner` when `ctx.environments` is mounted. */
export interface EnvironmentEvidenceRerunnerPlugin {
  /** Cordis plugin name. */
  readonly name: 'evidence-rerunner'
  /** Validated configuration schema. */
  readonly Config: typeof EnvironmentRerunnerPluginConfigSchema
  /**
   * Validate configuration and register `ctx.evidenceRerunner` whenever `ctx.environments` is mounted
   * and `config.enabled` is true.
   * @param ctx - Host Cordis context.
   * @param config - validated plugin configuration.
   */
  apply(ctx: Context, config: EnvironmentRerunnerPluginConfig): void
}

function assertPositiveInt(value: number, field: string, max = Number.MAX_SAFE_INTEGER): void {
  if (!Number.isSafeInteger(value) || value < 1 || value > max) {
    throw new EvidenceError(`evidence-rerunner: ${field} must be an integer between 1 and ${max}`, 'EVIDENCE_INPUT_INVALID', { field })
  }
}

/**
 * Validate and normalize {@link EnvironmentRerunnerOptions} before provisioning any environment.
 * @param options - deployment rerun options.
 * @returns validated options with trimmed `metricsPath` and cloned `providers`.
 * @throws {EvidenceError} `EVIDENCE_INPUT_INVALID` when any option is malformed or out of bounds.
 */
export function resolveEnvironmentRerunnerOptions(options: EnvironmentRerunnerOptions): EnvironmentRerunnerOptions {
  if (!IMAGE_REPOSITORY_PATTERN.test(options.imageRepository)) {
    throw new EvidenceError('evidence-rerunner: imageRepository must be a valid OCI repository name', 'EVIDENCE_INPUT_INVALID', { field: 'imageRepository' })
  }
  const metricsPath = options.metricsPath.trim()
  if (metricsPath.length === 0 || metricsPath.includes('\0') || metricsPath.split('/').includes('..')) {
    throw new EvidenceError('evidence-rerunner: metricsPath must be a non-blank path without NUL or ".." segments', 'EVIDENCE_INPUT_INVALID', { field: 'metricsPath' })
  }
  assertPositiveInt(options.graceMs, 'graceMs', MAX_TIMER_MS)
  assertPositiveInt(options.outputMaxBytes, 'outputMaxBytes')
  assertPositiveInt(options.maxMetricsBytes, 'maxMetricsBytes')
  if (options.providers !== undefined) {
    if (options.providers.length === 0 || options.providers.some(kind => kind.trim().length === 0)) {
      throw new EvidenceError('evidence-rerunner: providers must be a non-empty list of provider kinds', 'EVIDENCE_INPUT_INVALID', { field: 'providers' })
    }
  }
  return {
    imageRepository: options.imageRepository,
    metricsPath,
    graceMs: options.graceMs,
    outputMaxBytes: options.outputMaxBytes,
    maxMetricsBytes: options.maxMetricsBytes,
    ...(options.providers === undefined ? {} : { providers: [...options.providers] }),
  }
}

/**
 * Compare a rerun's emitted metrics hash against a recorded run's `metricsHash`.
 * @param run - recorded run carrying `metricsHash`.
 * @param outcome - rerun outcome emitted by {@link RunRerunner.rerun}.
 * @returns structured match/mismatch verdict and both SHA-256 digests.
 */
export function evaluateRerunOutcome(run: Pick<Run, 'metricsHash'>, outcome: RerunOutcome): RerunComparison {
  return {
    matched: outcome.metricsHash === run.metricsHash,
    expectedMetricsHash: run.metricsHash,
    actualMetricsHash: outcome.metricsHash,
  }
}

function validateRunnableTuple(run: Run): void {
  const missing: RunTupleField[] = []
  if (!isValidImageDigest(run.imageDigest)) missing.push('imageDigest')
  if (!isValidCommit(run.commit)) missing.push('commit')
  if (run.seed.trim().length === 0) missing.push('seed')
  if (run.command.trim().length === 0) missing.push('command')
  if (!isContentHash(run.metricsHash)) missing.push('metricsHash')
  if (missing.length > 0) {
    throw new EvidenceError(
      `Experiment reruns require a valid pinned reproducibility tuple (${missing.join(', ')}).`,
      'EVIDENCE_RUN_TUPLE_INCOMPLETE',
      { runId: run.id, missingFields: missing },
    )
  }
  if (run.patchHash !== undefined && !isContentHash(run.patchHash)) {
    throw new EvidenceError('run.patchHash must be a 64-character lowercase SHA-256 digest', 'EVIDENCE_INPUT_INVALID', { runId: run.id, field: 'patchHash' })
  }
  if (run.command.includes(REDACTED)) {
    throw new EvidenceError(
      'The run command holds redacted values, so it cannot be repeated. Record a run whose command takes secrets from the environment.',
      'EVIDENCE_VERIFY_COMMAND_REDACTED',
      { runId: run.id },
    )
  }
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
      ORSUS_RUN_ID: run.id,
      ORSUS_RUN_COMMIT: run.commit,
      ...(run.patchHash === undefined ? {} : { ORSUS_RUN_PATCH_HASH: run.patchHash }),
      ORSUS_RUN_IMAGE_DIGEST: run.imageDigest,
      ORSUS_RUN_LOCKFILE_HASH: run.lockfileHash,
      ORSUS_RUN_DATASET_HASH: run.datasetHash,
      ORSUS_RUN_SEED: run.seed,
      ORSUS_METRICS_PATH: options.metricsPath,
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
 * Create a production {@link RunRerunner} backed by `ctx.environments`. Each rerun validates that
 * `run` carries a pinned `sha256:` `imageDigest` and complete runnable tuple, provisions and leases
 * a fresh ephemeral isolated branch instance, executes `run.command` with tuple env variables
 * (`ORSUS_RUN_COMMIT`, optional `ORSUS_RUN_PATCH_HASH`, `ORSUS_RUN_SEED`, `ORSUS_METRICS_PATH`), hashes
 * the metrics artifact at `options.metricsPath`, and destroys the ephemeral environment in `finally`.
 * Same-world `host` environments are refused.
 * @param environments - mounted environment service (`ctx.environments`).
 * @param options - validated image repository, metrics path, process limits, and optional provider list.
 * @returns a {@link RunRerunner} suitable for `evidence_verify` or `ctx.provide('evidenceRerunner', ...)`.
 */
export function createEnvironmentEvidenceRerunner(
  environments: EnvironmentService,
  options: EnvironmentRerunnerOptions,
): RunRerunner {
  const resolved = resolveEnvironmentRerunnerOptions(options)
  let sequence = 0
  return {
    async rerun(run: Run, signal: AbortSignal): Promise<RerunOutcome> {
      signal.throwIfAborted()
      validateRunnableTuple(run)
      const image = imageRefFor(environments, run, resolved.imageRepository)
      const spec = await environments.resolve({
        ...(resolved.providers === undefined ? { profile: 'isolated' } : { providers: resolved.providers }),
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
        outcome = await runCommandInHelper(connection.connection, run, resolved, signal)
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

/**
 * Alias of {@link createEnvironmentEvidenceRerunner} preserved for existing callers.
 * @param environments - mounted environment service (`ctx.environments`).
 * @param options - validated image repository, metrics path, process limits, and optional provider list.
 * @returns a {@link RunRerunner} backed by `ctx.environments`.
 */
export const createEnvironmentRerunner = createEnvironmentEvidenceRerunner

/**
 * Create a Cordis plugin that automatically provides `ctx.evidenceRerunner` whenever
 * `ctx.environments` is mounted and `config.enabled` is true. When `config.enabled` is false or
 * `ctx.environments` is absent, `ctx.evidenceRerunner` stays unmounted so `evidence_verify` fails
 * closed with `EVIDENCE_VERIFY_UNAVAILABLE`.
 * @returns Cordis plugin object with validated {@link EnvironmentRerunnerPluginConfigSchema}.
 */
export function createEnvironmentEvidenceRerunnerPlugin(): EnvironmentEvidenceRerunnerPlugin {
  return {
    name: 'evidence-rerunner',
    Config: EnvironmentRerunnerPluginConfigSchema,
    apply(ctx: Context, config: EnvironmentRerunnerPluginConfig): void {
      const resolved = resolveEnvironmentRerunnerOptions({
        imageRepository: config.imageRepository,
        metricsPath: config.metricsPath,
        graceMs: config.graceMs,
        outputMaxBytes: config.outputMaxBytes,
        maxMetricsBytes: config.maxMetricsBytes,
        ...(config.providers.length > 0 ? { providers: config.providers } : {}),
      })
      if (!config.enabled) return
      void ctx.inject(['environments'], (scope) => {
        const rerunner = createEnvironmentEvidenceRerunner(scope.environments, resolved)
        scope.provide('evidenceRerunner', rerunner)
      })
    },
  }
}
