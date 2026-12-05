/**
 * Reproducibility-tuple checks for experiment runs.
 * @module @moonweaveai/dsh-experimental-evidence/run-tuple
 */

import { RUN_TUPLE_FIELDS, type RunTupleField } from './ids.ts'
import type { Run, EvidenceRunRecord } from './types.ts'

/**
 * List the required tuple fields a run does not hold.
 * @param run - stored run.
 * @returns missing field names in tuple order; empty when the run is complete.
 */
export function missingRunFields(run: EvidenceRunRecord): readonly RunTupleField[] {
  return RUN_TUPLE_FIELDS.filter(field => run[field] === undefined)
}

/**
 * Test whether a run holds every required tuple field.
 * @param run - stored run.
 * @returns `true` when no required field is missing.
 */
export function isCompleteRun(run: EvidenceRunRecord): run is Run {
  return missingRunFields(run).length === 0
}
