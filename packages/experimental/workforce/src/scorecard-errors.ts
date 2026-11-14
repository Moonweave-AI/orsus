/**
 * Typed failures raised by the scorecard service.
 * @module @moonweaveai/dsh-experimental-workforce/scorecard-errors
 */

import { WorkforceError } from './errors.ts'
import type { ResidentId } from './types.ts'
import type { ScorecardMetric } from './scorecard-types.ts'

/** A metric already has a registered source. */
export class ScorecardSourceConflict extends WorkforceError {
  readonly code = 'scorecard-source-conflict'

  /** @param metric - the metric that already has a source. */
  constructor(readonly metric: ScorecardMetric) {
    super(`Metric '${metric}' already has a scorecard source.`)
  }
}

/** A metric source threw. The resident's card was not stored. */
export class ScorecardSourceFailed extends WorkforceError {
  readonly code = 'scorecard-source-failed'

  /**
   * @param metric - the failing metric.
   * @param residentId - the resident being scored.
   * @param cause - what the source threw.
   */
  constructor(readonly metric: ScorecardMetric, readonly residentId: ResidentId, cause: unknown) {
    super(`The '${metric}' source failed for resident '${residentId}'.`, { cause })
  }
}

/** A metric source returned a reading outside its range. The resident's card was not stored. */
export class ScorecardReadingInvalid extends WorkforceError {
  readonly code = 'scorecard-reading-invalid'

  /**
   * @param metric - the metric.
   * @param residentId - the resident being scored.
   * @param reason - the violated rule.
   */
  constructor(readonly metric: ScorecardMetric, readonly residentId: ResidentId, readonly reason: string) {
    super(`The '${metric}' reading for resident '${residentId}' is invalid: ${reason}.`)
  }
}
