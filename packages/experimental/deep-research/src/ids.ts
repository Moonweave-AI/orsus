/**
 * Branded identifiers of the deep-research workflow and independence grouping.
 * @module @moonweaveai/cantilune-experimental-deep-research/ids
 */

import { brandString, type Branded } from '@moonweaveai/cantilune-brand'

/** Identifies one deep-research execution run. */
export type ResearchRunId = Branded<'ResearchRunId'>

/**
 * Brand a research run identifier.
 * @param value - opaque run identifier string.
 * @returns the branded run identifier.
 */
export function ResearchRunId(value: string): ResearchRunId {
  return brandString<ResearchRunId>(value)
}

/** Identifies one planned sub-question inside a research run. */
export type SubQuestionId = Branded<'SubQuestionId'>

/**
 * Brand a sub-question identifier.
 * @param value - opaque sub-question identifier string.
 * @returns the branded sub-question identifier.
 */
export function SubQuestionId(value: string): SubQuestionId {
  return brandString<SubQuestionId>(value)
}

/**
 * Canonical origin key used to decide whether two sources are independent
 * (for example a normalized web host, DOI registrant prefix, arXiv work id, or workspace file path).
 */
export type SourceOriginKey = Branded<'SourceOriginKey'>

/**
 * Brand a canonical source-independence origin key.
 * @param value - normalized origin key string.
 * @returns the branded origin key.
 */
export function SourceOriginKey(value: string): SourceOriginKey {
  return brandString<SourceOriginKey>(value)
}
