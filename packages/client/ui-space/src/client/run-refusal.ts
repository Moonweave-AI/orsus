/** Localized explanations of the Host's refusals to start a directory agent's run. @module */

import type {} from '@moonweaveai/cantilune-api-space-controller/types'
import type { RemoteFailure } from '@moonweaveai/cantilune-typert-protocol'

/** Copy for one refusal reason. */
export type DirectoryRunRefusalCopy = 'run.refusal.unavailable' | 'run.refusal.inactive' | 'run.refusal.widening'
  | 'run.refusal.unwritable' | 'run.refusal.readOnly'

const refusalCopy = {
  unavailable: 'run.refusal.unavailable',
  inactive: 'run.refusal.inactive',
  widening: 'run.refusal.widening',
  unwritable: 'run.refusal.unwritable',
  'read-only': 'run.refusal.readOnly',
} as const satisfies Record<string, DirectoryRunRefusalCopy>

/**
 * Recognize a Host refusal of a directory agent's run.
 * @param error - failed run command.
 * @returns the localized copy reference, or undefined for any other failure.
 */
export function directoryRunRefusalCopy(error: RemoteFailure): DirectoryRunRefusalCopy | undefined {
  return isRefusal(error) ? refusalCopy[error.details.reason] : undefined
}

function isRefusal(error: RemoteFailure): error is Extract<RemoteFailure, { readonly code: 'space/directory-run-refused' }> {
  return error.code === 'space/directory-run-refused'
}
