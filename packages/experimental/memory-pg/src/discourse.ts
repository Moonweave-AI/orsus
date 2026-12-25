/**
 * Lossless ICU UAX #29 discourse segmentation for PostgreSQL observation materialization.
 * Mirrors `@moonweaveai/orsus-experimental-memory-embedded`'s `partitionDiscourseUnits` identically.
 * @module @moonweaveai/orsus-experimental-memory-pg/src/discourse
 */

import { countCodePoints, partitionLosslessText, type AtomicDiscourseSpan } from '@moonweaveai/orsus-experimental-memory-math'
import { ValidationError } from './errors.ts'

/** One lossless, non-overlapping atomic discourse slice with exact UTF-16 and code-point coordinates. */
export type PgAtomicDiscourseSpan = AtomicDiscourseSpan

/**
 * Partition arbitrary Unicode text into lossless atomic discourse units using ICU UAX #29
 * (`sentence` -> `word` -> `grapheme` fallback bounded by physical code-point limits).
 * @param content - Original UTF-16 observation text.
 * @param maxCodePoints - Physical code-point upper bound per span.
 * @returns Contiguous non-overlapping spans satisfying `spans.map(s => s.text).join('') === content`.
 */
export function partitionPgDiscourseUnits(
  content: string,
  maxCodePoints: number,
): readonly PgAtomicDiscourseSpan[] {
  if (!Number.isSafeInteger(maxCodePoints) || maxCodePoints <= 0) {
    throw new ValidationError('Source span maximum must be a positive safe integer')
  }
  return partitionLosslessText(content, piece => countCodePoints(piece) <= maxCodePoints)
}
