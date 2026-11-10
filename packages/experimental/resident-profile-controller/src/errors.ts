/**
 * Structured remote error helpers for resident profile controller operations.
 * @module @moonweaveai/dsh-experimental-resident-profile-controller/errors
 */

import { RemoteError } from '@moonweaveai/dsh-typert-protocol'
import type { FactId } from '@moonweaveai/dsh-experimental-memory'
import type { ResidentId } from '@moonweaveai/dsh-experimental-resident'
import './types.ts'

/**
 * Build an unauthenticated remote error for an absent or expired Space peer.
 * @param reason - human diagnostic describing the failure.
 * @returns a typed remote error with stable code.
 */
export function unauthenticated(reason: string): RemoteError<'resident-profile/unauthenticated'> {
  return new RemoteError('resident-profile/unauthenticated', `Space peer authentication required: ${reason}`, { reason })
}

/**
 * Build a forbidden remote error for a denied grant or mismatched persona Space.
 * @param reason - explanation of the permission or grant violation.
 * @returns a typed remote error with stable code.
 */
export function forbidden(reason: string): RemoteError<'resident-profile/forbidden'> {
  return new RemoteError('resident-profile/forbidden', `Resident profile access forbidden: ${reason}`, { reason })
}

/**
 * Build a not-found remote error for an unknown resident.
 * @param residentId - the requested resident id that does not exist.
 * @returns a typed remote error with stable code.
 */
export function residentNotFound(residentId: ResidentId): RemoteError<'resident-profile/not-found'> {
  return new RemoteError('resident-profile/not-found', `No resident found with id '${residentId}'`, { residentId })
}

/**
 * Build a fact-not-found remote error for an absent, foreign, or inactive fact.
 * @param residentId - resident scoping the correction.
 * @param factId - fact identifier that was not found, foreign, or inactive.
 * @returns a typed remote error with stable code.
 */
export function factNotFound(residentId: ResidentId, factId: FactId): RemoteError<'resident-profile/fact-not-found'> {
  return new RemoteError('resident-profile/fact-not-found', `Fact '${factId}' was not found, inactive, or belongs to another resident`, {
    residentId,
    factId,
  })
}

/**
 * Build a revision conflict remote error when staging a charter draft over a stale revision.
 * @param residentId - resident whose charter was proposed.
 * @param expectedRevision - base revision supplied by the caller.
 * @param currentRevision - stored applied revision.
 * @returns a typed remote error with stable code.
 */
export function revisionConflict(
  residentId: ResidentId,
  expectedRevision: number,
  currentRevision: number,
): RemoteError<'resident-profile/revision-conflict'> {
  return new RemoteError(
    'resident-profile/revision-conflict',
    `Charter revision conflict for resident '${residentId}': expected ${expectedRevision}, current is ${currentRevision}`,
    { residentId, expectedRevision, currentRevision },
  )
}
