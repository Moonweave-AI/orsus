/**
 * Differential oracle, property-test harness, and counter-based evaluator builders compatible with
 * `ctx.evolve` (`EvaluatorSpec` + `MeasureConfig`) and `ctx.verifiers` (`executable` verifier).
 * @module @moonweaveai/cantilune-experimental-pack-algorithms/harness
 */

import type { Command, EvaluatorSpec, MeasureConfig, MeasureWrapperMode } from '@moonweaveai/cantilune-experimental-evolve'
import type { ExecutableArtifact } from '@moonweaveai/cantilune-experimental-verify'
import { assertNever } from '@moonweaveai/cantilune-util-values'
import type { ResolvedConfig } from './config.ts'
import { AlgorithmsPackError } from './errors.ts'

/** Supported implementation languages for differential harnesses. */
export type TargetLanguage = 'cpp23' | 'rust' | 'python' | 'node'

/** Compiler sanitizer configuration for C++23 differential and property builds. */
export type SanitizerMode = 'none' | 'asan-ubsan' | 'tsan'

/** Request passed to {@link buildDifferentialHarness}. */
export interface DifferentialHarnessRequest {
  /** Implementation language of the candidate and oracle. */
  readonly language: TargetLanguage
  /** Workspace-relative POSIX path to the candidate source or executable. */
  readonly candidatePath: string
  /** Workspace-relative POSIX path to the brute-force reference oracle source or executable. */
  readonly oraclePath: string
  /** Deterministic PRNG seed for generated test inputs; defaults to plugin config `defaultOracleSeed`. */
  readonly seed?: number | undefined
  /** Number of seeded pseudo-random cases to compare; defaults to plugin config `defaultOracleCases`. */
  readonly randomCases?: number | undefined
  /** Explicit serialized edge-case inputs checked before random cases. */
  readonly edgeCases?: readonly string[] | undefined
  /** Maximum synthetic input size `n` generated for random oracle cases (default `64`). */
  readonly maxInputSize?: number | undefined
  /** Sanitizer flags for `cpp23` builds; defaults to `'asan-ubsan'` for C++23 and `'none'` otherwise. */
  readonly sanitizer?: SanitizerMode | undefined
  /** Optional explicit property-test command; when omitted, a property command runs alongside the oracle driver. */
  readonly propertyTestCommand?: Command | undefined
  /** Optional custom generator command emitting one test input per invocation; when omitted, built-in seeded generator runs. */
  readonly generatorCommand?: Command | undefined
  /** Relative path where the generated harness driver script is written (default `.algorithms/diff-harness.mjs`). */
  readonly harnessScriptPath?: string | undefined
  /** Per-command timeout in milliseconds; defaults to plugin config `defaultTimeoutMs`. */
  readonly timeoutMs?: number | undefined
}

/** Resolved differential oracle and property-test harness ready for `ctx.evolve` and `ctx.verifiers`. */
export interface DifferentialHarnessSpec {
  /** Target implementation language. */
  readonly language: TargetLanguage
  /** Deterministic PRNG seed used by the harness. */
  readonly seed: number
  /** Number of seeded random cases compared against the reference oracle. */
  readonly randomCases: number
  /** Explicit edge cases checked prior to random cases. */
  readonly edgeCases: readonly string[]
  /** Maximum synthetic input size for generated cases. */
  readonly maxInputSize: number
  /** Compiler sanitizer mode applied to C++23 builds. */
  readonly sanitizer: SanitizerMode
  /** Optional compilation command for compiled languages (`cpp23` or `rust`). */
  readonly compileCommand?: Command | undefined
  /** Relative POSIX path for writing `harnessScript` inside the environment workspace. */
  readonly harnessScriptPath: string
  /** Self-contained deterministic Node driver script comparing candidate output against brute-force oracle output. */
  readonly harnessScript: string
  /** Command executing the differential oracle harness (`EvaluatorSpec.differentialOracleCommand`). */
  readonly differentialOracleCommand: Command
  /** Command executing property tests (`EvaluatorSpec.propertyTestCommand`). */
  readonly propertyTestCommand: Command
  /** Artifact directly accepted by `ctx.verifiers.verify('executable', artifact, options)`. */
  readonly verifierArtifact: ExecutableArtifact
}

/** Request passed to {@link buildInstructionCountEvaluator}. */
export interface InstructionCountEvaluatorRequest {
  /** Benchmark command executed under `perf stat` and cgroup/time peak RSS measurement. */
  readonly benchmarkCommand: Command
  /** Optional differential harness supplying `differentialOracleCommand` and `propertyTestCommand`. */
  readonly harness?: DifferentialHarnessSpec | undefined
  /** Explicit property-test command overriding or supplementing `harness.propertyTestCommand`. */
  readonly propertyTestCommand?: Command | undefined
  /** Explicit brute-force differential oracle command overriding or supplementing `harness.differentialOracleCommand`. */
  readonly differentialOracleCommand?: Command | undefined
  /** Measurement wrapper mode (`'perf-stat'` default wraps with `perfCommand`; `'direct'` parses telemetry emitted directly). */
  readonly measureWrapper?: MeasureWrapperMode | undefined
  /** Repeated benchmark executions per candidate (at least 2). */
  readonly repetitions?: number | undefined
  /** Maximum relative spread `(max - min) / median` accepted for instruction counts, in `(0, 1]`. */
  readonly instructionToleranceRatio?: number | undefined
  /** Maximum relative spread `(max - min) / median` accepted for peak RSS bytes, in `(0, 1]`. */
  readonly rssToleranceRatio?: number | undefined
  /** Positive composite score weight for normalized retired instruction counts; must be > 0. */
  readonly instructionWeight?: number | undefined
  /** Non-negative composite score weight for normalized peak RSS bytes. */
  readonly rssWeight?: number | undefined
  /** Optional non-negative secondary weight for wall-clock time; never accepted as the sole metric. */
  readonly wallClockWeight?: number | undefined
  /** Optional override for `perf stat` command prefix. */
  readonly perfCommand?: readonly string[] | undefined
  /** Optional override for cgroup v2 `memory.peak` path; empty string disables direct file lookup. */
  readonly cgroupMemoryPeakPath?: string | undefined
  /** Optional override for `/usr/bin/time` fallback command prefix. */
  readonly timeCommand?: readonly string[] | undefined
  /** Optional per-command timeout override in milliseconds. */
  readonly timeoutMs?: number | undefined
}

/** Counter-based evaluation plan directly consumable by `ctx.evolve`. */
export interface InstructionCountEvaluatorPlan {
  /** Evaluator specification assignable to `EvolveRunRequest.evaluator`. */
  readonly evaluator: EvaluatorSpec
  /** Validated `MeasureConfig` assignable to `evolve.Config.measure`. */
  readonly measure: MeasureConfig
}

/** Subset of {@link ResolvedConfig} providing defaults for harness and evaluator builders. */
export type HarnessDefaults = Pick<
  ResolvedConfig,
  | 'perfCommand'
  | 'cgroupMemoryPeakPath'
  | 'timeCommand'
  | 'defaultRepetitions'
  | 'instructionToleranceRatio'
  | 'rssToleranceRatio'
  | 'instructionWeight'
  | 'rssWeight'
  | 'wallClockWeight'
  | 'defaultTimeoutMs'
  | 'defaultOracleSeed'
  | 'defaultOracleCases'
>

const DEFAULT_HARNESS_DEFAULTS: HarnessDefaults = {
  perfCommand: ['perf', 'stat', '-x,', '-e', 'instructions'],
  cgroupMemoryPeakPath: '/sys/fs/cgroup/memory.peak',
  timeCommand: ['/usr/bin/time', '-v'],
  defaultRepetitions: 3,
  instructionToleranceRatio: 0.02,
  rssToleranceRatio: 0.05,
  instructionWeight: 1,
  rssWeight: 0.25,
  wallClockWeight: 0,
  defaultTimeoutMs: 120_000,
  defaultOracleSeed: 20261205,
  defaultOracleCases: 500,
}

const DEFAULT_EDGE_CASES: readonly string[] = [
  '0\n',
  '1\n0\n',
  '2\n0 0\n',
  '4\n-1000000000 1000000000 -1000000000 1000000000\n',
  '5\n5 4 3 2 1\n',
]

function failSpec(message: string): never {
  throw new AlgorithmsPackError(`pack-algorithms: ${message}`, 'ALGORITHMS_SPEC_INVALID')
}

function validateRelativePath(label: string, raw: string): string {
  const trimmed = raw.trim()
  if (trimmed.length === 0) failSpec(`${label} must not be empty`)
  if (trimmed.startsWith('/') || trimmed.includes('\\') || trimmed.includes('\0')) {
    failSpec(`${label} must be a relative POSIX path inside the workspace`)
  }
  const segments = trimmed.split('/')
  if (segments.some(segment => segment.length === 0 || segment === '.' || segment === '..')) {
    failSpec(`${label} must not contain ".", "..", or empty path segments`)
  }
  return trimmed
}

function validateCommandTuple(label: string, argv: readonly string[]): Command {
  if (argv.length === 0) failSpec(`${label} must contain at least one argument`)
  if (argv.length > 64) failSpec(`${label} must contain at most 64 arguments`)
  const cleaned = argv.map(part => part.trim())
  if (cleaned.some(part => part.length === 0)) failSpec(`${label} must not contain empty arguments`)
  const [program, ...rest] = cleaned
  if (program === undefined) failSpec(`${label} must contain at least one argument`)
  return [program, ...rest]
}

function resolveCompileCommand(language: TargetLanguage, candidatePath: string, sanitizer: SanitizerMode): Command | undefined {
  switch (language) {
    case 'cpp23': {
      const sanitizerFlags: string[] = sanitizer === 'asan-ubsan'
        ? ['-fsanitize=address,undefined', '-fno-omit-frame-pointer']
        : sanitizer === 'tsan'
          ? ['-fsanitize=thread', '-fno-omit-frame-pointer']
          : []
      return ['g++', '-std=c++23', '-O2', '-Wall', '-Wextra', ...sanitizerFlags, candidatePath, '-o', '.algorithms/candidate']
    }
    case 'rust':
      return ['cargo', 'build', '--release']
    case 'python':
    case 'node':
      return undefined
    default:
      return assertNever(language, 'resolveCompileCommand')
  }
}

function runnerArgvFor(language: TargetLanguage, targetPath: string): readonly string[] {
  switch (language) {
    case 'cpp23':
    case 'rust':
      return [`./${targetPath}`]
    case 'python':
      return ['python3', targetPath]
    case 'node':
      return ['node', targetPath]
    default:
      return assertNever(language, 'runnerArgvFor')
  }
}

function generateHarnessScript(config: {
  readonly candidateArgv: readonly string[]
  readonly oracleArgv: readonly string[]
  readonly seed: number
  readonly randomCases: number
  readonly maxInputSize: number
  readonly edgeCases: readonly string[]
  readonly generatorArgv?: readonly string[] | undefined
}): string {
  const payload = JSON.stringify(config, null, 2)
  return [
    "import { spawnSync } from 'node:child_process'",
    '',
    `const CONFIG = ${payload}`,
    '',
    'function mulberry32(seed) {',
    '  let state = seed >>> 0',
    '  return () => {',
    '    state = (state + 0x6d2b79f5) >>> 0',
    '    let t = Math.imul(state ^ (state >>> 15), 1 | state)',
    '    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t',
    '    return ((t ^ (t >>> 14)) >>> 0) / 4294967296',
    '  }',
    '}',
    '',
    'function generateCase(rng, maxSize) {',
    '  const n = Math.floor(rng() * (maxSize + 1))',
    '  const values = []',
    '  for (let i = 0; i < n; i += 1) {',
    '    values.push(Math.floor(rng() * 41) - 20)',
    '  }',
    '  return `${n}\\n${values.join(" ")}\\n`',
    '}',
    '',
    'function runProgram(argv, input) {',
    '  const res = spawnSync(argv[0], argv.slice(1), { input, encoding: "utf8" })',
    '  if (res.error) throw res.error',
    '  return res',
    '}',
    '',
    'const mode = process.argv.includes("--properties") ? "properties" : "oracle"',
    'const rng = mulberry32(CONFIG.seed)',
    'const cases = [...CONFIG.edgeCases]',
    'for (let i = 0; i < CONFIG.randomCases; i += 1) {',
    '  if (CONFIG.generatorArgv) {',
    '    const gen = runProgram(CONFIG.generatorArgv, String(CONFIG.seed + i))',
    '    if (gen.status !== 0) {',
    '      console.error(`generator failed on case ${i}: exit ${gen.status}`)',
    '      process.exit(1)',
    '    }',
    '    cases.push(gen.stdout)',
    '  } else {',
    '    cases.push(generateCase(rng, CONFIG.maxInputSize))',
    '  }',
    '}',
    '',
    'for (let index = 0; index < cases.length; index += 1) {',
    '  const input = cases[index]',
    '  const cand = runProgram(CONFIG.candidateArgv, input)',
    '  if (cand.status !== 0) {',
    '    console.error(`candidate exited ${cand.status} on case ${index} (seed=${CONFIG.seed}): ${cand.stderr.trim()}`)',
    '    process.exit(1)',
    '  }',
    '  if (mode === "properties") {',
    '    const repeat = runProgram(CONFIG.candidateArgv, input)',
    '    if (repeat.status !== 0 || repeat.stdout.trim() !== cand.stdout.trim()) {',
    '      console.error(`candidate non-deterministic on case ${index} (seed=${CONFIG.seed})`)',
    '      process.exit(1)',
    '    }',
    '    continue',
    '  }',
    '  const ref = runProgram(CONFIG.oracleArgv, input)',
    '  if (ref.status !== 0) {',
    '    console.error(`oracle exited ${ref.status} on case ${index} (seed=${CONFIG.seed}): ${ref.stderr.trim()}`)',
    '    process.exit(1)',
    '  }',
    '  if (cand.stdout.trim() !== ref.stdout.trim()) {',
    '    console.error(`counterexample at case ${index} (seed=${CONFIG.seed}): expected=${JSON.stringify(ref.stdout.trim())} actual=${JSON.stringify(cand.stdout.trim())} input=${JSON.stringify(input)}`)',
    '    process.exit(1)',
    '  }',
    '}',
    'console.log(`passed ${cases.length} ${mode} cases (seed=${CONFIG.seed})`)',
    '',
  ].join('\n')
}

/**
 * Build a deterministic differential oracle and property-test harness comparing an optimized candidate
 * against a brute-force reference oracle, ready for `ctx.evolve` and `ctx.verifiers`.
 * @param request - language, candidate/oracle paths, seed, edge cases, random count, and sanitizer mode.
 * @param defaults - optional plugin defaults from {@link ResolvedConfig}.
 * @returns deterministic harness specification, runnable driver script, and `executable` verifier artifact.
 * @throws AlgorithmsPackError `ALGORITHMS_SPEC_INVALID` when paths, counts, or commands are invalid.
 */
export function buildDifferentialHarness(
  request: DifferentialHarnessRequest,
  defaults: HarnessDefaults = DEFAULT_HARNESS_DEFAULTS,
): DifferentialHarnessSpec {
  const candidatePath = validateRelativePath('candidatePath', request.candidatePath)
  const oraclePath = validateRelativePath('oraclePath', request.oraclePath)
  const harnessScriptPath = validateRelativePath('harnessScriptPath', request.harnessScriptPath ?? '.algorithms/diff-harness.mjs')
  const seed = request.seed ?? defaults.defaultOracleSeed
  if (!Number.isInteger(seed) || seed < 0) failSpec('seed must be a non-negative integer')
  const randomCases = request.randomCases ?? defaults.defaultOracleCases
  if (!Number.isInteger(randomCases) || randomCases < 1) failSpec('randomCases must be a positive integer')
  const maxInputSize = request.maxInputSize ?? 64
  if (!Number.isInteger(maxInputSize) || maxInputSize < 1) failSpec('maxInputSize must be a positive integer')
  const timeoutMs = request.timeoutMs ?? defaults.defaultTimeoutMs
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1) failSpec('timeoutMs must be a positive integer')

  const sanitizer: SanitizerMode = request.sanitizer ?? (request.language === 'cpp23' ? 'asan-ubsan' : 'none')
  if (request.language !== 'cpp23' && sanitizer !== 'none') {
    failSpec(`sanitizer "${sanitizer}" is only supported for cpp23 targets`)
  }

  const edgeCases = request.edgeCases !== undefined ? [...request.edgeCases] : [...DEFAULT_EDGE_CASES]
  const generatorArgv = request.generatorCommand === undefined
    ? undefined
    : validateCommandTuple('generatorCommand', request.generatorCommand)

  const compileCommand = resolveCompileCommand(request.language, candidatePath, sanitizer)
  const harnessScript = generateHarnessScript({
    candidateArgv: runnerArgvFor(request.language, candidatePath),
    oracleArgv: runnerArgvFor(request.language, oraclePath),
    seed,
    randomCases,
    maxInputSize,
    edgeCases,
    generatorArgv,
  })

  const differentialOracleCommand: Command = ['node', harnessScriptPath, '--oracle']
  const propertyTestCommand: Command = request.propertyTestCommand === undefined
    ? ['node', harnessScriptPath, '--properties']
    : validateCommandTuple('propertyTestCommand', request.propertyTestCommand)

  const verifierArtifact: ExecutableArtifact = {
    argv: [differentialOracleCommand[0], ...differentialOracleCommand.slice(1)],
    expectExitCode: 0,
    timeoutMs,
  }

  return {
    language: request.language,
    seed,
    randomCases,
    edgeCases,
    maxInputSize,
    sanitizer,
    ...(compileCommand === undefined ? {} : { compileCommand }),
    harnessScriptPath,
    harnessScript,
    differentialOracleCommand,
    propertyTestCommand,
    verifierArtifact,
  }
}

/**
 * Build an instruction-count and peak-RSS evaluator plan that plugs directly into `ctx.evolve`.
 * Enforces `perf stat` instruction counting (`instructionWeight > 0`) paired with cgroup/time peak RSS
 * and at least one correctness gate; wall-clock time alone is never accepted.
 * @param request - benchmark command, correctness commands or differential harness, and counter tolerances/weights.
 * @param defaults - optional plugin defaults from {@link ResolvedConfig}.
 * @returns `evaluator` for `EvolveRunRequest` and `measure` for `evolve.Config`.
 * @throws AlgorithmsPackError `ALGORITHMS_SPEC_INVALID` when correctness checks are absent, `instructionWeight <= 0`,
 *   or parameters are out of range.
 */
export function buildInstructionCountEvaluator(
  request: InstructionCountEvaluatorRequest,
  defaults: HarnessDefaults = DEFAULT_HARNESS_DEFAULTS,
): InstructionCountEvaluatorPlan {
  const benchmarkCommand = validateCommandTuple('benchmarkCommand', request.benchmarkCommand)
  const propertyRaw = request.propertyTestCommand ?? request.harness?.propertyTestCommand
  const oracleRaw = request.differentialOracleCommand ?? request.harness?.differentialOracleCommand
  const propertyTestCommand = propertyRaw === undefined ? undefined : validateCommandTuple('propertyTestCommand', propertyRaw)
  const differentialOracleCommand = oracleRaw === undefined ? undefined : validateCommandTuple('differentialOracleCommand', oracleRaw)

  if (propertyTestCommand === undefined && differentialOracleCommand === undefined) {
    failSpec('at least one of differentialOracleCommand, propertyTestCommand, or harness is required')
  }

  const repetitions = request.repetitions ?? defaults.defaultRepetitions
  if (!Number.isInteger(repetitions) || repetitions < 2) {
    failSpec('repetitions must be an integer >= 2 for repeated-run stability checks')
  }

  const instructionToleranceRatio = request.instructionToleranceRatio ?? defaults.instructionToleranceRatio
  if (!Number.isFinite(instructionToleranceRatio) || instructionToleranceRatio <= 0 || instructionToleranceRatio > 1) {
    failSpec('instructionToleranceRatio must be in (0, 1]')
  }

  const rssToleranceRatio = request.rssToleranceRatio ?? defaults.rssToleranceRatio
  if (!Number.isFinite(rssToleranceRatio) || rssToleranceRatio <= 0 || rssToleranceRatio > 1) {
    failSpec('rssToleranceRatio must be in (0, 1]')
  }

  const instructionWeight = request.instructionWeight ?? defaults.instructionWeight
  if (!Number.isFinite(instructionWeight) || instructionWeight <= 0) {
    failSpec('instructionWeight must be > 0; wall-clock time alone is refused')
  }

  const rssWeight = request.rssWeight ?? defaults.rssWeight
  if (!Number.isFinite(rssWeight) || rssWeight < 0) {
    failSpec('rssWeight must be a finite number >= 0')
  }

  const wallClockWeight = request.wallClockWeight ?? defaults.wallClockWeight
  if (!Number.isFinite(wallClockWeight) || wallClockWeight < 0) {
    failSpec('wallClockWeight must be a finite number >= 0')
  }

  const perfCommand = [...validateCommandTuple('perfCommand', request.perfCommand ?? defaults.perfCommand)]
  const timeCommand = [...validateCommandTuple('timeCommand', request.timeCommand ?? defaults.timeCommand)]
  const cgroupMemoryPeakPath = (request.cgroupMemoryPeakPath ?? defaults.cgroupMemoryPeakPath).trim()
  if (cgroupMemoryPeakPath.length > 0 && (!cgroupMemoryPeakPath.startsWith('/') || cgroupMemoryPeakPath.includes('..'))) {
    failSpec('cgroupMemoryPeakPath must be empty or an absolute POSIX path without ".."')
  }

  const timeoutMs = request.timeoutMs ?? defaults.defaultTimeoutMs
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1) {
    failSpec('timeoutMs must be a positive integer')
  }

  const evaluator: EvaluatorSpec = {
    ...(propertyTestCommand === undefined ? {} : { propertyTestCommand }),
    ...(differentialOracleCommand === undefined ? {} : { differentialOracleCommand }),
    benchmarkCommand,
    measureWrapper: request.measureWrapper ?? 'perf-stat',
    timeoutMs,
  }

  const measure: MeasureConfig = {
    perfCommand,
    cgroupMemoryPeakPath,
    timeCommand,
    repetitions,
    instructionToleranceRatio,
    rssToleranceRatio,
    instructionWeight,
    rssWeight,
    wallClockWeight,
  }

  return { evaluator, measure }
}
