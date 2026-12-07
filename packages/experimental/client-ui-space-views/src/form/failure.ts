/** Map a Space failure during form submission to a remote error. */

import type { SpaceStateError } from '@moonweaveai/cantilune-space'
import { RemoteError } from '@moonweaveai/cantilune-typert-protocol'

/**
 * Translate a Space refusal into a form error.
 * Unmapped codes become `form/unavailable` and keep the Space code in `details`.
 * Callers use this only when the failure means no further write should be treated as success.
 * @param error - Space failure.
 * @returns the remote error to throw or to surface.
 */
export function formFailure(error: SpaceStateError): RemoteError {
  switch (error.code) {
    case 'page/forbidden':
    case 'forbidden':
      return new RemoteError('form/forbidden', 'You cannot add a response to this form.', {})
    case 'page/not-found':
      return new RemoteError('form/not-found', 'This form is unavailable.', {})
    case 'page/revision-conflict':
      return new RemoteError('form/conflict', 'This response does not match the earlier attempt.', {})
    default:
      return new RemoteError('form/unavailable', 'The response was not saved.', { code: error.code })
  }
}
