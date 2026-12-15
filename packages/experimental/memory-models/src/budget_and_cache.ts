/**
 * Exact/conservative tokenizer budget pre-checks (MATH-079), SHA-256 deterministic
 * cache keys (COMM-01 / MATH-085), deletion-aware cache store, bounded jittered
 * exponential backoff (Spec 9.9.3), and metered ModelRun ledger (Spec 20.3).
 *
 * @module @moonweaveai/orsus-experimental-memory-models/budget_and_cache
 */

import { createHash } from 'node:crypto'
import {
  type ModelCacheKey,
  ModelGatewayError,
  type ModelRole,
  type ModelRunRecord,
  asModelCacheKey,
} from './types.ts'

/** Token budget inputs for MATH-079: T_sys + T_input + T_prior + T_schema + T_reserve <= L_serve. */
export interface TokenBudgetCheckInput {
  readonly systemPrompt: string
  readonly inputContent: string
  readonly priorItems?: readonly {
    readonly id: string
    readonly text: string
    readonly protected?: boolean
    readonly relevanceScore?: number
  }[]
  /** Prompt text emitted once immediately before the first retained prior item. */
  readonly priorPrefix?: string
  readonly schemaJsonText?: string
  readonly schemaInjectedIntoPrompt?: boolean
  /** True when `systemPrompt` already contains the serialized schema so preflight does not count it twice. */
  readonly systemPromptIncludesSchema?: boolean
  readonly reserveOutputTokens: number
  /** Smaller configured reserve to use only when the requested one cannot fit the mandatory input. */
  readonly fallbackReserveOutputTokens?: number
  readonly serveContextLimitTokens: number
  readonly framingOverheadTokens?: number
  readonly exactTokenCounter?: (texts: readonly string[]) => Promise<readonly number[]>
}

/** Detailed breakdown produced by {@link checkAndTrimTokenBudget}. */
export interface TokenBudgetCheckResult {
  readonly withinBudget: boolean
  readonly exactness: 'exact_tokenizer' | 'conservative_upper_bound'
  readonly systemTokens: number
  readonly inputTokens: number
  readonly priorTokens: number
  readonly schemaTokens: number
  readonly reserveTokens: number
  readonly framingTokens: number
  readonly totalTokens: number
  readonly serveLimitTokens: number
  /** Remaining token headroom available for `inputContent` under `serveLimitTokens`. */
  readonly availableInputTokens: number
  readonly keptPriorIds: readonly string[]
  readonly droppedPriorIds: readonly string[]
}

/**
 * Deterministic cross-script conservative token count upper bound for Qwen / DeepSeek / GPT BPE.
 * CJK ideographs count ~1.25 tokens/char; ASCII letters/digits ~0.30 tokens/char; symbols ~0.65.
 * @param text - UTF-8 string to estimate.
 * @returns conservative positive integer token estimate (0 for empty string).
 */
export function estimateTokensConservative(text: string): number {
  if (text.length === 0) return 0
  let cjk = 0
  let asciiAlphaNum = 0
  let other = 0
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0
    if (
      (cp >= 0x4e00 && cp <= 0x9fff) ||
      (cp >= 0x3400 && cp <= 0x4dbf) ||
      (cp >= 0x3000 && cp <= 0x303f) ||
      (cp >= 0xff00 && cp <= 0xffef)
    ) {
      cjk += 1
    } else if (
      (cp >= 0x30 && cp <= 0x39) ||
      (cp >= 0x41 && cp <= 0x5a) ||
      (cp >= 0x61 && cp <= 0x7a) ||
      cp === 0x20
    ) {
      asciiAlphaNum += 1
    } else {
      other += 1
    }
  }
  return Math.max(1, Math.ceil(cjk * 1.25 + asciiAlphaNum * 0.32 + other * 0.7))
}

/** Default chat message framing overhead in tokens per Spec MATH-079. */
export const DEFAULT_FRAMING_OVERHEAD_TOKENS = 24

/** Validated configuration resolved for {@link DeletionAwareModelCache} (Spec 9.9.2). */
export interface ResolvedModelCacheConfig {
  /** Default entry TTL in milliseconds before expiry (default: 10 minutes). */
  readonly defaultTtlMs: number
  /** Maximum number of cached entries retained before oldest eviction (default: 2000). */
  readonly maxEntries: number
}

/**
 * Resolve and validate {@link DeletionAwareModelCache} configuration up front.
 * @param options - optional TTL and capacity overrides.
 * @returns validated {@link ResolvedModelCacheConfig}.
 */
export function resolveModelCacheConfig(options?: {
  readonly defaultTtlMs?: number | undefined
  readonly maxEntries?: number | undefined
}): ResolvedModelCacheConfig {
  const defaultTtlMs = options?.defaultTtlMs !== undefined ? options.defaultTtlMs : 10 * 60 * 1000
  const maxEntries = options?.maxEntries !== undefined ? options.maxEntries : 2000
  if (!Number.isFinite(defaultTtlMs) || defaultTtlMs <= 0) {
    throw new ModelGatewayError('CONFIGURATION_ERROR', `Cache defaultTtlMs must be > 0 (got ${defaultTtlMs})`)
  }
  if (!Number.isInteger(maxEntries) || maxEntries <= 0) {
    throw new ModelGatewayError('CONFIGURATION_ERROR', `Cache maxEntries must be a positive integer (got ${maxEntries})`)
  }
  return { defaultTtlMs, maxEntries }
}

async function evaluateTokenBudget(
  input: TokenBudgetCheckInput,
  throwOnOverflow: boolean,
): Promise<TokenBudgetCheckResult> {
  if (input.serveContextLimitTokens <= 0) {
    throw new ModelGatewayError('CONFIGURATION_ERROR', 'serveContextLimitTokens must be > 0')
  }
  const fallback = input.fallbackReserveOutputTokens
  const canFallback = fallback !== undefined && Number.isSafeInteger(fallback)
    && fallback > 0 && fallback < input.reserveOutputTokens && fallback < input.serveContextLimitTokens
  if (throwOnOverflow && (input.reserveOutputTokens < 0 || (input.reserveOutputTokens >= input.serveContextLimitTokens && !canFallback))) {
    throw new ModelGatewayError(
      'BUDGET_EXCEEDED',
      `reserveOutputTokens (${input.reserveOutputTokens}) must be in [0, ${input.serveContextLimitTokens})`,
      {
        retryable: false,
        details: {
          reserveTokens: input.reserveOutputTokens,
          serveLimitTokens: input.serveContextLimitTokens,
          settlement: 'not_dispatched',
        },
      },
    )
  }

  const priors = input.priorItems !== undefined ? input.priorItems : []
  const includeSchema = input.schemaInjectedIntoPrompt !== false && input.systemPromptIncludesSchema !== true
  const schemaText = includeSchema && input.schemaJsonText ? input.schemaJsonText : ''
  const framingTokens =
    input.framingOverheadTokens !== undefined
      ? input.framingOverheadTokens
      : DEFAULT_FRAMING_OVERHEAD_TOKENS

  const textsToCount = [
    input.systemPrompt,
    input.inputContent,
    schemaText,
    ...priors.map(p => p.text),
    ...(input.priorPrefix === undefined ? [] : [input.priorPrefix]),
  ]

  let counts: readonly number[]
  let exactness: 'exact_tokenizer' | 'conservative_upper_bound'
  if (input.exactTokenCounter) {
    counts = await input.exactTokenCounter(textsToCount)
    exactness = 'exact_tokenizer'
  } else {
    counts = textsToCount.map(estimateTokensConservative)
    exactness = 'conservative_upper_bound'
  }

  const systemTokens = counts[0] ?? 0
  const inputTokens = counts[1] ?? 0
  const schemaTokens = counts[2] ?? 0
  const priorPrefixTokens = input.priorPrefix === undefined ? 0 : (counts[3 + priors.length] ?? 0)
  const priorTokenList = priors.map((item, idx) => ({
    item,
    tokens: counts[3 + idx] ?? 0,
  }))

  const fixedInput = systemTokens + inputTokens + schemaTokens + framingTokens
  const protectedEntries = priorTokenList.filter(p => p.item.protected === true)
  const optionalEntries = priorTokenList
    .filter(p => p.item.protected !== true)
    .sort((a, b) => (b.item.relevanceScore ?? 0) - (a.item.relevanceScore ?? 0))

  let priorTokens = protectedEntries.reduce((acc, entry) => acc + entry.tokens, 0)
    + (protectedEntries.length === 0 ? 0 : priorPrefixTokens)
  const mandatoryInput = fixedInput + priorTokens
  const reserveTokens = canFallback
    && (input.reserveOutputTokens >= input.serveContextLimitTokens
      || mandatoryInput + input.reserveOutputTokens > input.serveContextLimitTokens)
    ? fallback
    : input.reserveOutputTokens
  let currentTotal = mandatoryInput + reserveTokens
  const availableInputTokens = Math.max(
    0,
    input.serveContextLimitTokens - systemTokens - schemaTokens - framingTokens - priorTokens - reserveTokens,
  )
  const overflow = currentTotal > input.serveContextLimitTokens
    || reserveTokens < 0
    || reserveTokens >= input.serveContextLimitTokens

  if (overflow) {
    if (throwOnOverflow) {
      throw new ModelGatewayError(
        'BUDGET_EXCEEDED',
        `MATH-079 violation: mandatory prompt + protected evidence (${currentTotal} tokens) exceeds serve limit (${input.serveContextLimitTokens}); split input along event boundaries without dropping sole counter-evidence.`,
        {
          retryable: false,
          details: {
            systemTokens,
            inputTokens,
            schemaTokens,
            reserveTokens,
            framingTokens,
            protectedPriorTokens: priorTokens,
            serveLimitTokens: input.serveContextLimitTokens,
            availableInputTokens,
            settlement: 'not_dispatched',
          },
        },
      )
    }
    return {
      withinBudget: false,
      exactness,
      systemTokens,
      inputTokens,
      priorTokens,
      schemaTokens,
      reserveTokens,
      framingTokens,
      totalTokens: currentTotal,
      serveLimitTokens: input.serveContextLimitTokens,
      availableInputTokens,
      keptPriorIds: protectedEntries.map(entry => entry.item.id),
      droppedPriorIds: optionalEntries.map(entry => entry.item.id),
    }
  }

  const keptPriorIds: string[] = protectedEntries.map(entry => entry.item.id)
  const droppedPriorIds: string[] = []

  for (const entry of optionalEntries) {
    const added = entry.tokens + (keptPriorIds.length === 0 ? priorPrefixTokens : 0)
    if (currentTotal + added <= input.serveContextLimitTokens) {
      keptPriorIds.push(entry.item.id)
      priorTokens += added
      currentTotal += added
    } else {
      droppedPriorIds.push(entry.item.id)
    }
  }

  return {
    withinBudget: currentTotal <= input.serveContextLimitTokens,
    exactness,
    systemTokens,
    inputTokens,
    priorTokens,
    schemaTokens,
    reserveTokens,
    framingTokens,
    totalTokens: currentTotal,
    serveLimitTokens: input.serveContextLimitTokens,
    availableInputTokens,
    keptPriorIds,
    droppedPriorIds,
  }
}

/**
 * Evaluate MATH-079 token budget without throwing when mandatory input exceeds the serve limit.
 * Callers use this preflight planner to partition or bisect prompts against the real bound model window.
 * @param input - prompt components, reserve, serve limit, and optional exact tokenizer callback.
 * @returns exact or conservative token accounting, available input headroom, and `withinBudget` flag.
 */
export async function planTokenBudget(
  input: TokenBudgetCheckInput,
): Promise<TokenBudgetCheckResult> {
  return evaluateTokenBudget(input, false)
}

/**
 * Enforce MATH-079 pre-call token budget (`T_sys + T_input + T_prior + T_schema + T_reserve <= L_serve`).
 * When over budget, trims lowest-relevance non-protected prior facts first and NEVER drops
 * protected items (such as sole counter-evidence). A supplied smaller reserve is used only if
 * the mandatory input cannot fit under the requested one. Throws {@link ModelGatewayError} if the
 * irreducible core still exceeds `serveContextLimitTokens`.
 * @param input - prompt components, reserve, serve limit, and optional exact tokenizer callback.
 * @returns exact or conservative token accounting plus kept/dropped prior IDs.
 */
export async function checkAndTrimTokenBudget(
  input: TokenBudgetCheckInput,
): Promise<TokenBudgetCheckResult> {
  return evaluateTokenBudget(input, true)
}

/**
 * Recursively canonicalize JSON values with sorted object keys for deterministic hashing.
 * @param value - arbitrary JSON-compatible value.
 * @returns canonical JSON string.
 */
export function canonicalJsonStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJsonStringify).join(',')}]`
  }
  const entries = Object.entries(value).sort(([a], [b]) => a.localeCompare(b))
  const parts: string[] = []
  for (const [k, v] of entries) {
    if (v === undefined) continue
    parts.push(`${JSON.stringify(k)}:${canonicalJsonStringify(v)}`)
  }
  return `{${parts.join(',')}}`
}

/**
 * Compute SHA-256 hex digest of a UTF-8 string or canonical JSON payload.
 * @param value - string or structured JSON value.
 * @returns 64-character lowercase SHA-256 hex string.
 */
export function sha256Hex(value: unknown): string {
  const payload = typeof value === 'string' ? value : canonicalJsonStringify(value)
  return createHash('sha256').update(payload, 'utf8').digest('hex')
}

/** Inputs to COMM-01 / MATH-085 generative call cache key derivation. */
export interface GenerationCacheKeyInput {
  readonly tenantId: string
  readonly taskType: string
  readonly role: ModelRole
  readonly inputHash: string
  readonly modelId: string
  readonly modelRevision: string
  readonly promptVersion: string
  readonly schemaVersion: string
  readonly policyVersion: string
  readonly aclEpoch: number
  readonly snapshotVersion: number
  readonly generationConfig: Readonly<Record<string, unknown>>
}

/**
 * Derive deterministic SHA-256 generation cache key per COMM-01 and MATH-085.
 * @param params - tenant, task, role, input hash, revisions, policy, ACL epoch, snapshot, and sampling config.
 * @returns branded {@link ModelCacheKey}.
 */
export function computeGenerationCacheKey(params: GenerationCacheKeyInput): ModelCacheKey {
  return asModelCacheKey(sha256Hex(params))
}

/** Inputs to embedding cache key derivation per Spec Section 9.9.2. */
export interface EmbeddingCacheKeyInput {
  readonly tenantId: string
  readonly modelId: string
  readonly modelRevision: string
  readonly role: 'query' | 'document'
  readonly dimensions: number
  readonly normalize: boolean
  readonly pooling: 'last_valid_token' | 'cls_token'
  readonly templateVersion: string
  readonly returnSparse: boolean
  readonly inputHash: string
}

/**
 * Derive deterministic SHA-256 embedding cache key binding space dimensions, pooling, and role.
 * @param params - tenant, model, revision, role, dimension, pooling, template, and input hash.
 * @returns branded {@link ModelCacheKey}.
 */
export function computeEmbeddingCacheKey(params: EmbeddingCacheKeyInput): ModelCacheKey {
  return asModelCacheKey(sha256Hex(params))
}

interface CacheEntry<T> {
  readonly value: T
  readonly tenantId: string
  readonly sourceIds: ReadonlySet<string>
  readonly expiresAtMs: number
}

/**
 * Tenant-isolated, TTL-bounded, deletion-aware model response cache.
 * Supports source-ID revocation so deleted memories never survive inside model caches (Spec 9.9.2).
 */
export class DeletionAwareModelCache {
  private readonly entries = new Map<ModelCacheKey, CacheEntry<unknown>>()
  private readonly defaultTtlMs: number
  private readonly maxEntries: number

  /**
   * Create a new bounded model cache.
   * @param options - default entry TTL in ms and maximum entry capacity.
   */
  constructor(options?: { readonly defaultTtlMs?: number; readonly maxEntries?: number }) {
    const resolved = resolveModelCacheConfig(options)
    this.defaultTtlMs = resolved.defaultTtlMs
    this.maxEntries = resolved.maxEntries
  }

  /**
   * Look up a cached value for a specific tenant and cache key.
   * @param key - deterministic cache key.
   * @param tenantId - requesting tenant (enforces cross-tenant isolation).
   * @param nowMs - optional clock override for deterministic tests.
   * @returns hit object or undefined when absent/expired/wrong-tenant.
   */
  get(key: ModelCacheKey, tenantId: string, nowMs = Date.now()): { readonly value: unknown } | undefined {
    const entry = this.entries.get(key)
    if (!entry) return undefined
    if (entry.tenantId !== tenantId) return undefined
    if (entry.expiresAtMs <= nowMs) {
      this.entries.delete(key)
      return undefined
    }
    return { value: entry.value }
  }

  /**
   * Store a value tagged with tenant and source IDs for deletion closure.
   * @param key - deterministic cache key.
   * @param value - immutable response payload.
   * @param options - tenant ID, source IDs for invalidation, and optional TTL.
   * @returns void.
   */
  set(
    key: ModelCacheKey,
    value: unknown,
    options: {
      readonly tenantId: string
      readonly sourceIds?: readonly string[] | undefined
      readonly ttlMs?: number | undefined
      readonly nowMs?: number | undefined
    },
  ): void {
    if (this.entries.size >= this.maxEntries && !this.entries.has(key)) {
      const oldestKey = this.entries.keys().next().value
      if (oldestKey !== undefined) {
        this.entries.delete(oldestKey)
      }
    }
    const now = options.nowMs ?? Date.now()
    this.entries.set(key, {
      value,
      tenantId: options.tenantId,
      sourceIds: new Set(options.sourceIds ?? []),
      expiresAtMs: now + (options.ttlMs ?? this.defaultTtlMs),
    })
  }

  /**
   * Purge all cache entries referencing any deleted source ID for a tenant (Spec 9.9.2 / 9.10).
   * @param tenantId - owning tenant ID.
   * @param deletedSourceIds - deleted observation/episode/fact IDs.
   * @returns number of purged cache entries.
   */
  purgeBySourceIds(tenantId: string, deletedSourceIds: readonly string[]): number {
    const targets = new Set(deletedSourceIds)
    let removed = 0
    for (const [key, entry] of this.entries.entries()) {
      if (entry.tenantId !== tenantId) continue
      for (const sid of entry.sourceIds) {
        if (targets.has(sid)) {
          this.entries.delete(key)
          removed += 1
          break
        }
      }
    }
    return removed
  }

  /**
   * Purge all cache entries owned by a tenant.
   * @param tenantId - owning tenant ID.
   * @returns number of purged cache entries.
   */
  purgeTenant(tenantId: string): number {
    let removed = 0
    for (const [key, entry] of this.entries.entries()) {
      if (entry.tenantId === tenantId) {
        this.entries.delete(key)
        removed += 1
      }
    }
    return removed
  }

  /**
   * Current number of stored entries.
   * @returns entry count.
   */
  size(): number {
    return this.entries.size
  }
}

/** Configuration for bounded jittered exponential backoff per Spec Section 9.9.3. */
export interface BackoffConfig {
  readonly baseDelayMs: number
  readonly maxDelayMs: number
  readonly maxRetries: number
  readonly jitterMin: number
  readonly jitterMax: number
}

/** Default bounded retry policy. */
export const DEFAULT_BACKOFF_CONFIG: BackoffConfig = {
  baseDelayMs: 250,
  maxDelayMs: 8000,
  maxRetries: 3,
  jitterMin: 0.5,
  jitterMax: 1.5,
}

/**
 * Compute jittered exponential backoff delay `d_j = min(d_max, d_0 * 2^j) * u_j` (Spec 9.9.3).
 * @param retryIndex - zero-based retry index `j`.
 * @param config - backoff parameters.
 * @param randomUnit - uniform value in `[0, 1]` (injectable for deterministic testing).
 * @returns non-negative delay in milliseconds, capped at `maxDelayMs * jitterMax`.
 */
export function computeBackoffDelayMs(
  retryIndex: number,
  config: BackoffConfig = DEFAULT_BACKOFF_CONFIG,
  randomUnit = Math.random(),
): number {
  const clampedUnit = Math.min(1, Math.max(0, randomUnit))
  const jitter = config.jitterMin + (config.jitterMax - config.jitterMin) * clampedUnit
  const base = Math.min(config.maxDelayMs, config.baseDelayMs * 2 ** Math.max(0, retryIndex))
  return Math.round(base * jitter)
}

/**
 * Determine whether an HTTP status code represents a transient retryable transport failure.
 * @param status - HTTP response status code.
 * @returns true for 408, 429, 500, 502, 503, 504; false otherwise (never retries 401/403/400/422).
 */
export function isRetryableHttpStatus(status: number): boolean {
  return status === 408 || status === 429 || status === 500 || status === 502 || status === 503 || status === 504
}

/** Aggregated metrics derived from {@link ModelRunLedger}. */
export interface ModelRunLedgerSummary {
  readonly totalRuns: number
  readonly freshRuns: number
  readonly cacheHits: number
  readonly failedRuns: number
  readonly degradedRuns: number
  readonly totalPromptTokens: number
  readonly totalCompletionTokens: number
  readonly totalReasoningTokens: number
  readonly totalEstimatedCostUsd: number
  readonly totalLatencyMs: number
  readonly byRole: Readonly<Record<string, {
    readonly calls: number
    readonly cacheHits: number
    readonly totalTokens: number
    readonly estimatedCostUsd: number
  }>>
}

/**
 * Append-only in-memory metered execution ledger per Spec Section 20.3.
 * Explicitly separates fresh inference from cache hits (`cacheHit: true`) and never stores secrets.
 */
export class ModelRunLedger {
  private readonly records: ModelRunRecord[] = []

  /**
   * Append a sanitized run record.
   * @param record - completed or failed model run record.
   * @returns void.
   */
  record(record: ModelRunRecord): void {
    this.records.push(record)
  }

  /**
   * Return an immutable snapshot of all recorded runs.
   * @returns readonly list of ModelRunRecord entries.
   */
  list(): readonly ModelRunRecord[] {
    return [...this.records]
  }

  /**
   * Compute aggregated token, cost, latency, and cache-hit statistics.
   * @returns {@link ModelRunLedgerSummary}.
   */
  summarize(): ModelRunLedgerSummary {
    let freshRuns = 0
    let cacheHits = 0
    let failedRuns = 0
    let degradedRuns = 0
    let totalPromptTokens = 0
    let totalCompletionTokens = 0
    let totalReasoningTokens = 0
    let totalEstimatedCostUsd = 0
    let totalLatencyMs = 0
    const byRole: Record<
      string,
      { calls: number; cacheHits: number; totalTokens: number; estimatedCostUsd: number }
    > = {}

    for (const r of this.records) {
      if (r.cacheHit) cacheHits += 1
      else freshRuns += 1
      if (r.status === 'failed') failedRuns += 1
      if (r.degraded || r.status === 'degraded') degradedRuns += 1
      totalPromptTokens += r.promptTokens
      totalCompletionTokens += r.completionTokens
      totalReasoningTokens += r.reasoningTokens
      totalEstimatedCostUsd += r.estimatedCostUsd
      totalLatencyMs += r.latencyMs

      const slot = byRole[r.role] ?? { calls: 0, cacheHits: 0, totalTokens: 0, estimatedCostUsd: 0 }
      slot.calls += 1
      if (r.cacheHit) slot.cacheHits += 1
      slot.totalTokens += r.totalTokens
      slot.estimatedCostUsd += r.estimatedCostUsd
      byRole[r.role] = slot
    }

    return {
      totalRuns: this.records.length,
      freshRuns,
      cacheHits,
      failedRuns,
      degradedRuns,
      totalPromptTokens,
      totalCompletionTokens,
      totalReasoningTokens,
      totalEstimatedCostUsd: Number(totalEstimatedCostUsd.toFixed(8)),
      totalLatencyMs: Number(totalLatencyMs.toFixed(2)),
      byRole,
    }
  }
}

/**
 * Estimate API token cost in USD using per-million input/output unit prices (MATH-084).
 * @param promptTokens - prompt token count.
 * @param completionTokens - completion token count.
 * @param inputCostPerMillionUsd - input price per 1M tokens.
 * @param outputCostPerMillionUsd - output price per 1M tokens.
 * @returns USD cost rounded to 8 decimal places.
 */
export function estimateRunCostUsd(
  promptTokens: number,
  completionTokens: number,
  inputCostPerMillionUsd: number,
  outputCostPerMillionUsd: number,
): number {
  const raw =
    (promptTokens * inputCostPerMillionUsd + completionTokens * outputCostPerMillionUsd) / 1_000_000
  return Number(raw.toFixed(8))
}
