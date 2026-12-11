/**
 * Deterministic text, hashing, Unicode code-point slicing, canonicalization, and bitemporal visibility utilities.
 * Never strips negation, numeric precision, decimals, or code casing during canonicalization (Ch. 11.2).
 * @module @moonweaveai/orsus-experimental-memory-pipeline/src/utils
 */

import { createHash } from 'node:crypto'
import { MemoryPipelineError } from './errors.ts'
import type {
  AuthorizedScope,
  FactVersionRecord,
  NormalizedTimestamp,
  PrincipalContext,
  QualifiedNamespace,
  SourceRef,
  TimeBasis,
  TimePrecision,
  TimeQuality,
  ValidTimeFilter,
} from './types.ts'

/**
 * Compute lowercase hexadecimal SHA-256 over UTF-8 encoded input text.
 * @param input - raw string to hash.
 * @returns 64-character lowercase hex digest.
 */
export function sha256Hex(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('hex')
}

/**
 * Canonicalize JSON values deterministically with recursively sorted object keys for stable hashes.
 * @param value - arbitrary JSON-serializable value.
 * @returns deterministic canonical JSON string.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(item => canonicalJson(item)).join(',')}]`
  const entries = Object.entries(value)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b))
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`
}

/**
 * Canonicalize observation content per Section 11.2: normalizes Unicode NFC and line endings ONLY,
 * preserving case, punctuation, decimal precision, code identifiers, and negation words verbatim.
 * @param content - raw observation text.
 * @returns canonicalized text suitable for SHA-256 hashing.
 */
export function canonicalizeObservationContent(content: string): string {
  return content.normalize('NFC').replaceAll('\r\n', '\n').replaceAll('\r', '\n')
}

/**
 * Compute source-identity deduplication key `k_dedup = H(tenant, source, source_event_id)` (IN-01).
 * @param tenantId - authoritative tenant identifier.
 * @param sourceId - upstream source identifier.
 * @param sourceEventId - unique event identifier within {@link sourceId}.
 * @returns deterministic SHA-256 deduplication key.
 */
export function computeDedupKey(tenantId: string, sourceId: string, sourceEventId: string): string {
  return sha256Hex(canonicalJson(['dedup.v1', tenantId, sourceId, sourceEventId]))
}

/**
 * Compute slot key `k_slot = H(tenant, namespace, subject, predicate, canonical qualifiers)` (DB-01).
 * Deliberately excludes value so conflicting single-value writes compete for the same lock.
 * @param tenantId - authoritative tenant identifier.
 * @param namespace - qualified namespace.
 * @param subjectId - normalized subject identifier.
 * @param predicate - normalized predicate name.
 * @param qualifiers - qualifier object narrowing applicability.
 * @returns deterministic SHA-256 slot key.
 */
export function computeSlotKey(
  tenantId: string,
  namespace: QualifiedNamespace,
  subjectId: string,
  predicate: string,
  qualifiers: Readonly<Record<string, unknown>>,
): string {
  return sha256Hex(
    canonicalJson([
      'slot.v1',
      tenantId,
      namespace,
      subjectId.trim().toLowerCase(),
      predicate.trim().toLowerCase(),
      qualifiers,
    ]),
  )
}

/**
 * Compute proposition key `k_prop = H(slot_key, canonical value, polarity, modality)` (DB-02).
 * @param slotKey - slot key produced by {@link computeSlotKey}.
 * @param value - proposition value.
 * @param polarity - `positive` or `negative`.
 * @param modality - proposition modality string.
 * @returns deterministic SHA-256 proposition key.
 */
export function computePropositionKey(
  slotKey: string,
  value: unknown,
  polarity: 'positive' | 'negative',
  modality: string,
): string {
  return sha256Hex(canonicalJson(['prop.v1', slotKey, value, polarity, modality]))
}

/**
 * Slice a string by 0-based Unicode code-point offsets `[start, end)` per Section 10.2.
 * Correctly handles astral-plane characters (surrogate pairs, emoji, rare CJK extensions).
 * @param text - source UTF-16 JavaScript string.
 * @param start - inclusive 0-based Unicode code-point index.
 * @param end - exclusive Unicode code-point index.
 * @returns sliced substring, or undefined when offsets are out of bounds.
 */
export function sliceByCodePoints(text: string, start: number, end: number): string | undefined {
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end < start) return undefined
  const cps = Array.from(text)
  if (end > cps.length) return undefined
  return cps.slice(start, end).join('')
}

/**
 * Count Unicode code points in a string.
 * @param text - input string.
 * @returns exact Unicode code-point length.
 */
export function codePointLength(text: string): number {
  return Array.from(text).length
}

/**
 * Verify a {@link SourceRef} against an authoritative observation's canonical content and SHA-256 hash.
 * Rejects stale offsets when content changed or offsets lie outside Unicode code-point bounds (Ch. 10.2).
 * @param ref - candidate source reference.
 * @param canonicalContent - canonical content of the referenced observation.
 * @param expectedContentSha256 - authoritative content SHA-256 stored on the observation.
 * @returns `{ valid: true, excerpt }` when verified, or `{ valid: false, reason }` otherwise.
 */
export function verifySourceRef(
  ref: SourceRef,
  canonicalContent: string | null,
  expectedContentSha256: string,
): { readonly valid: true; readonly excerpt: string } | { readonly valid: false; readonly reason: string } {
  const matchesStoredHash = ref.source_content_hash === expectedContentSha256
  const matchesRawContentHash = canonicalContent !== null
    && ref.source_content_hash === sha256Hex(canonicalContent.normalize('NFC').replace(/\r\n?/gu, '\n'))
  if (!matchesStoredHash && !matchesRawContentHash) {
    return { valid: false, reason: 'source_content_hash_mismatch' }
  }
  if (canonicalContent === null) {
    if (ref.start === 0 && ref.end === 0) return { valid: true, excerpt: '' }
    return { valid: false, reason: 'binary_observation_nonzero_text_offset' }
  }
  const excerpt = sliceByCodePoints(canonicalContent, ref.start, ref.end)
  if (excerpt === undefined) {
    return { valid: false, reason: 'code_point_offset_out_of_bounds' }
  }
  return { valid: true, excerpt }
}

/**
 * Normalize an incoming ISO-8601 timestamp (accepting explicit timezone offsets) to UTC while preserving
 * precision, basis, and quality metadata (Ch. 10.1, 10.2). Never fabricates missing dates.
 * @param rawIso - optional ISO-8601 timestamp string or null.
 * @param options - precision, basis, quality, and original expression hints.
 * @returns normalized UTC timestamp descriptor.
 * @throws {MemoryPipelineError} `VALIDATION_FAILED` when {@link rawIso} is present but malformed.
 */
export function normalizeUtcTimestamp(
  rawIso: string | null | undefined,
  options?: {
    readonly time_precision?: TimePrecision | undefined
    readonly time_basis?: TimeBasis | undefined
    readonly time_quality?: TimeQuality | undefined
    readonly original_expression?: string | undefined
  },
): NormalizedTimestamp {
  if (rawIso === null || rawIso === undefined || rawIso.trim().length === 0) {
    return {
      utc_iso: null,
      ...(options?.original_expression === undefined ? {} : { original_expression: options.original_expression }),
      time_precision: options?.time_precision ?? 'unknown',
      time_basis: options?.time_basis ?? 'unknown',
      time_quality: options?.time_quality ?? 'missing',
    }
  }
  const trimmed = rawIso.trim()
  const hasExplicitZone = /(?:Z|[+-]\d{2}:\d{2})$/u.test(trimmed)
  const isDateOnly = /^\d{4}-\d{2}-\d{2}$/u.test(trimmed)
  const parsedMs = isDateOnly
    ? Date.parse(`${trimmed}T00:00:00.000Z`)
    : hasExplicitZone
      ? Date.parse(trimmed)
      : Number.NaN
  if (Number.isNaN(parsedMs)) {
    throw new MemoryPipelineError({
      code: 'VALIDATION_FAILED',
      message: `Timestamp "${rawIso}" must be a valid ISO-8601 date or timestamp with explicit timezone offset`,
      details: { timestamp: rawIso },
    })
  }
  const inferredPrecision: TimePrecision = options?.time_precision
    ?? (isDateOnly ? 'day' : 'instant')
  return {
    utc_iso: new Date(parsedMs).toISOString(),
    original_expression: options?.original_expression ?? trimmed,
    time_precision: inferredPrecision,
    time_basis: options?.time_basis ?? (isDateOnly ? 'user_local_calendar_day' : 'event_timestamp'),
    time_quality: options?.time_quality ?? 'client_reported',
  }
}

/**
 * Validate principal access to a namespace for read, write, or delete operations (Ch. 11.1, 20.2).
 * Client-supplied `tenant_id` is strictly checked against the server principal and NEVER overrides it.
 * @param principal - server-authenticated principal.
 * @param namespace - target qualified namespace.
 * @param mode - required capability (`read`, `write`, or `delete`).
 * @param clientTenantHint - optional tenant hint provided by client payload for cross-check only.
 * @returns verified {@link AuthorizedScope}.
 * @throws {MemoryPipelineError} `TENANT_MISMATCH` or `FORBIDDEN_SCOPE`.
 */
export function authorizeNamespace(
  principal: PrincipalContext,
  namespace: QualifiedNamespace,
  mode: 'read' | 'write' | 'delete',
  clientTenantHint?: string,
): AuthorizedScope {
  if (clientTenantHint !== undefined && clientTenantHint !== principal.tenant_id) {
    throw new MemoryPipelineError({
      code: 'TENANT_MISMATCH',
      message: 'Client tenant_id does not match authenticated principal tenant',
    })
  }
  const allowedList = mode === 'read'
    ? principal.allowed_namespaces
    : mode === 'write'
      ? principal.writable_namespaces
      : principal.deletable_namespaces
  if (!allowedList.includes(namespace)) {
    throw new MemoryPipelineError({
      code: 'FORBIDDEN_SCOPE',
      message: `Principal is not authorized for ${mode} access on namespace "${namespace}"`,
      details: { namespace, mode },
    })
  }
  return {
    tenant_id: principal.tenant_id,
    namespace,
    acl_version: principal.acl_version,
  }
}

/**
 * Evaluate bitemporal visibility `Visible(f; tau_v, tau_r) = 1[v_s <= tau_v < v_e] * 1[r_s <= tau_r < r_e]` (DATA-01).
 * Treats null upper bounds (`valid_to === null`, `recorded_to === null`) as +infinity.
 * @param fact - bitemporal fact version row.
 * @param validFilter - valid-time filter predicate.
 * @param recordedCutoffIso - recorded-time cutoff (`tau_r`).
 * @returns true when the fact version is visible under both axes.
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
  // relation === 'between': half-open interval overlap [from, to) with [vStart, vEnd)
  const fromMs = validFilter.from_utc === undefined ? Number.NEGATIVE_INFINITY : Date.parse(validFilter.from_utc)
  const toMs = validFilter.to_utc === undefined ? Number.POSITIVE_INFINITY : Date.parse(validFilter.to_utc)
  return vStart < toMs && fromMs < vEnd
}

/**
 * Conservative CJK-aware token estimator used when a model-specific tokenizer callback is not injected.
 * CJK characters count as ~1.5 tokens/char; ASCII words/symbols count as ~1 token per 3.5 chars.
 * @param text - text string to measure.
 * @returns positive integer token count (0 for empty strings).
 */
export function estimateTokensConservative(text: string): number {
  if (text.length === 0) return 0
  let cjkCount = 0
  let otherCount = 0
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0
    if (
      (cp >= 0x4E00 && cp <= 0x9FFF)
      || (cp >= 0x3400 && cp <= 0x4DBF)
      || (cp >= 0x3000 && cp <= 0x303F)
      || (cp >= 0xFF00 && cp <= 0xFFEF)
    ) {
      cjkCount += 1
    } else {
      otherCount += 1
    }
  }
  return Math.max(1, Math.ceil(cjkCount * 1.5 + otherCount / 3.5))
}

/**
 * Split multilingual text (Latin, Cyrillic, Greek, CJK, Kana, Hangul, and code identifiers)
 * into normalized lowercase lexical terms for BM25 and overlap checks.
 * Preserves code identifiers, model numbers, decimals, and script-agnostic unigrams/bigrams.
 * @param text - raw text.
 * @returns array of normalized lexical terms.
 */
export function tokenizeLexical(text: string): string[] {
  const tokens: string[] = []
  const wordMatches = text.toLowerCase().match(/[\p{L}\p{N}_./:-]+/gu)
  if (wordMatches !== null) {
    for (const m of wordMatches) {
      if (m.length > 0 && !/^[\u3040-\u30FF\u3400-\u9FFF\uAC00-\uD7AF]+$/u.test(m)) {
        tokens.push(m)
      }
    }
  }
  const logographicRuns = text.match(/[\u3040-\u30FF\u3400-\u9FFF\uAC00-\uD7AF]+/gu)
  if (logographicRuns !== null) {
    for (const run of logographicRuns) {
      const chars = Array.from(run)
      for (const ch of chars) tokens.push(ch)
      for (let i = 0; i < chars.length - 1; i += 1) {
        const a = chars[i]
        const b = chars[i + 1]
        if (a !== undefined && b !== undefined) tokens.push(`${a}${b}`)
      }
    }
  }
  return tokens
}

/**
 * Extract language-agnostic literal preservation tokens (numeric literals with optional attached symbols,
 * ISO-8601 dates/timestamps, and alphanumeric technical identifiers) for Stage 3 verification (Ch. 13.1).
 * Polarity/contradiction verification is delegated to NLI or structured schema fields rather than
 * language-specific keyword regexes.
 * @param text - source or summary prose.
 * @returns structured sets of extracted preservation tokens.
 */
export function extractPreservationTokens(text: string): {
  readonly numbersAndUnits: ReadonlySet<string>
  readonly dates: ReadonlySet<string>
  readonly negations: ReadonlySet<string>
  readonly identifiers: ReadonlySet<string>
} {
  const numbersAndUnits = new Set<string>(
    (text.match(/\b\d+(?:\.\d+)?(?:%|[A-Za-z]{1,6})?\b/gu) ?? [])
      .map(s => s.toLowerCase().replace(/\s+/gu, '')),
  )
  const dates = new Set<string>(
    (text.match(/\b\d{4}-\d{2}-\d{2}\b/gu) ?? []),
  )
  const negations = new Set<string>()
  const identifiers = new Set<string>(
    (text.match(/\b[A-Za-z][A-Za-z0-9_-]*\d+[A-Za-z0-9_.-]*\b|\b[A-Z][a-zA-Z0-9_]+(?:\/[A-Za-z0-9_.-]+)+\b/gu) ?? []),
  )
  return { numbersAndUnits, dates, negations, identifiers }
}

/**
 * Compute the unified model cache key hashing the UNION of MATH-085 (`generation_config`, `snapshot_version`)
 * and COMM-01 (`prompt_version`, `schema_version`, `policy_version`, `acl_epoch`) so neither prompt/ACL drift
 * nor generation/snapshot drift can ever produce a stale cache collision.
 * @param input - complete cache-key inputs across MATH-085 and COMM-01.
 * @returns deterministic SHA-256 hex digest.
 */
export function computeUnifiedModelCacheKey(input: {
  readonly tenant_id: string
  readonly task_type: string
  readonly model_id: string
  readonly model_revision: string
  readonly prompt_version: string
  readonly schema_version: string
  readonly policy_version: string
  readonly acl_epoch: number
  readonly snapshot_version: number
  readonly generation_config: Readonly<Record<string, unknown>>
  readonly input_hash: string
}): string {
  return sha256Hex(canonicalJson({
    tenant_id: input.tenant_id,
    task_type: input.task_type,
    model_id: input.model_id,
    model_revision: input.model_revision,
    prompt_version: input.prompt_version,
    schema_version: input.schema_version,
    policy_version: input.policy_version,
    acl_epoch: input.acl_epoch,
    snapshot_version: input.snapshot_version,
    generation_config: input.generation_config,
    input_hash: input.input_hash,
  }))
}
