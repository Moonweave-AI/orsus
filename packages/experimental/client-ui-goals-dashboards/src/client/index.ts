/** Browser entry: the Goals page, the dashboard page, and the signal radar. */

import type { Context } from '@moonweaveai/cordis'
import { inject as dashboardsInject, registerDashboards } from '../dashboards/mount.ts'
import { inject as goalsInject, registerGoals } from '../goals/mount.ts'
import { inject as signalsInject, registerSignals } from '../signals/mount.ts'

export type { SignalsKey } from '../signals/locales.ts'
export type { SignalsPort } from '../signals/port.ts'
export { Signals, type SignalsInjected, type SignalsProps } from '../signals/Signals.tsx'

/** Required browser services of all pages. */
export const inject = [...new Set([...goalsInject, ...dashboardsInject, ...signalsInject])]

/**
 * Register the Goals page, the dashboard page, and the signal radar.
 * @param ctx - browser context with slots, locale, and the `goalsPage`, `dashboardPage`, and `signalsPage` Remote ports.
 */
export function apply(ctx: Context): void {
  registerGoals(ctx)
  registerDashboards(ctx)
  registerSignals(ctx)
}
