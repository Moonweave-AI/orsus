/**
 * Agent-preset surface plugin, node half: the composition choice the browser
 * half reads. The browser half ships the surfaces through exports["./client"],
 * discovered from the package.json orsus.client declaration.
 */
import type {} from '@moonweaveai/orsus-settings'

import type { Volatile, Context } from '@moonweaveai/cordis'

import z from '@moonweaveai/schemastery'

/** Composition choices projected to the browser. */
export interface Config {
  /** Whether the new-session chip and the session-header label are offered beside the Settings section. */
  showInConversation: Volatile<boolean>
}

/** Live composition choices projected to the browser. */
export const Config = z.object({
  showInConversation: z.boolean().default(true).volatile(),
})

/** The browser half consumes the configuration form projection.
 * @param ctx - plugin context for optional settings presentation.
 */
export function apply(ctx: Context): void {
  ctx.inject(['settings'], (child) => { child.effect(() => child.settings.configure({ auto: false }, ctx.fiber)) })
}
