/**
 * Wire types of the `appCenterPage` namespace. No secret field is declared here.
 */

import type { AppCenterGap } from './gaps.ts'
import type { AppCenterLimits, AppCenterPolicy } from './policy.ts'

/** Remote namespace of the app center. It is not a service name and not a Space-member route. */
export const APP_CENTER_NAMESPACE = 'appCenterPage'

/** What the Host owner may read. An invalid stored document is withheld. */
export interface AppCenterView extends AppCenterPolicy {
  /** Integrations whose owning service has no secret-free list or edit API. */
  readonly gaps: readonly AppCenterGap[]
  /** Caps the next replace is checked against. */
  readonly limits: AppCenterLimits
  /** Whether a replace can be stored through the settings service. */
  readonly writable: boolean
  /** Fence the next replace must send. `withheld` means the stored document was not shown. */
  readonly revision: string
  /** True when the stored lists failed the policy check and were omitted. */
  readonly withheld: boolean
}

/** Replace body. `expectedRevision` is the fence from the view that was edited. */
export interface AppCenterReplace extends AppCenterPolicy {
  /** Revision returned by the last accepted read. */
  readonly expectedRevision: string
}

declare module '@moonweaveai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** The call has no live Host-owner peer. */
    'app-center/unauthenticated': { readonly reason: string }
    /** The caller is not the local Host owner. */
    'app-center/forbidden': { readonly reason: string }
    /** The document failed a policy rule. Nothing was written. */
    'app-center/invalid': { readonly reason: string }
    /** The document changed since it was read. Nothing was written. */
    'app-center/conflict': { readonly expected: string; readonly actual: string }
    /** Settings cannot store a change for this plugin entry. */
    'app-center/read-only': { readonly reason: string }
  }
}
