/**
 * Evaluator-guided program evolution (`ctx.evolve`): environment-persisted MAP-Elites population store,
 * deterministic correctness (property tests + brute-force differential oracles) and performance
 * (`perf stat` instruction counts + cgroup/time peak RSS) measurement harness, diversity-aware selection,
 * hard budget enforcement, and evidence lineage recording.
 * @module @moonweaveai/cantilune-experimental-evolve
 */

import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/cantilune-experimental-evidence'
import type { VerifierService } from '@moonweaveai/cantilune-experimental-verify'
import type {} from '@moonweaveai/cantilune-fs'
import type {} from '@moonweaveai/cantilune-subagent'
import type {} from '@moonweaveai/cantilune-subprocess'
import { systemClock, type Clock } from '@moonweaveai/cantilune-util-time'
import z from '@moonweaveai/schemastery'
import {
  EVOLVE_STABILITY_VERIFIER_KIND,
  evolveStabilityVerifier,
} from './evidence-recorder.ts'
import {
  lookupPorts,
  type FilePort,
  type ProcessPort,
  type ProposerPort,
} from './ports.ts'
import { EvolveServiceImpl } from './service.ts'
import { resolveSettings, type SettingsInput } from './settings.ts'

export * from './ids.ts'
export * from './errors.ts'
export * from './types.ts'
export type * from './ports.ts'
export {
  buildProposerPrompt,
  filePortOver,
  lookupPorts,
  processPortOver,
  proposalSchema,
  proposerPortOver,
} from './ports.ts'
export {
  resolveSettings,
  validateRelativeEnvironmentPath,
  type EvolveSettings,
  type MeasureConfigInput,
  type MeasureSettings,
  type SettingsInput,
} from './settings.ts'
export {
  checkStability,
  computeCompositeScore,
  measureCandidate,
  parseCgroupMemoryPeak,
  parsePeakRssOutput,
  parsePerfStatOutput,
  summarizeMetric,
  validateEvaluatorSpec,
  type MeasureRuntime,
  type ParsedPeakRss,
  type ParsedPerfStat,
  type StabilityCheckResult,
} from './measure.ts'
export { applyCandidatePatch } from './patch.ts'
export {
  defaultFeatureDescriptor,
  parsePopulationSnapshot,
  PopulationStore,
  type AddCandidateOutcome,
  type PopulationOptions,
} from './population.ts'
export {
  EVOLVE_STABILITY_VERIFIER_KIND,
  evolveStabilityVerifier,
  recordCandidateEvidence,
  recordRunVerdictClaim,
  resolveReproducibility,
  type EvolveStabilityArtifact,
  type RecordedCandidateEvidence,
  type ResolvedReproducibility,
} from './evidence-recorder.ts'
export { EvolveServiceImpl, type EvolveServiceOptions } from './service.ts'

/** Cordis plugin name. */
export const name = 'evolve'

/** Services required before `ctx.evolve` mounts. */
export const inject = ['evidence']

/** Deployment measurement configuration nested under `measure`. */
export interface MeasureConfig {
  /** Program and arguments that wrap a benchmark with `perf stat` instruction counting. */
  perfCommand: string[]
  /** Absolute POSIX path to cgroup v2 `memory.peak` inside the environment; empty string disables direct cgroup file lookup. */
  cgroupMemoryPeakPath: string
  /** Fallback command (such as `/usr/bin/time -v`) used to capture peak RSS when cgroup `memory.peak` is unavailable. */
  timeCommand: string[]
  /** Repeated benchmark executions per candidate used for stability verification (at least 2). */
  repetitions: number
  /** Maximum relative spread `(max - min) / median` accepted for instruction counts, in `(0, 1]`. */
  instructionToleranceRatio: number
  /** Maximum relative spread `(max - min) / median` accepted for peak RSS bytes, in `(0, 1]`. */
  rssToleranceRatio: number
  /** Positive weight applied to normalized instruction count in the composite score. */
  instructionWeight: number
  /** Non-negative weight applied to normalized peak RSS bytes in the composite score. */
  rssWeight: number
  /** Optional non-negative secondary weight applied to wall-clock time; never used alone. */
  wallClockWeight: number
}

/** Deployment configuration of `@moonweaveai/cantilune-experimental-evolve`. */
export interface Config {
  /** Hard cap on evolution generations per run. */
  maxGenerations: number
  /** Hard cap on total candidate evaluations (including seed) per run. */
  maxEvaluations: number
  /** Hard cap on cumulative proposer spend in US dollars per run. */
  maxCostUsd: number
  /** Relative POSIX path inside the environment where the population store JSON is persisted. */
  populationPath: string
  /** Number of islands partitioned in the diversity archive. */
  islandCount: number
  /** Maximum elites retained per island-and-feature niche. */
  elitesPerNiche: number
  /** Maximum candidates retained in persisted population history (elites and ancestors are always kept). */
  maxPopulationSize: number
  /** Proposals attempted per generation. */
  proposalsPerGeneration: number
  /** Generations between cross-island elite sharing during parent selection. */
  migrationInterval: number
  /** Deterministic measurement configuration (`perf stat`, cgroup/time peak RSS, repetitions, tolerances, and weights). */
  measure: MeasureConfig
  /** Milliseconds before an evaluation subprocess is terminated. */
  processTimeoutMs: number
  /** Milliseconds a terminated subprocess has to exit cleanly. */
  processGraceMs: number
  /** Bytes of each subprocess output stream retained from the tail. */
  maxOutputBytes: number
  /** Largest file read from the environment, in bytes. */
  maxFileBytes: number
  /** Largest candidate patch accepted from a proposer, in UTF-8 bytes. */
  maxDiffBytes: number
  /** Registered subagent provider that runs proposer activations in this process. */
  subagentProvider: string
  /** Model provider route of the diff proposer; empty with empty `proposerModel` leaves model proposing unconfigured. */
  proposerProvider: string
  /** Model id of the diff proposer. */
  proposerModel: string
}

/** Config as written in `cordis.yml`; absent fields receive the defaults of {@link Config}. */
export type ConfigInput = Omit<Partial<Config>, 'measure'> & {
  /** Partial measurement overrides. */
  measure?: Partial<MeasureConfig>
}

const command = (...argv: string[]): z<string[]> => z.array(z.string().min(1)).min(1).default(argv)

const MeasureConfigSchema: z<Partial<MeasureConfig>, MeasureConfig> = z.object({
  perfCommand: command('perf', 'stat', '-x,', '-e', 'instructions'),
  cgroupMemoryPeakPath: z.string().default('/sys/fs/cgroup/memory.peak'),
  timeCommand: command('/usr/bin/time', '-v'),
  repetitions: z.number().step(1).min(2).default(3),
  instructionToleranceRatio: z.number().min(0.0001).max(1).default(0.02),
  rssToleranceRatio: z.number().min(0.0001).max(1).default(0.05),
  instructionWeight: z.number().min(0.0001).default(1),
  rssWeight: z.number().min(0).default(0.25),
  wallClockWeight: z.number().min(0).default(0),
})

/** Validated loader configuration schema. */
export const Config: z<ConfigInput, Config> = z.object({
  maxGenerations: z.number().step(1).min(1).default(10),
  maxEvaluations: z.number().step(1).min(1).default(50),
  maxCostUsd: z.number().min(0.0001).default(5),
  populationPath: z.string().min(1).default('.evolve/population.json'),
  islandCount: z.number().step(1).min(1).default(4),
  elitesPerNiche: z.number().step(1).min(1).default(1),
  maxPopulationSize: z.number().step(1).min(1).default(200),
  proposalsPerGeneration: z.number().step(1).min(1).default(3),
  migrationInterval: z.number().step(1).min(1).default(3),
  measure: MeasureConfigSchema.default({
    perfCommand: ['perf', 'stat', '-x,', '-e', 'instructions'],
    cgroupMemoryPeakPath: '/sys/fs/cgroup/memory.peak',
    timeCommand: ['/usr/bin/time', '-v'],
    repetitions: 3,
    instructionToleranceRatio: 0.02,
    rssToleranceRatio: 0.05,
    instructionWeight: 1,
    rssWeight: 0.25,
    wallClockWeight: 0,
  }),
  processTimeoutMs: z.number().step(1).min(1).default(120_000),
  processGraceMs: z.number().step(1).min(1).default(5_000),
  maxOutputBytes: z.number().step(1).min(1).default(262_144),
  maxFileBytes: z.number().step(1).min(1).default(8_388_608),
  maxDiffBytes: z.number().step(1).min(1).default(262_144),
  subagentProvider: z.string().min(1).default('spawn'),
  proposerProvider: z.string().default(''),
  proposerModel: z.string().default(''),
})

const KNOWN_CONFIG_KEYS: readonly string[] = [
  'maxGenerations', 'maxEvaluations', 'maxCostUsd', 'populationPath', 'islandCount',
  'elitesPerNiche', 'maxPopulationSize', 'proposalsPerGeneration', 'migrationInterval',
  'measure', 'processTimeoutMs', 'processGraceMs', 'maxOutputBytes', 'maxFileBytes',
  'maxDiffBytes', 'subagentProvider', 'proposerProvider', 'proposerModel',
]

const KNOWN_MEASURE_KEYS: readonly string[] = [
  'perfCommand', 'cgroupMemoryPeakPath', 'timeCommand', 'repetitions',
  'instructionToleranceRatio', 'rssToleranceRatio', 'instructionWeight',
  'rssWeight', 'wallClockWeight',
]

/** Same-process dependencies accepted by {@link createEvolvePlugin}; absent ports wrap Cordis services. */
export interface EvolvePluginOptions {
  /** Process runner; defaults to `ctx.subprocess`. */
  readonly process?: ProcessPort | undefined
  /** Environment file store; defaults to `ctx.fs`. */
  readonly files?: FilePort | undefined
  /** Diff proposer; defaults to `ctx.subagents`. */
  readonly proposer?: ProposerPort | undefined
  /** Clock stamping run and measurement records; defaults to `systemClock`. */
  readonly clock?: Clock | undefined
  /** Explicit verifier registry; defaults to `ctx.verifiers` when mounted. */
  readonly verifiers?: VerifierService | undefined
}

/** Cordis plugin object providing `ctx.evolve`. */
export interface EvolvePlugin {
  /** Cordis plugin name. */
  readonly name: typeof name
  /** Required Cordis services. */
  readonly inject: typeof inject
  /** Validated configuration schema. */
  readonly Config: typeof Config
  /**
   * Mount `ctx.evolve` and register the stability verifier when `ctx.verifiers` is mounted.
   * @param ctx - Host Cordis context with `evidence`.
   * @param config - validated plugin configuration.
   * @throws Error when the configuration contains unknown keys or invalid settings, before anything registers.
   */
  apply(ctx: Context, config: Config): void
}

/* jscpd:ignore-start -- each package declares its own Cordis plugin exports; sharing them would need a new cross-package dependency. */
/**
 * Build the evolve plugin over explicit same-process ports; the module itself is the plugin over Cordis services.
 * @param options - process runner, file store, proposer, clock, and optional verifier registry.
 * @returns Cordis plugin object.
 */
export function createEvolvePlugin(options: EvolvePluginOptions): EvolvePlugin {
  return {
    name,
    inject,
    Config,
    apply: (ctx, config) => {
      start(ctx, config, options)
    },
  }
}

const claimedEvolveRoots = new WeakSet<object>()

/**
 * Mount `ctx.evolve` over the Session's `evidence`, `subprocess`, `fs`, `subagents`, and optional `verifiers`.
 * @param ctx - Host Cordis context with `evidence`.
 * @param config - validated plugin configuration.
 * @throws Error when the configuration contains unknown keys or invalid settings, before anything registers.
 */
export function apply(ctx: Context, config: Config): void {
  start(ctx, config, {}, true)
}
/* jscpd:ignore-end */

function start(ctx: Context, config: Config, options: EvolvePluginOptions, dedupeRoot = false): void {
  const unknownKey = Object.keys(config).find(key => !KNOWN_CONFIG_KEYS.includes(key))
  if (unknownKey !== undefined) throw new Error(`evolve: unknown config key "${unknownKey}"`)
  const unknownMeasureKey = Object.keys(config.measure).find(key => !KNOWN_MEASURE_KEYS.includes(key))
  if (unknownMeasureKey !== undefined) throw new Error(`evolve: unknown config key "measure.${unknownMeasureKey}"`)

  const settings = resolveSettings(config satisfies SettingsInput)
  if (dedupeRoot) {
    if (claimedEvolveRoots.has(ctx.root)) return
    claimedEvolveRoots.add(ctx.root)
    ctx.effect(() => () => { claimedEvolveRoots.delete(ctx.root) }, 'evolve.root-claim')
  }

  const defaults = lookupPorts(
    {
      subprocess: () => ctx.get('subprocess'),
      fs: () => ctx.get('fs'),
      subagents: () => ctx.get('subagents'),
    },
    settings,
  )

  const service = new EvolveServiceImpl({
    evidence: ctx.evidence,
    verifiers: () => options.verifiers ?? ctx.get('verifiers'),
    settings,
    process: options.process ?? defaults.process,
    files: options.files ?? defaults.files,
    proposer: options.proposer ?? defaults.proposer,
    clock: options.clock ?? systemClock,
  })

  // Cordis runs yielded disposers in reverse: withdraw `ctx.evolve`, then abort in-flight runs and wait for them.
  ctx.effect(function* () {
    yield async () => {
      await service.dispose()
    }
    yield ctx.provide('evolve', service)
  }, 'evolve.service')

  const verifiers = options.verifiers ?? ctx.get('verifiers')
  if (verifiers !== undefined && !verifiers.kinds().includes(EVOLVE_STABILITY_VERIFIER_KIND)) {
    ctx.effect(function* () {
      yield verifiers.register(EVOLVE_STABILITY_VERIFIER_KIND, evolveStabilityVerifier)
    }, 'evolve.verifier')
  }
}
