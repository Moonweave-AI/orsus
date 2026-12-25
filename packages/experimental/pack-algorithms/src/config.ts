/**
 * Validated plugin configuration for `@moonweaveai/orsus-experimental-pack-algorithms`.
 * @module @moonweaveai/orsus-experimental-pack-algorithms/config
 */

import z from '@moonweaveai/schemastery'
import { AlgorithmsPackError } from './errors.ts'

/** Deployment configuration of `@moonweaveai/orsus-experimental-pack-algorithms`; every field has a default. */
export interface Config {
  /** Program and arguments that wrap benchmark execution with `perf stat` instruction counting. */
  perfCommand: string[]
  /** Absolute POSIX path to cgroup v2 `memory.peak` inside the environment; empty string disables direct cgroup reads. */
  cgroupMemoryPeakPath: string
  /** Fallback command (such as `/usr/bin/time -v`) capturing peak RSS when cgroup `memory.peak` is unavailable. */
  timeCommand: string[]
  /** Default repeated benchmark executions per candidate (at least 2 for stability checks). */
  defaultRepetitions: number
  /** Maximum accepted relative spread `(max - min) / median` for instruction counts, in `(0, 1]`. */
  instructionToleranceRatio: number
  /** Maximum accepted relative spread `(max - min) / median` for peak RSS bytes, in `(0, 1]`. */
  rssToleranceRatio: number
  /** Positive composite score weight for normalized instruction counts. */
  instructionWeight: number
  /** Non-negative composite score weight for normalized peak RSS bytes. */
  rssWeight: number
  /** Optional non-negative secondary weight for wall-clock duration; never used alone. */
  wallClockWeight: number
  /** Default subprocess timeout in milliseconds for harness and benchmark commands. */
  defaultTimeoutMs: number
  /** Default deterministic PRNG seed used by differential oracle harnesses. */
  defaultOracleSeed: number
  /** Default number of random differential test cases generated per oracle run. */
  defaultOracleCases: number
  /** Default width in pixels for generated complexity plots. */
  defaultPlotWidth: number
  /** Default height in pixels for generated complexity plots. */
  defaultPlotHeight: number
  /** Maximum accepted solver model input size in UTF-8 bytes. */
  maxSolverInputBytes: number
}

/** Config as written in `cordis.yml`; omitted fields receive the defaults of {@link Config}. */
export type ConfigInput = Partial<Config>

const commandSchema = (...argv: string[]): z<string[]> => z.array(z.string().min(1)).min(1).default(argv)
const integerFrom = (least: number, value: number): z<number> => z.number().step(1).min(least).default(value)
const spreadRatio = (value: number): z<number> => z.number().min(0.0001).max(1).default(value)

/** Validated loader configuration schema. */
export const Config: z<ConfigInput, Config> = z.object({
  perfCommand: commandSchema('perf', 'stat', '-x,', '-e', 'instructions'),
  cgroupMemoryPeakPath: z.string().default('/sys/fs/cgroup/memory.peak'),
  timeCommand: commandSchema('/usr/bin/time', '-v'),
  defaultRepetitions: integerFrom(2, 3),
  instructionToleranceRatio: spreadRatio(0.02),
  rssToleranceRatio: spreadRatio(0.05),
  instructionWeight: z.number().min(0.0001).default(1),
  rssWeight: z.number().min(0).default(0.25),
  wallClockWeight: z.number().min(0).default(0),
  defaultTimeoutMs: integerFrom(1, 120_000),
  defaultOracleSeed: integerFrom(0, 20261205),
  defaultOracleCases: integerFrom(1, 500),
  defaultPlotWidth: integerFrom(120, 720),
  defaultPlotHeight: integerFrom(120, 420),
  maxSolverInputBytes: integerFrom(1024, 4_194_304),
})

/** Resolved, immutable plugin settings produced once at load. */
export interface ResolvedConfig {
  /** Command prefix invoking `perf stat` instruction counting. */
  readonly perfCommand: readonly [string, ...string[]]
  /** Absolute POSIX path to cgroup v2 `memory.peak`, or empty string when disabled. */
  readonly cgroupMemoryPeakPath: string
  /** Fallback command prefix capturing peak RSS. */
  readonly timeCommand: readonly [string, ...string[]]
  /** Repeated benchmark executions per candidate (at least 2). */
  readonly defaultRepetitions: number
  /** Maximum relative spread for instruction counts, in `(0, 1]`. */
  readonly instructionToleranceRatio: number
  /** Maximum relative spread for peak RSS bytes, in `(0, 1]`. */
  readonly rssToleranceRatio: number
  /** Positive weight for instruction counts. */
  readonly instructionWeight: number
  /** Non-negative weight for peak RSS bytes. */
  readonly rssWeight: number
  /** Non-negative secondary weight for wall-clock duration. */
  readonly wallClockWeight: number
  /** Default command timeout in milliseconds. */
  readonly defaultTimeoutMs: number
  /** Default deterministic PRNG seed for differential oracles. */
  readonly defaultOracleSeed: number
  /** Default number of random cases generated per differential oracle run. */
  readonly defaultOracleCases: number
  /** Default complexity plot width in pixels. */
  readonly defaultPlotWidth: number
  /** Default complexity plot height in pixels. */
  readonly defaultPlotHeight: number
  /** Largest solver input accepted in UTF-8 bytes. */
  readonly maxSolverInputBytes: number
}

const KNOWN_CONFIG_KEYS: readonly string[] = [
  'perfCommand',
  'cgroupMemoryPeakPath',
  'timeCommand',
  'defaultRepetitions',
  'instructionToleranceRatio',
  'rssToleranceRatio',
  'instructionWeight',
  'rssWeight',
  'wallClockWeight',
  'defaultTimeoutMs',
  'defaultOracleSeed',
  'defaultOracleCases',
  'defaultPlotWidth',
  'defaultPlotHeight',
  'maxSolverInputBytes',
]

function fail(key: string, rule: string): never {
  throw new AlgorithmsPackError(`pack-algorithms: ${key} ${rule}`, 'ALGORITHMS_CONFIG_INVALID')
}

function validateCommand(key: string, argv: readonly string[]): readonly [string, ...string[]] {
  if (argv.length === 0) fail(key, 'must contain at least one argument')
  const trimmed = argv.map(part => part.trim())
  if (trimmed.some(part => part.length === 0)) fail(key, 'must not contain empty arguments')
  const [first, ...rest] = trimmed
  if (first === undefined) fail(key, 'must contain at least one argument')
  return [first, ...rest]
}

function validateRatio(key: string, value: number): number {
  if (!Number.isFinite(value) || value <= 0 || value > 1) fail(key, 'must be a finite number in (0, 1]')
  return value
}

function validatePositiveInt(key: string, value: number, min = 1): number {
  if (!Number.isInteger(value) || value < min) fail(key, `must be an integer >= ${min}`)
  return value
}

/**
 * Validate plugin configuration loudly at load, rejecting unknown keys and invalid bounds before anything mounts.
 * @param config - loader configuration with defaults applied.
 * @returns immutable validated settings.
 * @throws AlgorithmsPackError `ALGORITHMS_CONFIG_INVALID` when any key is unknown or out of range.
 */
export function resolveConfig(config: Config): ResolvedConfig {
  const unknownKey = Object.keys(config).find(key => !KNOWN_CONFIG_KEYS.includes(key))
  if (unknownKey !== undefined) fail(unknownKey, 'is an unknown configuration key')

  const perfCommand = validateCommand('perfCommand', config.perfCommand)
  const timeCommand = validateCommand('timeCommand', config.timeCommand)
  const cgroupMemoryPeakPath = config.cgroupMemoryPeakPath.trim()
  if (cgroupMemoryPeakPath.length > 0 && (!cgroupMemoryPeakPath.startsWith('/') || cgroupMemoryPeakPath.includes('..'))) {
    fail('cgroupMemoryPeakPath', 'must be an empty string or an absolute POSIX path without ".."')
  }
  if (!Number.isFinite(config.instructionWeight) || config.instructionWeight <= 0) {
    fail('instructionWeight', 'must be > 0 so ranking never relies on wall-clock time alone')
  }
  if (!Number.isFinite(config.rssWeight) || config.rssWeight < 0) {
    fail('rssWeight', 'must be a finite number >= 0')
  }
  if (!Number.isFinite(config.wallClockWeight) || config.wallClockWeight < 0) {
    fail('wallClockWeight', 'must be a finite number >= 0')
  }

  return {
    perfCommand,
    cgroupMemoryPeakPath,
    timeCommand,
    defaultRepetitions: validatePositiveInt('defaultRepetitions', config.defaultRepetitions, 2),
    instructionToleranceRatio: validateRatio('instructionToleranceRatio', config.instructionToleranceRatio),
    rssToleranceRatio: validateRatio('rssToleranceRatio', config.rssToleranceRatio),
    instructionWeight: config.instructionWeight,
    rssWeight: config.rssWeight,
    wallClockWeight: config.wallClockWeight,
    defaultTimeoutMs: validatePositiveInt('defaultTimeoutMs', config.defaultTimeoutMs, 1),
    defaultOracleSeed: validatePositiveInt('defaultOracleSeed', config.defaultOracleSeed, 0),
    defaultOracleCases: validatePositiveInt('defaultOracleCases', config.defaultOracleCases, 1),
    defaultPlotWidth: validatePositiveInt('defaultPlotWidth', config.defaultPlotWidth, 120),
    defaultPlotHeight: validatePositiveInt('defaultPlotHeight', config.defaultPlotHeight, 120),
    maxSolverInputBytes: validatePositiveInt('maxSolverInputBytes', config.maxSolverInputBytes, 1024),
  }
}
