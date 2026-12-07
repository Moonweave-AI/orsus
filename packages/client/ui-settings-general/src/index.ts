/** Welcome, privacy, and calendar preferences stored in the active profile. */
import type {} from '@moonweaveai/cantilune-settings'
import type {} from '@moonweaveai/cordis-plugin-loader'

import type { Volatile, Context } from '@moonweaveai/cordis'

import z from '@moonweaveai/schemastery'

/** Runtime preferences projected to the browser. */
export interface Config {
  /** Last acknowledged welcome notice version. */
  welcomeNoticeVersion: Volatile<string | undefined>
  /** Enable anonymous diagnostics subject to the Host collection policy. */
  diagnosticsEnabled: Volatile<boolean>
  /** Maintain the local Space search index. */
  localIndexingEnabled: Volatile<boolean>
  /** First day of the Planner week. */
  weekStartsOn: Volatile<'monday' | 'sunday'>
  /** Show in-app notifications for incoming Inbox items awaiting the member's decision. */
  inboxNotificationsEnabled: Volatile<boolean>
}

/** Live welcome preference. */
export const Config = z.object({
  welcomeNoticeVersion: z.string().volatile(),
  diagnosticsEnabled: z.boolean().default(true).volatile(),
  localIndexingEnabled: z.boolean().default(true).volatile(),
  weekStartsOn: z.union(['monday', 'sunday']).default('monday').volatile(),
  inboxNotificationsEnabled: z.boolean().default(true).volatile(),
})

/** The browser consumes the configuration form projection.
 * @param ctx - plugin context for optional settings presentation.
 * @param config - live profile preferences.
 */
export function apply(ctx: Context, config: Config): void {
  ctx.effect(() => ctx.provide('privacyPreferences', {
    diagnosticsEnabled: () => config.diagnosticsEnabled.get(),
    localIndexingEnabled: () => config.localIndexingEnabled.get(),
    subscribe: listener => ctx.on('loader/volatile-update', listener),
  }), 'ui-settings-general: privacy preferences')
  ctx.inject(['settings'], (child) => { child.effect(() => child.settings.configure({ auto: false }, ctx.fiber)) })
}
