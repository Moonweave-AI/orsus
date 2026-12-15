/**
 * Language-agnostic CJK/Kana/Hangul n-gram + code-identifier FTS5 indexing, bitemporal visibility,
 * hashing, vector guards, and contiguous watermark utilities.
 * All numerical parameters come from {@link ResolvedEmbeddedFtsTokenizerSpec} and
 * {@link ResolvedEmbeddedVectorGuardSpec}.
 * @module @moonweaveai/orsus-experimental-memory-embedded/src/lexical
 */

import { createHash, randomBytes } from 'node:crypto'
import {
  DEFAULT_FTS_TOKENIZER_SPEC,
  DEFAULT_VECTOR_GUARD_SPEC,
  type ResolvedEmbeddedFtsTokenizerSpec,
  type ResolvedEmbeddedVectorGuardSpec,
} from './config.ts'
import { EmbeddedMemoryError } from './errors.ts'
import type { FactVersionRecord, ValidTimeFilter } from './types.ts'

/**
 * Select the initial status of an authored new fact.
 * @param kind - Epistemic kind assigned to the assertion.
 * @returns A hypothesis for inferences and predictions, or a supported assertion.
 */
export function initialAuthoredFactStatus(kind: FactVersionRecord['epistemic_kind']): 'supported' | 'hypothesis' {
  return kind === 'inference' || kind === 'prediction' ? 'hypothesis' : 'supported'
}

/**
 * Mint a prefixed opaque random identifier without touching browser-restricted `crypto.randomUUID`.
 * @param prefix - Entity prefix such as `'obs'`, `'fact'`, `'job'`, `'psg'`.
 * @returns Prefixed hexadecimal identifier.
 */
export function mintId(prefix: string): string {
  return `${prefix}_${randomBytes(12).toString('hex')}`
}

/**
 * Compute lowercase hexadecimal SHA-256 of UTF-8 text.
 * @param input - Input string.
 * @returns 64-character lowercase hex digest.
 */
export function sha256Hex(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('hex')
}

/**
 * Encode one exact tenant/namespace pair as an FTS5 posting token.
 * @param tenantId - Stored tenant identity.
 * @param namespace - Stored qualified namespace.
 * @returns One unicode61 token independent of the namespace's punctuation or script.
 */
export function passageScopeToken(tenantId: string, namespace: string): string {
  return `s${sha256Hex(JSON.stringify([tenantId, namespace]))}`
}

/**
 * Canonicalize JSON deterministically with sorted object keys.
 * @param value - JSON-compatible value.
 * @returns Canonical JSON string.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || value === undefined) return 'null'
  if (typeof value === 'boolean' || typeof value === 'number') {
    if (typeof value === 'number' && !Number.isFinite(value)) {
      throw new EmbeddedMemoryError('VALIDATION_FAILED', 'Non-finite numbers are forbidden in canonical JSON')
    }
    return JSON.stringify(value)
  }
  if (typeof value === 'string') return JSON.stringify(value)
  if (Array.isArray(value)) {
    return `[${value.map(v => canonicalJson(v)).join(',')}]`
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`
  }
  throw new EmbeddedMemoryError('VALIDATION_FAILED', `Unsupported value type: ${typeof value}`)
}

/**
 * Build FTS5 CJK/Kana/Hangul n-gram + Unicode Latin/numeric token text so SQLite FTS5 `unicode61`
 * achieves real Okapi BM25 over Chinese, Japanese, Korean, English, and mixed text without native extensions.
 * @param text - Raw multilingual text.
 * @param spec - Resolved FTS5 tokenizer specification (n-gram size & unigram policy).
 * @returns Space-delimited normalized token stream safe for SQLite FTS5 indexing.
 */
export function buildCjkLexicalIndexText(
  text: string,
  spec: ResolvedEmbeddedFtsTokenizerSpec = DEFAULT_FTS_TOKENIZER_SPEC,
): string {
  const tokens: string[] = []
  const normalized = text.normalize('NFKC')
  const latinMatches = normalized.toLowerCase().match(/[\p{Ll}\p{Nd}]+/gu)
  if (latinMatches !== null) {
    for (const m of latinMatches) tokens.push(m)
  }
  // Script-level non-space-delimited runs: Han, Hiragana, Katakana, Hangul.
  const cjkRuns = normalized.match(/[\u3040-\u309F\u30A0-\u30FF\u3400-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF]+/gu)
  const n = spec.cjkNgramSize
  if (cjkRuns !== null) {
    for (const run of cjkRuns) {
      const chars = Array.from(run)
      if (chars.length < n) {
        tokens.push(run)
      } else {
        for (let i = 0; i <= chars.length - n; i += 1) {
          tokens.push(chars.slice(i, i + n).join(''))
        }
        if (spec.emitCjkUnigrams && n > 1) {
          for (const ch of chars) tokens.push(ch)
        }
      }
    }
  }
  return tokens.join(' ')
}

/**
 * Build FTS5 code-identifier index text preserving exact snake_case, kebab-case, dotted paths,
 * model numbers, and camelCase segments for exact identifier BM25 retrieval (Section 9.6.1).
 * @param text - Raw prose or code text.
 * @returns Space-delimited code-identifier token stream.
 */
export function buildCodeIdentifierIndexText(text: string): string {
  const tokens = new Set<string>()
  const normalized = text.normalize('NFKC')
  const identMatches = normalized.match(/[A-Za-z0-9][A-Za-z0-9_./:-]{1,}/gu)
  if (identMatches !== null) {
    for (const raw of identMatches) {
      const lower = raw.toLowerCase()
      tokens.add(lower)
      if (/[_./:-]/u.test(lower)) {
        for (const seg of lower.split(/[_./:-]+/u)) {
          if (seg.length >= 2) tokens.add(seg)
        }
      }
      const camelParts = raw.replace(/([a-z0-9])([A-Z])/gu, '$1 $2').toLowerCase().split(/\s+/u)
      if (camelParts.length > 1) {
        for (const part of camelParts) {
          if (part.length >= 2) tokens.add(part)
        }
      }
    }
  }
  return [...tokens].join(' ')
}

function quoteFts5Term(token: string): string {
  return `"${token.replaceAll('"', '""')}"`
}

/**
 * Build a safe SQLite FTS5 `MATCH` query string combining multilingual n-gram terms and exact code
 * identifiers using `OR` clauses bounded by `spec.maxCodeQueryClauses` and `spec.maxTotalQueryClauses`.
 * @param query - Raw user query string.
 * @param spec - Resolved FTS5 tokenizer specification.
 * @returns Escaped FTS5 MATCH expression, or null if no searchable tokens exist.
 */
export function buildSafeFts5MatchQuery(
  query: string,
  spec: ResolvedEmbeddedFtsTokenizerSpec = DEFAULT_FTS_TOKENIZER_SPEC,
): string | null {
  const cjkTokens = buildCjkLexicalIndexText(query, spec)
    .split(/\s+/u)
    .filter(t => t.length > 0)
  const codeTokens = buildCodeIdentifierIndexText(query)
    .split(/\s+/u)
    .filter(t => t.length > 0)

  const clauses: string[] = []
  const seen = new Set<string>()

  const orderedCode = [...new Set(codeTokens)].sort((a, b) => b.length - a.length)
  for (const tok of orderedCode) {
    if (clauses.length >= spec.maxCodeQueryClauses) break
    const key = `code:${tok}`
    if (seen.has(key)) continue
    seen.add(key)
    clauses.push(`code_text:${quoteFts5Term(tok)}`)
  }

  const orderedCjk = [...new Set(cjkTokens)].sort((a, b) => b.length - a.length)
  for (const tok of orderedCjk) {
    if (clauses.length >= spec.maxTotalQueryClauses) break
    const key = `cjk:${tok}`
    if (seen.has(key)) continue
    seen.add(key)
    clauses.push(`cjk_text:${quoteFts5Term(tok)}`)
  }

  return clauses.length === 0 ? null : clauses.join(' OR ')
}

/**
 * Validate a finite, non-zero embedding vector and compute its L2 norm.
 * Rejects NaN, Infinity, empty vectors, and zero/near-zero norm vectors (`<= spec.minL2Norm`).
 * @param values - Embedding coordinates.
 * @param embeddingSpaceId - Owning embedding space ID for diagnostics.
 * @param guard - Resolved vector guard specification.
 * @returns Positive finite Euclidean L2 norm.
 */
export function validateAndNormVector(
  values: readonly number[],
  embeddingSpaceId: string,
  guard: ResolvedEmbeddedVectorGuardSpec = DEFAULT_VECTOR_GUARD_SPEC,
): number {
  if (values.length === 0) {
    throw new EmbeddedMemoryError('EMBEDDING_SPACE_ERROR', 'Embedding vector cannot be empty', {
      embeddingSpaceId,
    })
  }
  let sumSq = 0
  for (let i = 0; i < values.length; i += 1) {
    const v = values[i]
    if (v === undefined || !Number.isFinite(v)) {
      throw new EmbeddedMemoryError(
        'EMBEDDING_SPACE_ERROR',
        `Non-finite embedding value at index ${String(i)}`,
        { embeddingSpaceId, index: i },
      )
    }
    sumSq += v * v
  }
  const norm = Math.sqrt(sumSq)
  if (norm <= guard.minL2Norm) {
    throw new EmbeddedMemoryError(
      'EMBEDDING_SPACE_ERROR',
      'Refusing zero or near-zero norm embedding vector',
      { embeddingSpaceId, norm, minL2Norm: guard.minL2Norm },
    )
  }
  return norm
}

/**
 * Encode a validated numeric embedding into a compact little-endian `Float32Array` `Uint8Array` BLOB.
 * @param values - Validated embedding vector.
 * @returns Little-endian float32 byte buffer.
 */
export function encodeVectorFloat32Blob(values: readonly number[]): Uint8Array {
  const f32 = Float32Array.from(values)
  return new Uint8Array(f32.buffer, f32.byteOffset, f32.byteLength)
}

/**
 * Decode a stored little-endian Float32 BLOB back into a finite number array.
 * @param blob - Stored float32 little-endian bytes.
 * @returns Decoded numeric vector, or `null` if byte length is empty or not divisible by 4.
 */
export function decodeVectorFloat32Blob(blob: Uint8Array): readonly number[] | null {
  if (blob.byteLength === 0 || blob.byteLength % 4 !== 0) return null
  const dims = blob.byteLength / 4
  const view = new DataView(blob.buffer, blob.byteOffset, blob.byteLength)
  const out: number[] = []
  for (let i = 0; i < dims; i += 1) {
    const val = view.getFloat32(i * 4, true)
    if (!Number.isFinite(val)) return null
    out.push(val)
  }
  return out
}

/**
 * Compute exact cosine similarity between a Float32 BLOB and a query vector with precomputed norm.
 * @param blob - Stored float32 little-endian bytes.
 * @param query - Query vector.
 * @param queryNorm - Precomputed L2 norm of `query`.
 * @param guard - Resolved vector guard specification.
 * @returns Cosine similarity in `[-1, 1]`, or null on dimension mismatch or degenerate norm.
 */
export function cosineSimilarityBlob(
  blob: Uint8Array,
  query: readonly number[],
  queryNorm: number,
  guard: ResolvedEmbeddedVectorGuardSpec = DEFAULT_VECTOR_GUARD_SPEC,
): number | null {
  if (blob.byteLength !== query.length * 4 || queryNorm <= guard.minL2Norm) return null
  const view = new DataView(blob.buffer, blob.byteOffset, blob.byteLength)
  let dot = 0
  let docSq = 0
  for (let i = 0; i < query.length; i += 1) {
    const dv = view.getFloat32(i * 4, true)
    const qv = query[i] ?? 0
    dot += dv * qv
    docSq += dv * dv
  }
  const denom = Math.sqrt(docSq) * queryNorm
  return denom <= guard.minCosineDenominator ? null : dot / denom
}

/**
 * Resolve inclusive event bounds for an indivisible evidence passage.
 * @param filter - Valid time clause for the evidence request.
 * @param recordedCutoff - System time cutoff used when an at-time is omitted.
 * @returns Earliest start and latest end, with undefined for an open bound.
 */
export function passageEventBounds(filter: ValidTimeFilter, recordedCutoff: string): {
  readonly earliestEventAt?: string | undefined
  readonly latestEventAt?: string | undefined
} {
  switch (filter.relation) {
    case 'at': return { latestEventAt: filter.at_utc ?? recordedCutoff }
    case 'before': return { latestEventAt: filter.to_utc ?? filter.at_utc }
    case 'after': return { earliestEventAt: filter.from_utc ?? filter.at_utc }
    case 'between': return { earliestEventAt: filter.from_utc, latestEventAt: filter.to_utc }
    case 'any': return {}
  }
}

/**
 * Bind a normalized system cutoff and optional inclusive event bounds to a passage query.
 * @param recordedColumn - Qualified SQL column for system time from the owning query.
 * @param startExpr - Fixed SQL expression for the earliest event.
 * @param endExpr - Fixed SQL expression for the latest event.
 * @param filter - Valid-time selector.
 * @param cutoff - Inclusive system cutoff.
 * @returns SQL conditions and normalized timestamp parameters, or a false condition for invalid times.
 */
export function passageTimeSql(
  recordedColumn: string,
  startExpr: string,
  endExpr: string,
  filter: ValidTimeFilter,
  cutoff: string,
): { readonly clause: string; readonly values: readonly string[] } {
  const bounds = passageEventBounds(filter, cutoff)
  const predicates = [[recordedColumn, '<=', cutoff], [
    startExpr, '>=', bounds.earliestEventAt,
  ], [endExpr, '<=', bounds.latestEventAt]] as const
  const clauses: string[] = []
  const values: string[] = []
  for (const [expr, op, time] of predicates) {
    if (time === undefined) continue
    const ms = Date.parse(time)
    if (!Number.isFinite(ms)) return { clause: 'AND 0', values: [] }
    clauses.push(`${expr} ${op} ?`)
    values.push(new Date(ms).toISOString())
  }
  return { clause: `AND ${clauses.join(' AND ')}`, values }
}

/**
 * Check the system time and whole event span of an indivisible evidence passage.
 * @param start - Earliest event in the passage.
 * @param end - Latest event in the passage.
 * @param recorded - Time when the passage became available.
 * @param filter - Valid time clause for the evidence request.
 * @param cutoff - Latest system time visible to the request.
 * @returns Whether the passage can be presented whole within the time view.
 */
export function isPassageBitemporallyVisible(
  start: string,
  end: string,
  recorded: string,
  filter: ValidTimeFilter,
  cutoff: string,
): boolean {
  const { earliestEventAt, latestEventAt } = passageEventBounds(filter, cutoff)
  return Date.parse(recorded) <= Date.parse(cutoff)
    && (earliestEventAt === undefined || Date.parse(start) >= Date.parse(earliestEventAt))
    && (latestEventAt === undefined || Date.parse(end) <= Date.parse(latestEventAt))
}

/**
 * Evaluate bitemporal visibility `Visible(f; tau_v, tau_r) = 1[v_s <= tau_v < v_e] * 1[r_s <= tau_r < r_e]` (`DATA-01`).
 * @param fact - Bitemporal fact version interval fields.
 * @param validFilter - Valid-time predicate.
 * @param recordedCutoffIso - Recorded-time cutoff (`tau_r`).
 * @returns True when the row is visible along both reality and knowledge-recording axes.
 */
export function isFactBitemporallyVisible(
  fact: Pick<FactVersionRecord, 'valid_from' | 'valid_to' | 'recorded_from' | 'recorded_to'>,
  validFilter: ValidTimeFilter,
  recordedCutoffIso: string,
): boolean {
  const tauR = Date.parse(recordedCutoffIso)
  const rStart = Date.parse(fact.recorded_from)
  const rEnd = fact.recorded_to === null ? Number.POSITIVE_INFINITY : Date.parse(fact.recorded_to)
  if (!(rStart <= tauR && tauR < rEnd)) return false

  const vStart = Date.parse(fact.valid_from)
  const vEnd = fact.valid_to === null ? Number.POSITIVE_INFINITY : Date.parse(fact.valid_to)

  if (validFilter.relation === 'any') return true
  if (validFilter.relation === 'at') {
    const tauV = Date.parse(validFilter.at_utc ?? recordedCutoffIso)
    return vStart <= tauV && tauV < vEnd
  }
  if (validFilter.relation === 'before') {
    const bound = Date.parse(validFilter.to_utc ?? validFilter.at_utc ?? recordedCutoffIso)
    return vStart < bound
  }
  if (validFilter.relation === 'after') {
    const bound = Date.parse(validFilter.from_utc ?? validFilter.at_utc ?? recordedCutoffIso)
    return vEnd > bound
  }
  const fromMs = validFilter.from_utc === undefined ? Number.NEGATIVE_INFINITY : Date.parse(validFilter.from_utc)
  const toMs = validFilter.to_utc === undefined ? Number.POSITIVE_INFINITY : Date.parse(validFilter.to_utc)
  return vStart < toMs && fromMs < vEnd
}

/**
 * Check whether two half-open valid-time intervals `[aStart, aEnd)` and `[bStart, bEnd)` overlap.
 * Null upper bounds represent positive infinity.
 * @param aFromIso - First interval start ISO timestamp.
 * @param aToIso - First interval exclusive end ISO timestamp or null.
 * @param bFromIso - Second interval start ISO timestamp.
 * @param bToIso - Second interval exclusive end ISO timestamp or null.
 * @returns True when the intervals have non-empty intersection.
 */
export function validIntervalsOverlap(
  aFromIso: string,
  aToIso: string | null,
  bFromIso: string,
  bToIso: string | null,
): boolean {
  const aStart = Date.parse(aFromIso)
  const aEnd = aToIso === null ? Number.POSITIVE_INFINITY : Date.parse(aToIso)
  const bStart = Date.parse(bFromIso)
  const bEnd = bToIso === null ? Number.POSITIVE_INFINITY : Date.parse(bToIso)
  return aStart < bEnd && bStart < aEnd
}

/**
 * Advance a contiguous completed prefix projection watermark without ever skipping a gap
 * or failed position (Section 19.6: pos 41 fails + pos 42 succeeds => contiguous stays 40).
 * @param current - Current watermark state.
 * @param position - Positive integer change-log position.
 * @param outcome - Processing outcome for `position`.
 * @returns Updated contiguous watermark state.
 */
export function advanceContiguousWatermark(
  current: {
    readonly contiguous_position: number
    readonly completed_positions: readonly number[]
    readonly failed_positions: readonly number[]
  },
  position: number,
  outcome: 'applied' | 'noop' | 'rejected_by_policy' | 'failed',
): {
  readonly contiguous_position: number
  readonly completed_positions: number[]
  readonly failed_positions: number[]
} {
  if (!Number.isSafeInteger(position) || position < 1) {
    throw new EmbeddedMemoryError('VALIDATION_FAILED', 'Projection position must be >= 1', { position })
  }
  let contiguous = current.contiguous_position
  const completed = new Set<number>(current.completed_positions.filter(p => p > contiguous))
  const failed = new Set<number>(current.failed_positions)

  if (outcome === 'failed') {
    completed.delete(position)
    failed.add(position)
  } else {
    failed.delete(position)
    if (position > contiguous) completed.add(position)
    while (completed.has(contiguous + 1)) {
      completed.delete(contiguous + 1)
      contiguous += 1
    }
  }

  return {
    contiguous_position: contiguous,
    completed_positions: [...completed].sort((a, b) => a - b),
    failed_positions: [...failed].sort((a, b) => a - b),
  }
}
