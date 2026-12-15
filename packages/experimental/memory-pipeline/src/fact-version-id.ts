/** Fact-revision keys used by retrieval and exposure. */

import type { FactVersionRecord } from './types.ts'

/**
 * Format the key for a fact revision.
 * @param fact - Fact identity and revision.
 * @returns The version key used by ranked evidence and reader receipts.
 */
export function factVersionId(fact: Pick<FactVersionRecord, 'fact_id' | 'revision'>): string {
  return `F:${fact.fact_id}:v${String(fact.revision)}`
}
