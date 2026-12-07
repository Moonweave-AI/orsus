/**
 * Deterministic measurement harness: correctness checks through property tests and brute-force
 * differential oracles, plus performance measurement through `perf stat` instruction counts and
 * cgroup `memory.peak` (or `/usr/bin/time` fallback) across repeated runs with stability checks.
 * Wall-clock time alone is never accepted.
 * @module @moonweaveai/cantilune-experimental-evolve/measure
 */

import type { Clock } from '@moonweaveai/cantilune-util-time'
import { EvolveError } from './errors.ts'
import type { Command, FilePort, ProcessPort } from './ports.ts'
import type { MeasureSettings } from './settings.ts'
import type {
  CorrectnessResult,
  EvaluatorSpec,
  MeasurementReport,
  MeasurementSample,
  MetricSummary,
  StabilityFinding,
} from './types.ts'

/** Parsed instruction count and optional secondary wall-clock duration from `perf stat` output. */
export interface ParsedPerfStat {
  /** Retired instruction count, or `undefined` when not present in the output. */
  readonly instructions: number | undefined
  /** Optional secondary wall-clock duration in milliseconds. */
  readonly wallClockMs?: number | undefined
}

/** Parsed peak resident set size and the source that produced it. */
export interface ParsedPeakRss {
  /** Peak resident set size in bytes. */
  readonly bytes: number
  /** Telemetry source that reported peak RSS. */
  readonly source: 'cgroup-output' | 'time-v' | 'time-l'
}

/** Stability verdict produced by {@link checkStability}. */
export interface StabilityCheckResult {
  /** `true` when both instruction count and peak RSS spread stay within configured tolerances. */
  readonly stable: boolean
  /** Detailed violations; empty when `stable` is `true`. */
  readonly findings: readonly StabilityFinding[]
}

/** Runtime ports and bounds passed to {@link measureCandidate}. */
export interface MeasureRuntime {
  /** Validated measurement settings. */
  readonly measure: MeasureSettings
  /** Maximum command timeout from plugin settings. */
  readonly processTimeoutMs: number
  /** Environment process port. */
  readonly process: ProcessPort
  /** Environment file port (for cgroup `memory.peak` reads). */
  readonly files: FilePort
  /** Clock stamping measurement start and end times. */
  readonly clock: Clock
}

const INSTRUCTION_EVENT_PATTERN = /^(?:[^/\s]+\/)?instructions(?::[a-z]+)?\/?$/i
const HUMAN_INSTRUCTIONS_PATTERN = /^\s*([0-9][0-9,._ ]*)\s+(?:[^\s/]+\/)?instructions(?::[a-z]+)?\/?(?:\s|$)/i
const UNCOUNTED_INSTRUCTIONS_PATTERN = /<not (?:counted|supported)>\s*,*\s*(?:[^\s/,]+\/)?instructions(?::[a-z]+)?\/?/i
const STRUCTURED_INSTRUCTIONS_PATTERN = /\b(?:perf\.instructions|instructions)\s*[:=]\s*([0-9][0-9,_]*)\b/i
const ELAPSED_SECONDS_PATTERN = /^\s*([0-9]+(?:\.[0-9]+)?)\s+seconds\s+time\s+elapsed\b/i
const STRUCTURED_WALL_MS_PATTERN = /\bwall_clock_ms\s*[:=]\s*([0-9]+(?:\.[0-9]+)?)\b/i

const CGROUP_OUTPUT_PATTERN = /\b(?:cgroup\.memory\.peak|memory\.peak|peak_rss_bytes)\s*[:=]\s*([1-9][0-9]*)\b/i
const GNU_TIME_RSS_PATTERN = /Maximum resident set size \(kbytes\):\s*([1-9][0-9]*)/i
const BSD_TIME_RSS_PATTERN = /^\s*([1-9][0-9]*)\s+maximum resident set size\b/i
const ABS_PATH_SANITIZER = /(?:\/[A-Za-z0-9._-]+){2,}/g

function parsePositiveNumber(raw: string): number | undefined {
  const cleaned = raw.replace(/[,_\s]/g, '')
  if (cleaned.length === 0) return undefined
  const value = Number(cleaned)
  return Number.isFinite(value) && value > 0 ? value : undefined
}

function sanitizeOutputTail(stdout: string, stderr: string, maxChars = 400): string {
  const combined = `${stderr.trim()}\n${stdout.trim()}`.trim()
  if (combined.length === 0) return 'no output'
  const redacted = combined.replace(ABS_PATH_SANITIZER, '<path>')
  return redacted.length <= maxChars ? redacted : redacted.slice(redacted.length - maxChars)
}

/**
 * Parse `perf stat` CSV (`-x,`), human-readable, or structured output for retired instruction counts
 * and optional secondary wall-clock timing.
 * @param text - combined process output to parse.
 * @returns extracted instruction count and optional wall-clock milliseconds.
 * @throws EvolveError `EVOLVE_MEASUREMENT_UNPARSEABLE` when `perf stat` explicitly reports `<not counted>` or `<not supported>`.
 */
export function parsePerfStatOutput(text: string): ParsedPerfStat {
  let instructions: number | undefined
  let wallClockMs: number | undefined

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (line.length === 0 || line.startsWith('#')) continue

    if (UNCOUNTED_INSTRUCTIONS_PATTERN.test(line)) {
      throw new EvolveError('perf stat reported instructions as <not counted> or <not supported>', 'EVOLVE_MEASUREMENT_UNPARSEABLE')
    }

    // `perf stat -x,` CSV rows: value,unit,event,runtime,pct,...
    const csvParts = line.split(',')
    if (csvParts.length >= 3) {
      const rawValue = csvParts[0]?.trim() ?? ''
      const unit = csvParts[1]?.trim() ?? ''
      const eventName = csvParts[2]?.trim() ?? ''
      if (INSTRUCTION_EVENT_PATTERN.test(eventName)) {
        const parsed = parsePositiveNumber(rawValue)
        if (parsed === undefined) {
          throw new EvolveError(`perf stat CSV instruction value "${rawValue}" is not a positive number`, 'EVOLVE_MEASUREMENT_UNPARSEABLE')
        }
        instructions = parsed
        continue
      }
      if (eventName.toLowerCase().startsWith('task-clock') && unit.toLowerCase() === 'msec') {
        const parsed = parsePositiveNumber(rawValue)
        if (parsed !== undefined) wallClockMs = parsed
      }
    }

    if (instructions === undefined) {
      const humanMatch = HUMAN_INSTRUCTIONS_PATTERN.exec(rawLine)
      if (humanMatch?.[1] !== undefined) {
        const parsed = parsePositiveNumber(humanMatch[1])
        if (parsed !== undefined) instructions = parsed
      }
    }

    if (instructions === undefined) {
      const structuredMatch = STRUCTURED_INSTRUCTIONS_PATTERN.exec(line)
      if (structuredMatch?.[1] !== undefined) {
        const parsed = parsePositiveNumber(structuredMatch[1])
        if (parsed !== undefined) instructions = parsed
      }
    }

    if (wallClockMs === undefined) {
      const elapsedMatch = ELAPSED_SECONDS_PATTERN.exec(rawLine)
      if (elapsedMatch?.[1] !== undefined) {
        const seconds = Number(elapsedMatch[1])
        if (Number.isFinite(seconds) && seconds >= 0) wallClockMs = seconds * 1000
      } else {
        const wallMatch = STRUCTURED_WALL_MS_PATTERN.exec(line)
        if (wallMatch?.[1] !== undefined) {
          const ms = Number(wallMatch[1])
          if (Number.isFinite(ms) && ms >= 0) wallClockMs = ms
        }
      }
    }
  }

  return wallClockMs === undefined ? { instructions } : { instructions, wallClockMs }
}

/**
 * Parse a cgroup v2 `memory.peak` file containing a single positive byte count.
 * @param text - raw file text read from the cgroup hierarchy inside the environment.
 * @returns peak memory usage in bytes.
 * @throws EvolveError `EVOLVE_MEASUREMENT_UNPARSEABLE` when the text is not a positive integer byte count.
 */
export function parseCgroupMemoryPeak(text: string): number {
  const trimmed = text.trim()
  if (!/^[1-9][0-9]*$/.test(trimmed)) {
    throw new EvolveError('cgroup memory.peak did not contain a positive integer byte count', 'EVOLVE_MEASUREMENT_UNPARSEABLE')
  }
  const bytes = Number(trimmed)
  if (!Number.isSafeInteger(bytes) || bytes <= 0) {
    throw new EvolveError('cgroup memory.peak byte count is out of safe integer range', 'EVOLVE_MEASUREMENT_UNPARSEABLE')
  }
  return bytes
}

/**
 * Extract peak RSS in bytes from structured cgroup output, GNU `/usr/bin/time -v`, or BSD `/usr/bin/time -l`.
 * @param text - combined stdout/stderr text.
 * @returns parsed byte count and source, or `undefined` when none matched.
 */
export function parsePeakRssOutput(text: string): ParsedPeakRss | undefined {
  const cgroupMatch = CGROUP_OUTPUT_PATTERN.exec(text)
  if (cgroupMatch?.[1] !== undefined) {
    const bytes = Number(cgroupMatch[1])
    if (Number.isFinite(bytes) && bytes > 0) return { bytes, source: 'cgroup-output' }
  }
  const gnuMatch = GNU_TIME_RSS_PATTERN.exec(text)
  if (gnuMatch?.[1] !== undefined) {
    const kib = Number(gnuMatch[1])
    if (Number.isFinite(kib) && kib > 0) return { bytes: kib * 1024, source: 'time-v' }
  }
  const bsdMatch = BSD_TIME_RSS_PATTERN.exec(text)
  if (bsdMatch?.[1] !== undefined) {
    const bytes = Number(bsdMatch[1])
    if (Number.isFinite(bytes) && bytes > 0) return { bytes, source: 'time-l' }
  }
  return undefined
}

/**
 * Compute min, max, mean, median, and relative spread `(max - min) / median` over a non-empty sample list.
 * @param samples - finite numeric observations.
 * @returns summary statistics.
 * @throws EvolveError `EVOLVE_MEASUREMENT_INVALID` when `samples` is empty or contains non-finite values.
 */
export function summarizeMetric(samples: readonly number[]): MetricSummary {
  if (samples.length === 0) {
    throw new EvolveError('cannot summarize an empty measurement sample list', 'EVOLVE_MEASUREMENT_INVALID')
  }
  for (const value of samples) {
    if (!Number.isFinite(value)) {
      throw new EvolveError('measurement samples must be finite numbers', 'EVOLVE_MEASUREMENT_INVALID')
    }
  }
  const sorted = [...samples].sort((a, b) => a - b)
  const min = sorted[0]
  const max = sorted[sorted.length - 1]
  const mid = Math.floor(sorted.length / 2)
  const midValue = sorted[mid]
  const prevMidValue = sorted[mid - 1]
  if (min === undefined || max === undefined || midValue === undefined) {
    throw new EvolveError('cannot summarize an empty measurement sample list', 'EVOLVE_MEASUREMENT_INVALID')
  }
  const mean = samples.reduce((sum, value) => sum + value, 0) / samples.length
  const median = sorted.length % 2 === 1 || prevMidValue === undefined ? midValue : (prevMidValue + midValue) / 2
  const relativeSpread = median > 0 ? (max - min) / median : (max === min ? 0 : Number.POSITIVE_INFINITY)
  return {
    samples: [...samples],
    min,
    max,
    mean,
    median,
    relativeSpread,
  }
}

/**
 * Verify that repeated instruction-count and peak-RSS runs fall within configured relative spread tolerances.
 * @param instructions - instruction-count summary across repetitions.
 * @param peakRssBytes - peak RSS summary across repetitions.
 * @param tolerances - configured instruction and RSS tolerance ratios.
 * @returns stability flag and any threshold violation findings.
 */
export function checkStability(
  instructions: MetricSummary,
  peakRssBytes: MetricSummary,
  tolerances: Pick<MeasureSettings, 'instructionToleranceRatio' | 'rssToleranceRatio'>,
): StabilityCheckResult {
  const findings: StabilityFinding[] = []
  if (instructions.relativeSpread > tolerances.instructionToleranceRatio) {
    findings.push({
      metric: 'instructions',
      observedSpread: instructions.relativeSpread,
      tolerance: tolerances.instructionToleranceRatio,
      message: `instruction count spread ${(instructions.relativeSpread * 100).toFixed(2)}% exceeds tolerance ${(tolerances.instructionToleranceRatio * 100).toFixed(2)}%`,
    })
  }
  if (peakRssBytes.relativeSpread > tolerances.rssToleranceRatio) {
    findings.push({
      metric: 'peakRssBytes',
      observedSpread: peakRssBytes.relativeSpread,
      tolerance: tolerances.rssToleranceRatio,
      message: `peak RSS spread ${(peakRssBytes.relativeSpread * 100).toFixed(2)}% exceeds tolerance ${(tolerances.rssToleranceRatio * 100).toFixed(2)}%`,
    })
  }
  return { stable: findings.length === 0, findings }
}

/**
 * Compute the dimensionless composite fitness score of a candidate relative to the seed (`seed = 1.0`, higher is better).
 * Requires positive `instructionWeight` and valid instruction + peak RSS summaries so ranking never uses wall-clock alone.
 * @param candidate - stable candidate measurement report.
 * @param seed - stable seed baseline measurement report.
 * @param weights - configured metric weights.
 * @returns composite fitness score (> 1.0 indicates improvement over seed).
 * @throws EvolveError `EVOLVE_MEASUREMENT_INVALID` when required deterministic metrics or weights are missing.
 */
export function computeCompositeScore(
  candidate: MeasurementReport,
  seed: MeasurementReport,
  weights: Pick<MeasureSettings, 'instructionWeight' | 'rssWeight' | 'wallClockWeight'>,
): number {
  if (!(weights.instructionWeight > 0)) {
    throw new EvolveError('instructionWeight must be > 0; wall-clock time alone cannot rank candidates', 'EVOLVE_MEASUREMENT_INVALID')
  }
  if (
    candidate.instructions === undefined ||
    candidate.peakRssBytes === undefined ||
    seed.instructions === undefined ||
    seed.peakRssBytes === undefined
  ) {
    throw new EvolveError('both candidate and seed reports must include instruction counts and peak RSS', 'EVOLVE_MEASUREMENT_INVALID')
  }
  const instructionRatio = candidate.instructions.median / seed.instructions.median
  const rssRatio = candidate.peakRssBytes.median / seed.peakRssBytes.median
  let weightedSum = weights.instructionWeight * instructionRatio + weights.rssWeight * rssRatio
  let totalWeight = weights.instructionWeight + weights.rssWeight

  if (
    weights.wallClockWeight > 0 &&
    candidate.wallClockMs !== undefined &&
    seed.wallClockMs !== undefined &&
    seed.wallClockMs.median > 0
  ) {
    weightedSum += weights.wallClockWeight * (candidate.wallClockMs.median / seed.wallClockMs.median)
    totalWeight += weights.wallClockWeight
  }

  const normalizedCost = weightedSum / totalWeight
  if (!Number.isFinite(normalizedCost) || normalizedCost <= 0) {
    throw new EvolveError('computed composite cost was not a positive finite number', 'EVOLVE_MEASUREMENT_INVALID')
  }
  return 1 / normalizedCost
}

/**
 * Validate an {@link EvaluatorSpec} before running any subprocess in the environment.
 * @param spec - evaluator specification to validate.
 * @throws EvolveError `EVOLVE_OPTIONS_INVALID` when commands or timeouts are missing or malformed.
 */
export function validateEvaluatorSpec(spec: EvaluatorSpec): void {
  if (spec.propertyTestCommand === undefined && spec.differentialOracleCommand === undefined) {
    throw new EvolveError(
      'evaluator must provide at least one of propertyTestCommand or differentialOracleCommand',
      'EVOLVE_OPTIONS_INVALID',
    )
  }
  if (spec.benchmarkCommand[0].trim().length === 0) {
    throw new EvolveError('evaluator.benchmarkCommand must start with a non-empty program', 'EVOLVE_OPTIONS_INVALID')
  }
  if (spec.propertyTestCommand !== undefined && spec.propertyTestCommand[0].trim().length === 0) {
    throw new EvolveError('evaluator.propertyTestCommand must start with a non-empty program', 'EVOLVE_OPTIONS_INVALID')
  }
  if (spec.differentialOracleCommand !== undefined && spec.differentialOracleCommand[0].trim().length === 0) {
    throw new EvolveError('evaluator.differentialOracleCommand must start with a non-empty program', 'EVOLVE_OPTIONS_INVALID')
  }
  if (spec.timeoutMs !== undefined && (!Number.isInteger(spec.timeoutMs) || spec.timeoutMs < 1)) {
    throw new EvolveError('evaluator.timeoutMs must be a positive integer when set', 'EVOLVE_OPTIONS_INVALID')
  }
}

async function runCorrectnessStage(
  stage: 'property-test' | 'differential-oracle',
  argv: Command,
  cwd: string,
  timeoutMs: number,
  signal: AbortSignal,
  process: ProcessPort,
): Promise<CorrectnessResult> {
  const result = await process.run({ argv, cwd, timeoutMs, signal })
  if (result.timedOut) {
    return {
      passed: false,
      failureStage: stage,
      exitCode: result.exitCode,
      timedOut: true,
      message: `${stage} timed out after ${timeoutMs}ms: ${sanitizeOutputTail(result.stdout, result.stderr)}`,
    }
  }
  if (result.exitCode !== 0) {
    return {
      passed: false,
      failureStage: stage,
      exitCode: result.exitCode,
      timedOut: false,
      message: `${stage} exited with code ${result.exitCode ?? 'signal'}: ${sanitizeOutputTail(result.stdout, result.stderr)}`,
    }
  }
  return { passed: true }
}

function assertLive(signal: AbortSignal): void {
  if (signal.aborted) throw new EvolveError('evolution was aborted', 'EVOLVE_ABORTED')
}

/**
 * Execute correctness checks (property tests and brute-force differential oracle) followed by
 * repeated deterministic performance measurements (`perf stat` instruction counts and cgroup/time peak RSS)
 * inside the Session's environment.
 * @param spec - evaluator commands and wrapper mode.
 * @param cwd - working directory inside the environment.
 * @param signal - cancellation signal.
 * @param runtime - measurement settings, ports, and clock.
 * @returns deterministic measurement report with correctness, statistics, and stability verdict.
 * @throws EvolveError on invalid spec, missing tools, missing deterministic metrics, or abort.
 */
export async function measureCandidate(
  spec: EvaluatorSpec,
  cwd: string,
  signal: AbortSignal,
  runtime: MeasureRuntime,
): Promise<MeasurementReport> {
  validateEvaluatorSpec(spec)
  assertLive(signal)

  const startedAt = runtime.clock.now().getTime()
  const timeoutMs = spec.timeoutMs === undefined
    ? runtime.processTimeoutMs
    : Math.min(spec.timeoutMs, runtime.processTimeoutMs)

  if (spec.propertyTestCommand !== undefined) {
    const propertyResult = await runCorrectnessStage('property-test', spec.propertyTestCommand, cwd, timeoutMs, signal, runtime.process)
    if (!propertyResult.passed) {
      return {
        correctness: propertyResult,
        stable: false,
        samples: [],
        stabilityFindings: [],
        startedAt,
        endedAt: runtime.clock.now().getTime(),
      }
    }
  }

  if (spec.differentialOracleCommand !== undefined) {
    const oracleResult = await runCorrectnessStage('differential-oracle', spec.differentialOracleCommand, cwd, timeoutMs, signal, runtime.process)
    if (!oracleResult.passed) {
      return {
        correctness: oracleResult,
        stable: false,
        samples: [],
        stabilityFindings: [],
        startedAt,
        endedAt: runtime.clock.now().getTime(),
      }
    }
  }

  const benchmarkArgv: Command = spec.measureWrapper === 'direct'
    ? spec.benchmarkCommand
    : [...runtime.measure.perfCommand, '--', ...spec.benchmarkCommand]

  const samples: MeasurementSample[] = []
  for (let rep = 0; rep < runtime.measure.repetitions; rep++) {
    assertLive(signal)
    const runResult = await runtime.process.run({
      argv: benchmarkArgv,
      cwd,
      timeoutMs,
      signal,
    })
    if (runResult.timedOut || runResult.exitCode !== 0) {
      return {
        correctness: {
          passed: false,
          failureStage: 'benchmark',
          exitCode: runResult.exitCode,
          timedOut: runResult.timedOut,
          message: runResult.timedOut
            ? `benchmark timed out after ${timeoutMs}ms`
            : `benchmark exited with code ${runResult.exitCode ?? 'signal'}: ${sanitizeOutputTail(runResult.stdout, runResult.stderr)}`,
        },
        stable: false,
        samples: [],
        stabilityFindings: [],
        startedAt,
        endedAt: runtime.clock.now().getTime(),
      }
    }

    const combinedOutput = `${runResult.stdout}\n${runResult.stderr}`
    const perf = parsePerfStatOutput(combinedOutput)
    if (perf.instructions === undefined) {
      throw new EvolveError(
        'benchmark measurement did not produce perf stat instruction counts; wall-clock time alone is refused',
        'EVOLVE_MEASUREMENT_UNPARSEABLE',
      )
    }

    let rssBytes: number | undefined
    let rssSource: MeasurementSample['rssSource'] | undefined

    const inlineRss = parsePeakRssOutput(combinedOutput)
    if (inlineRss !== undefined) {
      rssBytes = inlineRss.bytes
      rssSource = inlineRss.source
    } else if (runtime.measure.cgroupMemoryPeakPath !== undefined) {
      const cgroupText = await runtime.files.readTextOptional(runtime.measure.cgroupMemoryPeakPath, cwd, signal)
      if (cgroupText !== undefined) {
        rssBytes = parseCgroupMemoryPeak(cgroupText)
        rssSource = 'cgroup-file'
      }
    }

    if (rssBytes === undefined) {
      const timeArgv: Command = [...runtime.measure.timeCommand, ...spec.benchmarkCommand]
      const timeResult = await runtime.process.run({
        argv: timeArgv,
        cwd,
        timeoutMs,
        signal,
      })
      if (timeResult.timedOut || timeResult.exitCode !== 0) {
        return {
          correctness: {
            passed: false,
            failureStage: 'benchmark',
            exitCode: timeResult.exitCode,
            timedOut: timeResult.timedOut,
            message: timeResult.timedOut
              ? `peak RSS fallback timed out after ${timeoutMs}ms`
              : `peak RSS fallback exited with code ${timeResult.exitCode ?? 'signal'}`,
          },
          stable: false,
          samples: [],
          stabilityFindings: [],
          startedAt,
          endedAt: runtime.clock.now().getTime(),
        }
      }
      const fallbackRss = parsePeakRssOutput(`${timeResult.stdout}\n${timeResult.stderr}`)
      if (fallbackRss !== undefined) {
        rssBytes = fallbackRss.bytes
        rssSource = fallbackRss.source
      }
    }

    if (rssBytes === undefined || rssSource === undefined) {
      throw new EvolveError(
        'benchmark measurement did not produce cgroup memory.peak or /usr/bin/time peak RSS; wall-clock time alone is refused',
        'EVOLVE_MEASUREMENT_UNPARSEABLE',
      )
    }

    samples.push({
      instructions: perf.instructions,
      peakRssBytes: rssBytes,
      rssSource,
      ...(perf.wallClockMs === undefined ? {} : { wallClockMs: perf.wallClockMs }),
    })
  }

  const instructions = summarizeMetric(samples.map(sample => sample.instructions))
  const peakRssBytes = summarizeMetric(samples.map(sample => sample.peakRssBytes))
  const wallValues = samples.map(sample => sample.wallClockMs).filter((value): value is number => value !== undefined)
  const wallClockMs = wallValues.length === samples.length ? summarizeMetric(wallValues) : undefined
  const stability = checkStability(instructions, peakRssBytes, runtime.measure)

  return {
    correctness: { passed: true },
    stable: stability.stable,
    samples,
    instructions,
    peakRssBytes,
    ...(wallClockMs === undefined ? {} : { wallClockMs }),
    stabilityFindings: stability.findings,
    startedAt,
    endedAt: runtime.clock.now().getTime(),
  }
}
