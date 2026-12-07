/**
 * Domain records, measurement reports, evaluator specifications, and the `ctx.evolve` service interface.
 * @module @moonweaveai/cantilune-experimental-evolve/types
 */

import type { Agent } from '@moonweaveai/cantilune-agent'
import type { ClaimId, ContentHash, EvidenceActor, RunId } from '@moonweaveai/cantilune-experimental-evidence'
import type { SessionId } from '@moonweaveai/cantilune-session'
import type { CandidateId, EvolutionRunId, NicheKey } from './ids.ts'
import type { Command, ProposerPort } from './ports.ts'

/** How the measurement harness invokes the benchmark command. */
export type MeasureWrapperMode = 'perf-stat' | 'direct'

/** Deterministic evaluator specification executed inside the Session's environment. */
export interface EvaluatorSpec {
  /** Property-based test command; at least one of `propertyTestCommand` or `differentialOracleCommand` is required. */
  readonly propertyTestCommand?: Command | undefined
  /** Brute-force differential oracle command; at least one of `propertyTestCommand` or `differentialOracleCommand` is required. */
  readonly differentialOracleCommand?: Command | undefined
  /** Benchmark command measured for instruction count and peak RSS across repeated runs. */
  readonly benchmarkCommand: Command
  /**
   * `'perf-stat'` (default) wraps `benchmarkCommand` with `config.measure.perfCommand` (and cgroup/time RSS capture);
   * `'direct'` runs `benchmarkCommand` directly when it emits `perf stat` and cgroup/time telemetry itself inside the environment.
   */
  readonly measureWrapper?: MeasureWrapperMode | undefined
  /** Optional per-command timeout override in milliseconds, clamped to `config.processTimeoutMs`. */
  readonly timeoutMs?: number | undefined
}

/** One parsed repetition of deterministic performance telemetry. */
export interface MeasurementSample {
  /** Hardware or software retired instruction count from `perf stat`. */
  readonly instructions: number
  /** Peak resident set size in bytes from cgroup `memory.peak` or `/usr/bin/time` fallback. */
  readonly peakRssBytes: number
  /** Where peak RSS came from for auditability. */
  readonly rssSource: 'cgroup-file' | 'cgroup-output' | 'time-v' | 'time-l'
  /** Optional secondary wall-clock duration in milliseconds; never used as the sole ranking metric. */
  readonly wallClockMs?: number | undefined
}

/** Summary statistics across repeated runs of a single numeric metric. */
export interface MetricSummary {
  /** Individual repetition values in execution order. */
  readonly samples: readonly number[]
  /** Minimum observed sample. */
  readonly min: number
  /** Maximum observed sample. */
  readonly max: number
  /** Arithmetic mean of samples. */
  readonly mean: number
  /** Median of samples. */
  readonly median: number
  /** Relative spread `(max - min) / median`. */
  readonly relativeSpread: number
}

/** One stability threshold violation detected across repeated runs. */
export interface StabilityFinding {
  /** Metric that exceeded tolerance. */
  readonly metric: 'instructions' | 'peakRssBytes'
  /** Observed relative spread `(max - min) / median`. */
  readonly observedSpread: number
  /** Configured maximum relative spread. */
  readonly tolerance: number
  /** Human-readable explanation without Host paths. */
  readonly message: string
}

/** Correctness verdict produced by property tests and brute-force differential oracles. */
export interface CorrectnessResult {
  /** `true` only when every configured correctness check exited 0 without timing out. */
  readonly passed: boolean
  /** Stage that failed, when `passed` is `false`. */
  readonly failureStage?: 'property-test' | 'differential-oracle' | 'benchmark' | undefined
  /** Exit code of the failing command, or `null` if killed by signal. */
  readonly exitCode?: number | null | undefined
  /** Whether the failing command timed out. */
  readonly timedOut?: boolean | undefined
  /** Sanitized diagnostic summary of the failure. */
  readonly message?: string | undefined
}

/** Full deterministic measurement report for one candidate. */
export interface MeasurementReport {
  /** Correctness result from property tests and differential oracles. */
  readonly correctness: CorrectnessResult
  /** `true` when correctness passed and repeated perf/RSS runs stayed within configured tolerances. */
  readonly stable: boolean
  /** Per-repetition instruction count and peak RSS samples (empty when correctness failed). */
  readonly samples: readonly MeasurementSample[]
  /** Summary statistics for `perf stat` instruction counts (absent when correctness failed). */
  readonly instructions?: MetricSummary | undefined
  /** Summary statistics for cgroup/time peak RSS in bytes (absent when correctness failed). */
  readonly peakRssBytes?: MetricSummary | undefined
  /** Optional secondary wall-clock summary in milliseconds (absent when not reported or correctness failed). */
  readonly wallClockMs?: MetricSummary | undefined
  /** Non-empty when `stable` is `false` after correctness passed. */
  readonly stabilityFindings: readonly StabilityFinding[]
  /** Epoch milliseconds when measurement started. */
  readonly startedAt: number
  /** Epoch milliseconds when measurement ended. */
  readonly endedAt: number
}

/** Outcome classification of one evaluated candidate in the population store. */
export type CandidateStatus = 'accepted' | 'rejected-correctness' | 'rejected-unstable' | 'rejected-patch'

/** Persisted candidate entry inside the environment's population store. */
export interface CandidateRecord {
  /** Branded opaque candidate identifier. */
  readonly id: CandidateId
  /** Evolution run that created this candidate. */
  readonly runId: EvolutionRunId
  /** Parent candidate identifier, or `null` for the seed. */
  readonly parentId: CandidateId | null
  /** Zero-based generation (`0` for the seed). */
  readonly generation: number
  /** Zero-based island partition index. */
  readonly island: number
  /** Branded MAP-Elites diversity niche key. */
  readonly nicheKey: NicheKey
  /** Numeric behavioral descriptor vector that produced `nicheKey`. */
  readonly features: readonly number[]
  /** Patch applied to parent source (empty string for the seed). */
  readonly patch: string
  /** SHA-256 hash of `patch`. */
  readonly patchHash: ContentHash
  /** SHA-256 hash of the candidate's complete materialized source. */
  readonly sourceHash: ContentHash
  /** Concise hypothesis or mutation rationale. */
  readonly rationale: string
  /** Evaluation outcome. */
  readonly status: CandidateStatus
  /** Composite fitness score relative to seed (`1.0` for seed, higher is better), or `null` when rejected. */
  readonly score: number | null
  /** Deterministic measurement report, or `null` when patch application failed before evaluation. */
  readonly measurement: MeasurementReport | null
  /** Evidence claim id recording this candidate's verdict and lineage, when recorded. */
  readonly evidenceClaimId: ClaimId | null
  /** Evidence experiment run id backing the claim, when recorded. */
  readonly evidenceRunId: RunId | null
  /** Proposer cost attributed to this candidate in US dollars. */
  readonly costUsd: number
  /** Epoch milliseconds when the candidate was recorded. */
  readonly createdAt: number
}

/** Versioned population store document persisted as JSON inside the environment. */
export interface PopulationSnapshot {
  /** Schema version; currently `1`. */
  readonly version: 1
  /** All retained candidates in evaluation order. */
  readonly candidates: readonly CandidateRecord[]
  /** Active MAP-Elites archive mapping each niche key to ordered elite candidate ids (best first). */
  readonly archive: Readonly<Record<string, readonly CandidateId[]>>
}

/** Optional reproducibility metadata carried onto evidence experiment runs. */
export interface ReproducibilityMetadata {
  /** 40- or 64-character lowercase hex commit digest; defaults to a hash of the seed artifact. */
  readonly commit?: string | undefined
  /** Environment image digest formatted as `sha256:<64-hex>`; defaults to a deterministic environment digest. */
  readonly imageDigest?: string | undefined
  /** SHA-256 lockfile hash; defaults to a hash of the evaluator specification. */
  readonly lockfileHash?: ContentHash | undefined
  /** SHA-256 dataset/oracle hash; defaults to a hash of the correctness commands. */
  readonly datasetHash?: ContentHash | undefined
  /** Deterministic seed label recorded on runs; defaults to `'0'`. */
  readonly seed?: string | undefined
}

/** Evidence attribution metadata for claims emitted by an evolution run. */
export interface EvolveEvidenceContext {
  /** Principal recording claims in `ctx.evidence`. */
  readonly createdBy: EvidenceActor
  /** Session whose log holds the event that triggered evolution. */
  readonly session: SessionId
  /** Non-negative sequence number of that event. */
  readonly seq: number
}

/** Optional per-run budget ceilings; each must be positive and cannot exceed the plugin's configured hard caps. */
export interface BudgetOverrides {
  /** Maximum generations for this run (`<= config.maxGenerations`). */
  readonly maxGenerations?: number | undefined
  /** Maximum total evaluations including the seed (`<= config.maxEvaluations`). */
  readonly maxEvaluations?: number | undefined
  /** Maximum cumulative spend in US dollars (`<= config.maxCostUsd`). */
  readonly maxCostUsd?: number | undefined
}

/** Behavioral descriptor extracted for MAP-Elites niche placement. */
export interface FeatureDescriptor {
  /** Ordered non-empty bin labels forming the niche key within an island. */
  readonly bins: readonly [string, ...string[]]
  /** Numeric feature coordinates recorded alongside the candidate. */
  readonly vector: readonly number[]
}

/** Custom feature extractor computing a candidate's MAP-Elites niche from its source and measurement. */
export type FeatureExtractor = (input: {
  readonly source: string
  readonly patch: string
  readonly strategyTag?: string | undefined
  readonly measurement: MeasurementReport
  readonly seedMeasurement: MeasurementReport
}) => FeatureDescriptor

/** Input to {@link EvolveService.run}. */
export interface EvolveRunRequest {
  /** Human-readable optimization objective shared with the proposer and recorded on verdict claims. */
  readonly objective: string
  /** Working directory inside the Session's environment. */
  readonly cwd: string
  /** Relative POSIX path inside `cwd` of the candidate program file being evolved. */
  readonly targetPath: string
  /** Optional initial seed source to write to `targetPath` before generation 0; when omitted, reads `targetPath` from the environment. */
  readonly seedContent?: string | undefined
  /** Deterministic evaluator commands (correctness + benchmark). */
  readonly evaluator: EvaluatorSpec
  /** Principal, Session, and sequence number for evidence ledger claims. */
  readonly evidence: EvolveEvidenceContext
  /** Optional reproducibility tuple metadata for `ctx.evidence` runs. */
  readonly reproducibility?: ReproducibilityMetadata | undefined
  /** Optional narrower budget ceilings (never allowed to exceed plugin config caps). */
  readonly budget?: BudgetOverrides | undefined
  /** Optional per-call proposer port overriding the plugin's default proposer. */
  readonly proposer?: ProposerPort | undefined
  /** Parent Agent required when using the built-in subagent proposer. */
  readonly parentAgent?: Agent | undefined
  /** Optional custom MAP-Elites feature extractor; defaults to instruction-vs-RSS ratio and source-size bins. */
  readonly featureExtractor?: FeatureExtractor | undefined
  /** Stops the run cleanly when aborted. */
  readonly signal?: AbortSignal | undefined
}

/** Options for standalone deterministic measurement via {@link EvolveService.measure}. */
export interface MeasureOptions {
  /** Working directory inside the Session's environment. */
  readonly cwd: string
  /** Stops measurement when aborted. */
  readonly signal?: AbortSignal | undefined
}

/** Reason an evolution run terminated. */
export type EvolveStopReason =
  | 'budget-generations'
  | 'budget-evaluations'
  | 'budget-cost'
  | 'seed-incorrect'
  | 'seed-unstable'

/** Cumulative budget consumed during one evolution run. */
export interface EvolveUsage {
  /** Number of evolution generations completed after the seed. */
  readonly generationsCompleted: number
  /** Total candidate evaluations executed (including the seed). */
  readonly evaluationsUsed: number
  /** Cumulative proposer spend in US dollars. */
  readonly costUsd: number
}

/** Final outcome returned by {@link EvolveService.run}. */
export interface EvolveResult {
  /** Branded run identifier. */
  readonly runId: EvolutionRunId
  /** Seed candidate record (generation 0). */
  readonly seed: CandidateRecord
  /** Best accepted candidate record (equals `seed` when no candidate improved upon it). */
  readonly best: CandidateRecord
  /** `true` when `best.id !== seed.id` and `best.score` strictly exceeds `seed.score`. */
  readonly improved: boolean
  /** Ordered lineage chain from `seed` to `best`. */
  readonly lineage: readonly CandidateRecord[]
  /** Active archive elites across all retained niches. */
  readonly elites: readonly CandidateRecord[]
  /** Evidence claim id recording the final lineage and improvement verdict, when recorded. */
  readonly verdictClaimId: ClaimId | null
  /** Why the evolution loop stopped. */
  readonly stopReason: EvolveStopReason
  /** Budget consumed by this run. */
  readonly usage: EvolveUsage
  /** Relative POSIX path of the persisted population store in the environment. */
  readonly populationPath: string
}

/** The `ctx.evolve` evolution engine service. */
export interface EvolveService {
  /**
   * Run evaluator-guided evolution over a seed candidate in the environment, persisting the
   * diversity-aware population store and recording lineage and improvement verdicts in `ctx.evidence`.
   * @param request - objective, target path, evaluator spec, evidence context, and optional overrides.
   * @returns final evolution result with seed, best candidate, lineage, elites, and verdict claim id.
   * @throws EvolveError on invalid options, unavailable environment services/tools, corrupt store, abort, or disposal.
   */
  run(request: EvolveRunRequest): Promise<EvolveResult>

  /**
   * Run the deterministic correctness and performance measurement harness once in the environment.
   * @param evaluator - correctness and benchmark commands.
   * @param options - environment working directory and optional cancellation signal.
   * @returns structured measurement report including stability findings.
   * @throws EvolveError on invalid spec, missing tools, unparseable perf/RSS telemetry, abort, or disposal.
   */
  measure(evaluator: EvaluatorSpec, options: MeasureOptions): Promise<MeasurementReport>

  /**
   * Load the persisted population store snapshot from the environment, or return `undefined` when none exists yet.
   * @param cwd - working directory inside the environment.
   * @param signal - optional cancellation signal.
   * @returns validated population snapshot, or `undefined` when absent.
   * @throws EvolveError `EVOLVE_STORE_CORRUPT`, `EVOLVE_STORE_IO`, `EVOLVE_ABORTED`, or `EVOLVE_CLOSED`.
   */
  loadPopulation(cwd: string, signal?: AbortSignal): Promise<PopulationSnapshot | undefined>
}

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Evaluator-guided program evolution service with environment-persisted population store and deterministic measurement. */
    evolve: EvolveService
  }
}
