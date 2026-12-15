/** Closure attribution and physical redaction for fact revision JSON. */

import type { FactVersionRecord, SourceRef } from './types.ts'

/**
 * Preserve the existing witness when a new action leaves the effective closure unchanged.
 * @param prior - Fact revision being closed.
 * @param revised - Resolved end and epistemic status of the next slice.
 * @param sourceRefs - Explicit witness for the new closure, if supplied.
 * @returns Witnesses authorizing the effective end or retraction.
 */
export function factClosureSources(
  prior: FactVersionRecord,
  revised: Pick<FactVersionRecord, 'valid_to' | 'epistemic_status'>,
  sourceRefs: readonly SourceRef[] | undefined,
): readonly SourceRef[] | undefined {
  if (sourceRefs === undefined || (prior.valid_to === revised.valid_to && prior.epistemic_status === revised.epistemic_status)) {
    return prior.closure_source_refs
  }
  return sourceRefs
}

/**
 * Redact a revoked fact closure without changing the revision's recorded interval.
 * @param row - Exact fact revision dependent on the revoked closure.
 * @returns Purged revision with no assertion text, closure date, or source payload.
 */
export function purgeFactClosureRevision(row: FactVersionRecord): FactVersionRecord {
  return {
    ...row,
    retention_status: 'purged',
    epistemic_status: 'invalidated',
    is_latest: false,
    statement: '[PURGED]',
    value: null,
    qualifiers: {},
    valid_to: null,
    source_refs: [],
    closure_source_refs: undefined,
    independent_evidence_families: [],
    model_run_id: null,
    embedding_space_id: null,
    embedding_vector: undefined,
    fsrs_state: undefined,
  }
}

/**
 * Test a closure witness against an authority's revocation lookup.
 * @param ref - Stored witness reference.
 * @param revoked - Checks observation, original-source, or passage IDs.
 * @returns Whether any referenced source was revoked.
 */
export function factClosureSourceRevoked(ref: SourceRef, revoked: (id: string) => boolean): boolean {
  return revoked(ref.observation_id)
    || (ref.original_source_id !== undefined && revoked(ref.original_source_id))
    || (ref.passage_id !== undefined && revoked(ref.passage_id))
}
