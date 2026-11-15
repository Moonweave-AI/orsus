/** Browser view of the form Remote namespace. */

import type { RemoteResult } from '@moonweaveai/dsh-typert-protocol'
import type { FormSubmitRequest, FormSubmitResult } from './types.ts'

/** Authenticated submission port. The actor comes from the verified member, not this request. */
export interface FormPort {
  /**
   * Create or continue one response.
   * @param request - form, attempt id, title, and plain-text fields.
   * @param signal - cancels the attempt.
   * @returns the saved page and automation outcome, or a refusal that wrote nothing.
   */
  submit(request: FormSubmitRequest, signal?: AbortSignal): Promise<RemoteResult<FormSubmitResult>>
}

declare module '@moonweaveai/dsh-api-gateway/client' {
  interface ClientRemote {
    /** Form submission for the signed-in Space member. */
    form: FormPort
  }
}
