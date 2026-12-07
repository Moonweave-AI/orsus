/**
 * Linked-source reads shared by the verification routine, the tools, and claim reports.
 * @module @moonweaveai/cantilune-experimental-evidence/links
 */

import { EvidenceError } from './errors.ts'
import type { ClaimId } from './ids.ts'
import type { ClaimSourceRecord, EvidenceService, SourceRecord } from './types.ts'

/** One link of a claim with the source row it names. */
export interface LinkedSource {
  /** The link. */
  readonly link: ClaimSourceRecord
  /** The linked source. */
  readonly source: SourceRecord
}

/**
 * Read the links of a claim together with their sources.
 * @param evidence - the ledger.
 * @param claimId - claim whose links to read.
 * @returns every link of the claim in recording order, each with its source.
 * @throws EvidenceError `EVIDENCE_SOURCE_NOT_FOUND` when a stored link names a source row that is missing.
 */
export function linkedSources(evidence: EvidenceService, claimId: ClaimId): LinkedSource[] {
  return evidence.linksOf(claimId).map((link) => {
    const source = evidence.getSource(link.sourceId)
    if (source === undefined) {
      throw new EvidenceError('a stored link names a source that is missing from the ledger', 'EVIDENCE_SOURCE_NOT_FOUND', { claimId, sourceId: link.sourceId })
    }
    return { link, source }
  })
}
