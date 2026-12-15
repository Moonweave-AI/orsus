/**
 * Validated configuration and explicit `resolveEmbeddedMemoryConfig(config)` resolver
 * for `@moonweaveai/orsus-experimental-memory-embedded`.
 * Every threshold, tokenizer n-gram size, query cap, column weight, vector guard, and timeout
 * is resolved once at construction time with explicit specification references.
 * @module @moonweaveai/orsus-experimental-memory-embedded/src/config
 */

import { EmbeddedMemoryError } from './errors.ts'

/** Supported SQLite journal modes; `'wal'` is the default for file-backed desktop stores. */
export type EmbeddedJournalMode = 'wal' | 'delete' | 'truncate' | 'persist' | 'memory'

/** Configurable FTS5 CJK + code-identifier tokenization and BM25 query parameters (Section 9.6.1). */
export interface EmbeddedFtsTokenizerConfig {
  /** Character n-gram size for CJK runs (default `2`, Section 9.6.1 CJK bigram parity). */
  readonly cjkNgramSize?: number | undefined
  /** Emit CJK unigrams alongside n-grams for single-character technical terms (default `true`). */
  readonly emitCjkUnigrams?: boolean | undefined
  /** Maximum distinct code-identifier clauses included in one FTS5 MATCH expression (default `48`). */
  readonly maxCodeQueryClauses?: number | undefined
  /** Maximum total clauses (code + CJK/Latin) included in one FTS5 MATCH expression (default `96`). */
  readonly maxTotalQueryClauses?: number | undefined
  /** BM25 weight applied to the `cjk_text` column (default `1.0`, Section 9.6.1). */
  readonly cjkColumnWeight?: number | undefined
  /** BM25 weight applied to the `code_text` column (default `1.5`, Section 9.6.1 exact identifier boost). */
  readonly codeColumnWeight?: number | undefined
  /** Over-fetch multiplier applied before post-FTS5 bitemporal/tombstone filtering (default `8`). */
  readonly bm25CandidateMultiplier?: number | undefined
  /** Minimum raw FTS5 candidate pool size before post-filtering (default `128`). */
  readonly bm25CandidateFloor?: number | undefined
}

/** Resolved immutable FTS5 tokenizer and BM25 specification. */
export interface ResolvedEmbeddedFtsTokenizerSpec {
  readonly cjkNgramSize: number
  readonly emitCjkUnigrams: boolean
  readonly maxCodeQueryClauses: number
  readonly maxTotalQueryClauses: number
  readonly cjkColumnWeight: number
  readonly codeColumnWeight: number
  readonly bm25CandidateMultiplier: number
  readonly bm25CandidateFloor: number
}

/** Vector numerical safety guard thresholds (Section 9.6.2). */
export interface EmbeddedVectorGuardConfig {
  /** Minimum Euclidean L2 norm accepted for stored or query vectors (default `1e-6`, Section 9.6.2). */
  readonly minL2Norm?: number | undefined
  /** Minimum cosine denominator `||a|| * ||b||` before rejecting as degenerate (default `1e-12`). */
  readonly minCosineDenominator?: number | undefined
}

/** Resolved immutable vector numerical safety specification. */
export interface ResolvedEmbeddedVectorGuardSpec {
  readonly minL2Norm: number
  readonly minCosineDenominator: number
}

/** Bounds for candidate selection from the persisted angular index. */
export interface EmbeddedAngularSearchConfig {
  /** Maximum rows inspected in each band and seek direction per scope, space, and kind (default 32, range 1–128). */
  readonly probesPerSide?: number | undefined
  /** Maximum candidates passed on for exact scoring by one angular lookup (default 256, range 1–4096). */
  readonly candidateLimit?: number | undefined
  /**
   * Maximum partition vector count scanned exactly on band 0 before falling back to directional signature probes
   * (default 8192, range 0–65536; 0 disables exact scan).
   */
  readonly exactScanMaxVectors?: number | undefined
}

/** Validated angular search effort applied before exact vector scoring. */
export interface ResolvedEmbeddedAngularSearchSpec {
  readonly probesPerSide: number
  readonly candidateLimit: number
  readonly exactScanMaxVectors: number
}

/** Job lease, retry, and feedback replay defaults (Sections 19.3 & 17 / MATH-015). */
export interface EmbeddedRuntimePolicyConfig {
  /** Minimum job lease duration in milliseconds (default `100`, Section 19.3). */
  readonly minLeaseDurationMs?: number | undefined
  /** Default retry ceiling before transitioning a failing job to `'dead'` (default `5`, Section 19.3). */
  readonly defaultMaxJobAttempts?: number | undefined
  /** Default EMA learning rate `eta` for task-family utility replay (default `0.2`, MATH-015 / Section 17.3). */
  readonly defaultFeedbackLearningRate?: number | undefined
  /** Default utility policy version stamped on replayed records (default `'utility.v1'`). */
  readonly defaultUtilityPolicyVersion?: string | undefined
  /** Default read-barrier duration in milliseconds held during backup-restore tombstone replay (default `600000`, Section 18.4). */
  readonly restoreBarrierDurationMs?: number | undefined
}

/** Resolved immutable runtime policy specification. */
export interface ResolvedEmbeddedRuntimePolicySpec {
  readonly minLeaseDurationMs: number
  readonly defaultMaxJobAttempts: number
  readonly defaultFeedbackLearningRate: number
  readonly defaultUtilityPolicyVersion: string
  readonly restoreBarrierDurationMs: number
}

/** Top-level configuration for opening an embedded `node:sqlite` memory database. */
export interface OpenEmbeddedDbOptions {
  /** Filesystem path to the SQLite database file, or `':memory:'` for ephemeral tests. */
  readonly dbPath: string
  /** Optional SQLite journal mode (default `'wal'` for file DBs, `'memory'` for `':memory:'`). */
  readonly journalMode?: EmbeddedJournalMode | undefined
  /** SQLite busy timeout in milliseconds for concurrent writers (default `10000`, Section 19.5). */
  readonly busyTimeoutMs?: number | undefined
  /** Optional FTS5 CJK/code tokenizer and BM25 query parameters (Section 9.6.1). */
  readonly ftsTokenizer?: EmbeddedFtsTokenizerConfig | undefined
  /** Optional embedding vector numerical guard thresholds (Section 9.6.2). */
  readonly vectorGuard?: EmbeddedVectorGuardConfig | undefined
  /** Optional limits for persisted angular candidate selection. */
  readonly angularSearch?: EmbeddedAngularSearchConfig | undefined
  /** Maximum Unicode code points per source span for direct ingest and backfill. */
  readonly sourceSpanMaxCodePoints?: number | undefined
  /** Optional job lease, feedback EMA, and restore barrier parameters (Sections 17.3, 18.4, 19.3). */
  readonly runtimePolicy?: EmbeddedRuntimePolicyConfig | undefined
}

/** Fully resolved, validated immutable specification consumed by embedded storage execution paths. */
export interface ResolvedEmbeddedMemorySpec {
  readonly dbPath: string
  readonly isMemory: boolean
  readonly journalMode: EmbeddedJournalMode
  readonly busyTimeoutMs: number
  readonly ftsTokenizer: ResolvedEmbeddedFtsTokenizerSpec
  readonly vectorGuard: ResolvedEmbeddedVectorGuardSpec
  readonly angularSearch: ResolvedEmbeddedAngularSearchSpec
  readonly sourceSpanMaxCodePoints: number
  readonly runtimePolicy: ResolvedEmbeddedRuntimePolicySpec
}

function requirePositiveInt(name: string, value: number, min: number, max: number): number {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new EmbeddedMemoryError(
      'VALIDATION_FAILED',
      `Configuration field "${name}" must be an integer in [${String(min)}, ${String(max)}], got ${String(value)}`,
      { field: name, value, min, max },
    )
  }
  return value
}

function requirePositiveFinite(name: string, value: number, minExclusive: number, maxInclusive?: number): number {
  if (!Number.isFinite(value) || value <= minExclusive || (maxInclusive !== undefined && value > maxInclusive)) {
    throw new EmbeddedMemoryError(
      'VALIDATION_FAILED',
      `Configuration field "${name}" must be finite and > ${String(minExclusive)}${maxInclusive === undefined ? '' : ` and <= ${String(maxInclusive)}`}`,
      { field: name, value },
    )
  }
  return value
}

/**
 * Default resolved FTS5 tokenizer specification (Section 9.6.1).
 * Exported for standalone pure helpers (`buildCjkLexicalIndexText`, `buildSafeFts5MatchQuery`) when
 * callers do not construct a full storage instance.
 */
export const DEFAULT_FTS_TOKENIZER_SPEC: ResolvedEmbeddedFtsTokenizerSpec = {
  cjkNgramSize: 2,
  emitCjkUnigrams: true,
  maxCodeQueryClauses: 48,
  maxTotalQueryClauses: 96,
  cjkColumnWeight: 1.0,
  codeColumnWeight: 1.5,
  bm25CandidateMultiplier: 8,
  bm25CandidateFloor: 128,
}

/**
 * Default resolved vector numerical safety guard specification (Section 9.6.2).
 */
export const DEFAULT_VECTOR_GUARD_SPEC: ResolvedEmbeddedVectorGuardSpec = {
  minL2Norm: 1e-6,
  minCosineDenominator: 1e-12,
}

/**
 * Validate and resolve caller configuration into a complete, immutable {@link ResolvedEmbeddedMemorySpec}.
 * Fails loud on invalid bounds so runtime paths never silently substitute hidden defaults.
 * @param options - Caller configuration options.
 * @returns Fully resolved specification.
 */
export function resolveEmbeddedMemoryConfig(options: OpenEmbeddedDbOptions): ResolvedEmbeddedMemorySpec {
  const dbPath = options.dbPath.trim()
  if (dbPath.length === 0) {
    throw new EmbeddedMemoryError('VALIDATION_FAILED', 'Configuration field "dbPath" cannot be empty')
  }
  const isMemory = dbPath === ':memory:'
  const journalMode: EmbeddedJournalMode = options.journalMode ?? (isMemory ? 'memory' : 'wal')
  const busyTimeoutMs = requirePositiveInt('busyTimeoutMs', Math.trunc(options.busyTimeoutMs ?? 10_000), 100, 600_000)

  const fts = options.ftsTokenizer
  const maxCodeQueryClauses = requirePositiveInt(
    'ftsTokenizer.maxCodeQueryClauses',
    fts?.maxCodeQueryClauses ?? DEFAULT_FTS_TOKENIZER_SPEC.maxCodeQueryClauses,
    1,
    512,
  )
  const maxTotalQueryClauses = requirePositiveInt(
    'ftsTokenizer.maxTotalQueryClauses',
    fts?.maxTotalQueryClauses ?? DEFAULT_FTS_TOKENIZER_SPEC.maxTotalQueryClauses,
    maxCodeQueryClauses,
    1024,
  )
  const ftsTokenizer: ResolvedEmbeddedFtsTokenizerSpec = {
    cjkNgramSize: requirePositiveInt(
      'ftsTokenizer.cjkNgramSize',
      fts?.cjkNgramSize ?? DEFAULT_FTS_TOKENIZER_SPEC.cjkNgramSize,
      1,
      4,
    ),
    emitCjkUnigrams: fts?.emitCjkUnigrams ?? DEFAULT_FTS_TOKENIZER_SPEC.emitCjkUnigrams,
    maxCodeQueryClauses,
    maxTotalQueryClauses,
    cjkColumnWeight: requirePositiveFinite(
      'ftsTokenizer.cjkColumnWeight',
      fts?.cjkColumnWeight ?? DEFAULT_FTS_TOKENIZER_SPEC.cjkColumnWeight,
      0,
    ),
    codeColumnWeight: requirePositiveFinite(
      'ftsTokenizer.codeColumnWeight',
      fts?.codeColumnWeight ?? DEFAULT_FTS_TOKENIZER_SPEC.codeColumnWeight,
      0,
    ),
    bm25CandidateMultiplier: requirePositiveInt(
      'ftsTokenizer.bm25CandidateMultiplier',
      fts?.bm25CandidateMultiplier ?? DEFAULT_FTS_TOKENIZER_SPEC.bm25CandidateMultiplier,
      1,
      64,
    ),
    bm25CandidateFloor: requirePositiveInt(
      'ftsTokenizer.bm25CandidateFloor',
      fts?.bm25CandidateFloor ?? DEFAULT_FTS_TOKENIZER_SPEC.bm25CandidateFloor,
      1,
      10_000,
    ),
  }

  const vg = options.vectorGuard
  const vectorGuard: ResolvedEmbeddedVectorGuardSpec = {
    minL2Norm: requirePositiveFinite('vectorGuard.minL2Norm', vg?.minL2Norm ?? DEFAULT_VECTOR_GUARD_SPEC.minL2Norm, 0),
    minCosineDenominator: requirePositiveFinite(
      'vectorGuard.minCosineDenominator',
      vg?.minCosineDenominator ?? DEFAULT_VECTOR_GUARD_SPEC.minCosineDenominator,
      0,
    ),
  }

  const angularSearch: ResolvedEmbeddedAngularSearchSpec = {
    probesPerSide: requirePositiveInt('angularSearch.probesPerSide', options.angularSearch?.probesPerSide ?? 32, 1, 128),
    candidateLimit: requirePositiveInt('angularSearch.candidateLimit', options.angularSearch?.candidateLimit ?? 256, 1, 4096),
    exactScanMaxVectors: requirePositiveInt(
      'angularSearch.exactScanMaxVectors',
      options.angularSearch?.exactScanMaxVectors ?? 8192,
      0,
      65_536,
    ),
  }
  const rp = options.runtimePolicy
  const defaultUtilityPolicyVersion = (rp?.defaultUtilityPolicyVersion ?? 'utility.v1').trim()
  if (defaultUtilityPolicyVersion.length === 0) {
    throw new EmbeddedMemoryError(
      'VALIDATION_FAILED',
      'Configuration field "runtimePolicy.defaultUtilityPolicyVersion" cannot be empty',
    )
  }
  const runtimePolicy: ResolvedEmbeddedRuntimePolicySpec = {
    minLeaseDurationMs: requirePositiveInt(
      'runtimePolicy.minLeaseDurationMs',
      rp?.minLeaseDurationMs ?? 100,
      10,
      3_600_000,
    ),
    defaultMaxJobAttempts: requirePositiveInt(
      'runtimePolicy.defaultMaxJobAttempts',
      rp?.defaultMaxJobAttempts ?? 5,
      1,
      100,
    ),
    defaultFeedbackLearningRate: requirePositiveFinite(
      'runtimePolicy.defaultFeedbackLearningRate',
      rp?.defaultFeedbackLearningRate ?? 0.2,
      0,
      1,
    ),
    defaultUtilityPolicyVersion,
    restoreBarrierDurationMs: requirePositiveInt(
      'runtimePolicy.restoreBarrierDurationMs',
      rp?.restoreBarrierDurationMs ?? 600_000,
      1_000,
      86_400_000,
    ),
  }

  return {
    dbPath,
    isMemory,
    journalMode,
    busyTimeoutMs,
    ftsTokenizer,
    vectorGuard,
    angularSearch,
    sourceSpanMaxCodePoints: requirePositiveInt(
      'sourceSpanMaxCodePoints', options.sourceSpanMaxCodePoints ?? 768, 1, Number.MAX_SAFE_INTEGER,
    ),
    runtimePolicy,
  }
}
