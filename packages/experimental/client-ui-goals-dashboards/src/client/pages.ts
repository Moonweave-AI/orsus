/** Register page contributions after their Host Remote namespaces are mounted. */

import type { Context } from '@moonweaveai/cordis'
import { inject as appCenterInject, registerAppCenter } from '../app-center/mount.ts'
import { inject as automationsInject, registerAutomations } from '../automations/mount.ts'
import { inject as dashboardsInject, registerDashboards } from '../dashboards/mount.tsx'
import { inject as goalsInject, registerGoals } from '../goals/mount.ts'
import { inject as signalsInject, registerSignals } from '../signals/mount.ts'

/**
 * Required browser services of the pages that own a sidebar entry. The automation rule provider is not listed:
 * it waits for the Schedule UI plugin's rule registry on its own, so a missing registry cannot hold back the
 * other pages.
 */
export const pagesInject = [...new Set([...goalsInject, ...dashboardsInject, ...signalsInject, ...appCenterInject])]

/**
 * Register the Goals page, the dashboard page, the signal radar, and the app center card, then the automation
 * rule provider once the Automations page's rule registry exists.
 * @param ctx - browser context with slots, locale, and the page Remote ports.
 */
export function registerPages(ctx: Context): void {
  registerGoals(ctx)
  registerDashboards(ctx)
  registerSignals(ctx)
  registerAppCenter(ctx)
  ctx.inject(automationsInject, registerAutomations)
}
