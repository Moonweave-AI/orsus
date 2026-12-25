/** Optimistic revisions for complete page metadata and body pointers. @module orsus-space/mutation */

import { createHash } from 'node:crypto'
import type { PageRecord } from './spec.ts'

/** Trusted checks evaluated after a queued page writer acquires its record. */
export interface PageWritePreconditions {
  /** Complete page revision returned by pageMutationRevision, including metadata. */
  readonly expectedStateRevision?: string
  /** Recheck the caller's live delegation and permissions immediately before mutation. */
  readonly authorize?: () => void
}

/** Trusted checks evaluated inside the shared space settings write queue. */
export interface SpaceWritePreconditions {
  /** Logical space revision displayed with its space summary. */
  readonly expectedRevision?: number
  /** Recheck current space management authority immediately before mutation. */
  readonly authorize?: () => void
}

/**
 * Identify the complete current page state without exposing its stored fields.
 * Unlike the body pointer, this revision also changes after property or lifecycle edits.
 * @param page - stored page; an optional Host-added id does not affect the revision.
 * @returns opaque revision accepted by queued page mutation preconditions.
 */
export function pageMutationRevision(page: PageRecord): string {
  const fields = Object.fromEntries(Object.entries(page).filter(([key]) => key !== 'id')
    .sort(([left], [right]) => left.localeCompare(right)))
  return createHash('sha256').update(JSON.stringify(fields)).digest('hex')
}
