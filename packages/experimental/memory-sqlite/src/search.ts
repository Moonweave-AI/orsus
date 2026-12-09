/**
 * Pure recall helpers: entity keys, FTS5 query text, vector encoding, and the relevance blend.
 * @module @moonweaveai/orsus-experimental-memory-sqlite/src/search
 */

import { conflictPart } from '@moonweaveai/orsus-experimental-memory'
import { MemorySqliteError } from './errors.ts'

/** Weights of the recall blend: `0.6 * text + 0.3 * vector + 0.1 * recency`. A disabled vector index contributes 0. */
export const RECALL_WEIGHTS = { text: 0.6, vector: 0.3, recency: 0.1 } as const

/** Noisy-OR fusion weight applied to multi-hop Personalized PageRank scores in [0, 1]. */
export const PPR_FUSION_WEIGHT = 0.45

const MS_PER_DAY = 86_400_000
const MAX_FTS_TERMS = 64
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u

/**
 * Normalize an entity name for exact, case-insensitive matching.
 * @param name - entity as written.
 * @returns the NFC-normalized, trimmed, lower-cased key stored beside the original.
 */
export function entityKey(name: string): string {
  return name.normalize('NFC').trim().toLowerCase()
}

/**
 * Build the stored key that groups facts of one single-valued relationship.
 * @param entity - subject as written.
 * @param predicate - predicate as written.
 * @returns a JSON array of the normalized subject and predicate, so no delimiter can collide.
 */
export function conflictKey(entity: string, predicate: string): string {
  return JSON.stringify([conflictPart(entity), conflictPart(predicate)])
}

/**
 * Turn free text into an FTS5 `MATCH` expression over the trigram index. Latin and other word tokens of three or more
 * characters match as whole substrings; a token with CJK characters contributes every three-character window, because
 * those scripts have no spaces. Every term is a quoted literal, so query syntax in the text stays inert.
 * @param text - the recall text.
 * @returns the `OR` of at most 64 quoted terms, or `undefined` when no token has three characters.
 */
export function ftsQuery(text: string): string | undefined {
  const terms = new Set<string>()
  for (const token of text.normalize('NFC').split(/[^\p{L}\p{N}\p{M}]+/u)) {
    const characters = Array.from(token)
    if (CJK.test(token)) {
      for (let start = 0; start + 3 <= characters.length; start += 1) terms.add(characters.slice(start, start + 3).join(''))
    } else if (characters.length >= 3) {
      terms.add(token)
    }
  }
  if (terms.size === 0) return undefined
  return [...terms].slice(0, MAX_FTS_TERMS).map(term => `"${term}"`).join(' OR ')
}

const UPPER_SHORT_TOKEN_RE = /^[\p{Lu}\p{N}]{2}$/u

/**
 * Extract 2-character CJK tokens and 2-character uppercase acronyms/codes when FTS5 trigram indexing cannot match
 * short queries (for example `发布`, `安全`, `缓存`, `AI`, `DB`, `UI`, `TS`, `K8`), while ignoring lowercase 2-letter
 * noise tokens.
 * @param text - the recall query text.
 * @returns deduplicated lowercase terms of length 2 suitable for a bounded `LIKE` fallback.
 */
export function shortQueryTerms(text: string): readonly string[] {
  const terms = new Set<string>()
  for (const rawToken of text.normalize('NFC').split(/[^\p{L}\p{N}\p{M}]+/u)) {
    const characters = Array.from(rawToken)
    if (CJK.test(rawToken)) {
      const lower = rawToken.toLowerCase()
      if (characters.length === 2) terms.add(lower)
      else if (characters.length >= 3) {
        for (let i = 0; i + 2 <= characters.length; i += 1) {
          terms.add(Array.from(lower).slice(i, i + 2).join(''))
        }
      }
    } else if (characters.length === 2 && UPPER_SHORT_TOKEN_RE.test(rawToken)) {
      terms.add(rawToken.toLowerCase())
    }
  }
  return [...terms].slice(0, 12)
}

/**
 * Score how recently a statement became true.
 * @param validFrom - epoch milliseconds the fact became valid.
 * @param asOf - epoch milliseconds being evaluated.
 * @param halfLifeDays - age in days at which the score halves.
 * @returns a value in (0, 1]; 1 for a fact valid exactly at `asOf`.
 */
export function recencyScore(validFrom: number, asOf: number, halfLifeDays: number): number {
  return 0.5 ** (Math.max(0, asOf - validFrom) / MS_PER_DAY / halfLifeDays)
}

/** One recall candidate with the raw signals the blend combines. */
export interface RelevanceSignals {
  /** Positive FTS5 rank (negated `bm25`), 0 when the text index did not match. */
  readonly rank: number
  /** Highest rank among all candidates of this query. */
  readonly maxRank: number
  /** Cosine similarity in [0, 1], 0 when the vector index is disabled or has no vector. */
  readonly similarity: number
  /** Recency in (0, 1]. */
  readonly recency: number
  /** Multi-hop Personalized PageRank score in [0, 1]; omitted or 0 when graph traversal did not score the fact. */
  readonly ppr?: number | undefined
  /** True when a query entity (or alias) is among the fact's entities. */
  readonly entityHit: boolean
  /** The fact's decay factor in (0, 1]. */
  readonly recallWeight: number
}

/**
 * Blend the signals of one candidate before trust weighting. Exact entity matches add 1, which ranks them ahead of
 * every non-entity match because the rest of the blend is bounded in [0, 1].
 * @param signals - raw signals of the candidate.
 * @returns the relevance score.
 */
export function blendRelevance(signals: RelevanceSignals): number {
  const text = signals.rank / Math.max(signals.maxRank, Number.MIN_VALUE)
  const base = RECALL_WEIGHTS.text * text + RECALL_WEIGHTS.vector * signals.similarity + RECALL_WEIGHTS.recency * signals.recency
  const ppr = signals.ppr ?? 0
  const blend = ppr > 0 ? base + (1 - base) * PPR_FUSION_WEIGHT * Math.min(1, ppr) : base
  return ((signals.entityHit ? 1 : 0) + blend) * signals.recallWeight
}

/**
 * Validate an embedding and scale it to unit length, so cosine similarity is a dot product.
 * @param values - vector returned by the embedder.
 * @param dimensions - configured dimension count.
 * @returns the unit vector.
 * @throws {MemorySqliteError} `MEMORY_SQLITE_EMBEDDING_INVALID` for a wrong length, a non-finite entry, or a zero vector.
 */
export function unitVector(values: readonly number[], dimensions: number): Float32Array {
  if (values.length !== dimensions || !values.every(Number.isFinite)) {
    throw new MemorySqliteError(`memory-sqlite: the embedder returned a vector of length ${values.length} or a non-finite entry; ${dimensions} finite numbers are required`, 'MEMORY_SQLITE_EMBEDDING_INVALID')
  }
  const norm = Math.sqrt(values.reduce((sum, value) => sum + value * value, 0))
  if (norm === 0) throw new MemorySqliteError('memory-sqlite: the embedder returned a zero vector', 'MEMORY_SQLITE_EMBEDDING_INVALID')
  return Float32Array.from(values, value => value / norm)
}

/**
 * Encode a vector as little-endian float32 bytes.
 * @param vector - vector to store.
 * @returns the byte string to bind to a BLOB column.
 */
export function encodeVector(vector: Float32Array): Uint8Array {
  const bytes = new Uint8Array(vector.length * 4)
  const view = new DataView(bytes.buffer)
  vector.forEach((value, index) =>{  view.setFloat32(index * 4, value, true) })
  return bytes
}

/**
 * Decode bytes written by {@link encodeVector}.
 * @param bytes - the BLOB column value.
 * @returns the stored vector.
 */
export function decodeVector(bytes: Uint8Array): Float32Array {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  return Float32Array.from({ length: bytes.byteLength / 4 }, (_, index) => view.getFloat32(index * 4, true))
}

/**
 * Cosine similarity of two unit vectors, floored at 0 so a dissimilar vector adds nothing instead of subtracting.
 * @param a - first unit vector.
 * @param b - second unit vector of the same length; the caller guarantees equal lengths.
 * @returns the dot product clamped to [0, 1].
 */
export function similarity(a: Float32Array, b: Float32Array): number {
  const dot = a.reduce((sum, value, index) => sum + value * Number(b[index]), 0)
  return Math.min(1, Math.max(0, dot))
}
