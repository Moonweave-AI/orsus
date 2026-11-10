/** Source-safe resident profile browser registration. */

import type { Context as ClientContext } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-client-locale/client'
import type {} from '@moonweaveai/dsh-client-ui-renderer/client'
import { ResidentProfile } from '../profile/ResidentProfile.tsx'
import { en, NS, zh, type ResidentProfileKey } from './locales.ts'
import './port.ts'
import './slots.ts'

declare module '@moonweaveai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Resident profile page copy. */
    'resident-profile': ResidentProfileKey
  }
}

/** Required browser services: slots, localized copy, and the mounted `residentProfile` Remote namespace. */
export const inject = ['slots', 'locale', 'remote.residentProfile']

/**
 * Register the dictionaries and the occupant of the `resident.profile` slot.
 * @param ctx - Client Context carrying the injected services.
 */
export function registerResidentProfile(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'client-ui-resident: dictionaries')
  ctx.slots.inject('resident.profile', () => ctx.slots.register({
    name: 'resident.profile',
    locale: NS,
    inject: () => ({ port: ctx.remote.residentProfile }),
  }, ResidentProfile))
}
