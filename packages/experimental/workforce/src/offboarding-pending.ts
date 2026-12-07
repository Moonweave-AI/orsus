/** The removals that stored offboarding records still require. */
import { brandString } from '@moonweaveai/cantilune-brand'
import type { OffboardingFenceOwner } from '@moonweaveai/cantilune-experimental-resident'
import { RevocationApprovalMissing, type PendingRevocation } from './revocation.ts'
import type { WorkforceRecord } from './types.ts'

/**
 * Read each `offboarding` record's approved removal.
 * @param records - every workforce record.
 * @returns the removals in record order. Reading a record without a human offboarding approval throws
 *   `RevocationApprovalMissing`, after the earlier entries have been yielded.
 */
export function* pendingOffboardings(records: readonly WorkforceRecord[]): Generator<PendingRevocation> {
  for (const record of records) {
    if (record.state !== 'offboarding') continue
    const transition = record.history.findLast(entry => entry.kind === 'transition' && entry.to === 'offboarding')
    if (transition?.kind !== 'transition' || transition.by.kind !== 'human' || transition.approvalRequestId === undefined) {
      throw new RevocationApprovalMissing(record.residentId)
    }
    yield {
      residentId: record.residentId,
      owner: brandString<OffboardingFenceOwner>(transition.approvalRequestId),
      principal: transition.by.principal,
      reason: 'approved workforce offboarding',
    }
  }
}
