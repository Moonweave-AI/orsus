/**
 * Lossless ICU UAX #29 discourse segmentation bounded strictly by physical model and span limits.
 * @module @moonweaveai/orsus-experimental-memory-embedded/src/discourse
 */

import { countCodePoints, partitionLosslessText, type AtomicDiscourseSpan } from '@moonweaveai/orsus-experimental-memory-math'
import { EmbeddedMemoryError } from './errors.ts'

export type { AtomicDiscourseSpan }

/**
 * Partition arbitrary Unicode text into lossless atomic discourse units using Node's built-in
 * ICU UAX #29 segmenter (`sentence` -> `word` -> `grapheme` fallback bounded strictly by physical
 * embedding token and optional code-point ceilings).
 * @param content - Original UTF-16 observation text.
 * @param maxEmbedTokens - Maximum token budget of the bound document embedding model.
 * @param countTokens - Token counter aligned with the embedding model.
 * @param maxCodePoints - Optional physical Unicode code-point upper bound per span.
 * @returns Contiguous non-overlapping spans satisfying `spans.map(s => s.text).join('') === content`.
 */
export function partitionDiscourseUnits(
  content: string,
  maxEmbedTokens: number,
  countTokens: (text: string) => number,
  maxCodePoints?: number,
): readonly AtomicDiscourseSpan[] {
  if (!Number.isSafeInteger(maxEmbedTokens) || maxEmbedTokens <= 0) {
    throw new EmbeddedMemoryError('VALIDATION_FAILED', 'maxEmbedTokens must be a positive safe integer')
  }
  if (maxCodePoints !== undefined && (!Number.isSafeInteger(maxCodePoints) || maxCodePoints <= 0)) {
    throw new EmbeddedMemoryError('VALIDATION_FAILED', 'maxCodePoints must be a positive safe integer when provided')
  }
  return partitionLosslessText(content, piece => (maxCodePoints === undefined || countCodePoints(piece) <= maxCodePoints)
    && countTokens(piece) <= maxEmbedTokens)
}
