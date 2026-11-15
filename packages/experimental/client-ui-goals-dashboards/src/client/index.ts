/** Browser entry: the Goals page, the dashboard page, the signal radar, the automation editor, and the app center card. */

import type { Context } from '@moonweaveai/cordis'
import { inject as appCenterInject, registerAppCenter } from '../app-center/mount.ts'
import { inject as automationsInject, registerAutomations } from '../automations/mount.ts'
import { inject as dashboardsInject, registerDashboards } from '../dashboards/mount.ts'
import { inject as goalsInject, registerGoals } from '../goals/mount.ts'
import { inject as signalsInject, registerSignals } from '../signals/mount.ts'

export type { SignalsKey } from '../signals/locales.ts'
export type { SignalsPort } from '../signals/port.ts'
export { Signals, type SignalsInjected, type SignalsProps } from '../signals/Signals.tsx'
export { AppCenter, type AppCenterInjected, type AppCenterProps } from '../app-center/AppCenter.tsx'

/** Required browser services of all pages. */
export const inject = [...new Set([...goalsInject, ...dashboardsInject, ...signalsInject, ...automationsInject, ...appCenterInject])]

/**
 * Register the Goals page, the dashboard page, the signal radar, the automation editor, and the app center card.
 * @param ctx - browser context with slots, locale, and the page Remote ports.
 */
export function apply(ctx: Context): void {
  registerGoals(ctx)
  registerDashboards(ctx)
  registerSignals(ctx)
  registerAutomations(ctx)
  registerAppCenter(ctx)
}
