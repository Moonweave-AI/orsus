/**
 * Bitemporal chronological supersession ordering comparator, visibility predicate,
 * and deterministic timeline status classification.
 *
 * Covers Ch. 5.6 / MATH-030 (bitemporal intervals [v^-, v^+), [b^-, b^+)),
 * MATH-031 & Ch. 10.4 / DATA-01 (As-Of visibility predicate), Ch. 24.3
 * (bitemporal concrete rows), and Orsus Memory v2 supersession timeline ordering.
 */

import {
  MemoryMathError,
  assertFinite,
  assertIntegerAtLeast,
  compareStringsDeterministic,
} from './quantities.ts'

/**
 * Explicit ordering policy for records with unknown real-world start time (`validFromMs === null`).
 * Per Ch. 5.6 / MATH-030, missing start times must never be silently rewritten as -Infinity.
 */
export type NullValidFromPolicy = 'nulls_last' | 'nulls_first' | 'fallback_to_recorded_from'

/** Bitemporal memory or fact version record participating in chronological supersession ordering (MATH-030). */
export interface ChronologicalSupersessionRecord {
  /** Stable unique non-empty record identifier used as final deterministic tie-breaker. */
  readonly id: string
  /** Real-world validity start v^- in UTC epoch milliseconds, or null when start time is unknown. */
  readonly validFromMs: number | null
  /** Real-world validity end v^+ (exclusive) in UTC epoch milliseconds, or null for open interval (+Infinity). */
  readonly validToMs: number | null
  /** System transaction start b^- in UTC epoch milliseconds (always known when committed). */
  readonly recordedFromMs: number
  /** System transaction end b^+ (exclusive) in UTC epoch milliseconds, or null for open interval (+Infinity). */
  readonly recordedToMs: number | null
  /** Monotonic commit sequence number >= 0. */
  readonly seq: number
  /** Optional explicit supersession marker when a superseding edge is already resolved in storage. */
  readonly explicitlySuperseded?: boolean
}

/** Partial configuration for chronological ordering resolved via `resolveChronologicalOrderSpec`. */
export interface ChronologicalOrderConfig {
  /** Policy for ordering `validFromMs === null` relative to known valid start timestamps. */
  readonly nullValidFromPolicy?: NullValidFromPolicy
  /** Whether zero-width half-open intervals (`start === end`) are permitted (default true). */
  readonly allowZeroWidthInterval?: boolean
}

/** Fully resolved and validated chronological comparator specification. */
export interface ChronologicalOrderSpec {
  /** Policy for ordering `validFromMs === null`. */
  readonly nullValidFromPolicy: NullValidFromPolicy
  /** Whether zero-width half-open intervals (`start === end`) are permitted. */
  readonly allowZeroWidthInterval: boolean
}

/** Bitemporal query evaluation point (tau_v, tau_r) for As-Of visibility (MATH-031 / DATA-01). */
export interface BitemporalAsOfSpec {
  /** Real-world validity evaluation timestamp tau_v in UTC epoch milliseconds. */
  readonly validAtMs: number
  /** System knowledge cutoff timestamp tau_r (or tau_b) in UTC epoch milliseconds. */
  readonly recordedAtMs: number
}

/** Semantic timeline status derived strictly from bitemporal intervals and sequence order (Ch. 24.3 / v2 Plan). */
export type ChronologicalTimelineStatus =
  | 'earlier'
  | 'superseded'
  | 'current_latest'
  | 'scheduled_future'
  | 'not_yet_recorded'

/** Partial configuration for `orderChronologicalTimeline` resolved via `resolveChronologicalTimelineSpec`. */
export interface ChronologicalTimelineConfig {
  /** Nested chronological ordering configuration. */
  readonly order?: ChronologicalOrderConfig
  /**
   * Whether records with `validFromMs === null` are treated as valid at `validAtMs` when `validToMs` is open or later.
   * Per Ch. 5.6 / MATH-030, defaults to false so unknown start times are not silently assumed to hold from -Infinity.
   */
  readonly treatUnknownValidFromAsVisible?: boolean
  /**
   * When true (single-valued predicate slot per Ch. 5.6 L927), if multiple records are simultaneously
   * valid and transaction-active at (tau_v, tau_r), only the chronologically latest is marked `current_latest`
   * and earlier active records are marked `superseded`. When false (multi-valued), all valid-active rows are `current_latest`.
   */
  readonly singleValuedSlot?: boolean
}

/** Fully resolved and validated timeline classification specification. */
export interface ChronologicalTimelineSpec {
  /** Resolved chronological ordering spec. */
  readonly order: ChronologicalOrderSpec
  /** Explicit visibility policy for unknown `validFromMs === null`. */
  readonly treatUnknownValidFromAsVisible: boolean
  /** Single-valued vs multi-valued slot resolution policy (Ch. 5.6). */
  readonly singleValuedSlot: boolean
}

/** One chronologically sorted and bitemporally annotated timeline entry. */
export interface ChronologicalTimelineEntry<T extends ChronologicalSupersessionRecord> {
  /** Original typed record preserved without casting. */
  readonly record: T
  /** 0-based index in ascending chronological order. */
  readonly chronologicalIndex: number
  /** Derived semantic timeline status at the requested As-Of point. */
  readonly status: ChronologicalTimelineStatus
  /** True iff transaction interval [b^-, b^+) contains tau_r. */
  readonly transactionActiveAtAsOf: boolean
  /** True iff real-world validity interval [v^-, v^+) contains tau_v under spec policy. */
  readonly validAtAsOf: boolean
  /** True iff MATH-031 / DATA-01 Visible(f; tau_v, tau_r) = 1. */
  readonly visibleAtAsOf: boolean
}

/** Output of `orderChronologicalTimeline`. */
export interface ChronologicalTimelineResult<T extends ChronologicalSupersessionRecord> {
  /** Records sorted in ascending `(valid_from, recorded_from, seq)` order with deterministic status labels. */
  readonly entries: readonly ChronologicalTimelineEntry<T>[]
  /** IDs of entries classified as `current_latest` in ascending chronological order. */
  readonly currentLatestIds: readonly string[]
  /** IDs of entries satisfying `visibleAtAsOf === true` (MATH-031 / DATA-01) in ascending chronological order. */
  readonly visibleIds: readonly string[]
}

/**
 * Frozen default chronological ordering specification (Ch. 5.6 / MATH-030).
 * Places unknown `validFromMs === null` last so undated records never masquerade as earliest history.
 */
export const DEFAULT_CHRONOLOGICAL_ORDER_SPEC: ChronologicalOrderSpec = {
  nullValidFromPolicy: 'nulls_last',
  allowZeroWidthInterval: true,
}

/**
 * Frozen default bitemporal timeline specification (Ch. 5.6 / MATH-030 / MATH-031 / DATA-01).
 */
export const DEFAULT_CHRONOLOGICAL_TIMELINE_SPEC: ChronologicalTimelineSpec = {
  order: DEFAULT_CHRONOLOGICAL_ORDER_SPEC,
  treatUnknownValidFromAsVisible: false,
  singleValuedSlot: true,
}

/**
 * Validate a ChronologicalSupersessionRecord's timestamps, half-open intervals, sequence number, and ID.
 * @param record - candidate bitemporal record.
 * @param spec - resolved ChronologicalOrderSpec.
 */
function validateChronologicalRecord(
  record: ChronologicalSupersessionRecord,
  spec: ChronologicalOrderSpec,
): void {
  if (record.id.length === 0) {
    throw new MemoryMathError('INVALID_PARAMETERS', 'ChronologicalSupersessionRecord.id must be non-empty')
  }
  assertFinite(record.recordedFromMs, `record(${record.id}).recordedFromMs`)
  assertIntegerAtLeast(record.seq, 0, `record(${record.id}).seq`)

  if (record.validFromMs !== null) {
    assertFinite(record.validFromMs, `record(${record.id}).validFromMs`)
  }
  if (record.validToMs !== null) {
    assertFinite(record.validToMs, `record(${record.id}).validToMs`)
  }
  if (record.recordedToMs !== null) {
    assertFinite(record.recordedToMs, `record(${record.id}).recordedToMs`)
  }

  if (record.validFromMs !== null && record.validToMs !== null) {
    const invalidValid = spec.allowZeroWidthInterval
      ? record.validToMs < record.validFromMs
      : record.validToMs <= record.validFromMs
    if (invalidValid) {
      throw new MemoryMathError(
        'INVALID_INTERVAL',
        `record(${record.id}) has invalid valid interval [${record.validFromMs}, ${record.validToMs})`,
      )
    }
  }

  if (record.recordedToMs !== null) {
    const invalidRecorded = spec.allowZeroWidthInterval
      ? record.recordedToMs < record.recordedFromMs
      : record.recordedToMs <= record.recordedFromMs
    if (invalidRecorded) {
      throw new MemoryMathError(
        'INVALID_INTERVAL',
        `record(${record.id}) has invalid recorded interval [${record.recordedFromMs}, ${record.recordedToMs})`,
      )
    }
  }
}

/**
 * Compare two numeric keys returning strict -1 | 0 | 1.
 * @param a - first finite number.
 * @param b - second finite number.
 * @returns -1 if a < b, 1 if a > b, 0 if equal.
 */
function compareNumbers(a: number, b: number): -1 | 0 | 1 {
  if (a < b) return -1
  if (a > b) return 1
  return 0
}

/**
 * Compare two half-open upper bounds where `null` represents +Infinity (Ch. 5.6 / MATH-030).
 * @param a - first upper bound in ms, or null for +Infinity.
 * @param b - second upper bound in ms, or null for +Infinity.
 * @returns -1 if a < b, 1 if a > b, 0 if equal.
 */
function compareOpenEndBounds(a: number | null, b: number | null): -1 | 0 | 1 {
  if (a === null && b === null) return 0
  if (a === null) return 1
  if (b === null) return -1
  return compareNumbers(a, b)
}

/**
 * Resolve a partial ChronologicalOrderConfig into a validated ChronologicalOrderSpec (Ch. 5.6 / MATH-030).
 * @param config - explicit overrides (pass `{}` for DEFAULT_CHRONOLOGICAL_ORDER_SPEC).
 * @returns validated ChronologicalOrderSpec.
 */
export function resolveChronologicalOrderSpec(config: ChronologicalOrderConfig): ChronologicalOrderSpec {
  const def = DEFAULT_CHRONOLOGICAL_ORDER_SPEC
  return {
    nullValidFromPolicy: config.nullValidFromPolicy === undefined
      ? def.nullValidFromPolicy
      : config.nullValidFromPolicy,
    allowZeroWidthInterval: config.allowZeroWidthInterval === undefined
      ? def.allowZeroWidthInterval
      : config.allowZeroWidthInterval,
  }
}

/**
 * Resolve a partial ChronologicalTimelineConfig into a validated ChronologicalTimelineSpec (Ch. 5.6 / MATH-031).
 * @param config - explicit overrides (pass `{}` for DEFAULT_CHRONOLOGICAL_TIMELINE_SPEC).
 * @returns validated ChronologicalTimelineSpec.
 */
export function resolveChronologicalTimelineSpec(config: ChronologicalTimelineConfig): ChronologicalTimelineSpec {
  const def = DEFAULT_CHRONOLOGICAL_TIMELINE_SPEC
  return {
    order: config.order === undefined ? def.order : resolveChronologicalOrderSpec(config.order),
    treatUnknownValidFromAsVisible: config.treatUnknownValidFromAsVisible === undefined
      ? def.treatUnknownValidFromAsVisible
      : config.treatUnknownValidFromAsVisible,
    singleValuedSlot: config.singleValuedSlot === undefined
      ? def.singleValuedSlot
      : config.singleValuedSlot,
  }
}

/**
 * Strict total chronological supersession comparator over `(validFromMs, recordedFromMs, seq, validToMs, recordedToMs, id)`
 * (Ch. 5.6 / MATH-030 / Ch. 24.3).
 *
 * Guarantees reflexivity, antisymmetry, and transitivity across all valid records by mapping
 * `validFromMs` through a deterministic lexicographic key under `spec.nullValidFromPolicy`
 * and treating `null` upper bounds (`validToMs`, `recordedToMs`) strictly as +Infinity.
 * @param a - first bitemporal record.
 * @param b - second bitemporal record.
 * @param spec - resolved ChronologicalOrderSpec.
 * @returns -1 if a precedes b, 1 if a follows b, 0 if identical across all ordering keys.
 */
export function compareChronologicalSupersession(
  a: ChronologicalSupersessionRecord,
  b: ChronologicalSupersessionRecord,
  spec: ChronologicalOrderSpec,
): -1 | 0 | 1 {
  validateChronologicalRecord(a, spec)
  validateChronologicalRecord(b, spec)

  if (spec.nullValidFromPolicy === 'fallback_to_recorded_from') {
    const effA = a.validFromMs === null ? a.recordedFromMs : a.validFromMs
    const effB = b.validFromMs === null ? b.recordedFromMs : b.validFromMs
    const effCmp = compareNumbers(effA, effB)
    if (effCmp !== 0) return effCmp
    const nullRankA = a.validFromMs === null ? 1 : 0
    const nullRankB = b.validFromMs === null ? 1 : 0
    const nullCmp = compareNumbers(nullRankA, nullRankB)
    if (nullCmp !== 0) return nullCmp
  } else {
    const nullOrderA = a.validFromMs === null
      ? (spec.nullValidFromPolicy === 'nulls_first' ? 0 : 1)
      : (spec.nullValidFromPolicy === 'nulls_first' ? 1 : 0)
    const nullOrderB = b.validFromMs === null
      ? (spec.nullValidFromPolicy === 'nulls_first' ? 0 : 1)
      : (spec.nullValidFromPolicy === 'nulls_first' ? 1 : 0)
    const nullCmp = compareNumbers(nullOrderA, nullOrderB)
    if (nullCmp !== 0) return nullCmp
    if (a.validFromMs !== null && b.validFromMs !== null) {
      const validCmp = compareNumbers(a.validFromMs, b.validFromMs)
      if (validCmp !== 0) return validCmp
    }
  }

  const recCmp = compareNumbers(a.recordedFromMs, b.recordedFromMs)
  if (recCmp !== 0) return recCmp

  const seqCmp = compareNumbers(a.seq, b.seq)
  if (seqCmp !== 0) return seqCmp

  const validEndCmp = compareOpenEndBounds(a.validToMs, b.validToMs)
  if (validEndCmp !== 0) return validEndCmp

  const recEndCmp = compareOpenEndBounds(a.recordedToMs, b.recordedToMs)
  if (recEndCmp !== 0) return recEndCmp

  const idCmp = compareStringsDeterministic(a.id, b.id)
  if (idCmp < 0) return -1
  if (idCmp > 0) return 1
  return 0
}

/**
 * Evaluate exact bitemporal As-Of visibility `Visible(f; tau_v, tau_r)` (Ch. 5.6 / MATH-031, Ch. 10.4 / DATA-01).
 *
 * Uses half-open intervals `[v^-, v^+)` and `[b^-, b^+)` where `null` upper bounds denote +Infinity.
 * @param record - bitemporal record.
 * @param asOf - evaluation timestamps `(validAtMs, recordedAtMs)`.
 * @param treatUnknownValidFromAsVisible - explicit policy when `record.validFromMs === null`.
 * @param allowZeroWidthInterval - whether zero-width intervals are accepted during validation.
 * @returns true iff both valid and transaction intervals contain their respective As-Of timestamps.
 */
export function isRecordVisibleAtAsOf(
  record: ChronologicalSupersessionRecord,
  asOf: BitemporalAsOfSpec,
  treatUnknownValidFromAsVisible: boolean,
  allowZeroWidthInterval: boolean,
): boolean {
  validateChronologicalRecord(record, {
    nullValidFromPolicy: 'nulls_last',
    allowZeroWidthInterval,
  })
  assertFinite(asOf.validAtMs, 'asOf.validAtMs')
  assertFinite(asOf.recordedAtMs, 'asOf.recordedAtMs')

  const transactionActive = record.recordedFromMs <= asOf.recordedAtMs
    && (record.recordedToMs === null || asOf.recordedAtMs < record.recordedToMs)
  const validStartOk = record.validFromMs === null
    ? treatUnknownValidFromAsVisible
    : record.validFromMs <= asOf.validAtMs
  const validEndOk = record.validToMs === null || asOf.validAtMs < record.validToMs
  return transactionActive && validStartOk && validEndOk
}

/**
 * Order a set of bitemporal records into an ascending chronological supersession timeline and
 * assign deterministic status labels (`earlier`, `superseded`, `current_latest`, `scheduled_future`,
 * `not_yet_recorded`) at the given As-Of point `(tau_v, tau_r)` (Ch. 5.6 / MATH-030 / MATH-031 / Ch. 24.3).
 *
 * Rejects duplicate record IDs and never mutates the caller's input array.
 * @param records - bitemporal records sharing an entity or `(subject, predicate)` timeline.
 * @param asOf - evaluation timestamps `(validAtMs, recordedAtMs)`.
 * @param spec - resolved ChronologicalTimelineSpec.
 * @returns sorted timeline entries plus `currentLatestIds` and `visibleIds`.
 */
export function orderChronologicalTimeline<T extends ChronologicalSupersessionRecord>(
  records: readonly T[],
  asOf: BitemporalAsOfSpec,
  spec: ChronologicalTimelineSpec,
): ChronologicalTimelineResult<T> {
  assertFinite(asOf.validAtMs, 'asOf.validAtMs')
  assertFinite(asOf.recordedAtMs, 'asOf.recordedAtMs')

  const seenIds = new Set<string>()
  for (const record of records) {
    validateChronologicalRecord(record, spec.order)
    if (seenIds.has(record.id)) {
      throw new MemoryMathError(
        'INVALID_PARAMETERS',
        `Duplicate record id '${record.id}' in chronological timeline`,
      )
    }
    seenIds.add(record.id)
  }

  const sorted = [...records].sort((a, b) => compareChronologicalSupersession(a, b, spec.order))

  interface PreliminaryEntry {
    readonly record: T
    readonly chronologicalIndex: number
    readonly transactionActiveAtAsOf: boolean
    readonly validAtAsOf: boolean
    readonly visibleAtAsOf: boolean
    status: ChronologicalTimelineStatus
  }

  const prelim: PreliminaryEntry[] = []
  const candidateCurrentEntries: PreliminaryEntry[] = []

  for (const [idx, record] of sorted.entries()) {
    const transactionActiveAtAsOf = record.recordedFromMs <= asOf.recordedAtMs
      && (record.recordedToMs === null || asOf.recordedAtMs < record.recordedToMs)
    const validStartOk = record.validFromMs === null
      ? spec.treatUnknownValidFromAsVisible
      : record.validFromMs <= asOf.validAtMs
    const validEndOk = record.validToMs === null || asOf.validAtMs < record.validToMs
    const validAtAsOf = validStartOk && validEndOk
    const visibleAtAsOf = transactionActiveAtAsOf && validAtAsOf

    let status: ChronologicalTimelineStatus
    if (record.recordedFromMs > asOf.recordedAtMs) {
      status = 'not_yet_recorded'
    } else if (
      record.explicitlySuperseded === true
      || (record.recordedToMs !== null && record.recordedToMs <= asOf.recordedAtMs)
    ) {
      status = 'superseded'
    } else if (record.validToMs !== null && record.validToMs <= asOf.validAtMs) {
      status = 'earlier'
    } else if (record.validFromMs !== null && record.validFromMs > asOf.validAtMs) {
      status = 'scheduled_future'
    } else if (validAtAsOf) {
      status = 'current_latest'
    } else {
      status = 'earlier'
    }

    const entry: PreliminaryEntry = {
      record,
      chronologicalIndex: idx,
      transactionActiveAtAsOf,
      validAtAsOf,
      visibleAtAsOf,
      status,
    }
    prelim.push(entry)
    if (status === 'current_latest') {
      candidateCurrentEntries.push(entry)
    }
  }

  if (spec.singleValuedSlot && candidateCurrentEntries.length > 1) {
    for (const entry of candidateCurrentEntries.slice(0, -1)) {
      entry.status = 'superseded'
    }
  }

  const entries: ChronologicalTimelineEntry<T>[] = []
  const currentLatestIds: string[] = []
  const visibleIds: string[] = []
  for (const item of prelim) {
    entries.push({
      record: item.record,
      chronologicalIndex: item.chronologicalIndex,
      status: item.status,
      transactionActiveAtAsOf: item.transactionActiveAtAsOf,
      validAtAsOf: item.validAtAsOf,
      visibleAtAsOf: item.visibleAtAsOf,
    })
    if (item.status === 'current_latest') {
      currentLatestIds.push(item.record.id)
    }
    if (item.visibleAtAsOf) {
      visibleIds.push(item.record.id)
    }
  }

  return {
    entries,
    currentLatestIds,
    visibleIds,
  }
}
