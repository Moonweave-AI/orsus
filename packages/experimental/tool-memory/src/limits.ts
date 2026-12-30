/** Deployment limits of the memory tools and the argument checks that apply them. */

import { RECALL_SIZE_MAX_TOKENS } from '@moonweaveai/orsus-experimental-memory'
import { MemoryToolError } from './errors.ts'

/** Limits as the memory tools apply them. */
export interface MemoryToolLimits {
  /** Items a recall returns when the call omits `limit`. */
  readonly defaultRecallLimit: number
  /** Most items one recall may request. */
  readonly maxRecallLimit: number
  /** Longest query, statement, reason, or entity name, in UTF-16 code units (`String.length`). */
  readonly maxTextChars: number
  /** Most entities one remembered fact may name. */
  readonly maxEntities: number
  /** Estimated tokens a recall bundle may use when the call omits `tokenBudget`. */
  readonly defaultTokenBudget?: number | undefined
  /** Most estimated tokens one recall may request. */
  readonly maxTokenBudget: number
}

/**
 * Reject limits that no call could satisfy.
 * @param limits - the validated numeric fields.
 * @throws {MemoryToolError} `MEMORY_TOOL_INVALID_CONFIG` when a default recall limit or token budget exceeds its maximum.
 */
export function assertConsistentLimits(limits: MemoryToolLimits): void {
  if (limits.defaultRecallLimit > limits.maxRecallLimit) {
    throw new MemoryToolError(
      `memory tools: defaultRecallLimit (${limits.defaultRecallLimit}) exceeds maxRecallLimit (${limits.maxRecallLimit})`,
      'MEMORY_TOOL_INVALID_CONFIG',
    )
  }
  if (limits.defaultTokenBudget !== undefined && limits.defaultTokenBudget > limits.maxTokenBudget) {
    throw new MemoryToolError(
      `memory tools: defaultTokenBudget (${limits.defaultTokenBudget}) exceeds maxTokenBudget (${limits.maxTokenBudget})`,
      'MEMORY_TOOL_INVALID_CONFIG',
    )
  }
}

/**
 * Check a free-text argument.
 * @param name - the argument name, for the message.
 * @param value - the model-supplied text.
 * @param maxChars - longest accepted text after trimming.
 * @returns the trimmed text.
 * @throws {MemoryToolError} `MEMORY_TOOL_INVALID_ARGUMENT` when the trimmed text is empty or longer than `maxChars`.
 */
export function checkText(name: string, value: string, maxChars: number): string {
  const text = value.trim()
  if (text === '') throw new MemoryToolError(`${name} must not be empty`, 'MEMORY_TOOL_INVALID_ARGUMENT')
  if (text.length > maxChars) {
    throw new MemoryToolError(`${name} is ${text.length} characters; the limit is ${maxChars}. Shorten it.`, 'MEMORY_TOOL_INVALID_ARGUMENT')
  }
  return text
}

/**
 * Check the entity names of a fact.
 * @param values - model-supplied names.
 * @param limits - entity count and length limits.
 * @returns the trimmed names, without case-insensitive duplicates, in first-seen order.
 * @throws {MemoryToolError} `MEMORY_TOOL_INVALID_ARGUMENT` when there are too many names or one is empty or too long.
 */
export function checkEntities(values: readonly string[], limits: MemoryToolLimits): string[] {
  if (values.length > limits.maxEntities) {
    throw new MemoryToolError(`entities has ${values.length} names; the limit is ${limits.maxEntities}`, 'MEMORY_TOOL_INVALID_ARGUMENT')
  }
  const seen = new Set<string>()
  const names: string[] = []
  for (const value of values) {
    const name = checkText('entity name', value, limits.maxTextChars)
    const key = name.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    names.push(name)
  }
  return names
}

/**
 * Check the recall size.
 * @param value - the model-supplied limit, or undefined for the default.
 * @param limits - default and maximum recall size.
 * @returns the limit to search with.
 * @throws {MemoryToolError} `MEMORY_TOOL_INVALID_ARGUMENT` when `value` is outside 1 to `maxRecallLimit`.
 */
export function checkRecallLimit(value: number | undefined, limits: MemoryToolLimits): number {
  if (value === undefined) return limits.defaultRecallLimit
  if (value < 1 || value > limits.maxRecallLimit) {
    throw new MemoryToolError(`limit must be between 1 and ${limits.maxRecallLimit}, got ${value}`, 'MEMORY_TOOL_INVALID_ARGUMENT')
  }
  return value
}

/**
 * Check the recall token budget.
 * @param value - the model-supplied budget, or undefined for the default.
 * @param limits - default and maximum budget.
 * @param providerDefault - the memory provider's setting, used when the limits name no default.
 * @returns the budget to compile with.
 * @throws {MemoryToolError} `MEMORY_TOOL_INVALID_ARGUMENT` when `value` is outside 1 to the effective maximum.
 */
export function checkTokenBudget(value: number | undefined, limits: MemoryToolLimits, providerDefault?: number): number {
  if (value === undefined) {
    if (limits.defaultTokenBudget !== undefined) return limits.defaultTokenBudget
    if (providerDefault !== undefined && Number.isFinite(providerDefault)) {
      return Math.min(RECALL_SIZE_MAX_TOKENS, Math.max(1, Math.round(providerDefault)))
    }
    return Math.min(1500, limits.maxTokenBudget)
  }
  const effectiveMax = Math.max(
    limits.maxTokenBudget,
    providerDefault !== undefined && Number.isFinite(providerDefault)
      ? Math.min(RECALL_SIZE_MAX_TOKENS, Math.max(1, Math.round(providerDefault)))
      : 0,
  )
  if (value < 1 || value > effectiveMax) {
    throw new MemoryToolError(`tokenBudget must be between 1 and ${effectiveMax}, got ${value}`, 'MEMORY_TOOL_INVALID_ARGUMENT')
  }
  return value
}

const DATE_PREFIX = /^\d{4}-\d{2}-\d{2}/u

/**
 * Parse an instant argument.
 * @param name - the argument name, for the message.
 * @param value - an ISO 8601 date or date-time.
 * @returns the instant.
 * @throws {MemoryToolError} `MEMORY_TOOL_INVALID_ARGUMENT` when the text is not an ISO 8601 date or date-time.
 */
export function parseInstant(name: string, value: string): Date {
  const text = value.trim()
  const instant = DATE_PREFIX.test(text) ? new Date(text) : new Date(Number.NaN)
  if (Number.isNaN(instant.getTime())) {
    throw new MemoryToolError(`${name} must be an ISO 8601 date or date-time such as 2026-11-08T09:30:00Z, got '${value}'`, 'MEMORY_TOOL_INVALID_ARGUMENT')
  }
  return instant
}

/** Resolved bitemporal query cutoffs parsed from `memory_recall`'s `asOf` argument. */
export interface ParsedAsOf {
  /** Reality validity instant (`validAt`). */
  readonly validAt: Date
  /** ISO 8601 UTC timestamp for `validAt`. */
  readonly validAtIso: string
  /** Knowledge recording cutoff (`recordedAt`), when explicitly bounded. */
  readonly recordedAt?: Date | undefined
  /** ISO 8601 UTC timestamp for `recordedAt`, when explicitly bounded. */
  readonly recordedAtIso?: string | undefined
}

/**
 * Parse the `asOf` argument of `memory_recall` from either an ISO 8601 string (applied to both
 * `validAt` and `recordedAt`) or a bitemporal slice object (`{ validAt?, recordedAt? }`).
 * @param value - ISO 8601 date/date-time string or bitemporal slice object.
 * @param now - fallback reality instant used when only `recordedAt` is supplied.
 * @returns resolved valid-time and optional recording-time cutoffs.
 * @throws {MemoryToolError} `MEMORY_TOOL_INVALID_ARGUMENT` when neither field is supplied or a timestamp is invalid.
 */
export function parseAsOf(
  value: string | { readonly validAt?: string | undefined; readonly recordedAt?: string | undefined },
  now: Date,
): ParsedAsOf {
  if (typeof value === 'string') {
    const instant = parseInstant('asOf', value)
    const iso = instant.toISOString()
    return { validAt: instant, validAtIso: iso, recordedAt: instant, recordedAtIso: iso }
  }
  if (value.validAt === undefined && value.recordedAt === undefined) {
    throw new MemoryToolError('asOf must specify validAt or recordedAt', 'MEMORY_TOOL_INVALID_ARGUMENT')
  }
  const validAt = value.validAt === undefined ? now : parseInstant('asOf.validAt', value.validAt)
  const recordedAt = value.recordedAt === undefined ? undefined : parseInstant('asOf.recordedAt', value.recordedAt)
  return {
    validAt,
    validAtIso: validAt.toISOString(),
    ...(recordedAt === undefined ? {} : { recordedAt, recordedAtIso: recordedAt.toISOString() }),
  }
}

/**
 * Parse the instant a fact became true.
 * @param value - an ISO 8601 date or date-time.
 * @returns the instant.
 * @throws {MemoryToolError} `MEMORY_TOOL_INVALID_ARGUMENT` when the text is not an ISO 8601 date or date-time.
 */
export function parseValidFrom(value: string): Date {
  return parseInstant('validFrom', value)
}
