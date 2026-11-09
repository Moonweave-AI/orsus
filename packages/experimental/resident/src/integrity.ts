/**
 * Load-time check that stored resident records reference only stored records.
 * @module @moonweaveai/dsh-experimental-resident/src/integrity
 */

import type { Domain } from '@moonweaveai/dsh-storage-domain'
import type { ResidentStoreIssue } from './errors.ts'
import { charterProposalKey } from './charter-proposal.ts'
import { charterRevisionKey } from './schema.ts'
import type { residentDomainSpec } from './schema.ts'

/**
 * Find every reference in the stored records that points at nothing: a charter
 * revision of an unknown resident, a resident whose revisions 1 through current
 * are not all stored, and records stored under a key that differs from their
 * own id. Reads only.
 * @param domain - the opened `resident` domain.
 * @returns the issues ordered by resident id, revision, and kind; empty when consistent.
 */
export function findStoreIssues(domain: Domain<typeof residentDomainSpec>): ResidentStoreIssue[] {
  const residents = domain.table('residents')
  const revisions = domain.table('charter_revisions')
  const issues: ResidentStoreIssue[] = []
  for (const [key, record] of residents.entries()) {
    if (key !== record.id) issues.push({ kind: 'key-mismatch', residentId: key })
    for (let revision = 1; revision <= record.charterRevision; revision += 1) {
      if (revisions.get(charterRevisionKey(record.id, revision))?.state !== 'applied') {
        issues.push({ kind: 'missing-revision', residentId: record.id, revision })
      }
    }
  }
  for (const [key, record] of revisions.entries()) {
    const revision = record.charter.revision
    const expectedKey = record.state === 'applied'
      ? charterRevisionKey(record.residentId, record.revision)
      : charterProposalKey(record.id)
    if (key !== expectedKey) issues.push({ kind: 'key-mismatch', residentId: record.residentId, revision })
    if (residents.get(record.residentId) === undefined) {
      issues.push({ kind: 'unknown-resident', residentId: record.residentId, revision })
    }
  }
  return issues.sort((a, b) =>
    compareText(a.residentId, b.residentId) || (a.revision ?? 0) - (b.revision ?? 0) || compareText(a.kind, b.kind))
}

/** Locale-independent ordering for stable issue reports. */
function compareText(a: string, b: string): number {
  if (a < b) return -1
  return a > b ? 1 : 0
}
