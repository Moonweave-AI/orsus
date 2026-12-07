/**
 * Pure progress and reading arithmetic for key results.
 * @module @moonweaveai/cantilune-experimental-objectives/progress
 */

import { assertNever } from '@moonweaveai/cantilune-util-values'
import { BindingInvalidReading } from './errors.ts'
import { MAX_MAGNITUDE, MAX_SAMPLE_SKEW_MS } from './types.ts'
import type { BindingReading, HistoryPoint, KeyResult, KeyResultView } from './types.ts'

function clamp01(value: number): number {
  return value > 0 ? Math.min(1, value) : 0
}

/**
 * Compute the progress of one key result.
 * A `no-data` key result has progress 0. A numeric or currency key result moves from its start to its goal;
 * a goal equal to the start is complete when `current` reaches it.
 * @param keyResult - the key result.
 * @returns a finite number between 0 and 1.
 */
export function keyResultProgress(keyResult: KeyResult): number {
  if (keyResult.state === 'no-data') return 0
  const { target, current } = keyResult
  switch (target.kind) {
    case 'boolean':
      return current === 1 ? 1 : 0
    case 'task-rate':
      return clamp01(current)
    case 'number':
    case 'currency':
      if (target.start === target.goal) return current >= target.goal ? 1 : 0
      return clamp01((current - target.start) / (target.goal - target.start))
    /* v8 ignore next 2 -- KeyResultTarget is a closed union. */
    default:
      return assertNever(target)
  }
}

/**
 * Combine key result progress as a weighted mean.
 * @param keyResults - key results with positive weights.
 * @returns the weighted mean, or 0 without key results.
 */
export function weightedProgress(keyResults: readonly KeyResultView[]): number {
  let total = 0
  let weights = 0
  for (const keyResult of keyResults) {
    total += keyResult.weight * keyResult.progress
    weights += keyResult.weight
  }
  return weights > 0 ? clamp01(total / weights) : 0
}

/**
 * Append a history point and keep the newest entries.
 * @param history - current history, oldest first.
 * @param point - the point to append.
 * @param max - most points to keep.
 * @returns the new history.
 */
export function appendHistory(history: readonly HistoryPoint[], point: HistoryPoint, max: number): readonly HistoryPoint[] {
  return [...history, point].slice(-max)
}

/** Timing and limits of one reading write. */
export interface ReadingContext {
  /** Epoch milliseconds of the write. */
  readonly now: number
  /** Epoch milliseconds at which the refresh that produced the reading started. */
  readonly startedAt: number
  /** Position of that refresh in the service's start order. It orders refreshes that start in the same millisecond. */
  readonly startedSeq: number
  /** Most history points to keep. */
  readonly maxHistory: number
}

/** Outcome of applying a fresh reading. */
export interface AppliedReading {
  /** The key result to store. It always carries the advanced refresh stamp. */
  readonly next: KeyResult
  /** True when `current` or `state` differs from the key result before the reading. */
  readonly changed: boolean
}

function readingShape(keyResult: KeyResult, reading: BindingReading, now: number): 'missing' | 'denominator' | 'value' {
  const keys = Object.keys(reading)
  const record = reading as Readonly<Record<string, unknown>>
  if (keys.length === 1 && keys[0] === 'missing' && record.missing === true) return 'missing'
  if (keys.length === 1 && keys[0] === 'denominator' && record.denominator === 0) return 'denominator'
  const { value, sampledAt } = record
  const exact = keys.length === 2 && keys.includes('value') && keys.includes('sampledAt')
  if (!exact || typeof value !== 'number' || typeof sampledAt !== 'number') {
    throw new BindingInvalidReading(
      keyResult.id,
      'a reading must be exactly { value, sampledAt }, { missing: true }, or { denominator: 0 }',
    )
  }
  if (!Number.isFinite(value) || Math.abs(value) > MAX_MAGNITUDE) {
    throw new BindingInvalidReading(keyResult.id, `the value is not a finite number within ${String(MAX_MAGNITUDE)}`)
  }
  if (!Number.isSafeInteger(sampledAt) || sampledAt < 0 || sampledAt > now + MAX_SAMPLE_SKEW_MS) {
    throw new BindingInvalidReading(keyResult.id, 'the sample time is not an epoch millisecond count near the service clock')
  }
  return 'value'
}

/**
 * Apply a resolver reading to a bound key result.
 * A reading is exactly `{ value, sampledAt }`, `{ missing: true }`, or `{ denominator: 0 }`; own properties only.
 * `missing` keeps the last value and marks the source missing. `denominator: 0` marks `no-data`.
 * A refresh is stale when it started before the newest committed refresh, ordered by start time and then start sequence;
 * its reading is ignored. Every fresh reading advances that stored stamp, even when nothing visible changes.
 * The stored start time never exceeds `now`, so a clock set back cannot park the stamp in the future.
 * A value sampled before the newest stored sample is not applied, and an equal sample time never replaces a stored value;
 * both still advance the stored refresh stamp. A stored start time later than `now` is a clock set back and is not trusted.
 * An equal value with a newer sample time only advances the stored sample time.
 * @param keyResult - key result at the time of the write.
 * @param reading - what the resolver returned.
 * @param context - write time, refresh start stamp, and history limit.
 * @returns the key result to store and whether its value or state changed,
 *   or `undefined` when the refresh started before the newest committed one.
 * @throws BindingInvalidReading when the reading is not one of the exact shapes or its numbers are out of range.
 */
export function applyReading(keyResult: KeyResult, reading: BindingReading, context: ReadingContext): AppliedReading | undefined {
  const { now, startedAt, startedSeq, maxHistory } = context
  const shape = readingShape(keyResult, reading, Math.max(now, startedAt))
  const { lastRefreshStartedAt: storedAt, lastRefreshSeq: storedSeq } = keyResult
  const trusted = storedAt !== undefined && storedAt <= now
  if (trusted && (startedAt < storedAt || (startedAt === storedAt && startedSeq < (storedSeq ?? 0)))) return undefined
  const stamped = { ...keyResult, lastRefreshStartedAt: Math.min(startedAt, now), lastRefreshSeq: startedSeq }
  if (shape === 'missing') {
    const changed = keyResult.state !== 'source-missing'
    return { next: changed ? { ...stamped, state: 'source-missing', updatedAt: now } : stamped, changed }
  }
  if (shape === 'denominator') {
    const changed = keyResult.state !== 'no-data'
    return { next: changed ? { ...stamped, state: 'no-data', updatedAt: now } : stamped, changed }
  }
  const { value, sampledAt } = reading as { readonly value: number; readonly sampledAt: number }
  const { lastSampledAt } = keyResult
  if (lastSampledAt !== undefined && sampledAt < lastSampledAt) return { next: stamped, changed: false }
  const same = keyResult.state === 'ok' && keyResult.current === value
  if (!same && keyResult.state === 'ok' && sampledAt === lastSampledAt) return { next: stamped, changed: false }
  if (same) return { next: { ...stamped, lastSampledAt: sampledAt }, changed: false }
  return {
    next: {
      ...stamped,
      current: value,
      state: 'ok',
      lastSampledAt: sampledAt,
      history: appendHistory(keyResult.history, { at: now, value, state: 'ok', by: 'binding' }, maxHistory),
      updatedAt: now,
    },
    changed: true,
  }
}
