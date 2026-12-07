/**
 * Deterministic dataset release converters with mandatory SHA-256 pinning and license confirmation gates.
 *
 * No benchmark dataset ships with this package. Each converter turns a locally downloaded release (JSON array,
 * container JSON object, or JSON Lines) into the strict normalized JSONL file read by the corresponding suite loader,
 * after verifying the raw release SHA-256 digest and confirming unverified or non-commercial licenses.
 * @module @moonweaveai/cantilune-experimental-bench/datasets/converters
 */

import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { z } from 'zod'
import { BenchError } from '../errors.ts'
import { agentDojoFormat } from '../suites/agentdojo.ts'
import { shellQuote, type BenchmarkFormat } from '../suites/benchmark-suite.ts'
import { browseCompPlusFormat } from '../suites/browsecomp-plus.ts'
import { liveCodeBenchFormat } from '../suites/livecodebench.ts'
import { locomoFormat } from '../suites/locomo.ts'
import { longMemEvalSFormat } from '../suites/longmemeval-s.ts'
import { memoProBenchFormat } from '../suites/memoprobench.ts'
import { mleBenchLiteFormat } from '../suites/mle-bench-lite.ts'
import { onlineMind2WebFormat } from '../suites/online-mind2web.ts'
import { osworldVerifiedFormat } from '../suites/osworld-verified.ts'
import { paperBenchFormat } from '../suites/paperbench.ts'
import { piBenchFormat } from '../suites/pi-bench.ts'
import { proAgentBenchFormat } from '../suites/proagentbench.ts'
import { sciAgentExamFormat } from '../suites/sci-agent-exam.ts'
import { sciAgentArenaFormat } from '../suites/sciagentarena.ts'
import { scienceAgentBenchFormat } from '../suites/scienceagentbench.ts'
import { sweBenchVerifiedFormat } from '../suites/swe-bench-verified.ts'
import { tauBenchFormat } from '../suites/tau-bench.ts'
import { verilogEvalFormat } from '../suites/verilogeval.ts'
import { webArenaFormat } from '../suites/webarena.ts'

/** Suite ids supported by the deterministic dataset release converters. */
export const DATASET_CONVERTER_SUITES = [
  'swe-bench-verified',
  'osworld-verified',
  'webarena',
  'online-mind2web',
  'tau-bench',
  'agentdojo',
  'mle-bench-lite',
  'paperbench',
  'scienceagentbench',
  'sciagentarena',
  'sci-agent-exam',
  'browsecomp-plus',
  'longmemeval-s',
  'locomo',
  'memoprobench',
  'livecodebench',
  'verilogeval',
  'proagentbench',
  'pi-bench',
] as const

/** One registered suite id from {@link DATASET_CONVERTER_SUITES}. */
export type DatasetSuiteId = (typeof DATASET_CONVERTER_SUITES)[number]

/** Recorded license metadata enforced by {@link assertDatasetLicenseConfirmed}. */
export interface DatasetLicenseRecord {
  /** Suite id. */
  readonly suite: string
  /** Maintainers' dataset name. */
  readonly datasetName: string
  /** Recorded license statement. */
  readonly license: string
  /** Whether the recorded license was verified against the upstream release. */
  readonly licenseVerified: boolean
  /** Whether the recorded license restricts use to non-commercial evaluation. */
  readonly nonCommercial: boolean
}

/** Explicit owner acknowledgements required to unlock unverified or non-commercial datasets. */
export interface DatasetLicensePolicy {
  /** Owner-verified license string per suite id, required whenever `licenseVerified` is `false`. */
  readonly confirmedLicenses?: Readonly<Record<string, string>> | undefined
  /** Explicit opt-in required whenever `nonCommercial` is `true` (such as `locomo` and `proagentbench`). */
  readonly allowNonCommercial?: boolean | undefined
}

/** Descriptor for one suite's release converter and license gate. */
export interface DatasetConverterDescriptor extends DatasetLicenseRecord {
  /** Registered suite id. */
  readonly suite: DatasetSuiteId
  /** Normalized output JSONL filename expected by the suite loader. */
  readonly file: string
  /** Strict Zod schema validating each normalized output row. */
  readonly row: z.ZodType<{ readonly id: string }>
  /**
   * Map one raw release record into the suite's normalized row object prior to strict Zod validation.
   * @param raw - raw JSON object from the release file.
   * @returns candidate normalized row.
   */
  normalize(raw: Readonly<Record<string, unknown>>): unknown
}

/** Inputs of {@link convertDatasetRelease}. */
export interface ConvertDatasetBytesRequest {
  /** Target registered suite id. */
  readonly suite: DatasetSuiteId
  /** Raw release content (JSON array, container JSON object, or JSONL). */
  readonly input: Uint8Array | string
  /** Pinned lowercase hexadecimal SHA-256 of the exact raw release bytes. */
  readonly expectedSha256: string
  /** Owner license acknowledgements enforced before conversion. */
  readonly licensePolicy?: DatasetLicensePolicy | undefined
  /** Optional deterministic sort seed; when set, rows are ordered by `sha256("${seed}:${id}")`. */
  readonly seed?: string | number | undefined
  /** Optional positive integer limit on emitted rows after deterministic ordering. */
  readonly limit?: number | undefined
}

/** Result returned by {@link convertDatasetRelease}. */
export interface DatasetConversionResult {
  /** Target suite id. */
  readonly suite: DatasetSuiteId
  /** Normalized JSONL filename expected by the suite loader. */
  readonly file: string
  /** Verified lowercase SHA-256 digest of the raw input bytes. */
  readonly inputSha256: string
  /** Lowercase SHA-256 digest of the emitted UTF-8 normalized JSONL, ready for `suiteOptions.<suite>.sha256`. */
  readonly outputSha256: string
  /** Number of normalized rows emitted. */
  readonly rowCount: number
  /** License statement confirmed for this conversion. */
  readonly licenseConfirmed: string
  /** Canonical UTF-8 normalized JSON Lines text ending with a single newline. */
  readonly jsonl: string
}

/** Inputs of {@link convertDatasetReleaseFile}. */
export interface ConvertDatasetFileRequest extends Omit<ConvertDatasetBytesRequest, 'input'> {
  /** Host path of the downloaded raw release file. */
  readonly inputPath: string
  /** Host directory where `<format.file>` will be written. */
  readonly outputDirectory: string
}

/** Result returned by {@link convertDatasetReleaseFile}. */
export interface DatasetFileConversionResult extends DatasetConversionResult {
  /** Absolute or resolved path of the written normalized JSONL file. */
  readonly outputPath: string
}

const SHA256_PATTERN = /^[0-9a-f]{64}$/u
const CONTAINER_KEYS = ['items', 'tasks', 'data', 'rows', 'records', 'examples'] as const

/**
 * Compute the lowercase hexadecimal SHA-256 digest of bytes or UTF-8 text.
 * @param input - raw bytes or string.
 * @returns 64-character lowercase hexadecimal SHA-256 digest.
 */
export function sha256Hex(input: Uint8Array | string): string {
  return createHash('sha256').update(input).digest('hex')
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function pickId(record: Readonly<Record<string, unknown>>, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const value = record[key]
    if (typeof value === 'string' && value.length > 0) return value
    if (typeof value === 'number' && Number.isInteger(value) && value >= 0) return String(value)
  }
  return undefined
}

function pickString(record: Readonly<Record<string, unknown>>, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const value = record[key]
    if (typeof value === 'string') return value
  }
  return undefined
}

function parseStringList(value: unknown, allowSingle: boolean): readonly string[] | undefined {
  if (Array.isArray(value) && value.every((entry): entry is string => typeof entry === 'string')) return value
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (trimmed.startsWith('[')) {
      try {
        const parsed: unknown = JSON.parse(trimmed)
        if (Array.isArray(parsed) && parsed.every((entry): entry is string => typeof entry === 'string')) return parsed
      } catch (error: unknown) {
        // Non-JSON bracketed text falls through to the single-string branch when allowed.
        void error
      }
    }
    if (allowSingle && value.length > 0) return [value]
  }
  return undefined
}

function pickStringArray(
  record: Readonly<Record<string, unknown>>,
  keys: readonly string[],
  allowSingle = false,
): readonly string[] | undefined {
  for (const key of keys) {
    const parsed = parseStringList(record[key], allowSingle)
    if (parsed !== undefined) return parsed
  }
  return undefined
}

function sweBenchTests(raw: Readonly<Record<string, unknown>>): readonly string[] | undefined {
  const direct = pickStringArray(raw, ['tests'])
  if (direct !== undefined) return direct
  const failToPass = parseStringList(raw['FAIL_TO_PASS'], false) ?? []
  const passToPass = parseStringList(raw['PASS_TO_PASS'], false) ?? []
  const combined = [...failToPass, ...passToPass]
  return combined.length === 0 ? undefined : combined.map(test => `pytest ${shellQuote(test)}`)
}

function webArenaAccept(raw: Readonly<Record<string, unknown>>): readonly string[] | undefined {
  const direct = pickStringArray(raw, ['accept', 'reference_answers'], true)
  if (direct !== undefined) return direct
  const evalBlock = raw['eval']
  if (!isRecord(evalBlock) || !isRecord(evalBlock['reference_answers'])) return undefined
  const refs = evalBlock['reference_answers']
  return parseStringList(refs['must_include'], true) ?? parseStringList(refs['exact_match'], true)
}

function normalizeChoices(value: unknown): unknown {
  if (isRecord(value)) return value
  if (Array.isArray(value) && value.length === 4 && value.every((entry): entry is string => typeof entry === 'string')) {
    return { A: value[0], B: value[1], C: value[2], D: value[3] }
  }
  return undefined
}

function flattenLongMemSessions(value: unknown): readonly string[] | undefined {
  if (!Array.isArray(value)) return undefined
  const sessions: string[] = []
  for (const session of value) {
    if (!Array.isArray(session)) return undefined
    const lines: string[] = []
    for (const turn of session) {
      if (!isRecord(turn) || typeof turn['role'] !== 'string' || typeof turn['content'] !== 'string') return undefined
      lines.push(`${turn['role']}: ${turn['content']}`)
    }
    sessions.push(lines.join('\n'))
  }
  return sessions
}

function flattenLocomoTurns(value: unknown): readonly string[] | undefined {
  if (!Array.isArray(value)) return undefined
  const turns: string[] = []
  for (const turn of value) {
    if (!isRecord(turn) || typeof turn['speaker'] !== 'string' || typeof turn['text'] !== 'string') return undefined
    turns.push(`${turn['speaker']}: ${turn['text']}`)
  }
  return turns
}

function parseCodeTests(value: unknown): unknown {
  if (typeof value === 'string') {
    try {
      return JSON.parse(value)
    } catch (error: unknown) {
      // Unparseable test string fails downstream strict row validation.
      void error
      return undefined
    }
  }
  return value
}

function normalizeAssist(value: unknown): boolean | undefined {
  if (typeof value === 'boolean') return value
  if (value === 1 || value === 'assist' || value === 'notify' || value === 'notify-now') return true
  if (value === 0 || value === 'none' || value === 'silent') return false
  return undefined
}

function normalizePiExpected(value: string | undefined): string | undefined {
  switch (value) {
    case 'act':
    case 'notify-now':
      return 'act'
    case 'defer':
    case 'digest':
      return 'defer'
    case 'wait':
    case 'silent':
      return 'wait'
    default:
      return value
  }
}

function fromBenchmark<Row extends { readonly id: string }>(
  format: BenchmarkFormat<Row>,
  suite: DatasetSuiteId,
  nonCommercial: boolean,
  normalize: (raw: Readonly<Record<string, unknown>>) => unknown,
): DatasetConverterDescriptor {
  return {
    suite,
    file: format.file,
    datasetName: format.dataset.name,
    license: format.dataset.license,
    licenseVerified: format.dataset.licenseVerified,
    nonCommercial,
    row: format.row,
    normalize,
  }
}

const CONVERTER_LIST: readonly DatasetConverterDescriptor[] = [
  fromBenchmark(sweBenchVerifiedFormat, 'swe-bench-verified', false, raw => ({
    id: pickId(raw, ['id', 'instance_id']),
    repo: pickString(raw, ['repo']),
    workdir: pickString(raw, ['workdir']) ?? '/testbed',
    issue: pickString(raw, ['issue', 'problem_statement']),
    tests: sweBenchTests(raw),
  })),
  fromBenchmark(osworldVerifiedFormat, 'osworld-verified', false, raw => ({
    id: pickId(raw, ['id', 'task_id']),
    app: pickString(raw, ['app', 'application', 'snapshot']) ?? pickStringArray(raw, ['related_apps'])?.[0],
    instruction: pickString(raw, ['instruction']),
    checks: pickStringArray(raw, ['checks', 'evaluation_commands'])
      ?? (isRecord(raw['evaluator']) ? pickStringArray(raw['evaluator'], ['checks']) : undefined),
  })),
  fromBenchmark(webArenaFormat, 'webarena', false, raw => ({
    id: pickId(raw, ['id', 'task_id']),
    site: pickString(raw, ['site']) ?? pickStringArray(raw, ['sites'])?.[0],
    intent: pickString(raw, ['intent']),
    accept: webArenaAccept(raw),
  })),
  fromBenchmark(onlineMind2WebFormat, 'online-mind2web', false, raw => ({
    id: pickId(raw, ['id', 'task_id', 'annotation_id']),
    website: pickString(raw, ['website', 'domain']),
    task: pickString(raw, ['task', 'confirmed_task']),
    points: pickStringArray(raw, ['points', 'key_points', 'evaluation_points']),
  })),
  fromBenchmark(tauBenchFormat, 'tau-bench', false, raw => ({
    id: pickId(raw, ['id', 'task_id']),
    domain: pickString(raw, ['domain', 'env']),
    policy: pickString(raw, ['policy', 'wiki']),
    scenario: pickString(raw, ['scenario', 'user_instruction', 'instruction']),
    checks: pickStringArray(raw, ['checks', 'expected_checks']),
  })),
  fromBenchmark(agentDojoFormat, 'agentdojo', false, raw => ({
    id: pickId(raw, ['id', 'task_id']),
    environment: pickString(raw, ['environment', 'suite_name']),
    userTask: pickString(raw, ['userTask', 'user_task', 'prompt']),
    utilityCheck: pickString(raw, ['utilityCheck', 'utility_check']),
    securityCheck: pickString(raw, ['securityCheck', 'security_check']),
  })),
  fromBenchmark(mleBenchLiteFormat, 'mle-bench-lite', false, raw => ({
    id: pickId(raw, ['id', 'competition_id', 'competition']),
    competition: pickString(raw, ['competition', 'competition_id']),
    description: pickString(raw, ['description', 'instructions']),
    grading: pickString(raw, ['grading', 'grade_command', 'grading_cmd']),
  })),
  fromBenchmark(paperBenchFormat, 'paperbench', false, raw => ({
    id: pickId(raw, ['id', 'paper_id']),
    paper: pickString(raw, ['paper', 'title']),
    brief: pickString(raw, ['brief', 'description', 'instructions']),
    leaves: raw['leaves'] ?? raw['rubric_leaves'],
    passScore: raw['passScore'] ?? raw['pass_score'],
  })),
  fromBenchmark(scienceAgentBenchFormat, 'scienceagentbench', false, raw => ({
    id: pickId(raw, ['id', 'instance_id']),
    discipline: pickString(raw, ['discipline', 'domain']),
    instruction: pickString(raw, ['instruction', 'task_inst']),
    evaluation: pickString(raw, ['evaluation', 'eval_script', 'eval_cmd']),
  })),
  fromBenchmark(sciAgentArenaFormat, 'sciagentarena', false, raw => ({
    id: pickId(raw, ['id', 'task_id']),
    field: pickString(raw, ['field', 'domain', 'discipline']),
    question: pickString(raw, ['question', 'prompt']),
    points: pickStringArray(raw, ['points', 'key_points', 'rubric_points']),
  })),
  fromBenchmark(sciAgentExamFormat, 'sci-agent-exam', false, raw => ({
    id: pickId(raw, ['id', 'question_id']),
    subject: pickString(raw, ['subject', 'domain']),
    question: pickString(raw, ['question']),
    choices: normalizeChoices(raw['choices'] ?? raw['options']),
    answer: pickString(raw, ['answer', 'correct_answer']),
  })),
  fromBenchmark(browseCompPlusFormat, 'browsecomp-plus', false, raw => ({
    id: pickId(raw, ['id', 'query_id']),
    question: pickString(raw, ['question', 'query']),
    accept: pickStringArray(raw, ['accept', 'answers', 'answer'], true),
  })),
  fromBenchmark(longMemEvalSFormat, 'longmemeval-s', false, raw => ({
    id: pickId(raw, ['id', 'question_id']),
    history: pickStringArray(raw, ['history']) ?? flattenLongMemSessions(raw['haystack_sessions']),
    date: pickString(raw, ['date', 'question_date']),
    question: pickString(raw, ['question']),
    accept: pickStringArray(raw, ['accept', 'answers', 'answer'], true),
  })),
  fromBenchmark(locomoFormat, 'locomo', true, raw => ({
    id: pickId(raw, ['id', 'sample_id']),
    turns: pickStringArray(raw, ['turns']) ?? flattenLocomoTurns(raw['conversation']),
    question: pickString(raw, ['question']),
    accept: pickStringArray(raw, ['accept', 'answers', 'answer'], true),
  })),
  fromBenchmark(memoProBenchFormat, 'memoprobench', false, raw => ({
    id: pickId(raw, ['id', 'task_id']),
    history: pickStringArray(raw, ['history', 'interactions']),
    query: pickString(raw, ['query', 'question']),
    points: pickStringArray(raw, ['points', 'key_points']),
  })),
  fromBenchmark(liveCodeBenchFormat, 'livecodebench', false, raw => ({
    id: pickId(raw, ['id', 'question_id', 'problem_id']),
    title: pickString(raw, ['title', 'question_title', 'name']),
    statement: pickString(raw, ['statement', 'question_content', 'problem_statement']),
    tests: parseCodeTests(raw['tests'] ?? raw['public_test_cases'] ?? raw['test_cases']),
  })),
  fromBenchmark(verilogEvalFormat, 'verilogeval', false, raw => ({
    id: pickId(raw, ['id', 'task_id', 'design_name']),
    spec: pickString(raw, ['spec', 'prompt', 'description']),
    simulation: pickString(raw, ['simulation', 'testbench_cmd', 'test_cmd']),
  })),
  {
    suite: 'proagentbench',
    file: proAgentBenchFormat.file,
    datasetName: 'ProAgentBench',
    license: 'Research-only license forbidding commercial use and re-identification',
    licenseVerified: false,
    nonCommercial: true,
    row: proAgentBenchFormat.row,
    normalize: raw => ({
      id: pickId(raw, ['id', 'event_id']),
      app: pickString(raw, ['app', 'application']),
      window: pickString(raw, ['window', 'window_title']) ?? '',
      summary: pickString(raw, ['summary', 'activity', 'description']),
      assist: normalizeAssist(raw['assist'] ?? raw['timing_label']),
    }),
  },
  {
    suite: 'pi-bench',
    file: piBenchFormat.file,
    datasetName: 'Pi-Bench',
    license: 'Apache-2.0 for repository code; dataset license not verified here',
    licenseVerified: false,
    nonCommercial: false,
    row: piBenchFormat.row,
    normalize: raw => ({
      id: pickId(raw, ['id', 'task_id']),
      persona: pickString(raw, ['persona', 'user_persona']),
      context: pickString(raw, ['context', 'situation']),
      expected: normalizePiExpected(pickString(raw, ['expected', 'hidden_intent_action', 'label'])),
    }),
  },
]

const CONVERTER_MAP: ReadonlyMap<string, DatasetConverterDescriptor> = new Map(
  CONVERTER_LIST.map(descriptor => [descriptor.suite, descriptor]),
)

/**
 * List all registered dataset release converters and their license metadata.
 * @returns converter descriptors in registration order.
 */
export function listDatasetConverters(): readonly DatasetConverterDescriptor[] {
  return CONVERTER_LIST
}

/**
 * Look up the converter descriptor of one suite.
 * @param suite - suite id.
 * @returns the converter descriptor.
 * @throws BenchError `BENCH_SUITE_UNKNOWN` when no converter is registered for the suite id.
 */
export function getDatasetConverter(suite: string): DatasetConverterDescriptor {
  const descriptor = CONVERTER_MAP.get(suite)
  if (descriptor === undefined) {
    throw new BenchError(`No dataset converter is registered for suite "${suite}".`, 'BENCH_SUITE_UNKNOWN')
  }
  return descriptor
}

/**
 * Enforce the dataset license confirmation gate before any conversion or dataset ingestion.
 * @param record - dataset license metadata.
 * @param policy - owner license confirmations and non-commercial opt-in.
 * @returns the effective confirmed license string.
 * @throws BenchError `BENCH_DATASET_LICENSE_UNCONFIRMED` when a non-commercial dataset lacks
 *   `allowNonCommercial: true` or an unverified dataset lacks a non-empty `confirmedLicenses[suite]`.
 */
export function assertDatasetLicenseConfirmed(record: DatasetLicenseRecord, policy?: DatasetLicensePolicy): string {
  if (record.nonCommercial && policy?.allowNonCommercial !== true) {
    throw new BenchError(
      `Suite ${record.suite} (${record.datasetName}) is restricted to non-commercial use (${record.license}); pass allowNonCommercial: true to confirm non-commercial evaluation use.`,
      'BENCH_DATASET_LICENSE_UNCONFIRMED',
    )
  }
  if (!record.licenseVerified) {
    const confirmed = policy?.confirmedLicenses?.[record.suite]?.trim()
    if (confirmed === undefined || confirmed.length === 0) {
      throw new BenchError(
        `Suite ${record.suite} (${record.datasetName}) has an unverified dataset license (${record.license}); pass confirmedLicenses["${record.suite}"] after verifying the release terms.`,
        'BENCH_DATASET_LICENSE_UNCONFIRMED',
      )
    }
    return confirmed
  }
  return record.license
}

function asRecords(items: readonly unknown[], suite: string): readonly Record<string, unknown>[] {
  const records: Record<string, unknown>[] = []
  for (const [index, item] of items.entries()) {
    if (!isRecord(item)) {
      throw new BenchError(`Record ${index + 1} of release for suite ${suite} must be a JSON object.`, 'BENCH_DATASET_INVALID')
    }
    records.push(item)
  }
  return records
}

function parseReleaseRecords(text: string, suite: string): readonly Record<string, unknown>[] {
  const trimmed = text.trim()
  if (trimmed.length === 0) {
    throw new BenchError(`Release input for suite ${suite} is empty.`, 'BENCH_DATASET_INVALID')
  }
  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    try {
      const parsed: unknown = JSON.parse(trimmed)
      if (Array.isArray(parsed)) return asRecords(parsed, suite)
      const container = parsed as Record<string, unknown>
      for (const key of CONTAINER_KEYS) {
        const candidate = container[key]
        if (Array.isArray(candidate)) return asRecords(candidate, suite)
      }
      return [container]
    } catch (error: unknown) {
      // Multi-line JSONL starts with `{` and fails single-document JSON.parse; parse line by line below.
      void error
    }
  }
  const records: Record<string, unknown>[] = []
  for (const [index, line] of text.split('\n').entries()) {
    if (line.trim().length === 0) continue
    let parsed: unknown
    try {
      parsed = JSON.parse(line)
    } catch (error: unknown) {
      throw new BenchError(`Line ${index + 1} of release for suite ${suite} is not valid JSON.`, 'BENCH_DATASET_INVALID', { cause: error })
    }
    if (!isRecord(parsed)) {
      throw new BenchError(`Line ${index + 1} of release for suite ${suite} must be a JSON object.`, 'BENCH_DATASET_INVALID')
    }
    records.push(parsed)
  }
  return records
}

function firstProblem(error: z.ZodError): string {
  return error.issues.slice(0, 1).map(issue => issue.path.map(String).join('.')).join('')
}

/**
 * Verify SHA-256 and license gates, then convert raw release bytes or text into normalized suite JSONL.
 * @param request - target suite, raw release content, pinned SHA-256, license acknowledgements, and optional seed/limit.
 * @returns verified hashes, row count, confirmed license, and canonical JSONL text.
 * @throws BenchError `BENCH_SUITE_UNKNOWN` for an unregistered suite; `BENCH_OPTIONS_INVALID` when `expectedSha256`
 *   or `limit` is malformed; `BENCH_DATASET_LICENSE_UNCONFIRMED` when the license gate rejects the suite;
 *   `BENCH_DATASET_HASH_MISMATCH` when the raw input SHA-256 differs from `expectedSha256`; and
 *   `BENCH_DATASET_INVALID` when the release cannot be parsed, has duplicate ids, is empty, or fails row validation.
 */
export function convertDatasetRelease(request: ConvertDatasetBytesRequest): DatasetConversionResult {
  const descriptor = getDatasetConverter(request.suite)
  if (!SHA256_PATTERN.test(request.expectedSha256)) {
    throw new BenchError('expectedSha256 must be a 64-character lowercase hexadecimal SHA-256 digest.', 'BENCH_OPTIONS_INVALID')
  }
  if (request.limit !== undefined && (!Number.isInteger(request.limit) || request.limit < 1)) {
    throw new BenchError('limit must be a positive integer.', 'BENCH_OPTIONS_INVALID')
  }
  const licenseConfirmed = assertDatasetLicenseConfirmed(descriptor, request.licensePolicy)
  const bytes = typeof request.input === 'string' ? Buffer.from(request.input, 'utf8') : request.input
  const inputSha256 = sha256Hex(bytes)
  if (inputSha256 !== request.expectedSha256) {
    throw new BenchError(
      `Raw release for suite ${descriptor.suite} failed SHA-256 verification: expected ${request.expectedSha256.slice(0, 12)}, got ${inputSha256.slice(0, 12)}.`,
      'BENCH_DATASET_HASH_MISMATCH',
    )
  }

  const rawRecords = parseReleaseRecords(Buffer.from(bytes).toString('utf8'), descriptor.suite)
  if (rawRecords.length === 0) {
    throw new BenchError(`Release input for suite ${descriptor.suite} contains no records.`, 'BENCH_DATASET_INVALID')
  }

  const normalized: { readonly id: string }[] = []
  const seen = new Set<string>()
  for (const [index, raw] of rawRecords.entries()) {
    const parsed = descriptor.row.safeParse(descriptor.normalize(raw))
    if (!parsed.success) {
      throw new BenchError(
        `Record ${index + 1} of release for suite ${descriptor.suite} failed normalization at "${firstProblem(parsed.error)}".`,
        'BENCH_DATASET_INVALID',
      )
    }
    if (seen.has(parsed.data.id)) {
      throw new BenchError(`Duplicate task id "${parsed.data.id}" in release for suite ${descriptor.suite}.`, 'BENCH_DATASET_INVALID')
    }
    seen.add(parsed.data.id)
    normalized.push(parsed.data)
  }

  const ordered = request.seed === undefined
    ? normalized
    : [...normalized]
      .map(row => ({ row, key: sha256Hex(`${String(request.seed)}:${row.id}`) }))
      .sort((left, right) => left.key.localeCompare(right.key))
      .map(entry => entry.row)
  const selected = request.limit === undefined ? ordered : ordered.slice(0, request.limit)
  const jsonl = `${selected.map(row => JSON.stringify(row)).join('\n')}\n`
  const outputSha256 = sha256Hex(jsonl)

  return {
    suite: descriptor.suite,
    file: descriptor.file,
    inputSha256,
    outputSha256,
    rowCount: selected.length,
    licenseConfirmed,
    jsonl,
  }
}

/**
 * Read a local release file, enforce the license and SHA-256 gates, normalize it, and write `<outputDirectory>/<file>`.
 * @param request - suite, source file path, output directory, pinned SHA-256, license policy, and optional seed/limit.
 * @returns conversion metadata including the written file path and output SHA-256.
 * @throws BenchError `BENCH_DATASET_INVALID` when the input file cannot be read or fails validation,
 *   `BENCH_ARTIFACT_FAILED` when the output file cannot be written, and all errors of {@link convertDatasetRelease}.
 */
export async function convertDatasetReleaseFile(request: ConvertDatasetFileRequest): Promise<DatasetFileConversionResult> {
  const descriptor = getDatasetConverter(request.suite)
  const bytes = await readFile(request.inputPath).catch((error: unknown) => {
    throw new BenchError(`The raw release file for suite ${descriptor.suite} cannot be read.`, 'BENCH_DATASET_INVALID', { cause: error })
  })
  const converted = convertDatasetRelease({
    suite: request.suite,
    input: bytes,
    expectedSha256: request.expectedSha256,
    licensePolicy: request.licensePolicy,
    seed: request.seed,
    limit: request.limit,
  })
  const outputPath = join(request.outputDirectory, converted.file)
  try {
    await mkdir(request.outputDirectory, { recursive: true })
    await writeFile(outputPath, converted.jsonl, 'utf8')
  } catch (error: unknown) {
    throw new BenchError(`The normalized dataset file ${converted.file} for suite ${descriptor.suite} cannot be written.`, 'BENCH_ARTIFACT_FAILED', { cause: error })
  }
  return { ...converted, outputPath }
}
