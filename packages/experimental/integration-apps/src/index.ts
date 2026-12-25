/**
 * App definitions of the shipped product. The plugin adds them to `ctx.integrations`.
 * @module @moonweaveai/orsus-experimental-integration-apps
 */

import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/orsus-experimental-integrations'
import { apps } from './apps.ts'

export { apps } from './apps.ts'

/** Services the plugin needs. */
export const inject = ['integrations']

/**
 * Add every app.
 * @param ctx - Host context.
 */
export function apply(ctx: Context): void {
  for (const app of apps) ctx.effect(() => ctx.integrations.registerApp(app), `integration app ${app.id}`)
}
