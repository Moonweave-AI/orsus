/**
 * Load-time check that stored resident records reference only stored records.
 * @module @moonweaveai/cantilune-experimental-resident/src/integrity
 */

import type { SessionId } from '@moonweaveai/cantilune-session'
import type { KvTable } from '@moonweaveai/cantilune-storage-domain'
import { ResidentStoreInvalid, type ResidentStoreIssue } from './errors.ts'
import { charterProposalKey } from './charter-proposal.ts'
import { charterRevisionKey } from './schema.ts'
import type { CharterRevisionRecord, ResidentRecord } from './schema.ts'
import { ThreadStoreInvalid } from './threads-errors.ts'
import { findThreadStoreIssues } from './threads-integrity.ts'
import type { ResidentThreadRecord } from './threads-types.ts'
import type { ResidentId } from './types.ts'

/**
 * Check resident and thread relations before publishing or serving stored rows.
 * @param residents - resident rows and id lookup.
 * @param revisions - revision rows and revision key lookup.
 * @param threads - thread rows keyed by Session id.
 * @throws ResidentStoreInvalid or ThreadStoreInvalid when the stored relations are inconsistent.
 */
export function validateResidentStore(
  residents: Pick<KvTable<ResidentId, ResidentRecord>, 'get' | 'entries'>,
  revisions: Pick<KvTable<string, CharterRevisionRecord>, 'get' | 'entries'>,
  threads: Pick<KvTable<SessionId, ResidentThreadRecord>, 'entries'>,
): void {
  const issues = findStoreIssues(residents, revisions)
  if (issues.length > 0) throw new ResidentStoreInvalid(issues)
  const threadIssues = findThreadStoreIssues(residents, threads)
  if (threadIssues.length > 0) throw new ThreadStoreInvalid(threadIssues)
}

function findStoreIssues(
  residents: Pick<KvTable<ResidentId, ResidentRecord>, 'get' | 'entries'>,
  revisions: Pick<KvTable<string, CharterRevisionRecord>, 'get' | 'entries'>,
): ResidentStoreIssue[] {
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
