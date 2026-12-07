/**
 * Typed charter failures. Each leaves storage unchanged.
 * @module @moonweaveai/cantilune-experimental-resident/src/charter-errors
 */

import { ResidentError } from './errors.ts'
import type { CharterIssue, ProtectedField, RejectedApprovalVerdict } from './charter-types.ts'

/**
 * The charter names something that does not resolve or exceeds a policy limit.
 * Nothing was written; correct every listed issue and resubmit.
 */
export class CharterInvalid extends ResidentError {
  readonly code = 'charter-invalid'

  /** @param issues - every problem found, in charter field order. */
  constructor(readonly issues: readonly CharterIssue[]) {
    super(
      `The charter is invalid (${issues.length} issue${issues.length === 1 ? '' : 's'}): `
      + issues.map(issue => `${issue.path}: ${issue.message}`).join('; ')
      + '. Nothing was written.',
    )
  }
}

/**
 * The amendment changes protected charter fields and carries no approval.
 * Nothing was written; ask a human to approve and resubmit with the approval.
 */
export class CharterApprovalRequired extends ResidentError {
  readonly code = 'approval-required'

  /** @param fields - the protected fields the amendment changes. */
  constructor(readonly fields: readonly ProtectedField[]) {
    super(
      `Changing ${fields.map(field => `'${field}'`).join(', ')} needs approval from a human with editor rights on the resident's persona page. `
      + 'Nothing was written.',
    )
  }
}

const VERDICT_REASONS: Readonly<Record<RejectedApprovalVerdict, string>> = {
  'not-a-member': 'is not a member of the persona page\'s Space',
  'not-human': 'is not a human principal',
  'not-an-editor': 'does not have editor rights on the persona page',
  'request-not-granted': 'did not grant the approval request',
}

/**
 * The approval was supplied but its principal may not approve. Nothing was
 * written; obtain an approval from a human editor of the persona page.
 */
export class CharterApprovalRejected extends ResidentError {
  readonly code = 'approval-rejected'

  /**
   * @param principal - the principal named by the approval.
   * @param verdict - why the approval was refused.
   */
  constructor(readonly principal: string, readonly verdict: RejectedApprovalVerdict) {
    super(`Principal '${principal}' ${VERDICT_REASONS[verdict]}, so its approval was refused. Nothing was written.`)
  }
}

/**
 * A charter reference or approval could not be checked: no resolver is
 * registered for it, or the resolver failed. The outcome is unknown, so
 * nothing was written; register the missing resolver or retry once the
 * resolver recovers.
 */
export class CharterVerificationFailed extends ResidentError {
  readonly code = 'verification-failed'

  /**
   * @param check - what could not be checked, such as `preset` or `approval`.
   * @param reason - why, for display.
   * @param options - standard error options; `cause` carries a resolver's failure.
   */
  constructor(readonly check: string, reason: string, options?: ErrorOptions) {
    super(`The charter ${check} check could not run: ${reason}. Nothing was written.`, options)
  }
}
