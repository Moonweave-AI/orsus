/** Legacy occurrence identity checked against the first persisted assertion. */
import { sha256Hex } from './lexical.ts'

/**
 * Classify an occurrence before comparing its authored slot with a sourced fallback.
 * @param occurrence - Stored qualifier value.
 * @param first - Exact initial generation inputs when the first assertion remains available.
 * @returns The known qualifier origin or an ambiguous legacy digest.
 */
export function classifyLegacyRetainOccurrence(
  occurrence: unknown,
  first: { readonly validFrom: string; readonly statement: string; readonly sourceIds: readonly string[] } | undefined,
): 'generated' | 'literal' | 'unknown' {
  if (typeof occurrence !== 'string' || !/^[a-f0-9]{64}$/.test(occurrence)) return 'literal'
  if (first !== undefined && first.sourceIds.length > 0
    && occurrence === sha256Hex(JSON.stringify([first.validFrom, first.statement, [...new Set(first.sourceIds)].sort()]))) {
    return 'generated'
  }
  return 'unknown'
}
