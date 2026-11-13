/**
 * Pure progress and reading arithmetic for key results.
 * @module @moonweaveai/dsh-experimental-objectives/progress
 */

import { assertNever } from '@moonweaveai/dsh-util-values'
import { BindingInvalidReading } from './errors.ts'
import type { BindingReading, HistoryPoint, KeyResult, KeyResultView } from './types.ts'

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value))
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
  return weights === 0 ? 0 : total / weights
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

/**
 * Apply a resolver reading to a bound key result.
 * `missing` keeps the last value and marks the source missing. `denominator: 0` marks `no-data`.
 * A value must be finite and its sample time a non-negative integer, and a value sampled before the stored
 * newest sample is ignored.
 * @param keyResult - key result at the time of the write.
 * @param reading - what the resolver returned.
 * @param now - epoch milliseconds of the write.
 * @param maxHistory - most history points to keep.
 * @returns the same object when nothing changed, a new key result, or `undefined` when the reading is older than the stored one.
 * @throws BindingInvalidReading when the value or sample time is not usable.
 */
export function applyReading(keyResult: KeyResult, reading: BindingReading, now: number, maxHistory: number): KeyResult | undefined {
  if ('missing' in reading) {
    return keyResult.state === 'source-missing' ? keyResult : { ...keyResult, state: 'source-missing', updatedAt: now }
  }
  if ('denominator' in reading) return keyResult.state === 'no-data' ? keyResult : { ...keyResult, state: 'no-data', updatedAt: now }
  const { value, sampledAt } = reading
  if (!Number.isFinite(value)) throw new BindingInvalidReading(keyResult.id, 'the value is not a finite number')
  if (!Number.isSafeInteger(sampledAt) || sampledAt < 0) {
    throw new BindingInvalidReading(keyResult.id, 'the sample time is not an epoch millisecond count')
  }
  if (keyResult.lastSampledAt !== undefined && sampledAt < keyResult.lastSampledAt) return undefined
  if (keyResult.state === 'ok' && keyResult.current === value) return keyResult
  return {
    ...keyResult,
    current: value,
    state: 'ok',
    lastSampledAt: sampledAt,
    history: appendHistory(keyResult.history, { at: now, value, state: 'ok', by: 'binding' }, maxHistory),
    updatedAt: now,
  }
}
