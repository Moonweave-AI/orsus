/**
 * Parameter-search integration hook compatible with `ctx.evolve`: builds `EvolveRunRequest` specs for parametric
 * code-CAD optimization and provides a MAP-Elites feature extractor and deterministic candidate scorer.
 * @module @moonweaveai/cantilune-experimental-pack-build/cad/evolve-hook
 */

import type {
  BudgetOverrides,
  Command,
  EvolveEvidenceContext,
  EvolveRunRequest,
  FeatureDescriptor,
  FeatureExtractor,
  ReproducibilityMetadata,
} from '@moonweaveai/cantilune-experimental-evolve'
import { PackBuildError } from '../errors.ts'
import { checkCadDimensions, type CadDimensionReport, type CadPartSpec, type CadToleranceConfig } from './checker.ts'

/** Optimization objective for deterministic CAD parameter candidate scoring. */
export type CadParameterObjective = 'minimize-mass' | 'minimize-volume' | 'maximize-wall-margin'

/** Result of evaluating one parametric CAD candidate for optimization ranking. */
export interface CadParameterEvaluation {
  /** Whether every dimensional and geometric constraint passed. */
  readonly feasible: boolean
  /** Objective score (higher is better; `0` when infeasible). */
  readonly fitness: number
  /** Full dimensional check report. */
  readonly report: CadDimensionReport
}

/** Options for {@link createCadFeatureExtractor}. */
export interface CadFeatureExtractorOptions {
  /** Optional bin boundaries for source line count partitioning; defaults to `[60, 140, 260]`. */
  readonly lineBins?: readonly [number, number, number] | undefined
}

/** Options for building a `ctx.evolve`-compatible {@link EvolveRunRequest} for CAD parameter search. */
export interface CadEvolveRequestOptions {
  /** Human-readable CAD optimization goal (for example `"Minimize bracket mass under wall and hole constraints"`). */
  readonly objective: string
  /** Environment working directory containing the CAD script and verifier. */
  readonly cwd: string
  /** Relative POSIX path inside `cwd` of the parametric CadQuery / build123d / OpenSCAD script. */
  readonly targetPath: string
  /** Optional initial seed script text written before generation 0. */
  readonly seedContent?: string | undefined
  /** Command argv run inside the environment to check geometric and dimensional constraints (must exit 0 iff valid). */
  readonly constraintCheckCommand: Command
  /** Command argv run inside the environment to benchmark CAD build / mesh evaluation. */
  readonly benchmarkCommand: Command
  /** Evidence attribution context for `ctx.evidence` lineage recording. */
  readonly evidence: EvolveEvidenceContext
  /** Optional narrower budget ceilings. */
  readonly budget?: BudgetOverrides | undefined
  /** Optional reproducibility metadata. */
  readonly reproducibility?: ReproducibilityMetadata | undefined
  /** Optional cancellation signal. */
  readonly signal?: AbortSignal | undefined
}

/**
 * Evaluate a code-CAD parameter candidate against constraints and rank feasible candidates by a physical objective.
 * @param spec - candidate part geometry and tolerance specification.
 * @param objective - optimization goal for feasible candidates.
 * @param config - validated plugin configuration providing default tolerances.
 * @returns feasibility verdict, objective fitness (higher is better), and full dimension report.
 * @throws PackBuildError `BUILD_CAD_INVALID` when `spec` is invalid or lacks the metric required by `objective`.
 */
export function evaluateCadParameterCandidate(
  spec: CadPartSpec,
  objective: CadParameterObjective,
  config: CadToleranceConfig,
): CadParameterEvaluation {
  const report = checkCadDimensions(spec, config)
  if (!report.passed) {
    return { feasible: false, fitness: 0, report }
  }
  if (objective === 'minimize-mass') {
    const mass = report.metrics.massGrams
    if (mass === undefined || mass <= 0) {
      throw new PackBuildError('pack-build CAD parameter search: minimize-mass requires massGrams or volumeMm3+densityGPerCm3', 'BUILD_CAD_INVALID')
    }
    return { feasible: true, fitness: Math.round((1000 / mass) * 10_000) / 10_000, report }
  }
  if (objective === 'minimize-volume') {
    const volume = report.metrics.volumeMm3
    if (volume === undefined || volume <= 0) {
      throw new PackBuildError('pack-build CAD parameter search: minimize-volume requires volumeMm3', 'BUILD_CAD_INVALID')
    }
    return { feasible: true, fitness: Math.round((1_000_000 / volume) * 10_000) / 10_000, report }
  }
  const minWall = report.metrics.minWallThicknessMm
  if (minWall === undefined) {
    throw new PackBuildError('pack-build CAD parameter search: maximize-wall-margin requires wall measurements', 'BUILD_CAD_INVALID')
  }
  const required = spec.requiredMinWallThicknessMm ?? config.minWallThicknessMm
  const margin = Math.max(0, minWall - required)
  return { feasible: true, fitness: Math.round((1 + margin / required) * 10_000) / 10_000, report }
}

function classifyBin(
  value: number,
  thresholds: readonly [number, number, number],
  labels: readonly [string, string, string, string],
): string {
  if (value <= thresholds[0]) return labels[0]
  if (value <= thresholds[1]) return labels[1]
  if (value <= thresholds[2]) return labels[2]
  return labels[3]
}

/**
 * Create a MAP-Elites {@link FeatureExtractor} for `ctx.evolve` CAD parameter search runs.
 * Partitions candidates by relative compute cost, script size, and optional CAD topology/strategy tag.
 * @param options - optional script-line bin boundaries.
 * @returns feature extractor compatible with `EvolveRunRequest.featureExtractor`.
 */
export function createCadFeatureExtractor(options: CadFeatureExtractorOptions = {}): FeatureExtractor {
  const lineBins = options.lineBins ?? [60, 140, 260]
  return ({ source, strategyTag, measurement, seedMeasurement }): FeatureDescriptor => {
    const candInstr = measurement.instructions?.median ?? 1
    const seedInstr = Math.max(1, seedMeasurement.instructions?.median ?? 1)
    const ratio = candInstr / seedInstr
    const costBin = classifyBin(ratio, [0.75, 0.95, 1.15], ['fast', 'improved', 'baseline', 'heavy'])
    const lineCount = source.split('\n').length
    const sizeBin = classifyBin(lineCount, lineBins, ['compact', 'moderate', 'detailed', 'complex'])
    const tag = strategyTag !== undefined && strategyTag.trim() !== ''
      ? strategyTag.trim().toLowerCase().replace(/[^a-z0-9-]+/gu, '-')
      : 'parametric'
    return {
      bins: [costBin, sizeBin, tag],
      vector: [Math.round(ratio * 1000) / 1000, lineCount],
    }
  }
}

/**
 * Build a validated {@link EvolveRunRequest} for running parametric CAD search through `ctx.evolve`.
 * @param options - target CAD script, geometric constraint checker command, benchmark command, and evidence context.
 * @returns an `EvolveRunRequest` ready to pass to `ctx.evolve.run()`.
 * @throws PackBuildError `BUILD_CAD_INVALID` when required paths or commands are empty.
 */
export function createCadEvolveRequest(options: CadEvolveRequestOptions): EvolveRunRequest {
  if (options.objective.trim() === '') {
    throw new PackBuildError('pack-build CAD evolve hook: objective must not be empty', 'BUILD_CAD_INVALID')
  }
  if (options.cwd.trim() === '') {
    throw new PackBuildError('pack-build CAD evolve hook: cwd must not be empty', 'BUILD_CAD_INVALID')
  }
  if (options.targetPath.trim() === '' || options.targetPath.startsWith('/') || options.targetPath.split('/').includes('..')) {
    throw new PackBuildError('pack-build CAD evolve hook: targetPath must be a safe relative POSIX path', 'BUILD_CAD_INVALID')
  }
  if (options.constraintCheckCommand[0].trim() === '') {
    throw new PackBuildError('pack-build CAD evolve hook: constraintCheckCommand[0] must not be empty', 'BUILD_CAD_INVALID')
  }
  if (options.benchmarkCommand[0].trim() === '') {
    throw new PackBuildError('pack-build CAD evolve hook: benchmarkCommand[0] must not be empty', 'BUILD_CAD_INVALID')
  }

  return {
    objective: options.objective.trim(),
    cwd: options.cwd,
    targetPath: options.targetPath,
    seedContent: options.seedContent,
    evaluator: {
      propertyTestCommand: [options.constraintCheckCommand[0], ...options.constraintCheckCommand.slice(1)],
      benchmarkCommand: [options.benchmarkCommand[0], ...options.benchmarkCommand.slice(1)],
      measureWrapper: 'perf-stat',
    },
    evidence: options.evidence,
    reproducibility: options.reproducibility,
    budget: options.budget,
    featureExtractor: createCadFeatureExtractor(),
    signal: options.signal,
  }
}
