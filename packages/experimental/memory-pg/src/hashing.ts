/** Deterministic canonical serialization, SHA-256 keys (IN-01, DB-01, DB-02), and 64-bit advisory lock keys. */

import { createHash, randomBytes } from 'node:crypto'

/**
 * Recursively serialize any JSON-compatible value with sorted object keys so equivalent
 * payloads produce identical canonical JSON strings.
 * @param value - JSON-compatible input value.
 * @returns Deterministic canonical JSON string.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || value === undefined) return 'null'
  if (typeof value === 'boolean' || typeof value === 'number') {
    if (typeof value === 'number' && !Number.isFinite(value)) {
      throw new RangeError('Non-finite numbers are forbidden in canonical JSON')
    }
    return JSON.stringify(value)
  }
  if (typeof value === 'string') return JSON.stringify(value)
  if (Array.isArray(value)) {
    return `[${value.map(item => canonicalJson(item)).join(',')}]`
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`
  }
  throw new TypeError(`Unsupported value type in canonicalJson: ${typeof value}`)
}

/**
 * Compute lowercase hex SHA-256 digest of a UTF-8 string.
 * @param input - Input string.
 * @returns 64-character lowercase hexadecimal SHA-256 digest.
 */
export function sha256Hex(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('hex')
}

/**
 * Canonicalize observation content per Section 11.2 (IN-01): normalizes Unicode to NFC
 * and line endings to LF without stripping negations, decimal precision, or code case.
 * @param content - Raw observation text content.
 * @returns Canonicalized content string.
 */
export function canonicalizeContent(content: string): string {
  return content.normalize('NFC').replace(/\r\n?/g, '\n')
}

/**
 * Compute content SHA-256 for an observation payload (IN-01).
 * @param content - Observation text (or null when objectUri-only).
 * @param objectUri - Optional binary/media object URI.
 * @returns Hex SHA-256 digest.
 */
export function computeContentSha256(content: string | null, objectUri: string | null): string {
  const canonicalText = content !== null ? canonicalizeContent(content) : ''
  return sha256Hex(canonicalJson({ content: canonicalText, objectUri: objectUri ?? null }))
}

/**
 * Compute source event deduplication identity `k_dedup = H(tenant, source, source_event_id)` (IN-01).
 * @param tenantId - Tenant identifier.
 * @param sourceId - Logical source system identifier.
 * @param sourceEventId - Source-assigned event identifier.
 * @returns Hex SHA-256 dedup key.
 */
export function computeDedupKey(tenantId: string, sourceId: string, sourceEventId: string): string {
  return sha256Hex(canonicalJson({ tenantId, sourceId, sourceEventId }))
}

/**
 * Compute canonical fact slot key `k_slot = H(tenant, namespace, subject, predicate, canonical qualifiers)` (DB-01).
 * Excludes value so conflicting values for the same slot compete on the exact same lock.
 * @param params - Slot identity components.
 * @returns Hex SHA-256 slot key.
 */
export function computeSlotKey(params: {
  readonly tenantId: string
  readonly namespace: string
  readonly subjectId: string
  readonly predicate: string
  readonly qualifiers: Readonly<Record<string, unknown>>
}): string {
  return sha256Hex(
    canonicalJson({
      tenantId: params.tenantId,
      namespace: params.namespace,
      subjectId: params.subjectId,
      predicate: params.predicate,
      qualifiers: params.qualifiers,
    }),
  )
}

/**
 * Compute canonical proposition key `k_prop = H(k_slot, canonical value, polarity, modality)` (DB-02).
 * @param params - Proposition identity components.
 * @returns Hex SHA-256 proposition key.
 */
export function computePropositionKey(params: {
  readonly slotKey: string
  readonly value: unknown
  readonly polarity: 'positive' | 'negative' | 'neutral'
  readonly modality: string
}): string {
  return sha256Hex(
    canonicalJson({
      slotKey: params.slotKey,
      value: params.value,
      polarity: params.polarity,
      modality: params.modality,
    }),
  )
}

/**
 * Compute segmentation job idempotency key incorporating `(scope, session_id, target_seq)`
 * so completing round 1 never permanently blocks future rounds (Section 25.9).
 * @param scopeId - Namespace scope identifier.
 * @param sessionId - Session identifier.
 * @param targetSeq - Target observation sequence number.
 * @returns Stable segmentation job idempotency key.
 */
export function computeSegmentationJobKey(
  scopeId: string,
  sessionId: string,
  targetSeq: number | bigint,
): string {
  return `segment:${scopeId}:${sessionId}:seq:${String(targetSeq)}`
}

/**
 * Derive a deterministic signed 64-bit PostgreSQL advisory lock key from a domain namespace and key string.
 * @param domain - Lock namespace prefix (e.g. `'slot'`, `'source'`, `'feedback'`).
 * @param key - Domain-specific identifier.
 * @returns Signed 64-bit integer string safe to bind as `bigint` in `pg_advisory_xact_lock($1::bigint)`.
 */
export function advisoryLockKeyInt64(domain: string, key: string): string {
  const digest = createHash('sha256').update(`${domain}:${key}`, 'utf8').digest()
  return digest.readBigInt64BE(0).toString(10)
}

/**
 * Mint an opaque cryptographically random identifier without touching browser-restricted `crypto.randomUUID`.
 * @param prefix - Human-readable entity prefix (e.g. `'obs'`, `'job'`, `'evt'`).
 * @returns Prefixed random hex identifier.
 */
export function mintId(prefix: string): string {
  return `${prefix}_${randomBytes(12).toString('hex')}`
}

/**
 * Compute L2 norm of a numeric embedding vector and validate all components are finite.
 * @param values - Embedding coordinates.
 * @returns Euclidean L2 norm.
 */
export function computeVectorL2Norm(values: readonly number[]): number {
  let sumSq = 0
  for (let i = 0; i < values.length; i += 1) {
    const v = values[i]
    if (v === undefined || !Number.isFinite(v)) {
      throw new RangeError(`Embedding coordinate at index ${String(i)} is not finite`)
    }
    sumSq += v * v
  }
  return Math.sqrt(sumSq)
}

/**
 * Format a finite numeric vector into pgvector literal notation `[v0,v1,...]`.
 * @param values - Embedding coordinates.
 * @returns Validated pgvector text literal.
 */
export function formatPgVectorLiteral(values: readonly number[]): string {
  for (let i = 0; i < values.length; i += 1) {
    const v = values[i]
    if (v === undefined || !Number.isFinite(v)) {
      throw new RangeError(`Non-finite embedding value at index ${String(i)}`)
    }
  }
  return `[${values.join(',')}]`
}
