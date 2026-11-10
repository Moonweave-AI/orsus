/** Browser entry registering the resident profile slot occupant. */

import type { Context as ClientContext } from '@moonweaveai/cordis'
import { registerResidentProfile } from './mount.ts'

export { inject } from './mount.ts'
export type { ResidentProfilePort } from './port.ts'
export type { ResidentProfileOwnerProps } from './slots.ts'
export type { ResidentProfileKey } from './locales.ts'
export { ResidentProfile, type ResidentProfileInjected, type ResidentProfileProps } from '../profile/ResidentProfile.tsx'

/**
 * Register the resident profile dictionaries and the `resident.profile` slot occupant on the Client Context.
 * @param ctx - Client Context with the declared `inject` services available.
 */
export function apply(ctx: ClientContext): void {
  registerResidentProfile(ctx)
}
