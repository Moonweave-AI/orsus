/** Register page contributions after their Host Remote namespaces are mounted. */

import type { Context } from '@moonweaveai/cordis'
import { inject as automationsInject, registerAutomations } from '../automations/mount.ts'
import { inject as dashboardsInject, registerDashboards } from '../dashboards/mount.ts'
import { inject as goalsInject, registerGoals } from '../goals/mount.ts'
import { inject as signalsInject, registerSignals } from '../signals/mount.ts'

/** Required browser services of all pages. */
export const pagesInject = [...new Set([...goalsInject, ...dashboardsInject, ...signalsInject, ...automationsInject])]

/**
 * Register the Goals page, the dashboard page, the signal radar, and the automation editor.
 * @param ctx - browser context with slots, locale, and the page Remote ports.
 */
export function registerPages(ctx: Context): void {
  registerGoals(ctx)
  registerDashboards(ctx)
  registerSignals(ctx)
  registerAutomations(ctx)
}
