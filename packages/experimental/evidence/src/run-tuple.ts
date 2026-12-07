/**
 * Reproducibility-tuple checks for experiment runs.
 * @module @moonweaveai/cantilune-experimental-evidence/run-tuple
 */

import { assertNever } from '@moonweaveai/cantilune-util-values'
import { RUN_TUPLE_FIELDS, isContentHash, isValidCommit, isValidEpochMs, isValidImageDigest, type RunTupleField } from './ids.ts'
import type { Run, EvidenceRunRecord } from './types.ts'

function hasValidTupleField(run: EvidenceRunRecord, field: RunTupleField): boolean {
  switch (field) {
    case 'commit':
      return run.commit !== undefined && isValidCommit(run.commit)
    case 'imageDigest':
      return run.imageDigest !== undefined && isValidImageDigest(run.imageDigest)
    case 'lockfileHash':
    case 'datasetHash':
    case 'metricsHash': {
      const value = run[field]
      return value !== undefined && isContentHash(value)
    }
    case 'seed':
    case 'command': {
      const value = run[field]
      return value !== undefined && value.trim().length > 0
    }
    case 'startedAt':
      return run.startedAt !== undefined && isValidEpochMs(run.startedAt)
    case 'endedAt':
      return run.endedAt !== undefined
        && isValidEpochMs(run.endedAt)
        && (run.startedAt === undefined || run.endedAt >= run.startedAt)
    /* v8 ignore next 2 -- RunTupleField is a closed union and every member is handled above. */
    default:
      return assertNever(field)
  }
}

/**
 * List the required tuple fields a run does not hold or holds in an unusable form.
 * @param run - stored run.
 * @returns missing or unusable field names in tuple order; empty when the run is complete.
 */
export function missingRunFields(run: EvidenceRunRecord): readonly RunTupleField[] {
  return RUN_TUPLE_FIELDS.filter(field => !hasValidTupleField(run, field))
}

/**
 * Test whether a run holds every required tuple field with valid, usable values and `endedAt >= startedAt`.
 * @param run - stored run.
 * @returns `true` when every required field is present and valid.
 */
export function isCompleteRun(run: EvidenceRunRecord): run is Run {
  return missingRunFields(run).length === 0
}
