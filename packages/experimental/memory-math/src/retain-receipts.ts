/** Retain source receipts: stored-value validation, canonical projection and session coverage. */

/** Structural disposition of one source observation in a completed Retain interval. */
export interface RetainSourceDisposition {
  readonly sequence: number
  /** Source-only means the current writer recorded no claim, evidence contribution, or blocker for this source. */
  readonly disposition: 'grounded' | 'nonassertion' | 'unsupported' | 'unresolved' | 'source_only'
  /** Model validation made an unresolved source ineligible for consolidation. */
  readonly cause?: 'invalid_model_result'
}

/** Durable authored-source outcomes, keyed by the enclosing scoped Retain window. */
export interface RetainWindowSourceReceipt {
  readonly schema_version: 'retain-window-sources.v1' | 'retain-window-sources.v2'
  readonly seq_start: number
  readonly seq_end: number
  readonly source_dispositions: readonly RetainSourceDisposition[]
}

interface RetainSessionSourceCounts {
  readonly unknown_prefix: boolean
  readonly completed_through_sequence: number
  /** Number of authored sources accounted for by instrumented completions. */
  readonly expected_source_count: number
  readonly grounded_source_count: number
  readonly nonassertion_source_count: number
  readonly unsupported_source_count: number
  readonly unresolved_source_count: number
}

/** Counted dispositions through the last completed interval in the active scope epoch. */
export type RetainSessionSourceSummary = RetainSessionSourceCounts & (
  | { readonly schema_version: 'retain-session-sources.v1' }
  | { readonly schema_version: 'retain-session-sources.v2'; readonly source_only_source_count: number }
)

/**
 * Check an ordered, nonempty source receipt loaded from durable storage.
 * @param value - decoded stored receipt.
 * @returns Whether the value has supported fields and ordered in-window sequences.
 */
export function isRetainWindowSourceReceipt(value: unknown): value is RetainWindowSourceReceipt {
  if (typeof value !== 'object' || value === null
    || !('schema_version' in value)
    || (value.schema_version !== 'retain-window-sources.v1' && value.schema_version !== 'retain-window-sources.v2')
    || !('seq_start' in value) || typeof value.seq_start !== 'number' || !Number.isSafeInteger(value.seq_start)
    || !('seq_end' in value) || typeof value.seq_end !== 'number' || !Number.isSafeInteger(value.seq_end)
    || value.seq_start < 1 || value.seq_end < value.seq_start
    || !('source_dispositions' in value) || !Array.isArray(value.source_dispositions)
    || value.source_dispositions.length === 0) return false
  const { seq_start: start, seq_end: end } = value
  let previous = start - 1
  return value.source_dispositions.every((entry: unknown) => {
    if (typeof entry !== 'object' || entry === null || !('sequence' in entry)
      || typeof entry.sequence !== 'number' || !Number.isSafeInteger(entry.sequence)
      || entry.sequence <= previous || entry.sequence > end || !('disposition' in entry)
      || (entry.disposition !== 'grounded' && entry.disposition !== 'nonassertion'
        && entry.disposition !== 'unsupported' && entry.disposition !== 'unresolved'
        && (entry.disposition !== 'source_only' || value.schema_version !== 'retain-window-sources.v2'))) return false
    if ('cause' in entry && (entry.disposition !== 'unresolved' || entry.cause !== 'invalid_model_result')) return false
    previous = entry.sequence
    return true
  })
}

/**
 * Copy durable receipt fields and discard undeclared metadata.
 * @param receipt - structurally valid receipt.
 * @returns Independent receipt containing only its declared fields.
 */
export function copyRetainWindowSourceReceipt(receipt: RetainWindowSourceReceipt): RetainWindowSourceReceipt {
  return {
    schema_version: receipt.schema_version,
    seq_start: receipt.seq_start,
    seq_end: receipt.seq_end,
    source_dispositions: receipt.source_dispositions.map(({ sequence, disposition, cause }) => ({
      sequence, disposition, ...(cause === undefined ? {} : { cause }),
    })),
  }
}

/**
 * Check a stored Retain source summary.
 * @param value - decoded stored summary.
 * @returns Whether the summary contains supported counters and a coverage flag.
 */
export function isRetainSessionSourceSummary(value: unknown): value is RetainSessionSourceSummary {
  if (typeof value !== 'object' || value === null || !('schema_version' in value)
    || (value.schema_version !== 'retain-session-sources.v1' && value.schema_version !== 'retain-session-sources.v2')
    || !('unknown_prefix' in value) || typeof value.unknown_prefix !== 'boolean') return false
  const keys = ['grounded_source_count', 'nonassertion_source_count', 'unsupported_source_count', 'unresolved_source_count']
  if (value.schema_version === 'retain-session-sources.v2') keys.push('source_only_source_count')
  if (Object.keys(value).length !== keys.length + 4) return false
  let accounted = 0
  for (const key of keys) {
    const count: unknown = Reflect.get(value, key)
    if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0) return false
    accounted += count
  }
  return 'completed_through_sequence' in value && typeof value.completed_through_sequence === 'number'
    && Number.isSafeInteger(value.completed_through_sequence) && value.completed_through_sequence > 0
    && accounted <= value.completed_through_sequence
    && 'expected_source_count' in value && value.expected_source_count === accounted
}

/**
 * Extend known session coverage after one authoritative window completion.
 * @param prior - summary from the preceding completed interval.
 * @param receipt - recorded source outcomes, when instrumented.
 * @param start - inclusive completed interval start.
 * @param end - inclusive completed interval end.
 * @returns Summary with only measured counts, or undefined when the session remains uninstrumented.
 */
export function summarizeRetainSources(
  prior: RetainSessionSourceSummary | undefined,
  receipt: RetainWindowSourceReceipt | undefined,
  start: number,
  end: number,
): RetainSessionSourceSummary | undefined {
  if (prior === undefined && receipt === undefined) return undefined
  const counts = {
    grounded: prior?.grounded_source_count ?? 0,
    nonassertion: prior?.nonassertion_source_count ?? 0,
    unsupported: prior?.unsupported_source_count ?? 0,
    unresolved: prior?.unresolved_source_count ?? 0,
    source_only: prior?.schema_version === 'retain-session-sources.v2' ? prior.source_only_source_count : 0,
  }
  for (const row of receipt?.source_dispositions ?? []) counts[row.disposition] += 1
  const summary = {
    completed_through_sequence: end,
    unknown_prefix: prior?.unknown_prefix === true || (prior?.completed_through_sequence ?? 0) + 1 !== start
      || receipt?.source_dispositions.length !== end - start + 1,
    expected_source_count: counts.grounded + counts.nonassertion + counts.unsupported + counts.unresolved + counts.source_only,
    grounded_source_count: counts.grounded,
    nonassertion_source_count: counts.nonassertion,
    unsupported_source_count: counts.unsupported,
    unresolved_source_count: counts.unresolved,
  }
  return prior?.schema_version === 'retain-session-sources.v2' || receipt?.schema_version === 'retain-window-sources.v2'
    ? { ...summary, schema_version: 'retain-session-sources.v2', source_only_source_count: counts.source_only }
    : { ...summary, schema_version: 'retain-session-sources.v1' }
}
