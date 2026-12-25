/**
 * Retrieval tuning and time-bounded search input shared by the Layer 0 passage and MemCell repositories.
 * @module @moonweaveai/orsus-experimental-memory-pg/src/repos/retrieval-tuning
 */

import { toUtcDate } from '../connection.ts'
import { ValidationError } from '../errors.ts'

/** Caller configuration for vector and BM25 retrieval in one repository. */
export interface RetrievalTuningConfig {
  /** Minimum accepted Euclidean L2 norm for stored/query vectors (default `1e-6`, Section 9.6.2). */
  readonly minVectorL2Norm?: number
  /** Over-fetch multiplier applied before post-BM25 filtering (default `4`). */
  readonly bm25OverfetchMultiplier?: number
  /** Minimum raw BM25 candidate fetch size (default `64`). */
  readonly bm25OverfetchFloor?: number
  /** Default HNSW `ef_search` for pgvector queries (default `64`). */
  readonly defaultHnswEfSearch?: number
}

/** Resolved immutable retrieval tuning. */
export interface ResolvedRetrievalTuningSpec {
  readonly minVectorL2Norm: number
  readonly bm25OverfetchMultiplier: number
  readonly bm25OverfetchFloor: number
  readonly defaultHnswEfSearch: number
}

/**
 * Resolve and validate {@link RetrievalTuningConfig}.
 * @param config - Optional caller configuration.
 * @returns Validated immutable specification.
 */
export function resolveRetrievalTuning(config: RetrievalTuningConfig): ResolvedRetrievalTuningSpec {
  const minVectorL2Norm = config.minVectorL2Norm ?? 1e-6
  if (!Number.isFinite(minVectorL2Norm) || minVectorL2Norm <= 0) {
    throw new ValidationError('minVectorL2Norm must be finite and > 0', { minVectorL2Norm })
  }
  const bm25OverfetchMultiplier = config.bm25OverfetchMultiplier ?? 4
  if (!Number.isSafeInteger(bm25OverfetchMultiplier) || bm25OverfetchMultiplier < 1) {
    throw new ValidationError('bm25OverfetchMultiplier must be a positive integer')
  }
  const bm25OverfetchFloor = config.bm25OverfetchFloor ?? 64
  if (!Number.isSafeInteger(bm25OverfetchFloor) || bm25OverfetchFloor < 1) {
    throw new ValidationError('bm25OverfetchFloor must be a positive integer')
  }
  const defaultHnswEfSearch = config.defaultHnswEfSearch ?? 64
  if (!Number.isSafeInteger(defaultHnswEfSearch) || defaultHnswEfSearch < 1 || defaultHnswEfSearch > 1_000) {
    throw new ValidationError('defaultHnswEfSearch must be an integer from 1 to 1000')
  }
  return { minVectorL2Norm, bm25OverfetchMultiplier, bm25OverfetchFloor, defaultHnswEfSearch }
}

/** Scope, session, time bounds, and result size common to BM25 and dense searches. */
export interface PgScopedSearchWindow {
  readonly scopeIds: readonly string[]
  readonly sessionId?: string
  readonly recordedAt?: Date | string
  readonly earliestEventAt?: Date | string | undefined
  readonly latestEventAt?: Date | string | undefined
  readonly topK: number
}

/**
 * Convert the optional time bounds of a search into UTC instants.
 * @param input - Search time bounds.
 * @returns UTC instants, with null for each absent bound.
 */
export function toUtcTimeBounds(
  input: Pick<PgScopedSearchWindow, 'recordedAt' | 'earliestEventAt' | 'latestEventAt'>,
): { readonly recordedAt: Date | null; readonly earliest: Date | null; readonly latest: Date | null } {
  return {
    recordedAt: input.recordedAt === undefined ? null : toUtcDate(input.recordedAt, 'recordedAt'),
    earliest: input.earliestEventAt === undefined ? null : toUtcDate(input.earliestEventAt, 'earliestEventAt'),
    latest: input.latestEventAt === undefined ? null : toUtcDate(input.latestEventAt, 'latestEventAt'),
  }
}

/**
 * Normalize a BM25 search before it reaches the database.
 * @param input - Search text, scopes, result size, and time bounds.
 * @param extractCodeTokens - Layer-specific code-token extraction applied to the trimmed text.
 * @returns Bind values, or null when no scope, result, or query term remains to search.
 */
export function resolveBm25Search(
  input: PgScopedSearchWindow & { readonly query: string },
  extractCodeTokens: (text: string) => string,
): ({ readonly textQuery: string; readonly codeQuery: string } & ReturnType<typeof toUtcTimeBounds>) | null {
  if (input.scopeIds.length === 0 || input.topK <= 0) return null
  const textQuery = input.query.trim()
  const codeQuery = extractCodeTokens(textQuery)
  if (textQuery.length === 0 && codeQuery.length === 0) return null
  return { textQuery, codeQuery, ...toUtcTimeBounds(input) }
}
