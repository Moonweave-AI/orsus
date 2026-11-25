/** Browser entry registering the resident profile slot occupant. */

import type { Context as ClientContext } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-api-remotes/client'
import remote from '@moonweaveai/dsh-experimental-resident-profile-controller/remote'
import { inject as mountInject, registerResidentProfile } from './mount.ts'

export type { ResidentProfilePort } from './port.ts'
export type { ResidentProfileOwnerProps } from './slots.ts'
export type { ResidentProfileKey } from './locales.ts'
export { ResidentProfile, type ResidentProfileInjected, type ResidentProfileProps } from '../profile/ResidentProfile.tsx'

export type { LoadCapabilityOptions } from './capability-options.ts'

/** Services used to mount the generated methods and register the slot occupant. */
export const inject = ['remote', 'slots', 'locale']

/**
 * Mount the generated `residentProfile` Remote contribution, then register the dictionaries and the
 * resident profile slot occupants on the Client Context.
 * @param ctx - Client Context with the declared `inject` services available.
 */
export async function apply(ctx: ClientContext): Promise<void> {
  await ctx.remote.$mount(remote)
  await ctx.inject(mountInject, registerResidentProfile)
}
