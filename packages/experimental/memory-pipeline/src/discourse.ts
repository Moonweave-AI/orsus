/**
 * Lossless ICU UAX #29 discourse segmentation bound to the active document embedding encoder
 * and physical span ceiling.
 * @module @moonweaveai/orsus-experimental-memory-pipeline/src/discourse
 */

import {
  partitionDiscourseUnits,
  type AtomicDiscourseSpan,
} from '@moonweaveai/orsus-experimental-memory-embedded'
import type { EmbeddingDependencies } from './embedding-selection.ts'
import { estimateTokensConservative } from './utils.ts'

export { partitionDiscourseUnits, type AtomicDiscourseSpan }

/**
 * Partition an incoming observation's literal text into lossless ICU UAX #29 discourse spans
 * constrained strictly by the bound document encoder's physical token ceiling and the configured
 * Unicode code-point ceiling.
 * @param content - Original UTF-16 observation text.
 * @param deps - Pipeline model port, resolved config, and optional pinned embedding encoder.
 * @returns Contiguous non-overlapping spans satisfying `spans.map(s => s.text).join('') === content`.
 */
export function resolveObservationDiscourseSpans(
  content: string,
  deps: Pick<EmbeddingDependencies, 'models' | 'config' | 'embeddingSelection'>,
): readonly AtomicDiscourseSpan[] {
  if (content.length === 0) return []
  const spaceId = deps.embeddingSelection?.id ?? deps.config.runtime.embedding_space_id
  const encoder = deps.embeddingSelection?.encoder ?? deps.models.documentEmbeddingEncoder?.(spaceId)
  const maxEmbedTokens = encoder !== undefined && Number.isSafeInteger(encoder.maxInputTokens) && encoder.maxInputTokens > 0
    ? encoder.maxInputTokens
    : deps.config.retain.passage_max_tokens
  const countTokens = (text: string): number => deps.models.countTokens?.(text) ?? estimateTokensConservative(text)
  return partitionDiscourseUnits(
    content,
    Math.max(1, maxEmbedTokens),
    countTokens,
    deps.config.retain.source_span_max_codepoints,
  )
}
