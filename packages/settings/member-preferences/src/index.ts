/**
 * Per-member preferences: the storage domain, the revision-checked service
 * (`ctx.memberPreferences`), and the `member-preferences/changed` event.
 * Preferences belong to one member and follow that member across devices;
 * host-wide defaults stay `.volatile()` Config fields in their owning plugins.
 *
 * @module @moonweaveai/dsh-member-preferences
 */

import { randomUUID } from 'node:crypto'
import type { Context } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import type {} from '@moonweaveai/dsh-storage-domain'
import { MemberPreferences } from './service.ts'
import { memberPreferencesDomain } from './schema.ts'

export { memberPreferencesDomain, profileSchema, placesSchema, themeSpecSchema, appearanceSchema, homePrefsSchema } from './schema.ts'
export { DEFAULT_PROFILE, MemberPreferences, MemberPreferencesError, type MemberPreferencesDomain } from './service.ts'
export { isQuietNow, minutesOfDay } from './quiet-hours.ts'
export {
  activeAccountReader,
  extractActiveUserId,
  observeActiveAccountUserId,
  resolveVerifiedSpaceMemberId,
  type ActiveAccountReader,
} from './member-identity.ts'
export type * from './types.ts'
export { MAX_FAVORITE_PLACES, MAX_RECENT_PLACES } from './types.ts'

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Per-member preference service. */
    memberPreferences: MemberPreferences
  }
}

/** Cordis plugin name. */
export const name = 'member-preferences'

/** Storage must be mounted before the service opens its domain. */
export const inject = ['storageDomain']

/** This plugin has no configuration. */
export interface Config {}

/** Schemastery validation for {@link Config}. */
export const Config: z<Config> = z.object({})

/**
 * Open the domain and provide `ctx.memberPreferences`.
 * @param ctx - Host context.
 */
export async function apply(ctx: Context): Promise<void> {
  const domain = await ctx.storageDomain.open(memberPreferencesDomain)
  ctx.effect(() => () => domain.close(), 'member-preferences.domain')
  ctx.provide('memberPreferences', new MemberPreferences(domain, (change) => { ctx.emit('member-preferences/changed', change) }, randomUUID))
}
