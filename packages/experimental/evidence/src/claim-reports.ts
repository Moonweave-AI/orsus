/**
 * Claim descriptions that the `present` tool shows next to a delivered report.
 * @module @moonweaveai/cantilune-experimental-evidence/claim-reports
 */

import type { ClaimReports } from '@moonweaveai/cantilune-tool-present/types'
import { EvidenceError } from './errors.ts'
import { ClaimId } from './ids.ts'
import { linkedSources } from './links.ts'
import type { EvidenceService } from './types.ts'

/**
 * Build the `ctx.claimReports` provider over the ledger.
 * @param evidence - the ledger.
 * @returns a provider that describes claims with their status and sources, including the locators.
 */
export function createClaimReports(evidence: EvidenceService): ClaimReports {
  return {
    describe: claimIds => claimIds.map((id) => {
      const claimId = ClaimId(id)
      const claim = evidence.getClaim(claimId)
      if (claim === undefined) throw new EvidenceError('claim does not exist', 'EVIDENCE_CLAIM_NOT_FOUND', { claimId })
      return {
        id: claim.id,
        text: claim.text,
        status: claim.status,
        sources: linkedSources(evidence, claim.id).map(({ link, source }) => ({
          kind: source.kind,
          locator: source.locator,
          relation: link.relation,
          ...source.page === undefined ? {} : { page: source.page },
          ...source.section === undefined ? {} : { section: source.section },
          ...source.figure === undefined ? {} : { figure: source.figure },
        })),
      }
    }),
  }
}
