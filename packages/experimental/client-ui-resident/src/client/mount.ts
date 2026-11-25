/** Source-safe resident profile browser registration. */

import type { Context as ClientContext } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-client-locale/client'
import type {} from '@moonweaveai/dsh-client-ui-renderer/client'
import { loadCapabilityOptions, loadHostModel } from './capability-options.ts'
import { ResidentProfile } from '../profile/ResidentProfile.tsx'
import { CharterCreator } from '../profile/CharterCreator.tsx'
import { en, NS, zh, type ResidentProfileKey } from './locales.ts'
import type { ResidentProfilePort } from './port.ts'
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
 * Register the dictionaries and the profile occupants for each owning panel.
 * @param ctx - Client Context carrying the injected services.
 */
export function registerResidentProfile(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'client-ui-resident: dictionaries')
  const injected = () => ({
    port: ctx.get('remote.residentProfile') as ResidentProfilePort,
    loadCapabilities: (signal: AbortSignal, presetId: string) => loadCapabilityOptions(ctx, signal, presetId),
    loadDefaultModel: () => loadHostModel(ctx),
  })
  for (const name of ['resident.profile', 'resident.profile.directory'] as const) {
    ctx.slots.inject(name, () => ctx.slots.register({ name, locale: NS, inject: injected }, ResidentProfile))
  }
  const charterSlot = 'resident.charter.creator'
  ctx.slots.inject(charterSlot, () => ctx.slots.register({ name: charterSlot, locale: NS, inject: injected }, CharterCreator))
}
