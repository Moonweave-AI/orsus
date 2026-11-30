/** Register the Goals page contribution. */

import type { Context } from '@moonweaveai/cordis'
import { inject as goalsInject, registerGoals } from '../goals/mount.ts'

/** Required browser services of the Goals page. */
export const pagesInject = [...goalsInject]

/**
 * Register the Goals page and its sidebar entry.
 * @param ctx - browser context with slots, locale, and the workspace store.
 */
export function registerPages(ctx: Context): void {
  registerGoals(ctx)
}
