/**
 * Resolved deployment settings of the evolution engine. `resolveSettings` turns validated plugin
 * configuration into the typed settings read by the measurement harness, population store, and loop,
 * failing loudly at load on incomplete or invalid values.
 * @module @moonweaveai/cantilune-experimental-evolve/settings
 */

import type { Command, ModelRoute } from './ports.ts'

/** Raw measurement configuration fields passed into {@link resolveSettings}. */
export interface MeasureConfigInput {
  /** Program and arguments that wrap a benchmark with `perf stat` instruction counting. */
  readonly perfCommand: readonly string[]
  /** Path inside the environment to cgroup v2 `memory.peak` (empty string disables direct cgroup file lookup). */
  readonly cgroupMemoryPeakPath: string
  /** Fallback command (such as `/usr/bin/time -v`) used to capture peak RSS when cgroup `memory.peak` is unavailable. */
  readonly timeCommand: readonly string[]
  /** Number of repeated benchmark executions per candidate used to check stability (at least 2). */
  readonly repetitions: number
  /** Maximum relative spread `(max - min) / median` accepted for instruction counts, in `(0, 1]`. */
  readonly instructionToleranceRatio: number
  /** Maximum relative spread `(max - min) / median` accepted for peak RSS bytes, in `(0, 1]`. */
  readonly rssToleranceRatio: number
  /** Positive weight applied to normalized instruction count in the composite fitness score. */
  readonly instructionWeight: number
  /** Non-negative weight applied to normalized peak RSS bytes in the composite fitness score. */
  readonly rssWeight: number
  /** Optional non-negative secondary weight applied to wall-clock time; never used alone because `instructionWeight > 0`. */
  readonly wallClockWeight: number
}

/** Validated measurement settings read by the measurement harness. */
export interface MeasureSettings {
  /** Program and arguments that wrap a benchmark with `perf stat` instruction counting. */
  readonly perfCommand: Command
  /** Path inside the environment to cgroup v2 `memory.peak`, or `undefined` when direct cgroup file reads are disabled. */
  readonly cgroupMemoryPeakPath: string | undefined
  /** Fallback command used to capture peak RSS when cgroup `memory.peak` is unavailable. */
  readonly timeCommand: Command
  /** Number of repeated benchmark executions per candidate (at least 2). */
  readonly repetitions: number
  /** Maximum relative spread `(max - min) / median` accepted for instruction counts. */
  readonly instructionToleranceRatio: number
  /** Maximum relative spread `(max - min) / median` accepted for peak RSS bytes. */
  readonly rssToleranceRatio: number
  /** Positive weight applied to normalized instruction count. */
  readonly instructionWeight: number
  /** Non-negative weight applied to normalized peak RSS bytes. */
  readonly rssWeight: number
  /** Non-negative secondary weight applied to wall-clock time. */
  readonly wallClockWeight: number
}

/** Raw plugin configuration fields passed into {@link resolveSettings}. */
export interface SettingsInput {
  /** Hard cap on evolution generations per run. */
  readonly maxGenerations: number
  /** Hard cap on total candidate evaluations (including the seed) per run. */
  readonly maxEvaluations: number
  /** Hard cap on cumulative proposer spend in US dollars per run. */
  readonly maxCostUsd: number
  /** Relative POSIX path inside the environment where the population store JSON is persisted. */
  readonly populationPath: string
  /** Number of islands partitioned in the diversity archive. */
  readonly islandCount: number
  /** Maximum elites retained per island-and-feature niche. */
  readonly elitesPerNiche: number
  /** Maximum candidates retained in persisted population history (elites and their ancestors are always preserved). */
  readonly maxPopulationSize: number
  /** Number of proposals attempted per generation. */
  readonly proposalsPerGeneration: number
  /** Generations between cross-island elite sharing during parent selection. */
  readonly migrationInterval: number
  /** Deterministic measurement configuration. */
  readonly measure: MeasureConfigInput
  /** Milliseconds before an evaluation subprocess is terminated. */
  readonly processTimeoutMs: number
  /** Milliseconds a terminated subprocess has to exit cleanly. */
  readonly processGraceMs: number
  /** Bytes of each subprocess output stream retained from the tail. */
  readonly maxOutputBytes: number
  /** Largest file read from the environment, in bytes. */
  readonly maxFileBytes: number
  /** Largest candidate patch accepted from a proposer, in UTF-8 bytes. */
  readonly maxDiffBytes: number
  /** Registered subagent provider that runs proposer activations in this process. */
  readonly subagentProvider: string
  /** Model provider route of the diff proposer; empty with an empty `proposerModel` leaves model proposing unconfigured. */
  readonly proposerProvider: string
  /** Model id of the diff proposer. */
  readonly proposerModel: string
}

/** Validated deployment settings read by `ctx.evolve`. */
export interface EvolveSettings {
  /** Hard cap on evolution generations per run. */
  readonly maxGenerations: number
  /** Hard cap on total candidate evaluations (including the seed) per run. */
  readonly maxEvaluations: number
  /** Hard cap on cumulative proposer spend in US dollars per run. */
  readonly maxCostUsd: number
  /** Normalized relative POSIX path of the population store inside the environment. */
  readonly populationPath: string
  /** Number of islands in the MAP-Elites diversity archive. */
  readonly islandCount: number
  /** Maximum elites retained per niche. */
  readonly elitesPerNiche: number
  /** Maximum candidates kept in persisted population history. */
  readonly maxPopulationSize: number
  /** Proposals attempted per generation. */
  readonly proposalsPerGeneration: number
  /** Generations between cross-island migration. */
  readonly migrationInterval: number
  /** Validated deterministic measurement settings. */
  readonly measure: MeasureSettings
  /** Milliseconds before an evaluation subprocess is terminated. */
  readonly processTimeoutMs: number
  /** Milliseconds a terminated subprocess has to exit cleanly. */
  readonly processGraceMs: number
  /** Bytes of each subprocess output stream retained from the tail. */
  readonly maxOutputBytes: number
  /** Largest file read from the environment, in bytes. */
  readonly maxFileBytes: number
  /** Largest candidate patch accepted from a proposer, in UTF-8 bytes. */
  readonly maxDiffBytes: number
  /** Registered subagent provider for proposer activations. */
  readonly subagentProvider: string
  /** Model route of the diff proposer, or `undefined` when none is configured. */
  readonly proposer: ModelRoute | undefined
}

/**
 * Validate a relative POSIX path inside the environment (no leading slash, no backslashes, no `..` segment).
 * @param field - field name included in the error message.
 * @param rawPath - candidate relative path.
 * @returns normalized relative POSIX path without redundant leading `./` segments.
 * @throws Error when the path is empty, absolute, contains backslashes, or traverses `..`.
 */
export function validateRelativeEnvironmentPath(field: string, rawPath: string): string {
  const trimmed = rawPath.trim()
  if (trimmed.length === 0) throw new Error(`evolve: ${field} must be a non-empty relative path`)
  if (trimmed.startsWith('/') || trimmed.includes('\\')) {
    throw new Error(`evolve: ${field} must be a relative POSIX path without leading "/" or backslashes`)
  }
  const segments = trimmed.split('/').filter(segment => segment.length > 0 && segment !== '.')
  if (segments.length === 0 || segments.some(segment => segment === '..')) {
    throw new Error(`evolve: ${field} must not contain ".." segments`)
  }
  return segments.join('/')
}

function resolveCommand(field: string, argv: readonly string[]): Command {
  const [program, ...args] = argv
  if (program === undefined || program.trim().length === 0) {
    throw new Error(`evolve: ${field} must start with a non-empty program name`)
  }
  return [program, ...args]
}

function resolveModelRoute(provider: string, model: string): ModelRoute | undefined {
  if (provider === '' && model === '') return undefined
  if (provider === '' || model === '') {
    throw new Error('evolve: proposerProvider and proposerModel must be set together')
  }
  return { provider, model }
}

function resolvePositiveInt(field: string, value: number, min = 1): number {
  if (!Number.isInteger(value) || value < min) {
    throw new Error(`evolve: ${field} must be an integer >= ${min}`)
  }
  return value
}

function resolveUnitRatio(field: string, value: number): number {
  if (!Number.isFinite(value) || value <= 0 || value > 1) {
    throw new Error(`evolve: ${field} must be a finite number in (0, 1]`)
  }
  return value
}

/**
 * Resolve and validate deployment configuration into runtime settings.
 * @param input - validated plugin configuration.
 * @returns resolved evolution settings.
 * @throws Error when any budget, command, path, tolerance, weight, or model route is invalid.
 */
export function resolveSettings(input: SettingsInput): EvolveSettings {
  const maxGenerations = resolvePositiveInt('maxGenerations', input.maxGenerations, 1)
  const maxEvaluations = resolvePositiveInt('maxEvaluations', input.maxEvaluations, 1)
  if (!Number.isFinite(input.maxCostUsd) || input.maxCostUsd <= 0) {
    throw new Error('evolve: maxCostUsd must be a positive finite number')
  }
  const populationPath = validateRelativeEnvironmentPath('populationPath', input.populationPath)
  const islandCount = resolvePositiveInt('islandCount', input.islandCount, 1)
  const elitesPerNiche = resolvePositiveInt('elitesPerNiche', input.elitesPerNiche, 1)
  const maxPopulationSize = resolvePositiveInt('maxPopulationSize', input.maxPopulationSize, 1)
  const proposalsPerGeneration = resolvePositiveInt('proposalsPerGeneration', input.proposalsPerGeneration, 1)
  const migrationInterval = resolvePositiveInt('migrationInterval', input.migrationInterval, 1)
  const processTimeoutMs = resolvePositiveInt('processTimeoutMs', input.processTimeoutMs, 1)
  const processGraceMs = resolvePositiveInt('processGraceMs', input.processGraceMs, 1)
  const maxOutputBytes = resolvePositiveInt('maxOutputBytes', input.maxOutputBytes, 1)
  const maxFileBytes = resolvePositiveInt('maxFileBytes', input.maxFileBytes, 1)
  const maxDiffBytes = resolvePositiveInt('maxDiffBytes', input.maxDiffBytes, 1)

  const perfCommand = resolveCommand('measure.perfCommand', input.measure.perfCommand)
  const timeCommand = resolveCommand('measure.timeCommand', input.measure.timeCommand)
  const repetitions = resolvePositiveInt('measure.repetitions', input.measure.repetitions, 2)
  const instructionToleranceRatio = resolveUnitRatio('measure.instructionToleranceRatio', input.measure.instructionToleranceRatio)
  const rssToleranceRatio = resolveUnitRatio('measure.rssToleranceRatio', input.measure.rssToleranceRatio)
  if (!Number.isFinite(input.measure.instructionWeight) || input.measure.instructionWeight <= 0) {
    throw new Error('evolve: measure.instructionWeight must be > 0 so ranking never relies on wall-clock time alone')
  }
  if (!Number.isFinite(input.measure.rssWeight) || input.measure.rssWeight < 0) {
    throw new Error('evolve: measure.rssWeight must be a non-negative finite number')
  }
  if (!Number.isFinite(input.measure.wallClockWeight) || input.measure.wallClockWeight < 0) {
    throw new Error('evolve: measure.wallClockWeight must be a non-negative finite number')
  }
  const cgroupRaw = input.measure.cgroupMemoryPeakPath.trim()
  if (cgroupRaw.length > 0 && (!cgroupRaw.startsWith('/') || cgroupRaw.includes('..') || cgroupRaw.includes('\\'))) {
    throw new Error('evolve: measure.cgroupMemoryPeakPath must be an absolute POSIX path without ".." or empty')
  }
  if (input.subagentProvider.trim().length === 0) {
    throw new Error('evolve: subagentProvider must be non-empty')
  }

  return {
    maxGenerations,
    maxEvaluations,
    maxCostUsd: input.maxCostUsd,
    populationPath,
    islandCount,
    elitesPerNiche,
    maxPopulationSize,
    proposalsPerGeneration,
    migrationInterval,
    measure: {
      perfCommand,
      cgroupMemoryPeakPath: cgroupRaw.length === 0 ? undefined : cgroupRaw,
      timeCommand,
      repetitions,
      instructionToleranceRatio,
      rssToleranceRatio,
      instructionWeight: input.measure.instructionWeight,
      rssWeight: input.measure.rssWeight,
      wallClockWeight: input.measure.wallClockWeight,
    },
    processTimeoutMs,
    processGraceMs,
    maxOutputBytes,
    maxFileBytes,
    maxDiffBytes,
    subagentProvider: input.subagentProvider,
    proposer: resolveModelRoute(input.proposerProvider, input.proposerModel),
  }
}
