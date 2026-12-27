/**
 * Deterministic text, hashing, Unicode code-point slicing, canonicalization, and bitemporal visibility utilities.
 * Never strips negation, numeric precision, decimals, or code casing during canonicalization (Ch. 11.2).
 * @module @moonweaveai/orsus-experimental-memory-pipeline/src/utils
 */

import { createHash } from 'node:crypto'
import { compareStringsDeterministic } from '@moonweaveai/orsus-experimental-memory-math'
import { HOURLY_LIMIT_REASON, MemoryPipelineError, RECALL_ENDED_REASON } from './errors.ts'
import type {
  AuthorizedScope,
  NormalizedTimestamp,
  PrincipalContext,
  QualifiedNamespace,
  RetainDerivationFailure,
  TimeBasis,
  TimePrecision,
  TimeQuality,
} from './types.ts'

export { compareStringsDeterministic }

export {
  isFactBitemporallyVisible,
  isPassageBitemporallyVisible,
  passageEventBounds,
} from '@moonweaveai/orsus-experimental-memory-embedded'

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
  if (typeof value === 'number' && !Number.isFinite(value)) {
    throw new RangeError('Non-finite numbers are forbidden in canonical JSON')
  }
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(item => canonicalJson(item)).join(',')}]`
  const entries = Object.entries(value)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => compareStringsDeterministic(a, b))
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
  return sha256Hex(canonicalJson({ tenantId, sourceId, sourceEventId }))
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
  polarity: 'positive' | 'negative' | 'neutral',
  modality: string,
): string {
  return sha256Hex(canonicalJson(['prop.v1', slotKey, value, polarity, modality]))
}

/**
 * Count Unicode code points in a string.
 * @param text - input string.
 * @returns exact Unicode code-point length.
 */
export function codePointLength(text: string): number {
  return Array.from(text).length
}

const ISO_DATE_OR_TIMESTAMP =
  /^\d{4}-\d{2}-\d{2}(?:T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d))?$/u

/**
 * Parse an evidence date or explicitly zoned instant using the shared wire grammar.
 * @param value - Untrusted date field from an assertion or an API request.
 * @returns UTC instant, or undefined for invalid dates, times or offsets.
 */
export function parseEvidenceTimestamp(value: string): string | undefined {
  if (!ISO_DATE_OR_TIMESTAMP.test(value)) return undefined
  const day = value.slice(0, 10)
  const calendarDate = new Date(`${day}T00:00:00.000Z`)
  const instant = new Date(value)
  return Number.isFinite(instant.getTime()) && Number.isFinite(calendarDate.getTime())
    && calendarDate.toISOString().slice(0, 10) === day ? instant.toISOString() : undefined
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

function readObjectField(value: unknown, key: string): unknown {
  if (typeof value !== 'object' || value === null || !(key in value)) return undefined
  return Object.getOwnPropertyDescriptor(value, key)?.value
}

/**
 * Determine whether an error signals that no LLM provider is configured for the requested role.
 * @param err - Caught error value.
 * @returns True iff the failure indicates an unconfigured LLM role.
 */
export function isLlmNotConfiguredError(err: unknown): boolean {
  if (err instanceof MemoryPipelineError) return err.code === 'LLM_NOT_CONFIGURED'
  const code = readObjectField(err, 'code')
  return code === 'LLM_NOT_CONFIGURED'
}

const TRANSIENT_ERROR_CODES: ReadonlySet<string> = new Set([
  'RATE_LIMITED',
  'DEPENDENCY_UNAVAILABLE',
  'DEADLINE_EXCEEDED',
  'MODEL_TIMEOUT',
  'TIMEOUT',
  'ETIMEDOUT',
  'ECONNRESET',
  'ECONNREFUSED',
  'EPIPE',
  'FETCH_FAILED',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_SOCKET',
])

const TRANSIENT_HTTP_STATUSES: ReadonlySet<number> = new Set([429, 502, 503, 504])

/** Statuses with which a provider refuses the content or the size of one request. */
const REJECTED_REQUEST_STATUSES: ReadonlySet<number> = new Set([400, 413, 422])

/**
 * Determine whether a caught model/transport error is transient and safe to retry with backoff.
 * Deterministic auth, scope, validation, and unconfigured-LLM errors are never transient.
 * @param err - Caught error value.
 * @returns True for rate-limit, timeout, connection reset, and 502/503/504 failures.
 */
export function isTransientModelError(err: unknown): boolean {
  if (isLlmNotConfiguredError(err)) return false
  if (err instanceof MemoryPipelineError) {
    // Asking again within the hour cannot succeed, so the caller defers the work instead; a recall that ended asks no more.
    if (err.details?.['reason'] === HOURLY_LIMIT_REASON || err.details?.['reason'] === RECALL_ENDED_REASON) return false
    if (
      err.code === 'VALIDATION_FAILED'
      || err.code === 'FORBIDDEN_SCOPE'
      || err.code === 'UNAUTHENTICATED'
      || err.code === 'SOURCE_REVOKED'
    ) {
      return false
    }
    return TRANSIENT_ERROR_CODES.has(err.code) || TRANSIENT_HTTP_STATUSES.has(err.status)
  }
  const code = readObjectField(err, 'code')
  if (typeof code === 'string' && TRANSIENT_ERROR_CODES.has(code)) return true
  const status = readObjectField(err, 'status') ?? readObjectField(err, 'statusCode')
  if (typeof status === 'number' && TRANSIENT_HTTP_STATUSES.has(status)) return true
  if (err instanceof Error) {
    return /\b(?:429|502|503|504|ECONNRESET|ETIMEDOUT|MODEL_TIMEOUT)\b/iu.test(err.message)
  }
  return false
}

/**
 * Name the failure that leaves a Retain window pending for another attempt.
 * @param err - Caught error value of one memory model task.
 * @returns The pending reason, or `undefined` when nothing says that the same request can succeed later.
 *   Repeating such a window would hold back every later window of its session.
 */
export function pendingDerivationCode(err: unknown): RetainDerivationFailure['code'] | undefined {
  if (isLlmNotConfiguredError(err)) return 'LLM_NOT_CONFIGURED'
  if (err instanceof MemoryPipelineError) {
    if (err.details?.['reason'] === HOURLY_LIMIT_REASON) return 'MODEL_UNAVAILABLE'
    return isTransientModelError(err) && err.details?.['repeat_later'] !== false ? 'MODEL_UNAVAILABLE' : undefined
  }
  const code = readObjectField(err, 'code')
  if (isTransientModelError(err) || code === 'NETWORK_ERROR' || code === 'AUTH_ERROR') return 'MODEL_UNAVAILABLE'
  // The model gateway reports a status whenever no model answered; only these statuses refuse the request itself.
  const status = readObjectField(err, 'status')
  return typeof status === 'number' && !REJECTED_REQUEST_STATUSES.has(status) ? 'MODEL_UNAVAILABLE' : undefined
}

/**
 * Execute an asynchronous operation with bounded jittered exponential backoff for transient errors.
 * Non-transient errors propagate immediately on the first attempt without delay.
 * @param operation - Asynchronous function returning a value.
 * @param options - Retry attempt ceiling, base backoff delay, and optional sleep override for tests.
 * @returns Result of the first successful attempt.
 */
export async function withTransientRetry<T>(
  operation: () => Promise<T>,
  options: {
    readonly maxRetries: number
    readonly baseMs: number
    readonly sleep?: ((ms: number) => Promise<void>) | undefined
  },
): Promise<T> {
  const attempts = Math.max(0, options.maxRetries)
  const baseMs = Math.max(1, options.baseMs)
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms)
    timer.unref()
  }))

  let lastError: unknown
  for (let attempt = 0; attempt <= attempts; attempt += 1) {
    try {
      return await operation()
    } catch (error: unknown) {
      lastError = error
      if (attempt >= attempts || !isTransientModelError(error)) {
        throw error
      }
      const retryAfter = error instanceof MemoryPipelineError ? error.retryAfterMs : undefined
      const jitter = 0.75 + Math.random() * 0.5
      const computed = Math.round(baseMs * Math.pow(2, attempt) * jitter)
      const waitMs = Math.min(30_000, Math.max(computed, retryAfter ?? 0))
      await sleep(waitMs)
    }
  }
  throw lastError
}

/**
 * Narrow parsed model JSON to a keyed object.
 * @param value - candidate value.
 * @returns true for a non-null object that is not an array.
 */
export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Normalize a model-supplied timestamp.
 * @param raw - candidate value.
 * @returns the ISO-8601 UTC form, or null when the value is not a parseable non-blank string.
 */
export function normalizeIsoOrNull(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (trimmed.length === 0) return null
  const ms = Date.parse(trimmed)
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null
}
