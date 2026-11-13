/**
 * Pure progress and reading arithmetic for key results.
 * @module @moonweaveai/dsh-experimental-objectives/progress
 */

import { assertNever } from '@moonweaveai/dsh-util-values'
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
  /** Most history points to keep. */
  readonly maxHistory: number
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
 * Every reading from a refresh that started before the newest committed refresh is ignored.
 * A value sampled before the newest stored sample is ignored; an equal sample time never replaces a stored value.
 * An equal value with a newer sample time only advances the stored sample time.
 * @param keyResult - key result at the time of the write.
 * @param reading - what the resolver returned.
 * @param context - write time, refresh start time, and history limit.
 * @returns the same object when nothing changed, a new key result, or `undefined` when the reading is stale.
 * @throws BindingInvalidReading when the reading is not one of the exact shapes or its numbers are out of range.
 */
export function applyReading(keyResult: KeyResult, reading: BindingReading, context: ReadingContext): KeyResult | undefined {
  const { now, startedAt, maxHistory } = context
  const shape = readingShape(keyResult, reading, now)
  if (keyResult.lastRefreshStartedAt !== undefined && startedAt < keyResult.lastRefreshStartedAt) return undefined
  const stamped = { lastRefreshStartedAt: startedAt, updatedAt: now }
  if (shape === 'missing') {
    return keyResult.state === 'source-missing' ? keyResult : { ...keyResult, ...stamped, state: 'source-missing' }
  }
  if (shape === 'denominator') return keyResult.state === 'no-data' ? keyResult : { ...keyResult, ...stamped, state: 'no-data' }
  const { value, sampledAt } = reading as { readonly value: number; readonly sampledAt: number }
  const { lastSampledAt } = keyResult
  if (lastSampledAt !== undefined && sampledAt < lastSampledAt) return undefined
  const same = keyResult.state === 'ok' && keyResult.current === value
  if (same && sampledAt === lastSampledAt) return keyResult
  if (!same && keyResult.state === 'ok' && sampledAt === lastSampledAt) return undefined
  if (same) return { ...keyResult, ...stamped, lastSampledAt: sampledAt }
  return {
    ...keyResult,
    ...stamped,
    current: value,
    state: 'ok',
    lastSampledAt: sampledAt,
    history: appendHistory(keyResult.history, { at: now, value, state: 'ok', by: 'binding' }, maxHistory),
  }
}
